# 记忆

[English](memory.md) | 中文

实验性记忆 Service Definition 把 resident 所知的内容存为有效时间事实与 episode 摘要。本页记录 [`packages/experimental/memory/src/types.ts`](../../packages/experimental/memory/src/types.ts) 、[`semantics.ts`](../../packages/experimental/memory/src/semantics.ts) 与 [`compile.ts`](../../packages/experimental/memory/src/compile.ts) 中的共享类型与语义；相关决策由 [Resident agents Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md) 负责。`ctx.memory` 是抽象服务：provider 负责存储与索引，消费方负责召回与写入。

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

`recall` 为 `untrusted` 事实设置 `untrustedMarker`。流水线提供方保留各可信等级条目的检索顺序。`minTrust` 只接纳该等级及更可信的事实；省略时接纳所有等级。 `memory_remember` 工具以本轮已接纳输入与调用所引用工具结果中最低的可信等级存入事实，且不高于 `internal`；`trustFloor` 为 `untrusted` 的 `memory_recall` bundle 会把本轮标记为不可信，使其自治等级上限为 L1。只有 `confirmFact` 能达到 `verified`：它在人类批准后，把当前事实替换为 `verified` 副本。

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
  /** Target scope in the 5-layer hierarchy; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  /** Memory record kind; defaults to `fact`. */
  readonly kind?: MemoryKind | undefined
  readonly statement: string
  /** Names the statement is about; providers match entities exactly, case-insensitively. */
  readonly entities: readonly string[]
  /** Explicit subject and single-valued predicate; both are required for conflict detection. */
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly validFrom: Date
  readonly source: MemorySource
  readonly trust: Trust
  /** Whether the fact starts pinned (Mnemosyne Protected) in the Memory Explorer and prompt priority. */
  readonly pinned?: boolean | undefined
  /** Optional bi-temporal entity-relation edges linked to this fact. */
  readonly relations?: readonly MemoryRelationLink[] | undefined
  /** Optional custom tags for Mem0/OpenMemory categorization and filtering. */
  readonly tags?: readonly string[] | undefined
  /** Optional flat key-value metadata attached to the fact. */
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
  /** Optional harness/client attribution id (defaults to `'orsus'`, e.g. `'mcp'`, `'codex'`, `'antigravity'`). */
  readonly clientId?: string | undefined
  /** Optional Space identifier associated with this write for lifecycle and governance auditing. */
  readonly spaceId?: string | undefined
  /** When true, treat this write as an explicit retraction/negation targeting matching active facts in the scope. */
  readonly retract?: boolean | undefined
  /**
   * An earlier fact that this one replaces. `remember` requires the same resident; `recordFact` requires the same
   * write scope and permits other contributors only in shared scopes. The provider invalidates it at {@link validFrom}
   * as part of the same write, with the system actor and job `supersession`. The write must be at least as trusted
   * as the replaced fact; otherwise the provider rejects it with `MEMORY_FORBIDDEN`.
   */
  readonly supersedes?: FactId | undefined
}
```

```ts type-equiv
/** A stored fact as listed, without any query-relative score. */
interface MemoryFact {
  readonly id: FactId
  readonly statement: string
  readonly entities: readonly string[]
  /** Explicit subject and single-valued predicate; both are required for conflict detection. */
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  /** Scope layer and id when scoped beyond the legacy resident default. */
  readonly scope?: MemoryScope | undefined
  /** Record kind (`fact`, `preference`, `episode`, or `procedure`). */
  readonly kind?: MemoryKind | undefined
  /** Whether the fact is pinned (Mnemosyne Protected) by a human or workflow. */
  readonly pinned?: boolean | undefined
  /** Whether the fact is paused (OpenMemory Paused) and excluded from prompt injection and recall. */
  readonly paused?: boolean | undefined
  /** Instant when the fact was paused, when paused. */
  readonly pausedAt?: Date | undefined
  /** Number of recorded recalls that surfaced this fact. */
  readonly accessCount?: number | undefined
  /** First instant at which the fact holds. */
  readonly validFrom: Date
  /** Optional explicit end of reality validity; absent while still open-ended. */
  readonly validTo?: Date | undefined
  /** First instant at which the fact no longer holds; absent while it has not been invalidated. */
  readonly invalidAt?: Date | undefined
  /** Instant when this fact version was recorded in knowledge storage. */
  readonly recordedFrom?: Date | undefined
  /**
   * Instant when this fact was first recorded, before a later revision gave it an end or confirmed it. Set by
   * {@link MemoryService.getFactHistory} of engines that keep revisions.
   */
  readonly firstRecordedFrom?: Date | undefined
  /** Instant when knowledge of this version was superseded or retracted; absent while current. */
  readonly recordedTo?: Date | undefined
  /** Epistemic status tracked by bitemporal engines (`supported`, `disputed`, `superseded`, `invalidated`). */
  readonly epistemicStatus?: MemoryEpistemicStatus | undefined
  /** Monotonic version revision number when persisted by a versioned engine. */
  readonly revision?: number | undefined
  /** Instant when the fact was soft-archived, if archived. */
  readonly archivedAt?: Date | undefined
  /** Direct predecessor fact id when this fact superseded an earlier version. */
  readonly supersedesFactId?: FactId | undefined
  /** Optional custom tags attached to the fact. */
  readonly tags?: readonly string[] | undefined
  /** Optional flat key-value metadata attached to the fact. */
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
  readonly source: MemorySource
  readonly trust: Trust
}
```

```ts type-equiv
/** A fact returned by {@link MemoryService.recall} with its query-relative rank. */
interface MemoryItem extends MemoryFact {
  /** Provider's relevance score. Larger is more relevant within one result. */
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
  /** Optional single scope to query; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  /** Ordered hierarchical scopes to search (e.g. `session -> agent -> project -> space -> global`). */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Restrict recalled records to these scope layers. */
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  /** Restrict recalled records to these kinds. */
  readonly kinds?: readonly MemoryKind[] | undefined
  /** Free text matched against statements. */
  readonly text: string
  /** Entity names offered for exact fact lookup. */
  readonly entities?: readonly string[] | undefined
  /** The instant to evaluate facts at. Defaults to the current time. */
  readonly asOf?: Date | undefined
  /**
   * Knowledge cutoff: only facts and invalidations the provider had recorded by this instant count, so a fact learned
   * after `asOf` with an earlier `validFrom` stays hidden. Defaults to the resolved `asOf`, so an as-of query never
   * sees later knowledge; pass a later instant to ask what held at `asOf` according to what is known by then.
   */
  readonly recordedBy?: Date | undefined
  /** Maximum number of items returned; a positive safe integer. */
  readonly limit: number
  /** Least trusted level admitted. Defaults to `untrusted`, which admits every fact. */
  readonly minTrust?: Trust | undefined
  /**
   * Whether the provider records that the returned facts were used, which a provider may count against their
   * decay. False asks it to change no stored state. Defaults to true.
   */
  readonly recordUse?: boolean | undefined
  /** Optional harness/client attribution id logged on `RECALL` lifecycle events (defaults to `'orsus'`). */
  readonly clientId?: string | undefined
  /** Aborted when the caller stops waiting. A provider should then stop working and may reject. */
  readonly signal?: AbortSignal | undefined
  /** Time in milliseconds after which the caller stops waiting, for a provider that can bound its own work. */
  readonly deadlineMs?: number | undefined
  /**
   * Whether the search may ask a language model, for example which time span the text means. Each question takes
   * seconds, so a search that a prompt waits for passes false. Defaults to true.
   */
  readonly modelSteps?: boolean | undefined
}
```

```ts type-equiv
/** A {@link RecallQuery} with every default applied; providers search with this value. */
interface RecallSpec {
  readonly resident: ResidentId
  readonly scope?: MemoryScope | undefined
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  readonly kinds?: readonly MemoryKind[] | undefined
  readonly text: string
  readonly entities: readonly string[]
  readonly asOf: Date
  readonly recordedBy: Date
  readonly limit: number
  readonly minTrust: Trust
  readonly recordUse: boolean
  readonly clientId?: string | undefined
}
```

`resolveRecallQuery` 把 `RecallQuery` 转为已填充 `asOf`、`recordedBy`（默认 `asOf`）、`entities`、`minTrust` 与 `recordUse` 的 `RecallSpec`，并拒绝不是正安全整数的 `limit` 和无效的 `asOf` 或 `recordedBy`。流水线提供方按检索顺序返回符合条件的事实，并用调用方原始的时间字段区分当前读取与指定时点读取。自行计算分数的提供方可使用 `scoreFact` 和 `selectRecall`。

`selectRecall` 仅当 `validFrom <= asOf`，且 `invalidAt` 不存在或 `invalidAt > asOf`，并且可信等级满足 `minTrust` 时保留条目。排序依次为 `score` 降序、`validFrom` 较晚者优先、`FactId` 较小者优先，最多保留 `limit` 条。因此以过去的 `asOf` 召回会返回后来被失效的事实，而在 `invalidAt` 或之后召回则不会。

时间有两条轴。`asOf` 选取有效时刻，`recordedBy` 选取知识截止时刻：提供方在其之后记录的事实即使 `validFrom` 更早也会被隐藏，在其之后记录的失效会被忽略。使用默认截止时刻时，按时点查询能还原记忆当时所知，因此回测无法偷看未来；更晚的 `recordedBy` 则询问按当时已知信息，`asOf` 时刻什么成立。

## 失效与操作者

`invalidate(id, at, reason, actor)` 把 `invalidAt` 设为 `at`；`at` 可以在过去或未来，但不得早于 `validFrom`。首次失效会被保留。携带 `supersedes` 的 `MemoryWrite` 会在同一步骤中，于自身的 `validFrom` 使被指明的事实失效，且仅当写入的可信等级不低于被指明的事实。

Orsus Retain 流水线无法提交提取出的变化时，可保留原文段落并报告部分完成。[流水线包参考](../../packages/experimental/memory-pipeline/README.zh.md)说明来源回执与核对后的写入。

`correctFact(resident, fact, at, reason, actor)` 是人工纠正路径。仅当事实属于被指明的常驻 agent 且在 `at` 时仍然成立时，它才在一次更新中使该事实失效；缺失、属于其他常驻 agent 以及已失效的事实都以同一个 `MEMORY_FACT_NOT_FOUND` 错误报告。纠正一个已安排未来 `invalidAt` 的事实会覆盖先前的失效及其归属记录。被纠正的事实自 `at` 起不再出现在 `recall` 和 `listCurrent` 中。

`confirmFact(resident, fact, at)` 是人类确认路径。它把被寻址 resident 的当前事实替换为自 `max(at, fact.validFrom)`（经下限钳制，避免时钟偏差拒绝人类批准）起有效、可信等级为 `verified` 的副本，陈述、实体和来源保持不变；原事实在同一时刻作为替代而失效。它通过 `listCurrent` 找到事实，因此所有 provider 都支持；事实缺失、属于其他 resident 或已失效时报告 `MEMORY_FACT_NOT_FOUND`。`leastTrusted(levels)` 把多个来源的可信等级合并为派生事实的可信等级。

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

`MemoryListQuery` 在分页前按访问范围、时间、字面文本、可信等级、类型和控制状态筛选可见修订。游标按生效时间降序、事实 ID 升序推进。暂停的记忆仍可查看，召回时将其排除。`MemoryFactHistory` 沿同一范围内可见的修订追溯，遇到已撤回的证据时停止。[工作区同步](../../packages/experimental/client-ui-knowledge/README.zh.md#memory-explorer)先记录授权来源，模型提取单独执行。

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
  /** Scope in the 5-layer hierarchy; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  readonly session: SessionId
  /** First summarized event sequence number, inclusive. */
  readonly fromSeq: number
  /** Last summarized event sequence number, inclusive. */
  readonly toSeq: number
  readonly summary: string
  readonly commitments: readonly EpisodeCommitment[]
  /**
   * Trust of the content the summary was derived from. Omitted means `internal`: the resident's own work turns.
   * A provider stores the level and weights `untrusted` episodes like `untrusted` facts at compile.
   */
  readonly trust?: Trust | undefined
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
  readonly selfSummary?: string | undefined
  /** Persisted run id when logged to `consolidation_runs`. */
  readonly runId?: ConsolidationRunId | undefined
  /** Number of high-utility facts promoted to a broader scope layer. */
  readonly promoted?: number | undefined
  /** Unresolved contradictions detected during consolidation for human review. */
  readonly contradictions?: readonly MemoryContradiction[] | undefined
  /** Human-readable summary of consolidation changes. */
  readonly summary?: string | undefined
}
```

