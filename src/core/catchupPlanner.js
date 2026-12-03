// Next-open catchup mini-scene planner for Xiaotao (H3).
// Selects 1 of 5 restrained, in-character entryway notes/beats based on:
// - previousVisitedAt vs now (no background tasks required)
// - local time of day
// - latest active confirmed memory (strictly excluding deleted memories)
// - optional user-configured city weather (silent fallback on timeout/offline)

const WEATHER_CITY_STORAGE_KEY = 'xiaotao_optional_city_v1';

const CATCHUP_PRESETS = Object.freeze({
  late_night: {
    id: 'late_night',
    tag: '深夜留灯纸条',
    actionBeat: '灶上小火温着热牛奶，玄关暖灯一直给你留着。',
    poseHint: 'soft',
    buildLine: ({ memorySnippet, weatherLine }) => {
      if (memorySnippet && weatherLine) {
        return `${weatherLine}。这么晚回来先别忙了，你先前托我记着的「${memorySnippet}」，我一直留着心呢，喝口热的歇会儿。`;
      }
      if (memorySnippet) {
        return `这么晚才回来，先擦擦手歇口气。你先前托我记着的「${memorySnippet}」，我一直留着心呢，今晚好些了吗？`;
      }
      if (weatherLine) {
        return `${weatherLine}。都这会儿了还不早点歇着？热牛奶温在桌上呢，过来坐会儿，不准忤逆。`;
      }
      return '这么晚才进门，外头风凉，先换上烘热的拖鞋坐下喘口气，有什么事慢慢说。';
    }
  },
  morning_cool: {
    id: 'morning_cool',
    tag: '清晨玄关纸条',
    actionBeat: '刚把早饭端上桌，顺手在玄关摆好出门要带的东西。',
    poseHint: 'idle',
    buildLine: ({ memorySnippet, weatherLine }) => {
      if (memorySnippet && weatherLine) {
        return `${weatherLine}。你托我记着的「${memorySnippet}」，我一早便替你记挂着呢，吃口热乎的再忙。`;
      }
      if (memorySnippet) {
        return `早安。你先前托我记着的「${memorySnippet}」，我都记在心上呢，今早精神可还好？`;
      }
      if (weatherLine) {
        return `${weatherLine}。早起莫要空着肚子乱跑，先过来吃两口热的，分内之事我都备妥了。`;
      }
      return '醒了？饭菜刚出锅还冒热气，先过来垫垫肚子，今天也由我给你兜底。';
    }
  },
  evening_return: {
    id: 'evening_return',
    tag: '傍晚归家纸条',
    actionBeat: '抽油烟机刚关，系着素色围裙听见动静便提前来开门。',
    poseHint: 'towel',
    buildLine: ({ memorySnippet, weatherLine }) => {
      if (memorySnippet && weatherLine) {
        return `${weatherLine}。汤正温着呢，你先前说的「${memorySnippet}」我可没忘，快进屋暖和暖和。`;
      }
      if (memorySnippet) {
        return `总算回来了。你先前托我记着的「${memorySnippet}」，我一直留着心呢，今天在外面累不累？`;
      }
      if (weatherLine) {
        return `${weatherLine}。进门先把外衣脱了换鞋，热汤就在灶上温着，不准饿着肚子硬撑。`;
      }
      return '进门先换拖鞋擦干手，热汤在锅里温着呢，今天过得顺心不顺心都跟我说说。';
    }
  },
  long_absence: {
    id: 'long_absence',
    tag: '久别重逢纸条',
    actionBeat: '把玄关灯拧亮些，原本绷着脸想念叨两句，话到嘴边先软了半截。',
    poseHint: 'soft',
    buildLine: ({ memorySnippet, weatherLine, daysAway }) => {
      const dayText = daysAway >= 2 ? `好些天没见着你影子了` : `隔了一天没见`;
      if (memorySnippet && weatherLine) {
        return `${dayText}，${weatherLine}。你先前托我记着的「${memorySnippet}」我一直惦记着，近来可安好？`;
      }
      if (memorySnippet) {
        return `${dayText}，可算肯回来了。你先前托我记着的「${memorySnippet}」，我一直留着心呢，最近好些了吗？`;
      }
      if (weatherLine) {
        return `${dayText}，${weatherLine}。先别急着忙别的，坐下来歇口气，让我好好瞧瞧你瘦没瘦。`;
      }
      return `${dayText}，大胆！也不报个平安。算了算了，平安回来就好，先喝口热汤暖暖身子。`;
    }
  },
  quick_return: {
    id: 'quick_return',
    tag: '玄关随手便签',
    actionBeat: '手里还叠着烘热的干毛巾，听见门响立刻转过身来。',
    poseHint: 'towel',
    buildLine: ({ memorySnippet, weatherLine }) => {
      if (memorySnippet && weatherLine) {
        return `${weatherLine}。刚才你说过的「${memorySnippet}」我都记牢了，先歇会儿，我在呢。`;
      }
      if (memorySnippet) {
        return `先擦干头发歇口气。你先前托我记着的「${memorySnippet}」，我一直留着心呢，今天好些了吗？`;
      }
      if (weatherLine) {
        return `${weatherLine}。刚回头就见着你了，外头折腾累了吧？过来坐会儿。`;
      }
      return null;
    }
  }
});

