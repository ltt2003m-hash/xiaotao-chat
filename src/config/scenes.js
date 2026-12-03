// Scene configuration, prop states, 3 visual poses, and allowed action FSM whitelist.

export const SCENE_ID = 'rainy-home';

export const STAGE_POSES = Object.freeze({
  idle: {
    id: 'idle',
    label: '待机 · 玄关守候',
    caption: '系着素色围裙，在玄关暖灯下等你。',
    imageWebp: './assets/xiaotao-idle.webp',
    imageJpg: './assets/xiaotao-idle.jpg'
  },
  towel: {
    id: 'towel',
    label: '递毛巾 · 嘴硬手忙',
    caption: '板着脸把烘热的干毛巾往你头上一搭。',
    imageWebp: './assets/xiaotao-towel.webp',
    imageJpg: './assets/xiaotao-towel.jpg'
  },
  soft: {
    id: 'soft',
    label: '放低声音 · 卸下架势',
    caption: '收起所有古风威仪，轻声凑近听你说。',
    imageWebp: './assets/xiaotao-soft.webp',
    imageJpg: './assets/xiaotao-soft.jpg'
  }
});

export const ALLOWED_ACTIONS = Object.freeze({
  idle: {
    id: 'idle',
    pose: 'idle',
    durationMs: 300,
    interruptible: true,
    finishAction: 'listen'
  },
  hand_towel: {
    id: 'hand_towel',
    pose: 'towel',
    durationMs: 900,
    interruptible: false,
    finishAction: 'finish_action'
  },
  lower_voice: {
    id: 'lower_voice',
    pose: 'soft',
    durationMs: 600,
    interruptible: true,
    finishAction: 'listen'
  },
  finish_action: {
    id: 'finish_action',
    pose: 'idle',
    durationMs: 350,
    interruptible: true,
    finishAction: 'listen'
  },
  listen: {
    id: 'listen',
    pose: 'soft',
    durationMs: 250,
    interruptible: true,
    finishAction: null
  }
});

export const MOOD_TO_ACTION = Object.freeze({
  idle: 'idle',
  towel: 'hand_towel',
  soft: 'lower_voice'
});

export const INITIAL_SCENE_STATE = Object.freeze({
  sceneId: SCENE_ID,
  sceneTitle: '第一集 · 雨夜归家',
  props: Object.freeze({
    umbrella: 'by_door',
    towel: 'warm_in_hand',
    slippers: 'warmed_on_floor',
    soup: 'simmering_in_kitchen'
  }),
  pose: 'towel',
  currentAction: null,
  interactionState: 'idle', // 'idle' | 'listening' | 'generating' | 'stopping' | 'offline_view'
  nightAmbience: false,
  rainAudioEnabled: false,
  draftWatchEnabled: true,
  sceneRevision: 1,
  activeRunId: null,
  turnCounter: 0,
  lastVisitedAt: null
});

export function cloneInitialSceneState() {
  return {
    ...INITIAL_SCENE_STATE,
    props: { ...INITIAL_SCENE_STATE.props }
  };
}

export function isAllowedAction(actionId) {
  return typeof actionId === 'string' && Object.prototype.hasOwnProperty.call(ALLOWED_ACTIONS, actionId);
}

export function getAllowedActionList() {
  return Object.keys(ALLOWED_ACTIONS);
}

export function mapMoodToAction(mood) {
  return MOOD_TO_ACTION[mood] || 'idle';
}

export function parseSceneFromUrl(searchString = '') {
  try {
    const params = new URLSearchParams(searchString);
    const raw = (params.get('scene') || '').trim().toLowerCase();
    const source = (params.get('src') || '').trim().toLowerCase();
    if (raw === SCENE_ID || raw === 'rainy_home' || raw === 'home') {
      return { sceneId: SCENE_ID, source: source || 'url_entry' };
    }
  } catch {}
  return { sceneId: SCENE_ID, source: 'web_default' };
}
