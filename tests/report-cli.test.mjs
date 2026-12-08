import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, write } from './support.mjs';

test('破损的 index JSON 返回参数错误', t => {
  const f = fixture(t);
  write(f.indexPath, '{ "skills": [');
  const result = f.run('eval');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /index|JSON|索引/i);
});

test('索引缺少 skills 返回参数错误', t => {
  const f = fixture(t);
  f.index({ version: '1.0.0', root: f.root });
  const result = f.run('eval');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /skills|索引/i);
});

test('索引技能项缺少描述返回参数错误', t => {
  const f = fixture(t);
  const skill = f.add();
  delete skill.description;
  f.index();
  assert.equal(f.run('eval').status, 2);
});

test('root 不存在时退出 2', t => {
  const f = fixture(t);
  f.add();
  const result = f.cli(['eval', '--root', join(f.cwd, 'missing'), '--index', f.indexPath]);
  assert.equal(result.status, 2);
});

test('index 文件不存在时退出 2', t => {
  const f = fixture(t);
  const result = f.cli(['eval', '--root', f.root, '--index', f.indexPath]);
  assert.equal(result.status, 2);
});

test('CLI 拒绝缺少 --index', t => {
  const f = fixture(t);
  assert.equal(f.cli(['eval', '--root', f.root]).status, 2);
});

test('CLI 拒绝未知子命令', t => {
  const f = fixture(t);
  assert.equal(f.cli(['surprise']).status, 2);
});

test('CLI 拒绝未知参数', t => {
  const f = fixture(t);
  f.add();
  assert.equal(f.run('eval', '--unknown').status, 2);
});

test('CLI 拒绝缺少参数值', t => {
  const f = fixture(t);
  f.add();
  assert.equal(f.run('eval', '--out').status, 2);
});

test('CLI 拒绝无效日历日期', t => {
  const f = fixture(t);
  f.add();
  assert.equal(f.cli(['eval', '--root', f.root, '--index', f.indexPath, '--date', '2026-02-31']).status, 2);
});

test('--json 的 stdout 与报告 JSON 完全一致，默认不创建站点', t => {
  const f = fixture(t);
  f.add();
  const stdout = f.evaluate();
  assert.deepEqual(stdout, f.json('report/report.json'));
  assert.equal(existsSync(join(f.cwd, 'report', 'REPORT.md')), true);
  assert.equal(existsSync(join(f.cwd, 'docs', 'index.html')), false);
});

test('报告 schema、权重、分类和技能字段完整，目录统一相对 root', t => {
  const f = fixture(t);
  f.add({ name: 'stock-check', category: '00-通用技能' }).dir = '00-通用技能\\stock-check';
  f.index();
  const report = f.evaluate();
  assert.equal(report.schema, 'skill-value-1');
  assert.equal(report.tool, 'skill-value-eval');
  assert.equal(report.version, '1.0.0');
  assert.equal(new Date(report.generatedAt).toISOString(), report.generatedAt);
  assert.equal(report.date, '2026-12-09');
  assert.equal(report.root, '.');
  assert.equal(report.trials, null);
  assert.deepEqual(report.weights, { discoverability: 25, documentation: 20, executability: 25, maintainability: 15, uniqueness: 15 });
  const { counts, skills, summary } = report;
  const [skill] = skills;
  assert.equal(counts.skills, 1);
  assert.equal(counts.categories, 1);
  assert.equal(counts['grade' + skill.grade], 1);
  assert.equal(Object.values(counts).length, 6);
  assert.equal(skill.dir, '00-通用技能/stock-check');
  assert.equal(skill.folder, 'stock-check');
  assert.equal(skill.name, 'stock-check');
  assert.equal(skill.category, '00-通用技能');
  assert.deepEqual(Object.keys(skill.scores).sort(), Object.keys(report.weights).sort());
  assert.deepEqual(Object.keys(skill.evidence).sort(), Object.keys(report.weights).sort());
  assert.ok(Object.values(skill.evidence).every(Array.isArray));
  assert.ok(Array.isArray(skill.issues));
  assert.deepEqual(Object.keys(skill.checks.scripts).sort(), ['failed', 'passed', 'skipped', 'total']);
  assert.deepEqual(skill.checks.refs, { total: 0, missing: 0 });
  assert.equal(summary.average, skill.total);
  assert.equal(summary.median, skill.total);
  assert.equal(summary.top[0].name, skill.name);
  assert.equal(summary.bottom[0].total, skill.total);
  assert.deepEqual(summary.categories, [{ category: skill.category, skills: 1, average: skill.total }]);
});

test('Markdown 报告包含要求的摘要、等级、分类、榜单、问题统计与边界', t => {
  const f = fixture(t);
  f.add();
  f.evaluate();
  const markdown = readFileSync(join(f.cwd, 'report', 'REPORT.md'), 'utf8');
  for (const heading of [/摘要/, /等级分布/, /分类均分/, /Top 20|前 20/i, /Bottom 20|后 20/i, /问题统计|常见问题/, /方法/, /边界/]) {
    assert.match(markdown, heading);
  }
});

test('Markdown 表格中的竖线不会产生额外列，HTML 转义恶意技能名', t => {
  const f = fixture(t);
  const name = '<script>alert(1)</script>|清单';
  f.add({ name, folder: 'sample' });
  f.evaluate('--site', 'docs/index.html');
  const markdown = readFileSync(join(f.cwd, 'report', 'REPORT.md'), 'utf8');
  const html = readFileSync(join(f.cwd, 'docs', 'index.html'), 'utf8');
  assert.match(markdown, /<script>.*(?:\\\||&#(?:124|x7c);)清单|&lt;script&gt;.*(?:\\\||&#(?:124|x7c);)清单/i);
  assert.doesNotMatch(html, /<script\s*>|<\/script>/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<svg\b/i);
  assert.match(html, /<table\b/i);
  assert.doesNotMatch(html, /<link\b[^>]*https?:|<script\b[^>]*\bsrc=/i);
});

test('JSON、Markdown 和 HTML 文件均不泄露本机绝对路径', t => {
  const f = fixture(t);
  f.add({ name: 'path-example', body: '# 标题\n外部说明存放在 D:\\开发\\实际本机位置\\项目内。' });
  f.evaluate('--site', 'public/index.html');
  for (const file of ['report/report.json', 'report/REPORT.md', 'public/index.html']) {
    const output = readFileSync(join(f.cwd, file), 'utf8');
    assert.doesNotMatch(output, /[A-Z]:[\\\\/]|实际本机位置/i, file);
    assert.ok(!output.includes(f.cwd), file);
  }
});

test('固定 date 两次静态评测的完整报告在 generatedAt 外完全一致', t => {
  const f = fixture(t);
  f.add({ name: 'first', category: 'A' });
  f.add({ name: 'second', category: 'B' });
  const first = f.evaluate('--out', 'one');
  const second = f.evaluate('--out', 'two');
  assert.deepEqual({ ...first, generatedAt: '' }, { ...second, generatedAt: '' });
  assert.deepEqual(first, f.json('one/report.json'));
  assert.deepEqual(second, f.json('two/report.json'));
});
