import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildHardCandidates, scoreHardPick, summarizeByCategory } from '../src/trials.mjs';
import { fakeAgentPath, fixture, write } from './support.mjs';

function command(mode = 'normal', placeholders = '"{promptFile}"') {
  return ['node', '"' + fakeAgentPath + '"', mode, placeholders].filter(Boolean).join(' ');
}

function trials(f, agentCmd, args = [], out = 'trials.json') {
  const result = f.run('trials', '--out', out, '--agent-cmd', agentCmd, ...args);
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return f.json(out);
}

function rankedFixture(t) {
  const f = fixture(t);
  f.add({ name: 'first', category: 'A' });
  f.add({ name: 'second', category: 'B' });
  f.add({ name: 'third', category: 'C' });
  return f;
}

test('离线 trials 返回固定 schema、hit@1、hit@3、invalid 和耗时', t => {
  const f = rankedFixture(t);
  const result = trials(f, command(), ['--sample', '3', '--seed', '27']);
  const rows = Object.fromEntries(result.trials.map(row => [row.skill, row]));
  assert.equal(result.schema, 'skill-value-trials-2');
  assert.equal(result.tool, 'skill-value-eval');
  assert.equal(result.version, '1.1.0');
  assert.equal(result.mode, 'catalog');
  assert.equal(result.candidates, 3);
  assert.equal(new Date(result.generatedAt).toISOString(), result.generatedAt);
  assert.equal(result.date, '2026-12-09');
  assert.ok(Object.hasOwn(result, 'model'));
  assert.equal(result.seed, 27);
  assert.equal(result.sample, 3);
  assert.match(result.agentCmd, /fake-agent\.mjs|agent-cmd|本机路径/);
  assert.equal(result.summary.count, 3);
  assert.ok(Math.abs(result.summary.hit1 - 1 / 3) < 0.005);
  assert.ok(Math.abs(result.summary.hit3 - 2 / 3) < 0.005);
  assert.ok(Math.abs(result.summary.invalid - 1 / 3) < 0.005);
  assert.ok(result.summary.avgLatencyMs >= 0);
  for (const row of result.trials) {
    assert.ok(Array.from(row.paraphrase).length >= 20 && Array.from(row.paraphrase).length <= 80);
    assert.ok(row.latencyMs >= 0);
  }
  assert.deepEqual([rows.first.hit1, rows.first.hit3, rows.first.invalid], [true, true, false]);
  assert.deepEqual(rows.second.picks, ['first', 'second', 'third']);
  assert.deepEqual([rows.second.hit1, rows.second.hit3, rows.second.invalid], [false, true, false]);
  assert.deepEqual([rows.third.hit1, rows.third.hit3, rows.third.invalid], [false, false, true]);
});

test('trials 对同 seed 选相同样本，并给每个分类至少一个名额', t => {
  const f = fixture(t);
  const categories = new Map();
  for (let i = 1; i <= 6; i++) {
    const name = i === 6 ? 'warehouse-six' : 'warehouse-' + i;
    const category = 'category-' + (i % 3);
    f.add({ name, category });
    categories.set(name, category);
  }
  const args = ['--sample', '3', '--seed', '12'];
  const first = trials(f, command('catalog'), args);
  const second = trials(f, command('catalog'), args);
  const names = first.trials.map(row => row.skill);
  assert.deepEqual(names, second.trials.map(row => row.skill));
  assert.equal(new Set(names.map(name => categories.get(name))).size, 3);
  assert.equal(first.summary.hit1, 1, JSON.stringify(first.trials));
});

test('agent 模板的两个占位符在含中文和空格的 Windows 路径可用', t => {
  const f = fixture(t);
  f.add({ name: 'first' });
  const result = trials(f, command('message', '"{promptFile}" "{message}"'));
  assert.equal(result.summary.hit1, 1, JSON.stringify(result.trials));
});

test('没有 agent 占位符时仍附上 prompt 参数', t => {
  const f = fixture(t);
  f.add({ name: 'first' });
  const result = trials(f, command('normal', ''));
  assert.equal(result.summary.hit1, 1, JSON.stringify(result.trials));
});

