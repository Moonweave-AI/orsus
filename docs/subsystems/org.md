# Organization registry

English | [中文](org.zh.md)

`ctx.org` stores circles, roles, assignments, and integrative decisions. A circle has a purpose, responsibility labels, an optional parent, and a coordinator role id. The role row, the member who fills that role, and each decision live in separate storage domains: `circle`, `role`, `assignment`, and `decision_record`. The [package contract](../../packages/experimental/org/README.md) records configuration, round rules, and limits.

## Circles and roles

A circle's `coordinatorRole` is minted when the circle is stored. `createRole` writes the role, including that id, into the role domain. `assign` opens an assignment and closes any previous open assignment of the same role. `coordinatorOf` returns the member on the open assignment.

## Integrative decisions

`openDecision` stores a proposal for one or more circles. `addRound` appends a `clarify`, `react`, `amend`, or `object` round. An objection round stays unresolved while one entry is not marked resolved; a round with no such entry resets the count. The second unresolved objection round is posted to the configured owner through `ctx.humanInbox`, and the decision becomes `escalated`. `resolve` records `accepted` or `rejected` only while the decision is still open.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxobjectives--objectivesservice"></a>

### `ctx.objectives` — `ObjectivesService`

Provides `ctx.objectives`: the north star, objective tree, and key results with bound values.

