const toggle = document.getElementById("toggle");
const downloadBtn = document.getElementById("downloadBtn");
const preview = document.getElementById("preview");
const statusEl = document.getElementById("status");

chrome.storage.sync.get({ enabled: true }, (result) => {
  toggle.checked = result.enabled;
});

toggle.addEventListener("change", () => {
  chrome.storage.sync.set({ enabled: toggle.checked });
});

// 向当前标签页的内容脚本查询可下载的大图地址
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab?.id) {
    statusEl.textContent = "无法获取当前标签页";
    return;
  }

  chrome.tabs.sendMessage(tab.id, { type: "getDownloadInfo" }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      statusEl.textContent = "当前页面未检测到大图";
      return;
    }

    downloadBtn.disabled = false;
    downloadBtn.dataset.url = res.url;
    downloadBtn.dataset.filename = res.filename;
    preview.src = res.url;
    preview.style.display = "block";
    statusEl.textContent = res.filename;
    statusEl.title = res.filename;
  });
});

downloadBtn.addEventListener("click", () => {
  const url = downloadBtn.dataset.url;
  if (!url) return;

  chrome.runtime.sendMessage({
    type: "downloadImage",
    url,
    filename: downloadBtn.dataset.filename || undefined,
  });
});
