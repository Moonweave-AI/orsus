---
description: "面向编写 memory provider 与消费方的开发者：resident 记忆的 ctx.memory Service Definition，含有效时间事实、可信等级与 as-of 召回。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-memory

[English](README.md) | 中文

## 概述

`ctx.memory` 把 resident 所知的内容存为事实，每条事实带有有效区间、来源 Session 事件和可信等级。召回可在任意时刻对事实求值，因此失效的事实不再出现在当前召回中，却仍可读取其过去；`compile` 则把一次查询变成一个 bundle，在 token 预算内包含事实、episode 摘要与矛盾。提供方可以附带符合预算的记忆文本，用于组装提示词。本包定义抽象服务、共享值类型，以及每个 provider 都要应用的纯函数；它本身不存储任何内容。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

消费方读取 `ctx.memory`；provider 包继承 `MemoryService` 并作为插件加载，每个 context 一个 provider。本包不声明配置：权重、调度与存储路径属于 provider。

桌面端的组织配置加载 `memory-pipeline`，由它注册 `ctx.memory` 和 `ctx.memoryEngine`。本包只定义接口，不注册提供方。

| 方法 | 用途 |
|---|---|
| `recall(query)` | 与 `text` 和 `entities` 相关、在 `asOf` 时成立的事实；`modelSteps: false` 使搜索不调用语言模型 |
| `compile(query, { asOf?, recordedBy?, tokenBudget })` | 一个 `MemoryBundle`：在预算内放得下的 `facts`、`episodes`、`contradictions` 以及 `trustFloor` |
| `remember(write)` | 存储一条事实，返回其 `FactId` |
| `invalidate(id, at, reason, actor)` | 自 `at` 起使事实退出召回，但不删除 |
| `confirmFact(resident, fact, at, scopes?)` | 人工确认后，用 `verified` 副本替换当前事实。`at` 无效或事实已设定终止时间时，抛出 `MEMORY_INVALID_REQUEST`。 |
| `consolidate(resident, window)` | 合并重复、使被矛盾的事实失效、衰减未使用的事实、刷新自我摘要 |
| `listCurrent(resident, page)` | 当前成立的事实，最新优先，分页返回 |
| `listFacts(query)` | 浏览可读范围内的事实，先按搜索词、元数据、置顶和暂停状态以及时间筛选，再分页 |
| `hasCurrentFact(resident, fact)` | 指定事实是否归该常驻 agent 所有且在 provider 的当前时刻成立 |
| `recordEpisode(episode)` | 存储某个 Session 事件区间的摘要 |
| `recordProcedure(write)`、`recordProcedureOutcome(resident, procedure, outcome, at)`、`listProcedures(resident, query)` | 把名称链接到已学会的技能，并统计其成功与失败次数 |
| `snapshotNotes(notes)`、`latestNotes(resident, asOf)` | 存储 agent 笔记文件文本，并读取某时刻当前的快照 |
| `maintain(request)` | 一次空闲时段维护：先生成笔记快照，再整合自上次维护以来的内容 |
| `commitExtraction(extraction)` | 按提取标识原子存储一个片段及其事实。仅在 `supportsExtraction` 为 true 时使用。 |

记忆管线在未加限制的 `compile` 结果中提供带日期和归属的 `sourceEvidence`。每段摘录携带阅读者可见的引用，以及原始内容和呈现文本中的精确偏移。`readerReceipt` 标识这份上下文和实际呈现的记忆版本。`recall` 返回事实。按记录类型或最低信任等级限制的 `compile` 请求返回符合要求的事实投影。

`ctx.memoryEngine.listProceduralSkills` 返回原生流程和从电脑操作中学到的流程。`reviewProceduralSkill` 在获授权的范围内执行审核决定。只有标记为 `backedByCuaFact: true` 的流程支持 `delete`，并返回删除回执 `deletionReceipt`。

