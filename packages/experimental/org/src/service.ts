/**
 * Provider of `ctx.org`. Each record kind is stored in its own domain.
 * @module @moonweaveai/orsus-experimental-org/service
 */

import { isDeepStrictEqual } from 'node:util'
import type { Domain, DomainTransaction } from '@moonweaveai/orsus-storage-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import {
  checkedMember, checkedRound, escalationSender, needsEscalation, objectionStatus,
} from './decisions.ts'
import {
  OrgAssignmentInvalid, OrgCircleChangeRefused, OrgCircleNotFound, OrgClosed, OrgCoordinatorMismatch, OrgCoordinatorUnassigned,
  OrgDecisionNotFound, OrgDecisionNotOpen, OrgEscalationUndelivered, OrgInvalid, OrgObjectionsOutstanding,
  OrgRoleExists, OrgRoleNotFound,
} from './errors.ts'
import { assignmentKey } from './schema.ts'
import type { assignmentDomainSpec, circleDomainSpec, decisionRecordDomainSpec, roleDomainSpec } from './schema.ts'
import { CircleId, DecisionRecordId, RoleId } from './types.ts'
import type {
  Assignment, Circle, CircleHistoryEntry, CirclePatch, CircleWriteOptions, DecisionEntry, DecisionRecord, DecisionResolution,
  DecisionRoundKind, MemberRef,
  NewCircle, NewDecision, NewRole, OrgChange, OrgChangeListener, OrgInbox, OrgService, Role,
} from './types.ts'

/** Domains the registry holds open. The caller closes them after {@link OrgRegistry.close}. */
export interface OrgDomains {
  readonly circle: Domain<typeof circleDomainSpec>
  readonly role: Domain<typeof roleDomainSpec>
  readonly assignment: Domain<typeof assignmentDomainSpec>
  readonly decision: Domain<typeof decisionRecordDomainSpec>
}

/** Clock, id source, inbox, and owner used by one registry. */
export interface OrgRegistryOptions {
  /** Time source for assignment and round timestamps. */
  readonly clock: Clock
  /** Mints the raw text of a new id. Blank text is rejected. */
  readonly ids: () => string
  /** Inbox that receives an escalated decision. */
  readonly inbox: OrgInbox
  /** Human principal who receives an escalated decision. */
  readonly ownerPrincipal: string
  /** Optional active Space id reader used to isolate circles and roles per Space. */
  readonly activeSpaceId?: () => string | undefined
  /** Optional sink receiving errors thrown or rejected by change listeners. */
  readonly onListenerError?: (error: unknown, change: OrgChange) => void
}

/** Stores circles, roles, assignments, and decisions, and escalates through the inbox. */
export class OrgRegistry implements OrgService {
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false
  private readonly listeners = new Set<OrgChangeListener>()

  /**
   * @param domains - open circle, role, assignment, and decision domains.
   * @param options - clock, id source, inbox, and owner principal.
   */
  constructor(
    private readonly domains: OrgDomains,
    private readonly options: OrgRegistryOptions,
  ) {}

