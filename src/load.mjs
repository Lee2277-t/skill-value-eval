import { readFileSync, realpathSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const compareText = (left, right) => left < right ? -1 : Number(left > right);

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function unquote(value) {
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value.replace(/\s+#.*$/, '');
}

export function parseSkill(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const attributes = Object.create(null);
  const close = lines[0].trim() === '---' ? lines.findIndex((line, i) => i > 0 && /^---\s*$/.test(line)) : -1;
  if (close === -1) return { attributes, body: lines.join('\n'), hasFrontmatter: false };

  // 只读取评分和试验用到的顶层标量，避免将 frontmatter 当作可执行配置。
  for (let i = 1; i < close; i += 1) {
    const field = /^([\w-]+):\s*(.*)$/.exec(lines[i]);
    if (!field) continue;
    const [, key, initial] = field;
    const continuation = [];
    while (i + 1 < close && /^(?:[ \t]+\S|\s*$)/.test(lines[i + 1])) {
      continuation.push(lines[++i]);
    }
    while (continuation.length && !continuation.at(-1).trim()) continuation.pop();
    if (/^[|>][+-]?(?:\s+#.*)?$/.test(initial)) {
      const indent = Math.min(...continuation.filter(line => line.trim()).map(line => line.search(/\S/)));
      const block = continuation.map(line => line.slice(indent)).join('\n');
      attributes[key] = initial.startsWith('>') ? block.replace(/([^\n])\n(?=[^\n])/g, '$1 ') : block;
    } else {
      attributes[key] = unquote([initial, ...continuation.map(line => line.trim())].join(' ').trim());
    }
  }
  return { attributes, body: lines.slice(close + 1).join('\n'), hasFrontmatter: true };
}

export function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function collectFiles(directory, prefix = '') {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (['.git', 'node_modules'].includes(entry.name.toLowerCase())) continue;
    const absolute = path.join(directory, entry.name);
    const localPath = prefix + entry.name;
    if (entry.isDirectory()) {
      files.push(...collectFiles(absolute, `${localPath}/`));
    } else if (entry.isFile()) {
      files.push({ path: localPath, size: statSync(absolute).size });
    }
  }
  return files.sort((left, right) => compareText(left.path, right.path));
}

function readSkill(directory) {
  try {
    const source = realpathSync(path.join(directory, 'SKILL.md'));
    if (inside(directory, source) && statSync(source).isFile()) return readFileSync(source, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  return null;
}

export function loadSkills(root, indexPath) {
  let library;
  let index;
  try {
    library = realpathSync(root);
    if (!statSync(library).isDirectory()) throw new Error();
  } catch {
    throw new Error('技能根目录不存在或无法读取');
  }
  try {
    index = readJson(indexPath);
  } catch (error) {
    throw new Error(error instanceof SyntaxError ? '索引 JSON 无效' : '索引文件不存在或无法读取');
  }
  if (!Array.isArray(index?.skills)) throw new Error('索引缺少 skills 数组');

  const seen = new Set();
  const skills = index.skills.map((entry, i) => {
    const fields = ['name', 'folder', 'category', 'dir', 'description'];
    for (const field of fields) {
      if (typeof entry?.[field] !== 'string') throw new Error(`索引第 ${i + 1} 项缺少字符串字段 ${field}`);
    }
    const { name, folder, category, description } = entry;
    const relative = entry.dir.replaceAll('\\', '/');
    const dir = path.posix.normalize(relative).replace(/\/$/, '');
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    const directory = path.resolve(library, dir);
    if (!relative || /^[A-Za-z]:/.test(relative) || path.posix.isAbsolute(relative) || !inside(library, directory) || seen.has(key)) {
      throw new Error(`索引第 ${i + 1} 项的 dir 越界或重复`);
    }
    seen.add(key);
    let actualDirectory;
    try {
      actualDirectory = realpathSync(directory);
      if (!inside(library, actualDirectory) || !statSync(actualDirectory).isDirectory()) {
        throw new Error(`索引第 ${i + 1} 项的 dir 不是根目录内的技能目录`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    const source = actualDirectory ? readSkill(actualDirectory) : null;
    return { name, folder, category: category.trim(), dir, description, directory: actualDirectory ?? directory,
      source, ...parseSkill(source ?? ''), files: actualDirectory ? collectFiles(actualDirectory) : [] };
  });
  skills.sort((left, right) => compareText(left.dir, right.dir));
  const categories = [...new Set(skills.map(skill => skill.category).filter(Boolean))].sort(compareText);
  return { root: library, skills, categories };
}