提供方注册 `ctx.memoryExtractionEvidence` 后，Host 调用方可以用 `verifyCommittedExtraction(expected)` 核验提取记录。核验前，从保留的作业和维护 Session 重建原始提取输入。片段缺失、归属其他常驻 Agent 或没有回执时返回 false。同一常驻 Agent 的片段或回执与重建输入不符时抛出 `MEMORY_EXTRACTION_INCONSISTENT`。根据证据采取行动所需的审批由调用方负责。

### 事实与时间

向 `updateFact` 传入获授权的作用域，向 `confirmFact`、`correctFact`、`setFactPinned`、`pauseFact`、`restoreFact`、`resolveContradiction` 和 `batchMutateFacts` 传入获授权的作用域列表。列表为空时不允许更改。编辑时未指定的标签和元数据会保留，人工确认时沿用原始证据。后续操作请使用返回的事实 ID。

记忆管线的 `forgetByFilter` 只归档满足全部指定条件且未置顶的事实。请指定实体、来源 Session、客户端 ID 或截止日期 `before`（不含该时刻）。每页按作用域分别提交。若某条已选事实在提交前被置顶，该批次会失败，先前已提交的批次仍保持归档状态。证据仍可用时，可用 `restoreFact` 恢复事实。

`getFactHistory(resident, factId, scopes?)` 默认将每个版本限定于该 resident。传入获授权的作用域即可读取其他贡献者的项目、Space 和全局共享历史。只有所有者可以读取私有 Agent 和 Session 的事实。作用域列表为空或起始事实不可读时，返回空历史。记忆管线从最新后继版本到最早前驱版本返回可读的版本链，引用的观察记录位于 `sourceObservations` 中。`firstRecordedFrom` 是每个版本首次记录的时间；`recordedFrom` 是其最新修订的时间，例如该版本结束时的修订。遇到缺失或已撤回的版本时，查询停止沿该方向追溯。提供方可限制版本深度和事件数量。

使用 `ctx.memoryEngine.getBitemporalHistory` 读取确切事实 ID 的已授权修订。省略两个时间参数可读取仍保留的完整历史。`recordedAt` 用于筛选记录时间区间，`validAt` 独立筛选有效时间区间。两个区间都包含起点、排除终点。仅提供 `validAt` 时，记录截止点为调用时刻。来源撤回后，带时间条件的读取可能返回空结果。可传入 `scope` 或 `scopes` 限定读取范围。Studio 等调用方传入通过已认证请求确定的可读范围列表。空列表返回空结果。

`ctx.memoryEngine.listDeletionReceipts` 按从新到旧返回可读范围内记录的删除，内容是事实 ID 和数量；回执不含被删除的文字，也不记录由谁发起。

按时间查询时可设置 `includeLineage`，在同一授权范围内查找更正前后的关联版本。遇到已撤回的关联即停止。默认只读取指定编号。

记忆管线按有效起点降序、事实 ID 升序返回 `listFacts` 和 `queryFactsAsOf` 的结果。`queryFactsAsOf` 可按 `subjectId` 和 `predicate` 精确筛选。两种列表查询的记录截止点均默认为调用时刻。要查看过去某时刻已经知道的事实，请将两个时间参数都设为该时刻。

事实自 `validFrom`（含）起成立，至 `invalidAt`（不含）止。`validFrom` 是陈述变为真的时刻，而不是写入时刻。设置 `recordUse: false` 时，提供方在该调用中不改变任何存储状态；默认记录返回的事实已被使用。`recall` 在 `asOf`（默认：当前时刻）求值，从不返回 `validFrom > asOf` 或 `invalidAt <= asOf` 的事实，因此以过去的 `asOf` 召回会返回后来已被失效的事实。`recordedBy` 是知识截止时刻，默认等于 `asOf`：提供方在其之后记录的事实即使 `validFrom` 更早也会被隐藏，在其之后记录的失效会被忽略，因此按时点查询永远看不到之后的知识，`asOf` 时刻的回测无法偷看未来。传入更晚的 `recordedBy` 可以询问按当时已知信息，`asOf` 时刻什么成立。结果按 `score` 降序排列；同分时 `validFrom` 较晚者优先，其次是 `FactId` 较小者。

