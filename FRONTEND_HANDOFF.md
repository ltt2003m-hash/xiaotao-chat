# 小涛移动前端交接报告

截至 2026-12-04，小涛现有 M1/M2 引擎已接入移动优先的 Web App。当前交付达到浏览器验收阶段，正式发布仍需完成真机测试和项目的 M6 门禁。

| 交接项 | 对应版本 |
| --- | --- |
| 仓库与功能分支 | `ltt2003m-hash/xiaotao-chat` · `codex/companion-conversation-ui` |
| M1/M2 基线 | `7e76fae` |
| 对话状态与全屏面对面 | `c1181fe` |
| 移动体验、加密档案和 PWA | `ca58238` |
| 产品行为与发布方案 | [RELEASE.md](./RELEASE.md) |

## 已交付与代码入口

| 模块 | 用户体验与实现位置 |
| --- | --- |
| 对话和全屏面对面 | 聊天与舞台共享对话状态，文字回复结束后仍可停止正在播放的朗读。面对面模式保留当前画布，支持实时字幕、Esc 退出和焦点归还。[App.jsx](./src/ui-react/App.jsx) · [对话状态](./src/ui-react/lib/conversationActivity.js) · [StagePanel.jsx](./src/ui-react/components/StagePanel.jsx) |
| 移动首页和头像小窗 | 无需模型配置即可开始离线体验。折叠舞台后，头像小窗支持拖动和方向键停靠、隐藏及位置恢复。隐藏小窗或切到后台时暂停绘制，LivePhoto 的 WebGL 上下文丢失时显示静帧。[TimelineChat.jsx](./src/ui-react/components/TimelineChat.jsx) · [useAvatarDock.js](./src/ui-react/lib/useAvatarDock.js) · [头像驱动](./src/stage/avatarDriver.js) |
| 加密档案 | 导出和恢复当前角色对话与记忆，拦截错误口令或损坏文件。恢复前检查角色是否切换，恢复时保留永久遗忘记录。[archiveCrypto.js](./src/core/archiveCrypto.js) · [hermesMemory.js](./src/core/hermesMemory.js) |
| 生产构建和离线更新 | 按需加载设置、角色工坊、记忆和玩法抽屉。Service Worker 按构建版本缓存完整外壳，新版本下载完成后等待用户刷新。根路径和仓库子路径均可离线重载。[vite.config.js](./vite.config.js) · [sw.js](./sw.js) · [main.jsx](./src/main.jsx) |

后续接入模型、语音或玩法时，从 [引擎接口](./HANDOFF.md) 和 [视觉规范](./DESIGN.md) 开始。心理危机护栏须继续先于模型请求与玩法处理，导出流程须维持密钥清理规则。

## 验收结果

| 检查 | 实测结果 |
| --- | --- |
| 核心与本地网关 | Node 22 下 `npm run test:core` 97/97 通过。FastAPI 网关单元测试 15/15 通过。 |
| 生产构建 | `npm run build` 通过。主入口约 446 kB，gzip 约 146 kB。 |
| 浏览器专项 | Chromium `320×700`、`390×844`、`1440×900` 通过，覆盖首屏、日夜主题、小窗停靠、全屏退出与焦点归还、静帧降级和断网重载。手机与桌面均通过模拟流式回复转朗读和停止朗读检查。 |
| 浏览器档案与生产门禁 | 加密档案往返恢复、篡改和错误口令拦截、版本化 Service Worker 与构建大小门禁均通过。 |
| 全量 E2E | 33 通过、12 失败、0 执行错误。各层通过数依次为 14/19、14/15、3/6、2/5。 |

## 接手后复验

使用 Node.js 22。在仓库根目录安装依赖、运行核心测试、构建并启动本机预览。

```sh
npm ci
npm run test:core
npm run build
npm run preview
```

在另一个终端用项目的 Python 环境安装 Playwright，执行浏览器专项。截图将写入本地 `docs/verification/release-ui`。

```sh
python -m pip install playwright
python -m playwright install chromium
python tests/release_ui.py --base-url http://127.0.0.1:4173/ --screenshots-dir docs/verification/release-ui
```

完整 E2E 建议在 Linux 或 WSL 中运行。在同一环境启动预览并安装网关依赖，Linux 缺少 Chromium 系统库时使用 `python -m playwright install --with-deps chromium`。

```sh
python -m pip install -r server/requirements.txt
python -m unittest discover -s server/tests -v
python -m tests.e2e.run_e2e --tier all --base-url http://127.0.0.1:4173/ --timeout-ms 12000 --workers 3 --json-out docs/verification/release-ui/e2e.json
```

现有全量 E2E 的进程清理依赖 `os.getpgid` 和 `os.killpg`。本轮 Windows 验收使用本机临时适配处理进程退出，原测试断言保持原样。仓库内的浏览器专项 `tests/release_ui.py` 可直接在 Windows 运行。

## 发布前待办

| 顺序 | 剩余工作与验收依据 |
| --- | --- |
| 1 · 真机验收 | iOS Safari 和 Android Chrome 检查添加到主屏、软键盘与安全区、麦克风授权、系统中文朗读、退到后台再恢复、断网重开。用计划发布的模型和网关验证真实连接、断线和恢复。 |
| 2 · M3 记忆深化 | 补长对话增量压缩、记忆强度与置顶、召回溯源。`T1_09`、`T4_04`。 |
| 3 · M4 玩法 | 补小游戏、纪念拍立得、双角色客厅及各自的安全与数据隔离检查。`T1_13`–`T1_15`、`T2_07`、`T3_03`–`T3_05`、`T4_01`、`T4_03`。 |
| 4 · M5 与 M6 | 补按承诺回访及共同生活手账。`T1_17`，以及跨阶段的 `T1_09`、`T3_05`。按 [PROJECT.md](./PROJECT.md) 完成 45/45、双视口日夜验收和 M6 发布检查。 |

仓库的 Pages 工作流在 `main` 收到推送时自动构建部署，也支持手动触发。正式发布时，用 HTTPS 托管完整 `dist/`，保持网页、静态文件、清单和 Service Worker 位于同一应用路径。部署流程应保留构建生成的 `dist/sw.js`。详见 [Pages 工作流](./.github/workflows/deploy.yml)。
