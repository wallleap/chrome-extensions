(function () {
  "use strict";

  // 详情页中带有素材 ID 的容器（新旧两版页面）
  const ID_SELECTOR = ".__2p__B98x, .QzLweiwl";

  // 查看器中展示大图的图片元素
  const IMAGE_SELECTORS = [
    ".OPWXbLYw img",
    ".Wa6mMsQV img",
    ".vYzIMzy2 img",
    ".VFtkdxbR img",
    ".PBVOckbr img",
    "img.vYzIMzy2",
    "#imageViewerWrapper img",
    'img[alt="查看图片"]',
  ];

  // 兜底找图时的最小面积，避免把列表缩略图当成大图
  const MIN_IMAGE_AREA = 240 * 240;

  // id -> { url, type } | "loading"
  const detailCache = new Map();

  // 去水印开关状态（默认开启，与脚本原默认值一致）
  let enabled = true;

  // 当前无水印高清图信息
  let currentDetail = null;
  let currentDetailId = null;
  let downloadButton = null;

  chrome.storage.sync.get({ enabled: true }, (result) => {
    enabled = result.enabled;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "sync" || !changes.enabled) return;
    enabled = changes.enabled.newValue !== false;
    if (!enabled) restoreImages();
    updateDownloadButtonPosition();
  });

  function getMaterialId() {
    const container = document.querySelector(ID_SELECTOR);
    if (!container) return null;
    const match = container.innerText.match(/ID[:：]\s*(\d+)/i);
    return match ? match[1] : null;
  }

  function requestMaterialDetail(id) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: "fetchMaterialDetail", id }, (res) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!res || !res.ok) {
          reject(new Error(res?.error || "素材详情请求失败"));
          return;
        }
        resolve(res.detail);
      });
    });
  }

  function buildFileName(altText, url) {
    let base = (altText || "").trim();
    if (!base || base === "查看图片") base = "花瓣图片";
    base =
      base
        .replace(/[\\/:*?"<>|\r\n]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60) || "花瓣图片";

    let ext = "png";
    try {
      const match = new URL(url).pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
      if (match) ext = match[1].toLowerCase();
    } catch (error) {
      // URL 解析失败时使用默认扩展名
    }

    return `${base}.${ext}`;
  }

  // 去掉图片地址里的 _fwXXXwebp 缩放后缀，拿到更清晰的图
  function processImageUrl(url) {
    return (url || "").replace(/_fw\d+webp/, "");
  }

  // 页面本身声明的图片地址（大图不是 <img> 时的兜底）
  function getPageImageUrl() {
    const node =
      document.querySelector('meta[property="og:image"]') ||
      document.querySelector('meta[name="og:image"]') ||
      document.querySelector('link[rel="image_src"]');
    return node?.content || node?.href || "";
  }

  function getDownloadUrl(img) {
    if (currentDetail?.url) return currentDetail.url;

    const raw = img?.currentSrc || img?.src || getPageImageUrl();
    const url = processImageUrl(raw);
    return /^(https?:|data:image)/i.test(url) ? url : null;
  }

  // 找到当前页面中可见面积最大的目标图片（即查看器里的大图）
  function getVisibleTargetImage() {
    let best = null;
    let bestArea = 0;

    const consider = (img) => {
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;
      if (rect.right <= 0 || rect.left >= window.innerWidth) return;

      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = img;
        bestArea = area;
      }
    };

    IMAGE_SELECTORS.forEach((selector) => {
      document.querySelectorAll(selector).forEach(consider);
    });

    // 详情页固定选择器失效时，退化为在页面所有图片里找最大的一张
    const isDetailPage =
      location.pathname.startsWith("/pins/") ||
      !!document.querySelector(ID_SELECTOR);
    if (bestArea < MIN_IMAGE_AREA && isDetailPage) {
      document.querySelectorAll("img").forEach(consider);
    }

    return bestArea >= MIN_IMAGE_AREA ? best : null;
  }

  function updateDownloadButtonPosition() {
    const btn = downloadButton;
    if (!btn) return;

    if (!enabled) {
      btn.style.display = "none";
      return;
    }

    const img = getVisibleTargetImage();
    const url = getDownloadUrl(img);
    if (!enabled || !url) {
      btn.style.display = "none";
      return;
    }

    const size = 40;
    const gap = 8;

    // 优先吸附到大图；大图不是 <img> 时用查看器容器或页面右上角兜底
    let rect = img ? img.getBoundingClientRect() : null;
    if (!rect || rect.width < size * 1.5 || rect.height < size * 1.5) {
      const viewer = document.querySelector("#imageViewerWrapper");
      rect = viewer ? viewer.getBoundingClientRect() : null;
    }

    if (!rect || rect.width < size * 1.5 || rect.height < size * 1.5) {
      if (!location.pathname.startsWith("/pins/")) {
        btn.style.display = "none";
        return;
      }
      btn.style.top = `${gap + 80}px`;
      btn.style.left = `${window.innerWidth - size - 24}px`;
      btn.style.display = "flex";
      return;
    }

    const top = Math.min(
      Math.max(gap, rect.top + gap),
      window.innerHeight - size - gap
    );
    const left = Math.min(
      Math.max(gap, rect.right - size - gap),
      window.innerWidth - size - gap
    );

    btn.style.top = `${top}px`;
    btn.style.left = `${left}px`;
    btn.style.display = "flex";
  }

  function ensureDownloadButton() {
    if (downloadButton) return downloadButton;

    const btn = document.createElement("div");
    btn.className = "nw-download-btn";
    btn.title = "下载无水印高清图";
    btn.style.cssText =
      "position:fixed;top:0;left:0;z-index:2147483647;display:none;" +
      "width:40px;height:40px;border-radius:50%;" +
      "background:rgba(255,255,255,0.9);box-shadow:0 2px 8px rgba(0,0,0,0.2);" +
      "align-items:center;justify-content:center;user-select:none;" +
      "cursor:pointer;transition:transform 0.15s;";
    btn.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#333" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/></svg>';
    btn.addEventListener("mouseenter", () => {
      btn.style.transform = "scale(1.08)";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.transform = "scale(1)";
    });
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();

      if (!enabled) return;

      const img = getVisibleTargetImage();
      const url = getDownloadUrl(img);
      if (!url) return;

      chrome.runtime.sendMessage({
        type: "downloadImage",
        url,
        filename: buildFileName(img?.alt || document.title, url),
      });
    });

    document.body.appendChild(btn);
    downloadButton = btn;

    window.addEventListener("scroll", updateDownloadButtonPosition, true);
    window.addEventListener("resize", updateDownloadButtonPosition);
    setInterval(updateDownloadButtonPosition, 500);

    return btn;
  }

  function applyDetail(detail) {
    // 只有图片素材才替换为无水印高清图
    if (!detail || detail.type !== "image" || !detail.url) return;

    currentDetail = detail;
    ensureDownloadButton();

    IMAGE_SELECTORS.forEach((selector) => {
      document.querySelectorAll(selector).forEach((img) => {
        if (img.src === detail.url) return;

        // 记录被替换前的原始地址，便于关闭开关时还原
        if (img.dataset.nwReplacedUrl !== img.src) {
          img.dataset.nwOriginalSrc = img.src;
          const srcset = img.getAttribute("srcset");
          if (srcset) img.dataset.nwOriginalSrcset = srcset;
        }
        img.dataset.nwReplacedUrl = detail.url;

        img.src = detail.url;
        img.removeAttribute("srcset");
      });
    });

    updateDownloadButtonPosition();
  }

  function restoreImages() {
    currentDetail = null;

    IMAGE_SELECTORS.forEach((selector) => {
      document.querySelectorAll(selector).forEach((img) => {
        const originalSrc = img.dataset.nwOriginalSrc;
        if (!originalSrc) return;

        img.src = originalSrc;
        if (img.dataset.nwOriginalSrcset) {
          img.setAttribute("srcset", img.dataset.nwOriginalSrcset);
        }
        delete img.dataset.nwOriginalSrc;
        delete img.dataset.nwOriginalSrcset;
        delete img.dataset.nwReplacedUrl;
      });
    });
  }

  function handleUpdate() {
    if (!enabled) return;

    const id = getMaterialId();

    // 切换到其它素材时清除旧的高清图地址，避免下载到上一张
    if (id !== currentDetailId) {
      currentDetailId = id;
      currentDetail = null;
      updateDownloadButtonPosition();
    }

    if (!id) return;

    const cached = detailCache.get(id);
    if (cached === "loading") return;
    if (cached) {
      applyDetail(cached);
      return;
    }

    detailCache.set(id, "loading");
    requestMaterialDetail(id)
      .then((detail) => {
        detailCache.set(id, detail);
        applyDetail(detail);
      })
      .catch(() => {
        // 失败后清除缓存，便于页面变化时重试
        detailCache.delete(id);
      });
  }

  // 供扩展弹窗查询当前可下载的大图
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "getDownloadInfo") return;

    const img = getVisibleTargetImage();
    const url = getDownloadUrl(img);
    if (!url) {
      sendResponse({ ok: false });
      return;
    }

    sendResponse({
      ok: true,
      url,
      filename: buildFileName(img?.alt || document.title, url),
    });
  });

  new MutationObserver(handleUpdate).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  window.addEventListener("load", handleUpdate);
  setInterval(handleUpdate, 1000);
  handleUpdate();

  // 免费素材没有详情接口，也需要提前创建下载按钮
  ensureDownloadButton();
})();
