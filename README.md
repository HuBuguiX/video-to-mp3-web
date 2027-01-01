# 视频转 MP3（跨平台纯本地离线 Web App / PWA）

专为手机端（iPhone Safari / 安卓浏览器）和电脑端打造的零广告、纯本地视频转 MP3 工具，与 `https://sph.miuistore.com/` 配合实现「下载视频号/抖音 → 去掉片尾 → 转成音箱兼容 MP3」的一站式傻瓜体验。

## 核心特点

1. **下载入口自动容错与更新（防链接失效）**：
   - 默认主入口为 `https://sph.miuistore.com/`，并已内置同站长官方新版移动端入口（`https://www.convry.com/video/sph/home`）及多组实测可用备用源。
   - **三层防失效机制**：
     1. **客户端自动探测与故障转移**：打开网页自动拉取最新 `sources.json` 并探测连通性，主入口不可达时自动切换至下一个可用入口。
     2. **页面内一键换源与自寻新站**：遇到主站维护，点「打不开？换下个入口」立即切换；也可点「自动搜最新下载站」或手动贴入新网址置顶。
     3. **自动巡检与新链接发现脚本**（`scripts/refresh-sources.mjs` + `.github/workflows/refresh-sources.yml`）：部署到 GitHub Pages 并启用定时工作流后，每天自动做真实页面健康检查、跟踪主站新域名跳转、并在可用源不足时自动检索验证新站写回 `sources.json`，手机桌面图标下次打开自动更新，无需重装。
2. **纯本地离线转码（视频绝不上传服务器）**：
   - 浏览器原生 `AudioContext` 提取并硬件解码音轨 + Web Worker 内置 `@breezystack/lamejs`（169 KB，零外部 CDN）编码为高兼容性纯 **CBR MP3**（单声道 128 kbps / 立体声 192 kbps，不写 VBR 头），兼容各类拉杆音箱/插卡音箱/车机。
   - 默认自动去掉视频结尾 **3 秒**（可调 0.5 秒步进 / 快捷预设 / 手动输入小数，自动记忆；另带折叠的「录屏去开头」选项），截断处自动加 20ms 柔和淡出消除爆音。
3. **手机端傻瓜式操作**：
   - 转好后每首支持 **「播放」「听结尾（直接播最后 5 秒检查片尾干不干净）」「改名」「发微信 / 保存」**（iOS / 现代安卓直接拉起原生系统分享菜单发微信或存「文件」App，电脑自动触发浏览器下载）。
   - 支持 PWA：在 iPhone Safari 打开一次点「分享 → 添加到主屏幕」，桌面即有绿色图标，后续断网也能转 MP3。

## 免费上线部署（给嫂子一个永久 HTTPS 网址）

整个 `web-app/` 目录就是纯静态文件（总大小约 **240 KB**，无需构建）：

- **方式 A（推荐，支持每日自动巡检更新链接）：GitHub Pages**
  1. 在 GitHub 新建一个仓库（Public 免费支持 Pages），将 `web-app/` 内的全部文件推送到仓库根目录。
  2. 在仓库 `Settings → Pages` 中启用从 `main` 分支根目录部署，即获得免费 HTTPS 地址（`https://<用户名>.github.io/<仓库名>/`）。
  3. 仓库自带 `.github/workflows/refresh-sources.yml`，会自动每天巡检并在链接失效时自动发现并补入新源。
- **方式 B：Cloudflare Pages / 任意静态服务器**
  - 直接拖拽上传 `web-app/` 文件夹即可获得国内访问速度很好的免费 HTTPS 链接。

## 本地运行与自检

```powershell
# 本地巡检下载源
node scripts/refresh-sources.mjs --dry-run

# 本地启动静态预览（打开 http://127.0.0.1:4173）
python -m http.server 4173
```
