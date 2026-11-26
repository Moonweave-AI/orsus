# Workforce

English | [中文](workforce.zh.md)

The workforce subsystem governs the lifecycle of resident agents: a requisition asks for a new resident, the owner approves it through the human inbox, and the resident then moves through probation, active work, improvement, dormancy, offboarding, and archive, with rehire as the way back. `ctx.workforce` is the service. The [package reference](../../packages/experimental/workforce/README.md) records configuration, guards, and limits, and [tool-workforce](../../packages/experimental/tool-workforce/README.md) exposes drafting and reading to a resident. Requisitions and drafting signals live in domain `requisition`; resident records and proposals live in domain `workforce_record`; scorecards live in domain `scorecard`.

## Identities

`RequisitionId` and `WorkforceProposalId` are string [brands](core.md#branded-ids). A resident is identified by its `ResidentId` from the [resident subsystem](resident.md), and a circle by its `CircleId` from the [organization registry](org.md).

## States

`WorkforceState` is `requisition`, `rejected`, `assembly`, `probation`, `active`, `improvement`, `dormant`, `offboarding`, or `archived`. `WORKFORCE_TRANSITIONS` lists resident transitions and initial requisition decisions; `canTransition` reads it. Expiry cancellation also moves an unstarted requisition from `assembly` to `rejected`, without allowing that move for resident records. An illegal move throws `IllegalWorkforceTransition` and changes nothing.

| From | To |
|---|---|
| `requisition` | `rejected`, `assembly` |
| `assembly` | `probation` |
| `probation` | `active`, `archived` (failed probation) |
| `active` | `improvement`, `dormant`, `offboarding` |
| `improvement` | `active`, `offboarding` |
| `dormant` | `active`, `offboarding` |
| `offboarding` | `archived` |
| `archived` | `assembly` (rehire) |

A requisition uses the first three rows. A `WorkforceRecord` starts at `assembly` and keeps `history`: one entry per transition with `from`, `to`, time, actor, and the inbox item that authorized it, plus `review` entries between them. Optional `roleId` identifies the registry role matched at assembly; `role-removed` requires that ID to be absent from the registry, and records without an ID cannot establish removal.

## Requisitions

A `Requisition` holds the role, circle, purpose, accountabilities, skills, tools, scopes, KPIs, budget, justification, and `kind`. A `temporary` requisition also holds `expiresAt` and may ask only for read scopes. `draftRequisition` posts one `requisition` inbox item; `reviseRequisition` raises `revision` and posts another. `request` names the item for the current revision and `approval` records the settlement once decided. Optional `cancellation` stores the time and reason of expiry before assembly starts, preserves the original approval, and releases the headcount reservation.

## Approval

A `standing` requisition is decided by the owner. A `temporary` requisition within `temporaryMaxDays`, with read-only scopes and a daily cost limit within `temporaryMaxDailyCostUsd`, may also be decided by the circle coordinator. `decide` carries the revision the decider reviewed; a different current revision raises `StaleApproval`. A human decision goes through the inbox item, and a decision the same human already recorded there is adopted.

Offboarding and rehire use a `WorkforceProposal` and an `ApprovalRef` whose `requestId` is the proposal's inbox item. The inbox must hold it as approved by the owner. A proposal executes once (`ApprovalReplayed`) and only while the record has not changed since the proposal (`StaleApproval`).

## Guards

- The drafter cannot approve its own requisition (`SelfApproval`), except that the owner may approve one the owner drafted.
- An agent cannot request scopes beyond its own charter (`WorkforceAuthorityWidened`).
- A resident cannot propose offboarding the resident that reviews it (`ReviewerProtected`).
- Agents never decide a standing requisition and never approve an offboarding or rehire.
- `maxHiresPerWeek` and `maxHeadcountPerCircle` refuse an approval and an assembly (`HireLimitReached`).

## Signals

A `WorkforceSignal` is a `capability-gap` from the [task market](workspace.md) or an `overload` from `recordLoad`. A requisition drafted with `signalId` marks the signal `drafted`.

## Scorecards

`ctx.scorecards` is a second service of the workforce plugin. Every `scorecardPeriodDays` days it scores each `active` or `improvement` resident on seven metrics: first-pass acceptance, cost per accepted task, deadline adherence, useful-proactive rate, peer feedback, safety events, and utilization. Owning packages register one `MetricSource` per metric; a metric without a source is `no-source`. Cards live in domain `scorecard`, one per resident and period. Applying a card records a `review` period; two consecutive `below` cards on an `active` resident call `startImprovement` with one target per missed metric. A resident still below after `scorecardImprovementPeriods` periods is marked `exhausted`, which informs the owner's decision but never proposes offboarding. See the [package reference](../../packages/experimental/workforce/README.md#understand-the-implementation) for scoring and recovery rules.

## Skill promotion

`ctx.skillPromotions` stores SKILL.md drafts in domain `skill_promotion`. A name is shared only after `ProbationRunner` grades the tag-matched subset of the template's evaluation set in live mode, no mandatory grader fails, every task finishes inside its budget, the mean score is at least the last promoted score, and the owner approves in the human inbox. Promotion, revocation, and demotion each append a changelog row and register the next role-template version. Candidates, rejected, demoted, revoked, and in-flight lines are withheld. Evaluation runs an immutable candidate whose SHA-256 is stored with the evaluation, named in the approval request, and checked again at settlement and at load; `createSkillLoaderPlugin()` registers a `ctx.skills` gate so withheld names resolve through no provider and a shared name resolves only to the approved bytes. See the [package reference](../../packages/experimental/workforce/README.md#skill-promotion).

## Role templates and assembly

`ctx.roleTemplates` (`RoleTemplateService`) stores versioned `RoleTemplate` records in domain `role_template`: preset, persona text, skills, default duties, autonomy and budget, and an evaluation set. Charter fields are judged by the resident charter schema. A new version needs a higher `version`, and a role name (`normalizeRoleName`) belongs to one template id. Eight seed templates register at start.

`RoleAssembler` is the `WorkforceAssembler` that the optional `assembly` config block registers. It pins the template version in `assembly_progress`, then ensures the registry role, creates the persona page, provisions the resident in `probation`, assigns the role seat, and opens the budget account. Each step finds its own earlier output, so a retry after `AssemblyStepFailed` resumes where it stopped.

`ResidentService.provision` needs a human approval. An owner decision recorded in the inbox is used as is. When an agent coordinator approved a temporary requisition, assembly posts one approval item to the owner, keyed by requisition id and revision, and throws `ProvisioningApprovalPending` until the owner decides. A rejection throws `AssemblyRefused`: the requisition becomes terminal `rejected`, its headcount slot is released, and the reason is stored in `cancellation`. A replayed, stale, or foreign decision throws `ProvisioningApprovalInvalid`. `RoleAssembler.reassemble` calls `workforceOffboarding.reassemble` when that provider is installed, and throws `ReassemblyUnavailable` when it is not.

## Provider seams

`registerAssembler` takes a `WorkforceAssembler` that provisions approved requisitions after an assembly intent commits. Rehire commits `assembly` and consumes approval before reassembly. Both callbacks tolerate repetition after failure or restart; reassembly must never restore access while the record is archived. See the [package reference](../../packages/experimental/workforce/README.md#understand-the-implementation) for recovery. `registerOffboarder` takes `WorkforceOffboarder` steps that run in order after an approved offboarding and before `archived`. `onTransition` reports each committed transition.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxexperiments--experimentservice"></a>

### `ctx.experiments` — `ExperimentService`

Charter and skill trials for one duty. The provider alternates versions before each admitted trigger is delivered, then keeps the version with the better sufficient scorecard sample.

```ts cordis-catalog
/**
 * Open a trial for an active or improving resident. The charter is unchanged until the first assigned trigger.
 * @param request - the duty and the two versions.
 * @returns the stored trial.
 * @throws ExperimentInvalid when the resident, duty, or versions cannot be trialed.
 * @throws ExperimentConflict when that resident and duty already have a trial that is not kept.
 * @throws ExperimentApprovalRequired when a charter version changes a protected field and no approval is supplied.
 * @throws ExperimentClosed when the service is closed.
 */
start(request: ExperimentRequest): Promise<Experiment>

/**
 * Assign the next version to a trigger and amend the charter before that trigger is delivered.
 * A repeated trigger id returns the original assignment and does not amend again.
 * `appliedAt` is `trigger.at` when given, otherwise the clock after the charter amendment commits.
 * Application at or after the trial end finishes the trial and returns `undefined`.
 * Application before the trial start throws. A source time before the start does not, when application is inside the window.
 * A resident and duty with no running trial returns `undefined`.
 * The returned assignment includes `identity`, the charter fields applied for this trigger.
 * The trial row stores it with the assignment, so a repeated trigger id returns the same identity after a restart.
 * A stored assignment without `identity` throws `ExperimentInvalid` on replay.
 * The workforce plugin calls this from duty admission before the trigger message is queued.
 * @param trigger - the trigger about to be delivered. `triggerId` is that trigger's event id.
 * @returns the assignment, or `undefined` when no running trial takes it.
 * @throws ExperimentInvalid when the trigger id or time is not storable, or the application time is before the trial start.
 * @throws ExperimentAssignmentLimit when the trial has reached `experimentMaxAssignments`.
 * @throws ExperimentCharterRejected when the amendment fails. The trigger is not recorded.
 * @throws ExperimentClosed when the service is closed.
 */
noteTrigger(trigger: ExperimentTrigger): Promise<NotedAssignment | undefined>

/**
 * Notice a partial duty-ledger page and settle every trial whose window has ended.
 * Assignments come from `noteTrigger` before delivery. This does not label a trigger already in the ledger.
 * The routine calls this on `experimentCheckMinutes`. A second call while one is still running waits.
 * @throws ExperimentClosed when the service is closed.
 * @throws ExperimentMetricFailed when a due trial's scorecard read fails. That trial stays `running`.
 * @throws ExperimentCharterRejected when an in-window amendment fails.
 * @throws ExperimentDecisionFailed when the decision log rejects the result. The trial stays `settling`.
 */
run(): Promise<void>

/**
 * Store a human approval and retry a trial that is waiting on a protected charter change.
 * @param id - the trial.
 * @param approval - the human approval `amendCharter` will check.
 * @returns the trial after the retry, or still `running` when the window has not ended.
 * @throws ExperimentNotFound when no trial has that id.
 * @throws ExperimentInvalid when the approval cannot be stored.
 * @throws ExperimentClosed when the service is closed.
 */
supplyApproval(id: ExperimentId, approval: ApprovalRef): Promise<Experiment>

/**
 * Read one trial.
 * @param id - the trial.
 * @returns a copy, or `undefined`.
 * @throws ExperimentClosed when the service is closed.
 */
get(id: ExperimentId): Experiment | undefined

/**
 * Read trials, oldest start first.
 * @param residentId - when supplied, only that resident's trials.
 * @returns copies.
 * @throws ExperimentClosed when the service is closed.
 */
list(residentId?: ResidentId): readonly Experiment[]
```

Types: [ApprovalRef](resident.md) · [ResidentId](resident.md)

Source: [`packages/experimental/workforce/src/experiments-types.ts`](../../packages/experimental/workforce/src/experiments-types.ts)

<a id="ctxprobation--probationrunner"></a>

### `ctx.probation` — `ProbationRunner`

Owns evaluation runs and cancellation. One resident can have one in-flight suite per runner. The caller owns returned results; captured records are independent of deleted task homes.

```ts cordis-catalog
/**
 * Run a resident's pinned role set, retrying each invalid attempt once in a fresh home.
 * Live concluded results alone call completeProbation; replay and record only return evidence.
 * Throws on wrong state, concurrent run, shutdown, or an uncertain completion write. A completion
 * write failure must be reconciled by reading workforce.record before retrying; it is never retried here.
 * @param residentId - resident whose workforce state must be probation.
 * @returns suite verdict; invalid twice returns inconclusive and leaves probation unchanged.
 */
run(residentId: ResidentId): Promise<ProbationSuiteResult>

/**
 * Reject new work, cancel every running task, and await execution and home cleanup.
 * @returns after all owned work settles; individual run failures stay on their returned promises.
 */
async close(): Promise<void>
```

Types: [ResidentId](resident.md)

Source: [`packages/experimental/workforce/src/probation.ts`](../../packages/experimental/workforce/src/probation.ts)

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

Types: [ApprovalRef](resident.md) · [OffboardingFenceOwner](resident.md) · [ResidentId](resident.md)

Source: [`packages/experimental/workforce/src/revocation.ts`](../../packages/experimental/workforce/src/revocation.ts)

<a id="ctxroletemplates--roletemplateservice"></a>

### `ctx.roleTemplates` — `RoleTemplateService`

Role template Service Definition. The provider stores every registered version; consumers read the latest version for assembly and evaluation, and author new versions.

```ts cordis-catalog
/**
 * Read one template.
 * @param id - template id.
 * @param version - version to read; omitted, the latest.
 * @returns the template, or `undefined` when the id or version is unknown.
 */
get(id: RoleTemplateId, version?: number): RoleTemplate | undefined

/**
 * Read the latest template that serves a role title.
 * @param role - role title, compared by {@link normalizeRoleName}.
 * @returns the template, or `undefined` when none serves the role.
 */
forRole(role: string): RoleTemplate | undefined

/**
 * Read the historical template pinned during assembly of a requisition.
 * @param requisitionId - requisition whose assembly progress records the template version.
 * @returns the pinned template, or undefined when progress or that version is missing.
 */
forAssembly(requisitionId: RequisitionId): RoleTemplate | undefined

/**
 * Find the persona page saved for an in-progress or completed assembly.
 * @param requisitionId - requisition whose assembly created the page.
 * @returns the durable page reference once that step has completed.
 */
personaForAssembly(requisitionId: RequisitionId): PageRef | undefined

/**
 * Read the latest version of every template.
 * @returns templates ordered by name.
 */
list(): readonly RoleTemplate[]

/**
 * Store a template version. Earlier versions stay readable by `get`, so a resident assembled from them
 * keeps a resolvable reference.
 * @param template - the new version.
 * @returns the stored template.
 * @throws TemplateInvalid when a field violates the stored schema or a charter rule.
 * @throws TemplateConflict when the version is not above the stored versions, or another id already serves the name.
 */
register(template: RoleTemplate): Promise<RoleTemplate>
```

Types: [PageRef](resident.md)

Source: [`packages/experimental/workforce/src/assembly-types.ts`](../../packages/experimental/workforce/src/assembly-types.ts)

<a id="ctxscorecards--scorecardservice"></a>

### `ctx.scorecards` — `ScorecardService`

The `ctx.scorecards` Service Definition.

```ts cordis-catalog
/**
 * Register the source of one metric; at most one source serves a metric.
 * @param metric - the metric it measures.
 * @param source - the source.
 * @returns disposer that removes it.
 * @throws ScorecardSourceConflict when the metric already has a source.
 */
registerSource(metric: ScorecardMetric, source: MetricSource): () => void

/**
 * Score the latest full period for every active and improving resident that has no applied card for it.
 * The biweekly routine calls this on a timer; calling it again within the period is safe.
 * @returns what was applied, skipped, and failed.
 * @throws WorkforceClosed when the service is closed.
 */
run(): Promise<ScorecardRun>

/**
 * Read one card.
 * @param id - card to read.
 * @returns the card, or `undefined`.
 */
card(id: ScorecardId): Scorecard | undefined

/**
 * Read a resident's cards, newest period first.
 * @param residentId - the resident.
 * @returns the cards.
 */
cards(residentId: ResidentId): readonly Scorecard[]

/**
 * Read one resident's metrics for a window without storing a card or applying a review.
 * Charter and skill trials use this to compare the time each version was in effect.
 * @param residentId - the resident.
 * @param window - the half-open range to measure.
 * @returns one result per metric, in report order.
 * @throws WorkforceClosed when the service is closed.
 * @throws ScorecardSourceFailed when a source throws.
 * @throws ScorecardReadingInvalid when a source returns a reading outside its range.
 */
measure(residentId: ResidentId, window: ScorecardWindow): Promise<readonly MetricResult[]>

/**
 * Observe applied cards.
 * @param listener - called after each card is applied; its failure is logged and does not stop the run.
 * @returns disposer that removes the listener.
 */
onCard(listener: ScorecardListener): () => void
```

Types: [ResidentId](resident.md)

Source: [`packages/experimental/workforce/src/scorecard-types.ts`](../../packages/experimental/workforce/src/scorecard-types.ts)

<a id="ctxskillpromotions--skillpromotionservice"></a>

### `ctx.skillPromotions` — `SkillPromotionService`

Skill promotion Service Definition. Candidates are withheld. Shared names are the only names this service treats as workforce skills.

```ts cordis-catalog
/**
 * Store a SKILL.md draft in the template's candidate area. A shared line must be demoted before replacement.
 * Revoked, demoted, rejected, and candidate lines accept a new draft. The new draft is withheld.
 * @param input - template, resident, origin, and SKILL.md text.
 * @returns the stored line.
 * @throws SkillPromotionError `invalid-draft` when the markdown violates the skill file rules.
 * @throws SkillPromotionError `template` when the template is missing.
 * @throws SkillPromotionError `limit` when the stored line limit is reached.
 * @throws SkillPromotionError `state` when the line is shared, pending, or applying.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
submit(input: SkillSubmission): Promise<SkillLine>

/**
 * Read one line.
 * @param id - line to read.
 * @returns the line, or `undefined` when none has that id.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
line(id: SkillLineId): SkillLine | undefined

/**
 * Read the lines of one template, ordered by skill name.
 * @param templateId - template whose lines to read.
 * @returns the lines.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
lines(templateId: RoleTemplateId): readonly SkillLine[]

/**
 * Run the probation runner on the tasks whose tags intersect this skill.
 * Stores the evaluation and does not promote. An empty corpus is stored as inconclusive and then rejected.
 * The execution provider receives the immutable candidate (name, revision, markdown, SHA-256) and must run
 * the resident with exactly those bytes. The stored evaluation records the digest and the evidence version.
 * @param id - candidate, rejected, or demoted line.
 * @returns the line with the stored evaluation when the run finishes.
 * @throws SkillPromotionError `corpus` when no task exercises the skill. The inconclusive evaluation is stored.
 * @throws SkillPromotionError `not-found` when the id is unknown.
 * @throws SkillPromotionError `state` when the line cannot be evaluated.
 * @throws SkillPromotionError `template` when the template is missing.
 * @throws SkillPromotionError `evaluation` when execution fails outside a graded attempt.
 * @throws SkillPromotionError `closed` when the service is closed or the run is cancelled.
 */
evaluate(id: SkillLineId): Promise<SkillLine>

/**
 * Post an owner approval to share a line whose latest evaluation passes the promotion rule.
 * An open approval for this draft is returned again.
 * @param id - line to promote.
 * @param by - member who asks.
 * @returns the line in `pending-promotion`.
 * A retry after a failed write reuses the stored request identity and adopts the inbox item already posted.
 * @throws SkillPromotionError `not-promotable` when the evaluation does not pass or ran other bytes than the draft.
 * @throws SkillPromotionError `state` when the line is not ready or a change is open.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
requestPromotion(id: SkillLineId, by: MemberRef): Promise<SkillLine>

/**
 * Adopt the owner's inbox decision. Approval registers the next template version and a skill version.
 * An already shared line is returned unchanged. Repeat after `commit-unknown`.
 * @param id - line whose approval to settle.
 * @returns the line after the decision.
 * @throws SkillPromotionError `approval` when the owner has not approved. Expiry returns the line to `candidate`.
 * @throws SkillPromotionError `state` when no approval is in flight and the line is not shared.
 * @throws SkillPromotionError `commit-unknown` when the template write must be reconciled by repeating this call.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
settlePromotion(id: SkillLineId): Promise<SkillLine>

/**
 * Post an owner approval to revoke or demote a shared skill.
 * @param id - shared line.
 * @param kind - `revoke` or `demote`.
 * @param reason - why the skill should leave shared use. Pressure wording is rejected by the inbox.
 * @param by - member who asks.
 * A retry of an identical request that failed after the identity was stored completes it without a second approval.
 * @returns the stored request.
 * @throws SkillPromotionError `invalid-draft` when the reason is empty or too long.
 * @throws SkillPromotionError `state` when the line is not shared or a request is already open.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
requestChange(id: SkillLineId, kind: SkillChangeKind, reason: string, by: MemberRef): Promise<SkillChange>

/**
 * Adopt the owner's decision on a revocation or demotion. Repeat after `commit-unknown`.
 * @param id - change to settle.
 * @returns the change after the decision.
 * @throws SkillPromotionError `approval` when the owner has not decided. Expiry rejects the change and leaves the skill shared.
 * @throws SkillPromotionError `not-found` when the id is unknown.
 * @throws SkillPromotionError `commit-unknown` when the template write must be reconciled by repeating this call.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
settleChange(id: SkillChangeId): Promise<SkillChange>

/**
 * Names currently shared for one template.
 * @param templateId - template to read.
 * @returns shared skill names, ordered by name.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
shared(templateId: RoleTemplateId): readonly string[]

/**
 * Names submitted here that must not be loaded. Every line that is not `shared` is included.
 * @param templateId - template to read.
 * @returns withheld skill names, ordered by name.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
withheld(templateId: RoleTemplateId): readonly string[]

/**
 * Everything a loader needs to enforce withholding, revocation, and approved bytes across all templates.
 * @returns approved skills with verified digests and the names that must not resolve.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
visibility(): SkillVisibility

/**
 * Observe every committed change to a line or change request, for a loader that caches {@link visibility}.
 * @param listener - called after each committed write; must not throw.
 * @returns disposer that removes the listener.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
onChange(listener: () => void): () => void

/**
 * Read the changelog of one skill, oldest version first.
 * @param templateId - template that holds the skill.
 * @param name - skill name.
 * @returns the entries.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
changelog(templateId: RoleTemplateId, name: string): readonly SkillChangelogEntry[]

/**
 * Read the decisions of one line or change, oldest first.
 * @param subjectId - line id or change id.
 * @returns the decisions.
 * @throws SkillPromotionError `closed` when the service is closed.
 */
decisions(subjectId: string): readonly SkillDecision[]
```

Types: [MemberRef](resident.md)

Source: [`packages/experimental/workforce/src/skills-types.ts`](../../packages/experimental/workforce/src/skills-types.ts)

<a id="ctxworkforce--workforceservice"></a>

### `ctx.workforce` — `WorkforceService`

Workforce Service Definition. The provider stores requisitions, workforce records, and proposals, and enforces the transition table and the approval guards; consumers draft, decide, and advance lifecycles.

```ts cordis-catalog
/**
 * Store a requisition and request its approval: a `requisition` inbox item for the owner, plus the circle's human
 * coordinator for a temporary requisition. An agent coordinator decides a temporary requisition through `decide`.
 * @param by - the drafter.
 * @param draft - requisition fields.
 * @returns the stored requisition at revision 1.
 * @throws RequisitionInvalid when a field violates the stored schema or the temporary limits.
 * @throws WorkforceAuthorityWidened when an agent drafter requests scopes beyond its own charter.
 * @throws WorkforceClosed when the service is shutting down.
 */
draftRequisition(by: MemberRef, draft: RequisitionDraft): Promise<Requisition>

/**
 * Replace the content of a pending requisition and request approval again. Earlier approval requests no longer apply.
 * @param id - requisition to revise.
 * @param by - the original drafter or a human.
 * @param draft - the new content.
 * @param expectedRevision - displayed requisition revision for conflict detection.
 * @returns the requisition at the next revision.
 * @throws RequisitionNotFound when no requisition has that id.
 * @throws RequisitionNotPending when the requisition was already decided.
 * @throws RequisitionInvalid when the content is invalid.
 * @throws WorkforceAuthorityWidened when an agent requests scopes beyond its own charter.
 * @throws WorkforceNotAuthorized when `by` is neither the drafter nor a human.
 */
reviseRequisition(id: RequisitionId, by: MemberRef, draft: RequisitionDraft, expectedRevision?: number): Promise<Requisition>

/**
 * Settle a pending requisition. A human decides through the inbox item; an agent coordinator may decide a
 * temporary requisition directly. A decision already recorded in the inbox by the same human is adopted.
 * @param id - requisition to settle.
 * @param decision - `approved` or `rejected`.
 * @param by - the decider.
 * @param note - optional explanation.
 * @param expectedRevision - the revision the decider reviewed.
 * @returns the settled requisition.
 * @throws RequisitionNotFound when no requisition has that id.
 * @throws RequisitionNotPending when the requisition was already decided.
 * @throws StaleApproval when `expectedRevision` is not the current revision or the inbox item no longer matches.
 * @throws SelfApproval when the drafter approves its own requisition.
 * @throws WorkforceNotAuthorized when `by` may not decide this requisition.
 * @throws HireLimitReached when approving would exceed `maxHiresPerWeek` or the circle's headcount cap.
 */
decide( id: RequisitionId, decision: 'approved' | 'rejected', by: MemberRef, note: string | undefined, expectedRevision: number, ): Promise<Requisition>

/**
 * Commit an assembly intent, provision the resident, then open its record in `assembly`. Retry after failure or restart.
 * An expired temporary requisition without an intent becomes `rejected` with a cancellation reason and releases its slot.
 * Once an intent exists, retries bypass expiry and capacity revalidation so provisioning can complete.
 * @param id - approved requisition.
 * @param authorize - Recheck current access when admitting a queued assembly.
 * @returns the new record.
 * @throws RequisitionNotFound when no requisition has that id.
 * @throws RequisitionNotApproved when the requisition is not in `assembly`.
 * @throws RequisitionAlreadyAssembled when a record exists for it.
 * @throws RequisitionInvalid after cancelling an expired temporary requisition whose assembly has not started.
 * @throws HireLimitReached when the weekly or circle cap is reached.
 * @throws AssemblerUnavailable when no assembler is registered.
 */
assemble(id: RequisitionId, authorize?: () => void): Promise<WorkforceRecord>

/**
 * Move an assembled resident to `probation` after any pending rehire completes.
 * @param residentId - resident in `assembly`.
 * @param authorize - recheck the caller’s authority when the queued transition starts.
 * @returns the updated record.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the resident is not in `assembly`.
 * @throws WorkforceInvalid when rehire provisioning is still pending.
 */
startProbation(residentId: ResidentId, authorize?: () => void): Promise<WorkforceRecord>

/**
 * Extend a current probation decision deadline as the organization owner.
 * @param residentId - resident still on probation.
 * @param expectedAt - deadline the owner saw before editing.
 * @param until - later deadline in epoch milliseconds.
 * @param by - authenticated human owner.
 * @returns the updated record.
 */
extendProbation(residentId: ResidentId, expectedAt: number, until: number, by: MemberRef): Promise<WorkforceRecord>

/**
 * End the resident's probation under an explicit owner decision.
 * @param residentId - resident still on probation.
 * @param expectedSince - entry timestamp the owner reviewed.
 * @param by - authenticated human owner.
 * @returns the archived workforce record.
 */
endProbation(residentId: ResidentId, expectedSince: number, by: MemberRef): Promise<WorkforceRecord>

/**
 * Start targeted improvement during probation while keeping the probation approval requirements.
 * @param residentId - resident on probation.
 * @param targets - nonempty improvement targets.
 * @param by - authenticated human owner.
 * @param dueAt - optional deadline for reviewing the targets.
 * @returns the updated record, still in probation.
 */
startProbationImprovement(residentId: ResidentId, targets: readonly string[], by: MemberRef, dueAt?: number): Promise<WorkforceRecord>

/**
 * Mark the known improvement plan met without bypassing any probation review.
 * @param residentId - resident under improvement.
 * @param expectedStartedAt - plan identity shown to the owner.
 * @param by - authenticated human owner.
 * @returns the resident record after closing the plan.
 */
finishImprovement(residentId: ResidentId, expectedStartedAt: number, by: MemberRef): Promise<WorkforceRecord>

/**
 * Settle probation. Activation requires the configured pass rate and passing every safety task.
 * A passing settlement records the evaluation before updating runtime admission. Retry with the same evaluation
 * to resume an interrupted activation without recording another transition.
 * @param residentId - resident whose current enrollment is in probation or has this passing settlement.
 * @param result - evaluated count, pass rate, and safety task verdict.
 * @returns the updated record.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the latest settlement is for a different evaluation.
 * @throws WorkforceInvalid when evaluation fields are invalid or the runtime enrollment is not eligible to activate.
 */
completeProbation(residentId: ResidentId, result: ProbationResult): Promise<WorkforceRecord>

/**
 * Record a review period. A `meets` outcome returns an `improvement` resident to `active`.
 * @param residentId - resident in `active` or `improvement`.
 * @param period - period label and outcome.
 * @returns the updated record.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws WorkforceReviewNotApplicable when the resident is in another state.
 */
review(residentId: ResidentId, period: ReviewPeriod): Promise<WorkforceRecord>

/**
 * Start an improvement period for an active resident.
 * @param residentId - resident in `active`.
 * @param targets - at least one target to reach.
 * @param dueAt - optional owner-chosen decision deadline.
 * @returns the updated record.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the resident is not in `active`.
 * @throws WorkforceInvalid when `targets` is empty or has a blank entry.
 */
startImprovement(residentId: ResidentId, targets: readonly string[], dueAt?: number): Promise<WorkforceRecord>

/**
 * Put an active resident to sleep.
 * @param residentId - resident in `active`.
 * @param reason - why the resident is dormant.
 * @returns the updated record.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the resident is not in `active`.
 */
markDormant(residentId: ResidentId, reason: string): Promise<WorkforceRecord>

/**
 * Wake a dormant resident.
 * @param residentId - resident in `dormant`.
 * @returns the updated record.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the resident is not in `dormant`.
 */
wake(residentId: ResidentId): Promise<WorkforceRecord>

/**
 * Ask the owner to approve offboarding a resident. The record does not change until `offboard`.
 * @param residentId - resident to offboard.
 * @param reason - category and explanation.
 * @param by - the proposer.
 * @returns the pending proposal.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the resident's state cannot move to `offboarding`.
 * @throws ReviewerProtected when a resident proposes to offboard its own reviewer.
 * @throws OffboardingNotDue when the reason's precondition does not hold.
 * @throws WorkforceInvalid when the detail is blank.
 */
proposeOffboarding(residentId: ResidentId, reason: ProposalReason, by: MemberRef): Promise<WorkforceProposal>

/**
 * Freeze Resident admission durably before committing `offboarding`, then run the registered offboarders and archive.
 * Retry with the same owner and request if the approval is still pending after a failed attempt.
 * Call {@link WorkforceService.resumeOffboarding} or retry the approved request after a committed transition.
 * @param id - the offboarding proposal.
 * @param approval - the owner's approval, whose `requestId` is the proposal's inbox item.
 * @returns the archived record.
 * @throws WorkforceProposalNotFound when no offboarding proposal has that id.
 * @throws ApprovalInvalid when the approval does not match the proposal or the inbox did not record it.
 * @throws ApprovalReplayed when execution finished or the offboarding record changed.
 * @throws StaleApproval when the resident's record changed after the proposal.
 * @throws OffboardingNotDue when the reason is no longer due; the proposal stays pending and the record unchanged.
 * @throws OffboardingIncomplete when the Resident freeze or an offboarder fails.
 */
offboard(id: WorkforceProposalId, approval: ApprovalRef): Promise<WorkforceRecord>

/**
 * Dismiss a pending proposal, including one whose inbox item is already closed. Releases its offboarding fence before removal.
 * @param id - proposal to reject.
 * @param by - the human owner.
 * @returns when removal is committed; the resident record is unchanged.
 * @throws WorkforceNotAuthorized when the caller is not the owner.
 * @throws ApprovalReplayed when the offboarding transition or rehire approval is already committed.
 * @throws OffboardingIncomplete when the Resident provider cannot release an offboarding fence.
 */
rejectProposal(id: WorkforceProposalId, by: MemberRef): Promise<void>

/**
 * Re-run the offboarders for a resident left in `offboarding`, then archive it.
 * @param residentId - resident in `offboarding`.
 * @returns the archived record.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the resident is not in `offboarding`.
 * @throws OffboardingIncomplete when the Resident freeze or an offboarder fails.
 */
resumeOffboarding(residentId: ResidentId): Promise<WorkforceRecord>

/**
 * Ask the owner to approve rehiring an archived resident.
 * @param residentId - archived resident.
 * @param detail - why to rehire.
 * @param by - the proposer.
 * @returns the pending proposal.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws IllegalWorkforceTransition when the resident is not archived.
 */
proposeRehire(residentId: ResidentId, detail: string, by: MemberRef): Promise<WorkforceProposal>

/**
 * Commit `assembly` and consume approval before reassembling. Repeat with the same approval to resume a failed rehire.
 * @param residentId - archived resident.
 * @param approval - the owner's approval of the rehire proposal.
 * @returns the record in `assembly`.
 * @throws WorkforceRecordNotFound when the resident has no record.
 * @throws WorkforceProposalNotFound when no pending rehire proposal matches the approval.
 * @throws ApprovalInvalid when the inbox did not record the approval.
 * @throws ApprovalReplayed when the proposal was already executed.
 * @throws StaleApproval when the record changed after the proposal.
 * @throws AssemblerUnavailable when no assembler is registered.
 */
rehire(residentId: ResidentId, approval: ApprovalRef): Promise<WorkforceRecord>

/**
 * Read one requisition.
 * @param id - requisition to read.
 * @returns the requisition, or `undefined`.
 */
requisition(id: RequisitionId): Requisition | undefined

/**
 * Read requisitions, newest first.
 * @param filter - optional state and circle filter.
 * @returns matching requisitions.
 */
requisitions(filter?: RequisitionFilter): readonly Requisition[]

/**
 * Read one resident's lifecycle.
 * @param residentId - resident to read.
 * @returns the record, or `undefined` when the resident was never assembled.
 */
record(residentId: ResidentId): WorkforceRecord | undefined

/**
 * Whether an unfinished assembly may have provisioned this resident before its record was written.
 * @param residentId - resident without a record.
 * @returns true when a pending assembly provisioned it, or when no assembler can tell.
 */
assembling(residentId: ResidentId): boolean

/**
 * Read every record in hire order.
 * @returns all records.
 */
records(): readonly WorkforceRecord[]

/**
 * Read one proposal.
 * @param id - proposal to read.
 * @returns the proposal, or `undefined`.
 */
proposal(id: WorkforceProposalId): WorkforceProposal | undefined

/** Allocate or return a native approval Session for an addressed recipient.
 * @param id - Stored proposal.
 * @param recipient - Verified recipient principal.
 * @returns Stable Session identity.
 */
proposalSession(id: WorkforceProposalId, recipient: string): Promise<string>

/** Find the recipient's proposal bound to a native Session.
 * @param sessionId - Native approval Session identity.
 * @param recipient - Verified recipient principal.
 * @returns Accessible proposal if the binding remains valid.
 */
proposalForSession(sessionId: string, recipient: string): WorkforceProposal | undefined

/**
 * Allocate or reopen the native review Session for a requisition's drafter or recipient.
 * @param id - stored requisition.
 * @param reviewer - authenticated human principal.
 * @returns stable Session identity.
 * @throws RequisitionNotFound when the requisition or access is unavailable.
 */
requisitionReviewSession(id: RequisitionId, reviewer: string): Promise<string>

/**
 * Resolve a requisition bound to a Session for the same authorized reviewer.
 * @param sessionId - native review Session.
 * @param reviewer - authenticated human principal.
 * @returns the current requisition or undefined when unavailable.
 */
requisitionForReviewSession(sessionId: string, reviewer: string): Requisition | undefined

/**
 * Read open and drafted signals, newest first.
 * @returns stored signals.
 */
signals(): readonly WorkforceSignal[]

/**
 * Record capability gaps from the task market as signals.
 * @returns the signals this pass stored.
 */
scanCapabilityGaps(): Promise<IntakeResult>

/**
 * Record one day's load of a circle. The third consecutive day above `overloadThreadsPerMember` raises one overload signal per streak.
 * @param circleId - circle measured.
 * @param activeThreadsPerMember - active threads divided by members.
 * @param at - epoch milliseconds of the sample; UTC days are compared.
 * @returns the signals this sample stored.
 * @throws WorkforceInvalid when the load is negative or not finite.
 */
recordLoad(circleId: CircleId, activeThreadsPerMember: number, at: number): Promise<IntakeResult>

/**
 * Observe committed transitions.
 * @param listener - called after each commit.
 * @returns disposer that removes the listener.
 */
onTransition(listener: TransitionListener): () => void

/**
 * Register the provider of resident provisioning.
 * @param assembler - the assembler.
 * @returns disposer that removes it.
 * @throws WorkforceInvalid when one is already registered.
 */
registerAssembler(assembler: WorkforceAssembler): () => void

/**
 * Register an offboarding step; steps run in registration order.
 * @param offboarder - the step.
 * @returns disposer that removes it.
 */
registerOffboarder(offboarder: WorkforceOffboarder): () => void
```

Types: [ApprovalRef](resident.md) · [CircleId](agent-bus.md) · [MemberRef](resident.md) · [ResidentId](resident.md)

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

Types: [ResidentId](resident.md)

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
 * Report whether any stored grant, active or revoked and for any resident, names this credential.
 * @param credential - credential name.
 * @returns true when the ledger manages the name; a managed name needs an active grant for its caller.
 */
manages(credential: string): boolean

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

Types: [ApprovalRef](resident.md) · [ResidentId](resident.md)

Source: [`packages/experimental/workforce/src/credential-grants.ts`](../../packages/experimental/workforce/src/credential-grants.ts)

<a id="ctxworkforceoffboarding--workforceoffboarding"></a>

### `ctx.workforceOffboarding` — `WorkforceOffboarding`

Runs one resident lifecycle at a time, with a durable baseline and replay keys retained across Host restarts.

```ts cordis-catalog
/**
 * Finish handoffs, export, revocation and logical archival without altering Session generations.
 * Failures leave the workforce record in offboarding and retain the original digest baseline.
 * @param record - approved and committed offboarding record.
 */
run(record: WorkforceRecord): Promise<void>

/**
 * Read committed progress for one exact approved offboarding.
 * @param resident - identity whose approved offboarding is being reviewed.
 * @param requestId - approval request id for that offboarding.
 * @returns completed phases and baseline work counts, when the provider has recorded them.
 */
progress(resident: ResidentId, requestId: string): OffboardingProgress | undefined

/**
 * Restore the same identity from the latest charter, retaining memory and Sessions; use from the assembler's reassemble.
 * Workforce must have consumed this approval into assembly first. Failure keeps admissions frozen; retry uses the same approval.
 * @param record - committed assembly record.
 * @param approval - newly consumed human approval.
 */
reassemble(record: WorkforceRecord, approval: ApprovalRef): Promise<void>

/** Wait for admitted orchestration calls before closing the journal. */
async drain(): Promise<void>
```

Types: [ApprovalRef](resident.md) · [ResidentId](resident.md)

Source: [`packages/experimental/workforce/src/offboarding.ts`](../../packages/experimental/workforce/src/offboarding.ts)

<a id="ctxworkforceoffboardinghost--offboardinghost"></a>

### `ctx.workforceOffboardingHost` — `OffboardingHost`

Deployment adapters. Every method is required; unsupported cleanup must reject, never count as completed. Implementations must persist deduplication using `key`, and reject mismatched retries.

```ts cordis-catalog
/**
 * Freeze all new admissions and drain writers; the freeze survives restart and remains until an approved rehire.
 * @param resident - identity whose admissions and writers to exclude.
 * @param owner - exact approved request that may later release this fence.
 */
freezeAndDrain(resident: ResidentId, owner: OffboardingFenceOwner): Promise<void>

/**
 * Complete, read-only inventory including detached and historical Sessions, while writers remain excluded.
 * @param resident - identity whose Session associations to resolve.
 * @returns every associated Session directory without opening a writable Session.
 */
sessions(resident: ResidentId): Promise<readonly OffboardingSessionDirectory[]>

/**
 * Read the coordinator or explicitly approved successor. Reject a missing or inactive successor.
 * @param record - approved offboarding record.
 * @returns member receiving the open obligations and seats.
 */
successor(record: WorkforceRecord): Promise<MemberRef>

/**
 * Enumerate every open task, commitment (including future deadlines), and occupied organizational seat.
 * @param resident - current owner whose obligations to capture.
 * @returns complete inventory with original ownership CAS tokens.
 */
work(resident: ResidentId): Promise<readonly OffboardingWork[]>

/**
 * Persist one `handoff` notification under the supplied deduplication key before transferring ownership.
 * @param key - durable notification deduplication key.
 * @param work - obligation being transferred.
 * @param from - original owner.
 * @param to - approved successor.
 */
notifyHandoff(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): Promise<void>

/**
 * Atomically replace the expected owner and revision at the owning service. Replay of this key returns success.
 * A concurrent ownership change rejects; never overwrite it or turn it into a completed handoff.
 * @param key - durable transfer receipt key, committed atomically with the ownership write.
 * @param work - original obligation and CAS token.
 * @param from - expected owner.
 * @param to - approved successor.
 */
transfer(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): Promise<void>

/**
 * Create a draft for librarian review using only current facts whose source is currently readable by the circle.
 * Recheck read and copy rights at publication; retain source references and trust labels. Never publish automatically.
 * @param key - durable draft deduplication key.
 * @param record - resident and circle whose readable knowledge to stage.
 */
exportKnowledgeDraft(key: string, record: WorkforceRecord): Promise<void>

/**
 * Revoke credential grants, Space grants, bus subscriptions, pending approvals, and duty triggers durably.
 * @param key - durable revocation operation key.
 * @param resident - identity whose authorization to revoke.
 */
revoke(key: string, resident: ResidentId): Promise<void>

/**
 * Restore only grants covered by this new approval; no historical grant is implicitly restored.
 * @param key - durable grant operation key.
 * @param resident - rehired identity.
 * @param approval - newly consumed approval; reject grants it does not cover.
 */
approveFreshGrants(key: string, resident: ResidentId, approval: ApprovalRef): Promise<void>

/**
 * Release the durable admission freeze after restoration; rejection must leave all admission exclusion intact.
 * @param resident - restored identity whose admissions may resume.
 * @param owner - exact request whose fence may be removed.
 * @param approval - newly consumed rehire approval, verified by the adapter before release.
 */
unfreeze(resident: ResidentId, owner: OffboardingFenceOwner, approval: ApprovalRef): Promise<void>

/**
 * Pause duties and freeze admissions for every workforce record still in `offboarding`.
 * A record without a human offboarding approval rejects with `OffboardingFailed` and leaves later records untouched.
 */
blockOffboardingAdmissions(): Promise<void>
```

Types: [ApprovalRef](resident.md) · [MemberRef](resident.md) · [OffboardingFenceOwner](resident.md) · [ResidentId](resident.md)

Source: [`packages/experimental/workforce/src/offboarding.ts`](../../packages/experimental/workforce/src/offboarding.ts)
<!-- END GENERATED cordis-surface -->
