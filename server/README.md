# 小涛 V3 全双工语音 / Agent 网关后端（FastAPI）

无状态、可插拔的 Python FastAPI 全双工语音对话网关，严格对齐前端 `src/core/events.js` 统一事件信封协议，支持：
- **实时流式 LLM**：DeepSeek API（自动为 `deepseek-flash` / `deepseek-v4-pro` 附带 `reasoning_effort: "none"`）、本地 Ollama 或内置 `mock` 演示模式；
- **情绪听觉 ASR（SenseVoice-Small）**：支持 `sensevoice`（FunASR 懒加载）与 `sensevoice_http`，可同时识别中文语音、情绪（`sad`/`angry`/`happy` 等）及副语言事件（`sigh`/`cry`/`laughter`/`cough` 等）并生成温和中文情绪线索 `emotionHint`；保留 `faster_whisper`、`openai_compat_http`、`none` 100% 兼容，不可用时自动返回 `fallbackToBrowserAsr=true` 回退浏览器语音识别；
- **实时中文切句 + 情绪指令联动 TTS**：边收 token 边剥离 `[mood:idle|towel|soft]` 动作标签并实时切句，自动按 `mood` 生成自然语言情绪指令（`instruct`）驱动 **Fun-CosyVoice 3.0 / CosyVoice2-0.5B**（`cosyvoice_http`）与 **Qwen3-TTS**（`qwen3_tts_http`），同时支持 `mock`（纯标准库 WAV 提示音）、`edge_tts`、`kokoro_http`、`gptsovits_http`、`none`；
- **毫秒级全双工打断（Barge-in）**：收到 `interrupt` 或新一轮 `turn_start` 时立即取消旧任务并递增/围栏 `runId` / `sceneRevision`，确保旧轮次零文本、零音频漏发；
- **隐私与安全**：无状态设计，不落盘保存聊天原文与用户语音；严禁在代码中硬编码 API Key。

---

## 快速启动

在仓库根目录 `/path/to/xiaotao-chat` 下执行：

```bash
# 1. 安装核心依赖
pip install -r server/requirements.txt

# 2. 复制环境变量模板（默认 mock 模式可零 Key 直接体验全链路）
cp server/.env.example server/.env

# 3. 一键启动网关（默认监听 8000 端口）
uvicorn server.app:app --host 127.0.0.1 --port 8000 --reload
```

验证服务状态：
```bash
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:8000/api/capabilities
```

---

## RTX 5060 Ti 16GB（Blackwell / CUDA 12.8+）专属推荐部署指南

RTX 5060 Ti 16GB 采用 NVIDIA Blackwell 架构（`sm_120`），**必须使用 CUDA 12.8+ 对应的 PyTorch（`cu128`）**，否则会出现 `no kernel image is available for execution on the device` 报错。

### 1. PyTorch `cu128` 避坑安装指令

请务必在安装 `funasr` / TTS 依赖**之前**先装好 `cu128` 版 PyTorch（建议 Python 3.10–3.12 + 独立虚拟环境）：

```bash
# 方式 A：安装支持 Blackwell (sm_120) 的 PyTorch cu128 稳定版（推荐）
pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128

# 方式 B：若当前镜像源尚未同步稳定版 cu128，使用官方 nightly 预发布版
pip install --pre torch torchaudio --index-url https://download.pytorch.org/whl/cu128

# 验证 GPU 与 sm_120 内核可用性（应输出 True 与 RTX 5060 Ti）
python3 -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0), torch.cuda.get_arch_list()[-3:])"
```

### 2. 安装 SenseVoice-Small 情绪听觉

```bash
pip install -r server/requirements.txt
pip install funasr modelscope
```

> 首次识别会自动从 ModelScope 拉取 `iic/SenseVoiceSmall` 权重；若本机未安装 `funasr`，网关启动绝不崩溃，收到音频时会自动返回 `fallbackToBrowserAsr: true` 并优雅回退浏览器语音识别。

### 3. 显存占用规划表（16GB 显存充裕方案）

| 模块 | 推荐模型 / 后端 | 预估显存占用 | 作用 |
| --- | --- | --- | --- |
| 情绪听觉 ASR | `iic/SenseVoiceSmall`（FP16 / `cuda:0`） | ~1.0–1.5 GB | 中文转写 + 情绪（难过/生气/开心）+ 叹气/哭腔/笑声/咳嗽检测 |
| 情绪联动 TTS | **Fun-CosyVoice 3.0** / CosyVoice2-0.5B 或 **Qwen3-TTS** | ~3.5–4.5 GB | 按小涛每轮 `mood`（`towel`/`soft`/`idle`）实时注入 `instruct` 控声线情绪 |
| **语音栈合计** | **SenseVoice-Small + CosyVoice 3.0 / Qwen3-TTS** | **~5.0–6.0 GB** | 16GB 显存仍余 ~10 GB，可从容并跑桌面/浏览器或本地 7B/8B LLM |

### 4. 配置 `server/.env` 并一键启动联调

