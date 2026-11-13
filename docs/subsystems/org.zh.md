# 组织注册表

[English](org.md) | 中文

`ctx.org` 保存圈子、角色、任命和整合决策。圈子有目的、职责标签、可选的上级圈子，以及一个协调者角色 id。角色行、担任该角色的成员，以及每一项决策分别放在存储领域 `circle`、`role`、`assignment` 和 `decision_record` 中。[包契约](../../packages/experimental/org/README.zh.md)记录配置、轮次规则和限制。

## 圈子与角色

圈子的 `coordinatorRole` 在保存圈子时铸出。`createRole` 把角色（包括这个 id）写入角色领域。`assign` 开放一项任命，并结束同一角色此前的开放任命。`coordinatorOf` 返回该开放任命上的成员。

## 整合决策

`openDecision` 为一个或多个圈子保存提案。`addRound` 追加 `clarify`、`react`、`amend` 或 `object` 轮次。异议轮在有一条未标记为已解决的条目时保持未解决；没有任何这样条目的轮次会使计数回到零。第二轮仍未解决的异议会通过 `ctx.humanInbox` 投递给配置的所有者，决策变为 `escalated`。只有决策仍为 open 时，`resolve` 才记录 `accepted` 或 `rejected`。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxorg--orgservice"></a>

### `ctx.org` — `OrgService`

Organization registry. The provider stores each record kind in its own domain. Consumers create circles, roles, and assignments, and run integrative decisions.

```ts cordis-catalog
/**
 * Store a circle and mint its coordinator role id. The role row is not written here.
 * @param input - name, purpose, responsibility labels, and optional parent.
 * @returns the stored circle.
 * @throws OrgInvalid when a required field is blank or a label is blank or repeated.
 * @throws OrgCircleNotFound when `parent` does not name a circle.
 * @throws OrgClosed when the registry is shutting down.
 */
createCircle(input: NewCircle): Promise<Circle>

/**
 * Read one circle.
 * @param id - circle to read.
 * @returns the circle, or `undefined` when none has that id.
 * @throws OrgClosed when the registry is shutting down.
 */
circle(id: CircleId): Circle | undefined

/**
 * Read every circle in insertion order.
 * @returns the stored circles.
 * @throws OrgClosed when the registry is shutting down.
 */
circles(): readonly Circle[]

/**
 * Store a role in an existing circle.
 * @param input - circle, name, purpose, accountabilities, and optional id and template.
 * @returns the stored role.
 * @throws OrgCircleNotFound when the circle does not exist.
 * @throws OrgInvalid when a required field or template is blank, or an accountability is blank or repeated.
 * @throws OrgRoleExists when `id` is already stored.
 * @throws OrgClosed when the registry is shutting down.
 */
createRole(input: NewRole): Promise<Role>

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
 * @returns the open assignment.
 * @throws OrgRoleNotFound when the role does not exist.
 * @throws OrgInvalid when the member is incomplete.
 * @throws OrgAssignmentInvalid when the clock has not moved past the current open assignment.
 * @throws OrgClosed when the registry is shutting down.
 */
assign(roleId: RoleId, member: MemberRef): Promise<Assignment>

/**
 * Set `until` on the role's open assignment.
 * @param roleId - role to vacate.
 * @returns the assignment that was closed.
 * @throws OrgRoleNotFound when the role does not exist.
 * @throws OrgAssignmentInvalid when the role has no open assignment, or the clock has not moved past it.
 * @throws OrgClosed when the registry is shutting down.
 */
endAssignment(roleId: RoleId): Promise<Assignment>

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

Types: [CircleId](agent-bus.zh.md) · [MemberRef](resident.zh.md)

Source: [`packages/experimental/org/src/types.ts`](../../packages/experimental/org/src/types.ts)
<!-- END GENERATED cordis-surface -->
