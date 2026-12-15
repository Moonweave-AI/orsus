# Orsus Memory V7.4 工程与验证归档

V7.4 .4.1 封存了全部 12 个公开验证实验臂。原文检索 82/82 题符合预注册的严格评分条件。完整系统为 0/82，26 段历史中 17 段终止、9 段只完成部分写入。已交付且可核验的 29 个完整系统答案另做离线分析，得 15.5 分，相同题目的原文检索得 17 分。其余 53 题未获可核验的交付评分。公开验证已知估算费用为 4.7318916 美元。六套主验证均未达到推进条件。正式保留集保持封存。[主验证](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-primary-comparison/v74-checkpoint-final-primary.json) · [封存状态](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-primary-comparison/closure.json) · [已交付答案](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/delivered-answers-final4/independent-delivered-answers-report.md)

## 主验证与已交付答案

采用预注册的六套公开验证切分，每个实验臂按同一来源构建组分配题目。完整系统先通过 Orsus 写入、核对和检索，原文对照检索原始证据。两种方式固定 `gpt-4.1-mini-2025-04-14` 读者及严格评分器，并采用相同的 48,000 token 读者上下文上限。严格评分允许部分得分。完整系统的题目和对应历史都需通过完整来源要求，未达标的题目保留在预定覆盖率分母中。[预注册](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v7.4-study-pre-registration.final4.json) · [运行绑定](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v7.4-study-release-binding.final4.json) · [终态统计](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-final-validation-statistics.json)

| 公开验证 | 完整系统严格有效题 | 原文严格有效题与均分 | 完整系统历史（终止／部分） | 交付配对（题数，完整／原文） | 已知估算美元（完整／原文） |
| --- | ---: | ---: | ---: | --- | ---: |
| 中文验证 | 0/4 | 4/4，100% | 0／2 | 4，100%／100% | 0.031584／0.002008 |
| LoCoMo | 0/20 | 20/20，67.50% | 1／1 | 10，65%／80% | 0.502908／0.169395 |
| LongMemEval-S | 0/12 | 12/12，79.17% | 9／3 | 3，66.67%／66.67% | 2.577696／0.059896 |
| LongMemEval V2 Small 文本 | 0/6 | 6/6，50% | 4／2 | 2，100%／100% | 0.188505／0.047732 |
| MemoryAgentBench Accurate Retrieval | 0/20 | 20/20，100% | 2／0 | 0，无配对 | 0.105426／0.144855 |
| MemoryAgentBench Conflict Resolution | 0/20 | 20/20，20% | 1／1 | 10，10%／10% | 0.753115／0.148771 |

完整系统的 0/82 是合格评分覆盖率，严格准确率留空。17 个来源终止回执记录了 15 项 `unexpected_failure`、一项 `invalid_candidate` 和一项 `TIMEOUT`。前 15 项缺少更具体的可核验原因。部分写入历史中，有一道中文问题自身的来源回执为完成，整段历史仍未达到完整来源要求。这一行仍排除在严格评分之外。[逐来源回执与统计](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-primary-comparison/v74-checkpoint-final-primary.json)

交付分析核验已呈现的证据包、读者回执、保存答案及评分。配对复用同一问题、来源摘要及固定提示词。LoCoMo 的十题来自同一段历史，配对均分相差 15 个百分点，其余有配对的四套点估计相同。跨题型合计的 15.5/29 与 17/29 只描述已交付子集，原文完整总体合计为 54/82。这些结果受写入成功与交付选择影响，不能代表缺失的 53 题，也无法支持可靠的来源分组区间。[已交付成绩与匹配定义](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/delivered-answers-final4/independent-delivered-answers-report.json)

缺失题目按每题 0 到 1 分的可能范围保留。完整系统已交付分数占 82 个预定题目的 18.90%，在 53 题全得满分的上界为 83.54%。这是跨任务的分数界限，两端只由已获得的分数和缺失量决定。它没有统计置信含义，也不改变原有完整来源标准。Accurate Retrieval 的完整系统没有交付评分，界限为 0% 到 100%。[各套得分界限](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/delivered-answers-final4/delivered-score-bounds.md)

MemoryAgentBench 的确定性官方指标另行报告。Accurate Retrieval 原文在 `eventqa_recall` 得 20/20，完整系统未交付。Conflict Resolution 的 `substring_exact_match` 为原文 5/20、完整系统已交付部分 2/10。后两组分母不同，主报告的严格原文评分为 4/20。该差异保留各评分规则的判断。[原文官方指标](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-final-validation-statistics.json) · [完整系统部分交付回执](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-primary-comparison/runs/v74_val_mab_Conflict_Resolution_orsus_full_MZCv5z_final4/checkpoints/V7_orsus_full__8681c49155b68c47420d1a58adce62dd7dd979fc280655f3b2214c0bc5f4496c.json)

