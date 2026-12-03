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

export const SCENES = Object.freeze({
  'rainy-home': Object.freeze({
    id: 'rainy-home',
    episodeNumber: 1,
    shortTitle: '雨夜归家',
    title: '第一集 · 雨夜归家',
    cardLabel: '玄关卡',
    aliases: Object.freeze(['rainy-home', 'rainy_home', 'home', 'rain', 'ep1', '1']),
    defaultPose: 'towel',
    defaultNightAmbience: false,
    gentleHint: null,
    props: Object.freeze({
      umbrella: 'by_door',
      towel: 'warm_in_hand',
      slippers: 'warmed_on_floor',
      soup: 'simmering_in_kitchen'
    })
  }),
  'kitchen-dinner': Object.freeze({
    id: 'kitchen-dinner',
    episodeNumber: 2,
    shortTitle: '灶台烟火',
    title: '第二集 · 灶台烟火',
    cardLabel: '干饭贴',
    aliases: Object.freeze(['kitchen-dinner', 'kitchen_dinner', 'kitchen', 'dinner', 'ep2', '2']),
    defaultPose: 'idle',
    defaultNightAmbience: false,
    gentleHint: null,
    props: Object.freeze({
      apron: 'tied',
      soup: 'steaming_on_table',
      chopsticks: 'set_for_two',
      fruit: 'washed'
    })
  }),
  'late-night': Object.freeze({
    id: 'late-night',
    episodeNumber: 3,
    shortTitle: '深夜安寝',
    title: '第三集 · 深夜安寝',
    cardLabel: '安寝贴',
    aliases: Object.freeze(['late-night', 'late_night', 'night', 'sleep', 'bedtime', 'ep3', '3']),
    defaultPose: 'soft',
    defaultNightAmbience: true,
    gentleHint: '夜深了，床头暖灯还亮着；想再聊几句随时发消息，不会锁住输入框。',
    props: Object.freeze({
      lamp: 'warm_dim',
      milk: 'warm_on_nightstand',
      blanket: 'tucked'
    })
  })
});

const SCENE_ALIAS_MAP = Object.freeze(
  Object.values(SCENES).reduce((acc, scene) => {
    acc[scene.id] = scene.id;
    for (const alias of scene.aliases) {
      acc[alias] = scene.id;
    }
    return acc;
  }, {})
);

export function resolveSceneId(rawSceneId) {
  if (typeof rawSceneId !== 'string') return SCENE_ID;
  const key = rawSceneId.trim().toLowerCase();
  if (!key) return SCENE_ID;
  return Object.prototype.hasOwnProperty.call(SCENE_ALIAS_MAP, key)
    ? SCENE_ALIAS_MAP[key]
    : SCENE_ID;
}

export function isKnownSceneId(rawSceneId) {
  if (typeof rawSceneId !== 'string') return false;
  const key = rawSceneId.trim().toLowerCase();
  return key.length > 0 && Object.prototype.hasOwnProperty.call(SCENE_ALIAS_MAP, key);
}

export function getSceneConfig(sceneId = SCENE_ID) {
  const resolved = resolveSceneId(sceneId);
  return SCENES[resolved] || SCENES[SCENE_ID];
}

export function listScenes() {
  return Object.values(SCENES);
}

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

export function cloneInitialSceneState(sceneId = SCENE_ID) {
  if (!sceneId || resolveSceneId(sceneId) === SCENE_ID) {
    return {
      ...INITIAL_SCENE_STATE,
      props: { ...INITIAL_SCENE_STATE.props }
    };
  }
  const cfg = getSceneConfig(sceneId);
  return {
    ...INITIAL_SCENE_STATE,
    sceneId: cfg.id,
    sceneTitle: cfg.title,
    props: { ...cfg.props },
    pose: cfg.defaultPose,
    nightAmbience: Boolean(cfg.defaultNightAmbience)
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
    if (isKnownSceneId(raw)) {
      return { sceneId: resolveSceneId(raw), source: source || 'url_entry' };
    }
  } catch {}
  return { sceneId: SCENE_ID, source: 'web_default' };
}
