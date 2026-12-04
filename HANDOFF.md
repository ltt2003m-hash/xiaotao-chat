# HANDOFF.md — `xiaotao-chat` 前端嵌入与工程交接报告

移动 Web App 发布候选的实现、测试结果和接手步骤见 [移动前端交接报告](./FRONTEND_HANDOFF.md)。下文记录 `main` 的 M1/M2 基线及原始引擎接口。

> **仓库**：`https://github.com/ltt2003m-hash/xiaotao-chat`（分支：`main`）
> **在线预览**：`https://ltt2003m-hash.github.io/xiaotao-chat/`
> **当前里程碑**：已完成 **V4 Sprint 1 + Sprint 2 + M1 + M2**，配套 **45 条 4 层黑盒 E2E 测试套件**已 5/5 验签就绪。
> **核心配套文档**：[DESIGN.md](./DESIGN.md)（视觉与工艺规范）、[PROJECT.md](./PROJECT.md)（44 项功能与 M1–M6 总纲）、[TEST_INFRA.md](./TEST_INFRA.md) & [TEST_READY.md](./TEST_READY.md)（E2E 门禁契约）。

---

## 一、当前交付成果总览

### 1. 已落地并验收通过的能力（Baseline + M1 + M2）
| 模块 | 核心文件 | 已实现能力 |
|---|---|---|
| **通用角色工坊 & Card v2** | `src/core/characterStore.js`<br>`src/ui-react/components/CharacterStudioDrawer.jsx` | 多角色隔离 CRUD、SillyTavern Card v2/v1 零密钥导入导出、每角色独立头像/VRM 资产、`faceRig`（眼/嘴/颈锚点）与 `voiceProfile` 持久化、可视化拖拽 + 方向键微调五官锚点编辑器 |
| **Hermes 长期记忆 & Dreaming 睡眠巩固** | `src/core/hermesMemory.js`<br>`src/core/dreamConsolidator.js`<br>`src/ui-react/components/MemoryDreamDrawer.jsx` | 每角色完全隔离的 `USER.md`（≤1375 字）/`MEMORY.md`（≤2200 字）/时间线/历史检索引擎、1-Tap 候选记忆卡、永久遗忘墓碑（0% 复活）、在线 LLM（支持自定义 Base URL 与本地无 Key Ollama）+ 离线启发式降级巩固、原子一键撤销 |
| **双通道 AI 路由与多模态视觉** | `src/adapters/modelAdapter.js`<br>`src/adapters/deepseekText.js`<br>`src/runtime/visionCapture.js`<br>`src/ui-react/components/SettingsModal.jsx` | 文本与视觉独立路由（`resolveModelRoute`）、OpenAI-Compatible 自定义 Base URL、提供商预设、本地无 Key Ollama、纯文本模型发图友好降级、内联 `[mood:...,expr:...]` 流式剥离与 A-Anchor 人设防漂移 |
| **具身舞台引擎（3 档驱动 + 截图）** | `src/stage/avatarDriver.js`<br>`src/stage/livePhotoDriver.js`<br>`src/stage/chibi25dDriver.js`<br>`src/stage/vrmDriver.js`<br>`src/stage/lipSync.js` | Tier A 单图动态 WebGL2 36×36 网格（基于 `faceRig` 逆封面投影、局域眨眼、弹簧阻尼抬头/视线跟随、打字前倾、轻拍反应）、2.5D 立绘模式、3D VRM 骨骼与相机控制、全驱动统一同步 `captureSnapshot()`（规避 WebGL `preserveDrawingBuffer: false` 黑图） |
| **语音输入 / 轻量 TTS / 免提通话** | `src/runtime/browserTts.js`<br>`src/runtime/voiceRecorder.js`<br>`src/runtime/handsFreeCall.js`<br>`src/adapters/wsBackend.js` | 浏览器直连分句 Web Speech TTS + 纯 JS 中文 5 元音合成口型包络（`<5ms` 同步打断、无 ReDoS 线性剥离）、统一 `start/stop` 录音门面、全双工 VAD 免提通话与回声抑制、HTTPS→`ws://` 混合内容自动诊断（`diagnoseWsUrl`）与 `wss://` 配对指引 |
| **一键离线体验 & 心理危机护栏** | `src/core/offlineDemoEngine.js`<br>`src/core/safetyGuardrail.js` | 零 Key 4 拍交互演示（多情绪流式编排、TTS+口型、真实 1-Tap 记忆卡、真实 Dreaming 与撤销）；独立前置心理危机熔断护栏（`12356` 等援助卡片、0% 日常口语误报、离线演示中保持最高优先级） |
| **4 插槽插件架构 + 3 个真实插件** | `src/core/pluginRegistry.js`<br>`src/plugins/{index,watchTogetherPlugin,focusPomodoroPlugin,lateNightSleepPlugin}.js`<br>`src/ui-react/plugins/PluginSlot.jsx` | `stage_toolbar` / `composer_dock` / `drawer_tab` / `stage_overlay` 全异常隔离挂载 + 4 个隔离钩子；已落地：**陪我看屏幕共感**（64×36 差分 + dHash64 + 2 阶段主动轻声搭话门控 + 一键隐私清空）、**专注番茄钟搭子**（25/50m + 验收卡 + Dreaming 同步）、**深夜伴眠**（自动夜色画布 + 雨声正弦渐弱 + 入睡自动 Dreaming） |
| **直达深链 & NFC/QR & 后端网关** | `src/core/deepLinkRouter.js`<br>`src/ui/nfcCardTool.js`<br>`server/` | 支持 `?char=<id\|name>&action=focus\|sleep\|checkin&minutes=&task=` 及 `?mode=pet` 透明桌宠；NTAG213 紧凑 URL 与离线 SVG 二维码；Python FastAPI 无状态语音/视觉网关（`/health`、`/api/capabilities`、`/v1/chat/completions`、`/ws/chat`） |