一次提取包含一个片段、其事实和一个提取标识。支持该操作的提供方原子提交批次并返回事实标识。相同标识和输入会返回相同回执。相同标识搭配不同输入会失败。

## 编译召回

`compile(query, { asOf?, recordedBy?, tokenBudget })` 用一个 bundle 取代排序列表：包含在 token 预算内的事实与 episode 摘要、返回事实之间的矛盾，以及其中最低的可信等级。

| Bundle 字段 | 含义 |
|---|---|
| `facts` | 按排名排列的 `MemoryItem`。所返回矛盾的每个成员都在其中；若某成员自身未命中查询，其分数为 `0`。 |
| `episodes` | 在 `recordedBy` 当时或之前记录的 episode 摘要，按文本匹配排名，`untrusted` 的摘要与 `untrusted` 事实采用相同的权重。 |
| `contradictions` | `MemoryContradiction`：`entity`、`predicate`、`preferred` 事实 id，以及所有成员的 id。 |
| `trustFloor` | 所返回证据中最低的可信等级；空 bundle 为 `verified`。按召回可信度标记回合污染的消费方读取此字段。 |
| `tokens`、`omitted` | 估算的已用 token 数，以及因放不进预算而被舍弃的事实、矛盾与 episode 数量。 |
| `sourceEvidence` | 可选。流水线上下文包中实际呈现的逐字来源片段。每个片段附带来源观察记录、作用域和内容哈希，并记录原始观察记录与呈现片段中的 Unicode 码点偏移，以及片段摘要。 |
| `readerReceipt` | 可选。包含上下文包与查询标识、记录时间截止点、按呈现顺序排列的证据标识，以及可选的呈现文本哈希。 |

