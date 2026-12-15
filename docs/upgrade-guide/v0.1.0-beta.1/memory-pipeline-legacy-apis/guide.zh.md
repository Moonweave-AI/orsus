---
kind: upgrade-guide
description: "Orsus 记忆移除旧的流水线接口，将上下文查询 ID 绑定到调用方和命名空间，并排除缺少可验证来源关联的旧关系图边。"
---

# Orsus 记忆流水线接口变更

[English](guide.md) | 中文

## 变更

`@moonweaveai/orsus-experimental-memory-pipeline` 移除 `/cli` 子路径和 `runMemoryPipelineCli` 导出。`MemoryStoragePort` 及其流水线适配器移除六个存储方法，`MemoryMathPort` 和 `createMemoryMathAdapter()` 仅提供倒数排名融合、PageRank 和重放优先级计算。数据库迁移历史仍由存储包维护。

SQLite 和 PostgreSQL 会从图查询和召回中排除无法从已存储字段确认录入来源或引用来源的旧流水线边。数据库保留这些记录供维护使用。新录入的边在重启后仍保留标签、同一范围内的事实关联和失效时间。

`POST /v1/context:build` 现在将缓存的查询 ID 绑定到调用方和主命名空间。旧的内联 `retrieval` 字段仍接受之前的搜索响应。如果已无缓存，服务器将按其计划重新搜索并返回新的查询 ID。上下文和引用来自服务器的搜索结果。

SQLite 备份恢复必须重放删除墓碑记录。若恢复请求设置了 `replayTombstones: false`，请求会失败，当前数据库不会修改。

存储就绪前，Cordis 记忆操作返回 `DEPENDENCY_UNAVAILABLE`。PostgreSQL 使用单个应用连接 URL，数据库迁移独立执行。

## 迁移

1. 在仓库检出目录中执行 `node memory-system/scripts/memory-ctl.mjs <command>`，即可使用原分发器的命令，包括 `doctor`、`verify-math` 和 `verify-lifecycle`。若要在 TypeScript 中嵌入 HTTP 服务器，请从流水线主包导入 `createMemoryHttpServer` 或 `startLiveMemoryServer`。
2. 从自定义流水线适配器中移除 `getWritePolicy`、`saveWritePolicy`、`expandObservationWindow`、`getSegmentationCursor`、`commitSegmentation` 和 `listFinalizedSpans`。通过 `MemoryPipeline.ingest()` 写入观察记录，并用 `flushSession()` 完成会话批次。若需直接维护已有的嵌入式存储，驱动仍提供这六个方法，并导出 `WritePolicyRecord`、`EpisodeSpan` 和 `SpanInformationClass`。
3. 从自定义数学适配器中移除 `fsrsRetrievability`、`applyFsrsActivationGate`、`detectChangepointIndices`、`noveltyFromCosine`、`evaluateEvidenceGapCoverage`、`evaluateMemR3RoundProgress`、`evaluateMemR3Stop` 和 `orderChronologicalTimeline`。独立计算可从 `@moonweaveai/orsus-experimental-memory-math` 导入相应原语。前四项分别使用 `fsrs6Retrievability`、`applyFsrsActivationGate`、`BocpdDetector` 和 `noveltyFromCosineSimilarity`，后四项在数学包中使用同名导出。
4. 从数学包导入 `cosineSimilarity`、`updateUtilityEma` 和 `fuseMultiLayerRrf`。余弦相似度和 EMA 分数从 `.value` 读取。用 `createExpectedUtility` 构造 EMA 的估计值输入。用 `fsrs6Step` 替换 `fsrsStep`，并传入上次状态和明确的复习时间戳。
5. 请根据仍然保留的来源重新建立被排除的关联，或通过集成重新录入。设置 `MemoryEdgeWrite.factId` 时，请使用同一范围内仍保留的事实。若要使常驻 Agent 范围以外的边失效，请向 `MemoryService.invalidateEdge` 传入已授权的范围作为第五个参数。查询关系图，确认变更已生效。
6. REST 客户端应使用同一调用方和命名空间，将 `POST /v1/memory:search` 返回的 `query_id` 传给 `POST /v1/context:build`。记录反馈时，请使用上下文响应中的 `query_id` 和 `context_pack_id`。
7. 用更新后的包对集成代码执行类型检查，然后写入并完成一个测试会话，确认召回结果包含预期证据。
8. 恢复 SQLite 备份时，请省略 `replayTombstones`，或将其设为 `true`。确认恢复已成功，且备份后已删除的内容仍未出现。
9. 使用数据库迁移角色应用 PostgreSQL 迁移。将 `postgresUrl` 设为非超级用户且没有 `BYPASSRLS` 的应用角色连接 URL。在记忆设置中检查是否就绪。
