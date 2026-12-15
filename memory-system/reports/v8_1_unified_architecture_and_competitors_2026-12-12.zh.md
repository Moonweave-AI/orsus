# OrsusMem V8.1（Writer-v16）竞争系统机制分析、统一架构推演与可证伪标准

日期：2026-12-12
适用工作树：`/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-integration`（分支 `s2/integration`）
定位：重构前架构推演与预登记证伪基线（不运行模型、不触发评测、不新增托管费用）。

---

## 一、对八个参考系统的源码级机制拆解

以下逐项基于固定提交源码、实际启用配置、作者评测入口与论文消融回答三个问题：（1）靠什么机制取得收益？（2）该机制在哪些模型、数据与预算下成立或失效？（3）OrsusMem 如何用同一套事件底层架构获得该收益，而非按项目名称堆叠模块？

### 1. Resurface（`lilysttail/Resurface@89fcdbb8`, `submission-1`，AML Cycle 2 文本开源榜 #1: 61.22）

- **真实启用配置与源码入口**：`app/main.py`（`/add`, `/search`）、`core/db.py`、`core/engine.py`、`core/dense_index.py`、`core/store.py`。AML 提交配置为 DashScope `text-embedding-v4`（1,024 维）、关闭 rerank 与英语词干化、开启同会话邻居；本地默认 `bge-small-en-v1.5`。
- **（1）收益机制**：
  1. **无损作用域原文落盘**：按 `(space_id, batch_key#position)` 原样保留角色、事件时间、会话内 turn 序号与原文，零写时摘要失真。
  2. **空间内精确稠密矩阵扫描 + FTS5 BM25 RRF**：每个空间对全部缓存向量做精确点积（无近似 LSH 截断），各取 `max(5 × top_k, 50)` 后融合。
  3. **主命中优先（Primary-Hits-First）与尾部补位**：`/search` 按原相关性完整输出所有主命中；同会话前后 ±1 邻居仅赋予分数 `0` 且去重后补入剩余名额，平台按尾部截断预算时**绝不挤占直接证据**。作者内部测量称邻居补位贡献 `+3.98pp` 证据命中（+10.3% 字符），稠密分支在 LoCoMo-Refined 上贡献 `+10.72pp`。
- **（2）成立与失效边界**：
  - 在 AML 117,760-token 读者预算、`gpt-4o-mini` 读者与显式陈述类问答（高原文直出率）下极具性价比。
  - **失效点**：无显式状态修订与双时间失效语义（旧值与新值同在上下文时完全依赖弱读者自行消解冲突）、无跨会话实体链多跳发现（`A -> B -> C` 若 `B -> C` 与问题词面和单向量距离远则召回失败）、无结构化撤回与依赖闭环。
- **（3）OrsusMem 统一融合方式**：
  - 在 `memory-embedded` 中引入可配置精确扫描阈值 `exactScanMaxVectors`（默认 `8192`），分区向量数在阈值内直接沿主键 `band = 0` 执行 100% 精确 Float32 余弦扫描，彻底消除 4-band 16-bit LSH 导致的 35%–52% 稠密漏召回；大分区自动回退多探针角索引。
  - 在 `recall.ts` 与 `compose.ts` 严格执行主命中优先：移除重排前将 ±1 邻居混入等权 RRF 通道的逻辑，不再用 3 轮窗口替换高排位单条主命中（仅对需前置语境的短/指代回复保留原子问-答组），并返回完整 `[...rerankedShortlist, ...unrerankedRrfTail]` 而非在 36 条硬截断。

### 2. mnemotree（`kurcontko/mnemotree@02aefee0`, `v1.0.0`，AML Cycle 2 文本开源榜 #2: 60.81）

- **真实启用配置与源码入口**：`src/mnemotree/evidence/{server.py,engine.py,chunking.py,store.py,packing.py}`、`docker/aml/config.example.json`。AML 默认原文混合检索（FTS + `sqlite-vec`，1,200 字符切片 / 200 字符重叠，DashScope `text-embedding-v4` 1,024 维），默认关闭写时 atom 与 rerank，`o200k_base` 8,000-token 打包上限。
- **（1）收益机制**：
  1. **精确来源偏移切片与单源主片多样性**：按 `(source_id, start, end)` 定位原文，RRF 候选池 100（高密度空间扩至 300），每源先保一个主切片，避免长消息内部重复片段占满预算。
  2. **先选主命中再局部合并会话邻域**：严格按独立渲染块 token 与拼接正文 token 双计数封顶。
