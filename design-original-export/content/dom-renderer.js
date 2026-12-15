/**
 * DOM 画板栅格化：把编辑器画板里的图层（图片 / 文本 / 背景 / 渐变 / SVG）
 * 按布局尺寸重绘到 canvas，输出与「原始画布尺寸」一致的 PNG。
 *
 * 只在画板不是 canvas 渲染（即 DOM 编辑器）时使用。
 */
(function () {
  'use strict'

  var TDS = (window.__TDS = window.__TDS || {})

  var SVG_NS = 'http://www.w3.org/2000/svg'
  var MAX_SIDE = 8192
  var MAX_PIXELS = 40 * 1000 * 1000
  var SKIP_TAGS = {
    SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, NOSCRIPT: 1, HEAD: 1,
    VIDEO: 1, AUDIO: 1, INPUT: 1, TEXTAREA: 1, SELECT: 1, IFRAME: 1
  }

  var imageCache = new Map() // url -> Promise<HTMLImageElement>
  var readyImages = new Map() // url -> HTMLImageElement
  var svgUrlMap = new WeakMap() // <svg> -> data url

  var BASE = [1, 0, 0, 1, 0, 0]

  /* ────────────── 图片加载（content script 取不到跨域图时交给后台） ────────────── */

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader()
      reader.onload = function () {
        resolve(String(reader.result))
      }
      reader.onerror = function () {
        reject(new Error('读取图片失败'))
      }
      reader.readAsDataURL(blob)
    })
  }

  function fetchThroughBackground(url) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage({ type: 'tds:fetchImage', url: url }, function (res) {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message))
          return
        }
        if (!res || !res.ok) {
          reject(new Error((res && res.error) || '后台取图失败'))
          return
        }
        resolve(res.dataUrl)
      })
    })
  }

  function decodeImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image()
      img.onload = function () {
        resolve(img)
      }
      img.onerror = function () {
        reject(new Error('图片解码失败'))
      }
      img.src = src
    })
  }

  function loadImage(url) {
    if (!url) return Promise.reject(new Error('空图片地址'))
    var cached = imageCache.get(url)
    if (cached) return cached

    var task
    if (/^data:/i.test(url)) {
      task = decodeImage(url)
    } else {
      task = fetch(url, { credentials: 'include', mode: 'cors' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status)
          return res.blob()
        })
        .then(blobToDataUrl)
        .catch(function () {
          return fetchThroughBackground(url)
        })
        .then(decodeImage)
    }

    task = task.then(function (img) {
      readyImages.set(url, img)
      return img
    })
    imageCache.set(url, task)
    return task
  }

  /* ────────────── 2D 矩阵 ────────────── */

  function identity() {
    return [1, 0, 0, 1, 0, 0]
  }

  function multiply(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5]
    ]
  }

  function translate(x, y) {
    return [1, 0, 0, 1, x, y]
  }

  function rotate(rad) {
    var cos = Math.cos(rad)
    var sin = Math.sin(rad)
    return [cos, sin, -sin, cos, 0, 0]
  }

  function numbersOf(value) {
    var list = String(value || '').match(/-?[\d.]+(?:e[-+]?\d+)?/gi) || []
    return list.map(Number)
  }

  function parseTransform(value) {
    var n = numbersOf(value)
    if (value.indexOf('matrix3d') === 0) {
      return [n[0], n[1], n[4], n[5], n[12], n[13]]
    }
    if (n.length >= 6) return [n[0], n[1], n[2], n[3], n[4], n[5]]
    return identity()
  }

  function parseRotate(value) {
    var parts = String(value).trim().split(/\s+/)
    var last = parts[parts.length - 1]
    var deg = parseFloat(last)
    if (!isFinite(deg)) return 0
    if (/rad$/.test(last)) return (deg * 180) / Math.PI
    if (/turn$/.test(last)) return deg * 360
    if (/grad$/.test(last)) return deg * 0.9
    return deg
  }

  function elementMatrix(cs) {
    var matrix = identity()

    if (cs.translate && cs.translate !== 'none') {
      var t = numbersOf(cs.translate)
      matrix = multiply(matrix, translate(t[0] || 0, t[1] || 0))
    }
    if (cs.rotate && cs.rotate !== 'none') {
      var deg = parseRotate(cs.rotate)
      if (deg) matrix = multiply(matrix, rotate((deg * Math.PI) / 180))
    }
    if (cs.scale && cs.scale !== 'none') {
      var s = numbersOf(cs.scale)
      var sx = s[0]
      var sy = s.length > 1 ? s[1] : s[0]
      if (isFinite(sx) && isFinite(sy)) matrix = multiply(matrix, [sx, 0, 0, sy, 0, 0])
    }
    if (cs.transform && cs.transform !== 'none') {
      matrix = multiply(matrix, parseTransform(cs.transform))
    }

    // transform-origin：computed 值已经是像素
    var origin = numbersOf(cs.transformOrigin || '0 0')
    var ox = origin[0] || 0
    var oy = origin[1] || 0
    if (ox || oy) {
      matrix = multiply(multiply(translate(ox, oy), matrix), translate(-ox, -oy))
    }
    return matrix
  }

  /* ────────────── 布局坐标 ────────────── */

  function cssPx(value) {
    if (!value || /%$/.test(String(value))) return 0
    var num = parseFloat(value)
    return isFinite(num) ? num : 0
  }

  function elementBox(el, cs, root) {
    var width = el.offsetWidth
    var height = el.offsetHeight
    if (width > 0 && height > 0) return { width: width, height: height }

    // SVG 等元素没有 offsetWidth，先看 computed 尺寸
    var cssW = cs ? cssPx(cs.width) : 0
    var cssH = cs ? cssPx(cs.height) : 0
    if (cssW > 0 && cssH > 0) return { width: cssW, height: cssH }

    var rect = el.getBoundingClientRect()
    var rootRect = root.getBoundingClientRect()
    var scale = root.offsetWidth ? rootRect.width / root.offsetWidth : 1
    if (!scale) scale = 1
    return { width: rect.width / scale, height: rect.height / scale }
  }

  function toRadius(value, base) {
    var first = String(value || '').trim().split(/\s+/)[0]
    if (!first) return 0
    var num = parseFloat(first)
    if (!isFinite(num)) return 0
    return /%$/.test(first) ? (base * num) / 100 : num
  }

  function borderRadius(cs, width, height) {
    var limit = Math.min(width, height) / 2
    return [
      Math.min(limit, toRadius(cs.borderTopLeftRadius, width)),
      Math.min(limit, toRadius(cs.borderTopRightRadius, width)),
      Math.min(limit, toRadius(cs.borderBottomRightRadius, width)),
      Math.min(limit, toRadius(cs.borderBottomLeftRadius, width))
    ]
  }

  function hasVisibleRadius(radii) {
    return radii[0] > 0.5 || radii[1] > 0.5 || radii[2] > 0.5 || radii[3] > 0.5
  }

  function roundedPath(ctx, width, height, radii) {
    var limit = Math.min(width, height) / 2
    var tl = Math.min(limit, radii[0])
    var tr = Math.min(limit, radii[1])
    var br = Math.min(limit, radii[2])
    var bl = Math.min(limit, radii[3])
    ctx.beginPath()
    ctx.moveTo(tl, 0)
    ctx.lineTo(width - tr, 0)
    ctx.quadraticCurveTo(width, 0, width, tr)
    ctx.lineTo(width, height - br)
    ctx.quadraticCurveTo(width, height, width - br, height)
    ctx.lineTo(bl, height)
    ctx.quadraticCurveTo(0, height, 0, height - bl)
    ctx.lineTo(0, tl)
    ctx.quadraticCurveTo(0, 0, tl, 0)
    ctx.closePath()
  }

  function layoutOffset(el, root) {
    var x = 0
    var y = 0
    var node = el
    var guard = 0
    while (node && node !== root && node.offsetParent && guard++ < 300) {
      x += node.offsetLeft
      y += node.offsetTop
      node = node.offsetParent
    }
    if (node === root) return { x: x, y: y }

    // offsetParent 链没走到画板（fixed 定位 / 特殊布局）时退回矩形差值
    var rootRect = root.getBoundingClientRect()
    var rect = el.getBoundingClientRect()
    var scale = root.offsetWidth ? rootRect.width / root.offsetWidth : 1
    if (!scale) scale = 1
    return {
      x: (rect.left - rootRect.left) / scale,
      y: (rect.top - rootRect.top) / scale
    }
  }

  /* ────────────── CSS 值解析 ────────────── */

  function splitTopLevel(str, sep) {
    var out = []
    var depth = 0
    var quote = ''
    var current = ''
    var text = String(str || '')
    for (var i = 0; i < text.length; i++) {
      var ch = text[i]
      if (quote) {
        current += ch
        if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        current += ch
        continue
      }
      if (ch === '(') depth++
      else if (ch === ')') depth--
      if (ch === sep && depth === 0) {
        out.push(current.trim())
        current = ''
        continue
      }
      current += ch
    }
    if (current.trim()) out.push(current.trim())
    return out
  }

  function pick(value, index) {
    if (!value || value === 'none') return ''
    var parts = splitTopLevel(value, ',')
    return parts[index] || parts[parts.length - 1] || ''
  }

  function parseSizeToken(token, boxSize, naturalSize) {
    if (!token || token === 'auto') return naturalSize
    if (/%$/.test(token)) return (boxSize * parseFloat(token)) / 100
    var px = parseFloat(token)
    return isFinite(px) ? px : naturalSize
  }

  function positionOffset(str, axis, boxSize, drawnSize) {
    var parts = String(str || '').trim().split(/\s+/)
    var token = parts[axis] || (axis === 0 ? 'left' : 'center')
    var free = boxSize - drawnSize
    if (token === 'left' || token === 'top') return 0
    if (token === 'center') return free / 2
    if (token === 'right' || token === 'bottom') return free
    if (/%$/.test(token)) return (free * parseFloat(token)) / 100
    var px = parseFloat(token)
    return isFinite(px) ? px : 0
  }

  function gradientAngle(first) {
    var value = String(first || '').trim()
    if (/^to\s/.test(value)) {
      var dir = value.replace(/^to\s+/, '').replace(/\s+/g, ' ')
      var map = {
        top: 0, right: 90, bottom: 180, left: 270,
        'top right': 45, 'right top': 45,
        'bottom right': 135, 'right bottom': 135,
        'bottom left': 225, 'left bottom': 225,
        'top left': 315, 'left top': 315
      }
      return map[dir] != null ? map[dir] : 180
    }
    var match = value.match(/(-?[\d.]+)(deg|rad|turn|grad)/)
    if (!match) return null
    var num = parseFloat(match[1])
    if (match[2] === 'rad') return (num * 180) / Math.PI
    if (match[2] === 'turn') return num * 360
    if (match[2] === 'grad') return num * 0.9
    return num
  }

  function normalizeStops(stops) {
    var out = stops.slice()
    if (!out.length) return out
    if (out[0].pos == null) out[0].pos = 0
    if (out[out.length - 1].pos == null) out[out.length - 1].pos = 1

    var i = 0
    while (i < out.length) {
      if (out[i].pos != null) {
        i++
        continue
      }
      var j = i
      while (j < out.length && out[j].pos == null) j++
      var from = out[i - 1].pos
      var to = j < out.length ? out[j].pos : 1
      var steps = j - i + 1
      for (var k = i; k < j; k++) {
        out[k].pos = from + ((to - from) * (k - i + 1)) / steps
      }
      i = j
    }

    for (var n = 1; n < out.length; n++) {
      if (out[n].pos < out[n - 1].pos) out[n].pos = out[n - 1].pos
    }
    return out
  }

  function parseStop(str) {
    var text = String(str).trim()
    var match = text.match(/\s(-?[\d.]+)%$/)
    var pos = null
    if (match) {
      pos = parseFloat(match[1]) / 100
      text = text.slice(0, text.length - match[0].length).trim()
    }
    return { color: text, pos: pos }
  }

  function paintLinearGradient(ctx, value, boxW, boxH) {
    var inner = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')'))
    var args = splitTopLevel(inner, ',')
    if (!args.length) return

    var angle = gradientAngle(args[0])
    if (angle == null) angle = 180
    else args.shift()

    var stops = normalizeStops(
      args.map(parseStop).filter(function (stop) {
        return stop.color
      })
    )
    if (!stops.length) return

    var rad = (angle * Math.PI) / 180
    var dx = Math.sin(rad)
    var dy = -Math.cos(rad)
    var length = Math.abs(boxW * dx) + Math.abs(boxH * dy)
    var cx = boxW / 2
    var cy = boxH / 2
    var gradient = ctx.createLinearGradient(
      cx - (dx * length) / 2,
      cy - (dy * length) / 2,
      cx + (dx * length) / 2,
      cy + (dy * length) / 2
    )
    stops.forEach(function (stop) {
      gradient.addColorStop(Math.min(1, Math.max(0, stop.pos)), stop.color)
    })
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, boxW, boxH)
  }

  /* ────────────── 背景 ────────────── */

  function paintBackground(ctx, cs, boxW, boxH, radii) {
    var rounded = radii && hasVisibleRadius(radii)

    var color = cs.backgroundColor
    if (color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') {
      ctx.fillStyle = color
      if (rounded) {
        roundedPath(ctx, boxW, boxH, radii)
        ctx.fill()
      } else {
        ctx.fillRect(0, 0, boxW, boxH)
      }
    }

    var layers = splitTopLevel(cs.backgroundImage, ',')
    if (!layers.length) return

    if (rounded) {
      ctx.save()
      roundedPath(ctx, boxW, boxH, radii)
      ctx.clip()
    }

    for (var i = layers.length - 1; i >= 0; i--) {
      var layer = layers[i]
      if (!layer || layer === 'none') continue

      if (layer.indexOf('linear-gradient') === 0) {
        paintLinearGradient(ctx, layer, boxW, boxH)
        continue
      }

      var match = layer.match(/url\((['"]?)(.*?)\1\)/)
      if (!match) continue
      var img = readyImages.get(match[2])
      if (!img) continue
      paintBackgroundImage(ctx, img, cs, i, boxW, boxH)
    }

    if (rounded) ctx.restore()
  }

  function paintBackgroundImage(ctx, img, cs, index, boxW, boxH) {
    var naturalW = img.naturalWidth || img.width
    var naturalH = img.naturalHeight || img.height
    if (!naturalW || !naturalH || boxW <= 0 || boxH <= 0) return

    var sizeValue = pick(cs.backgroundSize, index) || 'auto'
    var posValue = pick(cs.backgroundPosition, index) || '0% 0%'
    var repeat = pick(cs.backgroundRepeat, index) || 'repeat'

    var drawnW
    var drawnH
    if (sizeValue.indexOf('cover') > -1) {
      var coverScale = Math.max(boxW / naturalW, boxH / naturalH)
      drawnW = naturalW * coverScale
      drawnH = naturalH * coverScale
    } else if (sizeValue.indexOf('contain') > -1) {
      var containScale = Math.min(boxW / naturalW, boxH / naturalH)
      drawnW = naturalW * containScale
      drawnH = naturalH * containScale
    } else {
      var parts = sizeValue.split(/\s+/)
      drawnW = parseSizeToken(parts[0], boxW, naturalW)
      drawnH = parseSizeToken(parts[1], boxH, parts.length > 1 ? naturalH : drawnW)
      if (parts.length === 1) drawnH = (naturalH / naturalW) * drawnW
    }

    var dx = positionOffset(posValue, 0, boxW, drawnW)
    var dy = positionOffset(posValue, 1, boxH, drawnH)

    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, boxW, boxH)
    ctx.clip()

    if (repeat.indexOf('no-repeat') > -1) {
      ctx.drawImage(img, dx, dy, drawnW, drawnH)
    } else {
      var tileX = repeat.indexOf('repeat-x') > -1 || repeat.indexOf('repeat') > -1
      var tileY = repeat.indexOf('repeat-y') > -1 || repeat.indexOf('repeat') > -1
      var startX = tileX ? dx - Math.ceil(Math.max(0, dx) / drawnW) * drawnW : dx
      var startY = tileY ? dy - Math.ceil(Math.max(0, dy) / drawnH) * drawnH : dy
      var guard = 0
      for (var y = startY; y < boxH && guard < 4000; y += tileY ? drawnH : boxH + 1) {
        for (var x = startX; x < boxW && guard < 4000; x += tileX ? drawnW : boxW + 1) {
          ctx.drawImage(img, x, y, drawnW, drawnH)
          guard++
        }
      }
    }
    ctx.restore()
  }

  /* ────────────── 图片 / SVG / 内嵌 canvas ────────────── */

  function paintImage(ctx, el, cs, boxW, boxH) {
    var src = el.currentSrc || el.src || ''
    var img = readyImages.get(src)
    if (!img || boxW <= 0 || boxH <= 0) return

    var naturalW = img.naturalWidth || img.width
    var naturalH = img.naturalHeight || img.height
    if (!naturalW || !naturalH) return

    var fit = cs.objectFit || 'fill'
    var drawnW = boxW
    var drawnH = boxH

    if (fit === 'contain' || fit === 'cover' || fit === 'none' || fit === 'scale-down') {
      var scale
      if (fit === 'contain') scale = Math.min(boxW / naturalW, boxH / naturalH)
      else if (fit === 'cover') scale = Math.max(boxW / naturalW, boxH / naturalH)
      else if (fit === 'scale-down') scale = Math.min(1, Math.min(boxW / naturalW, boxH / naturalH))
      else scale = 1
      drawnW = naturalW * scale
      drawnH = naturalH * scale
    }

    var posValue = cs.objectPosition || '50% 50%'
    var dx = positionOffset(posValue, 0, boxW, drawnW)
    var dy = positionOffset(posValue, 1, boxH, drawnH)

    if (fit === 'cover' || fit === 'contain' || fit === 'none') {
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, boxW, boxH)
      ctx.clip()
      ctx.drawImage(img, dx, dy, drawnW, drawnH)
      ctx.restore()
    } else {
      ctx.drawImage(img, dx, dy, drawnW, drawnH)
    }
  }

  function paintCanvasElement(ctx, el, boxW, boxH) {
    if (!boxW || !boxH || !el.width || !el.height) return
    // 被跨域素材污染的 canvas 再画一次会污染输出，直接跳过
    try {
      var probe = el.getContext('2d')
      if (probe) probe.getImageData(0, 0, 1, 1)
    } catch (error) {
      return
    }
    ctx.drawImage(el, 0, 0, boxW, boxH)
  }

  function paintSvg(ctx, el, boxW, boxH) {
    var url = svgUrlMap.get(el)
    var img = url && readyImages.get(url)
    if (!img || boxW <= 0 || boxH <= 0) return
    ctx.drawImage(img, 0, 0, boxW, boxH)
  }

  var SVG_STYLE_PROPS = [
    'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
    'stroke-linecap', 'stroke-linejoin', 'opacity', 'color', 'font-family', 'font-size',
    'font-weight', 'text-anchor', 'dominant-baseline', 'display', 'visibility',
    'stop-color', 'stop-opacity'
  ]

  function copySvgStyles(from, to) {
    var fromKids = from.children || []
    var toKids = to.children || []
    for (var i = 0; i < fromKids.length && i < toKids.length; i++) {
      var cs = getComputedStyle(fromKids[i])
      var style = ''
      for (var j = 0; j < SVG_STYLE_PROPS.length; j++) {
        var prop = SVG_STYLE_PROPS[j]
        var value = cs.getPropertyValue(prop)
        if (value && (value !== 'none' || prop === 'display')) style += prop + ':' + value + ';'
      }
      toKids[i].setAttribute('style', style)
      copySvgStyles(fromKids[i], toKids[i])
    }
  }

  function svgToDataUrl(el) {
    var cs = getComputedStyle(el)
    var clone = el.cloneNode(true)
    var rect = el.getBoundingClientRect()
    var width = cssPx(cs.width) || rect.width || parseFloat(el.getAttribute('width')) || 0
    var height = cssPx(cs.height) || rect.height || parseFloat(el.getAttribute('height')) || 0

    clone.setAttribute('xmlns', SVG_NS)
    clone.removeAttribute('style')
    if (width > 0) clone.setAttribute('width', String(width))
    if (height > 0) clone.setAttribute('height', String(height))

    copySvgStyles(el, clone)

    var xml = new XMLSerializer().serializeToString(clone)
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
  }

  /* ────────────── 文本 ────────────── */

  function hasDirectText(el) {
    for (var i = 0; i < el.childNodes.length; i++) {
      var node = el.childNodes[i]
      if (node.nodeType === 3 && node.nodeValue && node.nodeValue.trim()) return true
    }
    return false
  }

  function fontString(cs, fontSize) {
    var style = cs.fontStyle && cs.fontStyle !== 'normal' ? cs.fontStyle + ' ' : ''
    var variant = cs.fontVariant && cs.fontVariant !== 'normal' ? cs.fontVariant + ' ' : ''
    var weight = cs.fontWeight || '400'
    return style + variant + weight + ' ' + fontSize + 'px ' + (cs.fontFamily || 'sans-serif')
  }

  function wrapText(ctx, text, maxWidth, nowrap) {
    var lines = []
    var paragraphs = String(text).split(/\r?\n/)

    for (var p = 0; p < paragraphs.length; p++) {
      var para = paragraphs[p].replace(/\s+/g, ' ').trim()
      if (!para) {
        lines.push('')
        continue
      }
      if (nowrap || maxWidth <= 0) {
        lines.push(para)
        continue
      }

      var tokens = para.match(
        /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]|[^\s\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]+|\s+/g
      ) || [para]

      var line = ''
      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i]
        var candidate = line + token
        if (line && ctx.measureText(candidate).width > maxWidth) {
          lines.push(line.replace(/\s+$/, ''))
          line = /^\s+$/.test(token) ? '' : token
        } else {
          line = candidate
        }
      }
      if (line) lines.push(line.replace(/\s+$/, ''))
    }
    return lines
  }

  function paintText(ctx, el, cs, boxW, boxH) {
    var raw = el.textContent || ''
    if (!raw.trim()) return

    var fontSize = parseFloat(cs.fontSize)
    if (!fontSize) return

    var lineHeight = cs.lineHeight === 'normal' ? fontSize * 1.2 : parseFloat(cs.lineHeight)
    if (!lineHeight || isNaN(lineHeight)) lineHeight = fontSize * 1.2

    var padLeft = parseFloat(cs.paddingLeft) || 0
    var padRight = parseFloat(cs.paddingRight) || 0
    var padTop = parseFloat(cs.paddingTop) || 0
    var borderLeft = parseFloat(cs.borderLeftWidth) || 0
    var borderRight = parseFloat(cs.borderRightWidth) || 0
    var borderTop = parseFloat(cs.borderTopWidth) || 0

    var contentWidth = Math.max(0, boxW - borderLeft - borderRight - padLeft - padRight)

    ctx.save()
    ctx.font = fontString(cs, fontSize)
    ctx.fillStyle = cs.color || '#000000'
    ctx.textBaseline = 'middle'
    try {
      ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing || '0px'
    } catch (error) {
      /* 旧版浏览器不支持 letterSpacing */
    }

    var nowrap = /nowrap|pre/.test(cs.whiteSpace || '')
    var lines = wrapText(ctx, raw, contentWidth, nowrap)

    var display = cs.display || ''
    var isFlex = display.indexOf('flex') > -1 || display.indexOf('grid') > -1
    var align = cs.textAlign
    if (isFlex) {
      if (cs.justifyContent === 'center') align = 'center'
      else if (cs.justifyContent === 'flex-end' || cs.justifyContent === 'end') align = 'right'
    }

    var startY = borderTop + padTop
    if (isFlex && /center/.test(cs.alignItems || '')) {
      startY = (boxH - lines.length * lineHeight) / 2
    }
    var x0 = borderLeft + padLeft

    for (var i = 0; i < lines.length && i < 400; i++) {
      var line = lines[i]
      if (!line) continue
      var y = startY + lineHeight * i + lineHeight / 2
      if (y - lineHeight / 2 > boxH) break
      var lineWidth = ctx.measureText(line).width
      var x = x0
      if (align === 'center') x += (contentWidth - lineWidth) / 2
      else if (align === 'right' || align === 'end') x += contentWidth - lineWidth
      ctx.fillText(line, x, y)
    }

    ctx.restore()
  }

  /* ────────────── 平台水印浮层 ────────────── */

  var WATERMARK_RE = /watermark|water-mark|water_mark|shuiyin|水印|\bwm\b/i
  var ROOT_BOX = { width: 0, height: 0 }

  function watermarkText(el) {
    var text = String(el.className || '') + ' ' + String(el.id || '')
    var attrs = el.attributes
    for (var i = 0; i < attrs.length; i++) {
      var name = attrs[i].name
      if (name.indexOf('data-') === 0 || name === 'aria-label' || name === 'alt' || name === 'title') {
        text += ' ' + attrs[i].value
      }
    }
    return text
  }

  /**
   * 水印浮层的典型特征：盖满整张画板、不响应鼠标（不能挡住编辑）、
   * 半透明、内容是一张平铺背景图或单独一张图片。
   */
  function isWatermark(el, cs, boxW, boxH) {
    if (WATERMARK_RE.test(watermarkText(el))) return true

    var src = el.currentSrc || el.src || ''
    if (src && /watermark|shuiyin/i.test(src)) return true

    if (cs.pointerEvents !== 'none') return false
    if (cs.position !== 'absolute' && cs.position !== 'fixed') return false
    if (!ROOT_BOX.width || !ROOT_BOX.height) return false
    if (boxW < ROOT_BOX.width * 0.9 || boxH < ROOT_BOX.height * 0.9) return false
    if ((el.textContent || '').trim()) return false

    var faint = parseFloat(cs.opacity) < 0.95
    var bg = cs.backgroundImage
    var tiled = !!cs.backgroundRepeat && cs.backgroundRepeat !== 'no-repeat'
    if (bg && bg !== 'none' && (tiled || faint)) return true

    var onlyVisual =
      el.tagName === 'IMG' ||
      el.tagName === 'CANVAS' ||
      (el.children.length === 1 && /^(IMG|SVG|CANVAS)$/.test(el.children[0].tagName))
    if (onlyVisual && faint) return true

    return false
  }

  /* ────────────── 遍历绘制 ────────────── */

  function paintElement(el, ctx, parentMatrix, root, state, isRoot) {
    if (!el || el.nodeType !== 1) return

    var tag = el.tagName
    if (SKIP_TAGS[tag]) return
    if (el.id === 'tds-export-root' || (el.closest && el.closest('#tds-export-root'))) return

    var cs = getComputedStyle(el)
    if (cs.display === 'none') return
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return

    var opacity = parseFloat(cs.opacity)
    if (isNaN(opacity) || opacity <= 0.001) return

    var alpha = state.alpha * opacity
    if (alpha <= 0.001) return

    var box = elementBox(el, cs, root)
    var boxW = box.width
    var boxH = box.height
    if (!isRoot && isWatermark(el, cs, boxW, boxH)) return

    var radii = borderRadius(cs, boxW, boxH)
    var rounded = hasVisibleRadius(radii)

    var matrix = parentMatrix
    if (!isRoot) {
      var offset = layoutOffset(el, root)
      matrix = multiply(parentMatrix, multiply(translate(offset.x, offset.y), elementMatrix(cs)))
    }

    ctx.setTransform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5])
    ctx.globalAlpha = Math.min(1, alpha)

    if (boxW > 0 && boxH > 0) paintBackground(ctx, cs, boxW, boxH, radii)

    if (tag === 'IMG') {
      if (rounded) {
        ctx.save()
        roundedPath(ctx, boxW, boxH, radii)
        ctx.clip()
      }
      paintImage(ctx, el, cs, boxW, boxH)
      if (rounded) ctx.restore()
      return
    }
    if (tag === 'CANVAS') {
      paintCanvasElement(ctx, el, boxW, boxH)
      return
    }
    if (tag === 'SVG' || el.namespaceURI === SVG_NS) {
      paintSvg(ctx, el, boxW, boxH)
      return
    }

    var clipChildren =
      (rounded || (cs.overflow && cs.overflow !== 'visible')) && boxW > 0 && boxH > 0
    if (clipChildren) {
      ctx.save()
      if (rounded) {
        roundedPath(ctx, boxW, boxH, radii)
      } else {
        ctx.beginPath()
        ctx.rect(0, 0, boxW, boxH)
      }
      ctx.clip()
    }

    var ownsText = hasDirectText(el)
    if (ownsText && !state.textHandled) paintText(ctx, el, cs, boxW, boxH)

    var children = el.children
    for (var i = 0; i < children.length; i++) {
      var child = children[i]
      var childDisplay = ''
      try {
        childDisplay = getComputedStyle(child).display
      } catch (error) {
        childDisplay = ''
      }
      var skipInlineText = childDisplay === 'inline' && (state.textHandled || ownsText)
      paintElement(child, ctx, matrix, root, {
        alpha: alpha,
        textHandled: skipInlineText
      })
    }

    if (clipChildren) ctx.restore()
  }

  /* ────────────── 资源预加载 ────────────── */

  function collectSvgUrl(el) {
    if (!svgUrlMap.has(el)) svgUrlMap.set(el, svgToDataUrl(el))
    return svgUrlMap.get(el)
  }

  function prepareAssets(root) {
    var urls = new Set()
    var nodes = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')))

    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i]
      if (!el || el.nodeType !== 1) continue
      var tag = el.tagName
      if (tag === 'IMG') {
        var src = el.currentSrc || el.src
        if (src) urls.add(src)
        continue
      }
      if (tag === 'CANVAS') continue
      if (tag === 'SVG' || el.namespaceURI === SVG_NS) {
        if (el.ownerSVGElement) continue
        urls.add(collectSvgUrl(el))
        continue
      }
      var cs
      try {
        cs = getComputedStyle(el)
      } catch (error) {
        continue
      }
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        splitTopLevel(cs.backgroundImage, ',').forEach(function (layer) {
          var match = layer.match(/url\((['"]?)(.*?)\1\)/)
          if (match && match[2]) urls.add(match[2])
        })
      }
    }

    var list = Array.from(urls)
    var failures = []
    var index = 0

    function worker() {
      if (index >= list.length) return Promise.resolve()
      var url = list[index++]
      return loadImage(url)
        .catch(function () {
          failures.push(url)
        })
        .then(worker)
    }

    var workers = []
    var count = Math.min(6, list.length)
    for (var w = 0; w < count; w++) workers.push(worker())

    return Promise.all(workers).then(function () {
      return failures
    })
  }

  /* ────────────── 对外接口 ────────────── */

  function renderArtboard(root) {
    var layoutW = Math.round(root.offsetWidth)
    var layoutH = Math.round(root.offsetHeight)
    if (!layoutW || !layoutH) return Promise.reject(new Error('画板尺寸读取失败'))

    var fit = Math.min(1, MAX_SIDE / Math.max(layoutW, layoutH), Math.sqrt(MAX_PIXELS / (layoutW * layoutH)))
    if (!(fit > 0)) fit = 1

    var outW = Math.max(1, Math.round(layoutW * fit))
    var outH = Math.max(1, Math.round(layoutH * fit))

    return prepareAssets(root).then(function (failures) {
      var canvas = document.createElement('canvas')
      canvas.width = outW
      canvas.height = outH
      var ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('创建画布失败')
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'

      var rootStyle = getComputedStyle(root)
      var background = rootStyle.backgroundColor
      BASE = [fit, 0, 0, fit, 0, 0]
      ROOT_BOX.width = layoutW
      ROOT_BOX.height = layoutH
      if (!background || background === 'transparent' || background === 'rgba(0, 0, 0, 0)') {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, outW, outH)
      }

      paintElement(root, ctx, BASE.slice(), root, { alpha: 1, textHandled: false }, true)

      return {
        canvas: canvas,
        width: outW,
        height: outH,
        scale: fit,
        missingAssets: failures
      }
    })
  }

  TDS.renderArtboard = renderArtboard
  TDS.loadImage = loadImage
})()