### 2. 当前测试与质量基线（全部实测通过）
- **Node 22 + Python 自动化单测与回归**：**111 / 111 PASS**
  - `tests/archive.test.mjs`：10/10（PBKDF2-210k + AES-256-GCM 加密与篡改拒收）
  - `tests/runner.mjs`：36/36（`stalePlayback=0`、`corruptedWrite=0`、`stopP95<=1ms`）
  - `tests/persona_regression.mjs --mode=offline`：10/10（底线 3/3）
  - `tests/v4_sprint1.test.mjs`：10/10
  - `tests/v4_sprint2.test.mjs`：7/7
  - `tests/v4_m1_routing_proactive.test.mjs`：9/9
  - `tests/v4_m2_embodiment_tts.test.mjs`：14/14
  - `server/tests/test_gateway.py`：15/15
- **黑盒 4 层 Playwright E2E 套件（`tests/e2e/`，共 45 条）**：
  - 当前结果：**30 PASS / 15 FAIL / 0 ERROR**
  - Baseline + M1 + M2 相关用例 **100% PASS**；剩余 15 条 FAIL 全部精准对应待实施的 **M3 / M4 / M5**（明细见下方第五节）。
- **构建与静态门禁**：`npm run build` 0 报错，`dist/assets/*.css` 中 `0` 处 `transition: all`，桌面 `1440×900` 与移动 `390×844` 均 `0px` 横向溢出、WCAG 2.1 AA/AAA 对比度达标。

---

## 二、如何嵌入到你的前端（给接手 AI 的集成指南）

本仓库采用**严格分层解耦**，你既可以整壳嵌入，也可以只抽取无头内核 + 舞台引擎嵌入到任意 React / Vue / 原生前端中。

### 方式 A：整壳嵌入（React 组件 / iframe / URL 直达）
1. **React 19 直接挂载**：
   参考 [src/main.jsx](./src/main.jsx)：引入 `./styles/app.css` 并渲染：
   ```jsx
   import { MotionConfig } from 'motion/react';
   import './styles/app.css';
   import { App } from './ui-react/App.jsx';

   <MotionConfig reducedMotion="user">
     <App />
   </MotionConfig>
   ```
   > **样式隔离提示**：`src/styles/app.css` 使用 `@import "tailwindcss" source("../");` 限定扫描范围，主题通过 `<html data-theme="night">` 在日间雪花石白（`#F6F5F2`）与夜间深炭墨（`#131417`）间切换。
2. **iframe / 独立子应用直达协议**：
   - 正常客厅：`https://<host>/`
   - 指定角色与仪式直达：`?char=char_xiaotao&action=focus&minutes=25&task=写方案`、`?action=sleep&minutes=30`、`?action=checkin`
   - 透明桌宠模式（如 Electron 悬浮窗）：`?mode=pet`（透明背景 + `.pet-drag-region` 拖拽区）

### 方式 B：无头引擎 + 具身舞台模块化嵌入（推荐深度定制前端）
核心业务逻辑全部为纯原生 ES Module（零 React 耦合、Node 22 可直接单测），按以下最小契约即可接入任意自定义 UI：

1. **初始化存储与角色**：
   ```js
   import { createCharacterStore } from './src/core/characterStore.js';
   import { createHermesMemoryStore, extractHeuristicCandidates } from './src/core/hermesMemory.js';
   import { runDreamConsolidation, createDreamLlmCaller } from './src/core/dreamConsolidator.js';

   const charStore = createCharacterStore();
   const hermes = createHermesMemoryStore();
   await Promise.all([charStore.init(), hermes.init()]);
   ```
