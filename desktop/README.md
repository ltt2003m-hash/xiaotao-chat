# 小涛桌面透明桌宠（Electron 轻量壳）

把小涛 3D 具身直接请到 Windows / macOS 桌面右下角：无边框透明置顶、支持鼠标穿透、系统托盘菜单，以及一键切换回完整工作台窗口。

## 两步快速启动（Windows / macOS / RTX 5060 Ti 桌面环境）

> 前置要求：已安装 Node.js 18+（推荐 Node.js 22）。

```bash
cd desktop
npm install && npm start
```

启动后默认会在主屏幕**右下角（360×500）**以透明无边框置顶窗口加载在线小涛页面：
`https://ltt2003m-hash.github.io/xiaotao-chat/?scene=rainy-home&mode=pet`

## 常用启动方式

| 命令 / 环境变量 | 说明 |
| --- | --- |
| `npm start` 或 `npm run start:pet` | 以透明桌宠模式启动，默认加载线上 GitHub Pages |
| `npm run start:local` | 以透明桌宠模式连接本地调试服务（`http://127.0.0.1:4173/?scene=rainy-home&mode=pet`） |
| `XIAOTAO_URL=http://127.0.0.1:4173/?scene=rainy-home&mode=pet npm start` | macOS / Linux 指定自定义加载地址 |
| `$env:XIAOTAO_URL="http://127.0.0.1:4173/?scene=rainy-home&mode=pet"; npm start` | Windows PowerShell 指定自定义加载地址 |

## 快捷键与托盘菜单

- **`Ctrl + Shift + P`**（macOS 为 **`Cmd + Shift + P`**）：全局快捷键，一键切换 **「透明桌宠态 ↔ 完整工作台窗口态」**。
- **系统托盘右键菜单**：
  - 切换透明桌宠 / 完整工作台
  - 窗口置顶开关
  - 鼠标穿透开关（开启后可穿透桌宠点击下方桌面/IDE，防误触）
  - 重置位置到右下角
  - 重新加载页面 / 退出

## 渲染端可用 API（`window.xiaotaoDesktop`）

通过 `preload.js` 的 `contextBridge` 安全暴露：
- `window.xiaotaoDesktop.isDesktop`（`true`）
- `window.xiaotaoDesktop.setIgnoreMouseEvents(ignore, { forward: true })`
- `window.xiaotaoDesktop.togglePetMode()`
- `window.xiaotaoDesktop.setAlwaysOnTop(flag)`
- `window.xiaotaoDesktop.moveWindow({ x, y } | { dx, dy })`
