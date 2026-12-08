import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { compareText, inside } from './load.mjs';

// 在匹配路径前保留 URL 原样，避免把链接的路径部分误判成技能文件。
const absolutePattern = /(?:file:\/{2,3}|(?<![A-Za-z0-9_-])[A-Za-z]:[\\/]|\\\\|\/\/(?=[^\s/]+\/))(?!\/)[^\r\n`"'<>|]+|(?<=[\s("'`]|^)\/(?![/*])(?:[^\s\\`"'<>|/]+\/)*[^\s\\`"'<>|/]+/giu;
const urls = /(?:https?|ftp):\/\/[^\s<>()"'`]+/giu;
const localStart = /^(?:\$SKILL_DIR\/|\$\{SKILL_DIR\}\/|<SKILL_DIR>\/)?(?:scripts\/|references\/|assets\/|\.\/)/u;
const filesystemRoot = /^\/(?:Applications|Library|System|Users|Volumes|bin|boot|dev|etc|home|lib(?:32|64)?|media|mnt|opt|private|proc|root|run|sbin|srv|sys|tmp|usr|var|workspace)(?:\/|$)/iu;

export function localPaths(text) {
  const candidates = text.replace(urls, '').match(absolutePattern) ?? [];
  // POSIX 路径与站点路由、斜杠命令字面相同，只给常见本机根目录扣分。
  return [...new Set(candidates.filter(value => !value.startsWith('/') || value.startsWith('//') || filesystemRoot.test(value)))];
}

export function redactPaths(text) {
  // URL 中的盘符或斜杠可能属于公开地址，保留网络地址本身。
  return text.split(new RegExp(`(${urls.source})`, 'giu'))
    .map((part, index) => index % 2 ? part : part.replace(absolutePattern, '[本机路径已隐藏]')).join('');
}

export function extractRefs(text) {
  const refs = new Set();
  const add = (token) => {
    if (!localStart.test(token)) return;
    const reference = token.replace(/^(?:\$SKILL_DIR\/|\$\{SKILL_DIR\}\/|<SKILL_DIR>\/)/u, '')
      .split(/[?#]/u, 1)[0].replace(/[.,:;!?，。；：、！？）]+$/u, '');
    if (!reference || /[*?<>$%{}\[\]]/.test(reference)) return;
    if (!/[^/]$/u.test(reference) && !/[\w\p{L}]\/$/u.test(reference)) return;
    const normalized = path.posix.normalize(reference);
    if (normalized !== './' && normalized !== '.') refs.add(normalized);
  };
  // 命令示例可能包含工作目录、生成目标或远端位置，只有独立路径才作为引用检查。
  const command = /^(?:[$>]\s+)?(?:[\w.-]+\s+--?[\w-]+|(?:node|python[\d.]*|npm|npx|pip[\d.]*|uv|bash|sh|pwsh|powershell|git|mkdir|cd|cp|mv|curl|echo|cat)\s+\S)/iu;
  let fence;
  const prose = text.split('\n').map(line => {
    const marks = /^\s*(`{3,}|~{3,})(.*)$/u.exec(line);
    if (marks) {
      if (!fence) fence = marks[1];
      else if (marks[1][0] === fence[0] && marks[1].length >= fence.length && !marks[2].trim()) fence = null;
      return '';
    }
    return fence && command.test(line.trim()) ? '' : line;
  }).join('\n');
  // 优先处理被一对定界符包住的路径，保留这里合法的文件名空格。
  const scoped = prose.replace(urls, ' ').replace(/\]\(\s*<([^>\r\n]+)>\s*\)|`([^`\r\n]+)`|"([^"\r\n]+)"|'([^'\r\n]+)'/gu,
    (match, ...groups) => {
      const token = groups.slice(0, 4).find(Boolean)?.trim();
      if (token && command.test(token)) return ' ';
      if (!token || !localStart.test(token) || /\s(?:--?\w|&&|\|)/u.test(token)) return match;
      add(token);
      return ' ';
    });
  const tokens = /(?:^|[\s\[('"`=（【])((?:\$SKILL_DIR\/|\$\{SKILL_DIR\}\/|<SKILL_DIR>\/)?(?:scripts\/|references\/|assets\/|\.\/)[^\s`"'<>|()[\]{}，。；：、！？]+)(?=$|[\s`"'<>|()[\]{}，。；：、！？])/gmu;
  for (const match of scoped.matchAll(tokens)) add(match[1]);
  return [...refs].sort(compareText);
}

export function checkRefs(directory, text) {
  const refs = extractRefs(text);
  const missing = refs.filter(reference => {
    const target = path.resolve(directory, reference);
    if (!inside(directory, target)) return true;
    try {
      const real = realpathSync(target);
      return !inside(directory, real) || !(statSync(real).isFile() || statSync(real).isDirectory());
    } catch {
      return true;
    }
  });
  return { total: refs.length, missing: missing.length, details: missing };
}