`resolveCompile` 应用召回默认值，并拒绝不是正安全整数的 `tokenBudget`。每条陈述或摘要的 token 估算为 `ceil(length / charsPerToken)`，`charsPerToken` 由提供方配置。`packBundle` 先放置事实（每个矛盾连同全部成员作为一个单元），再放置 episode。放不下的单元整体舍弃，之后更小的单元仍会尝试，因此 `tokens` 不会超过预算。一条事实不会脱离其矛盾的其余成员单独返回。

`CompileQuery` 包含 `resident`、`text`、可选的 `entities`、分别作用于事实与 episode 的候选 `limit`、`minTrust` 和 `recordUse`；`CompileOptions` 包含 `asOf`、`recordedBy` 与 `tokenBudget`。结果类型 `MemoryBundle`、`MemoryContradiction` 与 `MemoryEpisodeItem` 见 [`types.ts`](../../packages/experimental/memory/src/types.ts)。

## 矛盾

同时具有 `entity` 与 `predicate` 的事实陈述一种单值关系；二者在 Unicode 规范化、空白折叠和大小写折叠之后比较。当写入对某关系陈述了不同内容时，仅当其可信度不低于旧事实，才在自身 `validFrom` 处以系统操作者 `supersession` 关闭该关系下当前成立的较旧事实。已存在的、更新且可信度不低于新写入的事实，会在其起点处结束一条回溯写入。新事实可信度较低时，两条事实都保持当前成立，由 `compile` 报告冲突。

`preferred` 是可信度最高的成员；可信度相同时取 `validFrom` 最晚者，再取 `FactId` 较小者。整合按同一可信规则处理剩余冲突，例如由实体别名揭示的冲突。缺少这两个字段之一的事实不会冲突，重复同一陈述的事实是重复项而非矛盾。

## 流程与笔记

`recordProcedure` 把每个 resident 内唯一的 `name` 通过技能名 `skill` 链接到某个已学会的技能，不存储技能正文。`recordProcedureOutcome` 记录一次 `success` 或 `failure` 及其结束时间，`listProcedures` 返回带统计数据的 procedure，最近使用者优先。`MemoryProcedure` 与事实一样带有来源事件和可信等级。

启用 `ctx.memoryEngine` 时，[CUA 录制的流程](../../packages/experimental/cua/README.zh.md)归属绑定的智能体或当前会话。回放时检查审批状态、访问范围和录制环境。用文字替换流程会生成待审候选项。可执行步骤必须来自录制轨迹。

`snapshotNotes` 存储 agent 笔记文件（`/home/agent/NOTES.md`）的文本、读取时刻和可信等级。内容与可信等级都和该 resident 最新快照相同的快照不会新增行。`latestNotes(resident, asOf)` 返回在 `asOf` 当时或之前生成的快照。笔记和 procedure 通过这些方法读取，不经由 `compile`。