test('agent 崩溃或召回格式有误只使对应样本失败，其他样本继续', t => {
  const f = fixture(t);
  for (const name of ['broken', 'malformed', 'first']) f.add({ name });
  const result = trials(f, command('errors'), ['--sample', '3']);
  const rows = Object.fromEntries(result.trials.map(row => [row.skill, row]));
  assert.ok(rows.broken.error);
  assert.equal(rows.broken.invalid, true);
  assert.ok(rows.malformed.error);
  assert.equal(rows.malformed.invalid, true);
  assert.equal(rows.first.hit1, true);
});

test('agent 命令不存在时 trials 保留错误行并正常退出', t => {
  const f = fixture(t);
  f.add({ name: 'first' });
  const result = trials(f, 'skill-value-fixture-missing-command-4a9e', ['--sample', '1']);
  assert.equal(result.trials[0].invalid, true);
  assert.ok(result.trials[0].error);
});

test('agent 超时在当前行留下证据并输出可读 trials 文件', t => {
  const f = fixture(t);
  f.add({ name: 'first' });
  const result = trials(f, command('hang'), ['--sample', '1', '--timeout', '0.2']);
  assert.equal(result.summary.count, 1);
  assert.equal(result.trials[0].invalid, true);
  assert.match(result.trials[0].error, /超时|timeout/i);
});

test('eval 合并全局和逐技能召回结果，Markdown 和 HTML 展示摘要', t => {
  const f = rankedFixture(t);
  const result = trials(f, command());
  const report = f.evaluate('--trials', 'trials.json', '--site', 'docs/index.html');
  assert.deepEqual(report.trials, { ...result.summary, mode: result.mode, candidates: result.candidates, byCategory: result.byCategory });
  for (const row of result.trials) {
    const exported = report.skills.find(skill => skill.name === row.skill);
    assert.deepEqual(exported.trial, { hit1: row.hit1, hit3: row.hit3 });
  }
  const html = readFileSync(join(f.cwd, 'docs', 'index.html'), 'utf8');
  const markdown = readFileSync(join(f.cwd, 'report', 'REPORT.md'), 'utf8');
  for (const output of [html, markdown]) {
    assert.match(output, /hit@1/i);
    assert.match(output, /hit@3/i);
  }
});

test('hard 以同类 trigram Jaccard 排序，跨类的相同描述也不会挤掉同类', () => {
  const target = { name: 'target', category: 'same', description: '甲乙丙丁' };
  const close = { name: 'close', category: 'same', description: '甲乙丙戊' };
  const distant = { name: 'distant', category: 'same', description: '草木花果' };
  const other = { name: 'other', category: 'other', description: '甲乙丙丁' };
  const result = buildHardCandidates([distant, other, target, close], target, 2, 1);
  assert.deepEqual(new Map(result.map(row => [row.name, row.similarity])), new Map([['target', null], ['close', 1 / 3]]));
});

test('hard 同类不足时按相似度跨类补足，名称只出现一次且保留实际目标', () => {
  const target = { name: 'target', category: 'primary', description: 'abcd' };
  const duplicate = { ...target, description: 'abcx' };
  const local = { name: 'local', category: 'primary', description: 'xxxx' };
  const outside = { name: 'outside', category: 'secondary', description: 'abcd' };
  const farther = { name: 'farther', category: 'secondary', description: 'zzzz' };
  const skills = [duplicate, local, farther, outside, target];
  const selected = buildHardCandidates(skills, target, 3, 1);
  assert.deepEqual(selected.find(row => row.name === 'target'), { name: 'target', description: 'abcd', similarity: null });
  assert.deepEqual(new Set(selected.map(row => row.name)), new Set(['local', 'outside', 'target']));
  assert.equal(buildHardCandidates(skills, target, 8, 1).length, 4);
});

test('hard 同一 seed 复现候选顺序，改变 seed 可移动目标位置', () => {
  const skills = Array.from({ length: 8 }, (_, i) => ({ name: `skill-${i}`, category: 'A', description: '相同的描述' }));
  const [target] = skills;
  const candidates = seed => buildHardCandidates(skills, target, 8, seed);
  assert.deepEqual(candidates(1), candidates(1));
  const candidateNames = candidates(1).map(row => row.name).sort();
  const targetPositions = new Set();
  for (let seed = 1; seed <= 8; seed++) {
    const names = candidates(seed).map(row => row.name);
    targetPositions.add(names.indexOf(target.name));
    assert.deepEqual(names.sort(), candidateNames);
  }
  assert.ok(targetPositions.size > 1);
});