- **（2）成立与失效边界**：
  - 在长文档和长会话切片密度高时显著优于硬截断；其 `>= 65%` 助手占比时偏向用户角色的先验高度依赖特定对话分布，不宜照搬为全局规则。
  - 与 Resurface 相同，默认路径缺乏显式双时间状态更新、历史修订与多跳实体推理。
- **（3）OrsusMem 统一融合方式**：
  - 保留 Orsus Layer 0 基于 Unicode 码点区间 `(observation_id, start_code_point, end_code_point, content_hash)` 的无损切片与非重叠并集渲染（`source-pack.ts`），并将 `rawHeader` 压缩为紧凑合法 JSON（当 `recorded_from === valid_from` 时省略重复 `recorded_at`、单作用域省略重复 `scope`、去除 `.000Z` 毫秒冗余），在保持 100% 字符偏移校验的同时把 4,096-token 包内可承载原文轮数提升约 45%。

### 3. starwingMem（`seuclkzsd/starwingMem@78776106`, `v1.3`，AML Cycle 2 文本开源榜 #3: 60.56）

- **真实启用配置与源码入口**：`service/{server.py,memsys.py,dashscope.py}`。SQLite WAL 落盘原请求、启动重放建内存索引，DashScope `text-embedding-v4` 1,024 维 dense + sparse，16,000-token 窗口扩展，默认关闭 LLM 规划与 reranker。
- **（1）收益机制**：
  1. **Passage-to-Message Max-Pool**：细粒度 passage 分数按 max 聚合回消息，避免长消息稀疏噪声稀释得分。
  2. **会话聚集先验**：按同会话 top-5 融合消息分之和提升强相关会话，并按相关性逐步合并连续原文窗口。
- **（2）成立与失效边界**：
  - 其源码中针对特定题型（偏好/建议先给 Top-20 摘要、日期正则规则、平台 streaming feedback 分支）属于评测耦合补丁，违反通用引擎原则，**明确禁止引入**。
- **（3）OrsusMem 统一融合方式**：
  - 仅吸收通用信息论原则：派生细粒度证据（`Fact` 与 `SceneCue`）通过精确 `source_refs` 回到对应原文 span，而非将粗粒度 25 轮 `MemCell` 的 Rank-1 直接广播给全部 25 条轮次（消除当前 V8 `Full` 在 LoCoMo 来源覆盖从 9/16 跌至 6/16 的核心根因）。

### 4. EverMemOS / EverOS（论文 `ACL 2026`；旧适配器 `8226e06d` / `0f14d05`；现行 `EverMind-AI/EverOS@15e2cece`）

- **真实启用配置与源码入口**：
  - 论文设置：`MemCell` 语义分段 -> `MemScene` 质心聚类（LoCoMo `0.70 / 7天`，LongMemEval-S `0.50 / 30天`）-> 检索只给读者 `Episode`（Qwen3-Embedding-4B + BM25 + Qwen3-Reranker-4B，Top 10 scenes -> Top 10 Episodes，GPT-4.1-mini 读者，3 Judge 盲评）。消融图 4：LoCoMo `93.05 -> 89.16（去场景） -> 81.82（去 MemCell）`；LongMemEval `83.00 -> 79.60 -> 71.20`。
  - 现行 `15e2cece`：`src/everos/memory/search/{manager.py,hierarchy.py}`、`benchmarks/configs/{locomo.toml,longmemeval.toml}`。维护者明确说明论文 scene-first 路径已退出当前版本；现行核心机制为 `atomic_fact -> parent episode` max-pool 层级聚合 + 可选 `llm_multiround`（`deepseek-v4-pro-0813` 抽取 + `qwen3.6-27B` 多轮决策 + `gemini-3.6-flash` 作答）。
- **（1）收益机制**：
  1. **跨会话事件边界与场景聚合**：把分散在不同会话中的同一持续主题连接起来，缓解单轮检索丢失上下文。
  2. **细粒度原子事实向原文/片段回传**：原子事实缩短检索语义鸿沟，再把父片段还原给读者。
