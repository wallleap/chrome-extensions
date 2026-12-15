/**
 * 运行在页面主世界（MAIN world）。
 *
 * 仅做两件事，都不改写站点自身逻辑：
 *   1. 与油猴入口脚本握手：收到 `tds-ext-ping` 就回 `tds-ext-pong`，让脚本保持静默
 *   2. 提供主世界才拿得到的能力：
 *      · Konva 舞台按目标尺寸重新渲染（矢量/文字更清晰）
 *      · 以页面身份（带 cookie）抓取素材图片，绕过画布跨域污染
 */
(function () {
  'use strict'

  var CHANNEL = '__tds_export__'

  /* ── 握手 ── */
  function replyPong() {
    try {
      window.dispatchEvent(new CustomEvent('tds-ext-pong'))
    } catch (error) {
      /* 页面环境异常时忽略 */
    }
  }
  replyPong()
  window.addEventListener('tds-ext-ping', replyPong)

  /* ── WebGL 画布保底 ──
     3D 渲染器的绘制缓冲默认在合成后清空，稍后再读画布就是纯透明。
     在页面创建上下文之前打开 preserveDrawingBuffer，渲染结果不变、但可被导出。 */
  try {
    var proto = HTMLCanvasElement.prototype
    var rawGetContext = proto.getContext
    proto.getContext = function (type, attributes) {
      if (typeof type === 'string' && /webgl/i.test(type)) {
        try {
          var attrs = {}
          if (attributes) {
            for (var key in attributes) attrs[key] = attributes[key]
          }
          attrs.preserveDrawingBuffer = true
          return rawGetContext.call(this, type, attrs)
        } catch (error) {
          /* 参数异常时退回原始调用 */
        }
      }
      return rawGetContext.apply(this, arguments)
    }
  } catch (error) {
    /* 极端环境不支持改写时忽略 */
  }

  /* ── 高分辨率渲染（仅稿定这类 infinite-canvas WebGL 编辑器） ──
     画布位图 = CSS 尺寸 × devicePixelRatio，把 dpr 提到 3，
     设计就能按接近原始尺寸的像素渲染，导出时再裁掉空白边。 */
  var IS_GAODING = location.hostname.indexOf('gaoding') > -1
  if (IS_GAODING) {
    try {
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        get: function () {
          return 3
        }
      })
    } catch (error) {
      /* 无法改写时保持原样 */
    }
  }

  /* ── WebGL 纹理记录 / 水印纹理剔除 ── */
  var TEXTURES = []
  var WATERMARK_RE = /watermark|water-mark|water_mark|shuiyin/i
  var textureVerdicts = new WeakMap()

  /**
   * 抽样纹理像素，判断是不是「水印层」：
   * 大面积透明、内容稀疏地铺满整张、且几乎无彩色（白/灰线条与文字）。
   * 返回统计值，调用方据此决定是否剔除。
   */
  function textureStats(source) {
    try {
      var size = 64
      var probe = document.createElement('canvas')
      probe.width = size
      probe.height = size
      var ctx = probe.getContext('2d')
      ctx.drawImage(source, 0, 0, size, size)
      var data = ctx.getImageData(0, 0, size, size).data

      var transparent = 0
      var visible = 0
      var gray = 0
      var alphaSum = 0
      var cells = new Array(64).fill(0)

      for (var i = 0; i < size * size; i++) {
        var p = i * 4
        var alpha = data[p + 3]
        var x = i % size
        var y = Math.floor(i / size)
        if (alpha < 8) {
          transparent++
          continue
        }
        visible++
        alphaSum += alpha
        var r = data[p]
        var g = data[p + 1]
        var b = data[p + 2]
        if (Math.abs(r - g) < 25 && Math.abs(g - b) < 25 && Math.abs(r - b) < 25) gray++
        cells[Math.min(7, Math.floor(y / 8)) * 8 + Math.min(7, Math.floor(x / 8))]++
      }

      var spread = 0
      for (var c = 0; c < cells.length; c++) if (cells[c] > 0) spread++

      return {
        transparent: +(transparent / (size * size)).toFixed(2),
        spread: +(spread / 64).toFixed(2),
        gray: visible ? +(gray / visible).toFixed(2) : 0,
        alpha: visible ? Math.round(alphaSum / visible) : 0
      }
    } catch (error) {
      return null
    }
  }

  function looksLikeWatermark(info, stats) {
    if (!stats) return false
    var width = info.width || 0
    var height = info.height || 0
    // 只处理「整幅图层」级别的纹理，文字条（宽而扁）和普通素材不误伤
    if (Math.min(width, height) < 400) return false
    var ratio = width / height
    if (ratio < 0.25 || ratio > 4) return false
    if (width * height < 200000) return false

    return stats.transparent >= 0.6 && stats.spread >= 0.7 && stats.gray >= 0.85
  }

  function describeTextureSource(source, args) {
    try {
      if (!source) return null
      if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
        return {
          kind: 'img',
          url: String(source.currentSrc || source.src || '').slice(0, 200),
          width: source.naturalWidth,
          height: source.naturalHeight
        }
      }
      if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
        return { kind: 'canvas', width: source.width, height: source.height }
      }
      if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
        return { kind: 'bitmap', width: source.width, height: source.height }
      }
      if (typeof ImageData !== 'undefined' && source instanceof ImageData) {
        return { kind: 'imagedata', width: source.width, height: source.height }
      }
      if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(source)) {
        return { kind: 'pixels', width: args[3], height: args[4] }
      }
    } catch (error) {
      /* 忽略 */
    }
    return null
  }

  function transparentTextureArgs(args, info) {
    // 保持原尺寸，只把内容换成全透明，避免影响几何布局
    var width = Math.max(1, info.width || 1)
    var height = Math.max(1, info.height || 1)
    if (args.length === 6) {
      var canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      return [args[0], args[1], args[2], args[3], args[4], canvas]
    }
    if (args.length === 9) {
      var copy = Array.prototype.slice.call(args)
      copy[8] = new Uint8Array(width * height * 4)
      return copy
    }
    return args
  }

  function patchTextureUpload(proto) {
    if (!proto || proto.__tdsTexPatched) return
    try {
      var raw = proto.texImage2D
      proto.texImage2D = function () {
        var args = arguments
        try {
          var source = args[args.length - 1]
          var info = describeTextureSource(source, args)
          if (info) {
            var suppress = !!(info.url && WATERMARK_RE.test(info.url))

            if (source && (info.kind === 'canvas' || info.kind === 'bitmap')) {
              var verdict
              try {
                verdict = textureVerdicts.get(source)
              } catch (error) {
                verdict = undefined
              }
              if (verdict === undefined) {
                var stats = textureStats(source)
                verdict = { stats: stats, wm: looksLikeWatermark(info, stats) }
                try {
                  textureVerdicts.set(source, verdict)
                } catch (error) {
                  /* 无法缓存时每次都重新判断 */
                }
                info.stats = stats
                info.wm = verdict.wm
                if (TEXTURES.length < 300) TEXTURES.push(info)
              }
              if (verdict && verdict.wm) suppress = true
            } else if (TEXTURES.length < 300) {
              TEXTURES.push(info)
            }

            if (suppress) return raw.apply(this, transparentTextureArgs(args, info))
          }
        } catch (error) {
          /* 记录失败不影响渲染 */
        }
        return raw.apply(this, args)
      }
      proto.__tdsTexPatched = true
    } catch (error) {
      /* 忽略 */
    }
  }

  try {
    if (window.WebGLRenderingContext) patchTextureUpload(window.WebGLRenderingContext.prototype)
    if (window.WebGL2RenderingContext) patchTextureUpload(window.WebGL2RenderingContext.prototype)
  } catch (error) {
    /* 忽略 */
  }

  /* ── 主世界能力 ── */
  function findKonvaStages() {    try {
      var konva = window.Konva
      if (konva && Array.isArray(konva.stages)) return konva.stages.slice()
    } catch (error) {
      /* 忽略 */
    }
    return []
  }

  function exportKonvaStage(stage, targetWidth) {
    var width = stage.width()
    var height = stage.height()
    var ratio = 1
    if (targetWidth > 0 && width > 0) ratio = Math.max(1, targetWidth / width)
    return stage.toDataURL({ pixelRatio: ratio, mimeType: 'image/png' })
  }

  function exportKonva(targetWidth) {
    var stages = findKonvaStages()
    if (!stages.length) throw new Error('未发现 Konva 舞台')
    return stages.map(function (stage) {
      return {
        width: stage.width(),
        height: stage.height(),
        dataUrl: exportKonvaStage(stage, targetWidth)
      }
    })
  }

  function fetchAsDataUrl(url) {
    return fetch(url, { credentials: 'include', mode: 'cors' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status)
        return response.blob()
      })
      .then(function (blob) {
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
      })
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window) return
    var data = event.data
    if (!data || data.__tds !== CHANNEL || data.dir !== 'to-page') return
    if (typeof data.id !== 'string') return

    var id = data.id

    function respond(payload) {
      payload.__tds = CHANNEL
      payload.dir = 'to-content'
      payload.id = id
      window.postMessage(payload, '*')
    }

    try {
      if (data.action === 'konva') {
        respond({ ok: true, stages: exportKonva(data.targetWidth) })
        return
      }
      if (data.action === 'textures') {
        respond({ ok: true, textures: TEXTURES.slice(0, 300) })
        return
      }
      if (data.action === 'fetch') {
        fetchAsDataUrl(String(data.url)).then(
          function (dataUrl) {
            respond({ ok: true, dataUrl: dataUrl })
          },
          function (error) {
            respond({ ok: false, error: error.message })
          }
        )
        return
      }
      respond({ ok: false, error: '未知指令' })
    } catch (error) {
      respond({ ok: false, error: error.message })
    }
  })
})()
