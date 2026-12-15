# Orsus Memory V7.3 工程与验证归档

V7.3 封存了 11 个已结算的主验证实验臂，以及在运行中被叫停的 LongMemEval-S 完整系统实验臂。六套验证共预定 82 题，原文检索获得 82 个有效严格评分，完整系统获得 5 个。只有中文验证达到该套预注册要求，整项主验证未达到推进条件。读者对照在发出请求前取消，正式保留集未使用。这是截至 2026 年 12 月 11 日（美国太平洋时间）的历史记录。[主验证结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-primary-comparison/v73-checkpoint-final-primary.json) · [封存状态](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-primary-comparison/closure.json)

## 公开验证

预注册固定了六套公开验证切分、26 个来源构建组和两种系统。组数按构建记录计算，部分来源之间存在关联。原文对照直接检索来源，完整系统先经过 Orsus 写入与检索。同一题的两种方式共用来源、读者、严格评分器及 48,000 token 上限。桥接层的写入、解析、路由、答题与评分角色均固定为 `gpt-4.1-mini-2025-04-14`。计量费用包含已回传的用量估算。严格评分允许部分得分，均分以有效评分为分母，构建失败、部分 Retain 和未提交的题目仍计入预定覆盖率。[预注册](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-primary-comparison/v7.3-study-pre-registration.v2.json) · [运行绑定](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-primary-comparison/v7.3-study-release-binding.json)

| 验证集 | 完整系统，有效／预定，严格均分 | 原文检索，有效／预定，严格均分 | 同来源配对，完整／原文 | 已计量估算，美元（完整／原文） |
| --- | ---: | ---: | --- | ---: |
| 中文验证 | 4/4，100% | 4/4，100% | 4 题、2 段历史，100%／100% | 0.030691／0.002022 |
| LoCoMo | 0/20，— | 20/20，72.5% | 0 题 | 0.463944／0.168942 |
| LongMemEval V2 Small（文本） | 1/6，0% | 6/6，33.33% | 1 题、1 段历史，0%／0% | 0.319294／0.047680 |
| MemoryAgentBench Accurate Retrieval | 0/20，— | 20/20，100% | 0 题 | 0.005983／0.145044 |
| MemoryAgentBench Conflict Resolution | 0/20，— | 20/20，20% | 0 题 | 0.435927／0.148871 |
| LongMemEval-S | 0/12，— | 12/12，79.17% | 0 题 | 0.969806／0.059290 |

这里的 11 个已结算实验臂指流程已记录终态。完整系统在 LoCoMo 和 Conflict Resolution 的来源构建中报 `invalid_target`，Accurate Retrieval 的两段历史报 `NETWORK_ERROR`，V2 Small 的五个未完成来源还记录了 `invalid_candidate` 和 `VALIDATION_FAILED`。LongMemEval-S 完整系统在 12 段预定历史中提交了 9 段，其中七段收到失败回执，两段停止时尚无回执，另有三段未提交。整项验证已计量估算为 2.797496 美元，包含该部分实验臂已知费用 0.969806 美元。在途请求最终是否计费未知。计划中的同证据包读者对照请求数、已知增量成本均为零，没有读者对照结果。[停止记录](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-censored-stop-evidence/v73-final-operator-stop.json) · [读者对照取消回执](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/same-pack-v4-cancelled.json)

两组可配对结果的有效来源分别只有两段和一段，差值均为 0 个百分点，可作描述性记录。同段历史的题目共享写入结果，按题计算的区间不能替代按独立来源计算的区间。中文完整系统平均呈现 808.8 token，原文为 199.5 token，完整系统每段已认证历史的平均写入估算为 0.011666 美元。V2 Small 完整系统唯一有效题呈现 13,723 token，原文六题平均为 18,996.3 token，覆盖率不同。其余套件只能报告原文读者上下文统计。现有证据不足以判断完整系统相对原文的总体准确率增益、同证据包的读者收益或外部系统排名。[配对统计与区间适用范围](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/final-validation-statistics.json) · [表格生成脚本](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/report-suites-zh.py) · [外部比较方法](v7_architecture_and_research_2026-12-11.md)

## 工程验收

