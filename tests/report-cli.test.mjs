import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareReports } from '../src/compare.mjs';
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
  assert.equal(report.version, '1.1.0');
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

function snapshot(entries, categories, average) {
  const skills = entries.map(([dir, name, total, grade]) => ({ dir, name, total, grade, category: dir.split('/')[0] }));
  return {
    schema: 'skill-value-1', tool: 'skill-value-eval', version: '1.0.0', date: '2026-12-09', root: '.', skills,
    counts: { skills: skills.length, categories: categories.length, ...Object.fromEntries(['A', 'B', 'C', 'D']
      .map(grade => [`grade${grade}`, skills.filter(row => row.grade === grade).length])) },
    summary: {
      average,
      top: [...skills].sort((a, b) => b.total - a.total).map(({ name, total }) => ({ name, total })),
      categories: categories.map(([category, count, value]) => ({ category, skills: count, average: value })),
    },
  };
}

test('基线对比返回静态均分、各等级和分类差值，缺侧分类给 null', () => {
  const baseline = snapshot([['A/common', 'common', 84, 'B'], ['C/old', 'old', 76, 'B']], [['A', 1, 84], ['C', 1, 76]], 80);
  const current = snapshot([['A/common', 'common', 86, 'A'], ['B/new', 'new', 58, 'C']], [['A', 1, 86], ['B', 1, 58]], 72);
  const compare = compareReports(current, baseline);
  assert.deepEqual(compare.average, { before: 80, after: 72, delta: -8 });
  assert.deepEqual(compare.grades, [
    { grade: 'A', before: 0, after: 1, delta: 1 },
    { grade: 'B', before: 2, after: 0, delta: -2 },
    { grade: 'C', before: 0, after: 1, delta: 1 },
    { grade: 'D', before: 0, after: 0, delta: 0 },
  ]);
  assert.deepEqual(compare.categories, [
    { category: 'A', before: 84, after: 86, delta: 2 },
    { category: 'B', before: null, after: 58, delta: null },
    { category: 'C', before: 76, after: null, delta: null },
  ]);
});

test('基线 Top N 区分进入、退出与留榜，重名技能按目录配对', () => {
  const baseline = snapshot([['A/first', 'same', 97, 'A'], ['B/other', 'same', 95, 'A'], ['A/stay', 'stay', 99, 'A']], [['A', 2, 98], ['B', 1, 95]], 97);
  const current = snapshot([['A/first', 'renamed', 94, 'A'], ['B/other', 'same', 98, 'A'], ['A/stay', 'stay', 99, 'A']], [['A', 2, 96.5], ['B', 1, 98]], 97);
  const compare = compareReports(current, baseline, 2);
  assert.equal(compare.top.count, 2);
  assert.deepEqual(compare.top.entered, [{ name: 'same', dir: 'B/other', before: null, after: 2, delta: null }]);
  assert.deepEqual(compare.top.left, [{ name: 'same', dir: 'A/first', before: 2, after: null, delta: null }]);
  assert.deepEqual(compare.top.retained, [{ name: 'stay', dir: 'A/stay', before: 1, after: 1, delta: 0 }]);
  assert.deepEqual(compare.risers.map(row => [row.name, row.delta]), [['same', 3]]);
  assert.deepEqual(compare.fallers.map(row => [row.name, row.delta]), [['renamed', -3]]);
});

test('基线最大分差按方向各取五项，新增与移除技能不参与分差排名', () => {
  const entries = Array.from({ length: 6 }, (_, i) => [
    [`A/up${i}`, `up${i}`, 70, 'B'], [`A/down${i}`, `down${i}`, 84, 'B'],
  ]).flat();
  const changed = entries.map(([dir, name, total, grade]) => {
    const amount = Number(name.at(-1)) + 1;
    return [dir, name, total + (name.startsWith('up') ? amount : -amount), grade];
  });
  const baseline = snapshot([...entries, ['A/old', 'old', 0, 'D']], [['A', 13, 71.1]], 71.1);
  const current = snapshot([...changed, ['A/new', 'new', 100, 'A']], [['A', 13, 78.8]], 78.8);
  const compare = compareReports(current, baseline);
  assert.deepEqual(compare.risers.map(row => row.name), ['up5', 'up4', 'up3', 'up2', 'up1']);
  assert.deepEqual(compare.fallers.map(row => row.name), ['down5', 'down4', 'down3', 'down2', 'down1']);
});

test('eval --baseline 读取 v1.0 报告并在 JSON、Markdown、HTML 发布对比', t => {
  const f = fixture(t);
  const skill = f.add({ name: 'stock-check', category: 'A' });
  const baseline = { ...f.evaluate(), version: '1.0.0' };
  write(join(f.cwd, 'previous.json'), JSON.stringify(baseline));
  write(join(skill.path, 'SKILL.md'), '# 精简后的说明\n');
  const report = f.evaluate('--baseline', 'previous.json', '--site', 'docs/index.html');
  assert.equal(report.compare.average.before, baseline.summary.average);
  assert.equal(report.compare.average.after, report.summary.average);
  assert.ok(report.compare.average.delta < 0);
  assert.ok(report.compare.fallers.some(row => row.name === 'stock-check'));
  assert.deepEqual(f.json('report/report.json').compare, report.compare);
  const markdown = readFileSync(join(f.cwd, 'report', 'REPORT.md'), 'utf8');
  const html = readFileSync(join(f.cwd, 'docs', 'index.html'), 'utf8');
  assert.match(markdown, /^## 基线对比/m);
  assert.match(html, /<section\b[^>]*>\s*<h2\b[^>]*>基线对比<\/h2>/);
});

test('eval 拒绝用输出覆盖基线报告，已有文件内容完整', t => {
  const f = fixture(t);
  f.add();
  const baseline = f.evaluate();
  const result = f.run('eval', '--baseline', 'report/report.json');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /基线|覆盖/u);
  assert.deepEqual(f.json('report/report.json'), baseline);
});

test('eval 原子替换硬链接输出，不改被读取的索引', t => {
  const f = fixture(t);
  f.add({ name: 'first' });
  const out = join(f.cwd, 'report');
  mkdirSync(out);
  const before = readFileSync(f.indexPath);
  linkSync(f.indexPath, join(out, 'report.json'));
  const report = f.evaluate();
  assert.equal(report.schema, 'skill-value-1');
  assert.deepEqual(readFileSync(f.indexPath), before);
  assert.equal(f.json('report/report.json').schema, 'skill-value-1');
});