function extractActiveMemorySnippet(latestConfirmedMemory) {
  if (!latestConfirmedMemory) return null;
  let text = '';
  if (typeof latestConfirmedMemory === 'string') {
    text = latestConfirmedMemory.trim();
  } else if (typeof latestConfirmedMemory === 'object') {
    if (latestConfirmedMemory.deleted === true || latestConfirmedMemory.deletedAt) return null;
    if (latestConfirmedMemory.confirmed === false) return null;
    if (typeof latestConfirmedMemory.text === 'string') {
      text = latestConfirmedMemory.text.trim();
    }
  }
  if (!text) return null;
  return text.length > 32 ? `${text.slice(0, 32)}…` : text;
}

function formatWeatherLine(weather) {
  if (!weather || typeof weather !== 'object') return null;
  const city = typeof weather.city === 'string' ? weather.city.trim() : '';
  const desc = typeof weather.desc === 'string' ? weather.desc.trim() : '';
  const tempC = typeof weather.tempC === 'number' && Number.isFinite(weather.tempC)
    ? Math.round(weather.tempC)
    : null;

  if (!city) return null;
  if (desc && tempC !== null) {
    if (/雨|雪|雷/.test(desc)) {
      return `看${city}这会儿${desc}（${tempC}°C），外头湿冷`;
    }
    if (tempC <= 12) {
      return `看${city}今儿才 ${tempC}°C（${desc}），降温别冻着`;
    }
    return `看${city}今儿${desc}、${tempC}°C`;
  }
  if (tempC !== null) {
    return `看${city}今儿 ${tempC}°C`;
  }
  return null;
}

export function planCatchupMiniScene({
  previousVisitedAt = null,
  now = Date.now(),
  latestConfirmedMemory = null,
  weather = null
} = {}) {
  const memorySnippet = extractActiveMemorySnippet(latestConfirmedMemory);
  const weatherLine = formatWeatherLine(weather);

  const date = new Date(now);
  const hour = date.getHours();
  const hasPrev = typeof previousVisitedAt === 'number' && Number.isFinite(previousVisitedAt) && previousVisitedAt > 0;
  const elapsedMs = hasPrev ? Math.max(0, now - previousVisitedAt) : 0;
  const elapsedHours = elapsedMs / (1000 * 60 * 60);
  const daysAway = Math.floor(elapsedHours / 24);

  let presetKey = 'quick_return';
  if (hasPrev && elapsedHours >= 20) {
    presetKey = 'long_absence';
  } else if (hour >= 22 || hour < 5) {
    presetKey = 'late_night';
  } else if (hour >= 5 && hour < 11) {
    presetKey = 'morning_cool';
  } else if (hour >= 17 && hour < 22) {
    presetKey = 'evening_return';
  } else {
    presetKey = hasPrev && elapsedHours >= 3 ? 'evening_return' : 'quick_return';
  }

  // On brand-new first visit with no memory and no weather, keep stage clean (opening message already carries the scene)
  if (!hasPrev && !memorySnippet && !weatherLine) {
    return null;
  }

  const preset = CATCHUP_PRESETS[presetKey] || CATCHUP_PRESETS.quick_return;
  const noteText = preset.buildLine({ memorySnippet, weatherLine, daysAway });
  if (!noteText) return null;

  const weatherBadge = weather && weather.city && typeof weather.tempC === 'number'
    ? `${weather.city} ${Math.round(weather.tempC)}°C${weather.desc ? ` · ${weather.desc}` : ''}`
    : null;

  return {
    id: preset.id,
    tag: preset.tag,
    actionBeat: preset.actionBeat,
    noteText,
    poseHint: preset.poseHint,
    weatherBadge
  };
}

export function getSavedWeatherCity(storage = globalThis.localStorage) {
  try {
    return (storage?.getItem(WEATHER_CITY_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setSavedWeatherCity(city, storage = globalThis.localStorage) {
  const cleaned = typeof city === 'string' ? city.trim().slice(0, 24) : '';
  try {
    if (cleaned) {
      storage?.setItem(WEATHER_CITY_STORAGE_KEY, cleaned);
    } else {
      storage?.removeItem(WEATHER_CITY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage write restrictions
  }
  return cleaned;
}

export function clearSavedWeatherCity(storage = globalThis.localStorage) {
  try {
    storage?.removeItem(WEATHER_CITY_STORAGE_KEY);
  } catch {}
}

/**
 * Optional keyless city weather fetch with strict 2.5s timeout and silent fallback.
 * Never throws; returns null whenever offline, blocked, or unconfigured.
 */
export async function fetchOptionalCityWeather(city, { timeoutMs = 2500, fetchImpl = globalThis.fetch } = {}) {
  const cleaned = typeof city === 'string' ? city.trim() : '';
  if (!cleaned || typeof fetchImpl !== 'function') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://wttr.in/${encodeURIComponent(cleaned)}?format=j1&lang=zh`;
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!res || !res.ok) return null;
    const data = await res.json();
    const current = Array.isArray(data?.current_condition) ? data.current_condition[0] : null;
    if (!current) return null;
    const tempC = Number(current.temp_C);
    const zhDesc = Array.isArray(current.lang_zh) && current.lang_zh[0]?.value
      ? String(current.lang_zh[0].value).trim()
      : (Array.isArray(current.weatherDesc) && current.weatherDesc[0]?.value
          ? String(current.weatherDesc[0].value).trim()
          : '');
    return {
      city: cleaned,
      tempC: Number.isFinite(tempC) ? tempC : null,
      desc: zhDesc
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
