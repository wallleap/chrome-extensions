const SITE_NAMES = {
  gaoding: "稿定设计",
  "818ps": "图怪兽",
  chuangkit: "创客贴",
};

const stateEl = document.getElementById("state");
const goEl = document.getElementById("go");
const grantEl = document.getElementById("grant");

let currentTabId = null;

function setState(text) {
  stateEl.textContent = text;
}

function detectSite(url) {
  if (!url) return "";
  if (url.indexOf("gaoding.com") > -1) return "gaoding";
  if (url.indexOf("818ps.com") > -1) return "818ps";
  if (url.indexOf("chuangkit.com") > -1) return "chuangkit";
  return "";
}

function queryStatus(tab) {
  chrome.tabs.sendMessage(tab.id, { type: "tds:status" }, (res) => {
    if (chrome.runtime.lastError || !res) {
      setState("请刷新编辑器页面后再试");
      return;
    }
    if (!res.supported) {
      setState("当前页面不是编辑器页面，打开设计后再试");
      return;
    }

    if (!res.boards) {
      setState(SITE_NAMES[res.site] + " · 还没识别到画板，进入设计后点下方按钮");
    } else {
      setState(SITE_NAMES[res.site] + " · " + res.boards + " 张画板 · " + res.size);
    }
    goEl.disabled = false;
  });
}

function init() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab) {
      setState("未找到当前标签页");
      return;
    }
    currentTabId = tab.id;

    if (!detectSite(tab.url || "")) {
      setState("当前页面不是支持的编辑器");
      return;
    }
    queryStatus(tab);
  });
}

goEl.addEventListener("click", () => {
  if (currentTabId == null) return;

  goEl.disabled = true;
  goEl.textContent = "已发送，请查看页面右下角";

  chrome.tabs.sendMessage(currentTabId, { type: "tds:open" }, (res) => {
    if (chrome.runtime.lastError || !res || !res.ok) {
      setState("页面未响应，请刷新编辑器后重试");
      goEl.disabled = false;
      goEl.textContent = "导出当前设计";
      return;
    }
    window.close();
  });
});

grantEl.addEventListener("click", () => {
  chrome.permissions.request({ origins: ["<all_urls>"] }, (granted) => {
    if (!granted) {
      grantEl.textContent = "未授权，素材可能缺失";
      return;
    }
    grantEl.textContent = "已授权";
    setTimeout(() => {
      grantEl.hidden = true;
    }, 1200);
  });
});

chrome.permissions.contains({ origins: ["<all_urls>"] }, (has) => {
  if (has) grantEl.hidden = true;
});

init();
