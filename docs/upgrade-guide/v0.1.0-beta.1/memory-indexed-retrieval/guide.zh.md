---
kind: upgrade-guide
description: "Orsus Memory 采用有界索引稠密检索，返回的符合条件结果可能少于请求数量。"
---

# Orsus Memory 索引检索

[English](guide.md) | 中文

## 变更

内嵌 SQLite 对事实、情节、流程、原始段落、MemCell 和心智模型的嵌入执行有界的角度索引查找，再对符合条件的候选项计算精确余弦相似度。PostgreSQL 使用有界的 HNSW 候选集，再按余弦相似度重排。该版本为通用向量维度增加索引，并移除自动全量补查。

稠密检索采用近似搜索。请求数量是返回上限。限定作用域或历史时间的查询可能返回更少条目，也可能没有命中。作用域、嵌入空间、有效和记录时间截止点以及来源撤销状态仍用于筛选。SQLite 按显式事实 ID 查询时使用有界索引查找。

直接搜索候选事实时，可用 `factCandidates: "current_revision"` 读取符合条件的当前记录修订，包括有效期有截止点的修订。用 `"active"` 读取开放且符合条件的事实。两种模式都在排序前筛选。普通历史查询省略该选项，并保留明确的记录时间截止点。

Layer 0 的直接轨迹搜索也会在作用域内使用词法索引和规范化前置条件的精确索引。非空搜索可返回较短的列表。空搜索仍会列出最近符合条件的轨迹，并可按匹配的前置条件排序。

PostgreSQL 的实时观察记录搜索和上下文包加载按已提交的观察记录接收时间判断可见性。HTTP `metadata.recorded_at` 是描述性元数据。有效期从来源提供的 `event_time` 开始，未提供时从接收时间开始。

## 迁移

1. 启动服务前先应用 PostgreSQL 迁移至 `034`。SQLite 在打开时升级至模式版本 `17`。PostgreSQL `023` 和 SQLite `13` 为来源片段建立索引。PostgreSQL `024` 增加读取证据元数据，`025` 在排名数量限制之前执行双时态事实筛选。PostgreSQL `026` 和 SQLite `14` 为新观察记录保留逐字输入。PostgreSQL `027` 和 SQLite `15` 为 worker 的顺序检查建立索引。SQLite `16` 为原文片段建立按作用域划分的倒排索引项。PostgreSQL `028` 增加精确的场景线索元数据。`029` 至 `031` 在使用索引的 BM25 查询中筛选符合条件的场景、原文段落和确切事实修订。PostgreSQL `032` 按每次调用生成词法检索计划。`033` 保留原文与符合条件的分段，使两者均可独立寻址。较早的稠密检索、轨迹和时间迁移仍按原顺序执行。早期内嵌二进制会拒绝打开已升级的数据库。两种存储均保留原始向量。
2. 保留现有备份及最新墓碑账本。使用升级后的存储工具恢复，读取旧备份前先完成迁移。保留命名空间墓碑，使已撤销的观察记录继续保持隐藏。
3. 直接调用 PostgreSQL 时，移除 `DenseSearchQuery.enableExactFallback`，并停止依赖 `pgvector_exact_fallback` 引擎标签。接受少于请求上限的结果，包括空结果。使用 [PostgreSQL 的 `denseSearch`](../../../../packages/experimental/memory-pg/README.zh.md#capabilities) 或 [SQLite 的 `angularSearch`](../../../../packages/experimental/memory-embedded/README.zh.md#capabilities) 配置检索预算。
4. 在升级后的数据库上检查一个当前查询和一个历史查询。确认候选列表较短时，结果仍符合请求的作用域和时间条件。
5. 执行隔离的历史重放时，在写入前通过 `MemoryPipeline` 或 `startLiveMemoryServer({ now })` 提供受信任的进程内时钟。查询早期事件与较晚接收时间之间的截止点，确认观察记录从接收时间起才符合可见条件。
