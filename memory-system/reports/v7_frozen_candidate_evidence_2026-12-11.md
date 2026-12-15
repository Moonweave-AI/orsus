# Orsus Memory V7 初次冻结的测量结果

本报告对应 `pipeline.v7`，评测桥 SHA-256 为 `52780f9b42b0725eb97afaf6197bbf8c9f7e079dd5059d161092758f6b1e1c8e`。读者、评分器和生成式记忆角色均使用 `gpt-4.1-mini-2025-04-14`。可复核的模型版本、计量与已评分分母见[运行汇总](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v7-primary-before-repair-summary.json)。V7.1 的实现与后续结果另计。

## 问答质量与费用

| 认证验证集 | 完整记忆 | 原文检索 | 已记录估算费用（美元） |
| --- | --- | --- | ---: |
| 中文，4 题 | 4/4 | 4/4 | 0.030866 |
| LoCoMo，20 题、2 段历史 | 2 段均在写入时失败，0 题进入评分 | 未启动 | 0.0578464 |
| LongMemEval-V2 Small，文本子集 6 题 | 已评分 4 题，其中 2 题正确；另 2 题在写入时失败 | 未启动 | 0.2923548 |
| LongMemEval-S，12 题 | 未启动 | 未启动 | — |
| MemoryAgentBench Accurate Retrieval，20 题 | 未启动 | 未启动 | — |
| MemoryAgentBench Conflict Resolution，20 题 | 未启动 | 未启动 | — |

这三套共计 0.3810672 美元。V2 的四个完成项包含两项程序评分和两项严格模型评分，各有一项正确。完整覆盖率是 4/6，没有可配对的原文检索结果。中文四题来自两段历史，完整记忆的平均读者上下文约 878 token，原文检索约 200 token。使用相同四份已呈现证据重测 v4 读者，v4 和 v5 均答对四题，复评分另计 0.0034192 美元。[中文配对报告](../../.artifacts/orsus-v7-validation/reader-control/paired-available.json)

LoCoMo 的 25 次模型调用共使用 92,704 个输入 token 与 14,343 个输出 token。两次历史构建均未完成。检查冻结的传输实现发现，调用方未启用原生严格 schema，兼容路径也遗漏了请求中的 JSON 对象格式。旧回执未记录最终校验字段，无法据此定位某个字段为历史失败的原因。V2 的两次构建均在模型生成之后被事实变更校验拒绝，旧运行同样缺少具体行及原因。预注册的 12 组 LoCoMo 机制对照尚未调度。[V7 运行范围与哈希](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v7-primary-snapshot-closure-match.json) · [机制对照设计](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v7-locomo-ablation-plan.json)

## 工程验证

| 项目 | 本版本实测 |
| --- | --- |
| 构建及类型 | 产物构建 7 项及后续构建校验 2 项通过。[产物构建](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/build-artifacts-pg-verified.log) · [构建校验](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/build-check-pg-verified.log) |
| 离线单测 | 98 个文件、1,006 个用例通过，另有 3 个实库用例从该运行排除。[完整日志](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/keyless-unit-isolated-final-jh4qyu3t.log) |
| PostgreSQL 实库 | 41 项迁移、RLS、并发、删除与恢复验证及 5 个流水线验证通过。另有 3 项使用本机 MPS 模型。五项绑定其他云供应商的流水线用例未执行。[用例与选择条件](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/pg-functional-summary.md) |
| 删除与存储变异 | 一次隔离执行中，SQLite 16/16、PostgreSQL 13/13 个变异均被检测，7 个未修改对照通过。[变异明细](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/storage-mutations-current.json) |
| 数学 | 独立数值参考的 251 项检查通过。[数值误差](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/math-oracle.log) |
| 并发与恢复 | PG 17.12 上 12/12 项通过。600 个写入、90 个混合读取、120 个事实整合的 p95 分别为 70.112、69.455、16.227 毫秒。观察到 0 次超时与跨租户泄漏。此处测量存储操作，有模型参与的端到端问答时延须单独测量。[原始统计](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/postgres-soak.json) |
| 桌面打包 | macOS arm64、Node 26.12.0 上完成冷启动、旧库两条事实迁移、重复启动和删除后恢复。其余五种 OS/架构缺少本次实机结果。[本机发布包验证](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/desktop-memory-release.macos-arm64.final-input.log) |
| 源码审查 | 13 个包通过类型感知 lint。硬编码规则扫描 112 个文件。记忆范围 Gitleaks 扫描检查了 495 个源文件与 981 个构建文件，7 个匹配均经复核为误报。Desktop 更大范围另有既存的易车请求签名常量，其服务端权限未经核实。[lint 日志](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/oxlint-final-source.log) · [记忆扫描](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/gitleaks.memory.final-input.md) · [Desktop 扫描](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/gitleaks.desktop.final-input.md) |
| 文档 | 全仓 doc-sync 初次 30 项通过、13 项失败。修复后导出 JSDoc 与文档规范单项重跑通过，其余 11 项仍待解决。[全量日志](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/docs-postfreeze/doc-sync.log) |

最初的付费生命周期验证在第 22 项遇到虚构的上下文包 ID，前 21 项中有 20 项通过，1 项缺少期望的原词，已记录估算费用 0.073926 美元。修复测试布置后，独立实库用例通过 12/13，唯一失败项是正向反馈已经提交，但实际使用事实的效用字段仍为空。后续实测使用真实读者回执，并将逐项断言和费用写入独立文件。[实库复现](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/lifecycle-feedback-fixtures-ready.json)

V7 没有产生完整的六套验证结果，冻结发布测试集未打开。先前运行的费用、V7 的付费生命周期、同包读者复评分及 V7.1 的测量均单独记账；上述验证数据不足以给出公开榜单排名。
