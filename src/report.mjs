import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { compareText } from './load.mjs';
import { compareReports } from './compare.mjs';
import { weights } from './metrics.mjs';
import { redactPaths } from './refs.mjs';

const grades = ['A', 'B', 'C', 'D'];
const mean = values => values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)) : 0;
const percent = value => `${(value * 100).toFixed(1)}%`;
const pick = ({ name, total }) => ({ name, total });

const rank = (skills, direction) => [...skills].sort((left, right) => direction * (left.total - right.total) || compareText(left.dir, right.dir));

export function makeReport(skills, categories, date, trials, hardTrials, baseline) {
  const counts = { skills: skills.length, categories: categories.length, gradeA: 0, gradeB: 0, gradeC: 0, gradeD: 0 };
  const names = new Map();
  for (const skill of skills) names.set(skill.name, (names.get(skill.name) ?? 0) + 1);
  const rows = skills.map(skill => {
    counts[`grade${skill.grade}`] += 1;
    // 召回以技能名为键，重名时无法把结果可靠归给某一个目录。
    const trial = names.get(skill.name) === 1 ? trials?.byName.get(redactPaths(skill.name)) : undefined;
    const trialHard = names.get(skill.name) === 1 ? hardTrials?.byName.get(redactPaths(skill.name)) : undefined;
    return { ...skill, name: redactPaths(skill.name), folder: redactPaths(skill.folder), category: redactPaths(skill.category),
      dir: redactPaths(skill.dir), ...(trial ? { trial } : {}), ...(trialHard ? { trialHard } : {}) };
  });
  const asc = rank(rows, 1);
  const middle = Math.floor(rows.length / 2);
  const median = rows.length % 2 ? asc[middle].total : rows.length ? mean([asc[middle - 1].total, asc[middle].total]) : 0;
  const report = { schema: 'skill-value-1', tool: 'skill-value-eval', version: '1.1.0', generatedAt: new Date().toISOString(), date, root: '.', counts, weights,
    summary: { average: mean(rows.map(skill => skill.total)), median, top: rank(rows, -1).slice(0, 20).map(pick), bottom: asc.slice(0, 20).map(pick),
      categories: categories.map(category => {
        const totals = skills.filter(skill => skill.category === category).map(skill => skill.total);
        return { category: redactPaths(category), skills: totals.length, average: mean(totals) };
      }) }, skills: rows, trials: trials ? { ...trials.summary, ...(hardTrials ? { hard: hardTrials.summary } : {}) } : hardTrials?.summary ?? null };
  if (baseline) report.compare = compareReports(report, baseline);
  return report;
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, symbol => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[symbol]);
const escapeMd = value => escapeHtml(value).replace(/[\\|`*_[\]]/g, symbol => `\\${symbol}`).replace(/\r?\n/g, ' ');

function issuesFor(report) {
  const counts = new Map();
  for (const skill of report.skills) for (const issue of skill.issues) counts.set(issue, (counts.get(issue) ?? 0) + 1);
  return [...counts].sort((left, right) => right[1] - left[1] || compareText(left[0], right[0]));
}

function markdownTable(headers, rows) {
  return [headers, headers.map(() => '---'), ...rows].map(row => `| ${row.map(escapeMd).join(' | ')} |`).join('\n');
}

function trialSummary(trials) {
  const candidates = trials.mode === 'hard' ? `，每题最多 ${trials.candidates} 个候选` : '';
  const hit3 = trials.hit3 === undefined ? '' : `，hit@3 ${percent(trials.hit3)}`;
  return `样本 ${trials.count}${candidates}，hit@1 ${percent(trials.hit1)}${hit3}，无效率 ${percent(trials.invalid)}，平均耗时 ${trials.avgLatencyMs} ms。`;
}

const trialModes = trials => [trials, trials?.hard].filter(Boolean);
const trialHeading = trial => trial.mode === 'hard' ? '难召回（hard）' : '全目录召回（catalog）';
const trialColumns = ['分类', '样本数', 'hit@1', 'invalid'];
const trialRows = trial => trial.byCategory.map(row => [row.category || '未分类', row.count, percent(row.hit1), percent(row.invalid)]);
function trialCeiling(trial) {
  if (trial.mode !== 'hard') return '';
  const invalid = Math.round(trial.count * trial.invalid);
  const valid = trial.count - invalid;
  if (!valid || Math.round(trial.count * trial.hit1) !== valid) return '';
  return `难召回在有效样本上仍全部命中（${valid}/${valid}）。` +
    (invalid ? `其余 ${invalid} 个样本无效。` : '') +
    '候选集缩小了搜索范围，目标描述改写的请求也可能保留足以定位目标的线索。';
}

const shown = value => value ?? '—';
const signed = value => value > 0 ? `+${value}` : shown(value);
const changeColumns = ['基线', '本次', '变化'];
const changeCells = ({ before, after, delta }) => [shown(before), shown(after), signed(delta)];
const label = row => `${row.name}（${row.dir}）`;

function compareSections(compare) {
  const { average, grades: distribution, categories, top, risers, fallers } = compare;
  const ranking = [
    ...top.entered.map(row => ['进入', label(row), ...changeCells(row)]),
    ...top.left.map(row => ['离开', label(row), ...changeCells(row)]),
    ...top.retained.filter(row => row.delta !== 0).map(row => ['变动', label(row), ...changeCells(row)]),
  ];
  return [
    ['均分与等级分布', ['指标', ...changeColumns], [['均分', ...changeCells(average)],
      ...distribution.map(row => [`${row.grade} 级技能数`, ...changeCells(row)])]],
    ['分类均分变化', ['分类', ...changeColumns], categories.map(row => [row.category, ...changeCells(row)])],
    [`Top ${top.count} 变化`, ['状态', '技能（目录）', '基线名次', '本次名次', '名次差'], ranking],
    ['分数上升最多的 5 个技能', ['技能（目录）', ...changeColumns], risers.map(row => [label(row), ...changeCells(row)])],
    ['分数下降最多的 5 个技能', ['技能（目录）', ...changeColumns], fallers.map(row => [label(row), ...changeCells(row)])],
  ];
}

function markdown(report) {
  const { summary, counts } = report;
  const ranking = direction => markdownTable(['技能', '目录', '等级', '总分'], rank(report.skills, direction).slice(0, 20).map(row => [row.name, row.dir, row.grade, row.total]));
  const gradeRows = grades.map((grade, index) => [grade, ['85–100', '70–84.9', '55–69.9', '0–54.9'][index], counts[`grade${grade}`]]);
  const categoryRows = summary.categories.map(row => [row.category, row.skills, row.average]);
  const trials = trialModes(report.trials).map(trial => [
    `### ${trialHeading(trial)}`, trialSummary(trial), trialCeiling(trial), markdownTable(trialColumns, trialRows(trial)),
  ].filter(Boolean).join('\n\n')).join('\n\n') || '本次只运行静态评测。';
  const compare = report.compare ? '## 基线对比\n\n' + compareSections(report.compare).map(([title, headers, rows]) =>
    `### ${title}\n\n${rows.length ? markdownTable(headers, rows) : '无变化。'}\n\n`).join('') : '';
  return `# 技能价值评测\n\n## 摘要\n\n评测日期 ${report.date}。共 ${counts.skills} 个技能、${counts.categories} 个分类，均分 ${summary.average}，中位数 ${summary.median}。\n\n` +
    `## 等级分布\n\n${markdownTable(['等级', '分数', '技能数'], gradeRows)}\n\n` +
    `## 分类均分\n\n${markdownTable(['分类', '技能数', '均分'], categoryRows)}\n\n` +
    `## Top 20\n\n${ranking(-1)}\n\n## Bottom 20\n\n${ranking(1)}\n\n` +
    `## 最常见问题统计\n\n每条问题关键词按受影响技能数统计。\n\n${markdownTable(['问题', '技能数'], issuesFor(report))}\n\n` +
    `## 召回试验\n\n${trials}\n\n${compare}` +
    `## 方法与边界\n\n按可发现性、文档完整度、可执行性、维护度、独特性加权。语法检查与路径检查反映静态信号，实际技能执行质量需要独立验证。Git 无记录使用中性时效分，Python 不可用时对应文件记为跳过。逐技能的得分、检查计数与扣分证据在 \`report.json\` 的 \`skills\` 数组里；本文件只保留汇总与榜单，避免在仓库里重复一份大文件。\n`;
}

