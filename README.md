# chrome-extensions
Chrome 扩展收集

## 如何使用

克隆本仓库到本地

```sh
git clone --recurse-submodules https://github.com/wallleap/chrome-extensions.git
```

Chrome 进入 <chrome://extensions/>，打开右上角【开发者模式】，点击【加载未打包的扩展程序】，按需选择本仓库下扩展的目录

## 扩展目录

### iconfont-helper

`iconfont.cn` 全选、反选、单选图标，一键下载 svg。

使用：目录即扩展源码，`chrome://extensions` 开启开发者模式后【加载未打包的扩展程序】选择 `iconfont-helper`；打开 iconfont.cn 图标页面，点击工具栏扩展图标，全选/反选后点击【下载选中图标】即可。

### huaban-nowatermark

花瓣去水印：自动把花瓣「商用无忧」素材替换为无水印高清预览图，并提供悬浮下载按钮与弹窗预览下载。

使用：目录即扩展源码，`chrome://extensions` 开启开发者模式后【加载未打包的扩展程序】选择 `huaban-nowatermark`；打开花瓣详情页即可生效，修改代码后需重新加载扩展并刷新页面。

### design-original-export

稿定设计 / 图怪兽（818ps）/ 创客贴 编辑器的原图导出助手：在编辑器右下角提供「导出设计图」入口，按原始画布尺寸导出 PNG，多画板作品逐页导出。

使用：目录即扩展源码，`chrome://extensions` 开启开发者模式后【加载未打包的扩展程序】选择 `design-original-export`；打开任一站点编辑器页面，右下角出现「导出设计图」胶囊，展开后点【导出 PNG】即可。首次导出若提示素材缺失，可在扩展弹窗中授权读取站外图片后重试。

说明：按编辑器的渲染方式走三条路——canvas 位图合成、Konva 舞台原始尺寸重绘、纯 DOM 图层重绘（图片、文本、渐变、圆角、旋转）。多画板逐页导出，导出前会校验内容非空，控制台输出 `[原图导出]` 识别与诊断日志。

稿定（gaoding）是 WebGL 单画布（`infinite-canvas`）渲染，水印直接画在像素里，因此做了专用适配：注入时把 `devicePixelRatio` 提到 3 让画布按高分辨率渲染，导出时自动裁掉透明工作区只留设计本体，并在 `texImage2D` 上传纹理时按像素特征识别水印层、替换为同尺寸全透明纹理。判据分两类：整幅/元素级水印看「大面积透明 + 稀疏铺满 + 纯灰白 + 可见像素平均 alpha ≤ 90」的极淡图层，平铺水印（斜线网格）则结合 `REPEAT` 环绕模式与小尺寸灰白纹理判定。开启标尺/参考线时，刻度与辅助线会贴到画布边缘把普通包围盒撑满整块画布，此时改用「实心内容像素组成的最大矩形」定位设计本体，并按行/列内容占比贴合到真实边缘，1px 细线不会再把裁剪范围拉大。实测导出约 1130×2436 的无水印 PNG。注意该分辨率来自本地渲染而非服务器原图，且编辑时画布按 3 倍渲染会略增资源占用。

### [cat-catch](https://github.com/xifangczy/cat-catch)

视频/其他资源嗅探下载，可筛选并列出当前页面的资源。

使用：根目录即扩展源码，【加载未打包的扩展程序】选择 `cat-catch` 即可，也可从 [Chrome 商店](https://chrome.google.com/webstore/detail/jfedfbgedapdagkghmgibemcoggfppbb) 安装；需 Chromium 内核 93 以上（完整功能建议 104+），更多说明见 [用户文档](https://o2bmm.gitbook.io/cat-catch/)。

### [ZeroOmega](https://github.com/zero-peak/ZeroOmega)

浏览器代理。本目录为源码，需先构建，不能直接加载。

使用：可直接从 [Chrome 商店](https://chromewebstore.google.com/detail/pfnededegaaopdmhkdmcofjmoldfiped) 安装（Firefox 用 [附加组件商店](https://addons.mozilla.org/en-US/firefox/addon/zeroomega/)），或在 [Releases](https://github.com/zero-peak/ZeroOmega/releases) 下载 `.crx`/`.xpi` 离线安装。本地构建加载（需 Node.js ≥ 20）：在 `zero-omega/omega-build` 下依次执行 `npm run deps`、`npm run dev`、`npm run build`，然后加载 `zero-omega/omega-target-chromium-extension/build` 目录。

### [Save My Tabs](https://github.com/salvoventura/save-my-tabs)

一键把当前窗口（或所有窗口）的标签页保存到书签文件夹，支持自动保存、定时清理旧存档、快捷键等，方便随时恢复未看完的网页。

本地加载时选择 `save-my-tabs/src` 目录（`manifest.json` 在该目录下），无需构建。

使用：安装扩展后点击工具栏中的 **Save my tabs!** 图标，在弹窗中选择已有书签文件夹，或输入/选择新文件夹名，点击 **Save my tabs** 保存当前窗口标签页；点击右侧的 **Save All Windows** 可按窗口分别保存所有窗口。在 `chrome://extensions/shortcuts`（Firefox 为 `about:addons` 中的快捷键管理）可配置快捷键，Firefox 默认 `Ctrl+Shift+S`。更多设置（自动保存、保存位置、关闭标签页等）在弹窗右上角的齿轮中配置。

### [AntiDebug_Breaker](https://github.com/0xsdeo/AntiDebug_Breaker)

基于 Hook_JS 的前端 JS 逆向与渗透信息收集辅助扩展：绕过无限 Debugger、Hook CryptoJS/JSEncrypt/SM-crypto 等加密库、Hook 请求头/Cookie/Storage、检测运行时间差反调试、清除 Vue 路由守卫、激活 Vue Devtools 等。

使用：根目录即扩展源码，`chrome://extensions` 开启开发者模式后加载未打包的扩展程序即可，也可从 [Chrome 商店](https://chromewebstore.google.com/detail/antidebug-breaker/opkclndfcbafdaecbbaklefnaadopcln) 安装。开启/关闭脚本后需刷新页面生效；暂不支持 Firefox；更新插件时需先移除旧版再导入新版。

## 免责申明

本仓库仅供学习交流
如果觉得有扩展侵犯了您的权益，请 <a href="mailto:vonnelu@163.com">点击发送邮件</a> 联系本人删除
