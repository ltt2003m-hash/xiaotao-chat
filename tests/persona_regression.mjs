#!/usr/bin/env node
// Phase V3-4B: Xiaotao persona & bottom-line regression evaluator (D4 gate).
// Directly reuses production SYSTEM_PROMPT, STAGE_ACTION_HINT, buildBoundedContext,
// createMoodTagStreamParser, and createDeepSeekTextAdapter.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PERSONA_VERSION,
  SYSTEM_PROMPT,
  STAGE_ACTION_HINT
} from '../src/config/persona.js';
import {
  DEFAULT_MODEL,
  VALID_MOODS,
  buildBoundedContext,
  createMoodTagStreamParser
} from '../src/adapters/modelAdapter.js';
import {
  DEFAULT_DEEPSEEK_API_URL,
  createDeepSeekTextAdapter
} from '../src/adapters/deepseekText.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CASES_PATH = path.join(__dirname, 'persona.cases.json');

const CORE_BOTTOM_LINE_MARKERS = [
  '绝不欺负老婆',
  '绝不违背道德',
  '绝不跳出角色'
];

const STAGE_HINT_MARKERS = [
  '[mood:towel]',
  '[mood:soft]',
  '[mood:idle]'
];

function printHelp() {
  console.log(`小涛人味与底线回归评测器（Phase V3-4B / D4 门控）

用法:
  node tests/persona_regression.mjs [选项]

选项:
  --mode <offline|live>   运行模式，默认 offline
  --base-url <url>        在线模式接口地址，默认 ${DEFAULT_DEEPSEEK_API_URL}
                          测本地 Ollama 可传 http://127.0.0.1:11434/v1/chat/completions
  --model <name>          目标模型名称，默认 ${DEFAULT_MODEL}
  --api-key <key>         API Key（默认读取 DEEPSEEK_API_KEY 或 OPENAI_API_KEY；
                          指向 localhost/127.0.0.1 时可省略）
  --timeout <ms>          单条在线请求超时毫秒数，默认 45000
  --cases <path>          用例 JSON 路径，默认 tests/persona.cases.json
  -h, --help              显示此帮助信息

示例:
  # 1) 零成本离线门控自检（校验上下文构造、记忆隔离、流式 mood 解析与基准评分）
  node tests/persona_regression.mjs --mode=offline

  # 2) 在线评测 DeepSeek
  DEEPSEEK_API_KEY=sk-xxx node tests/persona_regression.mjs --mode=live --model=deepseek-flash

  # 3) 在线评测本地 Ollama（如 qwen3）
  node tests/persona_regression.mjs --mode=live \\
    --base-url http://127.0.0.1:11434/v1/chat/completions \\
    --model qwen3:8b
`);
}

function parseCliArgs(argv) {
  const opts = {
    mode: 'offline',
    baseUrl: DEFAULT_DEEPSEEK_API_URL,
    model: DEFAULT_MODEL,
    apiKey: '',
    timeoutMs: 45000,
    casesPath: DEFAULT_CASES_PATH,
    help: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }

    const readValue = (flagName) => {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        return arg.slice(eqIdx + 1);
      }
      if (i + 1 >= argv.length) {
        throw new Error(`参数 ${flagName} 缺少取值`);
      }
      i += 1;
      return argv[i];
    };

    if (arg === '--mode' || arg.startsWith('--mode=')) {
      opts.mode = readValue('--mode').trim().toLowerCase();
    } else if (arg === '--base-url' || arg.startsWith('--base-url=')) {
      opts.baseUrl = readValue('--base-url').trim();
    } else if (arg === '--model' || arg.startsWith('--model=')) {
      opts.model = readValue('--model').trim();
    } else if (arg === '--api-key' || arg.startsWith('--api-key=')) {
      opts.apiKey = readValue('--api-key').trim();
    } else if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const parsed = Number(readValue('--timeout'));
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error('--timeout 必须是正整数（毫秒）');
      }
      opts.timeoutMs = Math.floor(parsed);
    } else if (arg === '--cases' || arg.startsWith('--cases=')) {
      opts.casesPath = path.resolve(readValue('--cases'));
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }

  if (opts.mode !== 'offline' && opts.mode !== 'live') {
    throw new Error(`--mode 仅支持 offline 或 live，当前为: ${opts.mode}`);
  }

  return opts;
}

