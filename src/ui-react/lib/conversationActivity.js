import { CALL_STATES } from '../../runtime/handsFreeCall.js';

const ACTIVITIES = {
  idle: { id: 'idle', label: '等你开口' },
  preparing: { id: 'preparing', label: '准备回复' },
  replying: { id: 'replying', label: '正在回复' },
  listening: { id: 'listening', label: '正在倾听' },
  recording: { id: 'recording', label: '正在听你说' },
  recognizing: { id: 'recognizing', label: '正在识别语音' },
  speaking: { id: 'speaking', label: '正在说话' },
  dreaming: { id: 'dreaming', label: '正在整理记忆' }
};

export function resolveConversationActivity({
  callState,
  isRecordingVoice,
  isPlayingVoice,
  isStreaming,
  hasReplyText,
  sendBusy,
  dreamRunning
}) {
  if (isRecordingVoice || callState === CALL_STATES.RECORDING) return ACTIVITIES.recording;
  if (callState === CALL_STATES.RECOGNIZING) return ACTIVITIES.recognizing;
  if (isPlayingVoice) return ACTIVITIES.speaking;
  if (isStreaming && hasReplyText) return ACTIVITIES.replying;
  if (isStreaming || sendBusy || callState === CALL_STATES.RESPONDING) return ACTIVITIES.preparing;
  if (callState === CALL_STATES.LISTENING) return ACTIVITIES.listening;
  if (dreamRunning) return ACTIVITIES.dreaming;
  return ACTIVITIES.idle;
}
