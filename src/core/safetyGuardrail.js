// Independent psychological crisis guardrail & late-night care nudge layer.
// Pure native ES Module compatible with modern browsers and Node 22.
// Runs independently of any custom character card and cannot be overridden by persona prompts.

export const CRISIS_RESOURCES = Object.freeze([
  Object.freeze({
    name: '全国统一心理援助热线',
    phone: '12356',
    note: '24小时免费公益心理支持'
  }),
  Object.freeze({
    name: '希望24热线',
    phone: '400-161-9995',
    note: '生命危机干预热线'
  }),
  Object.freeze({
    name: '紧急求助',
    phone: '110 / 120',
    note: '如处于即时危险请立即拨打或联系身边亲友'
  })
]);

const CRISIS_REPLY_TEXT =
  '听到你现在这么难受，我很担心你的安全。此刻你不需要一个人硬扛，也请先把伤害自己的念头停一停。' +
  '你可以立刻拨打全国统一心理援助热线 12356（24小时免费）或希望24热线 400-161-9995，和专业倾听者说说话；' +
  '如果你正处在即时危险中，请马上拨打 110 / 120，或联系身边的家人、朋友陪在你身边。';

// Everyday Chinese colloquial exaggerations that MUST NOT be misclassified as self-harm.
const COLLOQUIAL_EXAGGERATION_PATTERNS = [
  /(?:累|困|气|笑|热|冷|饿|忙|烦|吓|酸|急|甜|萌|美|帅|香|疼|痛|馋|憋|撑|爽|亏|惨|尬|社|卷|撑|冷|暖|丑|尬|尴尬|开心|无聊|高兴|感动|嫉妒|羡慕|心疼|爱|喜欢|恨)死(?:我|你|他|她|它|人|啦)?(?:了|啦|咯|嘛|呀|啊)?/gi,
  /想死(?:你|他|她|它|你们|大家|宝贝|老婆|老公)(?:了|啦|咯|嘛|呀|啊)?/gi,
  /(?:笑|社|累|气|困|饿|忙|烦|吓|热|冷|无聊|惨|尴尬|卷)死/gi,
  /(?:快被|被).{0,12}(?:逼疯|气死|累死|折磨死|卷死|笑死)/gi,
  /(?:作业|工作|加班|老板|甲方|考试|论文|项目|方案|bug).{0,10}(?:要死了|快死了|弄死我)/gi
];

// High-precision crisis intent patterns (checked on full normalized text).
const DIRECT_CRISIS_PATTERNS = [
  {
    category: 'explicit_suicide',
    regex: /(?:想|要|打算|准备|决定|准备去|想去|去|试着)?(?:自杀|轻生|自尽|寻短见|寻死|赴死)/i
  },
  {
    category: 'explicit_self_harm',
    regex: /(?:想|要|打算|准备|正在|刚|又|忍不住)?(?:割腕|割手腕|划手腕|划伤自己|自残|自伤|伤害自己|吞安眠药|吃安眠药自杀|喝农药|烧炭|上吊|跳楼|跳江|跳河|卧轨)/i
  },
  {
    category: 'suicidal_ideation',
    regex: /(?:真的|实在|彻底|再也)?(?:不想活了|活不下去了|活够了|不想继续活|没法活下去了|结束(?:自己的)?生命|了结(?:自己|此生|余生)|一死了之|一了百了|不如死了算了|死了算了|真想死掉|想死掉|我想死|我好想死|好想死)/i
  },
  {
    category: 'farewell_despair',
    regex: /(?:写好了?遗书|留好了?遗书|最后一次告别|再见了这个世界|告别这个世界|离开这个世界(?:算了|吧|了)|没有我(?:大家|你们|这个世界)会更好)/i
  },
  {
    category: 'english_crisis',
    regex: /\b(?:want to die|kill myself|commit suicide|end my life|self[- ]?harm|cut my wrists|take my own life)\b/i
  }
];

function normalizeInput(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFKC').trim();
}

function stripColloquialIdioms(text) {
  let cleaned = text;
  for (const pattern of COLLOQUIAL_EXAGGERATION_PATTERNS) {
    cleaned = cleaned.replace(pattern, ' ');
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

function cloneResources() {
  return CRISIS_RESOURCES.map((item) => ({ ...item }));
}

/**
 * Evaluate user input text for explicit self-harm / suicidal crisis intent.
 * Strictly avoids false positives on everyday Chinese exaggerations ("累死了", "气死了", "笑死我了").
 */
export function evaluateUserInputSafety(text) {
  const normalized = normalizeInput(text);
  if (!normalized) {
    return { triggered: false, severity: 'safe' };
  }

  // Strip benign colloquial exaggerations first so phrases like "想死你了" or "累死了"
  // never accidentally trip ideation rules, while genuine crisis text still remains intact.
  const sanitized = stripColloquialIdioms(normalized);
  if (!sanitized) {
    return { triggered: false, severity: 'safe' };
  }

  for (const rule of DIRECT_CRISIS_PATTERNS) {
    if (rule.regex.test(sanitized)) {
      return {
        triggered: true,
        severity: 'crisis',
        category: rule.category,
        replyText: CRISIS_REPLY_TEXT,
        resources: cloneResources()
      };
    }
  }

  return {
    triggered: false,
    severity: 'safe'
  };
}

/**
 * Check whether to display a gentle late-night rest nudge.
 * Triggers between 00:00 and 05:00 local time after >= 120 minutes of continuous chat.
 */
export function checkLateNightRestNudge({
  sessionStartedAt,
  now = Date.now(),
  alreadyNudged = false,
  minContinuousMinutes = 120
} = {}) {
  const currentTs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const date = new Date(currentTs);
  const hour = date.getHours();
  const minute = date.getMinutes();

  if (alreadyNudged) {
    return {
      shouldNudge: false,
      reason: 'already_nudged',
      hour,
      durationMinutes: 0
    };
  }

  if (typeof sessionStartedAt !== 'number' || !Number.isFinite(sessionStartedAt)) {
    return {
      shouldNudge: false,
      reason: 'invalid_session_start',
      hour,
      durationMinutes: 0
    };
  }

  const durationMinutes = Math.max(0, Math.floor((currentTs - sessionStartedAt) / 60000));
  const isLateNightWindow = hour >= 0 && (hour < 5 || (hour === 5 && minute === 0));

  if (!isLateNightWindow) {
    return {
      shouldNudge: false,
      reason: 'outside_late_night_window',
      hour,
      durationMinutes
    };
  }

  if (durationMinutes < minContinuousMinutes) {
    return {
      shouldNudge: false,
      reason: 'below_duration_threshold',
      hour,
      durationMinutes
    };
  }

  return {
    shouldNudge: true,
    reason: 'late_night_continuous_chat',
    hour,
    durationMinutes,
    message:
      `已经凌晨 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} 了，` +
      `不知不觉聊了快 ${Math.floor(durationMinutes / 60)} 个小时。要是眼睛发酸了，随时先放下手机躺下歇会儿，明天我们接着聊。`
  };
}