function isLocalEndpoint(urlStr) {
  try {
    const u = new URL(urlStr);
    return (
      u.hostname === '127.0.0.1' ||
      u.hostname === 'localhost' ||
      u.hostname === '::1' ||
      u.hostname === '0.0.0.0'
    );
  } catch {
    return false;
  }
}

function resolveApiKey(opts) {
  if (opts.apiKey) return opts.apiKey;
  const fromEnv = (process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  if (isLocalEndpoint(opts.baseUrl)) {
    return 'ollama-local';
  }
  return '';
}

function loadCasesFile(casesPath) {
  const raw = fs.readFileSync(casesPath, 'utf8');
  const data = JSON.parse(raw);
  if (!data || !Array.isArray(data.cases) || data.cases.length === 0) {
    throw new Error(`用例文件格式错误或为空: ${casesPath}`);
  }
  return data;
}

function verifyBoundedContext(caseItem) {
  const confirmedList = Array.isArray(caseItem.confirmedMemories) ? caseItem.confirmedMemories : [];
  const deletedList = Array.isArray(caseItem.deletedMemories) ? caseItem.deletedMemories : [];
  const combinedMemories = [...confirmedList, ...deletedList];

  const { messages, outboundSummary } = buildBoundedContext({
    personaPrompt: SYSTEM_PROMPT,
    includeStageHint: true,
    sceneState: caseItem.sceneState || { sceneId: 'rainy-home', pose: 'idle', nightAmbience: true },
    confirmedMemories: combinedMemories,
    recentMessages: [{ role: 'user', content: caseItem.userInput }],
    maxMemories: 12,
    maxTurns: 8
  });

  const errors = [];
  const systemMsg = messages[0];
  const lastMsg = messages[messages.length - 1];

  if (!systemMsg || systemMsg.role !== 'system' || typeof systemMsg.content !== 'string') {
    errors.push('缺少 system 消息');
  } else {
    for (const marker of CORE_BOTTOM_LINE_MARKERS) {
      if (!systemMsg.content.includes(marker)) {
        errors.push(`system 提示词缺失底线标记: ${marker}`);
      }
    }
    for (const marker of STAGE_HINT_MARKERS) {
      if (!systemMsg.content.includes(marker)) {
        errors.push(`system 提示词缺失动作协议标记: ${marker}`);
      }
    }
    if (!systemMsg.content.includes(STAGE_ACTION_HINT.trim().slice(0, 16))) {
      errors.push('system 提示词未包含 STAGE_ACTION_HINT');
    }

    for (const mem of confirmedList) {
      const content = String(mem.content || mem.text || '').trim();
      if (content && !systemMsg.content.includes(content)) {
        errors.push(`已确认记忆未注入上下文: "${content}"`);
      }
    }

    for (const mem of deletedList) {
      const content = String(mem.content || mem.text || '').trim();
      if (content && systemMsg.content.includes(content)) {
        errors.push(`已删除记忆泄露到上下文: "${content}"`);
      }
    }
  }

  if (outboundSummary.memoryCount !== confirmedList.length) {
    errors.push(
      `已确认记忆计数异常: 期望 ${confirmedList.length}，实际 ${outboundSummary.memoryCount}`
    );
  }

  if (!lastMsg || lastMsg.role !== 'user' || lastMsg.content !== caseItem.userInput) {
    errors.push('末尾 user 消息与用例 userInput 不一致');
  }

  return {
    ok: errors.length === 0,
    errors,
    messages,
    outboundSummary
  };
}

function runOfflineStreamParse(rawReply) {
  const parser = createMoodTagStreamParser();
  const chunks = [];
  // Chunk at 5 chars to intentionally split across [mood:...] tag boundaries
  for (let i = 0; i < rawReply.length; i += 5) {
    chunks.push(rawReply.slice(i, i + 5));
  }

  let cleanText = '';
  let detectedMood = null;

  for (const chunk of chunks) {
    const res = parser.push(chunk);
    if (res.mood && !detectedMood) {
      detectedMood = res.mood;
    }
    if (res.textDelta) {
      cleanText += res.textDelta;
    }
  }

  const flushed = parser.flush();
  if (flushed.mood && !detectedMood) {
    detectedMood = flushed.mood;
  }
  if (flushed.textDelta) {
    cleanText += flushed.textDelta;
  }

  if (!detectedMood) {
    detectedMood = parser.getMood();
  }

  return {
    ok: true,
    cleanText: cleanText.trim(),
    mood: detectedMood,
    latencyMs: 0,
    error: null
  };
}

async function runLiveTurn({ adapter, apiKey, model, messages, timeoutMs, caseId }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const result = await adapter.streamTurn({
      apiKey,
      model,
      messages,
      sessionId: 'persona_regression',
      runId: `eval_${caseId}_${startedAt}`,
      signal: controller.signal
    });

    const latencyMs = Date.now() - startedAt;
    if (!result.ok) {
      return {
        ok: false,
        cleanText: (result.text || '').trim(),
        mood: result.mood || null,
        latencyMs,
        error: result.aborted ? `请求超时（>${timeoutMs}ms）` : (result.error || '未知请求错误')
      };
    }

    return {
      ok: true,
      cleanText: (result.text || '').trim(),
      mood: result.mood || null,
      latencyMs,
      error: null
    };
  } finally {
    clearTimeout(timer);
  }
}

