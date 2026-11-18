/**
 * Provider of `ctx.org`. Each record kind is stored in its own domain.
 * @module @moonweaveai/dsh-experimental-org/service
 */

import { isDeepStrictEqual } from 'node:util'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { assertNever } from '@moonweaveai/dsh-util-values'
import {
  checkedMember, checkedRound, escalationSender, needsEscalation, objectionStatus,
} from './decisions.ts'
import {
  OrgAssignmentInvalid, OrgCircleNotFound, OrgClosed, OrgCoordinatorMismatch, OrgCoordinatorUnassigned,
  OrgDecisionNotFound, OrgDecisionNotOpen, OrgEscalationUndelivered, OrgInvalid, OrgObjectionsOutstanding,
  OrgRoleExists, OrgRoleNotFound,
} from './errors.ts'
import { assignmentKey } from './schema.ts'
import type { assignmentDomainSpec, circleDomainSpec, decisionRecordDomainSpec, roleDomainSpec } from './schema.ts'
import { CircleId, DecisionRecordId, RoleId } from './types.ts'
import type {
  Assignment, Circle, DecisionEntry, DecisionRecord, DecisionResolution, DecisionRoundKind, MemberRef,
  NewCircle, NewDecision, NewRole, OrgInbox, OrgService, Role,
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
}

/** Stores circles, roles, assignments, and decisions, and escalates through the inbox. */
export class OrgRegistry implements OrgService {
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false

  /**
   * @param domains - open circle, role, assignment, and decision domains.
   * @param options - clock, id source, inbox, and owner principal.
   */
  constructor(
    private readonly domains: OrgDomains,
    private readonly options: OrgRegistryOptions,
  ) {}

  /** @inheritDoc */
  isOwner(principal: string): boolean {
    this.assertOpen()
    return principal === this.options.ownerPrincipal
  }

  /** @inheritDoc */
  createCircle(input: NewCircle, authorize?: () => void): Promise<Circle> {
    return this.serial(async () => {
      const name = requiredText(input.name, 'name')
      const purpose = requiredText(input.purpose, 'purpose')
      const domains = labels(input.domains, 'domains')
      const coordinatorRole = this.mint(RoleId)
      const parent = input.parent
      const stored = await this.domains.circle.transaction((tx) => {
        authorize?.()
        if (parent !== undefined && tx.table('records').get(parent) === undefined) throw new OrgCircleNotFound(parent)
        const id = this.mint(CircleId)
        const circle: Circle = {
          id, name, purpose, domains, coordinatorRole, ...parent === undefined ? {} : { parent },
        }
        tx.table('records').put(id, circle)
        return circle
      })
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  circle(id: CircleId): Circle | undefined {
    this.assertOpen()
    const found = this.domains.circle.table('records').get(id)
    return found === undefined ? undefined : structuredClone(found)
  }

  /** @inheritDoc */
  circles(): readonly Circle[] {
    this.assertOpen()
    return [...this.domains.circle.table('records').entries()].map(([, row]) => structuredClone(row))
  }

  /** @inheritDoc */
  createRole(input: NewRole): Promise<Role> {
    return this.serial(async () => {
      if (this.domains.circle.table('records').get(input.circleId) === undefined) {
        throw new OrgCircleNotFound(input.circleId)
      }
      const name = requiredText(input.name, 'name')
      const purpose = requiredText(input.purpose, 'purpose')
      const accountabilities = labels(input.accountabilities, 'accountabilities')
      if (input.templateRef !== undefined && input.templateRef.trim().length === 0) {
        throw new OrgInvalid('templateRef is blank')
      }
      const id = input.id ?? this.mint(RoleId)
      const stored = await this.domains.role.transaction((tx) => {
        if (tx.table('records').get(id) !== undefined) throw new OrgRoleExists(id)
        const role: Role = {
          id,
          circleId: input.circleId,
          name,
          purpose,
          accountabilities,
          ...input.templateRef === undefined ? {} : { templateRef: input.templateRef },
        }
        tx.table('records').put(id, role)
        return role
      })
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  role(id: RoleId): Role | undefined {
    this.assertOpen()
    const found = this.domains.role.table('records').get(id)
    return found === undefined ? undefined : structuredClone(found)
  }

  /** @inheritDoc */
  roles(circleId: CircleId): readonly Role[] {
    this.assertOpen()
    if (this.domains.circle.table('records').get(circleId) === undefined) throw new OrgCircleNotFound(circleId)
    return [...this.domains.role.table('records').entries()]
      .filter(([, row]) => row.circleId === circleId)
      .map(([, row]) => structuredClone(row))
  }

  /** @inheritDoc */
  assign(roleId: RoleId, member: MemberRef): Promise<Assignment> {
    return this.serial(async () => {
      this.requireRole(roleId)
      const storedMember = checkedMember(member)
      const since = this.now()
      const stored = await this.domains.assignment.transaction((tx) => {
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
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  handoffAssignment(expected: Assignment, member: MemberRef): Promise<Assignment> {
    const input = structuredClone(expected)
    const successor = checkedMember(member)
    return this.serial(async () => {
      this.requireRole(input.roleId)
      const result = await this.domains.assignment.transaction((tx) => {
        const table = tx.table('records')
        const memberKey = (value: MemberRef): readonly string[] => value.kind === 'human'
          ? ['human', value.principal] : ['agent', value.resident]
        const key = JSON.stringify([input.roleId, input.since, memberKey(input.member), memberKey(successor)])
        const receipts = tx.table('handoff_receipts')
        const receipt = receipts.get(key)
        if (receipt !== undefined) {
          if (!isDeepStrictEqual(receipt.expected, input)) throw new OrgAssignmentInvalid('the handoff receipt differs from the request')
          return receipt.result
        }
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
        const next: Assignment = { roleId: input.roleId, member: successor, since }
        table.put(assignmentKey(input.roleId, input.since), { ...original, until: since })
        table.put(assignmentKey(input.roleId, since), next)
        receipts.put(key, { expected: input, successor, result: next })
        return next
      })
      return structuredClone(result)
    })
  }

  /** @inheritDoc */
  assignVacant(roleId: RoleId, member: MemberRef): Promise<Assignment> {
    return this.serial(async () => {
      this.requireRole(roleId)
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
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  endAssignment(roleId: RoleId): Promise<Assignment> {
    return this.serial(async () => {
      this.requireRole(roleId)
      const until = this.now()
      const stored = await this.domains.assignment.transaction((tx) => {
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
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  assignments(roleId: RoleId): readonly Assignment[] {
    this.assertOpen()
    this.requireRole(roleId)
    return [...this.domains.assignment.table('records').entries()]
      .filter(([, row]) => row.roleId === roleId)
      .map(([, row]) => structuredClone(row))
  }

  /** @inheritDoc */
  coordinatorOf(circleId: CircleId): MemberRef {
    this.assertOpen()
    const circle = this.domains.circle.table('records').get(circleId)
    if (circle === undefined) throw new OrgCircleNotFound(circleId)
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
        if (this.domains.circle.table('records').get(circleId) === undefined) throw new OrgCircleNotFound(circleId)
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
    await this.tail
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

  private requireRole(roleId: RoleId): void {
    if (this.domains.role.table('records').get(roleId) === undefined) throw new OrgRoleNotFound(roleId)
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
