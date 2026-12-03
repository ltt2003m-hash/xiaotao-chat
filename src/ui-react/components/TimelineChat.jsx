import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  Blocks,
  Camera,
  Check,
  HeartHandshake,
  Image as ImageIcon,
  Mic,
  MicOff,
  Monitor,
  Moon,
  Sparkles,
  Square,
  X
} from 'lucide-react';
import { cn } from '../lib/cn.js';

function formatMsgTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export function TimelineChat({
  character,
  messages = [],
  streamingText = '',
  isStreaming = false,
  pendingCandidates = [],
  lateNightNudge = null,
  outboundSummary = '',
  attachedVision = null,
  isRecordingVoice = false,
  voiceInterimText = '',
  pluginCount = 0,
  enabledPluginCount = 0,
  composerDockSlot = null,
  checkinCard = null,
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
  onOpenPluginDock
}) {
  const [inputText, setInputText] = useState('');
  const [visionMenuOpen, setVisionMenuOpen] = useState(false);
  const scrollEndRef = useRef(null);
  const textareaRef = useRef(null);
  const photoInputRef = useRef(null);

  useEffect(() => {
    if (messages.length > 1 || streamingText || pendingCandidates.length > 0) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, streamingText, pendingCandidates.length]);

  useEffect(() => {
    if (voiceInterimText) {
      setInputText(voiceInterimText);
    }
  }, [voiceInterimText]);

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
    onSendMessage(cleaned);
    setInputText('');
    setVisionMenuOpen(false);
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

  return (
    <div className="flex flex-1 min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Scrollable Continuous Living Timeline */}
      <main
        aria-live="polite"
        className="clean-scroll flex-1 overflow-y-auto px-4 sm:px-6 pt-4 pb-6"
      >
        <div className="mx-auto max-w-[680px] space-y-4">
          {/* Gentle Late-Night Rest Nudge */}
          <AnimatePresence>
            {lateNightNudge?.shouldNudge && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                className="flex items-start justify-between gap-3 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)]"
              >
                <div className="flex items-start gap-2.5">
                  <Moon className="h-4 w-4 text-[var(--accent-main)] mt-0.5 shrink-0" strokeWidth={1.7} />
                  <p className="text-[13px] leading-relaxed text-[var(--text-ink)]">
                    {lateNightNudge.message}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onDismissLateNightNudge}
                  aria-label="收起提醒"
                  className="text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                >
                  <X className="h-4 w-4" strokeWidth={1.7} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Direct-entry Daily Check-in Card (?action=checkin) */}
          <AnimatePresence>
            {checkinCard && (
              <motion.div
                data-deep-link-card="checkin"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                className="rounded-[16px] border border-[var(--safety-border)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)] space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--accent-main)]">
                    <Sparkles className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                    <span>{checkinCard.title || '每日打卡'}</span>
                  </div>
                  <button
                    type="button"
                    onClick={onDismissCheckinCard}
                    aria-label="收起打卡卡片"
                    className="text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                  >
                    <X className="h-4 w-4" strokeWidth={1.7} />
                  </button>
                </div>
                <p className="text-[13.5px] leading-relaxed text-[var(--text-ink)]">
                  {checkinCard.message}
                </p>
                {Array.isArray(checkinCard.quickReplies) && checkinCard.quickReplies.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {checkinCard.quickReplies.map((reply) => (
                      <button
                        key={reply}
                        type="button"
                        onClick={() => onSelectCheckinReply?.(reply)}
                        className="tx-surface h-8 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-main)] hover:border-[var(--safety-border)] cursor-pointer"
                      >
                        {reply}
                      </button>
                    ))}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Timeline Messages */}
          {messages.map((msg) => {
            if (msg.kind === 'safety_crisis') {
              return (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                  className="rounded-[16px] border border-[var(--safety-border)] bg-[var(--safety-bg)] p-4 space-y-3"
                >
                  <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--accent-main)]">
                    <HeartHandshake className="h-4 w-4 shrink-0" strokeWidth={1.8} />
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
                          className="rounded-[12px] border border-[var(--safety-border)] bg-[var(--bg-surface)] px-3 py-2"
                        >
                          <div className="text-[12px] font-medium text-[var(--text-muted)]">
                            {res.name}
                          </div>
                          <div className="tabular-nums mt-0.5 text-[15px] font-semibold text-[var(--accent-main)]">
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
              );
            }

            if (msg.kind === 'dream_note') {
              return (
                <div
                  key={msg.id}
                  className="mx-auto max-w-md rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 text-center shadow-[var(--shadow-card)]"
                >
                  <div className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent-main)]">
                    <Sparkles className="h-3.5 w-3.5" strokeWidth={1.7} />
                    睡醒短笺 · 记忆已巩固
                  </div>
                  <p className="mt-1 text-[13.5px] leading-relaxed text-[var(--text-ink)]">
                    “{msg.content}”
                  </p>
                </div>
              );
            }

            const isUser = msg.role === 'user';

            return (
              <motion.div
                key={msg.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: 'spring', stiffness: 340, damping: 32 }}
                className={cn('flex flex-col', isUser ? 'items-end' : 'items-start')}
              >
                <div
                  className={cn(
                    'max-w-[88%] sm:max-w-[82%] rounded-[16px] px-4 py-3 text-[14.5px] leading-[1.68] whitespace-pre-wrap break-words',
                    isUser
                      ? 'bg-[var(--text-ink)] text-[var(--bg-surface)] rounded-br-[6px]'
                      : 'bg-[var(--bg-surface)] text-[var(--text-ink)] border border-[var(--border-hairline)] shadow-[var(--shadow-card)] rounded-bl-[6px]'
                  )}
                >
                  {msg.imagePreview && (
                    <img
                      src={msg.imagePreview}
                      alt="本轮附带画面"
                      className="mb-2 max-h-48 rounded-[10px] object-cover border border-white/15"
                    />
                  )}
                  <span>{msg.content}</span>
                </div>
                <span className="tabular-nums mt-1 px-1 text-[11px] text-[var(--text-muted)]">
                  {isUser ? '你' : character?.name || '小涛'}
                  {msg.ts ? ` · ${formatMsgTime(msg.ts)}` : ''}
                </span>
              </motion.div>
            );
          })}

          {/* Streaming live assistant bubble */}
          {isStreaming && (
            <div className="flex flex-col items-start">
              <div className="max-w-[88%] sm:max-w-[82%] rounded-[16px] rounded-bl-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 text-[14.5px] leading-[1.68] text-[var(--text-ink)] shadow-[var(--shadow-card)] whitespace-pre-wrap break-words">
                {streamingText || (
                  <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)] text-[13.5px]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-main)] animate-pulse" />
                    正在回应...
                  </span>
                )}
              </div>
            </div>
          )}

          {/* 1-Tap Hermes Candidate Memory Cards */}
          <AnimatePresence>
            {pendingCandidates.slice(0, 2).map((cand) => (
              <motion.div
                key={cand.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-[var(--shadow-card)]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-main)] shrink-0" strokeWidth={1.8} />
                  <span className="text-[12.5px] text-[var(--text-ink)] truncate">
                    {character?.name || 'TA'}想记住：<strong className="font-medium">「{cand.text}」</strong>
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onConfirmCandidate?.(cand.id)}
                    className="tx-surface inline-flex items-center gap-1 h-7 px-2.5 rounded-[8px] bg-[var(--accent-main)] text-white text-[12px] font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
                  >
                    <Check className="h-3 w-3" strokeWidth={2.2} />
                    记住
                  </button>
                  <button
                    type="button"
                    onClick={() => onIgnoreCandidate?.(cand.id)}
                    className="tx-surface h-7 px-2.5 rounded-[8px] border border-[var(--border-hairline)] text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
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

      {/* Floating Island Composer Dock */}
      <footer className="shrink-0 px-3 sm:px-6 pb-3 pt-1 safe-bottom bg-[var(--bg-canvas)]">
        <div className="mx-auto max-w-[680px] relative">
          {/* Attached Vision single-turn preview */}
          {attachedVision && (
            <div className="mb-2 flex items-center gap-3 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 shadow-[var(--shadow-card)]">
              <img
                src={attachedVision.dataUrl}
                alt="待发送画面"
                className="h-11 w-11 rounded-[8px] object-cover border border-[var(--border-hairline)]"
              />
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium text-[var(--text-ink)]">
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
                className="tx-surface inline-flex h-7 w-7 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.7} />
              </button>
            </div>
          )}

          {/* Vision source popover */}
          <AnimatePresence>
            {visionMenuOpen && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 6 }}
                transition={{ duration: 0.14 }}
                className="absolute bottom-full left-0 mb-2 z-30 flex items-center gap-1 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1.5 shadow-[var(--shadow-float)]"
              >
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[9px] text-[12.5px] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-main)]" strokeWidth={1.7} />
                  选照片
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVisionMenuOpen(false);
                    onCaptureVisionCamera?.();
                  }}
                  className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[9px] text-[12.5px] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <Camera className="h-3.5 w-3.5 text-[var(--accent-main)]" strokeWidth={1.7} />
                  拍一张
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVisionMenuOpen(false);
                    onCaptureVisionScreen?.();
                  }}
                  className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[9px] text-[12.5px] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <Monitor className="h-3.5 w-3.5 text-[var(--accent-main)]" strokeWidth={1.7} />
                  看屏幕
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handlePhotoFile}
          />

          {/* Main floating composer island */}
          <form
            onSubmit={handleSubmit}
            className="flex items-end gap-1.5 rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 shadow-[var(--shadow-float)]"
          >
            {/* Left dock tools: Vision + Dynamic composer_dock Slot + Plugin Dock */}
            <div className="flex items-center gap-1 pb-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setVisionMenuOpen((v) => !v)}
                aria-label="给 TA 看画面"
                title="给 TA 看照片、拍一张或截取屏幕"
                className={cn(
                  'tx-surface inline-flex h-9 w-9 items-center justify-center rounded-[10px] cursor-pointer',
                  visionMenuOpen || attachedVision
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-main)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)]'
                )}
              >
                <ImageIcon className="h-4 w-4" strokeWidth={1.75} />
              </button>

              {composerDockSlot && (
                <div data-slot-host="composer_dock" className="flex items-center gap-1">
                  {composerDockSlot}
                </div>
              )}

              <button
                type="button"
                onClick={onOpenPluginDock}
                aria-label="打开玩法与插件扩展坞"
                title={`玩法与插件扩展坞（已启用 ${enabledPluginCount} / 共 ${pluginCount} 项）`}
                className="tx-surface relative inline-flex h-9 w-9 items-center justify-center rounded-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                <Blocks className="h-4 w-4" strokeWidth={1.75} />
                {enabledPluginCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-main)]"
                  />
                )}
              </button>
            </div>

            <textarea
              ref={textareaRef}
              rows={1}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={`跟${character?.name || 'TA'}说点什么...`}
              aria-label="输入消息"
              className="flex-1 max-h-[132px] resize-none bg-transparent py-2 px-1.5 text-[14.5px] leading-relaxed text-[var(--text-ink)] placeholder:text-[var(--text-muted)]/75 focus:outline-none"
            />

            {/* Right controls: Voice + Send / Local Stop */}
            <div className="flex items-center gap-1 pb-0.5 shrink-0">
              <button
                type="button"
                onClick={onToggleVoiceRecord}
                aria-pressed={isRecordingVoice}
                aria-label={isRecordingVoice ? '结束录音并发送' : '语音输入'}
                title={isRecordingVoice ? '再次点击结束并发送' : '语音输入'}
                className={cn(
                  'tx-surface inline-flex h-9 w-9 items-center justify-center rounded-[10px] cursor-pointer',
                  isRecordingVoice
                    ? 'bg-[var(--danger-main)] text-white'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)]'
                )}
              >
                {isRecordingVoice ? (
                  <MicOff className="h-4 w-4" strokeWidth={1.8} />
                ) : (
                  <Mic className="h-4 w-4" strokeWidth={1.75} />
                )}
              </button>

              {isStreaming ? (
                <button
                  type="button"
                  onClick={onStopStreaming}
                  aria-label="立即停止回复"
                  title="立即停止本轮回复"
                  className="tx-surface inline-flex h-9 px-3 items-center gap-1.5 rounded-[10px] bg-[var(--danger-main)] text-white text-[13px] font-medium hover:opacity-90 cursor-pointer"
                >
                  <Square className="h-3 w-3 fill-current" />
                  停止
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!inputText.trim() && !attachedVision}
                  aria-label="发送消息"
                  className="tx-surface inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] hover:opacity-90 disabled:opacity-35 cursor-pointer"
                >
                  <ArrowUp className="h-4 w-4" strokeWidth={2} />
                </button>
              )}
            </div>
          </form>

          {/* Subtle transparency footer */}
          <div className="mt-1.5 flex items-center justify-between gap-2 px-1 text-[11px] text-[var(--text-muted)]">
            <span className="truncate">{outboundSummary || '本地存储 · 随时可导出或清空'}</span>
            <span className="shrink-0 hidden sm:inline">AI 角色模拟 · 隐私本机留存</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