```ts cordis-catalog
/**
 * Read the north star.
 * @returns the north star, or `undefined` before one is set.
 */
northStar(): NorthStar | undefined

/**
 * Write the north star.
 * @param input - title and statement.
 * @param actor - who writes. An agent cannot overwrite a north star a human set.
 * @returns the stored north star.
 * @throws ObjectivesInvalid for blank or oversized text, ObjectivesAuthorityDenied, ObjectivesClosed.
 */
setNorthStar(input: NewNorthStar, actor: MemberRef): Promise<NorthStar>

/**
 * Read one objective.
 * @param id - objective id.
 * @returns the objective, or `undefined`.
 */
objective(id: ObjectiveId): Objective | undefined

/**
 * List every objective in creation order.
 * @returns every objective.
 */
objectives(): readonly Objective[]

/**
 * Create an objective.
 * @param input - fields of the new objective.
 * @returns the stored objective.
 * @throws ObjectivesInvalid, ObjectiveNotFound for a missing parent, ObjectiveDepthExceeded, ObjectivesLimitExceeded, ObjectivesClosed.
 */
createObjective(input: NewObjective): Promise<Objective>

/**
 * Change an objective.
 * @param id - objective id.
 * @param patch - fields to change.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @returns the stored objective.
 * @throws ObjectiveNotFound, ObjectivesInvalid, ObjectiveCycle, ObjectiveDepthExceeded, ObjectivesClosed.
 */
updateObjective(id: ObjectiveId, patch: ObjectivePatch, authorize?: ObjectiveWriteCheck): Promise<Objective>

/**
 * Delete an objective that has no child objective and no key result.
 * @param id - objective id.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @throws ObjectiveNotFound, ObjectivesInvalid when it still has children or key results, ObjectivesClosed.
 */
removeObjective(id: ObjectiveId, authorize?: ObjectiveWriteCheck): Promise<void>

/**
 * Read one key result.
 * @param id - key result id.
 * @returns the key result with its progress, or `undefined`.
 */
keyResult(id: KeyResultId): KeyResultView | undefined

/**
 * List the key results of an objective.
 * @param objectiveId - objective id.
 * @returns its key results in creation order.
 * @throws ObjectiveNotFound.
 */
keyResults(objectiveId: ObjectiveId): readonly KeyResultView[]

/**
 * Create a key result.
 * @param input - fields of the new key result.
 * @param actor - who defines it. Recorded as `setBy`.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @returns the stored key result.
 * @throws ObjectivesInvalid, ObjectiveNotFound, ObjectivesLimitExceeded, ObjectivesClosed.
 */
createKeyResult(input: NewKeyResult, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<KeyResultView>

/**
 * Change the definition of a key result.
 * @param id - key result id.
 * @param patch - fields to change.
 * @param actor - who changes it. An agent cannot change the target, weight, or binding a human set.
 * @returns the stored key result.
 * @throws KeyResultNotFound, ObjectivesInvalid, ObjectivesAuthorityDenied, ObjectivesClosed.
 */
updateKeyResult(id: KeyResultId, patch: KeyResultPatch, actor: MemberRef): Promise<KeyResultView>

/**
 * Record the value of a manual key result.
 * @param id - key result id.
 * @param value - new value. A boolean key result takes 0 or 1.
 * @param actor - who measured it.
 * @param options - optional authorization and note. A note records a point even when the value did not change.
 * @returns the stored key result.
 * @throws KeyResultNotFound, KeyResultBound for a bound key result, ObjectivesInvalid, ObjectivesClosed.
 */
recordValue(id: KeyResultId, value: number, actor: MemberRef, options?: CheckInOptions): Promise<KeyResultView>

/**
 * Delete a key result.
 * @param id - key result id.
 * @param actor - who deletes it. An agent cannot delete a key result a human defined.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @throws KeyResultNotFound, ObjectivesAuthorityDenied, ObjectivesClosed.
 */
removeKeyResult(id: KeyResultId, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<void>

/**
 * Compute the progress of an objective from its key results.
 * @param id - objective id.
 * @returns a number between 0 and 1.
 * @throws ObjectiveNotFound.
 */
progress(id: ObjectiveId): number

/**
 * Build the objective trees with progress and key results.
 * @returns the top-level objectives, each with its children.
 */
tree(): readonly ObjectiveNode[]

/**
 * Register the resolver for one binding kind.
 * @param kind - binding kind the resolver serves.
 * @param resolver - the resolver.
 * @returns a disposer that removes it.
 * @throws ObjectivesInvalid when the kind already has a resolver.
 */
registerResolver(kind: ResolvableBindingKind, resolver: ObjectiveBindingResolver): () => void

/**
 * Recompute one bound key result. A resolver failure is reported in the outcome, not thrown.
 * @param id - key result id.
 * @returns what the refresh did.
 * @throws KeyResultNotFound, ObjectivesClosed.
 */
refresh(id: KeyResultId): Promise<RefreshOutcome>

/**
 * Recompute every bound key result.
 * @returns one outcome per bound key result.
 * @throws ObjectivesClosed.
 */
refreshAll(): Promise<readonly RefreshOutcome[]>

/**
 * Recompute the key results that a change in records affects. Adapters call it when matching records change.
 * @param change - source or scope that changed.
 * @returns one outcome per affected key result.
 * @throws ObjectivesClosed.
 */
notifyChanged(change: BindingChange): Promise<readonly RefreshOutcome[]>
```

Types: [MemberRef](resident.md)

Source: [`packages/experimental/objectives/src/types.ts`](../../packages/experimental/objectives/src/types.ts)

<a id="ctxorg--orgservice"></a>

### `ctx.org` — `OrgService`

Organization registry. The provider stores each record kind in its own domain. Consumers create circles, roles, and assignments, and run integrative decisions.

