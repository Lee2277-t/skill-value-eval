# 召回试验

试验衡量模型能否仅凭技能名称、描述和一句用户请求，找回生成这句请求时使用的技能。它记录目录检索信号。技能实际执行的正确性需通过独立任务验证。

## 采样与提示

1. 按分类分组，用 `--seed` 初始化 mulberry32 随机数生成器，打乱后优先给每个分类抽取一项，再补足 `--sample`。样本数小于分类数时，只能覆盖所选分类。默认样本数为 18，默认种子为 1。
2. 对每个样本生成任务描述。提示文件是 UTF-8 JSON，含 `phase: "paraphrase"`、`instructions` 和 `skill` 对象。`skill` 提供 `name`、`description` 和 `whenNotToUse`。要求输出一句 20–80 个 Unicode 字符的真实用户请求，避免照抄 description 原句。可回复纯文本或 `{"task":"用户请求"}`。
3. 进行召回。两档的提示都含 `phase: "recall"`、`instructions`、`task`，另附相应的技能目录或候选集。目标名称、分类与相似度分数均不作为单独的提示字段。

每步调用同一外部命令一次，每次默认最多 120 秒，可用 `--timeout` 设为其他秒数并支持小数。结果解析优先接受 JSON，也接受 Markdown 围栏包裹的文本及 OpenCode 的逐行文本事件。后者将 `type` 为 `text` 的 `part.text` 按出现顺序拼接。

## 难度档位与候选集

| 档位 | 模型看到的技能 | 回复格式 |
| --- | --- | --- |
| `--mode catalog`（默认） | 完整 `catalog`，每项为 `name — description` | `{"picks":["name1","name2","name3"]}`，按相关性排序，最多三个 |
| `--mode hard` | `candidates` 数组，每项只含 `name` 和 `description` | `{"pick":"name"}`，单选，精确匹配名称 |

hard 用 [独特性评分中的字符 trigram Jaccard](rubric.md#独特性15) 比较索引描述。先按相似度从目标所在分类挑干扰项，分类不足时从其他分类按同样方法补足。相似度相同按相对目录排序。每个名称只占一席，目标始终入选。`--candidates`（别名 `--hard-candidates`）默认 8，包含目标。库中不同名称少于配置值时使用所有可用名称；少于两个不同名称时不会启动 hard 试验。每题用 `seed + 样本位置`（位置从 0 开始，按 32 位无符号整数取值）打乱候选顺序，避免固定选项位置透露答案。

## 为什么这样计分

catalog 衡量完整目录中的排序能力。hard 让模型在相近描述间做一次决策，只给选中目标的回复记一分。合法地选到干扰项记未命中。格式或候选名错误同时记无效和未命中。两档都用全部样本作分母，独立报告无效率，便于区分模型选错和试验调用失败。由于 hard 也缩小了搜索范围，实际命中率可能升高或持平。

| 字段 | 定义 |
| --- | --- |
| `hit1` | catalog 的首选或 hard 唯一有效选择精确等于目标名称。 |
| `hit3` | 仅 catalog，前三个名称中有一个精确等于目标。 |
| `invalid` | 外部命令失败、输出格式不符、出现目录或候选集以外名称时标记。catalog 还检查重复候选，保留既有名次判分，无效位置仍占原名次，其他位置仍可命中。 |
| `distractors` | 仅 hard，记录每个干扰项的 `name` 和 `similarity`，取值 0 到 1。 |
| `latencyMs` | 样本的两步用时合计，单位为毫秒。失败样本保存截至失败的用时。 |
| `error` | 失败时保存原因，供定位命令、超时和解析问题。 |

## 试验文件与报告

`summary.count` 是实际样本数，`summary.avgLatencyMs` 是全样本平均耗时。试验输出的 `schema` 为 `skill-value-trials-2`，包含模型标识、种子、脱敏后的命令模板、明细和摘要。`mode` 标识档位。`candidates` 在 catalog 中是全目录大小，在 hard 中是配置的候选数上限。`byCategory` 包含每个已抽样分类的 `count`、`hit1`、`invalid`。

`eval --trials report/trials.json --trials-hard report/trials-hard.json` 在 `report.trials` 保留 catalog 摘要，把 hard 摘要放在 `report.trials.hard`。只提供一种结果时，摘要直接保存在 `report.trials`。v2 摘要必须与逐行结果一致，不一致时拒绝混合为报告。逐技能结果在 `skills[].trial` 和 `skills[].trialHard`，仅附加到名称唯一的技能。`eval` 也读取 `skill-value-trials-1`，用当前索引中可唯一匹配的名称恢复分类，其余标为未知分类，候选数为 `null`。

`eval --baseline <旧 report.json>` 按相对目录匹配已有技能，以本次减基线计算分差。分类只出现在一侧时，缺少的均分及差值为 `null`。Top 20 用同样的分数及相对目录排序，记录进入、离开及保留技能的名次。分数升降榜各列最多 5 项。试验数据独立于静态评分。

## 运行示例

默认命令使用 OpenCode `opencode run --auto --format json -m opencode-go/deepseek-v4-pro --file "{promptFile}" "{message}"`。配置该模型后，以下命令用默认模板发起试验。

```powershell
node bin/skill-value.mjs trials --root ./skills --index ./index.json --sample 18 --seed 1 --out report/trials.json --date 2026-12-09
node bin/skill-value.mjs trials --root ./skills --index ./index.json --mode hard --candidates 8 --out report/trials-hard.json --date 2026-12-09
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

复跑时固定输入技能库快照和索引、样本数、种子、评测日期、外部命令及模型版本。种子固定抽样和 hard 候选顺序。模型回复和耗时还受解码参数、服务及负载影响。两档各自生成请求，同一模型先写请求再检索时，措辞可能偏向模型熟悉的表达。字符 trigram 衡量字面重合，语义相近的技能也可能得低相似度。默认 18 个样本中，一次命中约对应 5.6 个百分点，许多分类仅有一个样本。固定 `--date`、静态输入、基线和试验文件后，重复运行 `eval` 的内容除 `generatedAt` 外一致。
