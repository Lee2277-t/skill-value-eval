import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

export function checkScripts(directory, files, { runner = spawnSync, tempRoot = process.cwd() } = {}) {
  const result = { total: 0, passed: 0, failed: 0, skipped: 0, details: [] };
  let pythonCache;
  let pythonUnavailable = false;
  const supported = new Set(['.js', '.mjs', '.cjs', '.py']);
  try {
    for (const file of files) {
      const extension = path.extname(file.path).toLowerCase();
      let status = 'skipped';
      let reason = '后缀无语法检查器';
      if (supported.has(extension)) {
        const absolute = path.join(directory, file.path);
        const python = extension === '.py';
        let checked;
        if (python && !pythonUnavailable) {
          // py_compile 会写缓存。重定向到独立目录，可以给只读输入做语法检查。
          pythonCache ??= mkdtempSync(path.join(tempRoot, '.skill-value-py-'));
          checked = runner('python', ['-m', 'py_compile', absolute], {
            encoding: 'utf8', windowsHide: true, timeout: 30_000,
            env: { ...process.env, PYTHONPYCACHEPREFIX: pythonCache, PYTHONSAFEPATH: '1' },
          });
          pythonUnavailable = checked.error?.code === 'ENOENT' || (checked.status === 9009 && !checked.stdout);
        } else if (!python) {
          checked = runner(process.execPath, ['--check', absolute], {
            encoding: 'utf8', windowsHide: true, timeout: 30_000,
            env: { ...process.env, NODE_OPTIONS: '' },
          });
        }
        if (python && pythonUnavailable) {
          reason = 'Python 不可用';
        } else if (checked.status === 0) {
          status = 'passed';
          reason = '语法通过';
        } else {
          status = 'failed';
          reason = checked.error?.code === 'ETIMEDOUT' ? '语法检查超时' : '语法检查失败';
          // 诊断原文可含绝对路径和源代码，只保留安全的错误类型和行号。
          const diagnostic = String(checked.stderr ?? '');
          const type = /\b(?:SyntaxError|IndentationError|TabError)\b/.exec(diagnostic)?.[0];
          const line = /, line (\d+)/u.exec(diagnostic)?.[1] ?? /:(\d+)\r?\n/u.exec(diagnostic)?.[1];
          if (type) reason += ` (${type}${line ? `，第 ${line} 行` : ''})`;
        }
      }
      result.total += 1;
      result[status] += 1;
      result.details.push({ path: file.path, status, reason });
    }
    return result;
  } finally {
    if (pythonCache) rmSync(pythonCache, { recursive: true, force: true });
  }
}
