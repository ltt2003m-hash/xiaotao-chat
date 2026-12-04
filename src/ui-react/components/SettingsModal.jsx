import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Radio,
  ScanEye,
  Trash2,
  Volume2,
  VolumeX
} from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  PROVIDER_PRESETS,
  getVisionReadiness,
  isDeepSeekOfficialEndpoint,
  isKnownMultimodalModel,
  isLocalEndpoint,
  normalizeChatCompletionsUrl
} from '../../adapters/modelAdapter.js';
import {
  DEFAULT_WS_URL_PLACEHOLDER,
  diagnoseWsUrl,
  normalizeWsUrl
} from '../../adapters/wsBackend.js';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';

const QUICK_VISION_MODELS = Object.freeze([
  'Qwen/Qwen2.5-VL-72B-Instruct',
  'google/gemini-2.5-flash',
  'qwen-vl-plus',
  'gpt-4o-mini',
  'qwen2.5vl:7b'
]);

export function SettingsModal({
  open,
  onOpenChange,
  initialExpandVision = false,
  providerConfig = {},
  wsUrl,
  wsEnabled,
  wsStatus,
  voiceOutputEnabled = false,
  voiceSupported = true,
  chineseVoiceCount = 0,
  onToggleVoiceOutput,
  onSaveProviderConfig,
  onClearApiKey,
  onClearVisionApiKey,
  onSaveWsConfig,
  onTestWsConnection,
  onClearWsConfig
}) {
  const [baseUrlInput, setBaseUrlInput] = useState(providerConfig.baseUrl || DEFAULT_BASE_URL);
  const [keyInput, setKeyInput] = useState(providerConfig.apiKey || '');
  const [modelInput, setModelInput] = useState(providerConfig.model || DEFAULT_MODEL);
  const [remember, setRemember] = useState(Boolean(providerConfig.rememberKey));
  const [textSupportsVision, setTextSupportsVision] = useState(Boolean(providerConfig.textSupportsVision));

  const [visionModelInput, setVisionModelInput] = useState(providerConfig.visionModel || '');
  const [visionBaseUrlInput, setVisionBaseUrlInput] = useState(providerConfig.visionBaseUrl || '');
  const [visionKeyInput, setVisionKeyInput] = useState(providerConfig.visionApiKey || '');
  const [showKey, setShowKey] = useState(false);
  const [showVisionKey, setShowVisionKey] = useState(false);
  const [visionExpanded, setVisionExpanded] = useState(
    Boolean(initialExpandVision || providerConfig.visionModel)
  );

  const [wsInput, setWsInput] = useState(wsUrl || '');
  const [wsOn, setWsOn] = useState(Boolean(wsEnabled));
  const [testingWs, setTestingWs] = useState(false);
  const [wsGuideExpanded, setWsGuideExpanded] = useState(false);

  React.useEffect(() => {
    if (open) {
      setBaseUrlInput(providerConfig.baseUrl || DEFAULT_BASE_URL);
      setKeyInput(providerConfig.apiKey || '');
      setModelInput(providerConfig.model || DEFAULT_MODEL);
      setRemember(Boolean(providerConfig.rememberKey));
      setTextSupportsVision(Boolean(providerConfig.textSupportsVision));
      setVisionModelInput(providerConfig.visionModel || '');
      setVisionBaseUrlInput(providerConfig.visionBaseUrl || '');
      setVisionKeyInput(providerConfig.visionApiKey || '');
      setVisionExpanded(Boolean(initialExpandVision || providerConfig.visionModel));
      setWsInput(wsUrl || '');
      setWsOn(Boolean(wsEnabled));
      const diag = wsUrl ? diagnoseWsUrl(wsUrl) : null;
      setWsGuideExpanded(Boolean(diag && diag.severity === 'blocked'));
    }
  }, [open, initialExpandVision, providerConfig, wsUrl, wsEnabled]);

  const normalizedBasePreview = useMemo(
    () => normalizeChatCompletionsUrl(baseUrlInput, { fallback: DEFAULT_BASE_URL }),
    [baseUrlInput]
  );
  const isLocalPrimary = useMemo(
    () => isLocalEndpoint(normalizedBasePreview),
    [normalizedBasePreview]
  );
  const isDeepSeekOfficial = useMemo(
    () => isDeepSeekOfficialEndpoint(normalizedBasePreview),
    [normalizedBasePreview]
  );
  const autoDetectedMultimodal = useMemo(
    () => !isDeepSeekOfficial && isKnownMultimodalModel(modelInput),
    [isDeepSeekOfficial, modelInput]
  );
  const isVisionCrossOrigin = useMemo(() => {
    const normalizedVision = normalizeChatCompletionsUrl(visionBaseUrlInput, { fallback: '' });
    if (!normalizedVision) return false;
    try {
      return new URL(normalizedVision).origin !== new URL(normalizedBasePreview).origin;
    } catch {
      return false;
    }
  }, [visionBaseUrlInput, normalizedBasePreview]);

  const activePreset = useMemo(
    () =>
      PROVIDER_PRESETS.find(
        (preset) =>
          normalizeChatCompletionsUrl(preset.baseUrl) === normalizedBasePreview
      ) || null,
    [normalizedBasePreview]
  );

  const wsReadyDraft = Boolean(wsOn && normalizeWsUrl(wsInput));

  const draftConfig = useMemo(
    () => ({
      baseUrl: baseUrlInput,
      apiKey: keyInput,
      model: modelInput,
      visionBaseUrl: visionBaseUrlInput,
      visionModel: visionModelInput,
      visionApiKey: visionKeyInput,
      textSupportsVision
    }),
    [
      baseUrlInput,
      keyInput,
      modelInput,
      visionBaseUrlInput,
      visionModelInput,
      visionKeyInput,
      textSupportsVision
    ]
  );

  const visionReadiness = useMemo(
    () => getVisionReadiness(draftConfig, { wsReady: wsReadyDraft }),
    [draftConfig, wsReadyDraft]
  );

  const wsDiagnosis = useMemo(
    () => (wsInput.trim() ? diagnoseWsUrl(wsInput) : null),
    [wsInput]
  );

  React.useEffect(() => {
    if (wsDiagnosis?.severity === 'blocked') {
      setWsGuideExpanded(true);
    }
  }, [wsDiagnosis?.severity, wsDiagnosis?.code]);

  const handleApplyPreset = (preset) => {
    setBaseUrlInput(preset.baseUrl);
    setModelInput(preset.defaultModel);
    setTextSupportsVision(Boolean(preset.textSupportsVision));
    if (preset.suggestedVisionModel && !visionModelInput.trim()) {
      setVisionModelInput(preset.suggestedVisionModel);
    }
    toast.info(`已切换预设：${preset.label}`);
  };

  const handleSaveProvider = (e) => {
    e.preventDefault();
    const cleanedBase = baseUrlInput.trim();
    const normalizedBase = cleanedBase
      ? normalizeChatCompletionsUrl(cleanedBase, { fallback: '' })
      : DEFAULT_BASE_URL;

    if (!normalizedBase) {
      toast.error('请输入合法的 HTTP / HTTPS OpenAI 兼容接口地址');
      return;
    }

    const cleanedKey = keyInput.trim();
    const cleanedModel = modelInput.trim() || DEFAULT_MODEL;
    const cleanedVisionBase = visionBaseUrlInput.trim();
    const normalizedVisionBase = cleanedVisionBase
      ? normalizeChatCompletionsUrl(cleanedVisionBase, { fallback: '' })
      : '';

    if (cleanedVisionBase && !normalizedVisionBase) {
      toast.error('视觉通道 Base URL 格式无效，请填写合法的 HTTP / HTTPS 地址或留空');
      return;
    }

    if (!isLocalEndpoint(normalizedBase) && !cleanedKey) {
      toast.error('远程接口请填写 API Key（本机 Ollama 可留空）');
      return;
    }

    onSaveProviderConfig?.({
      baseUrl: normalizedBase,
      apiKey: cleanedKey,
      model: cleanedModel,
      rememberOnDevice: remember,
      textSupportsVision: isDeepSeekOfficialEndpoint(normalizedBase) ? false : textSupportsVision,
      visionModel: visionModelInput.trim(),
      visionBaseUrl: normalizedVisionBase,
      visionApiKey: visionKeyInput.trim()
    });

    setBaseUrlInput(normalizedBase);
    if (normalizedVisionBase) {
      setVisionBaseUrlInput(normalizedVisionBase);
    }

    toast.success(
      isLocalEndpoint(normalizedBase)
        ? '已保存本地模型连接设置（免 Key 直连）'
        : remember
          ? '模型与 API Key 已保存在本机浏览器'
          : '模型与 API Key 已保存在当前会话（关闭标签页即清除）'
    );
  };

  const handleCopyCommand = async (cmd) => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(cmd);
        toast.success('已复制配对命令');
        return;
      }
    } catch {}
    toast.info(cmd);
  };

  const handleTestWs = async () => {
    const normalized = normalizeWsUrl(wsInput);
    if (!normalized) {
      toast.error('请输入有效的 WebSocket 地址，例如 ws://127.0.0.1:8000/ws/chat');
      return;
    }
    const diag = diagnoseWsUrl(normalized);
    if (diag.severity === 'blocked') {
      setWsGuideExpanded(true);
      toast.error(`${diag.title}：请展开下方 wss:// 安全配对指引`);
      return;
    }
    setTestingWs(true);
    try {
      const res = await onTestWsConnection?.(normalized);
      if (res?.ok) {
        toast.success(`本地具身语音后端已连通（${res.latencyMs ?? 0}ms）`);
      } else {
        toast.error(res?.message || res?.error || '无法连接到本地语音后端，请确认 uvicorn 服务已启动');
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
    onSaveWsConfig?.(normalized, wsOn);
    toast.success(wsOn ? '已启用本地 5060 Ti 语音后端' : '已保存为浏览器直连模式');
  };

  const suggestedModels = activePreset?.suggestedModels || [
    'deepseek-flash',
    'deepseek-chat',
    'deepseek-v4-pro',
    'gpt-4o-mini',
    'qwen2.5:7b'
  ];

  const primaryReady = Boolean(providerConfig.apiKey || isLocalEndpoint(providerConfig.baseUrl || DEFAULT_BASE_URL));

  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="连接与模型设置"
      subtitle="支持任意 OpenAI 兼容文本与独立视觉通道；默认仅存在当前标签页，导出档案严格零密钥。"
      widthClass="lg:w-[500px]"
    >
      <div className="space-y-4">
        <form onSubmit={handleSaveProvider} className="space-y-4">
          {/* Card 1: OpenAI-Compatible Primary Text Channel */}
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-ink)]">
                <KeyRound className="h-4 w-4 text-[var(--accent-main)] shrink-0" strokeWidth={1.7} />
                <span>对话主通道（OpenAI 兼容）</span>
              </div>
              {primaryReady && (
                <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-main)]">
                  <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={2} />
                  {isLocalEndpoint(providerConfig.baseUrl || DEFAULT_BASE_URL) ? '本地免 Key' : '已配置'}
                </span>
              )}
            </div>

            {/* Provider Presets */}
            <div className="space-y-1.5">
              <div className="text-[11.5px] text-[var(--text-muted)]">快速选择服务商预设</div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="模型服务商预设">
                {PROVIDER_PRESETS.map((preset) => {
                  const selected = activePreset?.id === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className={
                        selected
                          ? 'tx-surface h-8 px-2.5 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[12px] font-medium cursor-pointer'
                          : 'tx-surface h-8 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-ink)] text-[12px] hover:bg-[var(--bg-subtle)] cursor-pointer'
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              {activePreset?.hint && (
                <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                  {activePreset.hint}
                </p>
              )}
            </div>

            {/* Base URL */}
            <div className="space-y-1">
              <label className="block text-[12px] font-medium text-[var(--text-ink)]" htmlFor="settings-base-url">
                接口地址（Base URL）
              </label>
              <input
                id="settings-base-url"
                type="text"
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
                placeholder={DEFAULT_BASE_URL}
                autoComplete="off"
                spellCheck={false}
                className="w-full min-w-0 h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
              />
              <p className="text-[11px] leading-relaxed text-[var(--text-muted)] break-all">
                实际请求：<code>{normalizedBasePreview}</code>
              </p>
            </div>

            {/* Primary API Key */}
            <div className="space-y-1">
              <label className="block text-[12px] font-medium text-[var(--text-ink)]" htmlFor="settings-api-key">
                API Key{isLocalPrimary ? '（本机 Ollama 可留空）' : ''}
              </label>
              <div className="relative min-w-0">
                <input
                  id="settings-api-key"
                  type={showKey ? 'text' : 'password'}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder={isLocalPrimary ? '本机免 Key，可留空' : 'sk-...'}
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full min-w-0 h-10 pl-3 pr-9 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-ink)]"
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
            </div>

            {/* Text Model */}
            <div className="space-y-1">
              <label className="block text-[12px] font-medium text-[var(--text-ink)]" htmlFor="settings-text-model">
                对话文本模型
              </label>
              <input
                id="settings-text-model"
                type="text"
                list="xiaotao-text-models"
                value={modelInput}
                onChange={(e) => setModelInput(e.target.value)}
                placeholder={DEFAULT_MODEL}
                autoComplete="off"
                spellCheck={false}
                className="w-full min-w-0 h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
              />
              <datalist id="xiaotao-text-models">
                {suggestedModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            {/* Remember + Primary Multimodal Flag */}
            <div className="space-y-2 pt-0.5">
              <label className="flex items-start gap-2 text-[12px] leading-relaxed text-[var(--text-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  className="mt-0.5 accent-[var(--accent-main)]"
                />
                <span>在本机记住 Key（写入浏览器 localStorage；公用设备请勿勾选）</span>
              </label>

              <label
                className={`flex items-start gap-2 text-[12px] leading-relaxed ${
                  isDeepSeekOfficial ? 'text-[var(--text-muted)]/70 cursor-not-allowed' : 'text-[var(--text-muted)] cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  checked={autoDetectedMultimodal || (!isDeepSeekOfficial && textSupportsVision)}
                  disabled={isDeepSeekOfficial || autoDetectedMultimodal}
                  onChange={(e) => setTextSupportsVision(e.target.checked)}
                  className="mt-0.5 accent-[var(--accent-main)]"
                />
                <span>
                  {isDeepSeekOfficial
                    ? 'DeepSeek 官方对话接口仅支持纯文本；看图与陪我看请在下方配置独立视觉模型'
                    : autoDetectedMultimodal
                      ? '已自动识别当前模型支持多模态看图，可直接传图与开启陪我看'
                      : '当前文本模型已支持看图（自定义多模态模型可手动勾选）'}
                </span>
              </label>
            </div>
          </div>

          {/* Card 2: Collapsible Dedicated Vision Channel */}
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
            <button
              type="button"
              onClick={() => setVisionExpanded((v) => !v)}
              aria-expanded={visionExpanded}
              data-vision-accordion="true"
              className="tx-surface w-full flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer"
            >
              <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-ink)]">
                <ScanEye className="h-4 w-4 text-[var(--accent-main)] shrink-0" strokeWidth={1.7} />
                <span>视觉模型路由（看图 / 陪我看）</span>
              </div>
              <div className="flex items-center gap-2">
                <span
                  data-vision-readiness-badge="true"
                  className={
                    visionReadiness.ready
                      ? 'rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-main)]'
                      : visionReadiness.reason === 'api_key_missing'
                        ? 'rounded-[6px] bg-[var(--danger-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--danger-main)]'
                        : 'rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text-muted)]'
                  }
                >
                  {visionReadiness.badgeText}
                </span>
                <ChevronDown
                  className={`tx-transform h-4 w-4 text-[var(--text-muted)] ${visionExpanded ? 'rotate-180' : ''}`}
                  strokeWidth={1.8}
                />
              </div>
            </button>

            {visionExpanded && (
              <div className="space-y-3 pt-1 border-t border-[var(--border-hairline)]">
                <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                  当对话附带照片、屏幕截图或开启「陪我看」时，自动路由到此处配置的视觉模型；纯文字闲聊仍走上方低成本文本通道。
                </p>

                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium text-[var(--text-ink)]" htmlFor="settings-vision-model">
                    视觉模型名称
                  </label>
                  <input
                    id="settings-vision-model"
                    type="text"
                    value={visionModelInput}
                    onChange={(e) => setVisionModelInput(e.target.value)}
                    placeholder="例如 Qwen/Qwen2.5-VL-72B-Instruct 或 google/gemini-2.5-flash"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full min-w-0 h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_VISION_MODELS.map((vm) => (
                      <button
                        key={vm}
                        type="button"
                        onClick={() => setVisionModelInput(vm)}
                        className="tx-surface rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        {vm}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-[12px] font-medium text-[var(--text-ink)]" htmlFor="settings-vision-base-url">
                    视觉通道 Base URL（可选）
                  </label>
                  <input
                    id="settings-vision-base-url"
                    type="text"
                    value={visionBaseUrlInput}
                    onChange={(e) => setVisionBaseUrlInput(e.target.value)}
                    placeholder="留空则复用上方主接口地址"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full min-w-0 h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-[12px] font-medium text-[var(--text-ink)]" htmlFor="settings-vision-key">
                      视觉通道 API Key（可选）
                    </label>
                    {providerConfig.visionApiKey && (
                      <button
                        type="button"
                        onClick={() => {
                          onClearVisionApiKey?.();
                          setVisionKeyInput('');
                          toast.success('已清除视觉通道 API Key');
                        }}
                        className="tx-surface inline-flex items-center gap-1 text-[11.5px] text-[var(--danger-main)] hover:underline cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" strokeWidth={1.7} />
                        清除视觉 Key
                      </button>
                    )}
                  </div>
                  <div className="relative min-w-0">
                    <input
                      id="settings-vision-key"
                      type={showVisionKey ? 'text' : 'password'}
                      value={visionKeyInput}
                      onChange={(e) => setVisionKeyInput(e.target.value)}
                      placeholder={
                        isVisionCrossOrigin
                          ? '该视觉接口与主接口不同域名，请填写对应 Key（本机 Ollama 可留空）'
                          : '留空且同域名时复用主 API Key；本机 Ollama 免填'
                      }
                      autoComplete="off"
                      spellCheck={false}
                      className="w-full min-w-0 h-10 pl-3 pr-9 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowVisionKey((v) => !v)}
                      aria-label={showVisionKey ? '隐藏视觉 Key' : '显示视觉 Key'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                    >
                      {showVisionKey ? <EyeOff className="h-4 w-4" strokeWidth={1.7} /> : <Eye className="h-4 w-4" strokeWidth={1.7} />}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Unified Save / Clear Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline)]">
              <button
                type="submit"
                className="tx-surface h-9 px-4 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
              >
                保存模型与连接设置
              </button>

              {providerConfig.apiKey && (
                <button
                  type="button"
                  onClick={() => {
                    onClearApiKey?.();
                    setKeyInput('');
                    toast.success('已清除主 API Key');
                  }}
                  className="tx-surface inline-flex items-center gap-1 text-[12px] text-[var(--danger-main)] hover:underline cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                  清除主 Key
                </button>
              )}
            </div>
          </div>
        </form>

        {/* Card 3: Local Python 5060 Ti Embodied Voice Backend + P2 #8 Mixed-Content Diagnostics */}
        <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-ink)]">
              <Radio className="h-4 w-4 text-[var(--accent-main)] shrink-0" strokeWidth={1.7} />
              <span>本地 5060 Ti 具身语音后端（可选）</span>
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
            aria-label="本地语音后端 WebSocket 地址"
            className="w-full min-w-0 h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
          />

          {/* P2 #8 HTTPS -> ws:// Mixed-Content Diagnostic Banner */}
          {wsDiagnosis && wsDiagnosis.severity !== 'ok' && (
            <div
              role="status"
              data-ws-diagnosis-code={wsDiagnosis.code}
              className={
                wsDiagnosis.severity === 'blocked'
                  ? 'rounded-[16px] border border-[var(--danger-main)]/35 bg-[var(--danger-soft)] p-3.5 space-y-2.5'
                  : 'rounded-[16px] border border-[var(--safety-border)] bg-[var(--safety-bg)] p-3.5 space-y-2.5'
              }
            >
              <div className="flex items-start gap-2">
                {wsDiagnosis.severity === 'blocked' ? (
                  <AlertTriangle className="h-4 w-4 text-[var(--danger-main)] mt-0.5 shrink-0" strokeWidth={1.8} />
                ) : (
                  <Info className="h-4 w-4 text-[var(--accent-main)] mt-0.5 shrink-0" strokeWidth={1.8} />
                )}
                <div className="min-w-0 space-y-1">
                  <div className="text-[12.5px] font-semibold text-[var(--text-ink)]">
                    {wsDiagnosis.title}
                  </div>
                  <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                    {wsDiagnosis.detail}
                  </p>
                </div>
              </div>

              {wsDiagnosis.suggestions.length > 0 && (
                <div className="pt-1 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    onClick={() => setWsGuideExpanded((v) => !v)}
                    aria-expanded={wsGuideExpanded}
                    className="tx-surface inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--accent-main)] cursor-pointer"
                  >
                    <span>查看 wss:// 安全配对指引</span>
                    <ChevronDown
                      className={`tx-transform h-3.5 w-3.5 ${wsGuideExpanded ? 'rotate-180' : ''}`}
                      strokeWidth={1.8}
                    />
                  </button>

                  {wsGuideExpanded && (
                    <div className="mt-2.5 space-y-2">
                      {wsDiagnosis.suggestions.map((item) => (
                        <div
                          key={item.id}
                          className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[12px] font-medium text-[var(--text-ink)]">
                              {item.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyCommand(item.command)}
                              className="tx-surface inline-flex items-center gap-1 rounded-[10px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-ink)] hover:opacity-85 cursor-pointer"
                            >
                              <Copy className="h-3 w-3" strokeWidth={1.7} />
                              复制命令
                            </button>
                          </div>
                          <code className="block rounded-[6px] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11.5px] font-mono text-[var(--text-ink)] break-all">
                            {item.command}
                          </code>
                          <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                            {item.hint}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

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
                  onClearWsConfig?.();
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

        {/* Card 4: Browser-Direct Voice Output & Synthetic Mandarin Lip-Sync */}
        <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-ink)]">
              {voiceOutputEnabled ? (
                <Volume2 className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
              ) : (
                <VolumeX className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />
              )}
              语音朗读与合成口型（浏览器直连）
            </div>
            <span
              className={`rounded-[6px] px-2 py-0.5 text-[11px] font-medium ${
                voiceOutputEnabled
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-main)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
              }`}
            >
              {voiceOutputEnabled ? '已开启' : '已静音'}
            </span>
          </div>

          <label className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-[var(--text-ink)] cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(voiceOutputEnabled)}
              onChange={(e) => onToggleVoiceOutput?.(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent-main)] cursor-pointer"
            />
            <span>回复完成或流式分句时，使用浏览器轻量 TTS 朗读并驱动 5 元音口型动画</span>
          </label>

          <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
            {voiceSupported
              ? chineseVoiceCount > 0
                ? `已检测到 ${chineseVoiceCount} 个系统中文声线，将自动优选自然度最高的普通话语音；当连接本地 WS 后端并推流 CosyVoice 音频时会自动让位。`
                : '当前浏览器未检测到本地中文系统声线，开启后仍会通过纯合成中文节奏包络驱动舞台口型，绝不卡死。'
              : '当前环境不支持 Web Speech API，开启后将使用纯合成中文节奏包络驱动舞台口型。'}
            {' '}每个角色的语速、音调与偏好声线可在「角色工坊」中单独调节。
          </p>
        </div>
      </div>
    </ResponsiveDrawer>
  );
}
