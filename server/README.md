# 小涛 V3 全双工语音 / Agent 网关后端（FastAPI）

无状态、可插拔的 Python FastAPI 全双工语音对话网关，严格对齐前端 `src/core/events.js` 统一事件信封协议，支持：
- **实时流式 LLM**：DeepSeek API（自动为 `deepseek-flash` / `deepseek-v4-pro` 附带 `reasoning_effort: "none"`）、本地 Ollama 或内置 `mock` 演示模式；
- **实时中文切句 + 句级并发 TTS**：边收 token 边剥离 `[mood:idle|towel|soft]` 动作标签并实时切句合成语音，支持 `mock`（纯标准库 WAV 提示音）、`edge_tts`、`kokoro_http`（Kokoro-FastAPI）、`cosyvoice_http`、`gptsovits_http`、`none`；
- **毫秒级全双工打断（Barge-in）**：收到 `interrupt` 或新一轮 `turn_start` 时立即取消旧任务并递增/围栏 `runId` / `sceneRevision`，确保旧轮次零文本、零音频漏发；
- **可选本地 ASR**：支持 `faster_whisper`（懒加载）与 OpenAI 兼容 Whisper HTTP 服务，不可用时优雅回退前端浏览器语音识别/文字输入；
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

## 常见开源组合配置

### 组合 A：DeepSeek API + Edge-TTS（轻量推荐）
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

### 组合 C：CosyVoice / GPT-SoVITS 定制声线
将 `XIAOTAO_TTS_PROVIDER` 设为 `cosyvoice_http` 或 `gptsovits_http`，并在 `server/.env` 中填入本地推理服务地址即可。

---

## 接口契约

- `GET /health`：返回服务状态与当前 `llm` / `tts` / `asr` provider 名称（不返回任何密钥）。
- `GET /api/capabilities`：返回能力清单（`ttsEnabled`、`asrEnabled`、`managedLlm`、`defaultModel` 等）。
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

---

## 运行测试

```bash
python3 -m py_compile server/*.py
python3 -m unittest discover -s server/tests -v
```