- **（2）成立与失效边界**：
  - 论文 93.05 / 83.00 依赖强抽取模型（GPT-4.1-mini / DeepSeek-v4-pro）、4B 嵌入/重排、按数据集手调的聚类阈值（0.70/7天 vs 0.50/30天）及高写入成本（LoCoMo 写入 9.42M token + 检索作答 10.27M token）。
  - 读者只看派生 `Episode` 摘要而非可校验原文区间，在精确数字、字面引用、代码/专名细节和细粒度删忘核验上必然存在信息损耗（DPI 瓶颈）。
- **（3）OrsusMem 统一融合方式**：
  - 用 **无阈值、无天数硬编码** 的 `Reflect` 场景线索（`SceneCue` 精确码点区间）和 `Fact` 原子修订（`assertion_source_refs` / `closure_source_refs`）同时实现跨会话聚集与细粒度回传；并且两者始终作为**发现通道**（`fact_route`, `scene_route`）把**未失真 Layer 0 原文区间**送入统一读者包，同时在 `reflectScenes` 中纳入真实模型请求预算协商，避免 8k 本地模型溢出。

### 5. Attemory（`AttemorySystem/attemory@603c03af`, `v0.1.3`）

- **真实启用配置与源码入口**：`src/server/routes.cpp`、`src/context/search/{search_service.cpp,search_runner.cpp}`、`benchmarks/{prepare_bench.sh,lme.patch,locomo.patch}`。PyPI 提供 macOS Metal `0.1.3` 原生 wheel，绑定 `Qwen3.5`（0.8B/2B/4B/9B Q8_0 GGUF）。
- **（1）收益机制**：
  1. **分段 KV-Cache 原生注意力打分**：按会话持久化分段 KV，查询时复用 KV 避免重复全量预填充，用原生语言模型内部注意力而非双塔点积定位跨轮隐含关联。
  2. **跨段 One-Shot 注意力重排 + 原顺序对话还原**：LME-S 9B 作者报告 Session Recall_all@5 达 `96.38%`（消息 Recall_all@5 仅 `81.70%`，@50 为 `99.15%`）；LoCoMo 经 EverOS `0f14d05` 补丁还原按日期排序的原始对话交 GPT-4.1-mini 达 `94.52%`（1,455/1,540，排除 cat5）。
- **（2）成立与失效边界**：
  - 每次查询对 $S$ 个段执行 $S$ 次原生搜索（LME-S 9B 约 21s/题），随历史段数线性增长；原生 SDK 核闭源不可审计；不支持显式双时间修订、命名空间 ACL 删忘闭环或跨库事务一致性。
- **（3）OrsusMem 统一融合方式**：
  - 以确定性混合索引（精确稠密 + BM25 + 事实/场景导航 + 双向实体图 PPR）替代 $O(S)$ KV 扫描完成高召回候选生成，再以交叉编码器（`Qwen3-Reranker-0.6B`）对候选原文执行全交叉注意力精排，最终按原始会话时间序重构无损对话片段交付读者——以毫秒-亚秒级延迟、开源可审计与严格事务治理获得同类跨轮语义精排收益。

### 6. Mastra Observational Memory（`mastra-ai/mastra@02a661c6`）

- **真实启用配置与源码入口**：`packages/memory/src/processors/observational-memory/{constants.ts,processor.ts,observation-strategies/sync.ts,reflector-runner.ts}`、`explorations/longmemeval/src/{config.ts,commands/run.ts}`。默认观察阈值 30,000 token、反思阈值 40,000 token（benchmark 分支含 30k/80k）；作者报告 LME-S `94.87%`（六类等权 macro，逐题 micro 为 `468/500 = 93.60%`）采用 `GPT-5-mini` Actor + `Gemini-2.5-flash` Observer/Reflector + `GPT-4o` Judge，平均读者上下文约 30k token。
- **（1）收益机制**：
  1. **游标围栏渐进压缩（Observer + Reflector）+ 无损原文尾部**：用带日期的压缩观察覆盖旧历史，未观察尾部保持原话，并记录覆盖消息 ID 以便必要时回读原存储。
- **（2）成立与失效边界**：
  - 依赖 30k+ 强读者窗口和纯线性单线程历史；在 4,096-token 严格预算或 64k–197k 多文档检索任务（MAB AR/CR）下，仅靠全量线性观察前缀既放不下、也会因压缩丢失低显著性事实。
