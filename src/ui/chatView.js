// Chat view: message list, per-message "记住这件事" confirmation modal,
// streaming turn updates, IME-safe mobile composer, outbound scope summary,
// and strictly local draft-watch activity detection.

import { EPISODE_TITLE } from '../config/persona.js';

const PAUSE_WATCH_DELAY_MS = 1400;
const DELETE_WATCH_HOLD_MS = 4500;

function parseTagsInput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(/[,，、\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildSuggestedMemoryText(msg) {
  const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
  if (!content) return '';
  const singleLine = content.replace(/\s+/g, ' ');
  return singleLine.length > 140 ? `${singleLine.slice(0, 140)}…` : singleLine;
}

export function createChatView({
  messagesEl,
  formEl,
  inputEl,
  voiceBtnEl = null,
  sendBtnEl,
  outboundSummaryEl,
  rememberModalEl,
  rememberTextEl,
  rememberTagsEl,
  rememberConfirmBtnEl,
  rememberCancelBtnEl,
  rememberCloseBtnEl,
  onSend = () => {},
  onStop = () => {},
  onVoiceToggle = () => {},
  onRememberConfirm = async () => {},
  onDraftWatchChange = () => {}
} = {}) {
  if (!messagesEl || !formEl || !inputEl || !sendBtnEl) {
    throw new Error('createChatView requires messagesEl, formEl, inputEl, and sendBtnEl');
  }

  let isGenerating = false;
  let isOfflineReadOnly = false;
  let voiceState = 'idle'; // 'idle' | 'recording' | 'processing'
  let voiceCustomLabel = '';
  let pendingRememberSource = null;

  // Map<runId, { userRow, assistantRow, assistantBubble, assistantFoot }>
  const activeStreamRows = new Map();

  // Strictly local draft-watch timers (draft never leaves this device)
  let pauseTimer = null;
  let releaseTimer = null;
  let lastDraftLength = 0;

  function clearDraftTimers() {
    if (pauseTimer) {
      clearTimeout(pauseTimer);
      pauseTimer = null;
    }
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  }

  function resetDraftWatch() {
    clearDraftTimers();
    lastDraftLength = inputEl.value.length;
    onDraftWatchChange(false);
  }

  function scheduleDraftWatchRelease() {
    if (releaseTimer) clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (!inputEl.value.trim()) {
        onDraftWatchChange(false);
      }
    }, DELETE_WATCH_HOLD_MS);
  }

  function scrollToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function autoResizeInput() {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 132)}px`;
  }

  function openRememberModal(msg) {
    if (isOfflineReadOnly || !rememberModalEl || !rememberTextEl) return;
    pendingRememberSource = msg || null;
    rememberTextEl.value = buildSuggestedMemoryText(msg);
    if (rememberTagsEl) rememberTagsEl.value = '';
    rememberModalEl.classList.remove('hidden');
    setTimeout(() => {
      rememberTextEl.focus();
      rememberTextEl.setSelectionRange(rememberTextEl.value.length, rememberTextEl.value.length);
    }, 10);
  }

  function closeRememberModal() {
    pendingRememberSource = null;
    if (rememberModalEl) {
      rememberModalEl.classList.add('hidden');
    }
  }

  function buildRememberButton(msg) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-remember';
    btn.textContent = '记住这件事';
    btn.addEventListener('click', () => openRememberModal(msg));
    return btn;
  }

  function createMessageNode(msg, { allowRemember = true } = {}) {
    const role = msg.role === 'user' ? 'user' : 'assistant';
    const row = document.createElement('div');
    row.className = `msg-row ${role}`;
    if (msg.id) row.dataset.msgId = msg.id;

    if (role === 'assistant') {
      const label = document.createElement('div');
      label.className = 'msg-label';
      label.textContent = '小涛';
      row.appendChild(label);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = typeof msg.content === 'string' ? msg.content : '';
    row.appendChild(bubble);

    const foot = document.createElement('div');
    foot.className = 'msg-foot';
    if (allowRemember && !isOfflineReadOnly && typeof msg.content === 'string' && msg.content.trim()) {
      foot.appendChild(buildRememberButton(msg));
    }
    row.appendChild(foot);

    return { row, bubble, foot };
  }

  function renderMessages(messages = [], { episodeTitle = EPISODE_TITLE } = {}) {
    activeStreamRows.clear();
    messagesEl.innerHTML = '';

    const frag = document.createDocumentFragment();
    const tag = document.createElement('div');
    tag.className = 'episode-tag';
    tag.textContent = episodeTitle || EPISODE_TITLE;
    frag.appendChild(tag);

    for (const msg of messages) {
      if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
      frag.appendChild(createMessageNode(msg).row);
    }

    messagesEl.appendChild(frag);
    scrollToBottom();
  }

  function appendStreamingTurn(runId, userMsg) {
    const userNode = createMessageNode(userMsg, { allowRemember: true });
    messagesEl.appendChild(userNode.row);

    const assistantNode = createMessageNode(
      { role: 'assistant', content: '' },
      { allowRemember: false }
    );
    assistantNode.bubble.innerHTML = '<span class="typing" aria-label="小涛正在输入"><span></span><span></span><span></span></span>';
    messagesEl.appendChild(assistantNode.row);

    activeStreamRows.set(runId, {
      userRow: userNode.row,
      assistantRow: assistantNode.row,
      assistantBubble: assistantNode.bubble,
      assistantFoot: assistantNode.foot
    });

    scrollToBottom();
  }

  function updateStreamingText(runId, fullText) {
    const entry = activeStreamRows.get(runId);
    if (!entry) return false;
    entry.assistantBubble.textContent = fullText;
    scrollToBottom();
    return true;
  }

  function finalizeStreamingTurn(runId, assistantMsg) {
    const entry = activeStreamRows.get(runId);
    if (!entry) return;
    entry.assistantBubble.textContent = assistantMsg.content;
    entry.assistantFoot.innerHTML = '';
    if (!isOfflineReadOnly && assistantMsg.content.trim()) {
      entry.assistantFoot.appendChild(buildRememberButton(assistantMsg));
    }
    activeStreamRows.delete(runId);
    scrollToBottom();
  }

  function removeStreamingTurn(runId) {
    const entry = activeStreamRows.get(runId);
    if (!entry) return;
    entry.assistantRow.remove();
    entry.userRow.remove();
    activeStreamRows.delete(runId);
  }

  function showError(text) {
    const box = document.createElement('div');
    box.className = 'error-box';
    box.textContent = text;
    messagesEl.appendChild(box);
    scrollToBottom();
  }

  function syncVoiceButton() {
    if (!voiceBtnEl) return;
    const labelEl = voiceBtnEl.querySelector('.voice-label');
    if (isOfflineReadOnly) {
      voiceBtnEl.disabled = true;
      voiceBtnEl.setAttribute('aria-pressed', 'false');
      voiceBtnEl.classList.remove('is-recording', 'is-processing');
      if (labelEl) labelEl.textContent = '语音';
      return;
    }
    const isRecording = voiceState === 'recording';
    const isProcessing = voiceState === 'processing';
    voiceBtnEl.disabled = isProcessing;
    voiceBtnEl.setAttribute('aria-pressed', String(isRecording));
    voiceBtnEl.classList.toggle('is-recording', isRecording);
    voiceBtnEl.classList.toggle('is-processing', isProcessing);
    const defaultLabel = isRecording ? '说完' : isProcessing ? '识别中' : '语音';
    if (labelEl) {
      labelEl.textContent = voiceCustomLabel || defaultLabel;
    } else {
      voiceBtnEl.textContent = voiceCustomLabel || defaultLabel;
    }
  }

  function syncComposerState() {
    if (isOfflineReadOnly) {
      inputEl.disabled = true;
      inputEl.placeholder = '离线只读查看模式 · 退出后可继续对话';
      sendBtnEl.disabled = true;
      sendBtnEl.textContent = '只读';
      sendBtnEl.classList.remove('is-stop');
      syncVoiceButton();
      return;
    }

    inputEl.disabled = false;
    inputEl.placeholder = '跟小涛说点什么...';
    sendBtnEl.disabled = false;
    sendBtnEl.textContent = isGenerating ? '停止' : '发送';
    sendBtnEl.classList.toggle('is-stop', isGenerating);
    syncVoiceButton();
  }

  function setVoiceState(nextState = 'idle', { label = '' } = {}) {
    const normalized =
      nextState === 'recording' || nextState === 'processing' ? nextState : 'idle';
    voiceState = normalized;
    voiceCustomLabel = typeof label === 'string' ? label : '';
    syncVoiceButton();
  }

  function setGenerating(flag) {
    isGenerating = Boolean(flag);
    if (isGenerating) {
      resetDraftWatch();
    }
    syncComposerState();
  }

  function setOfflineReadOnly(flag) {
    isOfflineReadOnly = Boolean(flag);
    if (isOfflineReadOnly) {
      voiceState = 'idle';
      voiceCustomLabel = '';
      resetDraftWatch();
      closeRememberModal();
    }
    syncComposerState();
  }

  function setOutboundSummary(summaryText) {
    if (!outboundSummaryEl) return;
    outboundSummaryEl.textContent =
      summaryText || '本轮发送：角色设定 + 0条已确认记忆 + 最近0轮对话（草稿不上传）';
  }

  function getInputValue() {
    return inputEl.value;
  }

  function setInputValue(value, { focus = false } = {}) {
    inputEl.value = typeof value === 'string' ? value : '';
    lastDraftLength = inputEl.value.length;
    autoResizeInput();
    if (!inputEl.value.trim()) {
      resetDraftWatch();
    }
    if (focus) {
      inputEl.focus();
    }
  }

  function restoreUnsentTextIfEmpty(text) {
    if (!inputEl.value.trim() && typeof text === 'string' && text.trim()) {
      setInputValue(text);
    }
  }

  // Composer events
  inputEl.addEventListener('input', (e) => {
    autoResizeInput();
    if (isGenerating || isOfflineReadOnly) return;

    const val = inputEl.value;
    const trimmed = val.trim();
    const prevLength = lastDraftLength;
    const isDelete =
      (typeof e.inputType === 'string' && e.inputType.toLowerCase().includes('delete')) ||
      val.length < prevLength;
    lastDraftLength = val.length;

    clearDraftTimers();

    // Deleting text (including clearing everything just typed) triggers local watch hold
    if (isDelete && prevLength >= 2) {
      onDraftWatchChange(true);
      scheduleDraftWatchRelease();
      return;
    }

    if (!trimmed) {
      onDraftWatchChange(false);
      return;
    }

    pauseTimer = setTimeout(() => {
      pauseTimer = null;
      if (!isGenerating && !isOfflineReadOnly && inputEl.value.trim()) {
        onDraftWatchChange(true);
      }
    }, 1100);
  });

  inputEl.addEventListener('blur', () => {
    if (!inputEl.value.trim() && !releaseTimer) {
      resetDraftWatch();
    }
  });

  inputEl.addEventListener('keydown', (e) => {
    // Chinese IME protection
    if (e.isComposing || e.keyCode === 229) return;
    if (isOfflineReadOnly) return;

    const isTouch = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    if (!isTouch && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (isGenerating) {
        onStop();
      } else {
        onSend(inputEl.value);
      }
    }
  });

  formEl.addEventListener('submit', (e) => {
    e.preventDefault();
    if (isOfflineReadOnly) return;
    if (isGenerating) {
      onStop();
    } else {
      onSend(inputEl.value);
    }
  });

  if (voiceBtnEl) {
    voiceBtnEl.addEventListener('click', () => {
      if (isOfflineReadOnly || voiceState === 'processing') return;
      onVoiceToggle();
    });
  }

  // Remember modal events
  if (rememberConfirmBtnEl && rememberTextEl) {
    rememberConfirmBtnEl.addEventListener('click', async () => {
      const text = rememberTextEl.value.trim();
      if (!text) {
        rememberTextEl.focus();
        return;
      }
      const tags = rememberTagsEl ? parseTagsInput(rememberTagsEl.value) : [];
      const source = pendingRememberSource;
      closeRememberModal();
      await onRememberConfirm({
        text,
        tags,
        sourceTurnId: source?.turnId ?? source?.id ?? null
      });
    });
  }

  if (rememberCancelBtnEl) {
    rememberCancelBtnEl.addEventListener('click', closeRememberModal);
  }
  if (rememberCloseBtnEl) {
    rememberCloseBtnEl.addEventListener('click', closeRememberModal);
  }
  if (rememberModalEl) {
    rememberModalEl.addEventListener('click', (e) => {
      if (e.target === rememberModalEl) {
        closeRememberModal();
      }
    });
  }

  syncComposerState();

  return {
    renderMessages,
    appendStreamingTurn,
    updateStreamingText,
    finalizeStreamingTurn,
    removeStreamingTurn,
    showError,
    setGenerating,
    setVoiceState,
    setOfflineReadOnly,
    setOutboundSummary,
    getInputValue,
    setInputValue,
    restoreUnsentTextIfEmpty,
    scrollToBottom,
    resetDraftWatch
  };
}
