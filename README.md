# 技能价值评测

`skill-value-eval` 把技能库里可从索引、文档、脚本和 Git 历史核验的信号转成评分和证据。它适合查找失效引用、整理重复技能，以及决定先补哪份文档。使用相同的技能库状态、索引、评测日期和工具环境，可以重现静态评分。

**在线报告：<https://lee2277-t.github.io/skill-value-eval/>** —— 本机技能库的静态仪表盘（GitHub Pages）。

![仪表盘](docs/dashboard.png)

## 本机技能库实测（2026-12-09）

对 `lee2277-t/skill-library` 的 **179 个技能、14 个分类**跑了一次完整评测：

| 指标 | 结果 |
| --- | --- |
| 均分 / 中位数 | **89.7 / 90.0** |
| 最低 / 最高 | 79.5 / 98.2 |
| 等级分布 | A 150 · B 29 · C 0 · D 0 |
| 语法检查 | 4,213 个脚本中 374 个可检查，全部通过；其余后缀没有检查器，记为跳过 |
| 引用完整性 | 474 条相对引用中 26 条缺失 |
| 最常见问题 | 描述相似度扣分 179、缺少使用章节 153、缺少许可证声明 129、SKILL.md 含本机绝对路径 66、描述缺少触发语 64 |

Top 5：`electron-web-preview-qa` 98.2、`plain-language` 97.7、`html-review` 96.5、`ppt-master` 96.2、`cover-mv-subtitles` 96.1。Bottom 5：`video-shotcraft` 79.5、`security-audit` 79.7、`interface-review` 80.0、`qoder-helper` 80.1、`workbuddy-pptx` 80.6；扣分点和逐条证据见 `report/report.json`。

分数分布偏高且没有 C/D：这份库的 178/179 个技能近 30 天有提交，frontmatter 和 `when-not-to-use` 覆盖率也很高，绝对分说明「基础面健康」，不说明技能执行质量。真正有区分度的是底线附近那几十个技能的扣分原因，以及引用缺失和本机路径这类可以直接修的问题。

## 快速开始

需要 Node.js 20 或更新版本。仓库没有 npm 依赖，直接从仓库根目录运行。Git 用于读取最近提交时间，Python 用于检查 `.py` 语法。Git 或 Python 缺失时，评测仍能生成报告，并记录相应的中性分或跳过项。

```powershell
node bin/skill-value.mjs eval --root ./skills --index ./index.json --out report --site docs/index.html --date 2026-12-09
node --test
```

`--root` 指向技能目录树，`--index` 指向描述该目录树的 JSON 索引（本机技能库用 `D:\技能中心\index.json`）。`--out` 默认为 `report`。省略 `--site` 时只生成 JSON 和 Markdown。加上 `--json` 可同时将报告 JSON 写到标准输出。固定 `--date` 可稳定 Git 时效分。命令成功时退出码为 `0`，参数或路径错误时为 `2`。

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

## 召回试验

`trials` 使用外部 agent，先生成一句用户请求，再给 agent 完整目录，请它从中选择技能，统计 hit@1 / hit@3。命令模板里 `{promptFile}` 和 `{message}` 会被替换成临时提示文件路径与一句短消息，长目录不必塞进命令行。

```powershell
node bin/skill-value.mjs trials --root ./skills --index ./index.json --sample 18 --seed 1 --date 2026-12-09 `
  --agent-cmd 'opencode run --auto --format json -m opencode-go/deepseek-v4.1-flash --file "{promptFile}" "{message}"' `
  --out report/trials.json
node bin/skill-value.mjs eval --root ./skills --index ./index.json --trials report/trials.json `
  --site docs/index.html --date 2026-12-09
```

本机模型可以通过 `--agent-cmd 'node ./local-agent.mjs "{promptFile}"'` 接入。包装器负责把文件里的提示传给已下载的模型并将回复写到标准输出，详见[试验协议与本机模型示例](docs/trials.md)。

本机实测（2026-12-09，`opencode-go/deepseek-v4.1-flash`，18 个样本、seed 1）：**hit@1 100%、hit@3 100%、无效率 0%**，平均每次 20.3 秒，结果存在 `report/trials.json`。这个结果说明这批技能的「名称 + description」足以把一句真实请求找回来，同时也说明实验存在天花板：18 个样本全部命中时，试验只能验证目录可检索，区分不出技能之间的质量差异。要拉开差距，需要更难的请求（同义改写、跨技能混合任务）或更大的样本，这一点写在[试验协议](docs/trials.md)的局限里。

## 边界

静态 `eval` 离线运行，读取给定索引、技能目录文件和该技能库的本地 Git 日志。语法检查只解析脚本，引用检查只验证目标存在。评分衡量的是可观察信号，实际任务是否执行成功、技能建议是否正确、文档是否有语义缺陷，需要另行评审。独特性衡量描述文字的相似程度，常用模板措辞也可能拉低得分。`trials` 是否访问网络取决于显式选用的外部命令与模型。

## 文档

- [评分细则](docs/rubric.md)：每条规则的算法、阈值、证据字段
- [召回试验协议](docs/trials.md)：抽样、提示结构、判分与复跑
- [变更记录](CHANGELOG.md)