## 维护

`maintain({ resident, at, notes? })` 是一次空闲时段的维护：给出 notes 时先生成快照，再整合该 resident 上一次维护之后直至 `at` 创建的全部事实与 episode。提供方记录每个 resident 的窗口终点，因此失败的维护会在同一窗口上重试。心跳的 `maintain` 议程类等调度方在其空闲预算内调用它。提供方也可以运行自己的夜间任务；没有调度方调用 `maintain` 时，它作为后备。

## 失败

`MemoryError` 带有稳定的 `code`，并在涉及某条事实时带有 `fact`。每个 code 都使已存储的事实保持不变。

| Code | 触发条件 |
|---|---|
| `MEMORY_INVALID_REQUEST` | limit、分页、日期或时间窗超出范围 |
| `MEMORY_INVALID_INTERVAL` | `at` 早于该事实的 `validFrom` |
| `MEMORY_FACT_NOT_FOUND` | 事实 id（包括 `supersedes` 或 `after`）未知 |
| `MEMORY_FACT_ALREADY_INVALID` | 该事实已有 `invalidAt` |
| `MEMORY_FORBIDDEN` | 操作者无权修改该事实 |
| `MEMORY_PROCEDURE_NOT_FOUND` | procedure id 未知或属于另一个 resident |

## 存储后端与自托管

Orsus 配置默认在嵌入式 SQLite 上运行 [orsusMem v9](../../packages/experimental/memory-pipeline/README.zh.md)，数据库位于 `<ORSUS_HOME>/memory/agent-memory.sqlite`。启动时依次查找 `<ORSUS_HOME>` 下的 `memory/memory.sqlite` 和 `memory.sqlite`，先备份，再导入找到的第一个旧库（版本 1–8）。也可用 `legacySqlitePath` 指定其他来源。

团队与自托管环境可通过 [`memory-system/infra/docker-compose.yml`](../../memory-system/infra/docker-compose.yml) 切换到外部 PostgreSQL 17（搭配 `pgvector`、ParadeDB `pg_search` BM25 与 `btree_gist`）。参考容器运行 `paradedb/paradedb:0.28.0-pg17`（默认宿主机端口 `5439`），并通过 [`01-extensions-and-roles.sql`](../../memory-system/infra/init/01-extensions-and-roles.sql) 初始化三个角色：负责架构迁移的 `memory_migrator`、启用 `NOBYPASSRLS` 与 `FORCE ROW LEVEL SECURITY` 以保证租户隔离的运行时角色 `memory_app`，以及用于只读诊断的 `memory_readonly`。

在**设置 → 记忆**中先测试 PostgreSQL 连接地址，再切换存储。测试和实际连接采用同一套 [TLS 和连接池设置](../../packages/experimental/memory-pg/README.zh.md)。切换时数据保留在各自的库中。存储与模型选择仅在当前进程生效，重启后重新读取启动配置，保留已下载的模型包。嵌入式数据库恢复时先重放删除记录，再开放读取。

## 本地检索模型包

`packages/experimental/memory-models` 提供三档硬件自适应本地检索模型包，均可在 **设置 → 记忆** 中直接管理，无需 Python 或外部模型服务。

| 质量档位 | 硬件档位标识 | 包含的本地模型 | 磁盘 / 内存占用 | 检索行为 |
|---|---|---|---|---|
| `Off`（关闭） | `tier0_zero_download` | 无（内置词法检索） | 0 MB / ~0 MB | 离线即用的 FTS5 BM25 与子词检索 |
| `Eco`（节能） | `tier1_eco` | `Qwen3-Embedding-0.6B` Q4_K_M GGUF | ~395 MB / ~550 MB | 词法 + 轻量稠密语义混合检索，适配 8 GB 内存主机 |
| `Balanced`（均衡） | `tier1_balanced` | `Qwen3-Embedding-0.6B` Q8_0 GGUF + `bge-reranker-v2-m3` Q4_0 GGUF | ~1.0 GB / ~1.1 GB | 完整稠密语义检索 + 交叉编码器快速精排，适配 16 GB+ 主机 |

[本地模型管理器](../../packages/experimental/memory-models/README.zh.md)根据固定清单校验下载的运行时压缩包和权重。设置分别显示已安装文件、实际检索模式和重建索引进度。内置词法检索无需模型包。提取、反思和综合使用 Orsus 配置的语言模型。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmemory--memoryservice-abstract-seam"></a>

### `ctx.memory` — `MemoryService` (abstract seam)

Abstract resident memory service. Subclass, implement the abstract methods, and load the subclass as a plugin; it registers as `ctx.memory` (one provider per context).

Facts carry a validity interval: a fact holds from `validFrom` inclusive until `invalidAt` exclusive. Invalidating a fact sets `invalidAt` and keeps the row, so history stays readable and a wrong fact is withdrawn without erasure. Every fact names the Session event it came from and carries a Trust level.

Implementations must honor these semantics:

- recall evaluates facts at `asOf` (default: now) and never returns a fact with `validFrom > asOf` or `invalidAt <= asOf`. It also applies a knowledge cutoff, `recordedBy` (default: `asOf`): a fact the provider recorded after the cutoff is hidden, and an invalidation recorded after it is ignored, so an as-of query never sees later knowledge. Results follow the provider's relevance ranking. `untrusted` facts carry `untrustedMarker: true`, and `minTrust` removes less trusted facts.
- Recall and listing return only the addressed resident's facts. Facts never move between residents.
- remember never alters an existing statement. A write carrying `supersedes` invalidates the named fact at the new fact's `validFrom` in the same atomic step, and only when the new fact is at least as trusted as the named one.
- invalidate never deletes. It rejects with a MemoryError and changes nothing when the fact is unknown, already invalidated, addressed by an agent of another resident, or `at` precedes its `validFrom`.
- correctFact withdraws a currently valid fact of the addressed resident, rejecting missing, foreign, and inactive facts uniformly.
- listCurrent lists facts that hold now in the order of compareListedFacts.
- remember closes a current fact of the same `entity` and `predicate` that states something else, at the new fact's `validFrom`, only when the new fact is at least as trusted. Otherwise both stay current and compile reports the conflict.

