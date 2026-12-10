const MATERIAL_DETAIL_TIMEOUT = 10000;

// 获取素材详情，解析出无水印预览图地址
async function fetchMaterialDetail(id) {
  const response = await fetch(
    `https://gd.huaban.com/editor/design?id=${encodeURIComponent(id)}`,
    { signal: AbortSignal.timeout(MATERIAL_DETAIL_TIMEOUT) }
  );

  if (!response.ok) {
    throw new Error(`素材详情请求失败（${response.status}）`);
  }

  const html = await response.text();
  const scriptMatch = html.match(
    /window\.__SSR_TEMPLATE\s*=\s*(\{[\s\S]*?\})(?:;|\s*<\/script>)/
  );
  if (!scriptMatch) {
    throw new Error("未找到素材详情数据");
  }

  const ssrData = JSON.parse(scriptMatch[1]);
  if (!ssrData?.preview?.url) {
    throw new Error("素材详情缺少预览图地址");
  }

  return {
    url: ssrData.preview.url,
    type: ssrData.type,
  };
}

// 内容脚本无法跨域请求 gd.huaban.com，由扩展后台代发
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "downloadImage" && message.url) {
    chrome.downloads.download(
      {
        url: message.url,
        filename: message.filename || undefined,
        saveAs: false,
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        sendResponse({ ok: true, downloadId });
      }
    );
    return true;
  }

  if (message?.type !== "fetchMaterialDetail" || !message.id) return;

  fetchMaterialDetail(String(message.id))
    .then((detail) => sendResponse({ ok: true, detail }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});
