# 常驻 agent

[English](resident.md) | 中文

常驻子系统保存超出 Session 寿命的 agent（智能体）身份。`ctx.residents` 在 `resident` 存储领域中拥有常驻 agent 记录及其章程修订；它不启动任何 Agent，也不向模型请求添加内容。[常驻 agent Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)记录设计，[包契约](../../packages/experimental/resident/README.zh.md)记录配置与限制。

## 共享值

`ResidentId`、`DutyId` 与 `TopicKey` 是字符串 [brand](core.zh.md#branded-ids)。`ResidentState` 为 `probation`、`active`、`dormant` 或 `archived`。`ResidentView` 是常驻 agent 记录与其当前 `Charter` 的组合；它只含纯 JSON 数据，并从浏览器安全的 `./types` 入口导出。

`Charter` 带有 `revision`，从 1 开始，每次修改恰好加 1。其字段包括角色、目的、领域、职责、duty、每个 `ActionClass` 的自主级别、预算、范围授权、升级成员、静默时段、预设 id、人设页面与 KPI 绑定。`DutySpec` 把触发器按 `{ kind, config }` 存储，不作解释。

`ApprovalRef` 指明批准某项操作的人类主体、时间与请求。注册表把它记录在其所批准的章程修订上，归档时则记录在常驻 agent 上作为 `archivedBy`，并且不做检查。

## 存储

`resident` 领域有以 `ResidentId` 为键的 `residents` 表，以及以 `<residentId>:<revision>` 为键、只追加的 `charter_revisions` 表。一条常驻 agent 记录指向其当前修订。当某修订没有对应的已存常驻 agent、某常驻 agent 的修订 1 到当前修订未全部存在，或键与记录内的 id 不一致时，加载以 `ResidentStoreInvalid` 失败。

## 章程修改

`amendCharter(id, patch, expectedRevision)` 是比较并交换。当 `expectedRevision` 不是已存的当前修订时，它以携带 `current` 的 `CharterRevisionConflict` 拒绝。否则，一个存储事务追加修订 `expectedRevision + 1` 并更新常驻 agent 记录，读取方不会只看到其中之一。已归档的常驻 agent 会拒绝修改。

## 生命周期

`provision` 以修订 1 创建常驻 agent；当已有 `maxResidents` 个未归档常驻 agent 时，以 `ResidentLimitReached` 失败。`archive` 结束常驻 agent；其章程仍可读取，已归档的不计入上限。`onChange` 监听器在变更持久化后运行；抛出异常或返回被拒绝 promise 的监听器会被记录，不影响变更或其他监听器。违反存储记录 schema 的输入会在写入任何内容之前以 `ResidentInputInvalid` 拒绝。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxresidents--residentservice"></a>

### `ctx.residents` — `ResidentService`

Registry of resident identities. Residents and their charters outlive any Session; a charter changes only through ResidentService.amendCharter.

Failures are typed: see the `ResidentError` subclasses. Every failure that names a refused operation leaves storage unchanged.

```ts cordis-catalog
/**
 * Create a resident whose charter starts at revision 1. Residents in the
 * `archived` state do not count toward `maxResidents`.
 * @param request - name, initial charter, and optional initial state.
 * @param approval - the human approval for creating the resident, recorded on revision 1.
 * @returns the stored resident.
 * @throws ResidentLimitReached when `maxResidents` non-archived residents exist.
 * @throws ResidentInputInvalid when the name or charter violates the stored record schemas.
 */
provision(request: ProvisionRequest, approval: ApprovalRef): Promise<ResidentView>

/**
 * Read one resident with its current charter.
 * @param id - resident to read.
 * @returns the resident, or `undefined` when none has that id.
 */
get(id: ResidentId): ResidentView | undefined

/**
 * Read every resident, archived ones included.
 * @returns residents ordered by creation time, then id.
 */
list(): readonly ResidentView[]

/**
 * Replace charter fields by compare-and-set on the revision. On success the
 * next revision is appended and the resident record points at it in one
 * transaction; on any failure neither changes.
 * @param id - resident to amend.
 * @param patch - fields to replace; absent fields keep their current value.
 * @param expectedRevision - the revision the caller read.
 * @param approval - human approval, recorded on the new revision when present.
 * @returns the resident at revision `expectedRevision + 1`.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is archived.
 * @throws CharterRevisionConflict when `expectedRevision` is not the current revision.
 * @throws ResidentInputInvalid when the patched charter violates the stored record schemas.
 */
amendCharter( id: ResidentId, patch: CharterPatch, expectedRevision: number, approval?: ApprovalRef, ): Promise<ResidentView>

/**
 * Open or resume the Agent that works a topic for a resident.
 * @param id - resident that owns the thread.
 * @param topic - topic the thread works.
 * @returns the thread's Agent.
 * @throws ResidentThreadsUnavailable always; this registry has no work threads.
 */
openThread(id: ResidentId, topic: TopicKey): Promise<Agent>

/**
 * Retire a resident. Its charter and revisions stay readable.
 * @param id - resident to retire.
 * @param approval - the human approval for retiring the resident, recorded as `archivedBy`.
 * @returns the archived resident.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is already archived.
 */
archive(id: ResidentId, approval: ApprovalRef): Promise<ResidentView>

/**
 * Subscribe to durable resident changes.
 * @param listener - called once per change, in commit order.
 * @returns a function that removes the subscription; calling it again has no effect.
 */
onChange(listener: ResidentChangeListener): () => void
```

Types: [Agent](core.zh.md)

Source: [`packages/experimental/resident/src/service.ts`](../../packages/experimental/resident/src/service.ts)
<!-- END GENERATED cordis-surface -->