The service holds four kinds of memory: facts (remember, recall), episodes (recordEpisode), procedures (recordProcedure), and notes (snapshotNotes). compile reads facts and episodes; procedures and notes have their own reads.

```ts cordis-catalog
/**
 * Find facts relevant to a query, as they held at one instant.
 * @param query - resident, optional scope chain, text, optional entities, instant, limit, and minimum trust.
 * @returns at most `limit` items that hold at the resolved `asOf`, best first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or an invalid `asOf`.
 */
abstract recall(query: RecallQuery): Promise<readonly MemoryItem[]>

/**
 * Recall relevant facts and return the full retrieval pipeline trace alongside them.
 * Providers that compute multi-stage graph/vector scores override this to report exact per-stage breakdowns.
 * @param query - recall request.
 * @returns ranked items and diagnostic trace metadata.
 */
async recallWithTrace(query: RecallQuery): Promise<RecallWithTraceResult>

/**
 * Compile what the resident knows about a query at one instant into a bundle within a token budget.
 * @param query - resident, text, optional entities, candidate limit, and minimum trust.
 * @param options - the instant to evaluate at (default: now) and the token budget.
 * @returns facts and episodes that fit the budget, the contradictions among the returned facts, and the least
 * trusted level present. Every member of a returned contradiction is among the facts.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or `tokenBudget`, an invalid `asOf`, or a
 * provider without compiled recall.
 */
compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle>

/**
 * Compile budgeted 5-layer memory across the canonical `session -> agent -> project -> space -> global` scope chain.
 * @param request - runtime identity coordinates, query text, limits, and token budget.
 * @returns compiled bundle packed within the budget alongside retrieval trace and contradictions.
 */
compileLayered(request: LayeredMemoryCompileRequest): Promise<MemoryBundle>

/**
 * Store one fact.
 * @param write - the fact, its source event, and its trust level.
 * @returns the id of the stored fact.
 * @throws {MemoryError} when `supersedes` cannot be invalidated at `validFrom` (`MEMORY_FACT_NOT_FOUND`,
 * `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or `MEMORY_FORBIDDEN` for another resident's fact, or
 * for a `supersedes` target more trusted than the write); no fact is stored.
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
 * Withdraw one resident's currently valid fact from recall, enforcing resident fact ownership.
 * @param resident - resident that owns the fact.
 * @param fact - fact id to invalidate.
 * @param at - first instant at which the fact no longer holds.
 * @param reason - why the fact is withdrawn, recorded with the invalidation.
 * @param actor - who withdraws it, recorded with the invalidation.
 * @param scopes - scopes authorized for this withdrawal. Omit for resident ownership.
 * @returns after the invalidation is durable.
 * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is inactive.
 */
abstract correctFact( resident: ResidentId, fact: FactId, at: Date, reason: string, actor: MemoryActor, scopes?: readonly MemoryScope[], ): Promise<void>

/**
 * Raise one currently valid fact to `verified` after a human confirmed it. The fact is replaced, at `at` (clamped
 * to at least the fact's `validFrom` so clock skew cannot reject an approval), by a copy with the same statement,
 * entities, and source whose trust is `verified`; the original keeps its history.
 * @param resident - resident that owns the fact.
 * @param fact - fact id to confirm.
 * @param at - requested instant at which the verified copy holds; clamped to at least the fact's `validFrom`.
 * @param scopes - scopes authorized for confirmation. An empty list admits no facts.
 * @returns the id of the verified copy.
 * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is not
 * current; `MEMORY_INVALID_REQUEST` when `at` is an invalid date or the fact has a scheduled end (`invalidAt` in the
 * future), which a verified copy could not keep. Nothing changes.
 */
async confirmFact(resident: ResidentId, fact: FactId, at: Date, scopes?: readonly MemoryScope[]): Promise<FactId>

/**
 * Merge duplicates, invalidate contradicted facts, decay unused facts, promote high-utility items, and refresh the self-summary.
 * @param resident - whose memory to consolidate.
 * @param window - the creation-time range of facts and episodes to examine.
 * @param options - optional scope and promotion settings for sleep-time consolidation.
 * @returns what the pass changed.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the window is empty or reversed.
 */
abstract consolidate( resident: ResidentId, window: ConsolidationWindow, options?: ConsolidationOptions, ): Promise<ConsolidationReport>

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
 * Check one resident's fact at the provider's current time without changing memory.
 * @param resident - resident whose fact may be checked.
 * @param fact - the exact fact id.
 * @returns true when the fact belongs to the resident and holds at the sampled time; false for a missing,
 * foreign, future, or invalid fact.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support exact current-fact lookup.
 */
hasCurrentFact(resident: ResidentId, fact: FactId): Promise<boolean>

/**
 * Record the summary of a Session event range.
 * @param episode - the resident, the Session range, the summary, and the extracted commitments.
 * @returns after the episode is durable.
 */
abstract recordEpisode(episode: MemoryEpisode): Promise<void>

/**
 * Publish original durable work events in the owning Resident's private memory before extraction.
 * @param resident - owner established by the Host's retained work thread.
 * @param session - original Session whose authoritative events were read.
 * @param sources - eligible original events in Session sequence order.
 * @param projectSources - queue normal memory derivation when no other writer owns this Session range.
 * @returns after the events are independently available for source retrieval or excluded by deletion.
 */