```ts cordis-catalog
/**
 * Match the exact human principal configured as organization owner.
 * @param principal - verified human principal.
 * @returns whether this principal owns the organization.
 */
isOwner(principal: string): boolean

/**
 * Store a circle and mint its coordinator role id. The role row is not written here.
 * @param input - name, purpose, responsibility labels, and optional parent.
 * @param authorize - optional guard that runs inside the transaction before writing.
 * @param options - optional actor to retain in history.
 * @returns the stored circle.
 * @throws OrgInvalid when a required field is blank or a label is blank or repeated.
 * @throws OrgCircleNotFound when `parent` does not name a circle.
 * @throws OrgClosed when the registry is shutting down.
 */
createCircle(input: NewCircle, authorize?: () => void, options?: CircleWriteOptions): Promise<Circle>

/**
 * Update an existing circle's name, purpose, domains, or parent.
 * @param id - circle to update.
 * @param patch - fields to update; pass `parent: null` to clear the parent.
 * @param authorize - optional authorization check run inside the serialized transaction.
 * @param options - expected current revision and actor to retain in history.
 * @returns the updated circle.
 * @throws OrgCircleNotFound when `id` or a specified parent does not exist.
 * @throws OrgInvalid when any supplied field is invalid or reparenting would create a cycle.
 * @throws OrgClosed when the registry is shutting down.
 */
updateCircle(id: CircleId, patch: CirclePatch, authorize?: () => void, options?: CircleWriteOptions): Promise<Circle>

/**
 * Archive an empty leaf or restore a circle whose parent is active.
 * @param id - circle to change.
 * @param archived - whether to set the archive timestamp.
 * @param options - expected revision and actor to retain in history.
 * @param authorize - live guard evaluated in the write transaction.
 * @returns the stored circle.
 * @throws OrgCircleChangeRefused when the revision or lifecycle precondition has changed.
 */
setCircleArchived(id: CircleId, archived: boolean, options: CircleWriteOptions, authorize?: () => void): Promise<Circle>

/**
 * Restore descriptive fields and parent from a retained revision without restoring its lifecycle.
 * @param id - circle to change.
 * @param revision - retained historical revision to use.
 * @param options - expected current revision and actor to retain in history.
 * @param authorize - live guard evaluated in the write transaction.
 * @returns the stored circle at its current or next revision.
 */
restoreCircleRevision(id: CircleId, revision: number, options: CircleWriteOptions, authorize?: () => void): Promise<Circle>

/**
 * Read exact circle changes in descending revision order.
 * @param id - active or archived circle.
 * @param limit - maximum entries to return.
 * @param beforeRevision - optional exclusive revision cursor.
 * @returns the retained page of changes.
 */
circleHistory(id: CircleId, limit: number, beforeRevision?: number): readonly CircleHistoryEntry[]

/**
 * Read one circle.
 * @param id - circle to read.
 * @param includeArchived - whether to include an archived circle.
 * @returns the circle, or `undefined` when none has that id.
 * @throws OrgClosed when the registry is shutting down.
 */
circle(id: CircleId, includeArchived?: boolean): Circle | undefined

/**
 * Read circles in insertion order.
 * @param includeArchived - whether to include archived circles.
 * @returns the stored circles.
 * @throws OrgClosed when the registry is shutting down.
 */
circles(includeArchived?: boolean): readonly Circle[]

/**
 * Store a role in an existing circle.
 * @param input - circle, name, purpose, accountabilities, and optional id and template.
 * @param authorize - recheck admission inside the write transaction.
 * @returns the stored role.
 * @throws OrgCircleNotFound when the circle does not exist.
 * @throws OrgInvalid when a required field or template is blank, or an accountability is blank or repeated.
 * @throws OrgRoleExists when `id` is already stored.
 * @throws OrgClosed when the registry is shutting down.
 */
createRole(input: NewRole, authorize?: () => void): Promise<Role>

/** Update a role in its original circle.
 * @param id - Role identity.
 * @param patch - Revised name, purpose and responsibilities.
 * @param authorize - Verify current editing authority at commit.
 * @returns The stored role.
 */
updateRole(id: RoleId, patch: Pick<Role, 'name' | 'purpose' | 'accountabilities'>, authorize?: () => void): Promise<Role>

/**
 * Read one role.
 * @param id - role to read.
 * @returns the role, or `undefined` when none has that id.
 * @throws OrgClosed when the registry is shutting down.
 */
role(id: RoleId): Role | undefined

/**
 * Read the roles of one circle in insertion order.
 * @param circleId - circle whose roles to read.
 * @returns the circle's roles.
 * @throws OrgCircleNotFound when the circle does not exist.
 * @throws OrgClosed when the registry is shutting down.
 */
roles(circleId: CircleId): readonly Role[]

/**
 * Open an assignment, closing any open assignment of the same role in the same write.
 * @param roleId - role to fill.
 * @param member - member who fills it.
 * @param authorize - recheck admission inside the write transaction.
 * @returns the open assignment.
 * @throws OrgRoleNotFound when the role does not exist.
 * @throws OrgInvalid when the member is incomplete.
 * @throws OrgAssignmentInvalid when the clock has not moved past the current open assignment.
 * @throws OrgClosed when the registry is shutting down.
 */
assign(roleId: RoleId, member: MemberRef, authorize?: () => void): Promise<Assignment>

/**
 * Transfer one seat only while its original assignment is still current.
 * A durable receipt returns the original result on replay, even after later seat changes.
 * A concurrent change before the first successful transfer, even away and back to the expected member, rejects without writing.
 * @param expected - exact open assignment that was approved for handoff.
 * @param member - successor of the assignment.
 * @param authorize - recheck admission inside the write transaction.
 * @returns successor assignment, with the previous assignment closed atomically.
 * @throws OrgAssignmentInvalid when the expected assignment is stale or the clock has not advanced.
 */
handoffAssignment(expected: Assignment, member: MemberRef, authorize?: () => void): Promise<Assignment>

/**
 * Assign a vacant role atomically, leaving an incumbent unchanged on failure.
 * @param roleId - role to fill.
 * @param member - member to seat.
 * @returns the opened assignment.
 * @throws OrgAssignmentInvalid when the role is occupied.
 * @throws OrgRoleNotFound when the role does not exist.
 * @throws OrgClosed when the registry is shutting down.
 */
assignVacant(roleId: RoleId, member: MemberRef): Promise<Assignment>

/**
 * Set `until` on the role's open assignment.
 * @param roleId - role to vacate.
 * @param authorize - recheck admission inside the write transaction.
 * @returns the assignment that was closed.
 * @throws OrgRoleNotFound when the role does not exist.
 * @throws OrgAssignmentInvalid when the role has no open assignment, or the clock has not moved past it.
 * @throws OrgClosed when the registry is shutting down.
 */
endAssignment(roleId: RoleId, authorize?: () => void): Promise<Assignment>

/**
 * Read every assignment of one role, oldest first.
 * @param roleId - role whose assignments to read.
 * @returns the role's assignments.
 * @throws OrgRoleNotFound when the role does not exist.
 * @throws OrgClosed when the registry is shutting down.
 */
assignments(roleId: RoleId): readonly Assignment[]

/**
 * Read the member who currently fills the circle's coordinator role.
 * @param circleId - circle whose coordinator to resolve.
 * @returns the member on the open assignment.
 * @throws OrgCircleNotFound when the circle does not exist.
 * @throws OrgRoleNotFound when the coordinator role row does not exist.
 * @throws OrgCoordinatorMismatch when that role belongs to another circle.
 * @throws OrgCoordinatorUnassigned when the role has no open assignment.
 * @throws OrgClosed when the registry is shutting down.
 */
coordinatorOf(circleId: CircleId): MemberRef

/**
 * Open an integrative decision for one or more circles.
 * @param input - circles and the proposal text.
 * @returns the open decision.
 * @throws OrgInvalid when the proposal is blank, no circle is named, or a circle id is repeated.
 * @throws OrgCircleNotFound when a named circle does not exist.
 * @throws OrgClosed when the registry is shutting down.
 */
openDecision(input: NewDecision): Promise<DecisionRecord>

/**
 * Append a round. The second unresolved objection round is delivered to the owner's inbox.
 * A later call while delivery is still outstanding retries delivery and does not append.
 * @param id - decision to extend.
 * @param kind - clarifying questions, reactions, amendment, or objections.
 * @param entries - statements in the round. An empty objection round records consent.
 * @returns the decision after the round or after a retried escalation.
 * @throws OrgDecisionNotFound when no decision has that id.
 * @throws OrgDecisionNotOpen when the decision is accepted, rejected, or already escalated.
 * @throws OrgInvalid when the round or an entry violates the round rules.
 * @throws OrgEscalationUndelivered when the inbox does not accept the escalation. The round stays stored.
 * @throws OrgClosed when the registry is shutting down.
 */
addRound(id: DecisionRecordId, kind: DecisionRoundKind, entries: readonly DecisionEntry[]): Promise<DecisionRecord>

/**
 * Record acceptance or rejection of an open decision that has not reached escalation.
 * Acceptance requires zero unresolved objection rounds. Rejection is refused once escalation is due.
 * @param id - decision to close.
 * @param outcome - `accepted` or `rejected`.
 * @returns the closed decision.
 * @throws OrgDecisionNotFound when no decision has that id.
 * @throws OrgDecisionNotOpen when the decision is no longer open.
 * @throws OrgObjectionsOutstanding when acceptance still has a standing objection, or rejection is called after escalation is due.
 * @throws OrgInvalid when `outcome` is not a resolution.
 * @throws OrgClosed when the registry is shutting down.
 */
resolve(id: DecisionRecordId, outcome: DecisionResolution): Promise<DecisionRecord>

/**
 * Read one decision.
 * @param id - decision to read.
 * @returns the decision, or `undefined` when none has that id.
 * @throws OrgClosed when the registry is shutting down.
 */
decision(id: DecisionRecordId): DecisionRecord | undefined
```