- **（3）OrsusMem 统一融合方式**：
  - 吸收其**游标/收据驱动的渐进式派生思想**，但拒绝有损替代：Retain 按真实模型预算将长历史划分为受收据保护的窗口，递归二分超限窗口与超长单轮，派生双时间事实修订与实体关系，而原文始终以 Layer 0 不可变记录保留并可按需无损直达读者。

### 7. MRAgent（`Ji-shuo/MRAgent@7441506d`, `ICML 2026`）

- **真实启用配置与源码入口**：`run.py`、`common/config.py`、`agent/{agent.py,tools.py}`、`llm/controller.py`。会话重写 + 关键词/向量图 + 8 轮 / 50 次工具调用的答案耦合代理循环（粗候选 80、细候选 20）。作者报告 LoCoMo 排除 cat5 达 `84.21%`（Gemini-2.5-Flash）/ `88.32%`（Claude-Sonnet-4.5）；LME 表 3 平均每题 `118k token`、`586.11 秒`。
- **（1）收益机制**：
  1. **线索-标签-事件图上的多跳探索**：把实体、事件和时间查询显式串联，找到单次向量检索触及不到的间接前置证据。
- **（2）成立与失效边界**：
  - 检索与答题紧耦合（且公开 LoCoMo runner 直接将题型 `category` 喂给代理更改提示词！）；每题数百秒、十万级 token 成本无法用于通用低延迟与 8k 本地模型产品；仓库无明确许可证。
- **（3）OrsusMem 统一融合方式**：
  - 在 `recall.ts` 与 `recall-graph.ts` 中用**确定性单轮双向图 Personalized PageRank**（同时由 `factDense` + `factBm25` + `exactSubjectFacts` 共同播种实体权重，修正原先仅在 `factDense.length > 0` 时启动且漏掉词法/精确主体种子的缺陷）一次性沿 `Entity <-> Fact <-> Passage` 传递多跳激活，不引入多轮代理延迟，也不读取任何题型标签。

### 8. AnchorMem（`szu-tera/AnchorMem@8ec5c23a`, `ACL 2026 Findings`）

- **真实启用配置与源码入口**：`main.py`、`AnchorMem.py`、`src/datasets/locomo10_loader.py`、`eval_judge.py`。3 轮 1 重叠切片 -> 原子事实提取 -> 全对全事实余弦关联 -> 事件整合 -> 同时把原文 chunk 与生成事件交给读者。作者表 1 报告 GPT-4o-mini `70.52%`（Top-20 `73.83%`），论文表 3 消融显示**移除原始上下文（original context）导致最大幅度掉分**。
- **（1）收益机制**：
  1. **FCU（事实-原文单元）双向锚定**：用细粒度原子事实做检索索引，同时强制把关联的原始文本块一并呈现给读者。
- **（2）成立与失效边界**：
  - 严重评测审计隐患：公开 CLI 默认 `only_referenced=True`（直接使用 QA 金标筛选入库会话！）；全对全事实余弦矩阵为 $O(F^2)$ 复杂度；写入耗时高（LoCoMo 抽取 1,264s + 事件整合 3,810s）。
- **（3）OrsusMem 统一融合方式**：
  - 直接原生实现严格因果无泄漏的 FCU 范式：每条 `FactRecord` 持有经过校验的 `assertion_source_refs`（合取支持组）与 `closure_source_refs`（旧态结束见证），事实只做有界邻接图扩展（非 $O(F^2)$），交付时同时把被证明的原文区间与紧凑的结构化状态标注（`valid_from`、`valid_to`、`epistemic_status`、支持组句柄）呈现给读者。

---

## 二、统一架构推演：为什么 V8.1（Writer-v16）有机会全面领先

### 1. R3 实测失败的三层正交根因（不互为替代）

在交接基线 R3C2（50 题已完成对照快照：完整版 34 / 原文 RAG 36 / 仅原文索引 37）与局部真模型归因（`LOCAL-RUN-c0e71050`）中，存在三个彼此独立、层层叠加的底层缺陷：