const pickCandidates = [{ name: 'target' }, { name: 'neighbor' }];

test('hard 有效单选区分正确命中和有效错选，也能解析 OpenCode 事件', () => {
  const event = JSON.stringify({ type: 'text', part: { text: '```json\n{"pick":"target"}\n```' } });
  assert.deepEqual(scoreHardPick(event, 'target', pickCandidates), { pick: 'target', hit1: true, invalid: false });
  assert.deepEqual(scoreHardPick('{"pick":"neighbor"}', 'target', pickCandidates), { pick: 'neighbor', hit1: false, invalid: false });
});

test('hard 的集合外名称、大小写错误、多选和非 JSON 都计作 invalid、不中', () => {
  for (const answer of ['{"pick":"outside"}', '{"pick":"TARGET"}', '{"pick":["target"]}', '{"picks":["target"]}',
    '{"pick":"target","picks":["neighbor"]}', 'target']) {
    assert.deepEqual(scoreHardPick(answer, 'target', pickCandidates), { pick: null, hit1: false, invalid: true }, answer);
  }
});

test('分类统计按各自样本数作分母，保留软模式中同时 hit1 和 invalid 的样本', () => {
  assert.deepEqual(summarizeByCategory([
    { category: 'B', hit1: false, invalid: false },
    { category: 'A', hit1: true, invalid: true },
    { category: 'A', hit1: true, invalid: false },
    { category: 'A', hit1: false, invalid: true },
  ]), [
    { category: 'A', count: 3, hit1: 2 / 3, invalid: 2 / 3 },
    { category: 'B', count: 1, hit1: 0, invalid: 0 },
  ]);
  assert.deepEqual(summarizeByCategory([]), []);
});

test('hard CLI 仅送候选、用单选计分并记录干扰项及分类', t => {
  const f = rankedFixture(t);
  const result = trials(f, command('hard'), ['--mode', 'hard', '--hard-candidates', '3']);
  assert.equal(result.mode, 'hard');
  assert.equal(result.candidates, 3);
  assert.equal(result.summary.count, 3);
  assert.equal(result.summary.hit1, 1 / 3);
  assert.equal(result.summary.invalid, 1 / 3);
  assert.ok(!Object.hasOwn(result.summary, 'hit3'));
  const rows = Object.fromEntries(result.trials.map(row => [row.skill, row]));
  assert.equal(rows.first.pick, 'first');
  assert.equal(rows.second.hit1, false);
  assert.equal(rows.second.invalid, false);
  assert.equal(rows.third.pick, null);
  assert.equal(rows.third.invalid, true);
  const distractors = rows.first.distractors.map(({ name, similarity }) => [name, similarity]).sort();
  assert.deepEqual(distractors, [['second', 1], ['third', 1]]);
  assert.deepEqual(result.byCategory, [
    { category: 'A', count: 1, hit1: 1, invalid: 0 },
    { category: 'B', count: 1, hit1: 0, invalid: 0 },
    { category: 'C', count: 1, hit1: 0, invalid: 1 },
  ]);
});

test('hard CLI 默认候选上限为 8，并接受 --candidates 指定总数', t => {
  const f = fixture(t);
  for (let i = 0; i < 9; i++) f.add({ name: `skill-${i}` });
  for (const [count, args] of [[8, []], [2, ['--candidates', '2']]]) {
    const result = trials(f, command('hard'), ['--mode', 'hard', '--sample', '1', ...args]);
    assert.equal(result.candidates, count);
    assert.equal(result.trials[0].distractors.length, count - 1);
    assert.equal(result.summary.hit1, 1);
  }
});

test('trials CLI 拒绝未知模式和无法构成单选试验的候选数', t => {
  const f = rankedFixture(t);
  for (const [args, flag] of [[['--mode', 'other'], '--mode'], [['--mode', 'hard', '--candidates', '1'], '--candidates']]) {
    const result = f.run('trials', '--out', 'trials.json', ...args);
    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes(flag), result.stderr);
  }
});