function htmlTable(headers, rows) {
  return `<div class="table"><table><thead><tr>${headers.map(head => `<th scope="col">${escapeHtml(head)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map(row => `<tr>${row.map((value, index) => index === 0 ? `<th scope="row">${escapeHtml(value)}</th>` : `<td>${escapeHtml(value)}</td>`).join('')}</tr>`).join('') +
    '</tbody></table></div>';
}

function distribution(skills) {
  const bins = Array(10).fill(0);
  for (const skill of skills) bins[Math.min(9, Math.floor(skill.total / 10))] += 1;
  const max = Math.max(1, ...bins);
  const bars = bins.map((count, index) => {
    const x = 12 + index * 58;
    const height = count / max * 85;
    const y = 110 - height;
    return `<g><title>${index * 10} 至 ${index === 9 ? '100' : `小于 ${(index + 1) * 10}`} 分，${count} 个技能</title>` +
      `<rect x="${x}" y="${y}" width="36" height="${height}" rx="3"/>` +
      `<text x="${x + 18}" y="${y - 6}">${count}</text><text class="ticks" x="${x + 18}" y="132">${index * 10}+</text></g>`;
  });
  return `<svg role="img" aria-label="总分分布，每 10 分一档" viewBox="0 0 600 141"><path d="M5 111H595"/>${bars.join('')}</svg>`;
}

function html(report) {
  const { summary, counts } = report;
  const ranking = direction => htmlTable(['技能', '目录', '等级', '总分'], rank(report.skills, direction).slice(0, 20).map(row => [row.name, row.dir, row.grade, row.total]));
  const trials = trialModes(report.trials).map(trial => {
    const ceiling = trialCeiling(trial);
    return `<article><h3>${trialHeading(trial)}</h3><p>${escapeHtml(trialSummary(trial))}</p>` +
      `${ceiling ? `<p>${escapeHtml(ceiling)}</p>` : ''}${htmlTable(trialColumns, trialRows(trial))}</article>`;
  }).join('') || '<p>本次只运行静态评测。</p>';
  const compare = report.compare ? '<section id="baseline" aria-labelledby="baseline-title"><h2 id="baseline-title">基线对比</h2>' +
    compareSections(report.compare).map(([title, headers, rows]) =>
      `<article><h3>${escapeHtml(title)}</h3>${rows.length ? htmlTable(headers, rows) : '<p>无变化。</p>'}</article>`).join('') + '</section>' : '';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>技能价值评测</title>
<style>
:root{color-scheme:light;--ink:#152925;--quiet:#536862;--line:#d6e1da;--paper:#f6f8f4;--accent:#137864}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:1200px;margin:auto;padding:56px clamp(16px,5vw,56px)}header{border-bottom:1px solid var(--line);padding-bottom:24px}
h1,h2,p,dl{margin:0}h1{font-size:clamp(2rem,6vw,3.4rem);line-height:1.1;letter-spacing:-.04em}h2{font-size:1.25rem;margin-bottom:14px}
header p,footer,.ticks{color:var(--quiet)}header p{margin-top:12px}section{margin-top:34px}
.overview{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,4fr);gap:20px}.overview article{padding:20px;border:1px solid var(--line);background:white;border-radius:8px}
dl{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}dl div{border-top:1px solid var(--line);padding-top:8px}dt{color:var(--quiet)}dd{margin:2px 0 0;font-weight:700;font-size:1.35rem;font-variant-numeric:tabular-nums}
svg{display:block;width:100%;height:auto}svg rect{fill:var(--accent)}svg path{fill:none;stroke:var(--line)}svg text{text-anchor:middle;fill:var(--ink);font:600 12px system-ui,sans-serif}.ticks{fill:var(--quiet);font-weight:400}
.grades{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.grades span{border:1px solid var(--line);border-radius:4px;padding:3px 10px;font-variant-numeric:tabular-nums}
.ranking{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}.table{overflow-x:auto;border-top:1px solid var(--line)}
table{border-collapse:collapse;width:100%;text-align:left;font-variant-numeric:tabular-nums}th,td{padding:8px 10px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}thead th{font-weight:600;color:var(--quiet)}th[scope=row]{font-weight:600}
.ranking :is(th,td):nth-last-child(-n+2){white-space:nowrap;text-align:right}
footer{margin-top:34px;border-top:1px solid var(--line);padding-top:14px}.trial{padding:14px 0;border-top:1px solid var(--line)}
.trial p{margin-bottom:10px}#baseline{border-top:1px solid var(--line);padding-top:14px}
@media(max-width:850px){.ranking{display:block}.overview{grid-template-columns:1fr}}@media(max-width:480px){main{padding-top:32px}th,td{padding:6px}table{font-size:.83rem}}
</style></head><body><main>
<header><h1>技能价值评测</h1><p>评测日期 <time datetime="${report.date}">${report.date}</time></p></header>
<section class="overview" aria-label="评测概览"><article><h2>总分分布</h2>${distribution(report.skills)}<div class="grades">${grades.map(grade => `<span>${grade} 级 · ${counts[`grade${grade}`]}</span>`).join('')}</div></article>
<article><h2>摘要</h2><dl><div><dt>技能</dt><dd>${counts.skills}</dd></div><div><dt>分类</dt><dd>${counts.categories}</dd></div><div><dt>均分</dt><dd>${summary.average}</dd></div><div><dt>中位数</dt><dd>${summary.median}</dd></div></dl></article></section>
<section><h2>分类均分</h2>${htmlTable(['分类', '技能数', '均分'], summary.categories.map(row => [row.category, row.skills, row.average]))}</section>
<div class="ranking"><section><h2>Top 20</h2>${ranking(-1)}</section><section><h2>Bottom 20</h2>${ranking(1)}</section></div>
<section class="trial"><h2>召回试验</h2>${trials}</section>
${compare}
<footer>静态指标反映文档、脚本和维护信号。逐项证据见 report.json。</footer>
</main></body></html>\n`;
}

export function writeJson(file, value) {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  writeFile(file, json);
  return json;
}

function writeFile(file, content) {
  const directory = path.dirname(file);
  mkdirSync(directory, { recursive: true });
  const temp = path.join(directory, '.skill-value-' + randomUUID() + '.tmp');
  // Atomic replacement also prevents truncation through a hard link to an input.
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function writeReport(report, directory, site) {
  const json = writeJson(path.join(directory, 'report.json'), report);
  writeFile(path.join(directory, 'REPORT.md'), markdown(report));
  if (site) writeFile(site, html(report));
  return json;
}