1. **写入预算错配（导致 46 题 / 1,698 条原文 0 条活跃结构化事实）**：
   - `Retain` 按 `window_target_tokens = 6000` / `window_max_tokens = 12000` 切窗，而未询问真实绑定模型的 `serveLimitTokens`（8,192）与 `reserveOutputTokens`（默认 `8,192` 或本地 `3,072`）。
   - `ModelGatewayAdapter` 对 `llamacpp`（即便 `supportsStrictJsonSchema = true`，已由 GBNF 语法在采样侧约束）仍把完整 JSON Schema（约 1,200 token）拼进 `systemPrompt`，随后 `ModelGateway` 又设置 `schemaInjectedIntoPrompt = true` 将 `schemaJsonText` 再计费一次，导致 8,192 窗口仅剩不足 2,000 token 给正文，69 次 flush 全部在 HTTP 发出前抛出 `BUDGET_EXCEEDED -> MODEL_UNAVAILABLE`，且未二分重试。
   - 产品真实入口 `OrsusCtxLlmAdapter` 直接传入 `maxTokens = 8192` 覆盖 `ctx.llm.prepareCall(route)` 的默认路由输出上限，并忽略 `prepared.context?.contextWindow`。
2. **状态写入与修订准入耦合缺陷（小窗口真模型漏写后继事实）**：
   - 说话者自指归一缺失：当原文为 `"I keep the amber compass..."`（信封 `speaker_id: "Orin"`），4B 模型输出 `{ kind: "entity", name: "I" | "user" }` 时被当作字面实体 `"I"`/`"user"` 而未归并至已声明说话者 `Orin`。
   - 带日期关闭旧态 + 独立后继断言碰撞隔离：Window 2 同时含 Span 0（3 月 7 日停用 `amber compass`）和 Span 1（3 月 10 日改用 `violet lens`）。`parseAnchoredRetainClaim` 未将 `anchor !== witness` 识别为独立断言（`independent_assertion` 为空且误混 `witness` 进 `assertionHandles`）；`reconcileRules` 对 `requiresPredecessor` 禁用了 `ADD`；`assembleReconcilePlan` 遇到同批 `INVALIDATE(F_0)` + `UPDATE(F_0)` 时触发 `duplicate_mutation` 异常将两条全部隔离！
   - 不确定 `transition` 株连有效断言：`unknown-plus-assertion` 中，若有效断言附带不完整或指向被隔离前驱的 `transition`，整条断言被整块丢弃。
3. **检索漏召回与粗粒度泛洪（导致 LoCoMo 16 题金标来源覆盖仅 Full 6/16 < Raw 7/16 < Source-only 9/16）**：
   - SQLite 4-band 16-bit 前缀角索引（`probesPerSide = 32`）在 650–2,000 条 1,024 维向量上漏掉约 35%–52% 中等余弦相似度的真实 top-K 命中。
   - `V8_orsus_full` 将 768-token（~25 轮）粗粒度 `MemCell` 的 `{ bm25: 1, dense: 1 }` 排名直接广播给其全部 25 条原始轮次（`recall.ts:735`），用 24 条无关填充轮冲垮 36 条重排短名单。
   - `adjacent` ±1 邻居在重排前作为等权 RRF 通道注入、3 轮窗口在高排位替换单条主命中、`recallMemory` 硬截断 36 条丢弃尾部、`source-pack.ts` 重复输出相同的 `uttered_at`/`recorded_at` 与单作用域 `scope` 浪费约 45% 帧头 token，共同挤压了真正跨会话证据的空间。
   - `createPassageEntityRanker` 仅在 `factDense.length > 0` 时运行且只用 `factDense` 播种，遗漏词法与 `exact_subject` 精确命中的多跳实体链。

### 2. 单一规范事件记录驱动的统一架构优势

从**同一份带身份、双时间（`event_time`, `recorded_at`）、命名空间权限/撤回纪元与精确 Unicode 码点区间的规范事件记录**出发，V8.1 建立四级严密传递链：

$$\text{Canonical Event (Layer 0)} \xrightarrow{\text{Budget-Negotiated Retain + Reflect}} \text{Span-Anchored Facts, Revision Lineage \& Scene Cues} \xrightarrow{\text{Exact Dense + BM25 + Fact/Scene/Graph PPR}} \text{Primary-First Verified Source Spans + Epistemic State} \xrightarrow{\text{Compact Lossless Pack}} \text{Reader}$$