test('eval 同时呈现 catalog 与 hard，两套逐技能结果都可读', t => {
  const f = rankedFixture(t);
  const catalog = trials(f, command());
  const hard = trials(f, command('hard'), ['--mode', 'hard', '--candidates', '3'], 'hard.json');
  const report = f.evaluate('--trials', 'trials.json', '--trials-hard', 'hard.json', '--site', 'docs/index.html');
  assert.equal(report.trials.mode, 'catalog');
  assert.deepEqual(report.trials.byCategory, catalog.byCategory);
  assert.equal(report.trials.hard.mode, 'hard');
  assert.deepEqual(report.trials.hard.byCategory, hard.byCategory);
  for (const row of hard.trials) {
    const exported = report.skills.find(skill => skill.name === row.skill);
    assert.ok(Object.hasOwn(exported.trial, 'hit3'));
    assert.deepEqual(exported.trialHard, { hit1: row.hit1, invalid: row.invalid });
  }
  for (const file of ['report/REPORT.md', 'docs/index.html']) {
    const output = readFileSync(join(f.cwd, file), 'utf8');
    assert.match(output, /catalog/i);
    assert.match(output, /hard/i);
    assert.match(output, /hit@1/i);
    assert.match(output, /hit@3/i);
  }
});

test('eval 可只读 hard 结果，摘要没有 hit@3', t => {
  const f = fixture(t);
  f.add({ name: 'first' });
  f.add({ name: 'neighbor' });
  trials(f, command('hard'), ['--mode', 'hard', '--sample', '1', '--candidates', '2']);
  const report = f.evaluate('--trials-hard', 'trials.json');
  assert.equal(report.trials.mode, 'hard');
  assert.equal(report.trials.count, 1);
  assert.equal(report.trials.hit1, 1);
  assert.ok(!Object.hasOwn(report.trials, 'hit3'));
  assert.match(readFileSync(join(f.cwd, 'report', 'REPORT.md'), 'utf8'), /hard/i);
});

test('eval 读取没有分类字段的 v1 试验文件并保留旧 hit@3 和技能明细', t => {
  const f = fixture(t);
  f.add({ name: 'first', category: 'A' });
  const legacy = {
    schema: 'skill-value-trials-1', tool: 'skill-value-eval', version: '1.0.0', date: '2026-12-09', model: 'fixture', seed: 1, sample: 1,
    trials: [{ skill: 'first', paraphrase: '测试已有试验格式', picks: ['other', 'first'], hit1: false, hit3: true, invalid: true, latencyMs: 20 }],
    summary: { count: 1, hit1: 0, hit3: 1, invalid: 1, avgLatencyMs: 20 },
  };
  write(join(f.cwd, 'legacy.json'), JSON.stringify(legacy));
  const report = f.evaluate('--trials', 'legacy.json');
  assert.equal(report.trials.mode, 'catalog');
  assert.equal(report.trials.candidates, null);
  assert.equal(report.trials.hit3, 1);
  assert.equal(report.trials.invalid, 1);
  assert.deepEqual(report.trials.byCategory, [{ category: 'A', count: 1, hit1: 0, invalid: 1 }]);
  assert.deepEqual(report.skills[0].trial, { hit1: false, hit3: true });
});

test('hard 单一名称不能制造成功的难召回试验', t => {
  const f = fixture(t);
  f.add({ name: 'first' });
  const result = f.run('trials', '--mode', 'hard', '--out', 'trials.json', '--agent-cmd', command('hard'));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /至少需要两个不同技能名称/);
});

test('eval 拒绝 v2 试验中与逐行结果矛盾的 headline 摘要', t => {
  const f = rankedFixture(t);
  const result = trials(f, command());
  result.summary.hit1 = 1;
  write(join(f.cwd, 'tampered.json'), JSON.stringify(result));
  const evaluation = f.run('eval', '--trials', 'tampered.json');
  assert.equal(evaluation.status, 2);
  assert.match(evaluation.stderr, /摘要与逐行结果不一致/);
});
