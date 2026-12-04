# 劳动力

[English](workforce.md) | 中文

劳动力子系统执行已存常驻成员生命周期记录所允许的用途。`ctx.workforce` 读取记录，`ctx.workforceAdmission` 拒绝线程和外部指派用途，`ctx.workforceCredentialGrants` 控制受管凭据，`ctx.residentRevocation` 撤销常驻成员的访问权限。[包参考](../../packages/experimental/workforce/README.zh.md)列出准入表、撤销顺序、存储域和限制。

## 标识

`RequisitionId` 和 `WorkforceProposalId` 是已存行上的字符串[品牌类型](core.zh.md#branded-ids)。常驻成员由[常驻成员子系统](resident.zh.md)的 `ResidentId` 标识，圈子由[组织注册表](org.zh.md)的 `CircleId` 标识。

## 状态

`WorkforceState` 取值为 `requisition`、`rejected`、`assembly`、`probation`、`active`、`improvement`、`dormant`、`offboarding` 或 `archived`。该联合类型是封闭的。没有任何代码改变已存状态。

## 试用期运行

启用 `probation.enabled` 后，`ctx.workforceProbation` 为已存记录处于 `probation` 的候选者运行评估工作。`run(resident, work, signal?)` 通过 `openEphemeral` 创建归该运行所有的新临时环境并租用，然后以运行编号、环境记录、租约和中止信号调用 `work`。无论结果、失败、在 `runTimeoutSeconds` 超时、被取消还是插件卸载，环境都会在 `run` 结算之前被释放并连同卷一并销毁。失败为带有 `PROBATION_NOT_ACTIVE`、`PROBATION_CLOSED`、`PROBATION_TIMEOUT` 和 `PROBATION_ENVIRONMENT_NOT_DESTROYED` 之一的 `ProbationError`；提供方和租约失败以 `EnvironmentError` 原样传出。设置项见[包参考](../../packages/experimental/workforce/README.zh.md#understand-the-implementation)。生成器不修改已存记录。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxagentlifecycle--agentlifecycleservice"></a>

### `ctx.agentLifecycle` — `AgentLifecycleService`

Lifecycle of agents on behalf of an agent. The caller's workforce autonomy decides whether a member approves the call first; the service itself keeps every result inside the caller's own permissions and authorizes the charter change with a brief to the accountable owner. Failures are the same typed refusals the human Remotes raise.

```ts cordis-catalog
/**
 * Create an agent whose plugin permissions are within the creator's own. The request carries no role, autonomy, or
 * budget: the new agent takes deployment defaults.
 * @param creator - agent making the call, resolved from its Session binding.
 * @param request - creation request; repeat a failed call with the same `requestId` and fields.
 * @returns the created agent.
 */
create(creator: ResidentId, request: Omit<CreateAgentRequest, 'roleId'>): Promise<CreateAgentResult>

/**
 * Change an agent's name, model, system prompt, or plugin permissions at the revision the caller read.
 * @param creator - agent making the call.
 * @param request - changed fields; new permissions stay within the creator's own.
 * @returns the committed revision.
 */
configure(creator: ResidentId, request: UpdateAgentRequest): Promise<UpdateAgentResult>

/**
 * Archive another agent and list what was revoked.
 * @param creator - agent making the call; it cannot archive itself.
 * @param residentId - agent to archive, whose permissions are within the creator's own.
 * @returns the archived agent and its revoked items.
 */
retire(creator: ResidentId, residentId: string): Promise<ArchiveAgentResult>

/**
 * Restore an archived agent and list what must be granted again.
 * @param creator - agent making the call.
 * @param residentId - agent to restore, whose permissions are within the creator's own.
 * @returns the restored agent and its re-grant list.
 */
restore(creator: ResidentId, residentId: string): Promise<RestoreAgentResult>

/**
 * Create an agent from a model tool call such as `canti_team_apply create`. The calling Session decides whose
 * authority applies. A resident's Session creates as that agent: its own plugin permissions, autonomy, and
 * remaining cost limit bound the new agent and its creation count is limited, exactly as for `create`. A member's
 * own Session creates for the Space's accountable owner but never decides its own approval: the call posts an Inbox
 * request and refuses with `resident-profile/approval-required` until the owner decides it; repeating the call with
 * the same `requestId` then completes the creation.
 * @param spaceId - Space the agent belongs to.
 * @param request - creation request; repeat a failed or awaiting call with the same `requestId` and fields.
 * @returns the created agent.
 * @throws RemoteError `resident-profile/forbidden` when no Session is making the call.
 */
createForOwner(spaceId: string, request: OwnerCreateAgentRequest): Promise<CreateAgentResult>
```

Types: [ResidentId](resident.zh.md)

Source: [`packages/experimental/resident-profile-controller/src/agent-lifecycle-service.ts`](../../packages/experimental/resident-profile-controller/src/agent-lifecycle-service.ts)

<a id="ctxresidentrevocation--residentrevocationservice"></a>

### `ctx.residentRevocation` — `ResidentRevocationService`

Access removal and its restart reconciliation.

```ts cordis-catalog
/**
 * Freeze the resident's admissions durably, drain its writers, then flush Session logs.
 * @param resident - identity to exclude.
 * @param owner - approval request that owns the fence.
 * @param proceed - rechecked between steps; throw to stop before the next one.
 */
freezeAndDrain(resident: ResidentId, owner: OffboardingFenceOwner, proceed?: () => void): Promise<void>

/**
 * Revoke credential grants, bus participation, pending inbox approvals, charter scopes, Space page grants, and
 * Space membership, in that order. A failure leaves earlier removals in place.
 * @param resident - identity whose access to remove.
 * @param scopeApproval - read only while the charter still holds scopes; the human approval that clears them.
 * @param proceed - rechecked between steps; throw to stop before the next one.
 * @throws RevocationResidentMissing when the resident is not stored after the first three revocations.
 */
revoke(resident: ResidentId, scopeApproval: () => ApprovalRef, proceed?: () => void): Promise<void>

/**
 * Pause duties and freeze admissions again for each unfinished removal. Workforce admission, when present, refuses
 * every resident until the pass succeeds. The first failure stops the pass, leaves later entries untouched, and
 * leaves that admission refusing.
 * @param pending - unfinished removals, read lazily so that reading one may itself fail.
 * @param proceed - rechecked between steps; throw to stop before the next one.
 */
reconcile(pending: Iterable<PendingRevocation>, proceed?: () => void): Promise<void>
```

Types: [ApprovalRef](resident.zh.md) · [OffboardingFenceOwner](resident.zh.md) · [ResidentId](resident.zh.md)

Source: [`packages/experimental/workforce/src/revocation.ts`](../../packages/experimental/workforce/src/revocation.ts)

<a id="ctxworkforce--workforceservice"></a>

### `ctx.workforce` — `WorkforceService`

Read access to stored Workforce records. The records are history: nothing advances a lifecycle, and admission keeps refusing what a stored state refuses.

```ts cordis-catalog
/**
 * Read one resident's stored record.
 * @param residentId - resident to read.
 * @returns a copy of the record, or undefined when the resident has none.
 */
record(residentId: ResidentId): WorkforceRecord | undefined

/**
 * Read every stored record.
 * @returns copies in hire order.
 */
records(): readonly WorkforceRecord[]

/**
 * Report whether an unfinished stored assembly had provisioned this resident, so it has no record yet.
 * @param residentId - resident to test.
 * @returns true when a pending assembly names the persona page of this resident.
 */
assembling(residentId: ResidentId): boolean
```

Types: [ResidentId](resident.zh.md)

Source: [`packages/experimental/workforce/src/types.ts`](../../packages/experimental/workforce/src/types.ts)

<a id="ctxworkforceadmission--workforceadmission"></a>

### `ctx.workforceAdmission` — `WorkforceAdmission`

The workforce admission precondition. One host calls beginReconciliation and endReconciliation. Once reconciliation has finished, a resident with no workforce record is allowed unless a pending assembly may have provisioned it, which refuses outside work.

```ts cordis-catalog
/** Count one startup reconciliation. Thread opens and duty delivery stay refused until the matching end. */
beginReconciliation(): void

/** Finish one startup reconciliation. An extra end does not change a finished check. */
endReconciliation(): void

/**
 * Whether startup reconciliation is still in progress.
 * @returns true after begin and before the matching end.
 */
reconciling(): boolean

/**
 * Refuse every duty delivery while reconciliation is in progress.
 * @returns the pending reason, or undefined when delivery may continue to per-resident checks.
 */
denyAll(): string | undefined

/**
 * Refuse one resident's thread or duty.
 * @param residentId - resident that would open a thread or receive a duty.
 * @returns the denial reason, or undefined when this check allows the resident.
 */
deny(residentId: ResidentId): string | undefined

/**
 * The one eligibility decision over reconciliation, the workforce record, and pending assembly.
 * @param residentId - resident that would be used.
 * @param use - what the caller would give the resident.
 * @returns the refusal reason, or undefined when Workforce allows the use.
 */
refusal(residentId: ResidentId, use: WorkforceAdmissionUse): string | undefined
```

Types: [ResidentId](resident.zh.md)

Source: [`packages/experimental/workforce/src/admission.ts`](../../packages/experimental/workforce/src/admission.ts)

<a id="ctxworkforcecredentialgrants--residentcredentialgrants"></a>

### `ctx.workforceCredentialGrants` — `ResidentCredentialGrants`

Read and write the credential-grant domain for one host.

```ts cordis-catalog
/**
 * Store one active grant, or return the active grant already stored for this resident, approval, and name.
 * @param resident - identity receiving the grant.
 * @param credential - credential name. Blank text is rejected. Secret values are not accepted here.
 * @param approval - human approval that covers this name.
 * @returns the stored grant id. A revoked row with the same approval and name is left revoked and is not returned.
 */
issue(resident: ResidentId, credential: string, approval: ApprovalRef): Promise<CredentialGrantId>

/**
 * Issue each name in order.
 * @param resident - identity receiving the grants.
 * @param approval - human approval that covers every name.
 * @param credentials - credential names. An empty list stores nothing.
 * @returns one id per name. A repeated name returns the active id from earlier in the list.
 */
install(resident: ResidentId, approval: ApprovalRef, credentials: readonly string[]): Promise<readonly CredentialGrantId[]>

/**
 * Report whether this id currently authorizes the resident.
 * @param resident - identity that must own the grant.
 * @param id - grant id to test.
 * @returns true only when the id is stored, owned by `resident`, and `active`.
 */
allows(resident: ResidentId, id: CredentialGrantId): boolean

/**
 * Report whether a resident may read or replace a credential. A name configured as open is permitted without a
 * grant; every other name, including one that no grant has ever named, needs an active grant for this resident.
 * @param resident - identity asking for the credential.
 * @param credential - credential name, matching the stored grant name.
 * @returns true when the name is open or `resident` holds an active grant for it.
 */
permits(resident: ResidentId, credential: string): boolean

/**
 * Mark every active grant for the resident revoked. No active grant leaves storage unchanged.
 * @param resident - identity whose active grants to revoke.
 */
revokeResident(resident: ResidentId): Promise<void>

/**
 * Read the resident's grants, including revoked ones.
 * @param resident - identity whose grants to read.
 * @returns copies, newest id order not guaranteed, each carrying its storage id.
 */
grantsFor(resident: ResidentId): readonly CredentialGrantRecord[]
```

Types: [ApprovalRef](resident.zh.md) · [ResidentId](resident.zh.md)

Source: [`packages/experimental/workforce/src/credential-grants.ts`](../../packages/experimental/workforce/src/credential-grants.ts)

<a id="ctxworkforceprobation--probationspawner"></a>

### `ctx.workforceProbation` — `ProbationSpawner`

Mounted as `ctx.workforceProbation` when `probation.enabled` is true.

```ts cordis-catalog
/**
 * Run evaluation work for a candidate in a fresh ephemeral environment. The environment is destroyed without
 * keeping its volumes before this method settles, whatever the outcome.
 * @param residentId - candidate whose stored record must be in `probation`.
 * @param work - evaluation work; it must stop when `run.signal` aborts.
 * @param signal - cancels the run.
 * @returns the work's value with the destroyed environment's id.
 * @throws ProbationError `PROBATION_NOT_ACTIVE` when the candidate is not in `probation`; `PROBATION_CLOSED`
 *   after disposal; `PROBATION_TIMEOUT` when `runTimeoutSeconds` elapsed; `PROBATION_ENVIRONMENT_NOT_DESTROYED`
 *   when the environment could not be destroyed, with the work's own failure, when any, in `cause`.
 * @throws EnvironmentError any `resolve`, `provision`, or `lease` failure.
 * @throws Error the work's own failure, when the environment was destroyed.
 */
run<T>(residentId: ResidentId, work: (run: ProbationRun) => Promise<T>, signal?: AbortSignal): Promise<ProbationRunResult<T>>
```

Types: [ResidentId](resident.zh.md)

Source: [`packages/experimental/workforce/src/probation.ts`](../../packages/experimental/workforce/src/probation.ts)
<!-- END GENERATED cordis-surface -->
