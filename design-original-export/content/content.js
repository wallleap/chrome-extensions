/**
 * 页面内入口：编辑器右下角的「导出设计图」胶囊 + 导出面板。
 * 同时回应油猴入口脚本的握手（tds-ext-ping → tds-ext-pong），避免脚本重复提示装扩展。
 */
(function () {
  'use strict'

  var TDS = window.__TDS
  if (!TDS) return

  var HOST_ID = 'tds-export-root'

  var mounted = false
  var expanded = false
  var running = false
  var host = null
  var shadow = null
  var wrap = null
  var analysis = null
  var retries = 0

  var CSS = [
    ':host{all:initial}',
    '.tds-wrap{position:fixed;right:20px;bottom:140px;z-index:2147482000;',
    'font:13px/1.55 system-ui,-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;',
    'color:#0b1220;-webkit-font-smoothing:antialiased}',

    '.tds-pill{display:flex;align-items:center;gap:9px;height:44px;padding:0 18px 0 14px;',
    'background:#fff;border-radius:999px;cursor:pointer;user-select:none;',
    'box-shadow:0 10px 30px -14px rgba(11,18,32,.38),0 0 0 1px #e4e9f2;',
    'transition:transform .2s cubic-bezier(.32,.72,0,1),box-shadow .2s cubic-bezier(.32,.72,0,1)}',
    '.tds-pill:hover{transform:translateY(-1px);',
    'box-shadow:0 16px 36px -16px rgba(11,18,32,.45),0 0 0 1px #d4dcea}',
    '.tds-pill:focus-visible{outline:2px solid #2563eb;outline-offset:3px}',
    '.tds-pill-ic{width:22px;height:22px;flex:0 0 auto;display:block;shape-rendering:geometricPrecision}',
    '.tds-pill-tx{font-weight:700;font-size:13.5px;letter-spacing:-.01em;white-space:nowrap}',

    '.tds-shell{position:relative;width:246px;padding:7px;border-radius:20px;background:#fff;',
    'box-shadow:0 24px 56px -26px rgba(11,18,32,.4),0 0 0 1px #e4e9f2;',
    'animation:tds-pop .2s cubic-bezier(.32,.72,0,1)}',
    '@keyframes tds-pop{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:none}}',
    '@media (prefers-reduced-motion: reduce){.tds-shell{animation:none}.tds-pill{transition:none}}',
    '.tds-core{padding:14px;border-radius:14px;background:#f6f8fc;',
    'box-shadow:inset 0 0 0 1px #e4e9f2,inset 0 1px 0 rgba(255,255,255,.9)}',
    '.tds-kicker{font:10px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
    'letter-spacing:.16em;text-transform:uppercase;color:#667085;margin-bottom:6px}',
    '.tds-title{font-weight:800;font-size:15px;letter-spacing:-.02em;line-height:1.25;margin-bottom:6px}',
    '.tds-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;color:#667085;font-size:11.5px;margin-bottom:12px}',
    '.tds-meta b{color:#0b1220;font-weight:600}',
    '.tds-sep{color:#c3cad8}',
    '.tds-go{width:100%;height:36px;border:0;border-radius:999px;cursor:pointer;',
    'color:#fff;font:600 12.5px/1 inherit;background:#2563eb;box-shadow:0 1px 2px rgba(37,99,235,.28);',
    'transition:background .2s,transform .2s,box-shadow .2s}',
    '.tds-go:hover{background:#1d4ed8;transform:translateY(-1px);',
    'box-shadow:0 10px 22px -12px rgba(37,99,235,.75),0 1px 2px rgba(37,99,235,.3)}',
    '.tds-go:active{transform:none}',
    '.tds-go:focus-visible{outline:2px solid #2563eb;outline-offset:2px}',
    '.tds-go[disabled]{background:#b9c6e4;cursor:default;transform:none;box-shadow:none}',
    '.tds-alt{width:100%;margin-top:8px;padding:0;border:0;background:none;color:#667085;',
    'font-size:11px;cursor:pointer;text-align:center}',
    '.tds-alt:hover{color:#2563eb;text-decoration:underline}',
    '.tds-status{margin-top:9px;font-size:11.5px;line-height:1.5;color:#667085;word-break:break-word}',
    '.tds-status.is-run{color:#2563eb}',
    '.tds-status.is-ok{color:#067647}',
    '.tds-status.is-warn{color:#b54708}',
    '.tds-status.is-error{color:#b42318}',
    '.tds-close{position:absolute;top:11px;right:12px;width:22px;height:22px;border:0;',
    'border-radius:999px;background:transparent;color:#98a2b3;font-size:15px;line-height:1;',
    'cursor:pointer;padding:0;display:flex;align-items:center;justify-content:center;',
    'transition:background .15s,color .15s}',
    '.tds-close:hover{background:#eef2f9;color:#475467}'
  ].join('')

  function brandTile() {
    return (
      '<svg class="tds-pill-ic" width="22" height="22" viewBox="0 0 128 128" aria-hidden="true" focusable="false">' +
      '<defs><linearGradient id="tds-ico-g" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#518EF5"/><stop offset="1" stop-color="#2152D9"/>' +
      '</linearGradient></defs>' +
      '<rect width="128" height="128" rx="28" fill="url(#tds-ico-g)"/>' +
      '<rect x="31" y="29" width="66" height="21" rx="9" fill="#fff"/>' +
      '<rect x="56" y="48" width="16" height="47" rx="8" fill="#fff"/>' +
      '</svg>'
    )
  }

  /* ────────────── 渲染 ────────────── */

  function renderPill() {
    if (!wrap) return
    wrap.innerHTML =
      '<div class="tds-pill" role="button" tabindex="0" title="导出原始尺寸 PNG">' +
      brandTile() +
      '<span class="tds-pill-tx">导出设计图</span>' +
      '</div>'

    var pill = wrap.querySelector('.tds-pill')
    pill.addEventListener('click', expand)
    pill.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        expand()
      }
    })
  }

  function renderCard() {
    if (!wrap) return
    wrap.innerHTML =
      '<div class="tds-shell">' +
      '<button class="tds-close" title="收起" aria-label="收起">×</button>' +
      '<div class="tds-core">' +
      '<div class="tds-kicker">原始尺寸 · PNG</div>' +
      '<div class="tds-title">导出设计图</div>' +
      '<div class="tds-meta">' +
      '<b class="tds-site"></b><span class="tds-sep">·</span><span class="tds-size">识别中…</span>' +
      '</div>' +
      '<button class="tds-go">导出 PNG</button>' +
      '<button class="tds-alt" title="画布合成仍带水印时，改用图层重绘">画面不对？改用 DOM 重绘</button>' +
      '<div class="tds-status">导出时请不要切换标签页</div>' +
      '</div>' +
      '</div>'

    wrap.querySelector('.tds-close').addEventListener('click', collapse)
    wrap.querySelector('.tds-go').addEventListener('click', startExport)
    wrap.querySelector('.tds-alt').addEventListener('click', function () {
      if (running) return
      analysis = TDS.analyzeDom()
      if (!analysis.boards.length) {
        setStatus('没找到可重绘的 DOM 画板', 'error')
        return
      }
      updateMeta()
      startExport()
    })
    updateMeta()
  }

  function setStatus(text, kind) {
    if (!wrap) return
    var node = wrap.querySelector('.tds-status')
    if (!node) return
    node.textContent = text
    node.className = 'tds-status' + (kind ? ' is-' + kind : '')
  }

  function setMeta(site, sizeText) {
    if (!wrap) return
    var siteNode = wrap.querySelector('.tds-site')
    var sizeNode = wrap.querySelector('.tds-size')
    if (siteNode) siteNode.textContent = site
    if (sizeNode) sizeNode.textContent = sizeText
  }

  function updateMeta() {
    if (!analysis) return
    var siteName = TDS.siteName(analysis.site)
    var boards = analysis.boards || []

    if (!boards.length) {
      setMeta(siteName, '未识别到画板')
      return
    }

    var first = boards[0]
    var text = boards.length > 1 ? boards.length + ' 张画板 · ' + first.width + '×' + first.height : first.width + '×' + first.height
    setMeta(siteName, text)
  }

  /* ────────────── 分析 ────────────── */

  function refreshAnalysis() {
    try {
      analysis = TDS.analyze()
    } catch (error) {
      analysis = { site: TDS.detectSite(), kind: 'none', boards: [] }
    }
    updateMeta()

    var boardCount = analysis.boards ? analysis.boards.length : 0
    if (!boardCount) {
      setStatus('正在识别画板，请稍候…', 'run')
    } else if (!running) {
      setStatus('导出时请不要切换标签页')
    }

    if (!boardCount && retries < 5) {
      retries++
      setTimeout(function () {
        if (!expanded) return
        refreshAnalysis()
      }, 1500)
    }
    return boardCount
  }

  /* ────────────── 导出 ────────────── */

  function startExport() {
    if (running) return

    var boardCount = analysis && analysis.boards ? analysis.boards.length : 0
    if (!boardCount) boardCount = refreshAnalysis()

    if (!boardCount) {
      setStatus('还没识别到画板，请等设计加载完成后再点一次', 'error')
      return
    }

    var button = wrap.querySelector('.tds-go')
    running = true
    if (button) {
      button.disabled = true
      button.textContent = '导出中…'
    }
    setStatus('正在渲染…', 'run')

    TDS.exportAll(analysis, { onProgress: handleProgress })
      .then(function (files) {
        var missing = 0
        files.forEach(function (file) {
          missing += file.missingAssets ? file.missingAssets.length : 0
        })
        if (missing) {
          setStatus('已保存 ' + files.length + ' 个文件，' + missing + ' 个素材因跨域限制未能载入', 'warn')
        } else {
          var first = files[0]
          setStatus('已保存 ' + files.length + ' 个文件（' + first.width + '×' + first.height + '）', 'ok')
        }
      })
      .catch(function (error) {
        setStatus(error && error.message ? error.message : '导出失败，请刷新页面重试', 'error')
      })
      .then(function () {
        running = false
        if (!wrap) return
        var btn = wrap.querySelector('.tds-go')
        if (btn) {
          btn.disabled = false
          btn.textContent = '再次导出'
        }
      })
  }

  function handleProgress(info) {
    if (!info) return
    if (info.phase === 'render') {
      setStatus(info.total > 1 ? '正在渲染第 ' + (info.index + 1) + '/' + info.total + ' 张…' : '正在渲染…', 'run')
    } else if (info.phase === 'save') {
      setStatus('正在保存…', 'run')
    }
  }

  /* ────────────── 展开 / 收起 ────────────── */

  function expand() {
    if (!mounted || expanded) return
    expanded = true
    retries = 0
    renderCard()
    refreshAnalysis()
  }

  function collapse() {
    if (!mounted) return
    expanded = false
    renderPill()
  }

  /* ────────────── 挂载 ────────────── */

  function mount(force) {
    if (!document.body) return false

    var site = TDS.detectSite()
    if (!site || !TDS.isEditorPage(site)) return false
    if (mounted && !force) return true

    if (!host) {
      host = document.createElement('div')
      host.id = HOST_ID
      shadow = host.attachShadow({ mode: 'open' })
      shadow.innerHTML = '<style>' + CSS + '</style><div class="tds-wrap"></div>'
      wrap = shadow.querySelector('.tds-wrap')
    }

    if (host.parentNode !== document.body) document.body.appendChild(host)

    var wasExpanded = expanded
    mounted = true
    if (wasExpanded) {
      renderCard()
      retries = 0
      refreshAnalysis()
    } else {
      renderPill()
    }
    return true
  }

  /* 单页应用切路由时补挂一次，入口不能丢 */
  function tick() {
    var site = TDS.detectSite()
    if (!site || !TDS.isEditorPage(site)) {
      if (host && host.parentNode) host.parentNode.removeChild(host)
      mounted = false
      expanded = false
      return
    }
    if (!mounted || !host || host.parentNode !== document.body) {
      mount(true)
    }
  }

  /* ────────────── 握手 ────────────── */

  function pong() {
    try {
      window.dispatchEvent(new CustomEvent('tds-ext-pong'))
    } catch (error) {
      /* 忽略 */
    }
  }

  window.addEventListener('tds-ext-ping', pong)
  pong()

  /* ────────────── 与扩展弹窗通信 ────────────── */

  chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
    if (!message) return

    if (message.type === 'tds:status') {
      var site = TDS.detectSite()
      var supported = !!site && TDS.isEditorPage(site)
      var info = supported ? TDS.analyze() : null
      sendResponse({
        ok: true,
        supported: supported,
        site: site,
        siteName: site ? TDS.siteName(site) : '',
        boards: info ? info.boards.length : 0,
        size: info && info.boards.length ? info.boards[0].width + '×' + info.boards[0].height : ''
      })
      return
    }

    if (message.type === 'tds:open') {
      if (!mount(true)) {
        sendResponse({ ok: false, error: '当前页面不是支持的编辑器' })
        return
      }
      expand()
      startExport()
      sendResponse({ ok: true })
    }
  })

  /* ────────────── 启动 ────────────── */

  if (!mount()) {
    // 页面还没加载到编辑器路由，稍后重试
    var tries = 0
    var timer = setInterval(function () {
      tries++
      if (mount() || tries > 20) clearInterval(timer)
    }, 1000)
  }

  setInterval(tick, 2000)
})()
