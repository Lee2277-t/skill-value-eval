# 召回试验

试验衡量模型能否仅凭技能名称、描述和一句用户请求，找回生成这句请求时使用的技能。它记录目录检索信号。技能实际执行的正确性需通过独立任务验证。

## 采样与提示

1. 按分类分组，用 `--seed` 初始化 mulberry32 随机数生成器，打乱后优先给每个分类抽取一项，再补足 `--sample`。样本数小于分类数时，只能覆盖所选分类。默认样本数为 18，默认种子为 1。
2. 对每个样本生成任务描述。提示文件是 UTF-8 JSON，含 `phase: "paraphrase"`、`instructions` 和 `skill` 对象。`skill` 提供 `name`、`description` 和 `whenNotToUse`。要求输出一句 20–80 个 Unicode 字符的真实用户请求，避免照抄 description 原句。可回复纯文本或 `{"task":"用户请求"}`。
3. 进行召回。提示含 `phase: "recall"`、`instructions`、`task`，以及完整的 `catalog` 数组。目录每项形如 `name — description`。要求输出 `{"picks":["name1","name2","name3"]}`。

每步调用同一外部命令一次，每次默认最多 120 秒，可用 `--timeout` 设为其他秒数并支持小数。结果解析优先接受 JSON，也接受 Markdown 围栏包裹的文本及 OpenCode 的逐行文本事件。后者将 `type` 为 `text` 的 `part.text` 按出现顺序拼接。

## 判分与合并

| 字段 | 定义 |
| --- | --- |
| `hit1` | 第一个候选名称精确等于目标技能名称。 |
| `hit3` | 前三个候选中有名称精确等于目标技能名称。 |
| `invalid` | 外部命令失败、输出格式不符、出现目录外名称或重复候选时标记。名称匹配区分大小写。无效位置仍占原有名次，其他位置仍可能命中。 |
| `latencyMs` | 样本的两步用时合计，单位为毫秒。失败样本保存截至失败的用时。 |
| `error` | 失败时保存原因，供定位命令、超时和解析问题。 |

`summary.count` 是实际试验样本数，`summary.hit1`、`summary.hit3`、`summary.invalid` 以全部样本为分母。`summary.avgLatencyMs` 是全样本平均耗时。单次调用失败会计入样本结果，后续样本继续执行。输出结构的 `schema` 为 `skill-value-trials-1`，包含模型标识、种子、样本数、命令模板、明细和摘要。

使用 `eval --trials report/trials.json` 时，摘要写入 `report.trials`，匹配到的技能写入 `trial.hit1` 和 `trial.hit3`。报告保留静态等级和独立的试验结果。

全目录按技能名称匹配召回项。目录中的重名会造成目标歧义，合并时仅为名称唯一的技能附加逐技能结果。

## 运行示例

默认命令使用 OpenCode `opencode run --auto --format json -m opencode-go/deepseek-v4-pro --file "{promptFile}" "{message}"`。配置该模型后，以下命令用默认模板发起试验。

```powershell
node bin/skill-value.mjs trials --root ./skills --index ./index.json --sample 18 --seed 1 --out report/trials.json --date 2026-12-09
```

要使用本机模型，可编写一个 Node 包装器，从提示文件读取文本并写给已经下载的 Ollama 模型。此示例假定本机的 Ollama 服务已启动，`qwen2.5:7b` 已安装。将其保存为 `local-agent.mjs`，并按实际模型名称调整参数。

```js
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const prompt = readFileSync(process.argv[2], 'utf8');
const result = spawnSync('ollama', ['run', 'qwen2.5:7b'], {
  input: prompt,
  encoding: 'utf8',
});
process.stdout.write(result.stdout ?? '');
process.stderr.write(result.stderr ?? result.error?.message ?? '');
process.exitCode = result.status ?? 1;
```

```powershell
node bin/skill-value.mjs trials --root ./skills --index ./index.json --sample 18 --seed 1 --timeout 120 --agent-cmd 'node ./local-agent.mjs "{promptFile}"' --out report/trials.json --date 2026-12-09
```

`{promptFile}` 表示本次调用的临时提示文件。只有 `{message}` 时，该占位符是完整提示。两个占位符同时存在时，`{message}` 是简短指令，引导模型读取提示文件。两个占位符均省略时，完整提示作为最后一个参数追加到命令。完整目录较长，优先使用 `{promptFile}`，可避免操作系统的命令行长度限制。模板会交给系统 shell 执行，使用自己已审阅的命令。

## 复跑与解释

复跑时固定输入技能库快照和索引、样本数、种子、评测日期、外部命令及模型版本。种子只决定采样。模型回复和耗时还受解码参数、模型服务、硬件及负载影响。同一模型先写请求再检索时，生成措辞可能偏向该模型熟悉的表达。默认 18 个样本中，一次命中约对应 5.6 个百分点，且每个分类样本有限。比较试验时保留明细并结合样本量解释差异。仓库验收使用离线 stub，真实模型结果由另一次明确发起的试验产生。