2. **挂载具身舞台（Photo-to-Live / 2.5D / 3D VRM）**：
   ```js
   import { AVATAR_MODES, createAvatarDriverManager } from './src/stage/avatarDriver.js';
   import { createLivePhotoDriver } from './src/stage/livePhotoDriver.js';
   import { createChibi25dDriver } from './src/stage/chibi25dDriver.js';
   import { createVrmDriver } from './src/stage/vrmDriver.js';

   const avatarMgr = createAvatarDriverManager({
     drivers: {
       [AVATAR_MODES.LIVE_PHOTO]: createLivePhotoDriver({ photoSource: resolvedPhotoUrl }),
       [AVATAR_MODES.CHIBI_25D]: createChibi25dDriver(),
       [AVATAR_MODES.VRM_3D]: createVrmDriver()
     },
     initialMode: AVATAR_MODES.LIVE_PHOTO
   });
   await avatarMgr.mount(containerElement);
   // 驱动接口：
   // avatarMgr.setPose('idle' | 'towel' | 'soft')
   // avatarMgr.setExpression('neutral' | 'gentle' | 'proud' | 'blush' | 'listen')
   // avatarMgr.setVisemes({ open, aa, ih, ou, ee, oh })
   // avatarMgr.setFaceRig(character.faceRig)
   // const pngDataUrl = await avatarMgr.captureSnapshot({ width: 720, height: 720 })
   ```
3. **接入 TTS + 合成口型（无后端即可开口）**：
   ```js
   import { createBrowserTtsController } from './src/runtime/browserTts.js';
   const tts = createBrowserTtsController({
     onViseme: (v) => avatarMgr.setVisemes(v),
     onSpeakingChange: (speaking) => { /* 更新 UI */ }
   });
   // 说话：tts.speak(replyText, { voiceProfile: character.voiceProfile, emotion: currentExpr });
   // 同步打断（<5ms）：tts.stop();
   ```
4. **安全护栏 + 双通道模型路由 + 流式对话**：
   ```js
   import { evaluateUserInputSafety } from './src/core/safetyGuardrail.js';
   import { buildBoundedContext, getProviderConfig, resolveModelRoute } from './src/adapters/modelAdapter.js';
   import { createDeepSeekTextAdapter } from './src/adapters/deepseekText.js';

   // 1) 必须前置执行心理危机护栏，不可被任何人设或玩法覆盖
   const safety = evaluateUserInputSafety(userText);
   if (safety.triggered) { /* 直接展示 safety.replyText 与 safety.resources (12356)，不请求 LLM */ }

   // 2) 解析文本/视觉路由（自动支持 DeepSeek / 自定义 OpenAI-Compat / 本地 Ollama）
   const route = resolveModelRoute({ hasImage: Boolean(pendingImage), config: getProviderConfig(), wsReady });
   const bounded = buildBoundedContext({ personaPrompt, recentMessages, pendingImage, hermesUserMd, hermesMemoryMd, pluginContextHints });
   await deepseekAdapter.streamTurn({
     apiUrl: route.apiUrl,
     apiKey: route.apiKey,
     model: route.model,
     messages: bounded.messages,
     signal: abortController.signal,
     onAction: (evt) => { /* evt.payload: { mood, expr, action } */ },
     onChunk: (evt) => { /* evt.payload: { delta, text } */ },
     onDone: (evt) => { /* evt.payload: { text } */ },
     onError: (evt) => { /* evt.payload: { message } */ }
   });
   ```
5. **挂载自定义 UI 插件（4 标准插槽）**：
   通过 `createPluginRegistry()` 注册插件，并声明 `slots: ['stage_toolbar' | 'composer_dock' | 'drawer_tab' | 'stage_overlay']`；在宿主 UI 中使用 `<PluginSlotRenderer slot={...} plugins={plugins} context={...} customRenderers={...} />` 渲染，单个插件抛出异常会被 `PluginSlotErrorBoundary` 隔离。

---

## 三、开发与视觉红线（嵌入或续开发务必严守）

