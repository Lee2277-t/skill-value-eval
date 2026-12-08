import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseSkill } from '../src/load.mjs';
import { calculateTotal, gradeFor } from '../src/metrics.mjs';
import { checkScripts } from '../src/scripts.mjs';
import { gitFreshness } from '../src/gitinfo.mjs';
import { uniqueness } from '../src/uniq.mjs';
import { commitFixture, day, description, fixture, goodBody } from './support.mjs';

test('frontmatter 兼容 BOM、CRLF、单双引号和何时不用字段', () => {
  const parsed = parseSkill('\uFEFF---\r\nname: "带空格的技能"\r\ndescription: \'支持 "引号" 的描述\'\r\nwhen-not-to-use: "输入不完整时"\r\n---\r\n# 正文\r\n');
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.attributes.name, '带空格的技能');
  assert.equal(parsed.attributes.description, '支持 "引号" 的描述');
  assert.equal(parsed.attributes['when-not-to-use'], '输入不完整时');
  assert.match(parsed.body, /^# 正文/);
});

test('frontmatter 折叠多行描述并保留文字块中的有效换行', () => {
  const parsed = parseSkill('---\nname: fixture\ndescription: >-\n  第一行\n  第二行\nwhen-not-to-use: |-\n  没有输入\n  已处理过\n---\n# 正文');
  assert.equal(parsed.attributes.description, '第一行 第二行');
  assert.equal(parsed.attributes['when-not-to-use'].trim(), '没有输入\n已处理过');
});

test('没有起始 frontmatter 的普通 Markdown 保持原正文', () => {
  const text = '# 文档\n\n---\n这是正文中的分隔符。';
  const parsed = parseSkill(text);
  assert.equal(parsed.hasFrontmatter, false);
  assert.equal(parsed.body, text);
});

function discovery(t, descriptions) {
  const f = fixture(t);
  descriptions.forEach((desc, i) => f.add({ name: 'desc-' + i, desc }));
  const result = f.evaluate();
  return descriptions.map((_, i) => result.skills.find(skill => skill.name === 'desc-' + i).scores.discoverability);
}

test('可发现性按描述实际长度计分，短描述逐级扣分', t => {
  const [tiny, short, near, full] = discovery(t, [10, 30, 60, 80].map(n => '用'.repeat(n)));
  assert.ok(tiny < short && short < near && near < full, [tiny, short, near, full]);
});

test('可发现性在 80–500 字保持满档，超过 600 阶梯扣分且 901 重罚', t => {
  const [minimum, maximum, long, extreme] = discovery(t, [80, 500, 650, 901].map(n => '节'.repeat(n)));
  assert.equal(minimum, maximum);
  assert.ok(maximum > long && long > extreme, [maximum, long, extreme]);
});

test('可发现性识别中文与大小写混合的英文触发语', t => {
  const filler = 'z'.repeat(95);
  const [neutral, chinese, english] = discovery(t, [filler, '当库存记录丢失时' + filler, 'USE WHEN inventory is empty: ' + filler]);
  assert.ok(chinese > neutral);
  assert.ok(english > neutral);
});

test('何时不用 frontmatter 能提高可发现性', t => {
  const f = fixture(t);
  f.add({ name: 'with-exclusion' });
  f.add({ name: 'without-exclusion', whenNot: '' });
  const scores = Object.fromEntries(f.evaluate().skills.map(skill => [skill.name, skill.scores.discoverability]));
  assert.ok(scores['with-exclusion'] > scores['without-exclusion']);
});

test('描述里的邮箱和绝对路径都比普通描述扣分', t => {
  const [normal, email, path] = discovery(t, [
    description, description + '联系 hello@fixture.example 获取样例。', description + '样例在 D:\\开发\\技能库\\清单.csv。',
  ]);
  assert.ok(email < normal);
  assert.ok(path < normal);
});

function compareDocument(t, bad) {
  const f = fixture(t);
  f.add({ name: 'complete', whenNot: '' });
  f.add({ name: 'reduced', whenNot: '', ...bad });
  const rows = Object.fromEntries(f.evaluate().skills.map(skill => [skill.name, skill]));
  assert.equal(rows.complete.scores.documentation, 100);
  assert.ok(rows.reduced.scores.documentation < 100, rows.reduced.evidence.documentation.join('\n'));
  return rows.reduced;
}

