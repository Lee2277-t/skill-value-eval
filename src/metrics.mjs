import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { inside } from './load.mjs';
import { checkScripts } from './scripts.mjs';
import { checkRefs, localPaths, redactPaths } from './refs.mjs';
import { gitFreshness } from './gitinfo.mjs';
import { uniqueness } from './uniq.mjs';

export const weights = Object.freeze({ discoverability: 25, documentation: 20, executability: 25, maintainability: 15, uniqueness: 15 });

export function calculateTotal(scores) {
  const sum = Object.entries(weights).reduce((total, [metric, weight]) => total + scores[metric] * weight, 0);
  return Math.round(sum / 10) / 10;
}

export function gradeFor(total) {
  if (total >= 85) return 'A';
  if (total >= 70) return 'B';
  if (total >= 55) return 'C';
  return 'D';
}

const rounded = value => Number(value.toFixed(2));
const clamp = value => Math.max(0, Math.min(100, value));

function lengthPoints(length) {
  if (!length) return 0;
  if (length < 20 || length > 900) return 8;
  if (length < 50) return 20;
  if (length < 80) return 30;
  if (length <= 500) return 40;
  if (length <= 600) return 36;
  return 24;
}

function bodyPoints(bytes) {
  if (!bytes) return 0;
  if (bytes < 1536) return bytes < 512 ? 3 : 9;
  if (bytes <= 30 * 1024) return 15;
  return bytes <= 60 * 1024 ? 9 : 3;
}

function discoverability(skill, categories) {
  const { description, attributes, name, folder, category } = skill;
  const length = [...description].length;
  const lengthScore = lengthPoints(length);
  const trigger = /\b(?:use when|when to use|use this|trigger)\b|当[^\r\n。！？]{0,100}时|用于|适用|适合/iu.test(description);
  const exclusion = Boolean(attributes['when-not-to-use']?.trim());
  const nameKey = name.toLowerCase().replace(/\s+/gu, '');
  const folderKey = folder.toLowerCase().replace(/\s+/gu, '');
  const folderKeywords = folder.toLowerCase().match(/[a-z0-9]{3,}|[\p{Script=Han}]{2,}/gu) ?? [];
  const match = nameKey && folderKey && (folderKey.includes(nameKey) || nameKey.includes(folderKey) || folderKeywords.some(keyword => nameKey.includes(keyword)));
  const aligned = match ? 10 : /\p{Script=Han}/u.test(folder) ? 7 : 0;
  const categoryKnown = categories.has(category);
  const paths = localPaths(description).length;
  const email = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(description);
  return {
    score: clamp(lengthScore + 20 * Number(trigger) + 20 * Number(exclusion) + aligned + 10 * Number(categoryKnown) - 15 * Number(paths > 0) - 10 * Number(email)),
    evidence: [
      `描述 ${length} 字符，${lengthScore}/40 分`,
      trigger ? '描述有触发语，20/20 分' : '描述缺少触发语，0/20 分',
      exclusion ? 'frontmatter 有 when-not-to-use，20/20 分' : '缺少 when-not-to-use，0/20 分',
      aligned === 7 ? '中文目录名未直接映射到技能名，7/10 分' : `名称与目录${match ? '匹配' : '不匹配'}，${aligned}/10 分`,
      categoryKnown ? '分类有效，10/10 分' : '分类为空或无效，0/10 分',
      ...(paths ? [`描述含 ${paths} 处本机绝对路径（已隐藏），扣 15 分`] : []),
      ...(email ? ['描述含邮箱（已隐藏），扣 10 分'] : []),
    ],
    issues: [
      ...(lengthScore < 40 ? ['描述长度扣分'] : []), ...(!trigger ? ['描述缺少触发语'] : []),
      ...(!exclusion ? ['缺少 when-not-to-use'] : []), ...(aligned < 10 ? ['名称与目录映射扣分'] : []),
      ...(!categoryKnown ? ['分类为空或无效'] : []), ...(paths ? ['描述含本机绝对路径'] : []), ...(email ? ['描述含邮箱'] : []),
    ],
  };
}

