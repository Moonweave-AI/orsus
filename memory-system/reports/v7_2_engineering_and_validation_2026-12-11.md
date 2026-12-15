# Orsus Memory V7.2 验证记录

中文验证集 4 题双方全对。LoCoMo 两段长历史中，完整系统只有一段完成，共 10 题。在这 10 题的相同来源、相同读者和相同严格评分下，完整记忆得到 80%，原文检索得到 60%。另一段构建失败，而且已经完成的一段写入成本超过上限。因此这次比较没有达到预注册的发布标准。[冻结结果与分母](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72-checkpoint-final-primary.json) · [封存回执](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72-closed-comparison/closure.json)

## 按同一来源配对

| 验证集 | 完整记忆 | 原文检索 | 配对结果 | 计量估算，美元（完整 / 原文） |
| --- | --- | --- | --- | --- |
| 中文 | 4/4 已评，100% | 4/4 已评，100% | 2 段历史，平均差 0 个百分点 | 0.0296896 / 0.0020084 |
| LoCoMo | 10/20 已评，80% | 20/20 已评，70% | 1 段历史，80% / 60% | 0.5803060 / 0.1686788 |
| LongMemEval-S、V2 Small 文本子集、MemoryAgentBench Accurate Retrieval、Conflict Resolution | 58 题未启动 | 58 题未启动 | 无可配对的题目 | — |

中文完整记忆每段历史平均写入估算为 0.0111844 美元，平均呈现 811.5 token，原文为 199.5 token。LoCoMo 原文每题平均呈现 20,159.65 token。完整记忆成功历史的写入估算为 0.313448 美元，上限为每段历史平均 0.25 美元。另一个历史已计入支出，验证桥返回 HTTP 500，原因是追加失效操作引用了组外已占用的前序版本。缺失覆盖如实保留，两个 LoCoMo 分数不能直接相减。四项主验证运行已计量部分合计 0.7806828 美元。中文读者 v4 在逐字相同的证据包上也得到 4/4，独立费用 0.0031376 美元。LoCoMo 的十二个机制对照未启动。[程序包与协议绑定](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v7.2-study-release-binding.json) · [读者对照](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/same-pack-v4-closed.json)

## 工程结果

- 正式构建通过 7/7，测试签名补齐后的构建校验通过 2/2。112 个离线用例文件共 1,240 项通过，十三个实库变体由独立 PostgreSQL 流程覆盖相应路径。实库流程通过 69 项选定检查，另有构建产物和变更日志验证。评测 Python 用例通过 58/58，六个 TypeScript 评测入口严格检查通过。[构建](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/build-artifacts.log) · [构建校验](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/build-check-2.log) · [离线测试](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/keyless-product-k8jw4ncg.log) · [实库范围](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/pg-functional-summary.md)
- 独立数值参考计算通过 251/251。34 个 SQLite 和 PostgreSQL 变异全部被捕获，九组原始基线通过。PG 17.12 压力与双索引迁移通过 12/12，600 次写入、90 次混合读取、120 次事实整合的 p95 分别为 60.488、32.919、15.549 毫秒，未观察到超时或跨租户泄漏。[数值结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/math/run.log) · [变异](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/storage-mutations-v72.json) · [负载](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/postgres-soak-v72.json)
- 真实模型生命周期完成全部 37 项，沿用字面评分得到 35/37。两个未通过项分别将 healthy 表述为“健康”、用评分表未列出的中文句式指出缺乏人员调动证据。三个删除案例的五次查询均未见泄漏。生命周期与独立合成实验合计估算 0.1047244 美元。[生命周期](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/lifecycle-37.q4DPUSTf/lifecycle.json) · [用量交叉核对](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/lifecycle-37.q4DPUSTf/reconciliation.json)
- 四个 Node SQLite 发布目标通过实际启动、迁移、重开及删除后恢复，Windows 两种架构未实测。记忆包扫描未确认凭据，另外的 Desktop 全量扫描仍有先前存在的易车签名常量。硬编码检查符合当期基线，留有一处非 const 类型断言。冻结版本 lint 尚有两个超长行。文档聚合 32 通过、11 失败。按固定 11 文件口径，语义核心 6,086 行，比 5,500 的目标多 586 行。[发布验证](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/release-qa/native-matrix.md) · [凭据扫描](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/release-qa/gitleaks.desktop.final-input.md) · [工程结果](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/design-check-report.json) · [代码规模](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/footprint.md)

## 下一版需要解决的真实缺陷

独立工作站合成案例经历两次 SQLite 重启。第二、第三次分配有正确的生效区间和来源，第一次分配仍然开放，在当前查询中与第三次分配同时出现。模型将地点写进属性名，将生效日期写入属性值，还把最初断言中的排他关系套在后续陈述上。成功的重放测试没有发现这类语义错误。随后静态复核还发现公共历史读取混用了有效时间和记录时间，某些旧备份也没有足够的信息重放结束依据被撤销后的边界。后续版本需要分别验证这些行为。[工作站案例](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v72/synthetic-wire.p29dyQCQ/assignment-live-39f787b9-626f-403e-914e-839e983891fd/evidence.jsonl)

## 独立对照与可外推的范围

11 月公布的 Agent Memory Leaderboard 第二轮把文本、编码和多模态分开排名。参赛者只提供写入和搜索，平台固定读者、执行器和评分。开源文本赛道第一名 Resurface（61.22）保留说话人、时间、会话和原始轮次，以稀疏和稠密检索融合，单独返回相邻轮次。这个结果支持在 Orsus 实验中保留同预算的原文检索对照。它的文本输入预算为 117,760 token，本地实验为 48,000 token，两个分数无法直接换算。[官方赛制与结果](https://github.com/AML-memory/agent-memory-leaderboard#-how-aml-evaluates) · [Resurface 实现说明](https://github.com/lilysttail/Resurface#how-it-is-built)

ACL 的 Memora 评测把“使用已撤销的记忆”计入 FAMA 错误。在 Orsus 的写入试验中，逐个检查状态的生效区间，同时查询过去状态和当前状态，能捕获单看最终答案会遗漏的覆盖错误。ICML 的 MemoryArena 还要求跨会话复用动作经验，AMA-Bench 单列状态、操作和工具输出组成的长轨迹；EvoMemBench 的 15 种方法比较也观察到知识题与执行题受益于不同表示。本次六套文本问答结果和反馈／删除测试各有适用范围，编码代理、多模态和跨会话任务完成率需要相应的独立实验。[ACL Memora](https://aclanthology.org/2026.findings-acl.1337/) · [ICML MemoryArena](https://proceedings.mlr.press/v306/he26am.html) · [ICML AMA-Bench](https://proceedings.mlr.press/v306/zhao26bs.html) · [EvoMemBench](https://arxiv.org/abs/2605.18421)
