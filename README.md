# 技能价值评测

**中文** · [English](README.en.md)

`skill-value-eval` 把技能库里可从索引、文档、脚本和 Git 历史核验的信号转成评分和证据。它适合查找失效引用、整理重复技能，以及决定先补哪份文档。使用相同的技能库状态、索引、评测日期和工具环境，可以重现静态评分。

**在线报告：<https://lee2277-t.github.io/skill-value-eval/>** —— 本机技能库的静态仪表盘（GitHub Pages）。

![仪表盘](docs/dashboard.png)

## 本机技能库实测（2026-12-09）

对 `lee2277-t/skill-library` 的 **203 个技能、15 个分类**跑了一次完整评测。其中 179 个是随仓库发布的通用/领域技能，24 个是仅本机保留的项目卡（`14-本机项目/`，已加入 `.gitignore`，不随仓库发布）。

| 指标 | 结果 |
| --- | --- |
| 技能数 / 分类数 | 203 / 15（其中纯技能 179 / 14） |
| 均分 / 中位数 | **88.3 / 89.5**（纯技能 89.7 / 90.0） |
| 最低 / 最高 | 68.8 / 98.2 |
| 等级分布 | A 150 · B 52 · C 1 · D 0 |
| 语法检查 | 4,235 个脚本中 374 个可检查，全部通过。其余后缀没有检查器，记为跳过 |
| 引用完整性 | 475 条相对引用中 28 条缺失 |
| 最常见问题 | 描述相似度扣分 203、缺少使用章节 165、缺少许可证声明 153、描述缺少触发语 87、名称与目录映射扣分 63 |

Top 5 依次为 `electron-web-preview-qa` 98.2、`plain-language` 97.7、`ai-native-dev-habits` 97.5、`html-review` 96.5、`ppt-master` 96.2。纯技能最低 5 个依次为 `security-audit` 79.7、`interface-review` 80.0、`qoder-helper` 80.1、`workbuddy-pptx` 80.6、`seo-backlinks` 80.8；项目卡里最低是 `proj-zjgsu-campus` 68.8。扣分点和逐条证据见 `report/report.json`。

项目卡把整体均值从 89.7 拉到 88.3：它们没有 git 历史（`14-本机项目/` 被 `.gitignore` 排除在本机），维护度按时效规则扣分。纯技能的分布是 A 149 / B 30、没有 C/D（上次 A 150 / B 29：`windows-local-web-tool-delivery` 卡在 85 分线上下落了一档），`grill-me` 因为补齐入口说明从 80.7 升到 84.9。绝对分说明「基础面健康」，不说明技能执行质量；真正有区分度的是底线附近那几十个技能的扣分原因，以及引用缺失、本机绝对路径这类可以直接修的问题。

## 快速开始

需要 Node.js 20 或更新版本。仓库没有 npm 依赖，直接从仓库根目录运行。Git 用于读取最近提交时间，Python 用于检查 `.py` 语法。Git 或 Python 缺失时，评测仍能生成报告，并记录相应的中性分或跳过项。

```powershell
node bin/skill-value.mjs eval --root ./skills --index ./index.json --out report --site docs/index.html --date 2026-12-09
node --test
```

`--root` 指向技能目录树，`--index` 指向描述该目录树的 JSON 索引。`--out` 默认为 `report`。省略 `--site` 时只生成 JSON 和 Markdown。加上 `--json` 可同时将报告 JSON 写到标准输出。固定 `--date` 可稳定 Git 时效分。命令成功时退出码为 `0`，参数或路径错误时为 `2`。

## 评分和报告

| 指标 | 权重 | 检查内容 |
| --- | ---: | --- |
| 可发现性 | 25% | 描述长度、触发条件、不适用条件、名称与分类、路径及邮箱 |
| 文档完整度 | 20% | Frontmatter、标题、代码块、使用与排除章节、正文大小、许可 |
| 可执行性 | 25% | JS 和 Python 语法、相对引用、文档中的本机路径 |
| 维护度 | 15% | Git 最近提交、文件数量与体积、来源署名 |
| 独特性 | 15% | 描述 trigram 相似度、技能重名 |

总分按权重求和并保留一位小数。A 为 85 分及以上，B 为 70 至 84.9 分，C 为 55 至 69.9 分，D 为 55 分以下。完整算法与证据含义见[评分细则](docs/rubric.md)。

