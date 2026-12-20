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

Provides `ctx.objectives`: the objective tree and key results with bound values.

```ts cordis-catalog
/**
 * Read one objective.
 * @param id - objective id.
 * @returns the objective, or `undefined`.
 */
objective(id: ObjectiveId): Objective | undefined

/**
 * List objectives in creation order, optionally restricted to one Space.
 * @param spaceId - optional Space id filter; when provided, only objectives with matching `spaceId` are returned.
 * @returns matching objectives.
 */
objectives(spaceId?: string): readonly Objective[]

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
 * Link a project to an objective atomically and emit an objective change notification.
 * @param id - objective id.
 * @param projectId - project id to add to the objective's linked projects.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @returns the stored objective.
 * @throws ObjectiveNotFound, ObjectivesInvalid, ObjectivesLimitExceeded, ObjectivesClosed.
 */
linkProject(id: ObjectiveId, projectId: LinkedProjectId, authorize?: ObjectiveWriteCheck): Promise<Objective>

/**
 * Unlink a project from an objective atomically and emit an objective change notification.
 * @param id - objective id.
 * @param projectId - project id to remove from the objective's linked projects.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @returns the stored objective.
 * @throws ObjectiveNotFound, ObjectivesClosed.
 */
unlinkProject(id: ObjectiveId, projectId: LinkedProjectId, authorize?: ObjectiveWriteCheck): Promise<Objective>

/**
 * Delete an objective that has no child objective and no key result.
 * @param id - objective id.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @throws ObjectiveNotFound, ObjectivesInvalid when it still has children or key results, ObjectivesClosed.
 */
removeObjective(id: ObjectiveId, authorize?: ObjectiveWriteCheck): Promise<void>

/**
 * Read one check-in.
 * @param id - check-in id.
 * @returns the check-in, or `undefined`.
 */
checkIn(id: CheckInId): ObjectiveCheckIn | undefined

/**
 * List the check-ins of an objective, newest first.
 * @param objectiveId - objective id.
 * @returns published and draft check-ins.
 * @throws ObjectiveNotFound.
 */
checkIns(objectiveId: ObjectiveId): readonly ObjectiveCheckIn[]

/**
 * Post a check-in. A published check-in sets the objective's confidence to the one it assessed, in the same transaction.
 * @param input - objective, text, confidence, and whether it is a draft.
 * @param author - who writes it.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @returns the stored check-in.
 * @throws ObjectiveNotFound, ObjectivesInvalid, ObjectivesLimitExceeded, ObjectivesClosed.
 */
postCheckIn(input: NewObjectiveCheckIn, author: MemberRef, authorize?: ObjectiveWriteCheck): Promise<ObjectiveCheckIn>

/**
 * Publish a draft check-in and apply its confidence to the objective.
 * @param id - check-in id.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @returns the published check-in.
 * @throws CheckInNotFound, ObjectivesInvalid when it is not a draft, ObjectivesClosed.
 */
publishCheckIn(id: CheckInId, authorize?: ObjectiveWriteCheck): Promise<ObjectiveCheckIn>

/**
 * Delete a published check-in or discard a draft. The objective's confidence stays as it is.
 * @param id - check-in id.
 * @param actor - who deletes it. An agent cannot delete a check-in a human wrote.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @throws CheckInNotFound, ObjectivesAuthorityDenied, ObjectivesClosed.
 */
removeCheckIn(id: CheckInId, actor: MemberRef, authorize?: ObjectiveWriteCheck): Promise<void>

/**
 * Read one key result.
 * @param id - key result id.
 * @returns the key result with its progress, or `undefined`.
 */
keyResult(id: KeyResultId): KeyResultView | undefined

/**
 * List the key results of an objective.
 * @param objectiveId - objective id.
 * @returns its key results in the order `moveKeyResult` left them, otherwise in creation order.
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
 * Move a key result one place among the key results of its objective. A move past either end changes nothing.
 * @param id - key result id.
 * @param direction - `up` toward the first place, `down` toward the last.
 * @param authorize - optional authorization against the current objective inside the transaction.
 * @returns the key results of the objective in their new order.
 * @throws KeyResultNotFound, ObjectiveNotFound, ObjectivesClosed.
 */
moveKeyResult(id: KeyResultId, direction: 'up' | 'down', authorize?: ObjectiveWriteCheck): Promise<readonly KeyResultView[]>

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
 * Build the objective trees with progress and key results, optionally restricted to one Space.
 * @param spaceId - optional Space id filter; when provided, only objectives with matching `spaceId` are included.
 * @returns the top-level objectives, each with its children.
 */
tree(spaceId?: string): readonly ObjectiveNode[]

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

/**
 * Subscribe to committed objective creations, updates (including linked project changes), and removals.
 * @param listener - callback invoked after each objective transaction commits.
 * @returns a disposer that removes the listener.
 */
onChange(listener: ObjectiveChangeListener): () => void
```