## 补充对照与证据覆盖

已交付答案中，可用官方来源标签和观察标识核验的配对只有三套。下表分别计量检索前十名中的来源召回，以及整份实际呈现的证据包是否包含全数标注来源。LoCoMo 和 LongMemEval-S 的前十名来源召回下降，但整包纳入了更多题目的全部标注来源。V2 Small 文本及两套 MemoryAgentBench 没有可用的权威来源标签，不按漏召回计分。29 个已评分的完整系统答案全部来自部分写入历史。来源标识只能支持证据覆盖的描述，无法确定具体文字是否致使读者答对，也无法为原本缺失的历史补分。[来源核验回执](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/retrieval-diagnostic/final4.1/source-coverage-paired.json)

| 具备标签的已交付配对 | 配对数 | 来源 Recall@10（原文／完整） | 整包包含全数标注来源（原文／完整） |
| --- | ---: | ---: | ---: |
| LoCoMo | 8 | 58.75%／46.25% | 6/8／8/8 |
| LongMemEval-S | 3 | 63.89%／54.17% | 1/3／3/3 |
| 中文验证 | 3 | 100%／100% | 3/3／3/3 |

在同一问题、历史、截止点及评分器下，用外部项目公开的评分规则重评已保存的 Orsus 和原文答案。EverMemOS 规则下的 LoCoMo 配对均为 7/8。Mastra 和 Zep 规则下的 LongMemEval-S 配对各均为 2/3。每项保守地计为一组可独立历史。这些分数衡量同一批保存答案在不同评分规则下的表现。对照未运行上述三个项目的记忆系统。[同题外部规则评分](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/competitor-rubrics-final4-matched-descriptive.json)

同证据包读者实验将 29 份认证证据包逐字复用，替换系统提示为 v4，固定读者和评分器，再与保存的 v5 结果配对。按 v4／v5 顺序，LoCoMo 十题为 65%／65%，LongMemEval-S 三题为 50%／66.67%，V2 Small 两题为 100%／100%，Conflict Resolution 十题为 20%／10%，中文四题为 100%／100%。Accurate Retrieval 无配对。新增 58 次答题或评分请求全部收到 HTTP 200，估算费用 0.264086 美元。预注册要求完整来源的正式读者对照没有合格套件，也没有派发请求。部分来源上的配对结果没有改变主实验门槛。[同证据包描述性结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/descriptive.final4.same-pack-v4.9c500aef887c6404/summary.json) · [正式对照资格](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/same-pack-v4-bound-eligibility.json)