Types: [CircleId](agent-bus.md) · [MemberRef](resident.md)

Source: [`packages/experimental/org/src/types.ts`](../../packages/experimental/org/src/types.ts)

<a id="ctxorggovernance--orggovernancecontroller"></a>

### `ctx.orgGovernance` — `OrgGovernanceController`

Organization owner operations over the Bus and recipient-scoped watchdog alerts.

```ts cordis-catalog
/**
 * Read current authorized circles, residents, recent threads, and delivered alerts.
 * @param signal - cancels the read.
 * @returns the current operator's board.
 */
@Remote getBoard(signal: AbortSignal): GovernanceBoard

/**
 * Deliver a bounded Bus handoff using the current owner as the actual sender.
 * @param request - authorized recipient, objective and retry identity.
 * @param signal - cancels admission before the current write.
 * @returns the thread whose envelope the resident accepted.
 */
@Remote({ resources: { 'org-bus-resident': (request: DispatchGovernanceRequest) => request.residentId } }) async dispatch(request: DispatchGovernanceRequest, signal: AbortSignal): Promise<GovernanceThreadResult>

/**
 * Pause or resume future sends on a visible Bus thread.
 * @param request - thread and requested freeze state.
 * @param signal - cancels admission before changing the thread.
 * @returns the updated thread identity.
 */
@Remote({ resources: { 'org-bus-thread': (request: ChangeGovernanceThreadRequest) => request.threadId } }) async setFrozen(request: ChangeGovernanceThreadRequest, signal: AbortSignal): Promise<GovernanceThreadResult>
```