Types: [MemberRef](resident.md)

Source: [`packages/experimental/objectives/src/types.ts`](../../packages/experimental/objectives/src/types.ts)

<a id="ctxorg--orgservice"></a>

### `ctx.org` — `OrgService`

Organization registry. The provider stores each record kind in its own domain. Consumers create circles, roles, and assignments, and run integrative decisions.

```ts cordis-catalog
/**
 * Subscribe to post-commit circle, role, and assignment changes for immediate dispatch or permission invalidation.
 * @param listener - callback invoked after each committed mutation.
 * @returns disposer removing the listener.
 * @throws OrgClosed when the registry is shutting down.
 */
onChange(listener: OrgChangeListener): () => void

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
 * @param spaceId - optional Space filter; defaults to the active organization Space when available.
 * @returns the circle, or `undefined` when none has that id.
 * @throws OrgClosed when the registry is shutting down.
 */
circle(id: CircleId, includeArchived?: boolean, spaceId?: string): Circle | undefined

/**
 * Read circles in insertion order.
 * @param includeArchived - whether to include archived circles.
 * @param spaceId - optional Space filter; defaults to the active organization Space when available.
 * @returns the stored circles.
 * @throws OrgClosed when the registry is shutting down.
 */
circles(includeArchived?: boolean, spaceId?: string): readonly Circle[]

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
 * Mark a role deleted. Its assignment history stays readable through {@link OrgService.assignments}.
 * @param id - role to delete.
 * @param authorize - recheck admission inside the write transaction.
 * @returns the stored tombstoned role.
 * @throws OrgRoleNotFound when no live role has the id.
 * @throws OrgInvalid when the role is the coordinator role of its circle.
 * @throws OrgAssignmentInvalid when a member still fills the role.
 * @throws OrgClosed when the registry is shutting down.
 */
deleteRole(id: RoleId, authorize?: () => void): Promise<Role>

/**
 * Bring a deleted role back.
 * @param id - deleted role.
 * @param authorize - recheck admission inside the write transaction.
 * @returns the live role.
 * @throws OrgRoleNotFound when no deleted role has the id.
 * @throws OrgCircleChangeRefused with `parent-unavailable` when the role's circle is archived.
 * @throws OrgClosed when the registry is shutting down.
 */
restoreRole(id: RoleId, authorize?: () => void): Promise<Role>

/**
 * Move a role to another circle. Open and past assignments move with it.
 * @param id - role to move.
 * @param circleId - destination circle.
 * @param authorize - recheck admission inside the write transaction.
 * @returns the moved role.
 * @throws OrgRoleNotFound when no live role has the id.
 * @throws OrgInvalid when the role is the coordinator role of its circle.
 * @throws OrgCircleNotFound when the destination does not exist.
 * @throws OrgCircleChangeRefused with `parent-unavailable` when the destination is archived.
 * @throws OrgClosed when the registry is shutting down.
 */
moveRole(id: RoleId, circleId: CircleId, authorize?: () => void): Promise<Role>

/**
 * Read one role.
 * @param id - role to read.
 * @param includeDeleted - whether to return a deleted role.
 * @param spaceId - optional Space filter; defaults to the active organization Space when available.
 * @returns the role, or `undefined` when none has that id.
 * @throws OrgClosed when the registry is shutting down.
 */
role(id: RoleId, includeDeleted?: boolean, spaceId?: string): Role | undefined

/**
 * Read the roles of one circle in insertion order.
 * @param circleId - circle whose roles to read.
 * @param includeDeleted - whether to include deleted roles.
 * @param spaceId - optional Space filter; defaults to the active organization Space when available.
 * @returns the circle's roles.
 * @throws OrgCircleNotFound when the circle does not exist.
 * @throws OrgClosed when the registry is shutting down.
 */
roles(circleId: CircleId, includeDeleted?: boolean, spaceId?: string): readonly Role[]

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
<!-- END GENERATED cordis-surface -->