Resurface 单独运行了固定的开源 `submission-1` 检索核心，采用本地匹配的 Qwen 编码，复用相同的 82 题、26 段来源、48,000 token 证据上限及答题评分协议。82/82 题取得有效分数，26/26 段历史完成。按中文、LoCoMo、V2 Small、Accurate Retrieval、Conflict Resolution、LongMemEval-S 顺序，严格得分为 4/4、15.5/20、2/6、20/20、4/20、8/12。与同条件的原文检索相比，LoCoMo 高 10 个百分点，V2 Small 低 16.67 个百分点，LongMemEval-S 低 12.5 个百分点，其余三套持平。该运行估算 1.0455424 美元，全部付费调用均有已知结算。这是对开源核心的匹配编码运行，其检索编码与 AML 的 DashScope 提交配置有别。[结算与逐套结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/resurface-final4-settlement.json) · [可复核的检索代码](https://github.com/lilysttail/Resurface/tree/89fcdbb85f7cb28df5a8a956f70c617a0797e1bb) · [绑定的对照协议](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/resurface-final4-operations.md)

完整系统与 Resurface 在同一题、来源、截止点、预算及答题评分设置下有 29 项可认证配对。按完整系统／Resurface 的顺序，LoCoMo 十题为 65%／75%，LongMemEval-S 三题为 66.67%／50%，V2 Small 两题为 100%／100%，Conflict Resolution 十题为 10%／0%，中文四题为 100%／100%。Accurate Retrieval 没有完整系统交付。各套配对最多涉及两个保守独立历史组。Resurface 和原文均有 82 题完整覆盖，29 项配对则只说明完整系统交付的部分来源子集。[认证配对结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74.1-matched-resurface-comparison.json)

独立研究的结果取决于切分、预算和运行条件。Redis 的 Remis 评估、Prosus MemEval 与 Agent Zero 的公开成绩使用各自的读者、评分和题目口径。AML 第二轮固定参赛系统的读者与评分，文本、编码和多模态分榜。LongMemEval V2 原始轨迹包含多模态网页交互。本报告只含预定的文本子集。横向成绩需要匹配来源、读者、预算和评分，通过检索适配器可复核的行为另列。[研究与复现条件](v7_architecture_and_research_2026-12-11.md) · [AML 赛制](https://github.com/AML-memory/agent-memory-leaderboard) · [LongMemEval V2](https://xiaowu0162.github.io/longmemeval-v2/)

## 架构与迁移

V7.3 已把模型写入窗口与可独立检索的原文片段分开。V7.4 在此基础上为每条当前观察记录持久化处理结果。写入器逐条报告有依据、无断言、缺少支持或未解决，有依据的条目必须引用通过校验的操作或关系。缺项、错配和无效结果进入未解决计数。旧检查点仍可重放，缺失回执的前缀标记为未知。解析器按候选生成允许的操作和目标，修复限于受影响的一组决定。若独立断言缺少可证明的前序，存储在同一事务内检查同范围、有效区间重叠的断言，遇到冲突便延期，保留原文与处理回执。[V7.3 交付归档](v7_3_engineering_and_validation_2026-12-11.md) · [Retain 回执迁移](../../docs/upgrade-guide/v0.1.0-beta.1/memory-retain-source-receipts/guide.zh.md) · [解析规则](../../packages/experimental/memory-pipeline/src/reconcile-protocol.ts)

最终 .4.1 的内置写入模型使用 `retain_window.v13`，区分持续状态、具名关系、布尔、事件及撤回。写入模型可指向同窗较早条目，已存前序由核对器从获准候选选择。无效有效区间使对应条目和显式依赖其暂存结果的条目延期，并保留原文及有独立依据的相容写入。核对重复项时按作用域及断言字段比较，沿用已存标识和键。自定义模型端口默认使用旧协议，已准备计划仍按原身份重放。[流水线双语参考](../../packages/experimental/memory-pipeline/README.zh.md)

超长观察再次切分时，V7.4 保留片段在原文中的起点，避开 UTF-16 代理对的中间位置，并将实际见到的片段映射到 Unicode 代码点区间。展示引用前核对原始哈希、作用域与区间，再原样取文。V7.3 分开保存的断言依据和终止依据继续约束删除。撤回终止依据后，符合条件的旧断言可在较早记录时点读到。有效时间回答事件何时成立，记录时间回答系统何时知道。当前候选在排序前检查事实修订，历史查询使用明确的记录截止点，Studio 保留该时间切片的空结果。[片段证据实现](../../packages/experimental/memory-pipeline/src/retain.ts) · [历史读取实现](../../packages/experimental/memory-pipeline/src/cordis-bridge.ts) · [事实历史迁移](../../docs/upgrade-guide/v0.1.0-beta.1/memory-fact-closure-history/guide.zh.md)

读者上下文继续按整段接纳观察日志。超出预算或其中一项在最终读取核验时被撤回，便改用已排序证据。预算计入标题、日期、读者指示和数据边界。V7.4 让预算计算与最终展示共用同一套分段组装，仍在存储回执提交时检查证据是否可见，并记录实际呈现的版本。[Context Pack 实现](../../packages/experimental/memory-pipeline/src/compose.ts)

SQLite 将角度签名按租户、作用域、向量空间与对象种类分区，在有序签名附近查找有限候选，再用原向量做精确余弦排序。PostgreSQL 从 HNSW 取得有界候选，再校验并重排。索引先取近邻、后应用部分时间或可见性条件时，可返回少于请求上限的结果。选择率与属性在向量空间中的分布共同影响漏召回风险，因此索引执行计划、合格近邻召回和答题质量须独立测量。Layer 0 轨迹另用作用域内的词法索引和前置条件索引。[LSH Forest 原论文](https://www.cs.princeton.edu/courses/archive/spring06/cos592/bib/LSHForest-bawa05.pdf#page=1) · [pgvector 过滤与迭代扫描](https://github.com/pgvector/pgvector#filtering) · [VADER](https://www.vldb.org/pvldb/vol20/p927-chatzakis.pdf) · [索引检索迁移](../../docs/upgrade-guide/v0.1.0-beta.1/memory-indexed-retrieval/guide.zh.md)

PostgreSQL 需迁移到 021，文件型 SQLite 打开时升到模式 12，两者保留原向量及备份恢复所需的删除账本。临时适配器保留原构造函数，内部改用隔离的 SQLite `:memory:`，复用生产存储的索引与校验。调用方结束时关闭数据库，重启与备份测试使用文件型 SQLite。删除重复 Map 实现使该文件从 2,857 个代码行减至 7 行。下表沿用 V7.3 的 TypeScript 解析口径，分别统计固定核心、加入核对协议的核心、再计入类型化写入协议的核心。核心体量仍超过 5,500 行目标。[临时存储迁移](../../docs/upgrade-guide/v0.1.0-beta.1/memory-pipeline-ephemeral-storage/guide.zh.md) · [冻结 .4.1 源码统计](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/source-footprint.4.1.md)

| 口径 | 文件 | 物理行 | 含代码的物理行 | 较 .3 变化（物理／代码） | 较 V7.3 变化（物理／代码） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 固定语义核心 | 11 | 7,869 | 7,020 | +69／+58 | +581／+547 |
| 计入核对协议 | 12 | 8,122 | 7,220 | +69／+58 | +834／+747 |
| 再计入类型化写入协议 | 13 | 8,183 | 7,269 | +130／+107 | +895／+796 |
| Pipeline 生产源码 | 35 | 22,558 | 19,461 | +200／+170 | −1,979／−1,893 |
| 七包生产源码 | 169 | 95,893 | 79,811 | +200／+170 | +276／+35 |
| 七包测试与夹具 | 88 | 36,642 | 33,568 | +423／+403 | +2,806／+2,666 |

`tool-memory` 另计。7 个源码文件含 2,248 个物理行，其中 1,865 行含代码。8 个测试与夹具文件含 1,386 个物理行，其中 1,226 行含代码。

## 工程验收与前代对照

下表按各冻结版本已有的验收记录列出结果。离线用例按版本纳入新场景，不能用通过数直接比较缺陷率。生命周期沿用原定 37 项与固定字面评分。付费用量只包括各版本的工程案例，公开主实验另行结算。.3 在工程验收后退出，公开验证派发为零。[.3 零派发回执](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/final3-zero-public-primary.json) · [V7.3 工程归档](v7_3_engineering_and_validation_2026-12-11.md) · [.3 工程结案](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/final3-pre-public-disposition.zh.md) · [.4.1 执行与用量](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/paid-authoring-and-lifecycle-final4/settlement-and-quality-summary.json)

| 项目 | V7.3 | V7.4 .3 | V7.4 .4.1 |
| --- | ---: | ---: | ---: |
| 生命周期固定字面评分 | 29/37 | 27/37 | 30/37 |
| 存储变异检出 | 38/38 | 50/50 | 53/53 |
| PostgreSQL 短负载与迁移 | 12/12 | 12/12 | 12/12 |
| 无密钥产品用例通过 | 1,258 | 1,283 | 1,294 |
| 嵌入式发布目标 | 4/6 | 4/6 | 4/6 |
| 含新增协议的语义核心代码行 | 6,473（11 文件） | 7,162（12 文件） | 7,269（13 文件） |

正式构建 7/7，最终构建校验 2/2，针对冻结改动的 lint 通过。129 个离线用例文件通过 1,294 项、跳过 23 项。独立数值参考计算通过 251/251，评估器 Python 61 项、TypeScript 4 项及严格类型检查通过。PostgreSQL 正式源码流程的 86 项通过、11 项过滤属于紧邻的 .4 冻结，不能充作 .4.1 的整套重跑。最终 .4.1 有自身的 53 项存储变异、短负载和真实生命周期证据。600 次写入、90 次混合读取与 120 次事实整合的 p95 分别为 60.597、33.645 与 19.976 毫秒，短负载未观察到超时或跨租户泄漏。[构建](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/build-artifacts.fixture-final.log) · [校验](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/build-check.fixture-final.log) · [lint](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/lint.fixture-final.log) · [离线用例](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/keyless-product-2z1jr1xu.log) · [数值参考](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/math-final.4/run.log) · [评估器](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/evaluator.4-KbQIlX9D/exit-status.txt) · [PG 源码验收](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation/engineering/pg-functional-final4-20261212T030537Z-2f8eae/functional-summary.json) · [变异](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/storage-mutations.final.4.1.verified.json) · [短负载](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/postgres-soak-v74-final.json)

三个预先写定的真实模型诊断仍有缺项。工作站虽执行三次召回检查，三个确切分配区间均未命中，且两次 v13 写入请求中有一次失败。仪表分配命中 1/7 个区间，最终九条来源中七条未解决。Rouvre 命中 3/3 个区间，两个相同重放保留身份，冲突重放返回 409，撤回校验未见泄漏，但缺少一项针对新增来源的部分完成反馈。加上生命周期，本轮 182 个新请求全部取得计量回执，估算 0.1282908 美元。与 .3 工程用量合计为 0.2826352 美元。[逐项诊断及用量](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/paid-authoring-and-lifecycle-final4/settlement-and-quality-summary.json)

PostgreSQL 生命周期的三项删除场景和五次查询检查全部完成，未见泄漏。七项失败均为写入执行错误。只读复核发现，六项 `SLOT_CONFLICT` 均在夹具初始化阶段发生，后续待测的变化尚未入库。其中两个 ADD 使用的初始化时钟早于已存在的种子事实的记录时间，解析阶段未见目标，随后被存储的重叠约束拒绝。其余四项将已指向种子事实的 EXTENDS 写成了同槽且有效期重叠的新事实。另有一项 `VERSION_CONFLICT` 出现在连续佐证时，第一次佐证已经生成修订 2，第二次省略前序版本后，PG 适配器仍使用修订 1。原运行保持 30/37，个案诊断没有重跑，也没有替代固定评分。[PG37 封存运行](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/paid-authoring-and-lifecycle-final4/lifecycle.wire.KJ33mwdb/lifecycle.json) · [只读复核与证据](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/pg37-conflict-postmortem/report.md) · [严格规格检查](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/spec-coverage-final4.log)

.4.1 新跑三组 576 行近邻检查，覆盖 SQLite 1024D、PostgreSQL 原生 1024D 和通用 384D，各组均检验事实、原文段落、MemCell 和心智模型。每组四条路径的 Recall@10 一致，三组分别为 95%、100%、100%，12 个路径与 .3 对应的逐查询召回和执行计划相符。薄作用域各返回七条符合条件的记录，未见跨租户、命名空间、记录截止点或删除状态的暴露。完整 14 组含六个 V7.3 对照及八个 .3 配置，高维 2048D／4097D、4,096 行负载和正式延迟结果归属 .3。.4.1 的计时启用了覆盖率采集，仅用于诊断小规模冒烟。准确率、查询候选量与索引内部访问量分别解释。pgvector 的过滤与迭代扫描预算会影响可返回的候选数。[.4.1 三组结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/angular-smoke-final4/RESULT.md) · [.3 近邻矩阵](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation/engineering/angular-quality-final.3/REPORT.md) · [pgvector 官方文档](https://github.com/pgvector/pgvector#filtering)

四个 Node SQLite 目标通过 Tier 0 启动、旧数据迁移、重启、写读删及删除后恢复。macOS arm64 原生执行，macOS x64 使用 Rosetta，两种 Linux 架构在 Colima 执行，其中 amd64 使用 Rosetta ELF。Windows x64／arm64、安装器、Electron GUI、原生插件加载及推理未覆盖。记忆包扫描的七项命中均归为夹具或 CSS 元数据，Desktop 的既有命中仍含权限未经确认的签名材料。[发布范围与扫描](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/release-qa/native-matrix.md)

最近的归档 Session 精确重放证据属于 .3。三个选定场景中，来源支持的提取通过，两个旧场景分别在工具清单和呈现事件的逐字比较中失败，保留原快照。最终文档聚合为 32 项通过、11 项失败，失败项与 V7.3 同名，包括既有生成目录、类型历史和尚未有双语配对的数据集缓存与工作器说明。扩展的 13 文件核心超过 5,500 行目标 1,769 行。SQLite 临时外观删除了 2,850 个重复实现代码行，七包生产源码合并统计仍比 V7.3 多 35 行。额外的 `tool-memory` 在统计中单列。[归档重放](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation/engineering/legacy-replay-ancillary/recorded-replay-final.3.md) · [文档聚合](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/doc-sync.log) · [冻结源码口径](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/engineering/source-footprint.4.1.md)

## 归档校验

主实验封存报告 SHA-256 为 `62fcf7e599cfe022ee9482e3991a6763fcfb7c9dc3d5823d73ea93cf02ae7116`。统计 SHA-256 为 `ce91a66e07eda667f8fb1074fd6d81df67cd2591f9d759a5d77c16ac82349fd6`。已交付答案分析 JSON SHA-256 为 `e84e131dc66875e430451d4c4e3d4396132cad02457099db5fa8b1cd1b8382c3`。Resurface 同题配对 SHA-256 为 `7ceeb22865c11182e064974869ace0577b31519d279ab753278d43b5f467fdc2`。主实验回执归档与运行副本分别固定，源数据和供应商日志各按其所在记录保管。[清单](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-primary-comparison/files.sha256) · [登记、绑定与封存](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v74-validation-final4/v74-primary-comparison/closure.json)