  /** @inheritDoc */
  onChange(listener: OrgChangeListener): () => void {
    this.assertOpen()
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @inheritDoc */
  isOwner(principal: string): boolean {
    this.assertOpen()
    return principal === this.options.ownerPrincipal
  }

  /** @inheritDoc */
  createCircle(input: NewCircle, authorize?: () => void, options?: CircleWriteOptions): Promise<Circle> {
    return this.serial(async () => {
      const name = requiredText(input.name, 'name')
      const purpose = requiredText(input.purpose, 'purpose')
      const domains = labels(input.domains, 'domains')
      const coordinatorRole = this.mint(RoleId)
      const parent = input.parent
      const spaceId = input.spaceId ?? this.currentSpaceScope()
      const stored = await this.domains.circle.transaction((tx) => {
        authorize?.()
        if (parent !== undefined) {
          const parentCircle = this.requireActiveCircle(parent)
          if (spaceId !== undefined && !this.matchesSpaceScope(parentCircle.spaceId, spaceId)) {
            throw new OrgInvalid('parent circle belongs to a different space')
          }
        }
        const id = this.mint(CircleId)
        const circle = {
          id, ...spaceId === undefined ? {} : { spaceId }, name, purpose, domains, coordinatorRole, revision: 1,
          ...parent === undefined ? {} : { parent },
        } satisfies Circle
        tx.table('records').put(id, circle)
        this.recordCircle(tx, 'created', circle, options?.actorId)
        return circle
      })
      const snapshot = structuredClone(stored)
      this.notify({ kind: 'circle-created', circle: snapshot })
      return snapshot
    })
  }

  /** @inheritDoc */
  updateCircle(id: CircleId, patch: CirclePatch, authorize?: () => void, options?: CircleWriteOptions): Promise<Circle> {
    const edits = structuredClone(patch)
    return this.changeCircle(id, 'updated', options, authorize, circle => this.editCircle(circle, edits))
  }

  /** @inheritDoc */
  setCircleArchived(id: CircleId, archived: boolean, options: CircleWriteOptions, authorize?: () => void): Promise<Circle> {
    return this.changeCircle(id, archived ? 'archived' : 'restored', options, authorize, (circle, tx) => {
      if ((circle.archivedAt !== undefined) === archived) return circle
      if (archived) {
        if ([...tx.table('records').entries()].some(([, child]) => child.parent === id && child.archivedAt === undefined)) {
          throw new OrgCircleChangeRefused('active-children')
        }
        const roles = new Set(this.roles(id, false, circle.spaceId).map(role => role.id))
        if ([...this.domains.assignment.table('records').entries()].some(([, row]) => roles.has(row.roleId) && row.until === undefined)) {
          throw new OrgCircleChangeRefused('held-roles')
        }
        if ([...this.domains.decision.table('records').entries()].some(([, decision]) =>
          decision.outcome === 'open' && decision.circleIds.includes(id))) throw new OrgCircleChangeRefused('open-decisions')
        return { ...circle, archivedAt: this.now() }
      }
      if (circle.parent !== undefined && this.circle(circle.parent, false, circle.spaceId) === undefined) throw new OrgCircleChangeRefused('parent-unavailable')
      const { archivedAt: _archivedAt, ...active } = circle
      return active
    })
  }

  /** @inheritDoc */
  restoreCircleRevision(id: CircleId, revision: number, options: CircleWriteOptions, authorize?: () => void): Promise<Circle> {
    return this.changeCircle(id, 'restored-revision', options, authorize, (circle, tx) => {
      const history = tx.table('history')
      const version = history.get(circleHistoryKey(id, revision))?.after ?? history.get(circleHistoryKey(id, revision + 1))?.before
      if (version === undefined) throw new OrgCircleChangeRefused('revision-not-found')
      return this.editCircle(circle, {
        name: version.name, purpose: version.purpose, domains: version.domains, parent: version.parent ?? null,
      })
    })
  }

  /** @inheritDoc */
  circleHistory(id: CircleId, limit: number, beforeRevision?: number): readonly CircleHistoryEntry[] {
    this.assertOpen()
    if (this.circle(id, true) === undefined) throw new OrgCircleNotFound(id)
    const entries = [...this.domains.circle.table('history').entries()]
      .flatMap(([, entry]) => entry.after.id === id && (beforeRevision === undefined || entry.revision < beforeRevision) ? [entry] : [])
      .sort((left, right) => right.revision - left.revision)
    return structuredClone(entries.slice(0, limit))
  }

  /** @inheritDoc */
  circle(id: CircleId, includeArchived = false, spaceId?: string): Circle | undefined {
    this.assertOpen()
    const found = this.domains.circle.table('records').get(id)
    if (found === undefined || (!includeArchived && found.archivedAt !== undefined)) return undefined
    if (!this.matchesSpaceScope(found.spaceId, this.currentSpaceScope(spaceId))) return undefined
    return structuredClone(found)
  }

  /** @inheritDoc */
  circles(includeArchived = false, spaceId?: string): readonly Circle[] {
    this.assertOpen()
    const scope = this.currentSpaceScope(spaceId)
    return [...this.domains.circle.table('records').entries()]
      .flatMap(([, row]) => (includeArchived || row.archivedAt === undefined) && this.matchesSpaceScope(row.spaceId, scope)
        ? [structuredClone(row)] : [])
  }

  /** @inheritDoc */
  createRole(input: NewRole, authorize?: () => void): Promise<Role> {
    return this.serial(async () => {
      const parentCircle = this.requireActiveCircle(input.circleId)
      const name = requiredText(input.name, 'name')
      const purpose = requiredText(input.purpose, 'purpose')
      const accountabilities = labels(input.accountabilities, 'accountabilities')
      if (input.templateRef !== undefined && input.templateRef.trim().length === 0) {
        throw new OrgInvalid('templateRef is blank')
      }
      const id = input.id ?? this.mint(RoleId)
      const stored = await this.domains.role.transaction((tx) => {
        authorize?.()
        if (tx.table('records').get(id) !== undefined) throw new OrgRoleExists(id)
        const role: Role = {
          id,
          circleId: input.circleId,
          ...parentCircle.spaceId === undefined ? {} : { spaceId: parentCircle.spaceId },
          name,
          purpose,
          accountabilities,
          ...input.templateRef === undefined ? {} : { templateRef: input.templateRef },
        }
        tx.table('records').put(id, role)
        return role
      })
      const snapshot = structuredClone(stored)
      this.notify({ kind: 'role-created', role: snapshot })
      return snapshot
    })
  }

  /** @inheritDoc */
  updateRole(id: RoleId, patch: Pick<Role, 'name' | 'purpose' | 'accountabilities'>, authorize?: () => void): Promise<Role> {
    return this.serial(async () => {
      const stored = await this.domains.role.transaction((tx) => {
        authorize?.()
        const roles = tx.table('records')
        const existing = roles.get(id)
        if (existing === undefined || existing.deletedAt !== undefined) throw new OrgRoleNotFound(id)
        this.requireActiveCircle(existing.circleId)
        const updated = { ...existing, name: requiredText(patch.name, 'name'), purpose: requiredText(patch.purpose, 'purpose'),
          accountabilities: labels(patch.accountabilities, 'accountabilities') }
        roles.put(id, updated)
        return updated
      })
      const snapshot = structuredClone(stored)
      this.notify({ kind: 'role-updated', role: snapshot })
      return snapshot
    })
  }

  /** @inheritDoc */
  deleteRole(id: RoleId, authorize?: () => void): Promise<Role> {
    return this.changeRole(id, authorize, 'role-deleted', (role) => {
      if (this.circle(role.circleId, true, role.spaceId)?.coordinatorRole === id) throw new OrgInvalid('the coordinator role cannot be deleted')
      for (const [, row] of this.domains.assignment.table('records').entries()) {
        if (row.roleId === id && row.until === undefined) throw new OrgAssignmentInvalid('the role is held')
      }
      return { ...role, deletedAt: this.now() }
    })
  }

  /** @inheritDoc */
  restoreRole(id: RoleId, authorize?: () => void): Promise<Role> {
    return this.changeRole(id, authorize, 'role-restored', (role) => {
      this.requireActiveCircle(role.circleId)
      const { deletedAt: _deletedAt, ...live } = role
      return live
    }, true)
  }

  /** @inheritDoc */
  moveRole(id: RoleId, circleId: CircleId, authorize?: () => void): Promise<Role> {
    return this.changeRole(id, authorize, 'role-moved', (role) => {
      if (this.circle(role.circleId, true, role.spaceId)?.coordinatorRole === id) throw new OrgInvalid('the coordinator role cannot move')
      const destination = this.requireActiveCircle(circleId)
      const sourceSpaceId = role.spaceId ?? this.domains.circle.table('records').get(role.circleId)?.spaceId
      if (sourceSpaceId !== undefined && destination.spaceId !== undefined && sourceSpaceId !== destination.spaceId) {
        throw new OrgInvalid('role cannot move across spaces')
      }
      const { spaceId: _previousSpaceId, ...rest } = role
      return { ...rest, circleId, ...destination.spaceId === undefined ? {} : { spaceId: destination.spaceId } }
    })
  }

  /** @inheritDoc */
  role(id: RoleId, includeDeleted = false, spaceId?: string): Role | undefined {
    this.assertOpen()
    const found = this.domains.role.table('records').get(id)
    if (found === undefined || (!includeDeleted && found.deletedAt !== undefined)) return undefined
    const roleSpaceId = found.spaceId ?? this.domains.circle.table('records').get(found.circleId)?.spaceId
    if (!this.matchesSpaceScope(roleSpaceId, this.currentSpaceScope(spaceId))) return undefined
    return structuredClone(found)
  }

  /** @inheritDoc */
  roles(circleId: CircleId, includeDeleted = false, spaceId?: string): readonly Role[] {
    this.assertOpen()
    const circle = this.domains.circle.table('records').get(circleId)
    if (circle === undefined || !this.matchesSpaceScope(circle.spaceId, this.currentSpaceScope(spaceId))) {
      throw new OrgCircleNotFound(circleId)
    }
    return [...this.domains.role.table('records').entries()]
      .filter(([, row]) => row.circleId === circleId && (includeDeleted || row.deletedAt === undefined))
      .map(([, row]) => structuredClone(row))
  }

  /** @inheritDoc */
  assign(roleId: RoleId, member: MemberRef, authorize?: () => void): Promise<Assignment> {
    return this.serial(async () => {
      this.requireActiveCircle(this.requireRole(roleId).circleId)
      const storedMember = checkedMember(member)
      const since = this.now()
      const stored = await this.domains.assignment.transaction((tx) => {
        authorize?.()
        const table = tx.table('records')
        for (const [key, row] of table.entries()) {
          if (row.roleId !== roleId || row.until !== undefined) continue
          if (row.since >= since) throw new OrgAssignmentInvalid('the clock has not moved past the open assignment')
          table.put(key, { ...row, until: since })
        }
        const next: Assignment = { roleId, member: storedMember, since }
        table.put(assignmentKey(roleId, since), next)
        return next
      })
      const snapshot = structuredClone(stored)
      this.notify({ kind: 'assignment-opened', assignment: snapshot })
      return snapshot
    })
  }

  /** @inheritDoc */
  handoffAssignment(expected: Assignment, member: MemberRef, authorize?: () => void): Promise<Assignment> {
    const input = structuredClone(expected)
    const successor = checkedMember(member)
    return this.serial(async () => {
      const role = this.requireRole(input.roleId)
      const outcome = await this.domains.assignment.transaction((tx) => {
        authorize?.()
        const table = tx.table('records')
        const memberKey = (value: MemberRef): readonly string[] => value.kind === 'human'
          ? ['human', value.principal] : ['agent', value.resident]
        const key = JSON.stringify([input.roleId, input.since, memberKey(input.member), memberKey(successor)])
        const receipts = tx.table('handoff_receipts')
        const receipt = receipts.get(key)
        if (receipt !== undefined) {
          if (!isDeepStrictEqual(receipt.expected, input)) throw new OrgAssignmentInvalid('the handoff receipt differs from the request')
          return { replayed: true as const, result: receipt.result }
        }
        this.requireActiveCircle(role.circleId)
        const original = table.get(assignmentKey(input.roleId, input.since))
        const current = [...table.entries()].map(([, row]) => row)
          .find(row => row.roleId === input.roleId && row.until === undefined)
        if (input.until !== undefined || original === undefined || current === undefined
          || !isDeepStrictEqual(original.member, input.member)) {
          throw new OrgAssignmentInvalid('the expected open assignment is stale')
        }
        if (!isDeepStrictEqual(original, input) || !isDeepStrictEqual(current, input)) {
          throw new OrgAssignmentInvalid('the expected open assignment is stale')
        }
        const since = this.now()
        if (since <= input.since) throw new OrgAssignmentInvalid('the clock has not moved past the open assignment')
        const previous: Assignment = { ...original, until: since }
        const next: Assignment = { roleId: input.roleId, member: successor, since }
        table.put(assignmentKey(input.roleId, input.since), previous)
        table.put(assignmentKey(input.roleId, since), next)
        receipts.put(key, { expected: input, successor, result: next })
        return { replayed: false as const, previous, result: next }
      })
      const snapshot = structuredClone(outcome.result)
      if (!outcome.replayed) {
        this.notify({ kind: 'assignment-handed-off', previous: structuredClone(outcome.previous), assignment: snapshot })
      }
      return snapshot
    })
  }

  /** @inheritDoc */
  assignVacant(roleId: RoleId, member: MemberRef): Promise<Assignment> {
    return this.serial(async () => {
      this.requireActiveCircle(this.requireRole(roleId).circleId)
      const storedMember = checkedMember(member)
      const stored = await this.domains.assignment.transaction((tx) => {
        const table = tx.table('records')
        for (const [, row] of table.entries()) {
          if (row.roleId === roleId && row.until === undefined) throw new OrgAssignmentInvalid('the role is occupied')
        }
        const next: Assignment = { roleId, member: storedMember, since: this.now() }
        table.put(assignmentKey(roleId, next.since), next)
        return next
      })
      const snapshot = structuredClone(stored)
      this.notify({ kind: 'assignment-opened', assignment: snapshot })
      return snapshot
    })
  }

  /** @inheritDoc */
  endAssignment(roleId: RoleId, authorize?: () => void): Promise<Assignment> {
    return this.serial(async () => {
      this.requireRole(roleId)
      const until = this.now()
      const stored = await this.domains.assignment.transaction((tx) => {
        authorize?.()
        const table = tx.table('records')
        let found: Assignment | undefined
        for (const [key, row] of table.entries()) {
          if (row.roleId !== roleId || row.until !== undefined) continue
          if (row.since >= until) throw new OrgAssignmentInvalid('the clock has not moved past the open assignment')
          const next: Assignment = { ...row, until }
          table.put(key, next)
          found = next
        }
        if (found === undefined) throw new OrgAssignmentInvalid('the role has no open assignment')
        return found
      })
      const snapshot = structuredClone(stored)
      this.notify({ kind: 'assignment-ended', assignment: snapshot })
      return snapshot
    })
  }

  /** @inheritDoc */
  assignments(roleId: RoleId): readonly Assignment[] {
    this.assertOpen()
    this.requireRole(roleId, true)
    return [...this.domains.assignment.table('records').entries()]
      .filter(([, row]) => row.roleId === roleId)
      .map(([, row]) => structuredClone(row))
  }

  /** @inheritDoc */
  coordinatorOf(circleId: CircleId): MemberRef {
    this.assertOpen()
    const circle = this.requireActiveCircle(circleId)
    const role = this.domains.role.table('records').get(circle.coordinatorRole)
    if (role === undefined) throw new OrgRoleNotFound(circle.coordinatorRole)
    if (role.circleId !== circleId) throw new OrgCoordinatorMismatch(circleId, role.id)
    const open = this.openAssignment(circle.coordinatorRole)
    if (open === undefined) throw new OrgCoordinatorUnassigned(circleId)
    return structuredClone(open.member)
  }

  /** @inheritDoc */
  openDecision(input: NewDecision): Promise<DecisionRecord> {
    return this.serial(async () => {
      const proposal = requiredText(input.proposal, 'proposal')
      if (input.circleIds.length === 0) throw new OrgInvalid('a decision needs a circle')
      const seen = new Set<string>()
      for (const circleId of input.circleIds) {
        if (seen.has(circleId)) throw new OrgInvalid('a decision repeats a circle')
        seen.add(circleId)
        this.requireActiveCircle(circleId)
      }
      const stored = await this.domains.decision.transaction((tx) => {
        const id = this.mint(DecisionRecordId)
        const record: DecisionRecord = {
          id, circleIds: [...input.circleIds], proposal, rounds: [], outcome: 'open',
        }
        tx.table('records').put(id, record)
        return record
      })
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  addRound(id: DecisionRecordId, kind: DecisionRoundKind, entries: readonly DecisionEntry[]): Promise<DecisionRecord> {
    return this.serial(async () => {
      const current = this.requireOpen(id)
      if (needsEscalation(current.rounds)) return this.deliver(current)
      const round = checkedRound(kind, entries, this.now())
      const appended = await this.domains.decision.transaction((tx) => {
        const record: DecisionRecord = { ...current, rounds: [...current.rounds, round] }
        tx.table('records').put(id, record)
        return record
      })
      if (needsEscalation(appended.rounds)) return this.deliver(appended)
      return structuredClone(appended)
    })
  }

  /** @inheritDoc */
  resolve(id: DecisionRecordId, outcome: DecisionResolution): Promise<DecisionRecord> {
    return this.serial(async () => {
      const current = this.requireOpen(id)
      const unresolved = objectionStatus(current.rounds).unresolved
      switch (outcome) {
        case 'accepted':
          if (unresolved !== 0) throw new OrgObjectionsOutstanding(id, unresolved)
          break
        case 'rejected':
          if (unresolved >= 2) throw new OrgObjectionsOutstanding(id, unresolved)
          break
        default:
          assertNever(outcome, 'decision resolution')
      }
      const stored: DecisionRecord = { ...current, outcome }
      await this.domains.decision.transaction((tx) => {
        tx.table('records').put(id, stored)
      })
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  decision(id: DecisionRecordId): DecisionRecord | undefined {
    this.assertOpen()
    const found = this.domains.decision.table('records').get(id)
    return found === undefined ? undefined : structuredClone(found)
  }

  /** Stop new reads and writes, then wait for a write already in progress. */
  async close(): Promise<void> {
    this.closed = true
    this.listeners.clear()
    await this.tail
  }

  private changeCircle(
    id: CircleId,
    action: CircleHistoryEntry['action'],
    options: CircleWriteOptions | undefined,
    authorize: (() => void) | undefined,
    change: (circle: Circle, tx: DomainTransaction<typeof circleDomainSpec>) => Circle,
  ): Promise<Circle> {
    return this.serial(async () => {
      const outcome = await this.domains.circle.transaction((tx) => {
        authorize?.()
        const table = tx.table('records')
        const current = table.get(id)
        if (current === undefined) throw new OrgCircleNotFound(id)
        const revision = current.revision ?? 1
        if (options?.expectedRevision !== undefined && options.expectedRevision !== revision) throw new OrgCircleChangeRefused('stale')
        const updated = change(current, tx)
        if (isDeepStrictEqual(updated, current)) return { changed: false as const, circle: current }
        const next = { ...updated, revision: revision + 1 }
        table.put(id, next)
        this.recordCircle(tx, action, next, options?.actorId, { ...current, revision })
        return { changed: true as const, circle: next }
      })
      const snapshot = structuredClone(outcome.circle)
      if (outcome.changed) {
        this.notify({ kind: circleEventKind(action), circle: snapshot })
      }
      return snapshot
    })
  }

  private editCircle(circle: Circle, patch: CirclePatch): Circle {
    if (circle.archivedAt !== undefined) throw new OrgCircleChangeRefused('archived')
    const parent = patch.parent === undefined ? circle.parent : patch.parent ?? undefined
    if (parent !== undefined) {
      let cursor: CircleId | undefined = parent
      while (cursor !== undefined) {
        if (cursor === circle.id) throw new OrgInvalid('circle parent cycle detected')
        cursor = this.requireActiveCircle(cursor).parent
      }
    }
    const { parent: _parent, ...current } = circle
    return {
      ...current,
      name: patch.name === undefined ? circle.name : requiredText(patch.name, 'name'),
      purpose: patch.purpose === undefined ? circle.purpose : requiredText(patch.purpose, 'purpose'),
      domains: patch.domains === undefined ? circle.domains : labels(patch.domains, 'domains'),
      ...(parent === undefined ? {} : { parent }),
    }
  }

  private recordCircle(
    tx: DomainTransaction<typeof circleDomainSpec>,
    action: CircleHistoryEntry['action'],
    after: Circle & { readonly revision: number },
    actorId?: string,
    before?: Circle,
  ): void {
    tx.table('history').put(circleHistoryKey(after.id, after.revision), { revision: after.revision, action, at: this.now(),
      ...(actorId === undefined ? {} : { actorId }), ...(before === undefined ? {} : { before }), after })
  }

  private async deliver(record: DecisionRecord): Promise<DecisionRecord> {
    const sender = escalationSender(record.rounds)
    const owner: MemberRef = { kind: 'human', principal: this.options.ownerPrincipal }
    try {
      await this.options.inbox.post({
        kind: 'proposal',
        to: [this.options.ownerPrincipal],
        from: sender,
        title: 'Integrative decision',
        body: escalationBody(record),
        basis: { trigger: `org-decision:${record.id}` },
        section: 'decisions',
      })
    } catch (error) {
      throw new OrgEscalationUndelivered(record.id, error)
    }
    const stored: DecisionRecord = { ...record, outcome: 'escalated', escalatedTo: owner }
    await this.domains.decision.transaction((tx) => {
      tx.table('records').put(record.id, stored)
    })
    return structuredClone(stored)
  }

  private requireActiveCircle(id: CircleId): Circle {
    const circle = this.domains.circle.table('records').get(id)
    if (circle === undefined) throw new OrgCircleNotFound(id)
    if (circle.archivedAt !== undefined) throw new OrgCircleChangeRefused('parent-unavailable')
    return circle
  }

  private requireRole(roleId: RoleId, includeDeleted = false): Role {
    const role = this.domains.role.table('records').get(roleId)
    if (role === undefined || (!includeDeleted && role.deletedAt !== undefined)) throw new OrgRoleNotFound(roleId)
    return role
  }

  private changeRole(
    id: RoleId,
    authorize: (() => void) | undefined,
    eventKind: 'role-deleted' | 'role-restored' | 'role-moved',
    change: (role: Role) => Role,
    deleted = false,
  ): Promise<Role> {
    return this.serial(async () => {
      const stored = await this.domains.role.transaction((tx) => {
        authorize?.()
        const storedRole = this.requireRole(id, deleted)
        if ((storedRole.deletedAt !== undefined) !== deleted) throw new OrgRoleNotFound(id)
        const next = change(storedRole)
        tx.table('records').put(id, next)
        return next
      })
      const snapshot = structuredClone(stored)
      this.notify({ kind: eventKind, role: snapshot })
      return snapshot
    })
  }

  private notify(change: OrgChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change)
      } catch (error: unknown) {
        this.options.onListenerError?.(error, change)
      }
    }
  }

  private requireOpen(id: DecisionRecordId): DecisionRecord {
    const record = this.domains.decision.table('records').get(id)
    if (record === undefined) throw new OrgDecisionNotFound(id)
    if (record.outcome !== 'open') throw new OrgDecisionNotOpen(id, record.outcome)
    return record
  }

  private openAssignment(roleId: RoleId): Assignment | undefined {
    for (const [, row] of this.domains.assignment.table('records').entries()) {
      if (row.roleId === roleId && row.until === undefined) return row
    }
    return undefined
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }

  private mint<T extends string>(brand: (value: string) => T): T {
    const value = this.options.ids()
    if (value.trim().length === 0) throw new OrgInvalid('the id source returned a blank id')
    return brand(value)
  }

  private currentSpaceScope(explicit?: string): string | undefined {
    return explicit ?? this.options.activeSpaceId?.()
  }

  private matchesSpaceScope(recordSpaceId: string | undefined, scope: string | undefined): boolean {
    if (scope === undefined) return true
    return recordSpaceId === scope
  }

  private assertOpen(): void {
    if (this.closed) throw new OrgClosed()
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new OrgClosed())
    const run = this.tail.then(work)
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }
}

function circleHistoryKey(id: CircleId, revision: number): string {
  return JSON.stringify([id, revision])
}

function circleEventKind(action: CircleHistoryEntry['action']): Extract<OrgChange, { readonly circle: Circle }>['kind'] {
  switch (action) {
    case 'created': return 'circle-created'
    case 'updated': return 'circle-updated'
    case 'archived': return 'circle-archived'
    case 'restored': return 'circle-restored'
    case 'restored-revision': return 'circle-restored-revision'
    default: assertNever(action, 'circle history action')
  }
}

function escalationBody(record: DecisionRecord): string {
  const lines = [`Decision ${record.id}`, `Proposal: ${record.proposal}`, 'Unresolved objections:']
  for (const round of record.rounds) {
    if (round.kind !== 'object') continue
    for (const entry of round.entries) {
      if (entry.resolved === true) continue
      lines.push(`- ${entry.text}`)
    }
  }
  return lines.join('\n')
}

function requiredText(value: string, field: string): string {
  if (value.trim().length === 0) throw new OrgInvalid(`${field} is blank`)
  return value
}

function labels(values: readonly string[], field: string): readonly string[] {
  const seen = new Set<string>()
  for (const value of values) {
    if (value.trim().length === 0) throw new OrgInvalid(`${field} contains a blank entry`)
    if (seen.has(value)) throw new OrgInvalid(`${field} repeats an entry`)
    seen.add(value)
  }
  return [...values]
}