在 `server/.env` 中写入（以 DeepSeek API + SenseVoice-Small + CosyVoice 3.0 为例；若用 Qwen3-TTS，将 `XIAOTAO_TTS_PROVIDER` 改为 `qwen3_tts_http` 并配置 `XIAOTAO_QWEN3_TTS_URL`）：

```env
# LLM（可替换为 ollama）
XIAOTAO_LLM_PROVIDER=openai_compat
XIAOTAO_LLM_BASE_URL=https://api.deepseek.com/chat/completions
XIAOTAO_LLM_API_KEY=sk-你的真实Key
XIAOTAO_LLM_MODEL=deepseek-flash

# 情绪听觉 ASR（SenseVoice-Small 本地 GPU）
XIAOTAO_ASR_PROVIDER=sensevoice
XIAOTAO_ASR_DEVICE=cuda:0
XIAOTAO_SENSEVOICE_MODEL=iic/SenseVoiceSmall

# 方案 1：Fun-CosyVoice 3.0 / CosyVoice2-0.5B（instruct2 接口）
XIAOTAO_TTS_PROVIDER=cosyvoice_http
XIAOTAO_COSYVOICE_URL=http://127.0.0.1:50000/inference_instruct2
XIAOTAO_COSYVOICE_SPEAKER=中文男

# 方案 2（二选一）：Qwen3-TTS 本地 HTTP 服务
# XIAOTAO_TTS_PROVIDER=qwen3_tts_http
# XIAOTAO_QWEN3_TTS_URL=http://127.0.0.1:8890/v1/audio/speech
# XIAOTAO_QWEN3_TTS_VOICE=xiaotao
# XIAOTAO_QWEN3_TTS_FORMAT=wav
```

一键启动与联调检查：

```bash
# 1. 启动本地 CosyVoice 3.0（50000 端口）或 Qwen3-TTS（8890 端口）推理服务
# 2. 启动小涛 V3 网关
uvicorn server.app:app --host 127.0.0.1 --port 8000

# 3. 确认 supportsEmotionAsr=true 与 provider 名称正确透出
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:8000/api/capabilities
```

---

## 其他常见开源组合配置

### 组合 A：DeepSeek API + Edge-TTS（轻量无显卡推荐）
```bash
pip install edge-tts
```
在 `server/.env` 中配置：
```env
XIAOTAO_LLM_PROVIDER=openai_compat
XIAOTAO_LLM_BASE_URL=https://api.deepseek.com/chat/completions
XIAOTAO_LLM_API_KEY=sk-你的真实Key
XIAOTAO_LLM_MODEL=deepseek-flash

XIAOTAO_TTS_PROVIDER=edge_tts
XIAOTAO_EDGE_TTS_VOICE=zh-CN-YunxiNeural
```

### 组合 B：全本地开源（Ollama + Kokoro-FastAPI + Faster-Whisper）
1. 启动本地 Ollama 并拉取模型：`ollama pull qwen2.5:7b`
2. 启动开源 [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI)（默认端口 `8880`）
3. 安装本地 ASR：`pip install faster-whisper`
4. 在 `server/.env` 中配置：
```env
XIAOTAO_LLM_PROVIDER=ollama
XIAOTAO_LLM_BASE_URL=http://127.0.0.1:11434/v1/chat/completions
XIAOTAO_LLM_MODEL=qwen2.5:7b

XIAOTAO_TTS_PROVIDER=kokoro_http
XIAOTAO_KOKORO_URL=http://127.0.0.1:8880/v1/audio/speech
XIAOTAO_KOKORO_VOICE=zm_yunxi

XIAOTAO_ASR_PROVIDER=faster_whisper
XIAOTAO_WHISPER_MODEL=small
```

### 组合 C：GPT-SoVITS 定制声线
将 `XIAOTAO_TTS_PROVIDER` 设为 `gptsovits_http`，并在 `server/.env` 中填入本地推理服务地址与参考音频路径即可。

---

## 接口契约

- `GET /health`：返回服务状态、`asrProvider`、`ttsProvider`、`supportsEmotionAsr` 与 `providers` 映射（严禁返回任何密钥）。
- `GET /api/capabilities`：返回能力清单（`ttsEnabled`、`ttsProvider`、`asrEnabled`、`asrProvider`、`supportsEmotionAsr`、`managedLlm`、`defaultModel` 等）。
- `WS /ws/chat`：全双工 WebSocket 通道，统一事件信封：
  ```json
  {
    "eventId": "evt_xxxxxxxxxxxx",
    "sessionId": "default_session",
    "turnId": 1,
    "runId": "run_xxxxxxxxxxxx",
    "sceneRevision": 1,
    "ts": 1733250000000,
    "type": "model_chunk",
    "actionId": "hand_towel",
    "payload": {}
  }
  ```
  其中 `asr_result` 事件的 `payload` 统一包含：`ok`、`text`、`emotion`、`events`、`emotionHint`、`fallbackToBrowserAsr`、`message`。

---

## 运行测试

```bash
python3 -m py_compile server/*.py server/tests/*.py
python3 -m unittest discover -s server/tests -v
```