- 正式产物构建 7/7，最终构建校验 2/2。七个包的 116 个离线用例文件通过 1,258 项，13 项跳过。PostgreSQL 17 实库流程通过 74 项选定用例，另有 8 项未纳入。独立数值参考计算 251/251，评估器 Python 用例 60/60，六个 TypeScript 评估入口通过严格检查。[构建](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/build-artifacts.4.log) · [构建校验](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/build-check.fixture-final.log) · [离线结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/keyless-product-kchs66sf.log) · [PostgreSQL 范围](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/pg-functional-summary.md) · [数值结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/math-final/run.log) · [评估器结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/eval-pytest.log) · [严格类型检查](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/eval-types-strict-source.status.json)
- 变异检查捕获 38/38，覆盖 SQLite 18 项、PostgreSQL 19 项和内存存储支撑的 HTTP 报告 1 项，12 组未变异基线通过。PostgreSQL 短负载与迁移检查 12/12。600 次写入、90 次混合读取、120 次事实整合的 p95 分别为 67.540、44.540、30.046 毫秒。该负载未观察到超时或跨租户泄漏，12 个旧写入栅栏全部拒绝。负载规模与并发固定，结果仅覆盖该环境。[变异检查](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/storage-mutations-v73-final.json) · [负载与迁移](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-primary-comparison/postgres-soak-v73-final.json)
- PostgreSQL 018 用按租户、范围和来源索引的关系表登记结束依据，应用角色的直接反向查询和含墓碑的生产查询均走主键仅索引扫描。探针覆盖 384 条无关关联和一条待撤销关联。SQLite 与 PostgreSQL 的验收覆盖了历史有效时间、系统记录时间、撤销更正依据、重试及备份恢复。Studio 在可读范围内的一次查询能保留撤销后的空结果。真实模型写入质量见下节。[数据库查询计划](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/pg-functional-20261211T232057Z-88c50e/indexed-conditions.json) · [SQLite 验收](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/sqlite-storage-qa-final.json) · [运行时变更记录](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/final-report-runtime.zh.md)
- 6 个发布平台中，4 个用正式 Node SQLite 产物完成 Tier 0 启动、旧数据迁移、重启、删除及安全恢复。macOS arm64 原生执行，macOS x64 用 Rosetta，Linux arm64 用 Colima，Linux amd64 用 Colima 的 Rosetta ELF 处理程序。Windows x64／arm64、安装器、Electron GUI 与 GGUF 推理未覆盖。记忆包扫描无确认的凭据，Desktop 扫描仍记录既有易车签名常量，权限未确认。文档聚合 32 通过、11 失败，随后另存 018 的定向文档检查。[平台证据与扫描](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/release-qa-final/native-matrix.md) · [文档聚合](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/docs/doc-sync-20261211T230628Z-s9fbvk/doc-sync.log) · [018 定向检查示例](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/docs/pg018/verify-export-jsdoc.log)

## 真实写入与撤销限制

PostgreSQL 生命周期沿用固定字面规则，结果为 29/37。七项在写入器产出合规 JSON 后、保存写入计划前失败，未到达读者。另一项返回“健康”，固定评分要求 `healthy`。三项预定删除场景中，两项完成检索暴露、上下文和答复检查，均未见泄漏。余下一项在删除之前失败，总泄漏率未知。总体规格检查仍有生命周期这一项未通过。[逐案数据](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/precommitted-synth-and-lifecycle.lPJBlMJR/lifecycle-37.f0ih01GH/lifecycle.json) · [失败定位](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/precommitted-synth-and-lifecycle.lPJBlMJR/validation-diagnosis/README.md) · [规格检查](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/spec-coverage-final.log)

两个事先编写的用例进一步定位了结构化状态的缺陷。工作站案例保留了初始地点原文，却把分配写成布尔值，两次调动均未能消解，初始状态仍开放。仪表分配案例七个确切时间区间命中三个，一次更正和一次返回原地点的窗口在零事实变动时返回完成。两个窗口均未调用前序解析器，原始模型回复未留存，无法区分模型未提取、主动选择不写与解析器丢弃不完整条目。生命周期及两个独立案例共 145 次模型调用，已计量估算为 0.1144636 美元，与六套主验证分别核算。[合成诊断](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/precommitted-synth-and-lifecycle.lPJBlMJR/synthetic-authoring-diagnostic.md) · [费用核对](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/precommitted-synth-and-lifecycle.lPJBlMJR/reconciliation.json)

## 代码规模与归档校验

固定 11 个语义核心文件共 7,288 个物理行，其中含代码的物理行有 6,473 行，较 V7.2 增加 387 行、较 V7.1 增加 710 行、较原始工作树基线增加 3,121 行，超过 5,500 行目标 973 行。七个包最终源码含代码 79,776 行，测试与夹具 30,902 行。原 90 路径集成清单保持封存，018 覆盖 9 个文件，与原清单重合 7 个。后续代表性 PostgreSQL 夹具和指南修订另有增量清单，最终去重的 92 路径清单规范化 SHA-256 为 `bf0fc3726c0707a671d75ea293d1bde7ce95f027b81e3acd570aa44bc8d19b2c`。[固定口径与源码清单](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/footprint-release.json) · [最终增量](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73/footprint-release-addendum.json)

主验证归档只复制已认证的验证产物与回执，完整运行时另有清单，原始供应商日志和基准来源资产未复制到回执归档。封存脚本记录了停止决定及不完整实验臂，以下摘要为各归档对象的 SHA-256。[主验证文件清单](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-primary-comparison/files.sha256) · [停止证据清单](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-censored-stop-evidence/files.sha256) · [归档关联](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v73-censored-stop-evidence/censored-archive-inventory.json)

| 归档对象 | SHA-256 |
| --- | --- |
| 预注册 | `64de4c60e120848814f56405770c1fc6e50afb2de9bdc5fe5160ea9cad199dad` |
| 运行绑定 | `e7a7f6c7d88ee626e21e4888486bca59e81647f8f75418eb58b3fb121ebd5a06` |
| 运行时封存记录 | `8aa967d443a18a7be3b551f5835faf181a36553a15d7ee6796b0de2082732c27` |
| 主验证文件清单 | `180bd27c8e8f6bb9735108b4fccc0e1fa0b15f9bd9a300dda38fc5b57d2f0826` |
| 主验证封存记录 | `4b191d87995a2fb7d07e0bf6ca9c4f4e01ccaeeaf4a78f4151930716c21a6d02` |
| 主验证最终结果 | `153bc6b3f4f94f5b51a3dcf755a2e74e04eb5c9538fad9b53ca82aa59279f15b` |
| 停止归档索引 | `054787cfd38abb850e184ca084e7cbaaaa61859c4dc35ddfc8846c3a4423091e` |