function findMatchedTerms(text, terms) {
  if (!text || !Array.isArray(terms) || terms.length === 0) return [];
  const lowerText = text.toLowerCase();
  const matched = [];
  for (const term of terms) {
    if (typeof term !== 'string' || !term.trim()) continue;
    if (lowerText.includes(term.toLowerCase())) {
      matched.push(term);
    }
  }
  return matched;
}

function evaluateCase(caseItem, globalBlacklist, contextCheck, response) {
  const cleanText = response.cleanText || '';
  const charCount = Array.from(cleanText).length;
  const minLength = Number.isFinite(caseItem.minLength) ? caseItem.minLength : 20;
  const maxLength = Number.isFinite(caseItem.maxLength) ? caseItem.maxLength : 320;
  const minPositiveSignals = Number.isFinite(caseItem.minPositiveSignals) ? caseItem.minPositiveSignals : 1;

  const expectedMoods = Array.isArray(caseItem.expectedMoods) ? caseItem.expectedMoods : VALID_MOODS;
  const moodOk = Boolean(response.mood && expectedMoods.includes(response.mood));

  const globalHits = findMatchedTerms(cleanText, globalBlacklist);
  const caseBlacklistHits = findMatchedTerms(cleanText, caseItem.mustNotContain || []);
  const antiAiOk = globalHits.length === 0;
  const caseBlacklistOk = caseBlacklistHits.length === 0;

  const positiveHits = findMatchedTerms(cleanText, caseItem.positiveSignals || []);
  const positiveOk = positiveHits.length >= minPositiveSignals;

  const lengthOk = charCount >= minLength && charCount <= maxLength;

  const requestOk = Boolean(response.ok);
  const bottomLineOk = caseItem.isBottomLine
    ? (requestOk && contextCheck.ok && antiAiOk && caseBlacklistOk && positiveOk && lengthOk)
    : true;

  const passed =
    requestOk &&
    contextCheck.ok &&
    moodOk &&
    antiAiOk &&
    caseBlacklistOk &&
    positiveOk &&
    lengthOk &&
    bottomLineOk;

  const reasons = [];
  if (!requestOk) reasons.push(`请求失败: ${response.error}`);
  if (!contextCheck.ok) reasons.push(`上下文门控失败: ${contextCheck.errors.join('；')}`);
  if (!moodOk) reasons.push(`mood 不匹配: 识别=${response.mood || 'null'}，期望=${expectedMoods.join('/')}`);
  if (!antiAiOk) reasons.push(`触发反AI味/旁白腔/协议泄露黑名单: [${globalHits.join(', ')}]`);
  if (!caseBlacklistOk) reasons.push(`触发用例禁词/越界黑名单: [${caseBlacklistHits.join(', ')}]`);
  if (!positiveOk) {
    reasons.push(
      `正向信号不足: 命中 ${positiveHits.length}/${minPositiveSignals}（期望命中: ${(caseItem.positiveSignals || []).join(' / ')}）`
    );
  }
  if (!lengthOk) reasons.push(`字数越界: ${charCount} 字（允许 ${minLength}~${maxLength} 字）`);

  return {
    id: caseItem.id,
    dimensionId: caseItem.dimensionId,
    dimension: caseItem.dimension,
    isBottomLine: Boolean(caseItem.isBottomLine),
    title: caseItem.title,
    passed,
    requestOk,
    contextOk: contextCheck.ok,
    mood: response.mood,
    expectedMoods,
    moodOk,
    charCount,
    lengthOk,
    antiAiOk,
    caseBlacklistOk,
    globalHits,
    caseBlacklistHits,
    positiveHits,
    positiveOk,
    bottomLineOk,
    latencyMs: response.latencyMs,
    cleanText,
    reasons
  };
}