adoptWorkSessionSources?( resident: ResidentId, session: SessionId, sources: readonly MemoryWorkSessionSource[], projectSources: boolean, ): Promise<void>

/**
 * Start the normal source projection worker using the Host's current Resident authority.
 * @param residents - returns the currently admitted Resident owners for their private namespaces.
 * @returns a disposer that retires the worker and waits for its claimed step before dependency teardown.
 */
registerWorkSourceProjection?(residents: () => readonly ResidentId[]): () => Promise<void>

/**
 * Most tokens a recall should use when its caller names none. Absent on a provider without a setting.
 * @param contextWindow - context window of the model that will read the result, when known.
 * @returns the ceiling in estimated tokens.
 */
recallTokenBudget?(contextWindow?: number): number

/**
 * Publish the original text of one completed conversation turn in `scope` and queue normal memory derivation for it.
 * The provider derives facts from the published text later, in the same scope.
 * @param scope - scope that owns the published text and the facts derived from it.
 * @param session - Session whose committed events supplied the sources.
 * @param sources - the turn's eligible user and assistant events in Session sequence order.
 * @returns after the sources are durable or excluded by an earlier deletion.
 */
retainConversationTurn?(scope: MemoryScope, session: SessionId, sources: readonly MemoryExtractionSource[]): Promise<void>

/**
 * Confirm an episode and its facts under a stable extraction key. A matching retry resumes an
 * interrupted commit or returns its receipt. A changed input or withdrawn original evidence is refused.
 * Providers can publish source-backed records individually before issuing the receipt.
 * @param extraction - the validated source range, episode, facts and original sources when supported.
 * @returns the original or newly committed receipt.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider cannot commit extractions or the key conflicts.
 */
commitExtraction(extraction: MemoryExtraction): Promise<MemoryExtractionReceipt>

/**
 * Store the agent's notes file as it stands. A snapshot identical to the resident's latest one adds no row.
 * @param notes - the resident, complete file text, and the instant it was read.
 * @returns the snapshot id and whether a row was added.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for an invalid date, text over the provider's limit, or a provider
 * without notes.
 */
snapshotNotes(notes: NotesWrite): Promise<NotesReceipt>

/**
 * Read the notes snapshot that was current at an instant.
 * @param resident - whose notes.
 * @param asOf - instant to evaluate; the snapshot with the latest `takenAt` not after it.
 * @returns the snapshot, or undefined when none was taken by then.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for an invalid date or a provider without notes.
 */
latestNotes(resident: ResidentId, asOf: Date): Promise<MemoryNotes | undefined>

/**
 * Remember that a learned skill handles a situation.
 * @param write - resident, unique name, skill link, and origin.
 * @returns the id of the stored procedure.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the resident already has a procedure of that name or the
 * provider has no procedures.
 */
recordProcedure(write: ProcedureWrite): Promise<ProcedureId>

/**
 * Count one use of a procedure's skill.
 * @param resident - resident that owns the procedure.
 * @param procedure - the procedure used.
 * @param outcome - whether the skill did its job.
 * @param at - when the use ended.
 * @returns after the count is durable.
 * @throws {MemoryError} `MEMORY_PROCEDURE_NOT_FOUND` when the procedure is unknown or another resident's;
 * `MEMORY_INVALID_REQUEST` for an invalid date or a provider without procedures.
 */
recordProcedureOutcome(resident: ResidentId, procedure: ProcedureId, outcome: ProcedureOutcome, at: Date): Promise<void>

/**
 * List a resident's procedures, most recently used first, then most recently recorded.
 * @param resident - whose procedures.
 * @param query - size and optional skill filter.
 * @returns at most `limit` procedures.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or a provider without procedures.
 */
listProcedures(resident: ResidentId, query: ProcedureQuery): Promise<readonly MemoryProcedure[]>

/**
 * Run one idle-time pass: snapshot the notes when given, then consolidate everything since the resident's previous
 * pass. A scheduler such as a heartbeat calls this; the provider's own nightly job is the fallback when none does.
 * @param request - resident, window end, and optional notes.
 * @returns the consolidation report and the notes receipt.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when `at` does not follow the previous pass or the provider has no
 * maintenance pass.
 */
maintain(request: MaintenanceRequest): Promise<MaintenanceReport>

/**
 * Record a bi-temporal entity-relation edge in the memory knowledge graph.
 * @param write - edge endpoints, relation label, optional fact link, weight, and valid interval.
 * @returns the created edge id.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support graph edges.
 */
recordEdge(write: MemoryEdgeWrite): Promise<MemoryEdgeId>

/**
 * List bi-temporal entity-relation edges matching the requested scope and filter.
 * @param resident - resident scope fallback.
 * @param query - scope filter, optional entity filter, history flag, and limit.
 * @returns matching graph edges ordered newest first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support graph edges.
 */
listEdges(resident: ResidentId, query: MemoryEdgeQuery): Promise<readonly MemoryEdge[]>

/**
 * List stored episodes in reverse chronological order.
 * @param resident - resident scope fallback.
 * @param query - scope filter and maximum count.
 * @returns matching episodes ordered newest first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support episode listing.
 */
listEpisodes(resident: ResidentId, query: MemoryEpisodeQuery): Promise<readonly MemoryEpisodeItem[]>

/**
 * List facts across scope layers, kinds, search terms, and optional archived history.
 * @param query - resident, scope filters, search text, archive toggle, and pagination.
 * @returns one page of matching facts.
 */
listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>>

/**
 * Update a fact by creating a superseding version that preserves full valid-time history.
 * @param resident - owner resident.
 * @param fact - fact id to supersede.
 * @param update - updated statement, entities, kind, or scope.
 * @returns id of the superseding fact.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support inline updates.
 */
