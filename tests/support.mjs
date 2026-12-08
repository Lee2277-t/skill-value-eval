import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export const day = '2026-12-09';
const cliPath = fileURLToPath(new URL('../bin/skill-value.mjs', import.meta.url));
export const fakeAgentPath = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));
const testsDir = dirname(fileURLToPath(import.meta.url));

export const description = '用于整理一批待发货订单和库存清单，按商品型号核对数量，标出缺货或重复录入的行，再把需复核的条目汇总给仓库同事。适合在发货前需要跨两张明细表快速对齐时使用，也能在班次交接时保留可追踪的记录。';
const bodyText = '处理前先按批次备份原始记录。检查结束后将需要人工复核的条目另存，并记录对应批次。'.repeat(30);
export const goodBody = '# 订单核对\n\n## 使用方法\n\n```text\n示例输出\n```\n\n## 何时不用\n\n' + bodyText;

export function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function fixture(t) {
  const cwd = mkdtempSync(join(testsDir, '.fixture 中文 '));
  const root = join(cwd, '技能库');
  const indexPath = join(cwd, 'index.json');
  mkdirSync(root);
  // 目录是从本测试的固定父目录创建的，清理仅作用于本用例的夹具。
  t.after(() => {
    const resolved = realpathSync(cwd);
    assert.equal(dirname(resolved), realpathSync(testsDir));
    rmSync(resolved, { recursive: true, force: true });
  });
  const skills = [];
  function index(value = { version: '1.0.0', generated: day, root, skillCount: skills.length, skills }) {
    write(indexPath, JSON.stringify(value));
  }
  function add({
    name = 'order-audit', folder = name, category = '00-通用技能',
    desc = description, body = goodBody, whenNot = '没有订单清单时',
    license = 'MIT', raw, files = {},
  } = {}) {
    const dir = [category, folder].filter(Boolean).join('/');
    const path = join(root, dir);
    const fields = [
      '---', 'name: ' + JSON.stringify(name), 'description: ' + JSON.stringify(desc),
      ...(whenNot ? ['when-not-to-use: ' + JSON.stringify(whenNot)] : []),
      ...(license ? ['license: ' + license] : []), '---',
    ];
    write(join(path, 'SKILL.md'), raw ?? fields.join('\n') + '\n' + body);
    for (const [file, content] of Object.entries(files)) write(join(path, file), content);
    const record = { name, folder, category, dir, path, description: desc, descLen: 99, hash: '0', files: Object.keys(files).length + 1, hasRaw: true };
    skills.push(record);
    index();
    return record;
  }
  function cli(args, options = {}) {
    return spawnSync(process.execPath, [cliPath, ...args], {
      cwd, encoding: 'utf8', timeout: 35_000, windowsHide: true,
      // Windows 和 POSIX 都把语法缓存和试验 prompt 留在当前夹具里。
      env: { ...process.env, TMPDIR: cwd, TMP: cwd, TEMP: cwd, ...options.env },
    });
  }
  function run(command, ...args) {
    return cli([command, '--root', root, '--index', indexPath, '--date', day, ...args]);
  }
  function evaluate(...args) {
    const result = run('eval', '--json', ...args);
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return JSON.parse(result.stdout);
  }
  function json(name) {
    return JSON.parse(readFileSync(join(cwd, name), 'utf8'));
  }
  return { cwd, root, indexPath, add, index, cli, run, evaluate, json };
}

export function git(cwd, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd, encoding: 'utf8', windowsHide: true,
    env: {
      ...process.env, GIT_AUTHOR_NAME: 'Test Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
      GIT_COMMITTER_NAME: 'Test Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test',
      ...options.env,
    },
    input: options.input,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return result.stdout.trim();
}

export function commitFixture(root, date) {
  git(root, ['-c', 'init.defaultBranch=main', 'init', '--quiet', '--template=']);
  git(root, ['-c', 'core.autocrlf=false', 'add', '--', '.']);
  const tree = git(root, ['write-tree']);
  // 只在夹具内创建带指定时间的 git 对象，避免受墙上时钟和本机提交钩子影响。
  const commit = git(root, ['-c', 'commit.gpgSign=false', 'commit-tree', tree], {
    env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    input: 'fixture\n',
  });
  git(root, ['update-ref', 'HEAD', commit]);
}