Source: [`packages/experimental/client-ui-org/src/governance/controller.ts`](../../packages/experimental/client-ui-org/src/governance/controller.ts)

<a id="ctxorgteamtemplates--orgteamtemplatescontroller"></a>

### `ctx.orgTeamTemplates` — `OrgTeamTemplatesController`

Host controller for owner-only metadata exports and explicit, repeatable Workforce drafts.

```ts cordis-catalog
/**
 * List templates' selectable circles, residents, and local role names.
 * @param signal - cancels the read.
 * @returns directory entries in the bound organization.
 */
@Remote directory(signal: AbortSignal): TemplateDirectory | null

/**
 * Export a circle's current resident roster or one resident's identity and role.
 * @param request - exact source entry selected by the owner.
 * @param signal - cancels the read.
 * @returns portable Markdown containing only names and role titles.
 */
@Remote exportTemplate(request: TemplateExportRequest, signal: AbortSignal): TemplateExport

/**
 * Parse and normalize Markdown for review without drafting a requisition.
 * @param request - the source Markdown or catalog entry.
 * @param signal - cancels the read.
 * @returns fields the owner will review and the corresponding fingerprint.
 */
@Remote previewTemplate(request: TemplatePreviewRequest, signal: AbortSignal): TemplatePreview

/**
 * Confirm the reviewed roster as ordinary Workforce requisitions. Repeated requests return the same rows.
 * @param request - reviewed file, target circle, and selected local roles.
 * @param signal - prevents drafting another row after cancellation.
 * @returns committed entries and whether any row still needs to be retried.
 */
@Remote async importTemplate(request: TemplateImportRequest, signal: AbortSignal): Promise<TemplateImportReceipt>
```

