/**
 * 后台：代内容脚本取素材图片（内容脚本拿不到跨域图片像素时走这里），
 * 结果以 data URL 返回，画进 canvas 不会污染。
 */

const MAX_IMAGE_BYTES = 12 * 1024 * 1024

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  const chunks = []
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)))
  }
  return btoa(chunks.join(''))
}

async function fetchImageAsDataUrl(url) {
  if (!/^(https?:|data:|blob:)/i.test(url)) throw new Error("不支持的图片地址")

  if (/^data:/i.test(url)) return url

  const response = await fetch(url, { credentials: "include" })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)

  const blob = await response.blob()
  if (blob.size > MAX_IMAGE_BYTES) throw new Error("图片体积过大")

  return `data:${blob.type || "image/png"};base64,${toBase64(await blob.arrayBuffer())}`
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "tds:fetchImage" || !message.url) return

  fetchImageAsDataUrl(String(message.url))
    .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
    .catch((error) => sendResponse({ ok: false, error: error.message }))

  return true
})