`invalidate` 设置 `invalidAt` 并保留记录。`at` 可以在过去或未来，且不得早于该事实的 `validFrom`。事实只会被失效一次，首次失效被保留。携带 `supersedes` 的写入会在同一步骤中于新事实的 `validFrom` 使被指明的事实失效，操作者为系统任务 `supersession`，且仅当新事实的可信等级不低于被指明事实时才会生效；可信等级更低的写入以 `MEMORY_FORBIDDEN` 失败且不存储任何内容。

每条事实都记录来源：派生它的 Session 与事件序号。

同时提供 `entity` 和 `predicate` 即可声明单值关系。记忆管线把同一槽位中的冲突值记为有争议的候选项，交由人工审核；只有本人在对话中亲自说明变化时，才不经审核直接替换旧值。同一实体的多条独立陈述可以共存。`compile` 报告冲突时，优先选择可信度最高的事实，其次选择最新的事实。管线提供方在人尚未裁决冲突时不指定首选事实，并在召回文本中把两条陈述标记为待决；`EngineConflictItem` 带有两条陈述及其记录时间和引用，`resolveConflict` 接受 `keep_fact` 或 `keep_both`。

### 可信等级

`leastTrusted(levels)` 返回所给来源中最低的可信等级。

| 等级 | 含义 |
|---|---|
| `verified` | 经人工确认，或读取自记录系统 |
| `internal` | 派生自 harness 产生的内容或所有者提供的内容 |
| `untrusted` | 派生自 harness 未撰写也未核实的内容，例如抓取的网页与收到的消息 |

`recall` 把 `untrusted` 事实的分数乘以 provider 配置的权重并设置 `untrustedMarker`，消费方可据此展示或转发该标记。`minTrust` 排除可信度更低的事实；默认接纳所有等级。`untrusted` 事实不能单独支撑高于自主级别 L1 的行动；决定行动的消费方依据该标记执行这一点。

### 操作者与失败

`invalidate` 记录一个 `MemoryActor`：`human` 主体（“标记错误”操作）、`agent` resident，或 `system` 任务（`consolidation`、`supersession`）。agent 操作者只能使自己 resident 的事实失效。

失败是带稳定 `code` 的 `MemoryError`；每个 code 都使已存储的事实保持不变。

| Code | 触发条件 |
|---|---|
| `MEMORY_INVALID_REQUEST` | 输入超出允许范围，或 provider 不支持请求的操作 |
| `MEMORY_INVALID_INTERVAL` | `at` 早于该事实的 `validFrom` |
| `MEMORY_FACT_NOT_FOUND` | 事实 id（包括 `supersedes` 或 `after`）未知 |
| `MEMORY_FACT_ALREADY_INVALID` | 该事实已有 `invalidAt` |
| `MEMORY_FORBIDDEN` | 操作者无权修改该事实 |
| `MEMORY_PROCEDURE_NOT_FOUND` | procedure id 未知或属于另一个 resident |

### 编写 provider

继承 `MemoryService`，实现必需方法，并覆写 `hasCurrentFact` 以支持按 ID 精确查询当前事实。继承的方法以 `MEMORY_INVALID_REQUEST` 拒绝。组合下列函数，使每个 provider 以相同方式排序与过滤：

- `resolveRecallQuery(query, now)` 应用默认值（`asOf`、`entities`、`minTrust`），并拒绝非正的 `limit` 或无效的 `asOf`。
- `scoreFact(fact, relevance, untrustedWeight)` 构造带可信度加权与标记的 `MemoryItem`。
- `selectRecall(candidates, spec)` 是 `recall` 的最后一步：丢弃在 `asOf` 时不成立或低于 `minTrust` 的事实，排序并截断到 `limit`。
- `resolveCompile(query, options, now)`、`packBundle(input)`、`selectEpisodes(items, minTrust, limit)` 与 `conflictingGroups(facts)` 构建 bundle：provider 收集已排名的事实、它们所涉及关系下的全部当前事实以及已排名的 episode，`packBundle` 应用预算、保持每个矛盾完整并设置 `trustFloor`。`estimateTokens(text, charsPerToken)` 是共享的估算函数。
- 编译召回、procedure、笔记与 `maintain` 的方法都有以 `MEMORY_INVALID_REQUEST` 拒绝的默认实现；provider 覆盖其所支持的方法。
- `compareListedFacts` 为 `listCurrent` 排序。由于排序不依赖列表时刻，翻页期间已列出的事实被失效时，`after` 仍然有效。
- `formatActor(actor)` 渲染随失效一并存储的文本。