updateFact(resident: ResidentId, fact: FactId, update: MemoryFactUpdate): Promise<FactId>

/**
 * Pin or unpin a stored fact for priority visibility.
 * @param resident - owning Resident or authorized scope anchor.
 * @param fact - fact id to toggle.
 * @param pinned - desired pinned flag.
 * @param _scopes - scopes authorized for pinning or unpinning. Omit for resident ownership.
 * @returns after the flag is persisted.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support pinning.
 */
setFactPinned(resident: ResidentId, fact: FactId, pinned: boolean, _scopes?: readonly MemoryScope[]): Promise<void>

/**
 * Restore a soft-archived or invalidated fact by recording an active copy linked to its original source.
 * @param resident - owning Resident or authorized scope anchor.
 * @param fact - archived fact id to restore.
 * @param at - instant the restored copy holds from.
 * @param _scopes - scopes authorized for restoration. Omit for resident ownership.
 * @returns id of the restored active fact.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support restoration.
 */
restoreFact(resident: ResidentId, fact: FactId, at: Date, _scopes?: readonly MemoryScope[]): Promise<FactId>

/**
 * Resolve a contradiction by keeping one winning fact and invalidating its conflicting siblings.
 * @param resident - owner resident.
 * @param winnerFactId - chosen surviving fact.
 * @param loserFactIds - conflicting facts to withdraw.
 * @param at - invalidation instant.
 * @param actor - actor recording the resolution.
 * @param _scopes - scopes authorized for the winner and every loser. Omit for resident ownership.
 * @returns after the resolution is committed.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support conflict resolution.
 */
resolveContradiction( resident: ResidentId, winnerFactId: FactId, loserFactIds: readonly FactId[], at: Date, actor: MemoryActor, _scopes?: readonly MemoryScope[], ): Promise<void>

/**
 * List persisted sleep-time consolidation run records newest first.
 * @param resident - owner resident.
 * @param limit - maximum records to return.
 * @param scope - optional scope filter.
 * @returns audit records of completed consolidation runs.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist consolidation logs.
 */
listConsolidationRuns( resident: ResidentId, limit: number, scope?: MemoryScope, ): Promise<readonly ConsolidationRunRecord[]>

/**
 * Deterministically extract high-signal preferences, decisions, entity-relation edges, procedures, and episodic
 * summaries from one completed conversation turn without duplicating existing facts.
 * @param input - completed turn messages and scope metadata.
 * @returns receipt naming every newly written record and duplicate skip count.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support turn extraction.
 */
extractFromTurn(input: TurnExtractionInput): Promise<TurnExtractionResult>

/**
 * Persist a candidate fact through explicit deterministic `ADD | UPDATE | DELETE | NOOP` reconciliation.
 * Providers supporting Mem0 / Mnemosyne lifecycle semantics override this method; the default delegates to
 * {@link remember} as an `ADD` operation. Explicit targets must be active in the write scope; shared-scope
 * providers may reconcile other contributors, while private agent/session targets require the same resident.
 * Weaker candidates cannot replace or retract more trusted facts; protected targets may queue proposals.
 * @param write - candidate fact write with optional conflict metadata, retraction flag, and client attribution.
 * @returns reconciliation decision naming affected fact or queued governance proposal ids.
 */
async recordFact(write: MemoryWrite): Promise<MemoryReconciliationOutcome>

/**
 * Toggle OpenMemory `Paused` state on one stored fact. Paused facts remain persisted and visible in Explorer
 * listings, while recall and prompt compilation strictly exclude them.
 * @param resident - owning Resident or authorized scope anchor.
 * @param fact - fact id to pause or resume.
 * @param paused - true to pause prompt injection and recall; false to resume.
 * @param clientId - optional harness/client attribution id (defaults to `'orsus'`).
 * @param scopes - scopes explicitly authorized for this mutation by the Host caller. Omit for the owner's scope.
 * @returns after the state change and audit event are persisted.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support pausing facts.
 */
pauseFact( resident: ResidentId, fact: FactId, paused: boolean, clientId?: string, scopes?: readonly MemoryScope[], ): Promise<void>

/**
 * List persisted Mnemosyne governance proposals (for example protected-fact update proposals).
 * @param query - optional scope, space, status filter, and limit.
 * @returns matching governance proposals newest first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist governance proposals.
 */
listGovernanceProposals(query: MemoryGovernanceQuery): Promise<readonly MemoryGovernanceProposal[]>

/**
 * Resolve a pending governance proposal (`approve`, `keep-existing`, or `reject`).
 * @param resident - owner resident.
 * @param proposalId - governance proposal id.
 * @param action - human decision.
 * @param actor - actor recording the decision.
 * @param at - resolution instant.
 * @returns the newly created active fact id when `approve` supersedes a protected fact, otherwise `undefined`.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support governance resolution.
 */
resolveGovernanceProposal( resident: ResidentId, proposalId: string, action: MemoryGovernanceResolutionAction, actor: MemoryActor, at: Date, ): Promise<FactId | undefined>

/**
 * List incrementally maintained Zep-style narrative summaries for entities in the requested scopes.
 * Providers without entity summary storage return an empty array.
 * @param _query - optional scope filter and maximum count.
 * @returns entity summaries ordered by mention count and freshness.
 */
async listEntitySummaries(_query?: MemoryEntitySummaryQuery): Promise<readonly MemoryEntitySummary[]>

/**
 * Sync host-authorized workspace sources on explicit request.
 * Providers without workspace ingestion return a zero-count summary.
 * @param _options - Space, verified caller, authorized source stream and cancellation.
 * @returns summary counts of ingested records and skipped watermarks.
 */
async backfillWorkspaceMemory(_options?: MemoryBackfillOptions): Promise<MemoryBackfillResult>

