---
description: "Orsus Agent Memory 的本地 SQLite 存储，提供按范围隔离的双时态事实、删除闭包和备份恢复。"
kind: "package-reference"
---

# `@moonweaveai/orsus-experimental-memory-embedded`

[English](README.md) | 中文

## 概述

Orsus Agent Memory 默认的内嵌存储后端使用 Node 内置的 `node:sqlite`（`DatabaseSync`），通过 WAL 模式和 `BEGIN IMMEDIATE` 串行化写入，无需 Docker 或第三方原生扩展。

`isQualifiedNamespace` 识别存储支持的六种命名空间前缀。第一个冒号分隔前缀和作用域标识符，后续冒号属于标识符。前缀和标识符均不能为空。

此包声明共用的存储记录和请求类型，包括 `ObservationRecord`、`AtomicIngestCommitInput` 和 `CommitRawPassagesInput`。[记忆流水线](../memory-pipeline/README.zh.md)继续为现有调用方导出这些类型。

## 目录

- [能力](#capabilities)
- [用法](#usage)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="capabilities"></a>
## 能力

- **完整实现 `MemoryStoragePort`。**支持观察记录（按来源身份重试时，命名空间、会话和内容哈希必须一致）、`scope_state`（`deletion_epoch`、`read_barrier_until`、`acl_version`）、`session_state`、`working_state`、互不重叠的已定稿 `episode_spans`、`episodes` 和 `episode_chunks`、双时态 `fact_versions`（DATA-01、第 14.5 和 24.3 章的三步更新、单值槽位冲突和 `disputed` 候选）、带可信验证方检查的 `procedure_versions`、`relation_edges` 和有界图投影、`jobs`（租约、栅栏和回收）、`outbox`、连续前缀 `projection_offsets`、`feedback_events`、`memory_utility` 和 FSRS `review_history` 的 CAS 重放、`retrieval_runs` 和 `memory_exposures` 的线性化检查、递归删除闭包 `D_closure` 和独立来源的存续校验，以及使用 `VACUUM INTO` 备份并重放墓碑恢复。当前时间的图查询可通过主题索引精确查找标识，并将查询截止时间应用于有效时间和记录时间。
- **段落写入批次完成。**首段载荷记录已完成的批次标识。SQLite 在同一写入事务中检查范围的删除世代和来源墓碑。
- **写入恢复。**存储版本 5 和 6 保存会话写入检查点和通过验证的计划。事实与操作回执在同一 SQLite 事务内写入。删除和墓碑重放会清除受影响范围内的计划和回执。
- **时间线可见性。**验证时间线时检查每条仍有效的来源观察记录的事件时间和接收时间，以及各来源段落的创建时间。模型及其来源必须符合记录时间截止点。
- 实时删除以及基于外部墓碑日志的恢复会移除派生的段落文字、已解析的时间表达、观察日志文字和主题质心，并清理相关词法索引项、嵌入以及来源 ID 指向被删除记录的模型运行记录。
- **无需外部二进制。**在 macOS、Linux 和 Windows 的 `x64` 和 `arm64` 环境中采用相同实现，无需 Docker、Python 或第三方 SQLite 原生扩展。
- **SQLite FTS5 BM25 与按空间隔离的向量。**使用 `-bm25(memory_fts, ...)` 对中日韩文字的二元组和精确代码标识符进行词法召回。持久化的向量按 `embedding_space_id` 隔离，通过角度索引查找候选项，再用精确余弦相似度为有界候选集排序。
- **旧数据先备份再迁移。**`migrateLegacyMemorySqlite(legacyPath, target, options)` 在读取前将旧版 Orsus `memory.sqlite`（v1–v8）备份到 `<legacyPath>.bak.<ts>`，以幂等方式迁移所有有效、固定、已验证及历史事实，以及情节、流程、图边、别名和水位，并移除不透明的原始 UUID 字符串。

观察记录写入在同一事务内使用已提交的序号更新当前会话的工作状态。读取时从有效记录获取近期观察。删除会移除依赖相应来源的目标、问题、约束和操作，并清除来源已撤销的结果。

完成读取时，存储会检查拟呈现的每个召回版本是否仍存在于已授权的命名空间、仍处于有效保留状态且没有引用已撤销的来源。满足这些条件的历史版本仍可呈现。如果召回提供了心智模型版本号，只有与存储中的版本号一致时才可呈现。

图边保留其来源片段。即使两端节点仍有效，删除和备份重放也会移除引用已删除观察记录或段落的图边。重复写入一条边时，保留原有的有效区间。

模式版本 `9` 增加 `fact_closure_fences`，并在 Retain 检查点记录会话和最近区间的未解决更替数量。前驱事实修订单独保存终止证据和断言证据。删除引用的观察记录或段落时，撤回依赖该证据的确切终止修订。恢复早于终止操作的备份时，墓碑重放也会按原记录时间截止点限制旧修订的记录区间。

模式版本 `10` 增加 `retain_window_source_receipts`，并为新增写入记录规范断言槽位。另有来源的 Retain 备用断言必须在同一写入事务内通过作用域重叠检查。旧事件键有歧义时可能延期，重试复用原延期结果。SQLite 在确认检查点完成的同一事务内提交对应作用域的回执。较早完成的区间没有回执。墓碑重放会移除受影响的回执。

模式版本 `11` 为已有事实、情节和流程向量，以及原始段落、MemCell 和心智模型向量建立角度索引，保留原向量及其修订号。插入、更新和删除会同步维护索引。恢复时按正常流程升级模式，并重放墓碑。

`angularSearch.probesPerSide` 限制索引每个方向的探测数量，默认值为 32，范围为 1–128。`angularSearch.candidateLimit` 限制计算精确余弦相似度的候选集大小，默认值为 256，范围为 1–4096。查找采用近似检索，经过作用域、时间和来源检查后，可能返回少于请求数量的结果。显式提供事实 ID 时，使用有界索引查找。

模式版本 `12` 回填按作用域划分的轨迹词法和前置条件索引。Layer 0 直接轨迹搜索先检查记录截止点，再排序。词法查询可能返回较少命中。空查询列出最近符合条件的轨迹，并对匹配前置条件的轨迹排序。删除和墓碑重放会移除受影响的索引项。

模式版本 `13` 使用已保存的接收时间和事件时间，为符合条件且仍有效的原始观察记录建立按作用域划分的 Layer 0 原文片段。新的原文与其词法检索片段在同一事务中提交。仅含附件或已撤销的来源不产生可搜索片段。直接存储选项 `sourceSpanMaxCodePoints` 适用于新来源或尚未切分的来源。已有的精确切分保留其标识。已有段落的标识与向量仍可用于显式引用和历史读取。

Layer 0 的词法、稠密及相邻段落查询优先选择各观察记录在查询时间范围内仍有效且已显式发布的段落。没有符合条件的已发布段落时，查询使用规范原始段落。可设置 `source_atoms_only: true` 直接选择原始段落。两组段落均保留各自的 ID，用于按 ID 查询和作用域内删除。

模式版本 `14` 精确存储已接收的新观察记录文本，并保留用于引用的逐字摘要。来源事件重试使用独立的规范化摘要。匹配的重试返回原有记录及其坐标。较早的观察记录保留原有的规范化文本、摘要与偏移。

模式版本 `15` 为较早且仍有效的 V8 Retain 任务建立按租户、作用域、会话和目标序号划分的索引。已有任务记录与回执的含义不变。

模式版本 `16` 为原文片段的全文索引增加精确的租户和命名空间词项。限定作用域的词法检索同时匹配这些词项和原文。作用域词项的排序权重为零。常用词在授权范围内仍可能匹配大量需要排序的记录。

带来源编码器指纹的规范来源向量使用单独的角度签名部分索引。历史 Layer 0 向量不会占用其探测预算，原有的向量和签名仍可用于历史及按 ID 明确指定的片段查询。每个方向的来源探测都先校验来源状态、墓碑、时间、会话和选定编码器，再应用候选上限。

模式版本 `17` 为观察记录到事实的原始来源关联建立索引。已有引用保留已保存的格式。早期内嵌二进制会拒绝打开已升级的数据库。

未分组的事实仍依赖其所有必需来源片段。分组断言在精确的来源片段中使用 `SourceRef.derivation_groups`。每个完整组都能独立支持该修订。撤回片段后，需要该片段的组均失效。另有完整组时，符合条件的修订仍可读取。墓碑重放对各修订的断言证据应用同样的逻辑，仍单独检查终止证据。

带日期的事实变更保留有依据的历史有效区间，也不会延长更早的截止时间。纠正或无日期的撤回会使旧命题在随后记录时间的查询中失效，较早的事务版本仍反映当时已知的信息。SQLite 将事实版本引用与准备好的写入操作一同保存，使重试在原授权范围和删除世代内使用已提交的结果。

<a id="usage"></a>
## 用法

```ts
import {
  createEmbeddedMemoryStorage,
  migrateLegacyMemorySqlite,
} from '@moonweaveai/orsus-experimental-memory-embedded'

const storage = createEmbeddedMemoryStorage({ dbPath: '/path/to/orsus-memory.sqlite' })
await migrateLegacyMemorySqlite('/path/to/legacy/memory.sqlite', storage, { ignoreMissing: true })
```

<a id="model-experience"></a>
## 模型体验

### 存储的记忆证据

#### 模型看到的内容

记忆流水线可通过 `MemoryStoragePort` 读取已授权的观察记录、事实和段落，并将其用作证据。存储包不发起模型请求，也不提供提示词文本。

#### Token 影响

存储包不会直接增加 token。证据的选择、格式和预算由调用方负责。

#### KV 缓存影响

后端没有模型请求缓存。更新和墓碑会改变可供调用方使用的证据，模型请求由调用方组装。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- SQLite 对每个数据库文件串行执行写入。需要团队共享后端的部署可使用 [PostgreSQL 存储](../memory-pg/README.zh.md)。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

无。

</details>
