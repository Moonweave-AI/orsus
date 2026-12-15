# Orsus Memory V7.1 工程与问答验证

最终程序包 SHA-256 为 `3013da39db00aa92727f6321f247a672ffcf648c6466fde7673438b272949961`，评测桥 SHA-256 为 `e027d777594e55f3239a3a7f93da02a16e05d4a7ec3c82b169283be293b48f49`。记忆生成、读者和评分器固定使用 `gpt-4.1-mini-2025-04-14`。中文验证题上完整系统与原文检索持平。两套长历史验证均有未完成项，当前结果不足以确认领先。[逐套验证与费用](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71-checkpoint-final-primary.json) · [最初 V7 的独立结果](v7_frozen_candidate_evidence_2026-12-11.md)

## 认证验证集

| 验证集 | 完整记忆，严格得分与完成数 | 原文检索，严格得分与完成数 | 完整记忆 / 原文检索估算美元 |
| --- | --- | --- | --- |
| 中文 | 100%，4/4 题已评 | 100%，4/4 题已评 | 0.0250744 / 0.0020176 |
| LoCoMo | 0/20 题进入评分 | 72.5%，20/20 题已评，含部分得分 | 0.3918384 / 0.1688328 |
| LongMemEval‑V2 Small，文本子集 | 2/5 题正确，5/6 题已评 | 2/6 题正确，6/6 题已评 | 0.2921576 / 0.0477060 |
| LongMemEval‑S | 未调度 | 未调度 | — |
| MemoryAgentBench Accurate Retrieval | 未调度 | 未调度 | — |
| MemoryAgentBench Conflict Resolution | 未调度 | 未调度 | — |

中文题来自两段不同历史，完整记忆和原文检索呈现给读者的平均文本长度分别为 781.5 和 199.5 token。前者每段历史平均写入费用为 0.0090654 美元。在 V2 双方均完成的五题上，完整记忆为 2/5，原文检索为 1/5。第五条之外的缺失请求收到上游 HTTP 520，评测桥将其返回为 HTTP 500。六个已调度验证实验按回执共计 0.9276268 美元，不含独立工程与合成用例。

LoCoMo 两段历史均在写入后返回 HTTP 500，233 条模型运行记录已结算。一段的明确原因是两个事实变更尝试修改同一个前序版本，记录为 `duplicate_mutation`。另一段只保留了响应状态及摘要。完整系统没有给出可评分答案，12 项预注册 LoCoMo 机制对照也没有启动。本文没有以零分填补缺失值。验证集和模型配置已经冻结，各版本的失败记录独立保留。[故障回执](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71_val_locomo_orsus_full_e027d777594e55f3-failure-details.json)

## 工程结果

| 项目 | 实测 |
| --- | --- |
| 构建、类型与数值 | 正式构建 7/7、构建校验 2/2、三个评测入口严格类型检查通过。独立 50 位十进制数学参考通过 251/251。[产物](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/build-artifacts.docs.log) · [构建校验](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/build-check.docs.log) · [评测类型](../../.artifacts/orsus-v7.1-qa.VyeF36/evaluator-all-final-types.log) · [数学参考](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/math/run.log) |
| 单测与实库 | 110 个文件中 1,228 项离线测试通过，4 项实库用例另计。数据库功能验证另有 49 项通过。构建产物通过了 Cordis、变更日志和 Unicode 引文的真实验证。最后两行 JSDoc 导致两个构建文件字节变化，两个文件的 JavaScript 语法树去注释打印后哈希一致。[单测](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/keyless-product-cze0j4rm.log) · [PG 实库](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/pg-functional-summary.md) · [构建差异](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/executables-docs-syntax.json) |
| 真实生命周期 | 原字面协议 35/37。三个删除场景、五次查询检查均未见泄漏，反馈与第 24 章全流程通过。两项未通过分别要求 `healthy` 和 `mm`，答案使用了“健康”和“毫米”，状态及数值一致。人工复核单列，保留原判分。这一轮约 0.0950456 美元。[用例与评分](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/lifecycle-37-authentic.json) · [用量](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/lifecycle-37-authentic.json.usage.jsonl) |
| 存储变异与负载 | 32/32 个变异被捕获，8 个基线通过。PG 17.12 的 12/12 个负载与索引迁移目标通过。600 次写入、90 次混合读取和 120 次事实整合的 p95 分别为 62.554、41.453、16.471 毫秒；超时和跨租户泄漏均为 0。[变异](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/storage-mutations-v71.json) · [PG 负载](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/postgres-soak-v71.json) |
| 本机发布包 | macOS arm64、macOS x64（Rosetta）、Linux arm64（Colima）及 Linux x64（Colima/Rosetta）均完成实际 Node SQLite 冷启动、迁移、重启和删除后恢复。Windows 两种架构、安装器和 Electron 界面未实测。[目标与环境](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71-exact-release-qa/native-matrix.md) |
| 源码、凭据、文档 | 15 包类型感知 lint 通过，硬编码扫描覆盖 117 个文件。记忆源码及产物七个匹配均属误报，全 Desktop 扫描另有原已存在的易车签名常量。全仓 doc-sync 本次 29 项通过、14 项失败，后续三个失败项修复并通过单项重跑，余下 11 项全仓问题仍存在。[lint](../../.artifacts/orsus-v7.1-qa.VyeF36/oxlint.log) · [记忆扫描](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71-exact-release-qa/gitleaks.memory.final-input.md) · [Desktop 扫描](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71-exact-release-qa/gitleaks.desktop.final-input.md) · [文档日志](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/docs-v7.1/doc-sync-final-20261211T214836Z-5JxyUU/doc-sync.log) |

预设的 37/37 生命周期条件未满足。带本次真实报告执行的完整规范覆盖检查只报告这一项失败，读取归档证据的默认检查通过。V7.1 没有启动冻结发布测试。[当前完整覆盖](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/spec-coverage-current.log) · [检查与证据哈希](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/design-check-report.json)

按 TypeScript 语法记号计数，语义核心为 5,763 行，超过 5,500 行目标 263 行。完整 pipeline 包为 20,456 行，其中包含适配器、公开 API、存储接口与集成代码，比改动前的提交多 2,591 行。声明去重后，相比上一轮盘点减少 892 行。新增同窗口状态变更、引用追踪与精确读者反馈的实现仍有体积成本。[文件级计数与口径](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v71/footprint-final.md)
