import { spawnSync } from 'node:child_process';

export function gitFreshness(root, dir, date, { runner = spawnSync } = {}) {
  // 技能目录名可以含 Git 通配符，按字面查询才能保持对应关系。
  const result = runner('git', ['--no-optional-locks', '-C', root, '--literal-pathspecs', 'log', '-1', '--format=%ct', '--', dir], {
    encoding: 'utf8', windowsHide: true, timeout: 30_000,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  });
  const stamp = String(result.stdout ?? '').trim();
  if (result.status !== 0 || !/^\d+$/u.test(stamp) || !Number.isFinite(Number(stamp))) {
    return { score: 60, evidence: 'Git 不可用或无提交记录，维护时效记中性 60 分', issue: 'Git 无维护记录' };
  }
  const day = 86_400_000;
  const commit = new Date(Number(stamp) * 1000);
  if (!Number.isFinite(commit.getTime())) return { score: 60, evidence: 'Git 提交时间不可用，维护时效记中性 60 分', issue: 'Git 无维护记录' };
  const commitDate = commit.toISOString().slice(0, 10);
  const age = Math.max(0, (Date.parse(date) - Date.parse(commitDate)) / day);
  let score = 100;
  if (age > 365) score = Math.max(0, 25 * (730 - age) / 365);
  else if (age > 180) score = 60 - 35 * (age - 180) / 185;
  else if (age > 30) score = 100 - 40 * (age - 30) / 150;
  return { score, evidence: `Git 最近提交 ${commitDate}，距评测日期 ${age} 天，时效 ${Number(score.toFixed(2))} 分`,
    ...(age > 30 ? { issue: 'Git 维护时效扣分' } : {}) };
}
