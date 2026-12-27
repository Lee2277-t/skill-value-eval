import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { compareText, readJson } from './load.mjs';
import { redactPaths } from './refs.mjs';
import { jaccard, trigrams } from './uniq.mjs';

export const defaultAgentCmd = 'opencode run --auto --format json -m opencode-go/deepseek-v4-pro --file "{promptFile}" "{message}"';
const trialSchema = 'skill-value-trials-2';

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function sampleSkills(skills, count, seed) {
  const random = mulberry32(seed);
  const groups = new Map();
  for (const skill of skills) {
    if (!groups.has(skill.category)) groups.set(skill.category, []);
    groups.get(skill.category).push(skill);
  }
  const shuffled = shuffle([...groups.values()], random).map(group => shuffle(group, random));
  const first = shuffled.map(group => group[0]);
  const rest = shuffled.flatMap(group => group.slice(1));
  return [...first, ...shuffle(rest, random)].slice(0, count);
}

const displayDescription = description => description.replace(/\s+/gu, ' ').trim();

export function buildHardCandidates(skills, target, count, seed) {
  const targetGrams = trigrams(target.description);
  const ranked = skills.filter(skill => skill.name !== target.name).map(skill => ({ skill,
    outside: Number(skill.category !== target.category), similarity: jaccard(targetGrams, trigrams(skill.description)) }));
  // 小分类用其他分类补足，才能和全目录试验保留同一批目标。
  ranked.sort((left, right) => left.outside - right.outside || right.similarity - left.similarity ||
    compareText(left.skill.dir ?? left.skill.name, right.skill.dir ?? right.skill.name));
  const names = new Set([target.name]);
  const candidates = [{ name: target.name, description: displayDescription(target.description), similarity: null }];
  for (const { skill, similarity } of ranked) {
    if (candidates.length >= count) break;
    // 召回按名称判分，同一个名称只能占一个候选位置。
    if (names.has(skill.name)) continue;
    names.add(skill.name);
    candidates.push({ name: skill.name, description: displayDescription(skill.description), similarity });
  }
  return shuffle(candidates, mulberry32(seed));
}

function agentInvocation(template, promptFile, prompt) {
  const windows = process.platform === 'win32';
  const env = { ...process.env };
  const argument = (name, value) => {
    if (!windows) return `'${value.replaceAll("'", "'\"'\"'")}'`;
    // cmd 的延迟展开晚于 shell 元字符处理。再用 Windows argv 规则保留引号和末尾反斜杠。
    const variable = `SKILL_VALUE_${name.toUpperCase()}`;
    env[variable] = value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/g, '$&$&');
    return `"!${variable}!"`;
  };
  const hasFile = template.includes('{promptFile}');
  const hasMessage = template.includes('{message}');
  const message = hasFile ? '请读取提示文件，按照其中要求输出结果。' : prompt;
  const command = hasFile || hasMessage
    ? template.replace(/"\{(promptFile|message)\}"|'\{(promptFile|message)\}'|\{(promptFile|message)\}/g,
      (_match, double, single, bare) => {
        const name = double ?? single ?? bare;
        return argument(name, name === 'promptFile' ? promptFile : message);
      })
    : `${template} ${argument('message', message)}`;
  const options = { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
  return windows
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/v:on', '/c', `"${command}"`], { ...options, windowsVerbatimArguments: true })
    : spawn(command, { ...options, shell: true, detached: true });
}

function terminate(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    // 只结束当前调用的进程树，避免超时后 shell 的子进程继续运行。
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    killer.once('error', () => child.kill());
    killer.once('close', status => { if (status !== 0) child.kill(); });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  }
}

async function callAgent(template, promptFile, input, timeout) {
  const prompt = JSON.stringify(input);
  writeFileSync(promptFile, `${JSON.stringify(input, null, 2)}\n`, 'utf8');
  return new Promise((resolve, reject) => {
    const child = agentInvocation(template, promptFile, prompt);
    let stdout = '';
    let stderr = '';
    let stopReason;
    let cleanupTimer;
    const stop = message => {
      if (stopReason) return;
      stopReason = message;
      terminate(child);
      // 等子进程释放提示文件。若管道仍被异常进程持有，则主动断开。
      cleanupTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        reject(new Error(stopReason));
      }, 2000);
    };
    const timer = setTimeout(() => stop('agent 调用超时'), timeout);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (stopReason) return;
      stdout += chunk;
      if (stdout.length > 4 * 1024 * 1024) stop('agent 输出超过限制');
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
    child.on('error', () => {
      clearTimeout(timer);
      clearTimeout(cleanupTimer);
      reject(new Error(stopReason ?? 'agent 命令无法启动'));
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      clearTimeout(cleanupTimer);
      if (stopReason) reject(new Error(stopReason));
      else if (status === 0) resolve(stdout);
      else if (status === 127 || /not recognized|not found|不是内部或外部命令/iu.test(stderr)) reject(new Error('agent 命令不存在'));
      else reject(new Error(`agent 命令失败（${signal ?? `退出码 ${status}`}）`));
    });
  });
}

