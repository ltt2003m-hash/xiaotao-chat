import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  Camera,
  Check,
  CornerUpLeft,
  HeartHandshake,
  Image as ImageIcon,
  ImagePlus,
  Mic,
  MicOff,
  Monitor,
  Moon,
  MoonStar,
  Settings2,
  Sparkles,
  Square,
  Upload,
  X
} from 'lucide-react';
import { evaluateUserInputSafety } from '../../core/safetyGuardrail.js';
import { cn } from '../lib/cn.js';
import { feedback, haptic } from '../lib/feedback.js';
import { ComposerPet } from './ComposerPet.jsx';

function formatMsgTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function formatSeparator(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const hm = formatMsgTime(ts);
    if (sameDay) return hm;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  } catch {
    return '';
  }
}

const SEPARATOR_GAP_MS = 5 * 60 * 1000;

const chipClass =
  'press inline-flex items-center h-9 px-3.5 rounded-full border border-dashed border-[var(--accent-ring)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] hover:border-solid disabled:opacity-50 cursor-pointer';

const inBubbleQuickReplyClass =
  'press flex w-full items-center justify-between gap-2 rounded-[16px] border border-dashed border-[var(--accent-ring)] bg-[var(--bg-canvas)]/70 px-3.5 py-2.5 text-left text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] hover:border-solid disabled:opacity-50 cursor-pointer';

const ghostPillClass =
  'press inline-flex items-center gap-1.5 h-10 px-4 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer';

const solidPillClass =
  'press inline-flex items-center gap-1.5 h-10 px-4 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[13px] font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer';

const roundIconClass =
  'press inline-flex size-10 sm:size-9 shrink-0 items-center justify-center rounded-full cursor-pointer';

