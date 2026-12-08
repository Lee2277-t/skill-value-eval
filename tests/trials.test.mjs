import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeAgentPath, fixture } from './support.mjs';

function command(mode = 'normal', placeholders = '"{promptFile}"') {
  return ['node', '"' + fakeAgentPath + '"', mode, placeholders].filter(Boolean).join(' ');
}

function trials(f, agentCmd, args = []) {
  const result = f.run('trials', '--out', 'trials.json', '--agent-cmd', agentCmd, ...args);
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return f.json('trials.json');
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
  assert.equal(result.schema, 'skill-value-trials-1');
  assert.equal(result.tool, 'skill-value-eval');
  assert.equal(result.version, '1.0.0');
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
  assert.deepEqual(report.trials, result.summary);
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
