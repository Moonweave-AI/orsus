# 记忆

[English](memory.md) | 中文

实验性记忆 Service Definition 把 resident 所知的内容存为有效时间事实与 episode 摘要。本页记录 [`packages/experimental/memory/src/types.ts`](../../packages/experimental/memory/src/types.ts) 与 [`semantics.ts`](../../packages/experimental/memory/src/semantics.ts) 中的共享类型与语义；相关决策由 [Resident agents Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md) 负责。`ctx.memory` 是抽象服务：provider 负责存储与索引，消费方负责召回与写入。

## 标识

`FactId` 与 `ResidentId` 是[品牌化](core.zh.md#branded-ids)字符串。`FactId` 在所有 resident 之间唯一，且在事实失效后仍然有效，因为失效从不删除记录。`ResidentId` 在本包中以品牌名 `ResidentId` 声明而不是导入，因为 resident 包依赖 memory，反向导入会形成包循环；来自任一声明的值可以互换。`human` 操作者的 principal 是普通 `string`。

## 事实与可信等级

事实自 `validFrom`（含）起成立，至 `invalidAt`（不含）止。每条事实都记录其来源 Session 事件，并带有一个可信等级。

```ts type-equiv
/**
 * How far the origin of a fact is trusted, from most to least trusted.
 *
 * - `verified`: confirmed by a human or read from a system of record.
 * - `internal`: derived from content the harness itself produced or an owner supplied, such as the resident's own
 *   work turns.
 * - `untrusted`: derived from content the harness did not author or verify, such as fetched pages and inbound
 *   messages. Recall down-weights and marks these facts, and they cannot alone justify an action above L1.
 */
type Trust = 'verified' | 'internal' | 'untrusted'
```

`recall` 把 `untrusted` 事实的分数乘以 provider 配置的权重，并设置 `untrustedMarker`。`minTrust` 只接纳该等级及更可信的事实；省略时接纳所有等级。

```ts type-equiv
/** The Session event a fact was derived from; every memory write names one. */
interface MemorySource {
  readonly session: SessionId
  /** Sequence number of the event within {@link session}. */
  readonly seq: number
}
```

```ts type-equiv
/**
 * One fact to remember for a resident.
 *
 * `validFrom` is when the statement became true in the world, not when it was written. A provider records the write
 * time separately and never lets a write alter an existing fact's statement.
 */
interface MemoryWrite {
  readonly resident: ResidentId
  readonly statement: string
  /** Names the statement is about; providers match entities exactly, case-insensitively. */
  readonly entities: readonly string[]
  readonly validFrom: Date
  readonly source: MemorySource
  readonly trust: Trust
  /**
   * An earlier fact of the same resident that this one replaces. The provider invalidates it at {@link validFrom}
   * as part of the same write, with the system actor and job `supersession`.
   */
  readonly supersedes?: FactId
}
```

```ts type-equiv
/** A stored fact as listed, without any query-relative score. */
interface MemoryFact {
  readonly id: FactId
  readonly statement: string
  readonly entities: readonly string[]
  /** First instant at which the fact holds. */
  readonly validFrom: Date
  /** First instant at which the fact no longer holds; absent while it has not been invalidated. */
  readonly invalidAt?: Date
  readonly source: MemorySource
  readonly trust: Trust
}
```

```ts type-equiv
/** A fact returned by {@link MemoryService.recall} with its query-relative rank. */
interface MemoryItem extends MemoryFact {
  /** Relevance after trust weighting; larger is more relevant. Scores are comparable only within one result. */
  readonly score: number
  /** True exactly when {@link trust} is `untrusted`; consumers must show or forward the marker with the statement. */
  readonly untrustedMarker: boolean
}
```

## as-of 召回

```ts type-equiv
/** A recall request as callers write it; omitted fields take the defaults in {@link RecallSpec}. */
interface RecallQuery {
  readonly resident: ResidentId
  /** Free text matched against statements. */
  readonly text: string
  /** Entities that add exact matches ahead of text matches. */
  readonly entities?: readonly string[]
  /** The instant to evaluate facts at. Defaults to the current time. */
  readonly asOf?: Date
  /** Maximum number of items returned; a positive safe integer. */
  readonly limit: number
  /** Least trusted level admitted. Defaults to `untrusted`, which admits every fact. */
  readonly minTrust?: Trust
}
```

```ts type-equiv
/** A {@link RecallQuery} with every default applied; providers search with this value. */
interface RecallSpec {
  readonly resident: ResidentId
  readonly text: string
  readonly entities: readonly string[]
  readonly asOf: Date
  readonly limit: number
  readonly minTrust: Trust
}
```

`resolveRecallQuery` 把 `RecallQuery` 转为已填充 `asOf`、`entities` 与 `minTrust` 的 `RecallSpec`，并拒绝不是正安全整数的 `limit` 和无效的 `asOf`。provider 用该 spec 搜索，以 `scoreFact` 构造条目，并返回 `selectRecall(items, spec)`。

`selectRecall` 仅当 `validFrom <= asOf`，且 `invalidAt` 不存在或 `invalidAt > asOf`，并且可信等级满足 `minTrust` 时保留条目。排序依次为 `score` 降序、`validFrom` 较晚者优先、`FactId` 较小者优先，最多保留 `limit` 条。因此以过去的 `asOf` 召回会返回后来被失效的事实，而在 `invalidAt` 或之后召回则不会。

时间仅指有效时间：服务不提供“某个过去认知时刻 resident 持有哪些事实”的查询。

## 失效与操作者

`invalidate(id, at, reason, actor)` 把 `invalidAt` 设为 `at`；`at` 可以在过去或未来，但不得早于 `validFrom`。首次失效会被保留。携带 `supersedes` 的 `MemoryWrite` 会在同一步骤中，于自身的 `validFrom` 使被指明的事实失效。

```ts type-equiv
/** Who invalidated a fact; recorded with the invalidation. */
type MemoryActor =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: ResidentId }
  | { readonly kind: 'system'; readonly job: MemorySystemJob }
```

```ts type-equiv
/** Provider-internal jobs that invalidate facts: nightly consolidation and replacement by a superseding write. */
type MemorySystemJob = 'consolidation' | 'supersession'
```

`formatActor` 把操作者渲染为 `human:<principal>`、`agent:<resident>` 或 `system:<job>`。agent 操作者只能使自己 resident 的事实失效。

## 列表、episode 与整合

`listCurrent` 返回当前成立的事实，按 `validFrom` 较晚者优先、再按 `FactId` 较小者优先排序。分页请求在 `after` 中给出上一页的最后一项；排序不依赖列表时刻，因此翻页期间已列出的事实被失效时，游标仍然有效。

```ts type-equiv
/** A forward page request over an ordered fact list. */
interface MemoryPageRequest {
  /** Maximum number of items in the page; a positive safe integer. */
  readonly limit: number
  /** The last item of the previous page. Absent for the first page. */
  readonly after?: FactId
}
```

```ts type-equiv
/** One page of an ordered fact list. */
interface MemoryPage<T> {
  readonly items: readonly T[]
  /** The `after` value that continues the list; absent when this page is the last. */
  readonly next?: FactId
}
```

```ts type-equiv
/** A commitment extracted from an episode; the resident's commitment ledger, not memory, is its system of record. */
interface EpisodeCommitment {
  /** Counterparty as extracted, before resolution to a member. */
  readonly to: string
  readonly what: string
  readonly due?: Date
}
```

```ts type-equiv
/** A summary of a contiguous event range of one Session. */
interface MemoryEpisode {
  readonly resident: ResidentId
  readonly session: SessionId
  /** First summarized event sequence number, inclusive. */
  readonly fromSeq: number
  /** Last summarized event sequence number, inclusive. */
  readonly toSeq: number
  readonly summary: string
  readonly commitments: readonly EpisodeCommitment[]
}
```

`recordEpisode` 存储某个 Session 的事件区间 `fromSeq` 至 `toSeq` 的摘要。提取出的承诺随 episode 一并传递；resident 的承诺账本是其记录系统。

```ts type-equiv
/** The creation-time range a consolidation pass covers: from inclusive, to exclusive. */
interface ConsolidationWindow {
  readonly from: Date
  readonly to: Date
}
```

```ts type-equiv
/** What one consolidation pass changed. */
interface ConsolidationReport {
  readonly resident: ResidentId
  readonly window: ConsolidationWindow
  /** Number of duplicate facts folded into a surviving fact. */
  readonly merged: number
  /** Facts invalidated because a newer fact contradicts them. */
  readonly invalidated: readonly FactId[]
  /** Number of unused facts whose recall weight was reduced. */
  readonly decayed: number
  /** The resident's regenerated self-summary; absent when the pass did not write one. */
  readonly selfSummary?: string
}
```

## 失败

`MemoryError` 带有稳定的 `code`，并在涉及某条事实时带有 `fact`。每个 code 都使已存储的事实保持不变。

| Code | 触发条件 |
|---|---|
| `MEMORY_INVALID_REQUEST` | limit、分页、日期或时间窗超出范围 |
| `MEMORY_INVALID_INTERVAL` | `at` 早于该事实的 `validFrom` |
| `MEMORY_FACT_NOT_FOUND` | 事实 id（包括 `supersedes` 或 `after`）未知 |
| `MEMORY_FACT_ALREADY_INVALID` | 该事实已有 `invalidAt` |
| `MEMORY_FORBIDDEN` | 操作者无权修改该事实 |

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmemory--memoryservice-abstract-seam"></a>

### `ctx.memory` — `MemoryService` (abstract seam)

Abstract resident memory service. Subclass, implement the abstract methods, and load the subclass as a plugin; it registers as `ctx.memory` (one provider per context).

Facts carry a validity interval: a fact holds from `validFrom` inclusive until `invalidAt` exclusive. Invalidating a fact sets `invalidAt` and keeps the row, so history stays readable and a wrong fact is withdrawn without erasure. Every fact names the Session event it came from and carries a Trust level.

Implementations must honor these semantics:

- recall evaluates facts at `asOf` (default: now) and never returns a fact with `validFrom > asOf` or `invalidAt <= asOf`. Results are ordered by descending `score`; an `untrusted` fact has its score multiplied by the provider's configured weight and carries `untrustedMarker: true`. `minTrust` removes less trusted facts. The helpers resolveRecallQuery, scoreFact, and selectRecall implement these rules.
- Recall and listing return only the addressed resident's facts. Facts never move between residents.
- remember never alters an existing statement. A write carrying `supersedes` invalidates the named fact at the new fact's `validFrom` in the same atomic step.
- invalidate never deletes. It rejects with a MemoryError and changes nothing when the fact is unknown, already invalidated, addressed by an agent of another resident, or `at` precedes its `validFrom`.
- listCurrent lists facts that hold now in the order of compareListedFacts.

```ts cordis-catalog
/**
 * Find facts relevant to a query, as they held at one instant.
 * @param query - resident, text, optional entities, instant, limit, and minimum trust.
 * @returns at most `limit` items that hold at the resolved `asOf`, best first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or an invalid `asOf`.
 */
abstract recall(query: RecallQuery): Promise<readonly MemoryItem[]>

/**
 * Store one fact.
 * @param write - the fact, its source event, and its trust level.
 * @returns the id of the stored fact.
 * @throws {MemoryError} when `supersedes` cannot be invalidated at `validFrom` (`MEMORY_FACT_NOT_FOUND`,
 * `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or `MEMORY_FORBIDDEN` for another resident's fact); no
 * fact is stored.
 */
abstract remember(write: MemoryWrite): Promise<FactId>

/**
 * Withdraw a fact from recall at an instant, keeping its history.
 * @param id - the fact to invalidate.
 * @param at - the first instant at which the fact no longer holds; it may be in the past or the future.
 * @param reason - why the fact is withdrawn, recorded with the invalidation.
 * @param actor - who withdraws it, recorded with the invalidation.
 * @returns after the invalidation is durable.
 * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND`, `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or
 * `MEMORY_FORBIDDEN`; no fact changes.
 */
abstract invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void>

/**
 * Merge duplicates, invalidate contradicted facts, decay unused facts, and refresh the self-summary of one resident.
 * @param resident - whose memory to consolidate.
 * @param window - the creation-time range of facts and episodes to examine.
 * @returns what the pass changed.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the window is empty or reversed.
 */
abstract consolidate(resident: ResidentId, window: ConsolidationWindow): Promise<ConsolidationReport>

/**
 * List the facts that hold now.
 * @param resident - whose facts to list.
 * @param page - page size and continuation.
 * @returns one page ordered by {@link compareListedFacts}.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit`; `MEMORY_FACT_NOT_FOUND` for an unknown
 * `after`.
 */
abstract listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>>

/**
 * Record the summary of a Session event range.
 * @param episode - the resident, the Session range, the summary, and the extracted commitments.
 * @returns after the episode is durable.
 */
abstract recordEpisode(episode: MemoryEpisode): Promise<void>
```

Types: [ResidentId](resident.zh.md)

Source: [`packages/experimental/memory/src/index.ts`](../../packages/experimental/memory/src/index.ts)

<a id="ctxresidentmemory--residentmemorylink-abstract-seam"></a>

### `ctx.residentMemory` — `ResidentMemoryLink` (abstract seam)

Abstract bridge between the memory tools and the resident package. The resident package subclasses it, implements both methods, and loads the subclass as a plugin; it registers as `ctx.residentMemory` (one provider per context).

Implementations must honor these semantics:

- residentOf answers only for a Session that a resident thread owns. A fork of such a Session is not owned.
- requestForget never invalidates a fact. It records one pending request per (resident, fact) and reports a repeat as `already-pending`. The request stays recorded until a reviewer acts on it.

```ts cordis-catalog
/**
 * Find the resident that owns a Session.
 * @param session - the calling Session.
 * @returns the resident, or undefined when no resident thread owns the Session.
 */
abstract residentOf(session: SessionId): Promise<ResidentId | undefined>

/**
 * Record a pending request to withdraw a fact.
 * @param request - the resident, the fact, the reason, and the carrying event.
 * @returns the identity of the recorded or already pending request.
 * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is unknown, `MEMORY_FORBIDDEN` when it belongs to
 * another resident, or `MEMORY_FACT_ALREADY_INVALID` when it no longer holds; nothing is recorded.
 */
abstract requestForget(request: ForgetRequest): Promise<ForgetReceipt>
```

Types: [ResidentId](resident.zh.md) · [SessionId](core.zh.md)

Source: [`packages/experimental/tool-memory/src/link.ts`](../../packages/experimental/tool-memory/src/link.ts)
<!-- END GENERATED cordis-surface -->