function documentStructure(body) {
  let fence;
  let hasCode = false;
  const headings = [];
  for (const line of body.split('\n')) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (delimiter) {
      const [, marks, info] = delimiter;
      if (!fence) fence = marks;
      else if (marks[0] === fence[0] && marks.length >= fence.length && !info.trim()) {
        fence = null;
        hasCode ||= marks[0] === '`';
      }
      continue;
    }
    if (!fence) {
      const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/u.exec(line);
      if (heading) headings.push({ level: heading[1].length, text: heading[2] });
    }
  }
  return { headings, hasCode };
}

function documentation(skill) {
  const { attributes, body, hasFrontmatter, source, files } = skill;
  const { headings, hasCode } = documentStructure(body);
  const frontmatter = Boolean(hasFrontmatter && attributes.name?.trim() && attributes.description?.trim());
  const exclusionHeading = /何时不用|何时不使用|不适用|不适合|\bwhen not to use\b/iu;
  const usage = headings.some(({ text }) => !exclusionHeading.test(text) && /使用|怎么用|快速开始|\b(?:quick\s+start|usage|examples?|how to use)\b/iu.test(text));
  const exclusion = Boolean(attributes['when-not-to-use']?.trim()) || headings.some(({ text }) => exclusionHeading.test(text));
  const license = Boolean(attributes.license?.trim()) || files.some(file => /^LICENSE(?:\.[^/]+)?$/iu.test(file.path));
  const bytes = Buffer.byteLength(body, 'utf8');
  const lengthScore = bodyPoints(bytes);
  const rules = [
    [frontmatter, 20, 'frontmatter 含 name 和 description', 'frontmatter 缺少 name 或 description'],
    [headings.some(heading => heading.level === 1), 10, '有一级标题', '缺少一级标题'],
    [headings.length >= 3, 15, `正文有 ${headings.length} 个标题`, '正文标题少于三个'],
    [hasCode, 15, '有代码围栏', '缺少代码围栏'],
    [usage, 10, '有使用章节', '缺少使用章节'],
    [exclusion, 10, '有排除场景', '缺少排除场景'],
    [license, 5, '有许可证声明', '缺少许可证声明'],
  ];
  return {
    score: lengthScore + rules.reduce((sum, [ok, value]) => sum + (ok ? value : 0), 0),
    evidence: [...(source === null ? ['缺少 SKILL.md'] : []), ...rules.map(([ok, value, success, failure]) => `${ok ? success : failure}，${ok ? value : 0}/${value} 分`),
      `正文 ${bytes} 字节，${lengthScore}/15 分`],
    issues: [...(source === null ? ['缺少 SKILL.md'] : []), ...rules.filter(([ok]) => !ok).map(rule => rule[3]),
      ...(lengthScore < 15 ? ['正文长度扣分'] : [])],
  };
}

function executability(skill, tempRoot) {
  const { directory, dir, source, files } = skill;
  const text = source ?? '';
  const { details: scriptDetails, ...scripts } = checkScripts(directory, files, { tempRoot });
  const { details: missingRefs, ...refs } = checkRefs(directory, text);
  const locations = text.split('\n').flatMap((line, index) => localPaths(line).map(() => index + 1));
  const scriptCount = scripts.passed + scripts.failed;
  const scriptPoints = scriptCount ? 45 * scripts.passed / scriptCount : 45;
  const refPoints = refs.total ? 35 * (refs.total - refs.missing) / refs.total : 35;
  const pythonSkipped = scriptDetails.some(detail => detail.reason === 'Python 不可用');
  const pathEvidence = locations.map(line => `SKILL.md 第 ${line} 行有本机绝对路径（已隐藏）`);
  return {
    score: scriptPoints + refPoints + (locations.length ? 0 : 20),
    evidence: [`脚本通过 ${scripts.passed}、失败 ${scripts.failed}、跳过 ${scripts.skipped}，${rounded(scriptPoints)}/45 分`,
      ...scriptDetails.filter(detail => detail.status !== 'passed').map(detail => `${detail.status === 'failed' ? '脚本失败' : '跳过'} ${path.posix.join(dir, detail.path)}（${detail.reason}）`),
      `引用存在 ${refs.total - refs.missing}/${refs.total}，${rounded(refPoints)}/35 分`,
      ...missingRefs.map(ref => `缺失引用 ${dir}/${ref}`),
      ...(locations.length ? [...pathEvidence, '本机路径卫生，0/20 分'] : ['未发现本机绝对路径，20/20 分'])],
    issues: [...(scripts.failed ? ['脚本语法检查失败'] : []), ...(pythonSkipped ? ['Python 不可用，语法检查跳过'] : []),
      ...(refs.missing ? ['缺失引用'] : []), ...(locations.length ? ['SKILL.md 含本机绝对路径'] : [])],
    checks: { scripts, refs },
  };
}