export function TimelineChat({
  character,
  messages = [],
  streamingText = '',
  isStreaming = false,
  isPlayingVoice = false,
  sendBusy = false,
  pendingCandidates = [],
  lateNightNudge = null,
  outboundSummary = '',
  attachedVision = null,
  isRecordingVoice = false,
  voiceInterimText = '',
  composerDockSlot = null,
  checkinCard = null,
  showFirstRunWelcome = false,
  offlineDemoActive = false,
  offlineDemoBeat = 0,
  offlineDemoChips = [],
  dreamRunning = false,
  unconfiguredPrompt = null,
  petEnabled = true,
  portraitUrl = '',
  faceRig = null,
  avatarTelemetry = null,
  nightTheme = false,
  onStartOfflineDemo,
  onQuickUploadPhoto,
  onOpenSettings,
  onSelectDemoChip,
  onTriggerDream,
  onDismissUnconfiguredPrompt,
  onSendInOfflineDemo,
  onSelectCheckinReply,
  onDismissCheckinCard,
  onSendMessage,
  onStopStreaming,
  onConfirmCandidate,
  onIgnoreCandidate,
  onDismissLateNightNudge,
  onPickVisionPhoto,
  onCaptureVisionCamera,
  onCaptureVisionScreen,
  onClearVision,
  onToggleVoiceRecord,
  onTypingChange
}) {
  const [inputText, setInputText] = useState('');
  const canStopPlayback = isStreaming || (isPlayingVoice && !inputText.trim() && !attachedVision);
  const [visionMenuOpen, setVisionMenuOpen] = useState(false);
  const [hopSignal, setHopSignal] = useState(0);
  const [quotedMsg, setQuotedMsg] = useState(null);
  const [tappedMsgId, setTappedMsgId] = useState(null);
  const scrollEndRef = useRef(null);
  const textareaRef = useRef(null);
  const photoInputRef = useRef(null);
  const welcomePhotoInputRef = useRef(null);
  const visionPopoverRef = useRef(null);
  const visionTriggerRef = useRef(null);
  const charName = character?.name || '小涛';
  const hasDraft = Boolean(inputText.trim()) || Boolean(attachedVision);

  useEffect(() => {
    if (
      messages.length > 1 ||
      streamingText ||
      pendingCandidates.length > 0 ||
      offlineDemoBeat >= 2
    ) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, streamingText, pendingCandidates.length, offlineDemoBeat]);

  useEffect(() => {
    if (voiceInterimText) {
      setInputText(voiceInterimText);
    }
  }, [voiceInterimText]);

  useEffect(() => {
    if (!quotedMsg) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setQuotedMsg(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [quotedMsg]);

  useEffect(() => {
    if (!visionMenuOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setVisionMenuOpen(false);
        visionTriggerRef.current?.focus?.();
      }
    };
    const onPointerDown = (e) => {
      if (
        !visionPopoverRef.current?.contains(e.target) &&
        !visionTriggerRef.current?.contains(e.target)
      ) {
        setVisionMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [visionMenuOpen]);

  const adjustTextareaHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  };

  useEffect(() => {
    adjustTextareaHeight();
  }, [inputText]);

  const handleSubmit = (e) => {
    e?.preventDefault?.();
    const cleaned = inputText.trim();
    if (!cleaned && !attachedVision) return;
    const safety = evaluateUserInputSafety(cleaned);
    const payload = quotedMsg && !safety.triggered
      ? `（回复「${quotedMsg.snippet}」）\n${cleaned}`
      : cleaned;
    onSendMessage(payload);
    setInputText('');
    setQuotedMsg(null);
    setVisionMenuOpen(false);
    onTypingChange?.(false, 0);
    if (!safety.triggered) {
      haptic('success');
      setHopSignal((n) => n + 1);
    }
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handlePhotoFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setVisionMenuOpen(false);
    if (file) onPickVisionPhoto?.(file);
  };

  const handleWelcomeAvatarPhoto = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onQuickUploadPhoto?.(file);
  };

  const handleStartQuote = (msg) => {
    const raw = String(msg?.content || '').replace(/\s+/g, ' ').trim();
    const snippet = raw.length > 36 ? `${raw.slice(0, 36)}…` : raw;
    setQuotedMsg({
      id: msg.id,
      sender: msg.role === 'user' ? '自己' : charName,
      snippet: snippet || '上一条消息'
    });
    setTappedMsgId(null);
    haptic('soft');
    textareaRef.current?.focus?.();
  };

  const caretProgress = Math.min(1, inputText.length / 40);
  const petMood =
    (isStreaming && !streamingText) || sendBusy
      ? 'thinking'
      : inputText.trim()
        ? 'typing'
        : nightTheme && !isStreaming
          ? 'sleep'
          : 'idle';

  let lastTs = 0;
  let lastRole = null;

  return (
    <div className="flex flex-1 min-h-0 min-w-0 flex-col bg-[var(--bg-canvas)]">
      {/* Scrollable Continuous Living Timeline */}
      <main
        aria-live="polite"
        className="clean-scroll flex-1 overflow-y-auto overflow-x-hidden px-4 sm:px-6 pt-3 pb-3"
      >
        <div className="mx-auto max-w-[680px] min-w-0">
          {/* First-run welcome card (unconfigured & not yet in offline demo) */}
          {showFirstRunWelcome && (
            <div
              data-first-run-welcome="true"
              className="relative mb-3 overflow-hidden rounded-[24px] bg-[var(--bg-surface)] p-4 sm:p-5 shadow-[var(--shadow-card)]"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -right-12 -top-14 size-36 rounded-full bg-[var(--accent-soft)]"
              />
              <div className="relative flex items-center gap-3">
                {portraitUrl ? (
                  <img
                    src={portraitUrl}
                    alt=""
                    className="size-12 shrink-0 rounded-full border-[3px] border-[var(--accent-fill)] object-cover object-top"
                  />
                ) : (
                  <span className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]">
                    <Sparkles className="h-5 w-5" strokeWidth={2} />
                  </span>
                )}
                <div className="min-w-0">
                  <div className="text-[15.5px] sm:text-[16px] font-bold text-[var(--text-ink)]">
                    无需配置，先和{charName}见个面
                  </div>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-[var(--text-muted)]">
                    先试试聊天、朗读和记忆。也可以上传自己的角色照片。
                  </p>
                </div>
              </div>
              <div className="relative mt-3.5 sm:mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-offline-demo-start="true"
                  onClick={(e) => {
                    feedback('success', { el: e.currentTarget, particles: { kind: 'sparkle', count: 7 } });
                    onStartOfflineDemo?.();
                  }}
                  className={solidPillClass}
                >
                  <Sparkles className="h-4 w-4" strokeWidth={2} />
                  一键开启离线体验
                </button>
                <button
                  type="button"
                  onClick={() => welcomePhotoInputRef.current?.click()}
                  className={ghostPillClass}
                >
                  <Upload className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={2} />
                  上传照片秒变化身
                </button>
                <button type="button" onClick={onOpenSettings} className={ghostPillClass}>
                  <Settings2 className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={2} />
                  配置 API / 本地后端
                </button>
              </div>
              <input
                ref={welcomePhotoInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleWelcomeAvatarPhoto}
              />
            </div>
          )}

          {/* Gentle Late-Night Rest Nudge */}
          <AnimatePresence>
            {lateNightNudge?.shouldNudge && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                className="mb-3 flex items-center justify-between gap-3 rounded-[16px] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)]"
              >
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-main)]">
                    <Moon className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <p className="text-[13px] leading-relaxed text-[var(--text-ink)]">
                    {lateNightNudge.message}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onDismissLateNightNudge}
                  aria-label="收起提醒"
                  className="press inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
                >
                  <X className="h-4 w-4" strokeWidth={2} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Direct-entry Daily Check-in Bubble (?action=checkin) with Muse full-width dashed quick-reply rows */}
          <AnimatePresence>
            {checkinCard && (
              <motion.div
                data-deep-link-card="checkin"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                className="mb-3 flex flex-col items-start"
              >
                <div className="w-full max-w-[92%] sm:max-w-[82%] rounded-[24px] rounded-bl-[6px] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[14px] font-bold text-[var(--text-ink)]">
                      <span className="inline-flex size-7 items-center justify-center rounded-full bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]">
                        <Sparkles className="h-3.5 w-3.5" strokeWidth={2.2} />
                      </span>
                      <span>{checkinCard.title || '每日打卡'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={onDismissCheckinCard}
                      aria-label="收起打卡卡片"
                      className="press inline-flex size-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
                    >
                      <X className="h-4 w-4" strokeWidth={2} />
                    </button>
                  </div>
                  <p className="text-[14px] leading-relaxed text-[var(--text-ink)]">
                    {checkinCard.message}
                  </p>
                  {Array.isArray(checkinCard.quickReplies) && checkinCard.quickReplies.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="px-1 text-[11px] font-medium text-[var(--text-muted)]">
                        点一下就可以
                      </div>
                      {checkinCard.quickReplies.map((reply) => (
                        <button
                          key={reply}
                          type="button"
                          data-in-bubble-quick-reply="true"
                          onClick={() => {
                            haptic('tap');
                            onSelectCheckinReply?.(reply);
                          }}
                          className={inBubbleQuickReplyClass}
                        >
                          <span className="truncate">{reply}</span>
                          <ArrowUp className="h-3.5 w-3.5 shrink-0 rotate-45 text-[var(--accent-main)]" strokeWidth={2.2} />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Timeline Messages with 6px intra-group rhythm */}
          {messages.map((msg) => {
            const ts = Number(msg.ts) || 0;
            const showSeparator = ts > 0 && (lastTs === 0 || ts - lastTs > SEPARATOR_GAP_MS);
            if (ts > 0) lastTs = ts;
            const sameRoleTight = !showSeparator && lastRole === msg.role && msg.kind !== 'safety_crisis' && msg.kind !== 'dream_note';
            lastRole = msg.kind === 'safety_crisis' || msg.kind === 'dream_note' ? null : msg.role;

            const separator = showSeparator ? (
              <div
                key={`sep-${msg.id}`}
                aria-hidden="true"
                className="flex justify-center pt-2 pb-1.5"
              >
                <span className="tabular-nums text-[11px] font-medium text-[var(--text-muted)]">
                  {formatSeparator(ts)}
                </span>
              </div>
            ) : null;

            if (msg.kind === 'safety_crisis') {
              return (
                <React.Fragment key={msg.id}>
                  {separator}
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                    className="mt-3 rounded-[16px] border border-[var(--safety-border)] bg-[var(--safety-bg)] p-4 space-y-3"
                  >
                    <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-ink)]">
                      <HeartHandshake className="h-4 w-4 shrink-0 text-[var(--accent-main)]" strokeWidth={1.8} />
                      <span>此刻请你先照顾好自己</span>
                    </div>
                    <p className="text-[14px] leading-[1.7] text-[var(--text-ink)]">
                      {msg.content}
                    </p>
                    {Array.isArray(msg.resources) && msg.resources.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                        {msg.resources.map((res) => (
                          <div
                            key={res.phone}
                            className="rounded-[10px] border border-[var(--safety-border)] bg-[var(--bg-surface)] px-3 py-2"
                          >
                            <div className="text-[12px] font-medium text-[var(--text-muted)]">
                              {res.name}
                            </div>
                            <div className="tabular-nums mt-0.5 text-[15px] font-semibold text-[var(--text-ink)]">
                              {res.phone}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                              {res.note}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </motion.div>
                </React.Fragment>
              );
            }

            if (msg.kind === 'dream_note') {
              return (
                <React.Fragment key={msg.id}>
                  {separator}
                  <div
                    data-action-status-card="true"
                    className="mt-3 mx-auto max-w-md rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--accent-main)]">
                        <MoonStar className="h-3.5 w-3.5" strokeWidth={2} />
                        <span>睡醒短笺 · 记忆已巩固</span>
                      </div>
                      <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-main)]">
                        已完成
                      </span>
                    </div>
                    <p className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--text-ink)]">
                      “{msg.content}”
                    </p>
                  </div>
                </React.Fragment>
              );
            }

            const isUser = msg.role === 'user';
            const showActionBar = tappedMsgId === msg.id;

            return (
              <React.Fragment key={msg.id}>
                {separator}
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                  className={cn(
                    'group flex flex-col min-w-0',
                    sameRoleTight ? 'mt-1.5' : 'mt-3',
                    isUser ? 'items-end' : 'items-start'
                  )}
                >
                  <div
                    onClick={() => setTappedMsgId((cur) => (cur === msg.id ? null : msg.id))}
                    className={cn(
                      'max-w-[84%] sm:max-w-[78%] min-w-0 rounded-[24px] px-4 py-2.5 text-[15px] leading-[1.62] whitespace-pre-wrap break-words [overflow-wrap:anywhere]',
                      isUser
                        ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)] rounded-br-[6px] font-medium'
                        : 'bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-[var(--shadow-card)] rounded-bl-[6px]'
                    )}
                  >
                    {msg.imagePreview && (
                      <img
                        src={msg.imagePreview}
                        alt="本轮附带画面"
                        className="mb-2 max-h-48 rounded-[16px] object-cover"
                      />
                    )}
                    <span>{msg.content}</span>
                  </div>

                  <div
                    className={cn(
                      'mt-1 flex items-center gap-1.5 px-1',
                      isUser ? 'flex-row-reverse' : 'flex-row'
                    )}
                  >
                    {!isUser && msg.isProactiveWhisper && (
                      <span
                        data-proactive-whisper-badge="true"
                        className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-main)]"
                      >
                        轻声搭话
                      </span>
                    )}
                    <button
                      type="button"
                      data-quote-reply-trigger="true"
                      aria-label="引用回复"
                      title="引用这条消息回复"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleStartQuote(msg);
                      }}
                      className={cn(
                        'press inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer',
                        showActionBar
                          ? 'opacity-100'
                          : 'opacity-65 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100'
                      )}
                    >
                      <CornerUpLeft className="size-3" strokeWidth={2} />
                      回复
                    </button>
                  </div>
                </motion.div>
              </React.Fragment>
            );
          })}

          {/* Streaming live assistant bubble */}
          {isStreaming && (
            <div className="mt-3 flex flex-col items-start min-w-0">
              <div className="max-w-[84%] sm:max-w-[78%] min-w-0 rounded-[24px] rounded-bl-[6px] bg-[var(--bg-surface)] px-4 py-2.5 text-[15px] leading-[1.62] text-[var(--text-ink)] shadow-[var(--shadow-card)] whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                {streamingText || (
                  <span className="inline-flex items-center gap-1 py-1.5" aria-label="正在回应...">
                    <span className="pet-dot size-[7px] rounded-full bg-[var(--accent-fill)]" />
                    <span className="pet-dot size-[7px] rounded-full bg-[var(--accent-fill)]" />
                    <span className="pet-dot size-[7px] rounded-full bg-[var(--accent-fill)]" />
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Offline Demo Beat 2: tappable chips triggering real 1-Tap Hermes Memory Candidates */}
          {offlineDemoActive && !isStreaming && offlineDemoBeat === 2 && offlineDemoChips.length > 0 && (
            <div data-offline-demo-beat="2" className="mt-3 space-y-2 pt-1">
              <div className="flex items-center gap-2 px-1">
                <span className="rounded-full bg-[var(--accent-fill)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--accent-fill-ink)]">
                  第 2 步 · 记忆提取
                </span>
                <span className="text-[12.5px] font-medium text-[var(--text-muted)]">
                  试试告诉{charName}一个你的小习惯
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {offlineDemoChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    data-offline-demo-chip={chip.id}
                    disabled={isStreaming || sendBusy}
                    onClick={() => {
                      haptic('tap');
                      onSelectDemoChip?.(chip.text);
                    }}
                    className={chipClass}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Offline Demo Beat 3: 1-Tap Dreaming Sleep Consolidation Showcase */}
          {offlineDemoActive && !isStreaming && offlineDemoBeat === 3 && (
            <div
              data-offline-demo-beat="3"
              className="mt-3 rounded-[24px] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)] space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[14px] font-bold text-[var(--text-ink)]">
                  <span className="inline-flex size-7 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-main)]">
                    <MoonStar className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <span>体验 Dreaming 睡眠期记忆巩固</span>
                </div>
                <span className="shrink-0 rounded-full bg-[var(--accent-fill)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--accent-fill-ink)]">
                  第 3 步
                </span>
              </div>
              <p className="text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                将刚才的互动整理进本机常驻档案并生成一句睡醒短笺，所有变更支持一键原子撤销。
              </p>
              <button
                type="button"
                data-offline-demo-dream="true"
                disabled={dreamRunning}
                onClick={() => {
                  haptic('soft');
                  onTriggerDream?.();
                }}
                className={solidPillClass}
              >
                <Sparkles className="h-4 w-4" strokeWidth={2} />
                {dreamRunning ? '正在整理记忆...' : '让 TA 睡一觉（Dreaming）'}
              </button>
            </div>
          )}

          {/* 1-Tap Hermes Candidate Memory Cards */}
          <AnimatePresence>
            {pendingCandidates.slice(0, 2).map((cand) => (
              <motion.div
                key={cand.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4, scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-[24px] bg-[var(--bg-surface)] py-2 pl-2 pr-2 shadow-[var(--shadow-card)]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-main)]">
                    <Sparkles className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <span className="text-[13px] text-[var(--text-ink)] truncate">
                    {character?.name || 'TA'}想记住：<strong className="font-semibold">「{cand.text}」</strong>
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      feedback('success', { el: e.currentTarget, particles: { kind: 'sparkle', count: 6, spread: 50 } });
                      onConfirmCandidate?.(cand.id);
                    }}
                    className="press inline-flex items-center gap-1 h-9 px-3.5 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
                    记住
                  </button>
                  <button
                    type="button"
                    onClick={() => onIgnoreCandidate?.(cand.id)}
                    className="press h-9 px-3 rounded-full text-[12.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    忽略
                  </button>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>

          <div ref={scrollEndRef} />
        </div>
      </main>

      {/* Floating pill composer */}
      <footer className="shrink-0 px-3 sm:px-6 pb-2 pt-1 bg-[var(--bg-canvas)]">
        <div className="mx-auto max-w-[680px] relative">
          {/* Calm unconfigured prompt banner */}
          {unconfiguredPrompt && (
            <div
              role="status"
              data-unconfigured-banner="true"
              className="mb-2 rounded-[24px] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)] space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] leading-relaxed text-[var(--text-ink)]">
                  {unconfiguredPrompt.message || '可以先试用离线体验，也可以在设置里连接模型。'}
                </p>
                <button
                  type="button"
                  onClick={onDismissUnconfiguredPrompt}
                  aria-label="收起提示"
                  className="press shrink-0 inline-flex size-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <X className="h-4 w-4" strokeWidth={2} />
                </button>
              </div>
              {unconfiguredPrompt.pendingText && (
                <p className="truncate text-[12px] text-[var(--text-muted)]">
                  待发送内容：「{unconfiguredPrompt.pendingText}」
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSendInOfflineDemo?.(unconfiguredPrompt.pendingText || '')}
                  className="press h-9 px-4 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  用离线体验模式回复
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDismissUnconfiguredPrompt?.();
                    onOpenSettings?.();
                  }}
                  className="press h-9 px-4 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  配置 API / 本地后端
                </button>
              </div>
            </div>
          )}

          {/* Attached Vision single-turn preview */}
          {attachedVision && (
            <div className="mb-2 flex items-center gap-3 rounded-[24px] bg-[var(--bg-surface)] py-2 pl-2 pr-3 shadow-[var(--shadow-card)]">
              <img
                src={attachedVision.dataUrl}
                alt="待发送画面"
                className="size-11 rounded-[16px] object-cover"
              />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-[var(--text-ink)]">
                  本轮附带{attachedVision.label || '画面'}
                </div>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  仅本轮对话可见，不会写入长期记忆与导出档案
                </div>
              </div>
              <button
                type="button"
                onClick={onClearVision}
                aria-label="移除附带画面"
                className="press inline-flex size-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </div>
          )}

          {/* Muse quote-reply context strip (strictly cleared above ComposerPet perch) */}
          {quotedMsg && (
            <div
              data-quote-banner="true"
              className="mb-2 flex items-center justify-between gap-2 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2 shadow-[var(--shadow-card)]"
            >
              <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
                <CornerUpLeft className="size-3.5 shrink-0 text-[var(--accent-main)]" strokeWidth={2.2} />
                <span className="shrink-0 font-semibold text-[var(--accent-main)]">
                  正在回复 {quotedMsg.sender}
                </span>
                <span className="truncate text-[var(--text-muted)]">{quotedMsg.snippet}</span>
              </div>
              <button
                type="button"
                onClick={() => setQuotedMsg(null)}
                aria-label="取消引用"
                className="press inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                <X className="size-3.5" strokeWidth={2.2} />
              </button>
            </div>
          )}

          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handlePhotoFile}
          />

          {/* Q-mini pet perched on the composer edge (40px reserved clearance above composer) */}
          <div className={cn('relative', petEnabled && 'mt-10')}>
            {/* Vision source popover */}
            <AnimatePresence>
              {visionMenuOpen && (
                <motion.div
                  ref={visionPopoverRef}
                  role="dialog"
                  aria-label="图片与屏幕视觉入口"
                  initial={{ opacity: 0, y: 6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.96 }}
                  transition={{ duration: 0.12 }}
                  className={cn(
                    'absolute bottom-full mb-2 z-30 flex items-center gap-1 rounded-full bg-[var(--bg-surface)] p-1.5 shadow-[var(--shadow-float)]',
                    petEnabled ? 'left-14' : 'left-0'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    <ImageIcon className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={2} />
                    选照片
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setVisionMenuOpen(false);
                      onCaptureVisionCamera?.();
                    }}
                    className="press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    <Camera className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={2} />
                    拍一张
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setVisionMenuOpen(false);
                      onCaptureVisionScreen?.();
                    }}
                    className="press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    <Monitor className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={2} />
                    看屏幕
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            {petEnabled && (
              <ComposerPet
                name={charName}
                portraitUrl={portraitUrl}
                faceRig={faceRig}
                mood={petMood}
                caretProgress={caretProgress}
                telemetry={avatarTelemetry}
                hopSignal={hopSignal}
              />
            )}

            {/* Main pill composer */}
            <form
              onSubmit={handleSubmit}
              className="relative flex items-end gap-1 rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1.5 shadow-[var(--shadow-float)]"
            >
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setVisionMenuOpen((v) => !v)}
                  aria-label="给 TA 看画面"
                  aria-expanded={visionMenuOpen}
                  aria-haspopup="dialog"
                  title="给 TA 看照片、拍一张或截取屏幕"
                  className={cn(
                    roundIconClass,
                    visionMenuOpen || attachedVision
                      ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]'
                      : 'bg-[var(--accent-soft)] text-[var(--accent-main)] hover:bg-[var(--accent-ring)]'
                  )}
                  ref={visionTriggerRef}
                >
                  <ImagePlus className="h-[18px] w-[18px]" strokeWidth={2} />
                </button>

                {composerDockSlot && (
                  <div data-slot-host="composer_dock" className="flex items-center gap-1">
                    {composerDockSlot}
                  </div>
                )}
              </div>

              <textarea
                ref={textareaRef}
                rows={1}
                value={inputText}
                onChange={(e) => {
                  const val = e.target.value;
                  setInputText(val);
                  onTypingChange?.(Boolean(val.trim()), Math.min(1, val.length / 40));
                }}
                onKeyDown={handleKeyDown}
                placeholder={`和${charName}说点什么…`}
                aria-label="输入消息"
                className="flex-1 min-w-0 max-h-[132px] resize-none bg-transparent py-2 px-2 text-base leading-relaxed text-[var(--text-ink)] placeholder:text-[var(--text-muted)] focus:outline-none sm:text-[15px]"
              />

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={onToggleVoiceRecord}
                  aria-pressed={isRecordingVoice}
                  aria-label={isRecordingVoice ? '结束录音并发送' : '语音输入'}
                  title={isRecordingVoice ? '再次点击结束并发送' : '语音输入'}
                  className={cn(
                    roundIconClass,
                    isRecordingVoice
                      ? 'bg-[var(--danger-main)] text-[var(--danger-ink)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)]'
                  )}
                >
                  {isRecordingVoice ? (
                    <MicOff className="h-[18px] w-[18px]" strokeWidth={2} />
                  ) : (
                    <Mic className="h-[18px] w-[18px]" strokeWidth={2} />
                  )}
                </button>

                {canStopPlayback ? (
                  <button
                    type="button"
                    onClick={onStopStreaming}
                    aria-label={isStreaming ? '立即停止回复' : '立即停止朗读'}
                    title={isStreaming ? '立即停止本轮回复' : '立即停止朗读'}
                    className="press inline-flex h-10 sm:h-9 min-w-10 px-3.5 items-center gap-1.5 rounded-full bg-[var(--danger-main)] text-[var(--danger-ink)] text-[13px] font-semibold hover:opacity-90 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    停止
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!hasDraft}
                    aria-label="发送消息"
                    className={cn(
                      roundIconClass,
                      hasDraft
                        ? 'send-pop bg-[var(--accent-fill)] text-[var(--accent-fill-ink)] hover:bg-[var(--accent-fill-hi)] shadow-[0_6px_14px_-6px_rgb(var(--accent-rgb)/0.9)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] cursor-default'
                    )}
                  >
                    <ArrowUp className="h-[18px] w-[18px]" strokeWidth={2.6} />
                  </button>
                )}
              </div>
            </form>
          </div>

          {/* Subtle transparency footer */}
          <div className="mt-1 flex items-center justify-between gap-2 px-2 text-[10.5px] text-[var(--text-muted)]">
            <span className="truncate">{outboundSummary || '本地存储 · 随时可导出或清空'}</span>
            <span className="shrink-0 hidden sm:inline">AI 角色模拟 · 隐私本机留存</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
