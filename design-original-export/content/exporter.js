/**
 * 画板识别与导出编排。
 *
 * 策略顺序：
 *   1. 编辑器用 canvas 渲染 → 直接取原生位图（最忠实，零重绘误差）
 *   2. 位图被跨域素材污染 → 用 Konva 舞台按原始尺寸重绘
 *   3. 仍然失败 → 退回 DOM 栅格化
 *   4. 纯 DOM 编辑器（如稿定）→ 直接 DOM 栅格化
 */
(function () {
  'use strict'

  var TDS = (window.__TDS = window.__TDS || {})

  var CHANNEL = '__tds_export__'
  var HOST_ID = 'tds-export-root'
  var SITE_NAMES = { gaoding: '稿定设计', '818ps': '图怪兽', chuangkit: '创客贴' }

  var MIN_CANVAS_SIDE = 120
  var MIN_DOM_SIDE = 240

  /* ────────────── 站点识别 ────────────── */

  function detectSite() {
    var host = location.hostname
    if (host.indexOf('gaoding') > -1) return 'gaoding'
    if (host.indexOf('818ps') > -1) return '818ps'
    if (host.indexOf('chuangkit') > -1) return 'chuangkit'
    return ''
  }

  function isEditorPage(site) {
    var path = location.pathname
    if (site === 'gaoding') return path.indexOf('/editor') > -1
    if (site === '818ps') return path.indexOf('/v4') > -1 || path.indexOf('/editor') > -1
    if (site === 'chuangkit') {
      return path.indexOf('/odyssey/design') > -1 || path.indexOf('/designtools/design') > -1
    }
    return false
  }

  /* ────────────── 与主世界通信 ────────────── */

  var seq = 0
  var pending = new Map()

  window.addEventListener('message', function (event) {
    if (event.source !== window) return
    var data = event.data
    if (!data || data.__tds !== CHANNEL || data.dir !== 'to-content') return
    var item = pending.get(data.id)
    if (!item) return
    pending.delete(data.id)
    clearTimeout(item.timer)
    if (data.ok) item.resolve(data)
    else item.reject(new Error(data.error || '页面请求失败'))
  })

  function askPage(action, payload, timeout) {
    return new Promise(function (resolve, reject) {
      var id = 'tds-' + Date.now() + '-' + ++seq
      var timer = setTimeout(function () {
        pending.delete(id)
        reject(new Error('页面响应超时'))
      }, timeout || 15000)
      pending.set(id, { resolve: resolve, reject: reject, timer: timer })

      var message = { __tds: CHANNEL, dir: 'to-page', id: id, action: action }
      Object.keys(payload || {}).forEach(function (key) {
        message[key] = payload[key]
      })
      window.postMessage(message, '*')
    })
  }

  /* ────────────── canvas 画板 ────────────── */

  var MAX_SIDE = 8192
  var MAX_PIXELS = 30 * 1000 * 1000

  function rectOf(rect) {
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height
    }
  }

  function overlapRatio(a, b) {
    var left = Math.max(a.left, b.left)
    var top = Math.max(a.top, b.top)
    var right = Math.min(a.right, b.right)
    var bottom = Math.min(a.bottom, b.bottom)
    if (right <= left || bottom <= top) return 0
    var overlap = (right - left) * (bottom - top)
    var areaA = a.width * a.height
    var areaB = b.width * b.height
    var smaller = Math.min(areaA, areaB)
    return smaller ? overlap / smaller : 0
  }

  function isOnScreen(rect) {
    return (
      rect.right > 0 &&
      rect.bottom > 0 &&
      rect.left < window.innerWidth &&
      rect.top < window.innerHeight
    )
  }

  /**
   * 判断一块 canvas / 已解码图片是否整块透明。
   * 返回 true（全透明）/ false（有内容）/ null（被污染或读不了，无法判断）
   */
  function probeBlank(source) {
    try {
      var probe = document.createElement('canvas')
      probe.width = 64
      probe.height = 64
      var ctx = probe.getContext('2d')
      ctx.drawImage(source, 0, 0, 64, 64)
      var data = ctx.getImageData(0, 0, 64, 64).data
      for (var i = 3; i < data.length; i += 4) {
        if (data[i] > 8) return false
      }
      return true
    } catch (error) {
      return null
    }
  }

  function canvasHasContent(canvas) {
    var blank = probeBlank(canvas)
    return blank === null ? null : !blank
  }

  var WATERMARK_RE = /watermark|water-mark|water_mark|shuiyin|水印|\bwm\b/i

  function nodeHint(el) {
    var text = String(el.className || '') + ' ' + String(el.id || '')
    var attrs = el.attributes || []
    for (var i = 0; i < attrs.length; i++) {
      var name = attrs[i].name
      if (name.indexOf('data-') === 0 || name === 'aria-label') text += ' ' + attrs[i].value
    }
    return text
  }

  function collectCanvases() {
    var list = document.querySelectorAll('canvas')
    var out = []

    for (var i = 0; i < list.length; i++) {
      var canvas = list[i]
      if (canvas.closest && canvas.closest('#' + HOST_ID)) continue
      if (!canvas.width || !canvas.height) continue
      if (WATERMARK_RE.test(nodeHint(canvas))) continue // 水印画布直接不参与

      var rect = rectOf(canvas.getBoundingClientRect())
      if (rect.width < MIN_CANVAS_SIDE || rect.height < MIN_CANVAS_SIDE) continue
      if (!isOnScreen(rect)) continue

      var style = getComputedStyle(canvas)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      if (parseFloat(style.opacity) === 0) continue

      out.push({
        node: canvas,
        rect: rect,
        area: rect.width * rect.height,
        pointerEvents: style.pointerEvents,
        hint: nodeHint(canvas).slice(0, 120),
        hasContent: canvasHasContent(canvas)
      })
    }

    return out.sort(function (a, b) {
      return b.area - a.area
    })
  }

  function groupCanvases(items) {
    var groups = []

    items.forEach(function (item) {
      var group = null
      for (var i = 0; i < groups.length; i++) {
        // 同一画板的多层 canvas 位置会有 1～2px 偏差，按重叠比例归组；
        // 但尺寸差太多的（比如设计画布 + 整屏水印层）不能并成一块
        if (
          overlapRatio(groups[i].rect, item.rect) >= 0.8 &&
          Math.max(groups[i].rect.width * groups[i].rect.height, item.area) <=
            Math.min(groups[i].rect.width * groups[i].rect.height, item.area) * 2.25
        ) {
          group = groups[i]
          break
        }
      }
      if (!group) {
        group = { rect: item.rect, items: [] }
        groups.push(group)
      }
      group.items.push(item)
    })

    groups.forEach(function (group) {
      // 组里真正的内容层：优先在「可交互」的画布里找，浮层（水印/辅助层）不作主
      var pool = group.items.filter(function (item) {
        return item.pointerEvents !== 'none'
      })
      if (!pool.length) pool = group.items

      var main = null
      pool.forEach(function (item) {
        if (item.hasContent !== true) return
        if (!main || item.area > main.area) main = item
      })
      if (!main) main = pool[0]

      // 比内容层大很多、又不响应鼠标的，基本是水印/辅助浮层，不进画板
      if (main) {
        group.items = group.items.filter(function (item) {
          return !(item !== main && item.pointerEvents === 'none' && item.area > main.area * 1.5)
        })
      }

      var left = Infinity
      var top = Infinity
      var right = -Infinity
      var bottom = -Infinity
      group.items.forEach(function (item) {
        left = Math.min(left, item.rect.left)
        top = Math.min(top, item.rect.top)
        right = Math.max(right, item.rect.right)
        bottom = Math.max(bottom, item.rect.bottom)
      })
      group.rect = {
        left: left,
        top: top,
        right: right,
        bottom: bottom,
        width: Math.max(1, right - left),
        height: Math.max(1, bottom - top)
      }

      // 按 DOM 顺序叠放，后面的盖住前面的
      group.items.sort(function (a, b) {
        var position = a.node.compareDocumentPosition(b.node)
        if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1
        if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1
        return 0
      })

      // 只要有一层确定有内容，这组就算有内容；全是空白才丢弃
      group.hasContent = group.items.some(function (item) {
        return item.hasContent === true
      })
      group.unknownContent = group.items.every(function (item) {
        return item.hasContent === null
      })
    })

    return groups
  }

  function buildCanvasBoard(group) {
    var cssW = Math.max(1, group.rect.width)
    var cssH = Math.max(1, group.rect.height)

    // 位图分辨率 / 显示尺寸，取最高的一层保证清晰度
    var scale = 1
    group.items.forEach(function (item) {
      if (item.rect.width > 0 && item.node.width > 0) {
        scale = Math.max(scale, item.node.width / item.rect.width, item.node.height / item.rect.height)
      }
    })

    var width = Math.max(1, Math.round(cssW * scale))
    var height = Math.max(1, Math.round(cssH * scale))

    var fit = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)))
    if (!(fit > 0)) fit = 1
    if (fit < 1) {
      width = Math.max(1, Math.round(width * fit))
      height = Math.max(1, Math.round(height * fit))
    }

    var ratioX = width / cssW
    var ratioY = height / cssH

    return {
      kind: 'canvas',
      width: width,
      height: height,
      hasContent: group.hasContent,
      layers: group.items.map(function (item) {
        return {
          node: item.node,
          x: (item.rect.left - group.rect.left) * ratioX,
          y: (item.rect.top - group.rect.top) * ratioY,
          width: item.rect.width * ratioX,
          height: item.rect.height * ratioY
        }
      })
    }
  }

  /* ────────────── DOM 画板 ────────────── */

  function scoreArtboard(el, width, height) {
    var style
    try {
      style = getComputedStyle(el)
    } catch (error) {
      return -1
    }
    if (style.display === 'none' || style.visibility === 'hidden') return -1
    if (parseFloat(style.opacity) === 0) return -1

    var score = 0
    var hint = String(el.className || '') + ' ' + String(el.id || '') + ' ' + String(el.getAttribute('data-role') || '')
    if (/artboard|canvas|stage|board|page|design|artwork|workspace|画布|画板/i.test(hint)) score += 6

    // 画板一般自身有底色或背景图
    if (
      (style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)') ||
      (style.backgroundImage && style.backgroundImage !== 'none')
    ) {
      score += 2
    }

    var layers = 0
    var media = 0
    var children = el.children
    for (var i = 0; i < children.length && i < 200; i++) {
      var child = children[i]
      var childStyle
      try {
        childStyle = getComputedStyle(child)
      } catch (error) {
        continue
      }
      if (childStyle.position === 'absolute') layers++
      if (child.tagName === 'IMG' || child.tagName === 'SVG' || child.tagName === 'CANVAS') media++
    }
    score += Math.min(layers, 6)
    score += Math.min(media, 4)

    var mediaCount = el.querySelectorAll('img, svg, canvas').length
    if (mediaCount >= 2) score += 2
    if (!mediaCount && !el.textContent.trim()) score -= 4

    // 工具栏 / 面板：按钮、输入框特别多
    if (el.querySelectorAll('button, input, select, textarea').length > 8) score -= 8

    // 比整个视口还大很多，更像工作区而不是画板
    if (width * height > window.innerWidth * window.innerHeight * 2) score -= 6

    var rect = el.getBoundingClientRect()

    // 布局尺寸明显大于显示尺寸：这是「按原始尺寸排版、再整体缩放显示」的画板
    if (width >= 500 && rect.width > 0 && rect.width < width * 0.95) score += 4

    var centerX = rect.left + rect.width / 2
    var centerY = rect.top + rect.height / 2
    var distance =
      Math.abs(centerX - window.innerWidth / 2) / window.innerWidth +
      Math.abs(centerY - window.innerHeight / 2) / window.innerHeight
    if (distance < 0.35) score += 2

    return score
  }

  // 画板里常有一层「组」和画板同尺寸，向上找到真正的画板
  function expandToOuter(el) {
    var current = el
    for (var i = 0; i < 4; i++) {
      var parent = current.parentElement
      if (!parent || parent === document.body || parent === document.documentElement) break
      if (parent.closest('#' + HOST_ID)) break
      if (Math.abs(parent.offsetWidth - current.offsetWidth) > 2) break
      if (Math.abs(parent.offsetHeight - current.offsetHeight) > 2) break
      if (parent.querySelectorAll('button, input, select, textarea').length > 8) break
      current = parent
    }
    return current
  }

  /**
   * 选中缩放容器时，真正的画板是它内部「布局尺寸更大、但被 transform 缩小显示」的那一层。
   * 例如容器 709×881，里面的画板是 1080×2340 再 scale(0.345)。
   */
  function refineArtboard(el) {
    var best = null
    var bestArea = el.offsetWidth * el.offsetHeight
    var outerRect = el.getBoundingClientRect()
    var nodes = el.querySelectorAll('div, section, main, article')

    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i]
      if (node.closest && node.closest('#' + HOST_ID)) continue

      var width = node.offsetWidth
      var height = node.offsetHeight
      if (width < 240 || height < 240) continue

      var area = width * height
      if (area <= bestArea * 1.05) continue

      var rect = node.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      if (rect.width > width * 0.95) continue // 没被缩小，不是缩放画板
      if (rect.width > outerRect.width * 1.05) continue // 必须在容器显示范围内

      best = node
      bestArea = area
    }

    return best || el
  }

  function detectArtboard() {
    if (!document.body) return null

    var nodes = document.body.querySelectorAll('div, main, section, article, aside')
    var best = null

    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i]
      if (el.closest && el.closest('#' + HOST_ID)) continue

      var width = el.offsetWidth
      var height = el.offsetHeight
      if (width < MIN_DOM_SIDE || height < MIN_DOM_SIDE) continue

      var score = scoreArtboard(el, width, height)
      if (score < 8) continue

      var area = width * height
      if (!best || score > best.score || (score === best.score && area > best.area)) {
        best = { el: el, score: score, area: area }
      }
    }

    if (!best) return null
    var outer = expandToOuter(best.el)
    var refined = refineArtboard(outer)
    return { el: refined, score: best.score, area: refined.offsetWidth * refined.offsetHeight }
  }

  /* ────────────── 对外：识别 ────────────── */

  function analyze() {
    var site = detectSite()
    var groups = groupCanvases(collectCanvases())

    // 有「可交互」画布时，整组都是 pointer-events:none 的（水印/交互浮层）不当作画板
    var interactive = groups.filter(function (group) {
      return group.items.some(function (item) {
        return item.pointerEvents !== 'none'
      })
    })
    if (interactive.length) groups = interactive

    var usable = groups.filter(function (group) {
      return group.hasContent || group.unknownContent
    })

    // 只有「确实有像素、且尺寸像画板」的画布才当作设计，避免取色器/缩略图被当成画板
    var viewportArea = Math.max(1, window.innerWidth * window.innerHeight)
    var minArea = Math.max(viewportArea * 0.06, 180 * 180)
    var strongGroups = usable.filter(function (group) {
      return group.rect.width * group.rect.height >= minArea
    })

    if (strongGroups.length) {
      var canvasBoards = strongGroups.slice(0, 8).map(buildCanvasBoard)

      // DOM 画板本身有图层、且原始尺寸明显大于画布位图时，
      // 说明画布只是屏幕预览，走 DOM 重绘才能拿到原始分辨率、也更容易去掉水印浮层
      var domFound = detectArtboard()
      if (domFound && !domFound.el.querySelector('canvas')) {
        var domArea = domFound.el.offsetWidth * domFound.el.offsetHeight
        var canvasArea = canvasBoards[0].width * canvasBoards[0].height
        var hasLayers =
          domFound.el.querySelectorAll('img, svg').length >= 2 || domFound.el.textContent.trim().length > 0
        if (hasLayers && domArea > canvasArea * 1.5) {
          return {
            site: site,
            kind: 'dom',
            boards: [
              {
                kind: 'dom',
                node: domFound.el,
                width: Math.max(1, domFound.el.offsetWidth),
                height: Math.max(1, domFound.el.offsetHeight)
              }
            ]
          }
        }
      }

      return { site: site, kind: 'canvas', boards: canvasBoards }
    }

    var found = detectArtboard()
    if (found) {
      return {
        site: site,
        kind: 'dom',
        boards: [
          {
            kind: 'dom',
            node: found.el,
            width: Math.max(1, found.el.offsetWidth),
            height: Math.max(1, found.el.offsetHeight)
          }
        ]
      }
    }

    if (usable.length) {
      return { site: site, kind: 'canvas', boards: usable.slice(0, 8).map(buildCanvasBoard) }
    }
    if (groups.length) {
      // 全是空白画布：仍然返回，导出时会给出「内容为空」的明确提示
      return { site: site, kind: 'canvas', boards: groups.slice(0, 8).map(buildCanvasBoard) }
    }

    return { site: site, kind: 'none', boards: [] }
  }

  /** 强制走 DOM 重绘（canvas 合成带水印时的备选路径） */
  function analyzeDom() {
    var site = detectSite()
    var found = detectArtboard()
    if (!found) return { site: site, kind: 'none', boards: [] }
    return {
      site: site,
      kind: 'dom',
      boards: [
        {
          kind: 'dom',
          node: found.el,
          width: Math.max(1, found.el.offsetWidth),
          height: Math.max(1, found.el.offsetHeight)
        }
      ]
    }
  }

  function describeAnalysis(analysis) {
    return {
      site: analysis.site,
      kind: analysis.kind,
      boards: analysis.boards.map(function (board) {
        if (analysis.kind === 'canvas') {
          return {
            size: board.width + '×' + board.height,
            layers: board.layers.length,
            hasContent: board.hasContent
          }
        }
        return {
          size: board.width + '×' + board.height,
          node: board.node ? String(board.node.className || board.node.id || board.node.tagName) : ''
        }
      })
    }
  }

  /* ────────────── 诊断 ────────────── */

  function dumpDiagnostics(analysis) {
    var canvases = []
    var list = document.querySelectorAll('canvas')
    for (var i = 0; i < list.length && i < 30; i++) {
      var canvas = list[i]
      var rect = canvas.getBoundingClientRect()
      var style = getComputedStyle(canvas)
      canvases.push({
        bitmap: canvas.width + 'x' + canvas.height,
        css: Math.round(rect.width) + 'x' + Math.round(rect.height),
        at: Math.round(rect.left) + ',' + Math.round(rect.top),
        display: style.display,
        pointerEvents: style.pointerEvents,
        opacity: style.opacity,
        hint: nodeHint(canvas).slice(0, 100),
        hasContent: canvasHasContent(canvas)
      })
    }

    var domCandidates = []
    if (document.body) {
      var nodes = document.body.querySelectorAll('div, main, section, article')
      var scored = []
      for (var j = 0; j < nodes.length; j++) {
        var el = nodes[j]
        if (el.closest && el.closest('#' + HOST_ID)) continue
        var width = el.offsetWidth
        var height = el.offsetHeight
        if (width < 240 || height < 240) continue
        var score = scoreArtboard(el, width, height)
        if (score < 4) continue
        var rect = el.getBoundingClientRect()
        scored.push({
          score: score,
          layout: width + 'x' + height,
          css: Math.round(rect.width) + 'x' + Math.round(rect.height),
          scale: width ? +(rect.width / width).toFixed(3) : 1,
          hint: nodeHint(el).slice(0, 100),
          images: el.querySelectorAll('img, svg').length
        })
      }
      scored.sort(function (a, b) {
        return b.score - a.score
      })
      domCandidates = scored.slice(0, 6)
    }

    return {
      url: location.href,
      viewport: window.innerWidth + 'x' + window.innerHeight,
      analysis: describeAnalysis(analysis),
      canvases: canvases,
      domCandidates: domCandidates
    }
  }

  /* ────────────── 渲染成 PNG ────────────── */

  function toPngBlob(canvas) {
    return new Promise(function (resolve, reject) {
      try {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob)
          else reject(new Error('画布像素受跨域素材限制'))
        }, 'image/png')
      } catch (error) {
        reject(error)
      }
    })
  }

  function dataUrlToBlob(dataUrl) {
    return fetch(dataUrl).then(function (response) {
      return response.blob()
    })
  }

  function composeCanvasLayers(board) {
    var canvas = document.createElement('canvas')
    canvas.width = board.width
    canvas.height = board.height
    var ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('创建画布失败')

    board.layers.forEach(function (layer) {
      var source = layer.node
      try {
        ctx.drawImage(
          source,
          0, 0, source.width, source.height,
          layer.x, layer.y, layer.width, layer.height
        )
      } catch (error) {
        /* 单层绘制失败不影响其它层 */
      }
    })
    return canvas
  }

  /** 找非透明像素的包围盒，用于裁掉 infinite-canvas 的空白工作区 */
  function contentBounds(canvas) {
    try {
      var sampleW = Math.min(256, canvas.width)
      var sampleH = Math.max(1, Math.round((canvas.height * sampleW) / canvas.width))
      var probe = document.createElement('canvas')
      probe.width = sampleW
      probe.height = sampleH
      var ctx = probe.getContext('2d')
      ctx.drawImage(canvas, 0, 0, sampleW, sampleH)
      var data = ctx.getImageData(0, 0, sampleW, sampleH).data

      var minX = sampleW
      var minY = sampleH
      var maxX = -1
      var maxY = -1
      for (var y = 0; y < sampleH; y++) {
        for (var x = 0; x < sampleW; x++) {
          if (data[(y * sampleW + x) * 4 + 3] > 8) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      if (maxX < 0) return null

      var ratioX = canvas.width / sampleW
      var ratioY = canvas.height / sampleH
      var left = Math.max(0, Math.floor(minX * ratioX))
      var top = Math.max(0, Math.floor(minY * ratioY))
      return {
        x: left,
        y: top,
        width: Math.max(1, Math.min(canvas.width - left, Math.ceil((maxX - minX + 1) * ratioX))),
        height: Math.max(1, Math.min(canvas.height - top, Math.ceil((maxY - minY + 1) * ratioY)))
      }
    } catch (error) {
      return null
    }
  }

  /**
   * 粗包围盒换算回原图会有几像素误差，还会带上 alpha 1~7 的半透明残边
   * （查看器按白底合成就是一圈白边）。在粗结果附近按原始像素精修一次。
   *
   * 只认「上下左右都有内容」的实心像素：参考线、标尺刻度这类 1px 细线
   * 会被直接忽略，不会再把包围盒撑到窗口边缘。
   */
  function refineContentBounds(canvas, bounds) {
    try {
      var pad = 12
      var x0 = Math.max(0, bounds.x - pad)
      var y0 = Math.max(0, bounds.y - pad)
      var x1 = Math.min(canvas.width, bounds.x + bounds.width + pad)
      var y1 = Math.min(canvas.height, bounds.y + bounds.height + pad)
      var width = x1 - x0
      var height = y1 - y0
      if (width <= 2 || height <= 2) return bounds

      var data = canvas.getContext('2d').getImageData(x0, y0, width, height).data

      function solid(x, y) {
        return data[(y * width + x) * 4 + 3] > 12
      }

      var minX = width
      var minY = height
      var maxX = -1
      var maxY = -1

      for (var y = 1; y < height - 1; y++) {
        var row = y * width
        for (var x = 1; x < width - 1; x++) {
          var index = (row + x) * 4
          if (data[index + 3] <= 12) continue
          if (
            data[index - 4 + 3] <= 12 ||
            data[index + 4 + 3] <= 12 ||
            data[index - width * 4 + 3] <= 12 ||
            data[index + width * 4 + 3] <= 12
          ) {
            continue
          }
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
      if (maxX < 0) return bounds

      // 实心像素天然比真实边缘内缩 1px，补回来
      var left = Math.max(0, x0 + minX - 1)
      var top = Math.max(0, y0 + minY - 1)
      var right = Math.min(canvas.width - 1, x0 + maxX + 1)
      var bottom = Math.min(canvas.height - 1, y0 + maxY + 1)

      return {
        x: left,
        y: top,
        width: right - left + 1,
        height: bottom - top + 1
      }
    } catch (error) {
      return bounds
    }
  }

  var SOLID_SAMPLE_WIDTH = 160

  /**
   * 开启标尺/参考线后，刻度与辅助线会贴到画布最上、最左边缘，
   * 普通包围盒会被撑满整块画布，裁剪直接失效。
   *
   * 设计本体是一块「实心」区域，标尺刻度、参考线都是细线。
   * 这里在缩样图上求「全内容像素组成的最大矩形」，
   * 细线无法构成大片实心区域，自然被排除。
   */
  function solidContentRect(canvas) {
    try {
      var sampleW = Math.min(SOLID_SAMPLE_WIDTH, canvas.width)
      var sampleH = Math.max(1, Math.round((canvas.height * sampleW) / canvas.width))
      var probe = document.createElement('canvas')
      probe.width = sampleW
      probe.height = sampleH
      var ctx = probe.getContext('2d')
      ctx.drawImage(canvas, 0, 0, sampleW, sampleH)
      var data = ctx.getImageData(0, 0, sampleW, sampleH).data

      var mask = new Uint8Array(sampleW * sampleH)
      for (var i = 0; i < mask.length; i++) {
        mask[i] = data[i * 4 + 3] > 8 ? 1 : 0
      }

      var heights = new Int32Array(sampleW)
      var stack = []
      var best = { x: 0, y: 0, width: 0, height: 0, area: 0 }

      for (var y = 0; y < sampleH; y++) {
        var row = y * sampleW
        for (var x = 0; x < sampleW; x++) {
          heights[x] = mask[row + x] ? heights[x] + 1 : 0
        }

        stack.length = 0
        for (var col = 0; col <= sampleW; col++) {
          var h = col < sampleW ? heights[col] : 0
          var start = col
          while (stack.length && stack[stack.length - 1].h > h) {
            var top = stack.pop()
            var area = top.h * (col - top.x)
            if (area > best.area) {
              best = {
                x: top.x,
                y: y - top.h + 1,
                width: col - top.x,
                height: top.h,
                area: area
              }
            }
            start = top.x
          }
          stack.push({ x: start, h: h })
        }
      }

      if (!best.area) return null

      var ratioX = canvas.width / sampleW
      var ratioY = canvas.height / sampleH
      return {
        x: best.x * ratioX,
        y: best.y * ratioY,
        width: best.width * ratioX,
        height: best.height * ratioY
      }
    } catch (error) {
      return null
    }
  }

  /**
   * 缩样得到的矩形会多算/少算半个采样格。按「整行/整列的内容占比」
   * 在窗口内向真实边缘贴合（最多一个格子），不会无限外扩。
   */
  function snapSolidRect(canvas, rect) {
    try {
      var cell = canvas.width / SOLID_SAMPLE_WIDTH
      var pad = Math.max(2, Math.ceil(cell * 2))
      var x0 = Math.max(0, Math.floor(rect.x) - pad)
      var y0 = Math.max(0, Math.floor(rect.y) - pad)
      var x1 = Math.min(canvas.width, Math.ceil(rect.x + rect.width) + pad)
      var y1 = Math.min(canvas.height, Math.ceil(rect.y + rect.height) + pad)
      var width = x1 - x0
      var height = y1 - y0
      if (width <= 0 || height <= 0) return null

      var data = canvas.getContext('2d').getImageData(x0, y0, width, height).data

      function rowCoverage(y) {
        var count = 0
        var offset = y * width
        for (var x = 0; x < width; x++) {
          if (data[(offset + x) * 4 + 3] > 12) count++
        }
        return count / width
      }

      function colCoverage(x) {
        var count = 0
        for (var y = 0; y < height; y++) {
          if (data[(y * width + x) * 4 + 3] > 12) count++
        }
        return count / height
      }

      var top = Math.max(0, Math.round(rect.y) - y0)
      var bottom = Math.min(height - 1, Math.round(rect.y + rect.height) - 1 - y0)
      var left = Math.max(0, Math.round(rect.x) - x0)
      var right = Math.min(width - 1, Math.round(rect.x + rect.width) - 1 - x0)
      var limit = Math.max(4, Math.ceil(cell * 1.5))
      var i

      // 缩样格天然会多算/少算半个格子：先向外贴到真实边缘，再向内收掉零星半透明格
      for (i = 0; i < limit && top > 0; i++) {
        if (rowCoverage(top - 1) < 0.6) break
        top--
      }
      for (i = 0; i < limit && bottom < height - 1; i++) {
        if (rowCoverage(bottom + 1) < 0.6) break
        bottom++
      }
      for (i = 0; i < limit && left > 0; i++) {
        if (colCoverage(left - 1) < 0.6) break
        left--
      }
      for (i = 0; i < limit && right < width - 1; i++) {
        if (colCoverage(right + 1) < 0.6) break
        right++
      }

      for (i = 0; i < limit && top < bottom; i++) {
        if (rowCoverage(top) >= 0.6) break
        top++
      }
      for (i = 0; i < limit && bottom > top; i++) {
        if (rowCoverage(bottom) >= 0.6) break
        bottom--
      }
      for (i = 0; i < limit && left < right; i++) {
        if (colCoverage(left) >= 0.6) break
        left++
      }
      for (i = 0; i < limit && right > left; i++) {
        if (colCoverage(right) >= 0.6) break
        right--
      }

      return {
        x: x0 + left,
        y: y0 + top,
        width: right - left + 1,
        height: bottom - top + 1
      }
    } catch (error) {
      return null
    }
  }

  /**
   * 包围盒被细线撑开时（标尺、参考线），改用实心内容矩形。
   * 实心区域明显更小时才替换，避免影响正常的整幅设计。
   */
  function resolveCropRect(canvas, bounds) {
    var canvasArea = canvas.width * canvas.height
    var boundsArea = bounds ? bounds.width * bounds.height : 0

    if (bounds && boundsArea < canvasArea * 0.55) {
      return refineContentBounds(canvas, bounds)
    }

    var solid = solidContentRect(canvas)
    if (!solid) return bounds ? refineContentBounds(canvas, bounds) : bounds
    var snapped = snapSolidRect(canvas, solid)
    if (!snapped) return bounds ? refineContentBounds(canvas, bounds) : bounds

    var solidArea = snapped.width * snapped.height
    if (solidArea <= canvasArea * 0.02 || solidArea > canvasArea * 0.95) {
      return bounds ? refineContentBounds(canvas, bounds) : bounds
    }
    if (bounds && solidArea >= boundsArea * 0.9) return refineContentBounds(canvas, bounds)

    console.log('[原图导出] 包围盒被细线撑开，改用实心内容矩形裁剪', {
      canvas: canvas.width + 'x' + canvas.height,
      bounds: bounds,
      solid: snapped
    })
    return snapped
  }

  /** 解码图片地址后判断是否整块透明，null = 无解 */
  function imageBlankState(src) {
    return new Promise(function (resolve) {
      var settled = false
      var timer = setTimeout(function () {
        if (settled) return
        settled = true
        resolve(null)
      }, 8000)

      var img = new Image()
      img.onload = function () {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(probeBlank(img))
      }
      img.onerror = function () {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(null)
      }
      img.src = src
    })
  }

  function konvaResult(board, dataUrl) {
    return imageBlankState(dataUrl).then(function (blank) {
      if (blank === true) throw new Error('Konva 重绘结果为空')
      return dataUrlToBlob(dataUrl).then(function (blob) {
        return { blob: blob, width: board.width, height: board.height, missingAssets: [] }
      })
    })
  }

  function renderCanvasViaKonva(board) {
    return askPage('konva', { targetWidth: board.width }, 4000).then(function (res) {
      var stages = (res.stages || []).filter(function (stage) {
        return stage.dataUrl
      })
      if (!stages.length) throw new Error('未获取到 Konva 画布')
      stages.sort(function (a, b) {
        return b.width * b.height - a.width * a.height
      })
      return konvaResult(board, stages[0].dataUrl)
    })
  }

  async function renderDomBoard(node, onProgress) {
    var result = await TDS.renderArtboard(node)
    onProgress && onProgress({ phase: 'rendered', missingAssets: result.missingAssets || [] })
    if (probeBlank(result.canvas) === true) throw new Error('DOM 重绘结果为空')
    return {
      blob: await toPngBlob(result.canvas),
      width: result.width,
      height: result.height,
      missingAssets: result.missingAssets || []
    }
  }

  async function exportBoard(analysis, board, onProgress) {
    if (analysis.kind === 'dom') {
      return renderDomBoard(board.node, onProgress)
    }

    var errors = []

    // 1) 直接合成画布位图
    try {
      var composite = composeCanvasLayers(board)
      var blank = probeBlank(composite)
      if (blank === true) throw new Error('画布位图为空')

      // infinite-canvas 会把设计画在整个工作区里，裁掉透明边只留设计本体
      var output = composite
      var bounds = resolveCropRect(composite, contentBounds(composite))
      if (
        bounds &&
        (bounds.x > 0 ||
          bounds.y > 0 ||
          bounds.width < composite.width - 1 ||
          bounds.height < composite.height - 1)
      ) {
        output = document.createElement('canvas')
        output.width = bounds.width
        output.height = bounds.height
        output
          .getContext('2d')
          .drawImage(composite, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height)
      }

      console.log('[原图导出] 裁剪结果', {
        canvas: composite.width + 'x' + composite.height,
        crop: bounds,
        output: output.width + 'x' + output.height
      })

      return {
        blob: await toPngBlob(output),
        width: output.width,
        height: output.height,
        missingAssets: []
      }
    } catch (error) {
      errors.push(error.message)
    }

    // 2) Konva 按原始尺寸重绘
    try {
      return await renderCanvasViaKonva(board)
    } catch (error) {
      errors.push(error.message)
    }

    // 3) DOM 栅格化兜底
    var found = detectArtboard()
    if (found) {
      try {
        return await renderDomBoard(found.el, onProgress)
      } catch (error) {
        errors.push(error.message)
      }
    }

    console.warn('[原图导出] 导出失败', describeAnalysis(analysis), errors)
    throw new Error('导出内容为空（' + errors.join('；') + '），请刷新页面后重试')
  }

  /* ────────────── 保存 ────────────── */

  function sanitize(name) {
    return String(name || '')
      .replace(/[\\/:*?"<>|\r\n\t]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function buildFilename(site, file, index, total) {
    var title = sanitize((document.title || '').replace(/[-_|｜].*$/, ''))
    if (!title) title = SITE_NAMES[site] || '设计'
    title = title.slice(0, 48)
    var suffix = total > 1 ? '-' + (index + 1) : ''
    return title + '-' + file.width + 'x' + file.height + suffix + '.png'
  }

  function saveBlob(blob, filename) {
    var url = URL.createObjectURL(blob)
    var link = document.createElement('a')
    link.href = url
    link.download = filename
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(function () {
      URL.revokeObjectURL(url)
    }, 60000)
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms)
    })
  }

  async function exportAll(analysis, hooks) {
    hooks = hooks || {}
    var files = []

    console.log('[原图导出] 识别结果', describeAnalysis(analysis))
    console.log('[原图导出] 诊断信息（复制这段发给开发者）\n' + JSON.stringify(dumpDiagnostics(analysis)))
    askPage('textures', {}, 3000).then(
      function (res) {
        console.log('[原图导出] WebGL 纹理（复制这段发给开发者）\n' + JSON.stringify(res.textures))
      },
      function () {
        /* 页面未注入主世界脚本时忽略 */
      }
    )

    for (var i = 0; i < analysis.boards.length; i++) {
      if (hooks.onProgress) hooks.onProgress({ phase: 'render', index: i, total: analysis.boards.length })
      var file = await exportBoard(analysis, analysis.boards[i], hooks.onProgress)
      file.filename = buildFilename(analysis.site, file, i, analysis.boards.length)
      files.push(file)
    }

    for (var j = 0; j < files.length; j++) {
      if (hooks.onProgress) hooks.onProgress({ phase: 'save', index: j, total: files.length })
      saveBlob(files[j].blob, files[j].filename)
      if (j < files.length - 1) await delay(400)
    }

    return files
  }

  TDS.detectSite = detectSite
  TDS.isEditorPage = isEditorPage
  TDS.siteName = function (site) {
    return SITE_NAMES[site] || '设计'
  }
  TDS.analyze = analyze
  TDS.analyzeDom = analyzeDom
  TDS.exportAll = exportAll
})()
