# OrsusMem V8 原文、时间与读者证据

本报告对应 `s2/integration` 工作树的 `pipeline.v8`。外部实现的提交、评测适配器及论文消融分别见[源码对照](v8_source_systems_2026-12-12.md)和[证据选择研究](v8_evidence_selection_2026-12-12.md)。架构说明和最终测量使用独立记录。

## 七个主要对照

| 目标系统 | 本地实现与需要验证的差异 |
| --- | --- |
| EverMemOS | 分开衡量事件形成、跨会话聚合和回到原文的能力。V8 可在一次写入中把同一 MemCell 内互不重叠的原句归入多个场景，每个场景可继续接纳其他会话的事件。这些归属和本次线索更新在同一事务保存。事件形成仍受写入窗口和实际呈送给模型的原句约束，遗漏的话题可以从原文检索找回。 [ACL 论文](https://aclanthology.org/2026.acl-long.2125/) · [场景写入](../../packages/experimental/memory-pipeline/src/reflect.ts) |
| Attemory | 比较按问题和原文联合打分、按日期和发言顺序重建。Attemory 在各段模型 KV 上执行查询，V8 在稀疏候选上传入单段及有明确关联的原文组，使用交叉编码器比较。两者的计算范围与模型能力不同。 [作者 LoCoMo 协议](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LoCoMo.md) |
| Mastra OM | 比较新内容如何替换已覆盖的上下文。V8 在同一场景更新时从旧、新原句中选取有界线索，保留每个线索的原文位置，普通读者最终看到原文。Mastra 可以直接用压缩观察代替覆盖的对话，长历史和小预算最容易暴露两者差距。 [作者研究说明](https://mastra.ai/research/observational-memory) |
| Resurface | 对标真正的 `submission-1` 原文发言索引、稀疏与稠密检索、直接命中与相邻发言的顺序。V8 将单段和有依据的关联组分别交给重排器；未得到重排席位的原始候选仍保留。 [提交源码](https://github.com/lilysttail/Resurface/tree/89fcdbb85f7cb28df5a8a956f70c617a0797e1bb) |
| Mnemotree | 对标获奖的 v1.0.0 原文片段标识、持久化、混合检索及紧凑打包。V8 对同一段原文按显示区间消除重叠，分开保留作者、时间或事件不同的独立材料。 [提交源码](https://github.com/kurcontko/mnemotree/tree/02aefee00eed5c8244e84b3fea13b9ef6728e823) |
| MRAgent | 比较从线索取回中间证据、再关联其他事件的效果。MRAgent 原生使用工具与回答模型交替推理；V8 沿受授权的事实和场景关系重建证据，使用一次有界重排。评测须标出端到端读者及工具预算。 [ICML 论文](https://proceedings.mlr.press/v306/ji26d.html) |
| AnchorMem | 对比原子事实用作检索锚点、答案返回到原始上下文的效果。V8 的有效时间与记录时间共同约束锚点能否带回特定原句。匹配评测须从完整授权会话建库，禁止使用标准答案的证据标注选择输入会话。 [ACL Findings 论文](https://aclanthology.org/2026.findings-acl.1736/) · [作者评测入口](https://github.com/szu-tera/AnchorMem/blob/8ec5c23a02ab3c16966ac49d467e9831d8e73898/main.py#L130-L136) |

## 从写入到读者

```mermaid
flowchart TD
    A[已授权的原始事件] --> B[事务内保存事件、原文区间和词法索引]
    B --> D[原文向量索引]
    B --> E[带来源的事实版本和场景成员]
    Q[问题、授权范围、有效时间、记录截止时间] --> F[词法与向量候选]
    D --> F
    E --> G[回到原始事件及其精确区间]
    F --> H[按来源合并和查询重排]
    G --> H
    H --> I[重新读取可见原文]
    I --> J[在共同预算内选取并依原序呈现]
    J --> K[保存读者正文摘要、显示区间和物理来源]
    K --> L[回答、核对引用和反馈]
```

### 写入

V2 文本保留提交的字符和换行，内容摘要绑定实际字节，等价重试单独使用规范化摘要。旧 V1 的来源区间仍对应历史库里已保存的文本。一次原文追加记录谁说了什么、会话顺序、事件发生时间和系统接收时间。写入事务保存可逆的原文片段及其 Unicode 码点范围。可配置的片长独立于模型写入窗口。原始身份在幂等重试中保持稳定，内容摘要绑定同一版本。没有正文的定位记录有单独的写入状态。SQLite 和 PostgreSQL 使用同一对外证据标识。 [观察记录](../../packages/experimental/memory-pipeline/src/observation.ts) · [SQLite 原文存储](../../packages/experimental/memory-embedded/src/layer0.ts) · [PostgreSQL 迁移](../../packages/experimental/memory-pg/src/migrations/023_source_passages.ts)

原文入库后可以进行词法检索。向量编码和模型抽取各自记录进度，写入回执分别描述原文可检索性和派生状态。Writer v14 收到由运行时分配的片段引用，可以将断言、支持更新的原句以及后继断言绑定到不同依据。更新事实需要通过主体、时间及前驱版本核对。未派生的来源以 `source_only` 记录，仍可直接找到。如果模型没有为一个更新找到充分证据，其前驱不会因此获得新的支持。 [派生与恢复](../../packages/experimental/memory-pipeline/src/retain.ts) · [事实协议](../../packages/experimental/memory-pipeline/src/adapters/structured-task.ts) · [原文向量](../../packages/experimental/memory-pipeline/src/source-embeddings.ts)

### 查询与归属

问题携带获准命名空间、有效时间和知识截止时间。对时间点查询，事实版本要同时满足有效区间和记录区间，结束边界为开区间。原文事件按自己的发生与接收时间筛选。一个后来记录的事件可以包含关于更早状态的陈述。此时只有在知识截止点已经可见、在目标时间有效、且来源哈希和字符范围均吻合的事实，才能把对应摘录带回查询。该摘录引用的是当时说过的话，答案仍需辨明说话者、所述主体、计划和更正。 [时间语义](../../packages/experimental/memory-embedded/src/lexical.ts) · [精确区间复读](../../packages/experimental/memory-pipeline/src/source-evidence.ts)

事实、跨会话场景和图中的关联均可提议原文。跨会话场景采用独立成员记录，某个成员被检索到时，可以通过同一主题查回其他会话中的原始事件。不同入口贡献同一区间时，合并其检索通道名次。相同措辞出现在不同事件、说话者或时间时仍能分别寻址。当候选与相邻发言共同进入交叉编码器时，系统记录实际打分的原文组。Compose 必须能在预算内一起展示其中尚未展示的区间，才采用该组。交叉编码器的 logit 决定候选最终顺序。受预算限制、模型不可用及时限中止均需要独立记录。 [场景](../../packages/experimental/memory-pipeline/src/scene-navigation.ts) · [图](../../packages/experimental/memory-pipeline/src/recall-graph.ts) · [候选合并](../../packages/experimental/memory-pipeline/src/recall-ranking.ts) · [检索](../../packages/experimental/memory-pipeline/src/recall.ts)

同一原始段落可能既被场景成员引用，也被压缩后保留的线索引用。场景检索按原始段落分配候选名额，各线索仍保留自己的字符范围。发布场景时，成员和紧凑线索按各自的实际原句编码，相同正文在一次写入中只编码一次。替换线索时同时清除旧正文的向量，以免检索仍按已替换的语义命中。 [场景写入](../../packages/experimental/memory-pipeline/src/reflect.ts) · [来源归并](../../packages/experimental/memory-pipeline/src/scene-navigation.ts)

### 呈现与验证

Compose 在读者预算内选取证据并按时间与会话顺序重组，标明说话者、角色和时间。重叠区间只展示一次。每个摘录均能映射回不可变原文及其在最终正文中的位置，包含原文范围、显示范围、归属头范围、摘录哈希和整段正文摘要。事实证明所依赖的导航 ID 可单独记录。用户要求结构化事实时可显式请求事实版本。普通读者只消费颁发给自己的证据。对原始记录的标记仅表示已保存这段话，文本中的陈述仍需读者或引用核对另行判断。删除、权限或证明版本的并发变更可能使候选在最终发放时失效。引用核对和反馈须使用实际展示给该读者的证据。 [呈现](../../packages/experimental/memory-pipeline/src/source-pack.ts) · [发放](../../packages/experimental/memory-pipeline/src/compose.ts) · [引用](../../packages/experimental/memory-pipeline/src/citations.ts) · [反馈](../../packages/experimental/memory-pipeline/src/feedback.ts)

## 效果的证据边界

令 H 为允许读取的原始历史，Q 为问题，M 为只从 H 计算的记忆。在给定 H 和 Q 后，M 不再携带关于答案 Y 的独立信息时，由条件数据处理不等式可得 I(Y;M|Q) ≤ I(Y;H|Q)。重构有价值的条件，是在真实读者和计算预算内找到并正确使用原本会错失的证据。原文完整率、候选命中率、实际送到读者的证据、答案正确率分别测量。两条证据联合才能回答的问题不能用独立相关度证明充分；过时陈述即便相关，也可能损害读者表现。 [证据选择、互补性和受控比较](v8_evidence_selection_2026-12-12.md)

最终比较需分别报告预定样本、已交付覆盖、独立严格判分、配对成绩及按历史聚类的不确定性。对比模型、题目、时间、角色、有效预算和评分协议不同的公开分数时应保留这些差异。检索的模型 token 和读者的正文 token 有独立上限；同样的上限也可能产生不同实际消耗。训练新的集合效用函数需使用独立训练历史与任务奖励，当前交叉编码器本身没有给出最终答对概率。 [本地评测实现](../eval/runner/eval_runner.py) · [同行系统的评测口径](v8_source_systems_2026-12-12.md)

### 原有对照与此次比较

V7.5.2.1 的前五套验证集原定 70 题。两组 MemoryAgentBench 历史在写入阶段超时，余下 12 组历史、50 题可以与原文 RAG 和 Resurface 按来源及题号配对。严格判分下，Full 为 33.5/50，原文 RAG 为 34/50，适配相同本地编码器的 Resurface 为 35.5/50。Full 对 RAG 有 41 平、4 胜、5 负。这个分母只表示成功配对的答题表现。按整组派生完整的旧交付口径，另计 1/70。LongMemEval-S 和其他未交付的样本均不在这 50 题中。 [历史运行记录](runs/) · [时间、主体与修订审计](../../.artifacts/orsus-v7-qa-20261211T204342Z-MZCv5z/v75-engineering/neutral-workstation-gauge-causal-audit-v75.2.1.md)

V8 验证登记了 6 套、26 组历史、82 题。原文对照、开源实现与完整系统分别从相同的可见历史取得证据。对说话者呈现和派生导航的单因素比较，还须固定同一次写入的实际产物。评测按问题的事件与记录截止点推进，测量耗时和请求时限使用单调运行时钟。阶段耗时、实际见到的原文范围、读者输出与独立评分可分别核查。 [验证协议](../eval/v8-validation-protocol.md)

## 评估前的效果推演

旧版 50 题的差距给出了可核查的数量级。设同一批题上，新架构从旧版失分中追回 G 分、在旧版得分中丢失 L 分。要达到当时 Resurface 的成绩，须有 G − L ≥ 2。若 L 为零，追回 16.5 个失分中的约 12.1% 即可追平。这个关系是同一组旧题的算术，不给出 G 或 L 的概率，也不能直接外推到新版 82 道验证题。公开系统的不同榜单分数没有共同的换算系数。

更高的目标是把同协议的总失分压到很低。在各作者自己的协议下，EverMemOS 的 93.05%、Attemory 的 94.52%、Mastra OM 的 94.87% 分别容许 6.95、5.48、5.13 个百分点的总失分。设 S 为一道题的归一化得分，E 表示读者确实收到了足够的正确证据，包括答题所需的时间和主体关系。则总失分可分解为 Pr(E)·E[1−S | E] + Pr(¬E)·E[1−S | ¬E]。架构既要让 E 常发生，也要让读者在 E 成立时正确利用证据。原始题目只有来源 ID 标注时，不能把命中率直接代入 E。独立双语题另行预登记了充分证据的必要区间和可替代组合。 [EverMemOS 论文](https://aclanthology.org/2026.acl-long.2125/) · [Attemory 评测说明](https://github.com/AttemorySystem/attemory/blob/main/benchmarks/LoCoMo.md) · [Mastra OM 评测说明](https://mastra.ai/research/observational-memory)

| 情形 | 可望得到的收益 | 能推翻预期的结果 |
| --- | --- | --- |
| 写入失败、说话者归属错误、日期前缀和陈述矛盾 | 保留实际说话者、事件与记录时间、逐字原文。派生失败后原文仍可查，回答可以从原话复核相对日期。 | 区间完整、主体和时钟也正确，读者仍答错。需将答题错误识别为使用证据失败。 |
| 短答、指代及跨会话多跳 | 单段和有真实连接的原文组在一次交叉编码中分别打分。多个锚点可以共享同一份跨会话候选，单段有独立成绩。 | 第一阶段漏掉锚点，或把无关成员编在一起，或分组占用有限重排席位导致其他必要证据落选。 |
| 更正、删除和多个主体的状态 | 原始来源、有效区间、记录截止点和授权分别校验。已知事实更正与未知后继分别表示，所展示的证据可逐一定位。 | 查询在早期候选阶段被不可见材料挤出；或修订原句已展示，读者仍选择了旧状态。 |
| 短读者预算、长且重复的历史 | 在同一预算内压缩同源重复，只为实际展示的原文计证据覆盖。通用稀疏与稠密入口允许不依赖派生文本找到答案。 | 近似索引漏召回，过多近重复占满候选，或场景在小预算内没有比直接摘录更合适的组。 |

对同一锚点，如果单段与相关组均送入同一重排器，则两者中较高的分数至少等于单段分数。这个局部关系只适用于已经提交的候选；它没有证明整个候选集合的召回率、证据组对读者的价值或最后的正确率单调上升。顶尖候选的判断依赖于实测能否补回足够多的多跳、更新与归属遗漏，同时控制单跳题上的退化。[候选与重排](../../packages/experimental/memory-pipeline/src/recall.ts) · [读者打包](../../packages/experimental/memory-pipeline/src/source-pack.ts)

运行配置决定了这一推演的范围。完整本地对比使用实际 Qwen 嵌入与 BGE 重排。桌面零下载配置使用词法检索，安装完整本地模型包后才具备稠密召回及交叉编码。即使在同一份代码上，验证环境的成绩也不能代表未安装这些模型的桌面。开源 Resurface 的原版稠密检索与 SQLite 稀疏候选上的近似向量检索有不同的耗时和召回特性，应同时看准确率、实际计算、延迟和超时。 [本地模型运行配置](../../packages/experimental/memory-models/README.md) · [Resurface 提交版](https://github.com/lilysttail/Resurface/tree/89fcdbb85f7cb28df5a8a956f70c617a0797e1bb)