function unwrap(text) {
  return text.trim().replace(/^```[^\r\n]*\r?\n([\s\S]*?)\r?\n```$/u, '$1').trim();
}

function parsedOutput(stdout) {
  const text = unwrap(stdout);
  try {
    const value = JSON.parse(text);
    if (!value?.type) return { text, value };
  } catch { /* 多行事件不是一个 JSON 文档，继续逐行解析。 */ }

  const parts = [];
  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event.type === 'text' && typeof event.part?.text === 'string') parts.push(event.part.text);
    } catch { /* 外部 agent 可能在事件之间写普通日志。 */ }
  }
  if (!parts.length) return { text, value: undefined };
  const combined = unwrap(parts.join(''));
  try { return { text: combined, value: JSON.parse(combined) }; }
  catch { return { text: combined, value: undefined }; }
}

function paraphraseFrom(stdout, description) {
  const { value, text } = parsedOutput(stdout);
  const task = (typeof value === 'string' ? value : value === undefined ? text : value?.task)?.trim?.();
  const length = [...(task ?? '')].length;
  if (length < 20 || length > 80 || /[\r\n]/u.test(task)) throw new Error('任务描述未满足 20–80 字的单行格式');
  if (description.toLowerCase().replace(/\s+/gu, ' ').includes(task.toLowerCase().replace(/\s+/gu, ' '))) {
    throw new Error('任务描述照抄了技能描述');
  }
  return task;
}

export function scoreHardPick(stdout, targetName, candidates) {
  const value = parsedOutput(stdout).value;
  const pick = value?.pick;
  const valid = typeof pick === 'string' && Object.keys(value).length === 1 && candidates.some(candidate => candidate.name === pick);
  return { pick: valid ? pick : null, hit1: valid && pick === targetName, invalid: !valid };
}

const mean = (rows, key) => rows.length ? rows.reduce((sum, row) => sum + Number(row[key]), 0) / rows.length : 0;
const rates = rows => ({ count: rows.length, hit1: mean(rows, 'hit1'), invalid: mean(rows, 'invalid') });

export function summarizeByCategory(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.category)) groups.set(row.category, []);
    groups.get(row.category).push(row);
  }
  return [...groups].sort(([left], [right]) => compareText(left, right))
    .map(([category, group]) => ({ category, ...rates(group) }));
}