function maintainability(root, skill, date, notices) {
  const freshness = gitFreshness(root, skill.dir, date);
  const large = skill.files.filter(file => file.size > 8 * 1024 * 1024);
  const tooMany = skill.files.length > 120;
  const provenance = skill.files.some(file => file.path === '_来源.md' && file.size > 0) &&
    Boolean(readFileSync(path.join(skill.directory, '_来源.md'), 'utf8').trim());
  const attribution = notices.has(skill.dir) || notices.has(skill.folder);
  return {
    score: clamp(freshness.score - 20 * Number(tooMany) - 20 * Number(large.length > 0) + 5 * Number(provenance || attribution)),
    evidence: [freshness.evidence, `目录 ${skill.files.length} 个文件${tooMany ? '，超过 120 个扣 20 分' : ''}`,
      ...large.map(file => `大文件 ${path.posix.join(skill.dir, file.path)}（${file.size} 字节）`),
      ...(large.length ? ['单文件超过 8 MiB，扣 20 分'] : []),
      ...(provenance ? ['非空 _来源.md，出处加 5 分'] : attribution ? ['第三方声明提及目录，出处加 5 分'] : [])],
    issues: [...(freshness.issue ? [freshness.issue] : []), ...(tooMany ? ['目录文件过多'] : []), ...(large.length ? ['单文件超过 8 MiB'] : [])],
  };
}

export function evaluate({ root, skills, categories }, date, tempRoot) {
  const unique = uniqueness(skills);
  const knownCategories = new Set(categories);
  const notices = new Set();
  try {
    const file = realpathSync(path.join(root, 'THIRD_PARTY_NOTICES.md'));
    if (inside(root, file)) {
      const text = readFileSync(file, 'utf8').replaceAll('\\', '/');
      for (const match of text.matchAll(/`([^`\r\n]+)`/gu)) notices.add(match[1]);
      // 目录有上游署名时，索引单独列出的内嵌技能同样属于这个来源。
      const marked = [...notices];
      for (const skill of skills) {
        const literal = skill.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const mention = new RegExp(`(?:^|[\\s(\\[|])${literal}(?=$|[\\s)\\]|。，、])`, 'mu');
        if (mention.test(text) || marked.some(dir => dir.includes('/') && skill.dir.startsWith(`${dir}/`))) notices.add(skill.dir);
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return skills.map(skill => {
    const metrics = {
      discoverability: discoverability(skill, knownCategories), documentation: documentation(skill),
      executability: executability(skill, tempRoot), maintainability: maintainability(root, skill, date, notices),
      uniqueness: unique.get(skill.dir),
    };
    const scores = Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, value.score]));
    const total = calculateTotal(scores);
    const evidence = Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, value.evidence.map(redactPaths)]));
    const { name, folder, category, dir } = skill;
    return { name, folder, category, dir, scores, total, grade: gradeFor(total), evidence,
      issues: [...new Set(Object.values(metrics).flatMap(metric => metric.issues))], checks: metrics.executability.checks };
  });
}
