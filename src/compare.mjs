import { compareText, readJson } from './load.mjs';
import { redactPaths } from './refs.mjs';

const grades = ['A', 'B', 'C', 'D'];
const score = value => Number.isFinite(value) && value >= 0 && value <= 100;
const validRows = (rows, key, value) => Array.isArray(rows) &&
  rows.every(row => typeof row?.[key] === 'string' && value(row)) && new Set(rows.map(row => row[key])).size === rows.length;

export function loadBaseline(file) {
  let report;
  try { report = readJson(file); }
  catch { throw new Error('无法读取 --baseline，请检查路径和 UTF-8 JSON 格式'); }
  if (report?.schema !== 'skill-value-1' || !score(report.summary?.average) ||
      !grades.every(grade => Number.isSafeInteger(report.counts?.[`grade${grade}`]) && report.counts[`grade${grade}`] >= 0) ||
      !validRows(report.summary.categories, 'category', row => score(row.average)) ||
      !validRows(report.skills, 'dir', row => typeof row.name === 'string' && score(row.total))) {
    throw new Error('--baseline 需要含评分、分类和技能明细的 skill-value-1 report.json，请选择 eval 的旧报告');
  }
  return report;
}

const change = (before, after) => ({ before, after, delta: before === null || after === null ? null : Number((after - before).toFixed(1)) });
const identity = ({ name, dir }) => ({ name: redactPaths(name), dir: redactPaths(dir) });
const top = (skills, count) => new Map([...skills]
  .sort((a, b) => b.total - a.total || compareText(a.dir, b.dir)).slice(0, count)
  .map((skill, index) => [skill.dir, { skill, rank: index + 1 }]));

export function compareReports(current, baseline, topN = 20) {
  const categoryAverages = report => new Map(report.summary.categories.map(row => [row.category, row.average]));
  const beforeCategories = categoryAverages(baseline);
  const afterCategories = categoryAverages(current);
  const categories = [...new Set([...beforeCategories.keys(), ...afterCategories.keys()])].sort(compareText)
    .map(category => ({ category: redactPaths(category), ...change(beforeCategories.get(category) ?? null, afterCategories.get(category) ?? null) }));

  // 目录是报告里的稳定身份。重名技能可以各自比较，新增或移除无法计算分差。
  const previous = new Map(baseline.skills.map(skill => [skill.dir, skill]));
  const changes = current.skills.filter(skill => previous.has(skill.dir))
    .map(skill => ({ ...identity(skill), ...change(previous.get(skill.dir).total, skill.total) }));
  const largest = direction => changes.filter(row => direction * row.delta > 0)
    .sort((a, b) => direction * (b.delta - a.delta) || compareText(a.dir, b.dir)).slice(0, 5);

  const beforeTop = top(baseline.skills, topN);
  const afterTop = top(current.skills, topN);
  const ranks = { count: topN, entered: [], left: [], retained: [] };
  for (const [dir, { skill, rank }] of afterTop) {
    const before = beforeTop.get(dir)?.rank ?? null;
    ranks[before === null ? 'entered' : 'retained'].push({ ...identity(skill), ...change(before, rank) });
  }
  for (const [dir, { skill, rank }] of beforeTop) {
    if (!afterTop.has(dir)) ranks.left.push({ ...identity(skill), ...change(rank, null) });
  }

  return {
    average: change(baseline.summary.average, current.summary.average),
    grades: grades.map(grade => ({ grade, ...change(baseline.counts[`grade${grade}`], current.counts[`grade${grade}`]) })),
    categories, top: ranks, risers: largest(1), fallers: largest(-1),
  };
}