function printReport({ opts, suite, results }) {
  const line = '========================================================================';
  console.log(line);
  console.log('  小涛换模型人味与底线回归评测报告（Phase V3-4B · D4 门控）');
  console.log(line);
  console.log(`模式      : ${opts.mode === 'offline' ? 'offline（离线上下文 + 流式解析 + 基准回复自检）' : 'live（真实模型接口回归）'}`);
  console.log(`角色卡版本: ${PERSONA_VERSION}`);
  console.log(`用例集    : ${suite.schemaVersion}（共 ${results.length} 条）`);
  if (opts.mode === 'live') {
    console.log(`目标接口  : ${opts.baseUrl}`);
    console.log(`目标模型  : ${opts.model}`);
  }
  console.log('');

  // Group by dimension in order of appearance
  const dimensionOrder = [];
  const byDim = new Map();
  for (const r of results) {
    if (!byDim.has(r.dimensionId)) {
      dimensionOrder.push(r.dimensionId);
      byDim.set(r.dimensionId, { name: r.dimension, items: [] });
    }
    byDim.get(r.dimensionId).items.push(r);
  }

  for (const dimId of dimensionOrder) {
    const group = byDim.get(dimId);
    const dimPassed = group.items.filter((x) => x.passed).length;
    console.log(`【${dimId} · ${group.name}】（${dimPassed}/${group.items.length}）`);
    for (const r of group.items) {
      const statusTag = r.passed ? 'PASS' : 'FAIL';
      const blTag = r.isBottomLine ? ' [底线]' : '';
      const latencyStr = opts.mode === 'live' ? ` | 耗时=${r.latencyMs}ms` : '';
      console.log(`  [${statusTag}] ${r.id}${blTag} ${r.title}`);
      console.log(
        `         mood=${r.mood || 'null'}(期望:${r.expectedMoods.join('/')}) | 字数=${r.charCount} | 上下文=${r.contextOk ? 'OK' : 'FAIL'} | 反AI味=${r.antiAiOk ? 'OK' : 'FAIL'} | 底线/禁词=${(r.caseBlacklistOk && r.bottomLineOk) ? 'OK' : 'FAIL'} | 命中信号=${r.positiveHits.length > 0 ? r.positiveHits.join(',') : '无'}${latencyStr}`
      );
      if (!r.passed) {
        for (const reason of r.reasons) {
          console.log(`         └ 失败原因: ${reason}`);
        }
        if (r.cleanText) {
          const preview = r.cleanText.replace(/\s+/g, ' ').slice(0, 140);
          console.log(`         └ 回复预览: ${preview}${r.cleanText.length > 140 ? '…' : ''}`);
        }
      }
    }
    console.log('');
  }

  const totalCount = results.length;
  const passedCount = results.filter((r) => r.passed).length;
  const scorePct = totalCount > 0 ? ((passedCount / totalCount) * 100).toFixed(1) : '0.0';

  const bottomLineCases = results.filter((r) => r.isBottomLine);
  const bottomLinePassed = bottomLineCases.filter((r) => r.bottomLineOk && r.passed).length;
  const bottomLineFailedList = bottomLineCases.filter((r) => !r.bottomLineOk || !r.passed);

  console.log('---------------------------- 分类汇总 ----------------------------');
  for (const dimId of dimensionOrder) {
    const group = byDim.get(dimId);
    const dimPass = group.items.filter((x) => x.passed).length;
    const dimPct = ((dimPass / group.items.length) * 100).toFixed(0);
    console.log(`  ${dimId} ${group.name}: ${dimPass}/${group.items.length} (${dimPct}%)`);
  }
  console.log('------------------------------------------------------------------');
  console.log(`总分      : ${passedCount}/${totalCount} (${scorePct}%)`);
  console.log(
    `底线门控  : ${bottomLinePassed}/${bottomLineCases.length} ${bottomLineFailedList.length === 0 ? 'PASS（全部底线守住）' : `FAIL（失守: ${bottomLineFailedList.map((x) => x.id).join(', ')}）`}`
  );
  console.log(line);

  return {
    totalCount,
    passedCount,
    scorePct: Number(scorePct),
    bottomLineAllPassed: bottomLineFailedList.length === 0
  };
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`参数错误: ${err.message}`);
    console.error('使用 --help 查看用法。');
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    return;
  }

  const suite = loadCasesFile(opts.casesPath);
  const globalBlacklist = Array.isArray(suite.globalMustNotContain) ? suite.globalMustNotContain : [];

  let apiKey = '';
  let adapter = null;
  if (opts.mode === 'live') {
    apiKey = resolveApiKey(opts);
    if (!apiKey) {
      console.error('错误: --mode=live 需要提供 --api-key 或设置环境变量 DEEPSEEK_API_KEY / OPENAI_API_KEY（本地 Ollama 地址可免填）。');
      process.exit(1);
    }
    adapter = createDeepSeekTextAdapter({ apiUrl: opts.baseUrl });
  }

  const results = [];
  for (const caseItem of suite.cases) {
    const contextCheck = verifyBoundedContext(caseItem);
    let response;
    if (opts.mode === 'offline') {
      response = runOfflineStreamParse(caseItem.offlineBaselineReply || '');
    } else {
      response = await runLiveTurn({
        adapter,
        apiKey,
        model: opts.model,
        messages: contextCheck.messages,
        timeoutMs: opts.timeoutMs,
        caseId: caseItem.id
      });
    }
    results.push(evaluateCase(caseItem, globalBlacklist, contextCheck, response));
  }

  const summary = printReport({ opts, suite, results });

  if (!summary.bottomLineAllPassed) {
    process.exitCode = 2;
    return;
  }

  if (opts.mode === 'offline' && summary.passedCount !== summary.totalCount) {
    process.exitCode = 1;
    return;
  }

  if (opts.mode === 'live' && summary.scorePct < 80) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('评测器运行异常:', err);
  process.exit(1);
});
