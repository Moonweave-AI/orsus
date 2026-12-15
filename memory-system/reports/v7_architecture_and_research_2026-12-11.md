# Orsus Memory V7 架构审查与研究依据

2026-12-11。范围包括原始会话事件、持久化、索引、生成模型接口、检索数学、读者输入及评分。下列论文支持设计取舍。Orsus 的成绩由各次运行产物给出。

## 原始证据与派生事实

真实发言保留说话人、时间和原文位置。事实写入需要确认来源的作用域、内容哈希及 Unicode 范围。相同属性在同一次对话里可以有多个取值，相同句子在不同时间也可以表示不同事件。每个明确声明的替代关系只关闭它指向的状态。旧实现会提前淘汰同一属性的较早值，桌面提取还可能将模型摘要重新登记为直接发言。这两种做法都让后续读者无法追溯原始证据。

AnchorMem 分开了检索线索和读者使用的原文。Memora 同时保存抽象表示和原始情节。Graphiti 对相同关系、受反驳的关系及后到的事件采用不同的时间处理。三者分别对应如何找到证据、如何回到证据、何时结束断言。[AnchorMem 论文](https://aclanthology.org/2026.findings-acl.1736/) · [AnchorMem 实现](https://github.com/szu-tera/AnchorMem/blob/8ec5c23a02ab3c16966ac49d467e9831d8e73898/AnchorMem.py) · [Memora 论文](https://arxiv.org/abs/2602.03315) · [Memora 写入实现](https://github.com/microsoft/Memora/blob/dec3f8f2444eace7004fc084abe1be9f3d88270e/src/memora/builder/chat_memory_builder.py#L162) · [Graphiti 时态关系实现](https://github.com/getzep/graphiti/blob/d34b01a4c3931ee320ced9ac72756075f970d3d1/graphiti_core/utils/maintenance/edge_operations.py)

## 如何检索原文

词法与稠密检索覆盖可见来源和派生事实。在一个检索通道内，同一证据版本只贡献一次最佳名次。交叉编码器与其他通道按名次融合。已找到的事实可引向相关实体及原文。图扩展受作用域、来源、时间和计算预算约束。对精确名称无法连通的候选，系统在当前请求内嵌入有原文支持的名称，按命名空间建 VP 树，只查询重启节点的有限个近邻。稠密相似度和段落出现关系决定重启权重。近邻边只改变排序。引用仍须指向当前可读的原始证据。名称未出现在候选集中时，图本身无法找回它。可将 `ppr_synonymy_max_neighbors` 设为零，在同一批问题上测量近邻边的贡献。[VP 树实现](https://github.com/Yomguithereal/mnemonist/blob/0.40.8/vp-tree.js)

HippoRAG 2 展示了带段落节点的个性化 PageRank，MRAgent 用中间证据导航到原文，AutoMEM 比较了不同场景中的原文访问与索引访问。PageRank 的重启分布、出边归一化和悬挂节点处理都必须保持概率总量。可表示范围内的边权整体缩放不能改变解。[HippoRAG 2](https://arxiv.org/abs/2502.14802) · [HippoRAG 实现](https://github.com/OSU-NLP-Group/HippoRAG) · [MRAgent，ICML 2026](https://proceedings.mlr.press/v306/ji26d.html) · [MRAgent 原文访问](https://github.com/Ji-shuo/MRAgent/blob/7441506db984b7c4da32e8dbeb2527f2e351270a/agent/tools.py) · [AutoMEM，IJCNLP-AACL 2026](https://aclanthology.org/2026.aacl-long.211/) · [RRF 原论文](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf) · [PageRank 数学综述](https://arxiv.org/abs/1407.5107)

## 读者实际看到什么

会话级摘要接受单条来源，也接受只产生原文而未产生派生事实的会话。读者可以同时看到当前事实和带日期的旧叙述。旧段落中常有独立且仍然有效的信息。历史断言需要逐个验证修订号、作用域和来源撤销状态。检索命中、读者实际看到、引用支持陈述、最终回答正确，是四种独立的观测量。

Mastra 的观察者和反思器分别负责记录与压缩。EverMemOS 的事件组织、StructMem 的事件结构和 MemR³ 的证据缺口状态分别提供可比较的设计。MAPE 的原文消融在作者指定的读者与数据上改变了成绩。RENDER 与 CoRA-Bench 分别控制输入形式与 token 预算。以上研究的结论都有具体的实验条件。[Mastra 观察者](https://github.com/mastra-ai/mastra/blob/main/packages/memory/src/processors/observational-memory/observer-agent.ts) · [EverMemOS，ACL 2026](https://aclanthology.org/2026.acl-long.2125/) · [StructMem，ACL 2026](https://aclanthology.org/2026.acl-short.12/) · [MemR³](https://arxiv.org/abs/2512.20237) · [MAPE 原文消融](https://arxiv.org/html/2611.17068v1#A4.SS3) · [MAPE 实现](https://github.com/ash-ding/MAPE/blob/9d356362094b1048a05655002059a191c8ff3d22/programs/mape_a/memo.py) · [RENDER 预印本](https://arxiv.org/abs/2608.23568) · [CoRA-Bench 预印本](https://arxiv.org/abs/2611.10238)

## 比较条件

两项十月预印本在不同设置中发现，直接检索原始对话可以追平或超过多个复杂记忆系统。V7 增设直接检索原文的对照条件。对照需要相同的问题、源历史、嵌入、重排、读者、评分器和输入上限，并分别报告写入成本及查询成本。[Raw-RAG](https://arxiv.org/abs/2610.30755) · [原始历史检索的受控比较](https://arxiv.org/abs/2610.24671) · [预算与保留或压缩的交互](https://arxiv.org/abs/2607.17545)

只有数据版本、覆盖范围、模型、评分协议和未完成样本处理可比时，第三方结果才支持直接排序。同一对话的多个问题共享来源，应按独立对话估计不确定性。手头四道中文验证题，每错一题就相差 25 个百分点，无法据此确认 95% 的总体准确率。运行记录还需保留缺失的来源标签、模型回执、评分失败、降级通道和费用。最终冻结评测须满足六套验证的质量和写入成本条件，并在既定授权范围内执行。[LoCoMo 原论文](https://aclanthology.org/2024.acl-long.747/) · [LongMemEval 原论文](https://arxiv.org/abs/2410.10813)

### 近期研究与复现边界

以下结论截至 2026-12-11。论文预印本、作者报告和独立复评分都保留各自的实验条件。本节核对了公开方法与实现，未重复运行这些评测。

- **压缩后按标识符恢复原文。** 12 月 8 日的 Context Bookmarking 预印本先保存原始工具输出，再把它从活跃上下文换成可由 `load(id)` 精确读取的引用。以 Sonnet 4.5 和 32K 上下文运行时，相对最强的不可恢复对照，TerminalBench 2 和 BrowseComp-Plus 分别高 5.6 和 3.9 个百分点，两个 SWE 任务集上的差距较小。BrowseComp-Plus 的同存储消融显示，精确回读为 73.4%，BM25 搜索为 71.9%，重新调用原工具为 71.7%。对 V7 而言，检索先发现证据，版本与位置标识再定位当时的原文，回读仍须遵守当前授权和删除状态。恢复仍依赖模型在摘要里找到并操作引用。这些数字衡量长任务完成率，适用范围与跨会话问答不同。[论文方法与消融](https://arxiv.org/html/2612.12493v1)
- **在写入与检索之间保留可核对的来源。** 11 月的 SoMem 从可编辑文档生成图、时间线和近期视图，并在查询时按需读取原始证据。Leto 从派生事实回读来源，在其 LongMemEval-S 设置下取得 73.20%，原文 RAG 为 66.40%，每题平均读入的记忆分别为 1,185 和 9,813 token。Leto 在 LoCoMo 低于同一研究的原文 RAG，作者追查到部分失分来源没有被任何事实索引指向。V7 因此需要让原文自身可检索，并分别观测写入遗漏、检索遗漏和读者误答。另一篇 11 月预印本用固定答题生成器组合两个独立蒸馏的 3B 策略，在其 LongMemEval 设置由 36.23% 提高到 73.11%。这个对照说明写入表示与后续检索策略需要配对验证，不能用该分数推断不同模型、预算或评测集下的名次。[SoMem 方法](https://arxiv.org/html/2611.11929v1#S2) · [Leto 表 3 与限制](https://arxiv.org/html/2611.33005v1#S5.SS4) · [独立蒸馏研究](https://arxiv.org/html/2611.30230v1)
- **单独检查操作者实际看到的状态。** 11 月的 LEDGER 将事实提取交给模型，由显式规则决定当前值、来源优先和删除，并分别评分进入读者上下文的证据与答案。作者的 210 道 LongMemEval-S 分层题有 10 道与选型试验重叠。12 月的 DejaVuBench 用任务验证器衡量代理的操作结果，在数百个连续任务中比较有记忆和无记忆的代理。其 APIArch 上，GPT-6.1-Sol 的相同模型对照为 72.17%（无记忆）、32.42%（文件记忆）和 79.42%（Mem0），均是三次种子运行的均值。可迁移的检查是按经过验证的动作结果追踪经验，独立报告任务完成率、跨种子波动和读入 token。[LEDGER 实验](https://arxiv.org/html/2611.20927v1#S4) · [DejaVuBench 附录表 7](https://arxiv.org/html/2612.10884v1)
- **拆开作者自测、同配置重跑与独立复评分。** Agent Zero Memory 报告 LongMemEval-S 95.60%（500 题，GPT-5.5）和 LoCoMo 约 93.60%（1,540 题，前四类，Sonnet 5），横向表采用各系统此前公布的最佳结果。论文的同配置消融支持混合检索，但未隔离三个存储的各自贡献。公开的同名 Agent Zero `_memory` 实现可核查到带阈值的 FAISS 查询和定期注入，其代码无法复现论文描述的 PostgreSQL 三路代理检索。12 月 LongMemOS 报告完整 LongMemEval-S 95.40%（477/500），LoCoMo 从前四类 92.86% 降至全五类 86.61%。其公开包可重新汇总已发布判分，原始提示未公开，无法独立重放。稿件的横向参考沿用原论文口径，这些差距无法建立同模型的系统排名。[Agent Zero 论文 §§4–5](https://arxiv.org/html/2608.29606v1#S4) · [公开 FAISS 源码](https://github.com/agent0ai/agent-zero/blob/a6e41ca5330af21371f15fc62798f09f0393eedb/plugins/_memory/helpers/memory.py#L343) · [公开召回源代码](https://github.com/agent0ai/agent-zero/blob/a6e41ca5330af21371f15fc62798f09f0393eedb/plugins/_memory/extensions/python/message_loop_prompts_after/_50_recall_memories.py#L211) · [LongMemOS 表 2–3](https://arxiv.org/html/2612.04831v1#S4)
- **公开对照也有不同统计口径。** Prosus MemEval 的公开 LongMemEval 表使用 102 道分层样本、GPT-4.1 答题和 GPT-4o 二值评分；LoCoMo 表另外采用 GPT-5.2 的三维均分。Redis 作者报告 Remis 混合原文分段检索加 Instruct 提取为 86.5%（任务平均）；其可检查的 v1 runner 会持久化逐题答案、检索和错误，Redis 适配器对接独立的长时记忆搜索接口。托管服务内部写入、索引维护和账单需要单列。11 月 29 日的独立技术报告用公开的 50 组逐题答案交叉评分，未重跑记忆系统；同一批答案的 LoCoMo 首位在 15 种配置中的 11 种发生变化。复评分可以检验判分口径，归因于记忆架构仍需固定检索、答题器、评分器与预算后重跑。[MemEval 结果](https://github.com/ProsusAI/MemEval#longmemeval) · [MemEval 评分源码](https://github.com/ProsusAI/MemEval/blob/807ae6d7d8a5b76f6fe964d5a581d96c036e2ac4/src/agents_memory/evaluation.py#L144) · [Redis 作者报告](https://redis.io/resources/agent-memory-benchmark-report/) · [Redis runner](https://github.com/redis/agent-memory-server/blob/843d2078830f7297882316efb1aae0fb7ae1481f/agent-memory-benchmark/src/agent_memory_benchmark/benchmark/runner.py#L181) · [Redis 适配器](https://github.com/redis/agent-memory-server/blob/843d2078830f7297882316efb1aae0fb7ae1481f/agent-memory-benchmark/src/agent_memory_benchmark/memory/redis_agent_memory_store.py#L79) · [独立复评分](https://vbcherepanov.com/papers/who-wins-depends-on-who-judges.pdf)
- **LongMemEval-V2 单列规模与时延。** 该基准包含 451 道人工编写的题，原始多模态网页代理轨迹约为 25M–115M token。核心任务包括静态状态、动态变化、流程、环境陷阱及错误前提。官方代码固定 Qwen3.5-9B 读者，榜单同时考察准确率和检索时延。论文 Small 上的 AgentRunbook-C 为 74.9%／108.3 秒。Supermemory 自报的检索配置 67.2（约 20K token／题）与 SMFS 代理配置 84.0 是不同运行点。厂商页面未给出足以复现 84.0 的同配置逐题产物。Orsus 文本子集只支持子集结论，完整比较需冻结轨迹和模态、读者、查询预算及准确率—时延计算方法。[V2 原论文](https://arxiv.org/html/2605.12493v1#S3) · [官方运行源码](https://github.com/xiaowu0162/LongMemEval-V2/blob/2cc8c540bdb87fe6761629b585e727e1c4704520/evaluation/run_eval.py) · [官方榜单协议](https://xiaowu0162.github.io/longmemeval-v2/) · [Supermemory 自报结果](https://supermemory.ai/research/less-context/)

## V7 验证故障与 V7.1 修正方向

2026-12-11 的认证验证记录对应修复前的 `pipeline.v7`，见 QA 摘要 `v7-primary-before-repair-summary.json`。中文验证集的 Full 和 Raw 均为 4/4。LoCoMo 两次构建请求在 `retain_split_exhausted` 后失败，未进入评分。LongMemEval V2 Small 的六个 Full 来源组中有两个因 `reconciliation_plan_invalid` 未完成构建，四组进入评分。Raw 未开始，整套没有配对分数。三次运行记录了 0.3810672 美元的估算费用，未报告的费用不在该数字内。其余三套验证和预注册 LoCoMo 机制对照没有发出请求。发布仍处于暂停状态。

两个故障发生在回答之前，暴露出两种不同的耦合。原文已经持久化，派生提取在拆分耗尽后却可能阻止这段可读证据进入检索。事实协调还需验证模型选中的操作、目标版本和引用。一条无效决策不应让后续阶段默默丢失同一来源组的证据。

V7.1 的设计目标是让授权范围内的原文段落保持可检索，分别记录派生提取、协调和重试的结果，并继续拒绝无效操作及其引用。恢复路径需要保留来源与删除约束，也需要核对中断后重放是否重复写入或呈现已撤销的证据。V7.1 成绩仍待验证。下一次认证比较使用新运行 ID，分别记录各版本的构建完成情况、评分分母和费用。[验证协议](../eval/v7-validation-protocol.md#v7-baseline-and-v71-retest)

## 存储与验证

写入窗口从会话日志读取连续记录，原文以较短的段落建立索引。协调模型在一个窗口内共享一份候选事实表，每项操作只能引用实际分配给它的候选。原文、生成计划和已完成操作分别留有持久化记录。写入中断后可以复用已经确认的模型决定。反思写回前核对所读事实和摘要的修订；在模型生成期间发生更正时，较晚返回的旧摘要不能覆盖新状态。

对于“在某一天，按当时已经知道的信息回答”这一类读取，事实、图邻居和日志分别核对生效时间、记录时间与来源撤销。读者收到的历史链保留当时的真实修订和出处，明确区分后来发生的状态变化与对早先说法的纠正。当前会话工作状态有独立的读取接口，不会混入历史上下文。验证用的两个读者输入使用相同的 `o200k_base` 编码计算最终呈现文本，供应商结算的系统提示和输出费用另行计量。

PostgreSQL 使用受 RLS 约束的应用角色。SQLite 验证授权范围、实际修订号和来源撤销状态。原始数据及派生数据的删除须覆盖索引、缓存和备份恢复。产品与评测使用相同的任务 schema 校验模型输出。持久化服务初始化失败时，调用者必须能判断写入是否发生。数学精度、本机时延和范围隔离的验证，分别独立于问答成绩和跨平台发布验收。