为什么这一统一架构有机会在全部六套基准上超过最强对手：
1. **对纯原文检索器（Resurface / mnemotree / Raw RAG）的优势**：
   - 在 Layer 0 原文检索层，精确分区余弦 + CJK/代码优化 FTS5 + 主命中优先 + 未截断尾部 + 紧凑 JSON 帧头 + 交叉编码器精排，保证在单跳字面细节与高密度文档（`MAB Accurate Retrieval`, `LoCoMo` 单跳, `zh_heldout`）上**下界不低于**最优纯原文检索器。
   - 在此之上，真正落盘的双时间 `Fact` 修订、显式 `valid_to` 关闭与后继状态标注、以及词法+稠密+精确主体联合播种的双向图 PPR，为**历史状态修订（`MAB Conflict Resolution` `sh/mh`、`LongMemEval-S` 更新题）**与**跨会话多跳推理（`LoCoMo` 多跳、`LongMemEval-V2 Small`、`zh_heldout`）**提供纯原文检索器不具备的结构化状态与跨跳桥接增益。
2. **对摘要/事件替代型系统（EverMemOS / AnchorMem / Mastra OM）的优势**：
   - 所有结构化事实与场景线索均锚定不可变 Layer 0 原文码点区间，读者始终看到经过权限、时间与哈希核验的**真实原话**而非失真改写；即使写时 4B 模型漏抽某条细节，Layer 0 直接检索仍能完整兜底（无 DPI 抽象瓶颈）。
3. **对原生注意力/多轮代理系统（Attemory / MRAgent）的优势**：
   - 无需 $O(S)$ 分段 KV 扫描或 8 轮 50 次工具调用，以统一单程混合检索 + 交叉编码器精排满足真实产品低延迟、严格权限隔离、撤回删忘闭环和双后端（SQLite / PostgreSQL 17）事务一致性。

---

## 三、可证伪预期与否决条件（F1–F4）

以下四项为重构完成并冻结评测前预先写定的证伪标准；任一条触发即表明对应架构假设尚未成立，必须按定位层继续改进而非强行宣称领先：

| 编号 | 检验阶段 | 明确预期 | 推翻预期的实证结果（证伪条件） |
| --- | --- | --- | --- |
| **F1** | 阶段二：长历史写入预算与分窗 | 8,192 上下文 + 3,072 输出预留 + 严格 JSON Schema 下，所有合法历史均完成模型预算协商与二分，零 `BUDGET_EXCEEDED` / `MODEL_UNAVAILABLE`，且多轮对话套件生成非零活跃结构化事实。 | 冻结测试中合法历史仍因预算拒绝导致 `MODEL_UNAVAILABLE`，或 `LoCoMo` / `LongMemEval-S` / `MAB Conflict Resolution` / `zh_heldout` 上有效结构化写入率仍为 0%。 |
| **F2** | 阶段二：历史修订与独立断言准入 | 声明说话者自指归一、带日期关闭旧态（`valid_to = t_close`）与独立后继断言（`valid_from = t_start >= t_close`）可同窗无冲突提交；无效/不确定 `transition` 仅局部隔离而不连坐有效独立断言。 | `dated-successor` 仍触发 `duplicate_mutation` 导致双隔离，或 `unknown-plus-assertion` 仍丢弃明确当前断言，或双时间快照查询返回错误活跃区间。 |
| **F3** | 阶段三：必要证据交付率 | 在 4,096-token 读者预算下，精确分区余弦 + 去 `MemCell` 泛洪 + 主命中优先 + 紧凑帧头使 `V8_orsus_full` 在 LoCoMo 有标注 16 题上的全金标来源交付数严格超过 R3 的 6/16，且不低于同期 `V8_orsus_source_only`。 | `V8_orsus_full` 在 LoCoMo 16 题上的全金标交付率仍 `<= 6/16`，或仍低于 `V8_orsus_source_only`（说明派生路由仍在损害而非补强原文证据交付）。 |
| **F4** | 阶段四：端到端同协议竞争胜负 | 在 82 题六套公共验证集（同历史、同 `Qwen3.5-4B-Q8_0` 读者与严格评分、同 4,096 预算）上，`V8_orsus_full` 总分严格超过 `V8_raw_rag` 与 `V8_orsus_source_only`，并在各套与匹配外部对照（`Resurface`、`mnemotree`、`Attemory` Metal、`EverOS` 1.x 重读）比较中不出现未解释的落后。 | 若任一套在完整预定分母上落后于任一匹配对手，或缺失/超时上下界重叠无法证胜：**拒绝宣称第一**，**绝不消费独立留出集（`held_out_test`）**，必须将差距精确归因到保存/写入/交付/读者四层之一并在独立开发数据上迭代。 |