1. **视觉工艺规范（[DESIGN.md](./DESIGN.md)）**：
   - **禁止 `transition: all`**：全仓库 CSS/JSX 仅允许显式过渡（项目内置 `.tx-surface` / `.tx-transform`）。
   - **严格 4 层语义圆角**：仅用 `0 / 6px / 10px / 16px / 24px`（`999px` / `rounded-full` 仅限状态点与切换胶囊），禁止 `8/9/12/14/18/20/28px`。
   - **日夜 WCAG 2.1 AA/AAA 对比度**：主强调/警示按钮文字必须使用 `text-[var(--accent-ink)]` / `text-[var(--danger-ink)]`，禁止在 `--accent-main` / `--danger-main` 上硬编码 `text-white`（夜间模式下会低于 4.5:1）。
   - **移动端布局红线**：`390×844` 必须 `0px` 横向溢出、`stage_overlay` 停靠在舞台下方避免遮脸与碰撞、交互触控热区 ≥44px。
2. **隐私与安全红线**：
   - 所有记忆、角色、设置仅存本地浏览器；导出档案、角色卡、Hermes 文档、Dreaming 日志与报错文本严格**零密钥泄露**（覆盖 `apiKey`、`visionApiKey`、`sk-*`、`Bearer *`）。
   - 永久遗忘墓碑（Tombstone）在在线/离线 Dreaming 中必须 **0% 复活**。
   - 心理危机护栏（`safetyGuardrail.js`）永远优先于 LLM 与所有插件玩法。
3. **测试红线**：
   - `src/core/*`、`src/adapters/*`、`src/plugins/*` 及纯计算辅助函数必须保持 **Node 22 原生可测**（不依赖浏览器全局对象）。
   - 修改前端代码后必须通过 `npm run test:core`、`npm run build` 及 Playwright `1440×900` / `390×844` 双视口实拍核验。

---

## 四、已知待修复项与后续路线图（M3–M6）

详细的 44 项功能清单与接口契约已沉淀在 [PROJECT.md](./PROJECT.md)，45 条自动化验收用例已在 `tests/e2e/` 就绪（当前剩余 15 条 FAIL 清晰标出了待做缺口）：

| 里程碑 | 核心范围 | 对应待通关 E2E 用例 |
|---|---|---|
| **M3**（记忆深化 & 性能瘦身 & 归档修复） | 1. 修复 `H-11` 加密导出 Schema（`App.jsx` 传给 `encryptArchivePayload` 需含 `schemaVersion: 'xiaotao-archive-v1'` 等字段）<br>2. 长对话中途增量情景压缩（`episodicCompressor.js`）+ 排除当前窗口自回声<br>3. 记忆遗忘曲线（Ebbinghaus Vitality/Pin）与助手回复召回溯源卡片<br>4. `vite.config.js` `manualChunks` + `React.lazy` 拆包（将当前 1.04 MB 单包降至 `<500 KiB`）+ 构建期注入 `sw.js` 版本号 + 修正 `.github/workflows/deploy.yml` 不覆盖构建后 `dist/sw.js` | `T1_09`、`T1_10`、`T2_10`、`T2_11`、`T4_04` |
| **M4**（Sprint 3 三个玩法插件） | 1. **2 分钟轻小游戏**（`builtin_mini_games`：猜词/海龟汤/轻文字冒险，100% 离线可玩 + 危机护栏优先）<br>2. **纪念拍立得**（`builtin_memory_polaroid`：调用 `avatarMgr.captureSnapshot()` 定格舞台 + 手写批注墙 + PNG 导出）<br>3. **双角色小客厅**（`builtin_duo_living_room`：一键访客角色 + 严格 0% 跨角色记忆串味） | `T1_13`、`T1_14`、`T1_15`、`T2_07`、`T3_03`、`T3_04`、`T3_05`、`T4_01`、`T4_03` |
| **M5**（前沿差异化体验 & 文档） | 1. 连续 PAD 情绪节律引擎（`affectEngine.js`）<br>2. 统一「共同生活手账」时间轴（Living Chronicle）<br>3. 承诺感知重访问候卡（`situationEngine.js`）<br>4. 更新 `README.md` | `T1_09`、`T1_17`、`T3_05`、`T4_01` |
| **M6**（终验与上线） | 全部 45/45 E2E 通关（0 FAIL / 0 ERROR）+ Playwright 双视口日/夜视觉终审 + 推送部署 | 全量 `tests/e2e/run_e2e.py --tier all` |

---

## 五、常用本地开发与验收命令

```bash
# 1. 安装依赖 & 启动开发服务器
npm ci
npm run dev

# 2. 全量 Node 22 核心单测与回归（当前 96/96 PASS）
npm run test:core

# 3. Python 无状态语音/视觉网关单测（当前 15/15 PASS）
python3 -m unittest discover -s server/tests -v

# 4. 生产构建（输出至 dist/，GitHub Actions 推送 main 自动部署 Pages）
npm run build

# 5. 运行独立 4 层黑盒 + Playwright 视觉验收套件（45 条用例）
python3 tests/e2e/run_e2e.py --tier all --skip-build --workers 2
```
