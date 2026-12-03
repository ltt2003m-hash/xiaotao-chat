import React, { useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, Radio, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_WS_URL_PLACEHOLDER, normalizeWsUrl } from '../../adapters/wsBackend.js';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';

export function SettingsModal({
  open,
  onOpenChange,
  apiKey,
  rememberKey,
  model,
  wsUrl,
  wsEnabled,
  wsStatus,
  onSaveApiKey,
  onClearApiKey,
  onChangeModel,
  onSaveWsConfig,
  onTestWsConnection,
  onClearWsConfig
}) {
  const [keyInput, setKeyInput] = useState(apiKey || '');
  const [showKey, setShowKey] = useState(false);
  const [remember, setRemember] = useState(Boolean(rememberKey));
  const [wsInput, setWsInput] = useState(wsUrl || '');
  const [wsOn, setWsOn] = useState(Boolean(wsEnabled));
  const [testingWs, setTestingWs] = useState(false);

  React.useEffect(() => {
    if (open) {
      setKeyInput(apiKey || '');
      setRemember(Boolean(rememberKey));
      setWsInput(wsUrl || '');
      setWsOn(Boolean(wsEnabled));
    }
  }, [open, apiKey, rememberKey, wsUrl, wsEnabled]);

  const handleSaveKey = (e) => {
    e.preventDefault();
    const cleaned = keyInput.trim();
    if (!cleaned) {
      toast.error('请输入有效的 DeepSeek API Key');
      return;
    }
    onSaveApiKey(cleaned, remember);
    toast.success(remember ? 'API Key 已保存在本机浏览器' : 'API Key 已保存在当前会话（关闭标签页即清除）');
  };

  const handleTestWs = async () => {
    const normalized = normalizeWsUrl(wsInput);
    if (!normalized) {
      toast.error('请输入有效的 WebSocket 地址，例如 ws://127.0.0.1:8000/ws/chat');
      return;
    }
    setTestingWs(true);
    try {
      const res = await onTestWsConnection(normalized);
      if (res?.ok) {
        toast.success(`本地具身语音后端已连通（${res.latencyMs ?? 0}ms）`);
      } else {
        toast.error(res?.message || '无法连接到本地语音后端，请确认 uvicorn 服务已启动');
      }
    } catch (err) {
      toast.error(err?.message || '连通测试失败');
    } finally {
      setTestingWs(false);
    }
  };

  const handleSaveWs = () => {
    const normalized = normalizeWsUrl(wsInput);
    if (wsOn && !normalized) {
      toast.error('启用本地后端前请先填写有效的 WS 地址');
      return;
    }
    onSaveWsConfig(normalized, wsOn);
    toast.success(wsOn ? '已启用本地 5060 Ti 语音后端' : '已保存为浏览器直连模式');
  };

  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="连接与模型设置"
      subtitle="默认仅存在当前标签页内存，不上传第三方服务器；导出档案时严格零密钥。"
      widthClass="lg:w-[480px]"
    >
      <div className="space-y-5">
        {/* DeepSeek API Key */}
        <form
          onSubmit={handleSaveKey}
          className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-ink)]">
              <KeyRound className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
              DeepSeek API Key
            </div>
            {apiKey && (
              <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-main)]">
                <CheckCircle2 className="h-3 w-3" strokeWidth={2} />
                已配置
              </span>
            )}
          </div>

          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                type={showKey ? 'text' : 'password'}
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="sk-..."
                autoComplete="off"
                spellCheck={false}
                className="w-full h-10 pl-3 pr-9 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-ink)]"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? '隐藏 Key' : '显示 Key'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                {showKey ? <EyeOff className="h-4 w-4" strokeWidth={1.7} /> : <Eye className="h-4 w-4" strokeWidth={1.7} />}
              </button>
            </div>
            <button
              type="submit"
              className="tx-surface h-10 px-4 rounded-[10px] bg-[var(--accent-main)] text-white text-[13px] font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              保存
            </button>
          </div>

          <label className="flex items-start gap-2 text-[12px] leading-relaxed text-[var(--text-muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="mt-0.5 accent-[var(--accent-main)]"
            />
            <span>在本机记住 Key（写入浏览器 localStorage；公用设备请勿勾选）</span>
          </label>

          <div className="flex items-center justify-between gap-3 pt-1 border-t border-[var(--border-hairline)]">
            <label className="flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
              <span>对话模型</span>
              <select
                value={model}
                onChange={(e) => onChangeModel(e.target.value)}
                className="h-8 px-2.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-ink)]"
              >
                <option value="deepseek-chat">deepseek-chat</option>
                <option value="deepseek-flash">deepseek-flash</option>
                <option value="deepseek-v4-pro">deepseek-v4-pro</option>
              </select>
            </label>

            {apiKey && (
              <button
                type="button"
                onClick={() => {
                  onClearApiKey();
                  setKeyInput('');
                  toast.success('已清除 API Key');
                }}
                className="tx-surface inline-flex items-center gap-1 text-[12px] text-[var(--danger-main)] hover:underline cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                清除 Key
              </button>
            )}
          </div>
        </form>

        {/* Local Python 5060 Ti Embodied Voice Backend */}
        <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-ink)]">
              <Radio className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
              本地 5060 Ti 具身语音后端（可选）
            </div>
            <span className="rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--text-muted)]">
              {wsStatus || (wsEnabled ? '已启用' : '浏览器直连')}
            </span>
          </div>

          <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
            连接本机 FastAPI 网关（SenseVoice 情绪识别 + CosyVoice 3.0 情绪语音 + 开放 <code>/v1/chat/completions</code> 端口）。不连接时自动走浏览器直连。
          </p>

          <input
            type="text"
            value={wsInput}
            onChange={(e) => setWsInput(e.target.value)}
            placeholder={DEFAULT_WS_URL_PLACEHOLDER}
            spellCheck={false}
            className="w-full h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
          />

          <label className="flex items-start gap-2 text-[12px] leading-relaxed text-[var(--text-muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={wsOn}
              onChange={(e) => setWsOn(e.target.checked)}
              className="mt-0.5 accent-[var(--accent-main)]"
            />
            <span>优先走本地语音后端（仅保存 WS 地址，绝不向后端持久化 API Key）</span>
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleSaveWs}
              className="tx-surface h-9 px-3.5 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
            >
              保存后端设置
            </button>
            <button
              type="button"
              disabled={testingWs}
              onClick={handleTestWs}
              className="tx-surface h-9 px-3.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              {testingWs ? '测试中...' : '连通测试'}
            </button>
            {wsUrl && (
              <button
                type="button"
                onClick={() => {
                  onClearWsConfig();
                  setWsInput('');
                  setWsOn(false);
                  toast.success('已清除本地后端地址，切回浏览器直连');
                }}
                className="tx-surface ml-auto text-[12px] text-[var(--danger-main)] hover:underline cursor-pointer"
              >
                清除地址
              </button>
            )}
          </div>
        </div>
      </div>
    </ResponsiveDrawer>
  );
}