`ResidentId` 在此以品牌名 `ResidentId` 声明而不是导入，因为 resident 包依赖 memory，反向导入会形成包循环；来自任一声明的值可以互换。`human` 操作者的 principal 是普通 `string`。`./types` 导出只含类型，供浏览器代码使用。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

本包是能力 seam 的 Service Definition 角色：抽象的 `MemoryService`、其值类型，以及面向 provider 的函数。Provider 与消费方位于其他包中，因此没有哪一方决定本 API（[capability seams](../../../docs/capability-seams.zh.md)）。

`after` 标识调用方可读范围内的分页起点。事实失效后仍可用作起点。若起点已被遗忘或无法访问，调用会返回 `MEMORY_FACT_NOT_FOUND`，此时应从第一页重新读取。

可信度权重由 provider 应用，因为权重是 provider 配置。`src/semantics.ts` 中的函数承载共享规则；它们是纯函数，以当前时刻为参数，不读取时钟。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 抽象 `MemoryService` 与包导出 |
| [`src/types.ts`](src/types.ts) | 请求、记录与结果；仅含类型 |
| [`src/ids.ts`](src/ids.ts) | `FactId`、`ResidentId`、`EpisodeId`、`ProcedureId` 与 `NotesSnapshotId` 品牌与构造函数 |
| [`src/semantics.ts`](src/semantics.ts) | as-of 可见性、可信度加权、排序、请求解析 |
| [`src/compile.ts`](src/compile.ts) | 编译请求解析、token 估算、矛盾分组、预算装箱 |
| [`src/errors.ts`](src/errors.ts) | `MemoryError` 及其 code 分类 |

</details>

-----

可选的引擎服务会报告每个模型包的校验结果和离线就绪状态。客户端可以校验或移除指定的包，也可以分别取消下载或后台索引重建。引擎状态只展示 PostgreSQL 主机、TLS 模式和连接池大小等信息，不包含凭据。

<a id="further-exploration"></a>
## 进一步探索

[记忆子系统](../../../docs/subsystems/memory.zh.md)——完整的类型与语义。

[Resident agents and duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)——负责记忆相关决策的 Agent Note。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不向模型发送任何内容；为 resident 召回或写入记忆的包负责模型可见的部分。

#### KV 缓存影响

没有直接影响；消费包负责请求前缀的任何变化。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **当前状态查询**——`listCurrent` 和 `hasCurrentFact` 在提供方当前时刻求值。使用 `listFacts` 浏览历史事实。
- **片段**——`listEpisodes` 返回指定范围内的片段摘要。摘要中的承诺由承诺账本管理。
- **流程记录**——`listProcedures` 返回链接和执行结果计数。使用 `listProceduralSkills` 查看步骤和审核状态。
- **调度留待后续**——目前没有心跳调用 `maintain`；污染服务通过其召回工具列表读取 `memory_recall` 结果的 `trustFloor`，`memory_recall` 也依据它标记回合。
- **检索质量尚未度量**——LongMemEval-S 问答基线需要付费模型调用，等待模型开销上限确定；仅检索的 recall@k 基线需要数据集文件和基准套件中的运行器。
- **`MemoryWrite` 上的 `supersedes`**——该字段扩展了 Agent Note 的 `MemoryWrite`，使提取流程能指明新事实所取代的事实；Note 中的接口尚未列出该字段。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

无。

</details>
