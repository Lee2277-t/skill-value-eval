#!/usr/bin/env node
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inside, loadSkills } from '../src/load.mjs';
import { evaluate } from '../src/metrics.mjs';
import { makeReport, writeJson, writeReport } from '../src/report.mjs';
import { loadTrials, runTrials } from '../src/trials.mjs';
import { redactPaths } from '../src/refs.mjs';

const usage = `用法
  skill-value eval --root <技能根> --index <索引> [--out <目录>] [--site <HTML>] [--trials <JSON>] [--date YYYY-MM-DD] [--json]
  skill-value trials --root <技能根> --index <索引> --out <JSON> [--sample 18] [--seed 1] [--agent-cmd <模板>] [--timeout 120] [--date YYYY-MM-DD]`;

function parse(argv) {
  const [command, ...args] = argv;
  if (command === '--help' || ((command === 'eval' || command === 'trials') && args.length === 1 && args[0] === '--help')) return { help: true };
  if (command !== 'eval' && command !== 'trials') throw new Error('需要 eval 或 trials 子命令');
  const keys = ['root', 'index', 'out', 'date', ...(command === 'eval' ? ['site', 'trials'] : ['sample', 'seed', 'agent-cmd', 'timeout'])];
  const options = Object.fromEntries(keys.map(key => [key, { type: 'string' }]));
  if (command === 'eval') options.json = { type: 'boolean' };
  const { values } = parseArgs({ args, options, strict: true, allowPositionals: false });
  if (Object.values(values).includes('')) throw new Error('参数值不能为空');
  if (!values.root || !values.index) throw new Error('必须指定 --root 和 --index');
  const date = values.date ?? new Date().toISOString().slice(0, 10);
  const start = Date.parse(date);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== date) {
    throw new Error('--date 必须是有效的 YYYY-MM-DD 日期');
  }
  if (command === 'eval') return { command, ...values, date, out: values.out ?? 'report' };
  if (!values.out) throw new Error('trials 必须指定 --out');
  const sample = Number(values.sample ?? 18);
  const seed = Number(values.seed ?? 1);
  const timeout = Number(values.timeout ?? 120) * 1000;
  if (!Number.isSafeInteger(sample) || sample < 1) throw new Error('--sample 必须是正整数');
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) throw new Error('--seed 必须是 32 位无符号整数');
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > 2_147_483_647) throw new Error('--timeout 必须是可用的超时秒数，最小 0.001');
  if (values['agent-cmd'] && !values['agent-cmd'].trim()) throw new Error('--agent-cmd 不能为空');
  return { command, ...values, date, sample, seed, timeout, agentCmd: values['agent-cmd'] };
}

function resolveOutput(file) {
  try { return realpathSync(file); }
  catch (error) {
    if (error.code !== 'ENOENT' || lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw error;
    return path.join(resolveOutput(path.dirname(file)), path.basename(file));
  }
}

function validateOutputs(files, root, inputs) {
  const sources = inputs.map(file => realpathSync(file));
  const outputs = [];
  for (const file of files) {
    const output = resolveOutput(path.resolve(file));
    if (inside(root, output) || sources.some(source => inside(source, output)) ||
        outputs.some(other => inside(other, output) || inside(output, other))) {
      throw new Error('输出路径不能覆盖输入、位于技能库内或与另一输出冲突');
    }
    outputs.push(output);
  }
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.help) {
    console.log(usage);
    return;
  }
  const library = loadSkills(options.root, options.index);
  if (options.command === 'eval') {
    const { date, out, site } = options;
    const trial = options.trials ? loadTrials(options.trials) : undefined;
    validateOutputs([path.join(out, 'report.json'), path.join(out, 'REPORT.md'), ...(site ? [site] : [])], library.root,
      [options.index, ...(options.trials ? [options.trials] : [])]);
    const tempRoot = path.resolve(out);
    mkdirSync(tempRoot, { recursive: true });
    const rows = evaluate(library, date, tempRoot);
    const report = makeReport(rows, library.categories, date, trial);
    const json = writeReport(report, out, site);
    if (options.json) process.stdout.write(json);
    else console.log(`评测完成，${report.counts.skills} 个技能，均分 ${report.summary.average}。`);
  } else {
    validateOutputs([options.out], library.root, [options.index]);
    const tempRoot = path.dirname(path.resolve(options.out));
    mkdirSync(tempRoot, { recursive: true });
    const report = await runTrials(library, { ...options, tempRoot });
    writeJson(options.out, report);
    console.log(`召回试验结束，${report.summary.count} 个样本。`);
  }
}

try { await main(); }
catch (error) {
  console.error(`错误：${redactPaths(error.message)}\n${usage}`);
  process.exitCode = 2;
}