- `report/report.json` 提供 `skill-value-1` 结构化数据，包括每项指标、检查计数及逐条证据。`root` 为 `.`，技能和文件路径以输入技能根目录为基准。
- `report/REPORT.md` 是给人看的汇总：等级分布、分类均分、Top/Bottom 20、常见问题统计和试验摘要。逐技能证据只保留在 JSON 里，避免在仓库里重复一份大文件。
- `docs/index.html` 可直接由浏览器打开，包含分布图、分类榜、技能榜和已合并的召回摘要。CSS 与图形都内置于单个文件，不请求任何外部资源。

`eval --baseline ./previous-report.json` 可以对比两次报告的均分、等级分布、分类分差、Top 20 名次和升降幅最大的技能。JSON、Markdown 和页面均展示对比。基线使用先前生成的 `report.json`，与本次输出放在不同路径。

## 召回试验

`trials` 使用外部 agent，先根据目标技能生成一句用户请求，再按所选档位召回技能。两档均汇总各分类的样本量、hit@1 和无效率。

- `--mode catalog` 是默认全目录档，使用名称和描述选出最多三个技能，统计 hit@1 和 hit@3。
- `--mode hard` 从目标和相似干扰项中单选，默认 8 个候选。同分类优先，数量不足时从其他分类补足。`--candidates`（或 `--hard-candidates`）设置包含目标在内的候选数量，每个干扰项的描述相似度保存在明细中。

```powershell
$agent = 'opencode run --auto --format json -m opencode-go/deepseek-v4.1-flash --file "{promptFile}" "{message}"'
node bin/skill-value.mjs trials --root ./skills --index ./index.json --mode catalog --sample 18 --seed 1 `
  --agent-cmd $agent --out report/trials.json --date 2026-12-09
node bin/skill-value.mjs trials --root ./skills --index ./index.json --mode hard --candidates 8 --sample 18 --seed 1 `
  --agent-cmd $agent --out report/trials-hard.json --date 2026-12-09
node bin/skill-value.mjs eval --root ./skills --index ./index.json --trials report/trials.json `
  --trials-hard report/trials-hard.json --site docs/index.html --date 2026-12-09
```

本机模型可以通过 `--agent-cmd 'node ./local-agent.mjs "{promptFile}"'` 接入。包装器负责把文件里的提示传给已下载的模型并将回复写到标准输出，详见[试验协议与本机模型示例](docs/trials.md)。

2026-12-09 用 `opencode-go/deepseek-v4.1-flash` 和 seed 1 实测，两档使用相同的 18 个目标，各自生成请求。

| 档位 | hit@1 | hit@3 | 无效 | 平均每题耗时 |
| --- | --- | --- | --- | --- |
| catalog | 17/18（94.4%） | 18/18（100%） | 0/18 | 24.492 秒 |
| hard（8 选 1） | 16/18（88.9%） | — | 2/18（11.1%） | 17.534 秒 |

catalog 在通用技能类命中 1/2，有一题把 `review-agent` 排在目标 `requesting-code-review` 之前，前者未进入该题的 hard 候选集。hard 命中最低的是翻译与双语文档（0/1）和办公文档（2/3）。两个未命中都发生在请求生成阶段，输出未通过 20–80 字单行检查。进入 hard 单选阶段的 16 题全部命中，现有样本尚未验证相似候选间的区分度。干扰项 trigram 相似度均值为 0.068，最高 0.308。原始结果见 `report/trials.json` 和 `report/trials-hard.json`。

## 边界

静态 `eval` 离线运行，读取给定索引、技能目录文件和该技能库的本地 Git 日志。语法检查只解析脚本，引用检查只验证目标存在。评分衡量的是可观察信号，实际任务是否执行成功、技能建议是否正确、文档是否有语义缺陷，需要另行评审。独特性衡量描述文字的相似程度，常用模板措辞也可能拉低得分。`trials` 是否访问网络取决于显式选用的外部命令与模型。

## 文档

- [评分细则](docs/rubric.md)：每条规则的算法、阈值、证据字段
- [召回试验协议](docs/trials.md)：抽样、提示结构、判分与复跑
- [变更记录](CHANGELOG.md)