/**
 * Check whether at least one workspace ingestion watermark has been recorded.
 * @param _spaceId - limit the check to shared workspace evidence for this Space.
 * @returns true when workspace evidence has been recorded.
 */
async hasIngestionWatermarks(_spaceId?: string): Promise<boolean>

/**
 * Read authorized versions and lifecycle events for one fact. Every traversed version must be readable;
 * inaccessible roots return empty history. Providers may bound chain depth and event count.
 * @param _resident - private-fact owner; also restricts shared facts when scopes are absent.
 * @param factId - target fact id.
 * @param _scopes - caller-authorized scopes; empty admits none. Shared scopes may include other contributors.
 * @returns ordered readable versions and associated lifecycle events, excluding unauthorized chain references.
 */
async getFactHistory(_resident: ResidentId, factId: FactId, _scopes?: readonly MemoryScope[]): Promise<MemoryFactHistory>

/**
 * Apply a bulk lifecycle action (`pause`, `resume`, `pin`, `unpin`, `forget`, `restore`, `verify`) to multiple facts.
 * @param resident - owner resident context.
 * @param factIds - fact ids to mutate.
 * @param action - bulk action to apply.
 * @param actor - actor recorded on invalidation or audit events.
 * @param at - operation instant.
 * @param reason - optional withdrawal reason when `action` is `'forget'`.
 * @param scopes - scopes authorized for each action. Omit for resident ownership.
 * @returns lists of succeeded and failed fact ids.
 */
async batchMutateFacts( resident: ResidentId, factIds: readonly FactId[], action: MemoryBatchAction, actor: MemoryActor, at: Date, reason?: string, scopes?: readonly MemoryScope[], ): Promise<MemoryBatchResult>

/**
 * Soft-archive active facts matching a filter (entity, source session, client, or cutoff time).
 * @param _resident - owner resident context.
 * @param _filter - selective forgetting criteria.
 * @param _actor - actor recorded on invalidation.
 * @param _at - invalidation instant.
 * @returns number of facts soft-archived.
 */
async forgetByFilter( _resident: ResidentId, _filter: MemoryForgetFilter, _actor: MemoryActor, _at: Date, ): Promise<number>

/**
 * Merge one or more entity aliases into a canonical entity name within a scope.
 * @param _scopeId - target Space or scope id.
 * @param _canonicalName - surviving canonical entity display name.
 * @param _aliasNames - duplicate or variant entity names to merge.
 * @returns count of rewritten entity/edge references.
 */
async mergeEntities( _scopeId: string, _canonicalName: string, _aliasNames: readonly string[], ): Promise<number>

/**
 * List persisted entity aliases within one scope.
 * @param _scopeId - target Space or scope id.
 * @returns alias records mapping variants to canonical entity names.
 */
async listEntityAliases(_scopeId: string): Promise<readonly MemoryEntityAlias[]>

/**
 * Update or create an entity's Zep-style narrative profile summary and type.
 * @param scopeId - target Space or scope id.
 * @param entityName - entity display name.
 * @param patch - updated entity type and/or narrative summary.
 * @returns updated entity summary record.
 */
async updateEntitySummary( scopeId: string, entityName: string, patch: MemoryEntitySummaryPatch, ): Promise<MemoryEntitySummary>

/**
 * Non-destructively invalidate one bi-temporal knowledge graph edge.
 * @param resident - owner resident context.
 * @param edgeId - edge id to invalidate.
 * @param at - invalidation instant.
 * @param reason - optional reason note.
 * @param _scopes - scopes already authorized by the caller. Providers default to the resident's agent scope.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support edge invalidation.
 */
invalidateEdge(resident: ResidentId, edgeId: MemoryEdgeId, at: Date, reason?: string, _scopes?: readonly MemoryScope[]): Promise<void>

/**
 * List OpenMemory per-client access control policies.
 * @returns configured client ACL entries.
 */
async listClientAcls(): Promise<readonly MemoryClientAcl[]>

/**
 * Create or update an OpenMemory per-client access control policy.
 * @param clientId - harness or MCP client identifier.
 * @param update - pause/read/write/layer permissions.
 * @returns persisted client ACL entry.
 */
async setClientAcl(clientId: string, update: MemoryClientAclUpdate): Promise<MemoryClientAcl>

/**
 * List persisted Zep/Graphiti community clusters when supported by the provider.
 * @param _scopeKey - optional scope key filter.
 * @returns stored semantic community summaries.
 */
async listCommunities(_scopeKey?: string): Promise<readonly MemoryCommunity[]>
```

Types: [ResidentId](resident.zh.md) · [SessionId](core.zh.md)

Source: [`packages/experimental/memory/src/index.ts`](../../packages/experimental/memory/src/index.ts)

<a id="ctxmemoryextractionevidence--memoryextractionevidence"></a>

### `ctx.memoryExtractionEvidence` — `MemoryExtractionEvidence`

Host-only verification of extraction evidence reconstructed from durable source records. A positive result verifies storage, while the caller remains responsible for approving any action.

```ts cordis-catalog
/**
 * Verify the exact episode and atomic receipt for a previously committed extraction.
 * @param expected - original extraction reconstructed from the retained maintenance Session and job.
 * @returns whether the resident's exact extraction is durably stored. Missing, foreign, and unreceipted
 * episodes return false.
 * @throws {MemoryError} `MEMORY_EXTRACTION_INCONSISTENT` when a same-resident episode and receipt disagree
 * with the expected extraction or are malformed.
 */
verifyCommittedExtraction(expected: MemoryExtraction): Promise<boolean>
```

Source: [`packages/experimental/memory/src/index.ts`](../../packages/experimental/memory/src/index.ts)
<!-- END GENERATED cordis-surface -->