test('文档识别正文一级标题', t => {
  compareDocument(t, { body: goodBody.replace(/^# /, '## ') });
});

test('文档不把示例代码块内的伪标题当章节', t => {
  compareDocument(t, { body: '# 订单核对\n\n## 使用方法\n\n```text\n# 何时不用\n## 示例\n```\n' + '正文条目。'.repeat(200) });
});

test('文档检测缺代码块', t => {
  compareDocument(t, { body: goodBody.replace(/```text\n示例输出\n```/, '示例输出') });
});

test('文档检测缺少使用章节', t => {
  compareDocument(t, { body: goodBody.replace('使用方法', '背景信息') });
});

test('文档检测缺少何时不用章节', t => {
  compareDocument(t, { body: goodBody.replace('何时不用', '术语') });
});

test('文档检测缺少 name 和 description 的 frontmatter', t => {
  compareDocument(t, { raw: '---\nlicense: MIT\n---\n' + goodBody });
});

test('目录内 LICENSE 计为许可证声明', t => {
  const f = fixture(t);
  f.add({ license: '', files: { LICENSE: 'MIT' } });
  assert.equal(f.evaluate().skills[0].scores.documentation, 100);
});

test('实跑 node --check 验证好脚本，第三方依赖与 .git 中的坏脚本不参与', t => {
  const f = fixture(t);
  f.add({ files: {
    'scripts/valid.cjs': 'module.exports = 1;',
    'scripts/deep/valid.js': 'const number = 1;',
    'scripts/valid.mjs': 'export const number = 1;',
    'node_modules/problem.mjs': 'const [',
    'scripts/node_modules/problem.mjs': 'const [',
    '.git/problem.mjs': 'const [',
  } });
  const result = f.evaluate().skills[0];
  assert.equal(result.scores.executability, 100);
  assert.equal(result.checks.scripts.passed, 3);
  assert.equal(result.checks.scripts.failed, 0);
});

test('实跑 node --check 发现坏 mjs 并留下相对路径证据', t => {
  const f = fixture(t);
  f.add({ files: { 'scripts/broken.mjs': 'const walk = ;' } });
  const result = f.evaluate().skills[0];
  assert.equal(result.checks.scripts.failed, 1);
  assert.ok(result.scores.executability < 100);
  assert.ok(result.evidence.executability.some(value => value.includes('scripts/broken.mjs')));
});

test('实跑 Python 编译发现语法错误且不在输入树写缓存', t => {
  const python = spawnSync('python', ['--version'], { encoding: 'utf8' });
  if (python.error?.code === 'ENOENT' || python.status !== 0) return t.skip('当前环境缺少可运行的 Python，另有注入分支验证 skipped');
  const f = fixture(t);
  const skill = f.add({ files: { 'scripts/broken.py': 'def :\n', 'scripts/good.py': 'number = 1\n' } });
  const result = f.evaluate().skills[0];
  assert.equal(result.checks.scripts.failed, 1);
  assert.equal(result.checks.scripts.passed, 1);
  assert.ok(result.scores.executability < 100);
  assert.ok(result.evidence.executability.some(value => value.includes('scripts/broken.py')));
  const scriptDir = join(skill.path, 'scripts');
  assert.equal(existsSync(join(scriptDir, '__pycache__')), false);
  assert.deepEqual(readdirSync(scriptDir).sort(), ['broken.py', 'good.py']);
});

test('Python 不在 PATH 时语法检查标记 skipped，不标失败', t => {
  const f = fixture(t);
  const skill = f.add({ files: { 'scripts/sample.py': 'name = "fixture"' } });
  const result = checkScripts(skill.path, [{ path: 'scripts/sample.py', size: 16 }], {
    tempRoot: f.cwd,
    runner: () => ({ status: null, error: Object.assign(new Error('no python'), { code: 'ENOENT' }) }),
  });
  assert.deepEqual([result.total, result.passed, result.failed, result.skipped], [1, 0, 0, 1]);
});

test('其他脚本后缀标记 skipped 并保留证据', t => {
  const f = fixture(t);
  f.add({ name: 'no-shell' });
  f.add({ name: 'with-shell', files: { 'scripts/bin.sh': 'exit 1' } });
  const rows = Object.fromEntries(f.evaluate().skills.map(skill => [skill.name, skill]));
  const result = rows['with-shell'];
  assert.equal(result.checks.scripts.skipped, rows['no-shell'].checks.scripts.skipped + 1);
  assert.equal(result.checks.scripts.failed, 0);
  assert.equal(result.scores.executability, 100);
  assert.ok(result.evidence.executability.some(value => value.includes('scripts/bin.sh')));
});

test('存在引用兼容裸路径、Markdown 链接和三个 SKILL_DIR 前缀', t => {
  const f = fixture(t);
  f.add({
    body: goodBody + '\n文件见 scripts/run.mjs，[说明](references/帮助.md)，`$SKILL_DIR/assets/pic.png`，`${SKILL_DIR}/references/settings.json` 与 `<SKILL_DIR>/scripts/util.mjs`，以及 `./local.md`。',
    files: {
      'scripts/run.mjs': '', 'references/帮助.md': '', 'assets/pic.png': '',
      'references/settings.json': '{}', 'scripts/util.mjs': '', 'local.md': '',
    },
  });
  const result = f.evaluate().skills[0];
  assert.deepEqual(result.checks.refs, { total: 6, missing: 0 });
  assert.equal(result.scores.executability, 100);
});

test('缺失引用按比例扣分，每条缺失有各自的证据', t => {
  const f = fixture(t);
  f.add({ name: 'one-missing', body: goodBody + '\n资料 [A](references/a.md) 和 [B](references/b.md)。', files: { 'references/a.md': '' } });
  f.add({ name: 'all-missing', body: goodBody + '\n资料 [A](references/a.md) 和 [B](references/b.md)。' });
  const map = Object.fromEntries(f.evaluate().skills.map(skill => [skill.name, skill]));
  assert.deepEqual(map['one-missing'].checks.refs, { total: 2, missing: 1 });
  assert.deepEqual(map['all-missing'].checks.refs, { total: 2, missing: 2 });
  assert.ok(map['one-missing'].scores.executability > map['all-missing'].scores.executability);
  for (const ref of ['references/a.md', 'references/b.md']) {
    assert.ok(map['all-missing'].evidence.executability.some(value => value.includes(ref)));
  }
});

test('引用检查跳过 URL、邮件和代码内的命令行示例', t => {
  const f = fixture(t);
  f.add({ body: goodBody + '\n[外部](https://example.test/references/guide.md) https://example.test/assets/a.svg\n`node scripts/build.mjs --output ./out.json`\n```shell\npython scripts/run.py --dest ./out.csv\n```' });
  assert.deepEqual(f.evaluate().skills[0].checks.refs, { total: 0, missing: 0 });
});

test('斜杠命令、站点路由和 PDF 字段不触发本机路径扣分', t => {
  const f = fixture(t);
  f.add({ body: goodBody + '\n用 `/seo audit` 检查 `/states/ready`，读取 PDF 中的 `/AcroForm` 字段。' });
  const row = f.evaluate().skills[0];
  assert.equal(row.scores.executability, 100);
  assert.ok(!row.issues.some(issue => issue.includes('本机绝对路径')));
});

test('POSIX 用户目录仍会触发本机路径扣分并只显示行号', t => {
  const f = fixture(t);
  f.add({ body: goodBody + '\n文档位于 `/home/private-fixture/guide.md`。' });
  const row = f.evaluate().skills[0];
  assert.equal(row.scores.executability, 80);
  assert.match(row.evidence.executability.join('\n'), /第 \d+ 行.*本机绝对路径/);
  assert.doesNotMatch(JSON.stringify(row), /private-fixture/);
});

test('正文绝对路径扣可执行性分，证据中隐去本机位置', t => {
  const f = fixture(t);
  f.add({ name: 'clean' });
  f.add({ name: 'local', body: goodBody + '\n读取 C:\\Users\\FixtureName\\Desktop\\data.csv。' });
  const rows = Object.fromEntries(f.evaluate().skills.map(skill => [skill.name, skill]));
  assert.ok(rows.local.scores.executability < rows.clean.scores.executability);
  assert.ok(rows.local.evidence.executability.some(value => /绝对路径|本机路径/.test(value)));
  assert.doesNotMatch(JSON.stringify(rows.local), /FixtureName|C:[\\\\/]/i);
});

test('维护度的最近提交在 30 天内为满分', t => {
  const f = fixture(t);
  const skill = f.add();
  commitFixture(f.root, '2026-11-29T12:00:00Z');
  assert.equal(gitFreshness(f.root, skill.dir, day).score, 100);
  assert.equal(f.evaluate().skills[0].scores.maintainability, 100);
});

test('维护度对 30–180 天内的提交按比例计分，再久继续下降', t => {
  const scores = ['2026-10-10T12:00:00Z', '2026-06-20T12:00:00Z', '2025-06-01T12:00:00Z'].map(date => {
    const f = fixture(t);
    const skill = f.add();
    commitFixture(f.root, date);
    return gitFreshness(f.root, skill.dir, day).score;
  });
  assert.ok(100 > scores[0] && scores[0] > scores[1] && scores[1] > scores[2], scores);
});

test('git 不可用时维护度回到中性 60 分并提供证据', t => {
  const f = fixture(t);
  const skill = f.add();
  const result = gitFreshness(f.root, skill.dir, day, {
    runner: () => ({ status: null, error: Object.assign(new Error('no git'), { code: 'ENOENT' }) }),
  });
  assert.equal(result.score, 60);
  assert.ok(result.evidence.length > 0);
});

test('大图片和过多文件扣分，非空来源声明加分', t => {
  const f = fixture(t);
  f.add({ name: 'clean' });
  f.add({ name: 'oversized', files: { 'assets/image.png': Buffer.alloc(8 * 1024 * 1024 + 1) } });
  f.add({ name: 'many-files', files: Object.fromEntries(Array.from({ length: 121 }, (_, i) => ['assets/' + i + '.txt', 'x'])) });
  f.add({ name: 'with-source', files: { '_来源.md': '作者：fixture' } });
  const rows = Object.fromEntries(f.evaluate().skills.map(skill => [skill.name, skill.scores.maintainability]));
  assert.ok(rows.oversized < rows.clean);
  assert.ok(rows['many-files'] < rows.clean);
  assert.ok(rows['with-source'] > rows.clean);
});

test('独特性归一化大小写和标点，近重复双方均报告疑似重复', () => {
  const results = uniqueness([
    { name: 'alpha', dir: 'a', description: 'Use WHEN reconciling a shipment list with the current warehouse inventory and opening balance.' },
    { name: 'beta', dir: 'b', description: 'Use when reconciling a shipment list with the current warehouse inventory and opening balances!' },
  ]);
  for (const dir of ['a', 'b']) {
    const result = results.get(dir);
    assert.ok(result.score < 10);
    assert.match([...result.evidence, ...result.issues].join('\n'), /疑似重复/);
  }
});

test('不相似的描述独特性 100 分', () => {
  const results = uniqueness([
    { name: 'alpha', dir: 'a', description: '库存清点入库记录' },
    { name: 'beta', dir: 'b', description: 'Format weekly reports' },
  ]);
  assert.equal(results.get('a').score, 100);
  assert.equal(results.get('b').score, 100);
});

test('不同目录同名时独特性直接归零', () => {
  const results = uniqueness([
    { name: 'same', dir: 'a', description: '库存清点入库记录' },
    { name: 'same', dir: 'b', description: 'Format weekly reports' },
  ]);
  assert.equal(results.get('a').score, 0);
  assert.equal(results.get('b').score, 0);
  assert.match([...results.get('a').evidence, ...results.get('a').issues].join('\n'), /同名|名称重复|重名/);
});

test('加权总分使用工单权重并四舍五入到一位', () => {
  assert.equal(calculateTotal({ discoverability: 93, documentation: 88, executability: 79, maintainability: 63, uniqueness: 51 }), 77.7);
});

test('等级边界包含 85、70、55 分且检查其下方一位小数', () => {
  assert.deepEqual([85, 84.9, 70, 69.9, 55, 54.9].map(gradeFor), ['A', 'B', 'B', 'C', 'C', 'D']);
});