export async function runTrials(library, { sample = 18, seed = 1, date, mode = 'catalog', candidates = 8,
  agentCmd = defaultAgentCmd, timeout = 120_000, tempRoot = process.cwd() }) {
  const hard = mode === 'hard';
  const names = new Set(library.skills.map(skill => skill.name));
  if (hard && names.size < 2) throw new Error('hard 召回至少需要两个不同技能名称，单候选无法检验区分度');
  const samples = sampleSkills(library.skills, sample, seed);
  const catalog = library.skills.map(skill => `${skill.name} — ${displayDescription(skill.description)}`);
  const directory = mkdtempSync(path.join(tempRoot, '.skill-value-trials-'));
  const trials = [];
  try {
    for (const [index, skill] of samples.entries()) {
      const start = performance.now();
      const choices = hard ? buildHardCandidates(library.skills, skill, candidates, (seed + index) >>> 0) : [];
      const row = { skill: redactPaths(skill.name), category: redactPaths(skill.category), paraphrase: '',
        ...(hard ? { pick: null, distractors: choices.filter(choice => choice.similarity !== null)
          .map(({ name, similarity }) => ({ name: redactPaths(name), similarity })) } : { picks: [], hit3: false }),
        hit1: false, invalid: false, latencyMs: 0 };
      const description = skill.attributes.description || skill.description;
      let phase = '生成任务';
      try {
        const output = await callAgent(agentCmd, path.join(directory, `${index}-task.json`), {
          phase: 'paraphrase', instructions: '写一句 20–80 字的真实用户请求，避免照抄描述。只输出任务文本或 JSON 对象 {"task":"…"}。',
          skill: { name: skill.attributes.name || skill.name, description, whenNotToUse: skill.attributes['when-not-to-use'] ?? '' },
        }, timeout);
        const task = paraphraseFrom(output, description);
        row.paraphrase = redactPaths(task);
        phase = '召回';
        const prompt = hard ? {
          instructions: '只能从这些候选技能中选一个最合适的，名称必须逐字匹配。只输出 JSON 对象 {"pick":"<name>"}。',
          candidates: choices.map(({ name, description }) => ({ name, description })),
        } : {
          instructions: '仅凭完整技能目录，按相关性降序选最多三个不同的名称，逐字匹配。只输出 JSON 对象 {"picks":["name1","name2","name3"]}。', catalog,
        };
        const answer = await callAgent(agentCmd, path.join(directory, `${index}-recall.json`), { phase: 'recall', ...prompt, task }, timeout);
        if (hard) {
          const score = scoreHardPick(answer, skill.name, choices);
          if (score.invalid) throw new Error('需要只含 pick 的 JSON 对象，且名称必须来自候选集');
          row.pick = redactPaths(score.pick);
          row.hit1 = score.hit1;
        } else {
          const picks = parsedOutput(answer).value?.picks;
          if (!Array.isArray(picks) || picks.length < 1 || picks.length > 3 || picks.some(pick => typeof pick !== 'string')) {
            throw new Error('输出不是含一到三个名称的 picks JSON');
          }
          row.picks = picks.map(redactPaths);
          row.hit1 = picks[0] === skill.name;
          row.hit3 = picks.includes(skill.name);
          row.invalid = picks.some(pick => !names.has(pick)) || new Set(picks).size !== picks.length;
          if (row.invalid) row.error = '召回：存在未知名称或重复候选';
        }
      } catch (error) {
        row.invalid = true;
        row.error = `${phase}：${redactPaths(error.message)}`;
      }
      row.latencyMs = Math.round(performance.now() - start);
      trials.push(row);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const modelFlag = /(?:^|\s)(?:-m|--model)(?:\s+|=)(?:"([^"]+)"|'([^']+)'|([^\s]+))/u.exec(agentCmd);
  return { schema: trialSchema, tool: 'skill-value-eval', version: '1.1.0', generatedAt: new Date().toISOString(),
    date, model: redactPaths(modelFlag?.slice(1).find(Boolean) ?? '未指定'), seed, sample: trials.length,
    mode, candidates: hard ? candidates : catalog.length, byCategory: summarizeByCategory(trials), agentCmd: redactPaths(agentCmd), trials,
    summary: { ...rates(trials), ...(!hard ? { hit3: mean(trials, 'hit3') } : {}), avgLatencyMs: Math.round(mean(trials, 'latencyMs')) } };
}

export function loadTrials(file, skills = []) {
  let input;
  try { input = readJson(file); }
  catch { throw new Error('无法读取试验文件，请检查路径和 UTF-8 JSON 格式'); }
  const { summary, trials } = input ?? {};
  const legacy = input?.schema === 'skill-value-trials-1';
  const mode = legacy ? 'catalog' : input?.mode;
  const hard = mode === 'hard';
  if ((!legacy && input?.schema !== trialSchema) || !['catalog', 'hard'].includes(mode) || !Array.isArray(trials) || !summary ||
      !Number.isSafeInteger(summary.count) || summary.count !== trials.length ||
      !(hard ? ['hit1', 'invalid'] : ['hit1', 'hit3', 'invalid']).every(key => Number.isFinite(summary[key]) && summary[key] >= 0 && summary[key] <= 1) ||
      !Number.isFinite(summary.avgLatencyMs) || summary.avgLatencyMs < 0 ||
      (!legacy && (!Number.isSafeInteger(input.candidates) || input.candidates < (hard ? 2 : 0) ||
        !trials.every(row => typeof row?.category === 'string' && typeof row.skill === 'string' &&
          typeof row.hit1 === 'boolean' && typeof row.invalid === 'boolean' && (hard || typeof row.hit3 === 'boolean'))))) {
    throw new Error('试验文件 schema、样本或摘要无效，请用 trials 重新生成');
  }
  if (!legacy) {
    // v2 is generated by this CLI. Its headline and row-level results must agree;
    // keep the documented catalog rank-vs-invalid convention and v1 compatibility.
    if (!trials.every(row => Number.isFinite(row.latencyMs) && row.latencyMs >= 0 && (!hard || !row.invalid || !row.hit1)) ||
        input.sample !== trials.length) {
      throw new Error('试验明细无效，请用 trials 重新生成');
    }
    const expected = { ...rates(trials), ...(!hard ? { hit3: mean(trials, 'hit3') } : {}),
      avgLatencyMs: Math.round(mean(trials, 'latencyMs')) };
    if (Object.entries(expected).some(([key, value]) => Math.abs(summary[key] - value) > 1e-9)) {
      throw new Error('试验摘要与逐行结果不一致，请用 trials 重新生成');
    }
  }
  const legacyCategories = new Map();
  if (legacy) for (const skill of skills) {
    const name = redactPaths(skill.name);
    legacyCategories.set(name, legacyCategories.has(name) ? '未知分类' : redactPaths(skill.category));
  }
  const rows = trials.filter(row => typeof row?.skill === 'string' && typeof row.hit1 === 'boolean' && (hard || typeof row.hit3 === 'boolean'));
  const byCategory = summarizeByCategory(rows.map(row => ({ ...row, invalid: row.invalid === true,
    category: legacy ? legacyCategories.get(row.skill) ?? '未知分类' : redactPaths(row.category) })));
  return {
    summary: { mode, candidates: legacy ? null : input.candidates, byCategory, count: summary.count, hit1: summary.hit1,
      ...(!hard ? { hit3: summary.hit3 } : {}), invalid: summary.invalid, avgLatencyMs: summary.avgLatencyMs },
    byName: new Map(rows.map(row => [row.skill, hard ? { hit1: row.hit1, invalid: row.invalid } : { hit1: row.hit1, hit3: row.hit3 }])),
  };
}