Source: [`packages/experimental/client-ui-org/src/team-templates/controller.ts`](../../packages/experimental/client-ui-org/src/team-templates/controller.ts)

<a id="ctxrituals--ritualservice"></a>

### `ctx.rituals` — `RitualService`

Ritual engine. The provider stores definitions, runs, and parked decisions in one domain, schedules occurrences on the configured clock, and delivers each phase through duty admission and the human inbox. This is an in-process capability for trusted Host plugins; no caller identity is checked.

```ts cordis-catalog
/**
 * Kind templates in {@link RITUAL_KINDS} order, with configured schedule overrides applied.
 * @returns one template per kind.
 */
templates(): readonly RitualTemplate[]

/**
 * Read the template of one kind.
 * @param kind - ritual kind.
 * @returns the template.
 */
template(kind: RitualKind): RitualTemplate

/**
 * Store a ritual and schedule its next occurrence. Validation and occurrence calculation finish before the write.
 * Callers are trusted Host plugins; no caller identity is checked.
 * @param input - ritual fields.
 * @returns the stored ritual.
 * @throws RitualInvalid when a field breaks its rule or a participant resident does not exist.
 * @throws RitualCircleNotFound when `circleId` names no circle.
 * @throws RitualClosed when the engine is shutting down.
 */
define(input: NewRitual): Promise<Ritual>

/**
 * Store a ritual built from its kind's template.
 * Callers are trusted Host plugins; no caller identity is checked.
 * @param kind - ritual kind.
 * @param options - circle, members, and optional replacements for the template fields.
 * @returns the stored ritual.
 * @throws RitualInvalid when the members cannot be resolved or a field breaks its rule.
 * @throws RitualCircleNotFound when `circleId` names no circle.
 * @throws RitualClosed when the engine is shutting down.
 */
defineFromTemplate(kind: RitualKind, options?: TemplateOptions): Promise<Ritual>

/**
 * Read one ritual.
 * @param id - ritual id.
 * @returns the ritual, or `undefined` when none has that id.
 * @throws RitualClosed when the engine is shutting down.
 */
ritual(id: RitualId): Ritual | undefined

/**
 * Read rituals in definition order.
 * @param circleId - read only this circle's rituals.
 * @returns the stored rituals.
 * @throws RitualClosed when the engine is shutting down.
 */
rituals(circleId?: CircleId): readonly Ritual[]

/**
 * Enable or disable scheduling of a ritual. A disabled ritual starts only through {@link start}.
 * Callers are trusted Host plugins; no caller identity is checked.
 * @param id - ritual id.
 * @param enabled - the new setting.
 * @returns the stored ritual.
 * @throws RitualNotFound when no ritual has that id.
 * @throws RitualClosed when the engine is shutting down.
 */
setEnabled(id: RitualId, enabled: boolean): Promise<Ritual>

/**
 * Delete a ritual with its parked decisions, close its open runs, and cancel its timers. Runs stay stored.
 * Callers are trusted Host plugins; no caller identity is checked.
 * @param id - ritual id.
 * @throws RitualNotFound when no ritual has that id.
 * @throws RitualClosed when the engine is shutting down.
 */
remove(id: RitualId): Promise<void>

/**
 * Next scheduled instant of an enabled ritual.
 * @param id - ritual id.
 * @returns epoch milliseconds, or `undefined` for a manual or disabled ritual.
 * @throws RitualNotFound when no ritual has that id.
 * @throws RitualClosed when the engine is shutting down.
 */
nextOccurrence(id: RitualId): number | undefined

/**
 * Open a run now, for a war room or an extra meeting.
 * @param id - ritual id.
 * @param reason - why the run starts. Required and shown to recipients.
 * @returns the new run with its first due phases delivered.
 * @throws RitualNotFound when no ritual has that id.
 * @throws RitualInvalid when `reason` is blank.
 * @throws RitualClosed when the engine is shutting down.
 */
start(id: RitualId, reason: string): Promise<RitualRun>

/**
 * Read one run.
 * @param id - run id.
 * @returns the run, or `undefined` when none has that id.
 * @throws RitualClosed when the engine is shutting down.
 */
run(id: RitualRunId): RitualRun | undefined

/**
 * Read the runs of one ritual, oldest first.
 * @param id - ritual id.
 * @returns the stored runs.
 * @throws RitualClosed when the engine is shutting down.
 */
runs(id: RitualId): readonly RitualRun[]

/**
 * Hold a decision for the next review of a ritual.
 * @param id - ritual id.
 * @param decision - decision record that is not yet accepted or rejected.
 * @param note - why it is parked.
 * @returns the parked decision.
 * @throws RitualNotFound when no ritual has that id.
 * @throws RitualInvalid when the decision does not exist, is already accepted or rejected, or `note` is blank.
 * @throws RitualClosed when the engine is shutting down.
 */
parkDecision(id: RitualId, decision: DecisionRecordId, note: string): Promise<ParkedDecision>

/**
 * Add a decision taken in a run to its decision log.
 * @param run - run id.
 * @param decision - decision record.
 * @param summary - one-line outcome.
 * @returns the run.
 * @throws RitualRunNotFound when no run has that id.
 * @throws RitualRunClosed when the run is closed.
 * @throws RitualInvalid when the decision does not exist or `summary` is blank.
 * @throws RitualClosed when the engine is shutting down.
 */
logDecision(run: RitualRunId, decision: DecisionRecordId, summary: string): Promise<RitualRun>

/**
 * Route an item through the registered action sink and store it on the run.
 * @param run - run id.
 * @param item - the blocker or action item.
 * @returns the run.
 * @throws RitualRunNotFound when no run has that id.
 * @throws RitualRunClosed when the run is closed.
 * @throws RitualInvalid when the item breaks its rule.
 * @throws RitualNoActionSink when no sink is registered.
 * @throws RitualActionFailed when the sink rejects the item. Nothing is stored.
 * @throws RitualClosed when the engine is shutting down.
 */
recordItem(run: RitualRunId, item: NewRitualItem): Promise<RitualRun>

/**
 * Close a run so that it accepts no further decisions or items.
 * @param run - run id.
 * @returns the run.
 * @throws RitualRunNotFound when no run has that id.
 * @throws RitualClosed when the engine is shutting down.
 */
closeRun(run: RitualRunId): Promise<RitualRun>

/**
 * Register a pre-read provider for weekly and monthly reviews.
 * @param provider - section provider.
 * @returns disposer that unregisters it.
 */
registerPreRead(provider: PreReadProvider): () => void

/**
 * Register the sink that turns items into tasks or charter proposals. One sink at a time.
 * Callers are trusted Host plugins; no caller identity is checked.
 * @param sink - the sink.
 * @returns disposer that unregisters it.
 * @throws RitualInvalid when a sink is already registered.
 */
registerActionSink(sink: RitualActionSink): () => void
```

Types: [CircleId](agent-bus.md)

Source: [`packages/experimental/rituals/src/types.ts`](../../packages/experimental/rituals/src/types.ts)
<!-- END GENERATED cordis-surface -->
