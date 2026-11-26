/** Host implementation of offboarding over the owning Resident, Space, bus, memory and inbox services. */
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { FiberState, type Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import { assertNever } from '@moonweaveai/dsh-util-values'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { SessionHeader, SessionId } from '@moonweaveai/dsh-session'
import type { SessionPersistence } from '@moonweaveai/dsh-session-persistence'
import type SpaceRegistry from '@moonweaveai/dsh-space'
import { SpaceStateError, pageMutationRevision } from '@moonweaveai/dsh-space'
import type { DutyService } from '@moonweaveai/dsh-experimental-duty'
import type { MemoryService, MemoryFact } from '@moonweaveai/dsh-experimental-memory'
import type { AgentBusService, ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import type { HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox'
import type { OrgService } from '@moonweaveai/dsh-experimental-org'
import { CommitmentLedger, commitmentDomainSpec, commitmentRecordSchema,
  type OffboardingFenceOwner, type ResidentControlService, type ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { ScopeGrant } from '@moonweaveai/dsh-experimental-resident/types'
import { z } from 'zod'
import schema from '@moonweaveai/schemastery'
import { installCredentialAccess } from './credential-access.ts'
import { credentialGrantDomainSpec, ResidentCredentialGrantLedger, type ResidentCredentialGrants } from './credential-grants.ts'
import { WorkforceAdmission } from './admission.ts'
import { OffboardingSeatHandoffs } from './offboarding-handoffs.ts'
import { OffboardingFailed, type OffboardingHost, type OffboardingWork,
  type OffboardingWorkId, type OffboardingWorkRevision } from './offboarding.ts'
import type { ApprovalRef, CircleId, MemberRef, ResidentId, WorkforceRecord, WorkforceService } from './types.ts'

/** Read-only JSONL path resolution and writer flush supplied by the installed persistence backend. */
export interface OffboardingLogStore {
  /** @returns all stored headers, including detached descendants. */
  list(): Promise<readonly { readonly header: SessionHeader }[]>

  /**
   * Resolve a committed log without opening or migrating its Session.
   * @param id - stored Session identity.
   * @returns the current canonical log path, or undefined when no log is materialized.
   */
  resolveCurrentLog(id: SessionId): Promise<string | undefined>
  /** Drain all pending persistence writes before recording immutable generation digests. */
  flush(): Promise<void>
}

/** Circle-specific principals and private draft destination, resolved by the trusted Host composition. */
export interface OffboardingCircleDestination {
  readonly actor: string
  readonly librarian: string
  readonly spaceId: string
  readonly draftParentId?: string
  readonly handoffThread: ThreadId | ((from: ResidentId, to: MemberRef) => Promise<ThreadId>)
  /** Explicitly approved successor; omitted selects the circle's current coordinator. */
  readonly successor?: MemberRef | (() => MemberRef)
}

/** Explicit new grants, supplied only after the current rehire approval has been verified. */
export interface OffboardingFreshGrants {
  readonly scopes: readonly ScopeGrant[]
  readonly memberships: readonly { readonly spaceId: string; readonly role: 'member' | 'guest' | 'admin' }[]
  readonly bus: boolean
  readonly pages: readonly { readonly pageId: string; readonly level: 'view' | 'edit' }[]
  /** Credential names covered by the new approval. Values are names, not secrets. */
  readonly credentials: readonly string[]
}

/** Deployment configuration for paginated knowledge export. */
export interface OffboardingHostConfig {
  /** Positive safe integer controlling facts read from memory per page. */
  readonly factPageSize: number
}

/** Loader validation for the Host adapter's deployment configuration. */
export const OffboardingHostConfig: schema<OffboardingHostConfig> = schema.object({
  factPageSize: schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).required(),
})

/** Owning services and deployment identities; no cleanup operation may be omitted. */
export interface OffboardingHostServices extends OffboardingHostConfig {
  readonly workforce: Pick<WorkforceService, 'record' | 'records' | 'assembling'>
  /** Workforce eligibility, asked before an agent receives handed-off work. */
  readonly admission: Pick<WorkforceAdmission, 'refusal'>
  readonly duties: Pick<DutyService, 'pause' | 'isPaused'>
  readonly credentials: ResidentCredentialGrants
  readonly residents: Pick<ResidentService, 'get' | 'threads' | 'amendCharter'>
  readonly controls: Pick<ResidentControlService, 'fenceOffboarding' | 'releaseOffboardingFence' | 'isResidentFrozen' | 'verifyEditor'>
  readonly org: Pick<OrgService, 'circles' | 'roles' | 'assignments' | 'handoffAssignment' | 'coordinatorOf'>
  readonly space: SpaceRegistry
  readonly bus: Pick<AgentBusService, 'handoff' | 'revokeResident' | 'restoreResident'>
  readonly inbox: Pick<HumanInboxService, 'postSystemAlert' | 'revokeResident'>
  readonly memory: Pick<MemoryService, 'listCurrent' | 'hasCurrentFact'>
  readonly commitments: CommitmentLedger
  readonly logs: OffboardingLogStore
  /**
   * Resolve the Space principal associated with the resident; identities need not share raw id text.
   * @param resident - stable resident identity.
   * @returns its current Space principal; missing associations must throw.
   */
  spacePrincipal(resident: ResidentId): string
  /**
   * Resolve trusted circle principals, a private draft location, and a coordinator thread.
   * @param circle - owning circle.
   * @param departing - resident whose approved offboarding is being executed.
   * @returns current destination; missing configuration must throw.
   */
  destination(circle: CircleId, departing: ResidentId): OffboardingCircleDestination
  /**
   * Resolve grants covered by this new approval; never infer them from an old charter or archived membership.
   * @param resident - rehired identity.
   * @param approval - newly consumed rehire approval.
   * @returns explicitly approved grants, or throws when the approval does not cover the requested access.
   */
  freshGrants(resident: ResidentId, approval: ApprovalRef): Promise<OffboardingFreshGrants>
}

/** The bus stored the envelope but could not deliver it to a recipient. */
function isUndelivered(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'delivery-failed'
}

const taskRevision = z.strictObject({
  spaceId: z.string().min(1), revision: z.number().int().positive(), owner: z.string().min(1), pageRevision: z.string().min(1),
})
const workId = (id: string): OffboardingWorkId => brandString<OffboardingWorkId>(id)
const revision = (value: object): OffboardingWorkRevision => brandString<OffboardingWorkRevision>(JSON.stringify(value))

/** Concrete cleanup adapter. Failures preserve admission exclusion and completed owning-service receipts. */
export class ServiceOffboardingHost implements OffboardingHost {
  private readonly seats: OffboardingSeatHandoffs
  private readonly pending = new Set<Promise<unknown>>()
  private closed = false
  /**
   * @param services - installed providers and trusted deployment identities.
   * @param available - whether the enclosing Host still owns these dependencies; defaults to available.
   */
  constructor(private readonly services: OffboardingHostServices, private readonly available: () => boolean = () => true) {
    if (!Number.isSafeInteger(services.factPageSize) || services.factPageSize < 1) throw new OffboardingFailed('fact-page-size')
    this.seats = new OffboardingSeatHandoffs(services.org)
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  freezeAndDrain(resident: ResidentId, owner: OffboardingFenceOwner): ReturnType<OffboardingHost['freezeAndDrain']> {
    return this.track(() => this.freezeAndDrainImpl(resident, owner))
  }

  /** @inheritdoc */
  sessions(resident: ResidentId): ReturnType<OffboardingHost['sessions']> {
    return this.track(() => this.sessionsImpl(resident))
  }

  /** @inheritdoc */
  successor(record: WorkforceRecord): ReturnType<OffboardingHost['successor']> {
    return this.track(() => this.successorImpl(record))
  }

  /** @inheritdoc */
  work(resident: ResidentId): ReturnType<OffboardingHost['work']> {
    return this.track(() => this.workImpl(resident))
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  notifyHandoff(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): ReturnType<OffboardingHost['notifyHandoff']> {
    return this.track(() => this.notifyHandoffImpl(key, work, from, to))
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  transfer(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): ReturnType<OffboardingHost['transfer']> {
    return this.track(() => this.transferImpl(key, work, from, to))
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  exportKnowledgeDraft(key: string, record: WorkforceRecord): ReturnType<OffboardingHost['exportKnowledgeDraft']> {
    return this.track(() => this.exportKnowledgeDraftImpl(key, record))
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  revoke(key: string, resident: ResidentId): ReturnType<OffboardingHost['revoke']> {
    return this.track(() => this.revokeImpl(key, resident))
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  approveFreshGrants(key: string, resident: ResidentId, approval: ApprovalRef): ReturnType<OffboardingHost['approveFreshGrants']> {
    return this.track(() => this.approveFreshGrantsImpl(key, resident, approval))
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  unfreeze(resident: ResidentId, owner: OffboardingFenceOwner, approval: ApprovalRef): ReturnType<OffboardingHost['unfreeze']> {
    return this.track(() => this.unfreezeImpl(resident, owner, approval))
  }

  /**
   * @inheritdoc
   * @returns the Host operation completion promise.
   */
  blockOffboardingAdmissions(): ReturnType<OffboardingHost['blockOffboardingAdmissions']> {
    return this.track(() => this.blockOffboardingAdmissionsImpl())
  }

  /** Refuse new calls and wait for admitted service operations before closing the commitment journal. */
  async drain(): Promise<void> {
    this.closed = true
    await Promise.allSettled([...this.pending])
  }

  private track<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.closed || !this.available()) return Promise.reject(new OffboardingFailed('host-closed'))
    const result = Promise.resolve().then(() => { this.assertAvailable(); return operation() })
    this.pending.add(result)
    return result.finally(() => { this.pending.delete(result) })
  }

  private assertAvailable(): void {
    if (this.closed || !this.available()) throw new OffboardingFailed('host-closed')
  }

  private async freezeAndDrainImpl(resident: ResidentId, owner: OffboardingFenceOwner): Promise<void> {
    await this.services.controls.fenceOffboarding(resident, owner)
    this.assertAvailable()
    await this.services.logs.flush()
  }

  private async sessionsImpl(resident: ResidentId) {
    const result = []
    const ids = new Set(this.services.residents.threads(resident).map(thread => thread.sessionId))
    const stored = await this.services.logs.list()
    this.assertAvailable()
    let added: boolean
    do {
      added = false
      for (const { header } of stored) {
        if (header.parentSession !== undefined && ids.has(header.parentSession) && !ids.has(header.id)) {
          ids.add(header.id)
          added = true
        }
      }
    } while (added)
    for (const sessionId of ids) {
      this.assertAvailable()
      const path = await this.services.logs.resolveCurrentLog(sessionId)
      this.assertAvailable()
      if (path === undefined) throw new OffboardingFailed('session-log-missing')
      result.push({ sessionId, directory: dirname(path) })
    }
    return result
  }

  private successorImpl(record: WorkforceRecord): MemberRef {
    const destination = this.services.destination(record.circleId, record.residentId)
    const member = typeof destination.successor === 'function' ? destination.successor()
      : destination.successor ?? this.services.org.coordinatorOf(record.circleId)
    this.assertActiveSuccessor(member, destination)
    return member
  }

  private workImpl(resident: ResidentId): readonly OffboardingWork[] {
    const tasks: OffboardingWork[] = []
    const owner = this.services.spacePrincipal(resident)
    for (const space of this.services.space.listSpaces()) {
      const snapshot = this.services.space.snapshot(space.id)
      const agreements = new Map(snapshot.taskMeta.map(task => [task.pageId, task]))
      for (const page of this.services.space.listPages(space.id)) {
        const agreement = agreements.get(page.id)
        if (page.kind === 'task' && (agreement?.ownerPrincipalId ?? page.assigneeAgentId) === owner
          && page.lifecycle === 'active' && page.status !== 'done' && page.status !== 'cancelled') {
          tasks.push({ kind: 'task', id: workId(page.id), revision: revision({ spaceId: space.id,
            revision: agreement?.revision ?? 1, owner, pageRevision: pageMutationRevision(page) }) })
        }
      }
    }
    return [...tasks, ...this.services.commitments.open(resident).map(item => ({
      kind: 'commitment' as const, id: workId(item.id), revision: revision(item),
    })), ...this.seats.work(resident)]
  }

  private async notifyHandoffImpl(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): Promise<void> {
    const record = this.services.residents.get(from)
    if (record === undefined) throw new OffboardingFailed('resident-missing')
    const destination = this.services.destination(this.circleOf(from), from)
    const threadId = typeof destination.handoffThread === 'function'
      ? await destination.handoffThread(from, to) : destination.handoffThread
    this.assertAvailable()
    try {
      await this.services.bus.handoff(key, { kind: 'human', principal: destination.actor }, {
        threadId, to, act: 'handoff',
        content: JSON.stringify({ kind: work.kind, id: work.id, from, to }),
      })
    } catch (error) {
      // A pause refuses the successor's thread. The work still moves, and the owner is told to forward the notice.
      if (!isUndelivered(error) || to.kind !== 'agent' || !this.services.duties.isPaused(to.resident)) throw error
      this.assertAvailable()
      await this.services.inbox.postSystemAlert({
        source: 'workforce-handoff-undelivered', incidentId: key, to: [destination.actor],
        title: 'Handoff notice not delivered to a paused agent',
        body: `Work ${work.kind} ${work.id} moves from ${from} to ${to.resident}. Resume the successor and tell it about this work.`,
      })
    }
  }

  private async transferImpl(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): Promise<void> {
    const destination = this.services.destination(this.circleOf(from), from)
    this.assertActiveSuccessor(to, destination)
    switch (work.kind) {
      case 'seat': return this.seats.transfer(work, from, to)
      case 'commitment': {
        const expected = commitmentRecordSchema.parse(JSON.parse(work.revision))
        if (String(expected.id) !== String(work.id) || (expected.owner === undefined ? expected.residentId !== from
          : expected.owner.kind !== 'agent' || expected.owner.resident !== from)) throw new OffboardingFailed('commitment-inventory')
        return this.services.commitments.handoff(key, expected, to)
      }
      case 'task': {
        const expected = taskRevision.parse(JSON.parse(work.revision))
        this.assertAvailable()
        return this.services.space.handoffTask(work.id, key, expected.revision, expected.owner,
          to.kind === 'human' ? to.principal : this.services.spacePrincipal(to.resident), () => {
            this.assertAvailable()
            if (this.services.spacePrincipal(from) !== expected.owner) throw new OffboardingFailed('task-owner-association-changed')
            if (this.services.space.getPage(work.id)?.spaceId !== expected.spaceId) throw new OffboardingFailed('task-space-changed')
            this.services.space.assertPageAction(work.id, destination.actor, 'write')
          }, expected.pageRevision)
      }
      default: return assertNever(work.kind)
    }
  }

  private async exportKnowledgeDraftImpl(key: string, record: WorkforceRecord): Promise<void> {
    const destination = this.services.destination(record.circleId, record.residentId)
    this.assertPrivateDraftDestination(destination)
    const existing = this.services.space.snapshot(destination.spaceId, destination.librarian).pageMeta.find(
      item => item.creationRequest?.requestId === key && item.creationRequest.actorId === destination.librarian)
    if (existing !== undefined) {
      this.services.space.assertPageAction(existing.pageId, destination.librarian, 'read')
      await this.notifyKnowledgeDraft(key, record, destination)
      return
    }
    const facts: MemoryFact[] = []
    let after: MemoryFact['id'] | undefined
    do {
      this.assertAvailable()
      const page = await this.services.memory.listCurrent(record.residentId, {
        limit: this.services.factPageSize, ...(after === undefined ? {} : { after }),
      })
      this.assertAvailable()
      for (const fact of page.items) {
        this.assertAvailable()
        if (this.readableSource(fact, destination.librarian, record.circleId)
          && await this.services.memory.hasCurrentFact(record.residentId, fact.id)) facts.push(fact)
      }
      after = page.next
    } while (after !== undefined)
    this.assertAvailable()
    const text = JSON.stringify({ resident: record.residentId, facts })
    await this.services.space.createPage({ requestId: key, spaceId: destination.spaceId,
      ...(destination.draftParentId === undefined ? {} : { parentId: destination.draftParentId }),
      actorId: destination.librarian, privateDraft: true,
      title: `Knowledge draft: ${record.residentId}`,
      kind: 'content', bodyKind: 'prose', mediaType: 'application/json', text,
    }, () => {
      this.assertAvailable()
      this.assertPrivateDraftDestination(destination)
      for (const fact of facts) {
        if (!this.readableSource(fact, destination.librarian, record.circleId)) throw new OffboardingFailed('source-access-changed')
      }
    })
    await this.notifyKnowledgeDraft(key, record, destination)
  }

  private async notifyKnowledgeDraft(key: string, record: WorkforceRecord, destination: OffboardingCircleDestination): Promise<void> {
    this.assertAvailable()
    await this.services.inbox.postSystemAlert({ source: 'workforce-knowledge-draft', incidentId: key,
      to: [destination.librarian], title: 'Knowledge draft awaiting review',
      body: `Review the private knowledge draft for ${record.residentId} before publishing.`, section: 'drafts',
    })
  }

  private async blockOffboardingAdmissionsImpl(): Promise<void> {
    for (const record of this.services.workforce.records()) {
      if (record.state !== 'offboarding') continue
      const transition = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'offboarding')
      if (transition?.kind !== 'transition' || transition.by.kind !== 'human' || transition.approvalRequestId === undefined) {
        throw new OffboardingFailed('approval')
      }
      await this.services.duties.pause(record.residentId, 'approved workforce offboarding', {
        kind: 'human', principal: transition.by.principal,
      })
      this.assertAvailable()
      await this.freezeAndDrainImpl(record.residentId, brandString<OffboardingFenceOwner>(transition.approvalRequestId))
    }
  }

  private async revokeImpl(_key: string, resident: ResidentId): Promise<void> {
    await this.services.credentials.revokeResident(resident)
    this.assertAvailable()
    await this.services.bus.revokeResident(resident)
    this.assertAvailable()
    await this.services.inbox.revokeResident(resident)
    this.assertAvailable()
    const current = this.requireResident(resident)
    if (current.charter.scopes.length > 0) {
      const decision = this.services.workforce.record(resident)?.history.findLast(
        entry => entry.kind === 'transition' && entry.to === 'offboarding')
      if (decision?.kind !== 'transition' || decision.by.kind !== 'human' || decision.approvalRequestId === undefined) {
        throw new OffboardingFailed('revocation-approval-missing')
      }
      await this.services.residents.amendCharter(resident, { scopes: [] }, current.charterRevision, {
        kind: 'human', principal: decision.by.principal, requestId: decision.approvalRequestId, at: new Date(decision.at),
      })
    }
    this.assertAvailable()
    const spacePrincipal = this.services.spacePrincipal(resident)
    for (const space of this.services.space.listSpaces()) {
      for (const page of this.services.space.listPages(space.id)) {
        this.assertAvailable()
        await this.services.space.revoke(page.id, spacePrincipal)
      }
      this.assertAvailable()
      const member = this.services.space.snapshot(space.id).members.find(item => item.principalId === spacePrincipal)
      if (member !== undefined && member.status === 'active') {
        await this.services.space.removeMember(space.id, 'owner', spacePrincipal)
      }
    }
  }

  private async approveFreshGrantsImpl(_key: string, resident: ResidentId, approval: ApprovalRef): Promise<void> {
    await this.services.controls.verifyEditor(resident, approval)
    this.assertAvailable()
    const grants = await this.services.freshGrants(resident, approval)
    this.assertAvailable()
    await this.services.credentials.install(resident, approval, grants.credentials)
    this.assertAvailable()
    const current = this.requireResident(resident)
    if (!isDeepStrictEqual(current.charter.scopes, grants.scopes)) {
      await this.services.residents.amendCharter(resident, { scopes: grants.scopes }, current.charterRevision, approval)
    }
    this.assertAvailable()
    const spacePrincipal = this.services.spacePrincipal(resident)
    for (const membership of grants.memberships) {
      this.assertAvailable()
      await this.services.space.setMember(membership.spaceId, spacePrincipal, membership.role)
    }
    for (const page of grants.pages) {
      this.assertAvailable()
      await this.services.space.grant(page.pageId, spacePrincipal, page.level)
    }
    this.assertAvailable()
    if (grants.bus) await this.services.bus.restoreResident(resident)
  }

  private async unfreezeImpl(resident: ResidentId, owner: OffboardingFenceOwner, approval: ApprovalRef): Promise<void> {
    await this.services.controls.verifyEditor(resident, approval)
    this.assertAvailable()
    await this.services.controls.releaseOffboardingFence(resident, owner)
  }

  private assertActiveSuccessor(member: MemberRef, destination: OffboardingCircleDestination): void {
    if (member.kind === 'agent') {
      const target = this.services.residents.get(member.resident)
      if (target?.state !== 'active' || this.services.controls.isResidentFrozen(member.resident)
        || this.services.admission.refusal(member.resident, 'assignment') !== undefined) {
        throw new OffboardingFailed('successor-inactive')
      }
    } else if (member.principal !== 'owner') {
      const active = this.services.space.listMembers(destination.spaceId).some(
        value => value.principalId === member.principal && value.status === 'active')
      if (!active) throw new OffboardingFailed('successor-inactive')
    }
  }

  private circleOf(resident: ResidentId): CircleId {
    const record = this.services.workforce.record(resident)
    if (record === undefined) throw new OffboardingFailed('workforce-record-missing')
    return record.circleId
  }

  private assertPrivateDraftDestination(destination: OffboardingCircleDestination): void {
    if (destination.draftParentId === undefined) {
      const space = this.services.space.getSpace(destination.spaceId)
      if (space?.lifecycle !== 'active' || space.archived || !this.services.space.listMembers(space.id).some(
        member => member.principalId === destination.librarian && (member.role === 'owner' || member.role === 'admin'))) {
        throw new OffboardingFailed('draft-parent-unavailable')
      }
      return
    }
    const page = this.services.space.getPage(destination.draftParentId)
    if (page?.spaceId !== destination.spaceId || page.lifecycle !== 'active') {
      throw new OffboardingFailed('draft-parent-unavailable')
    }
    this.services.space.assertPageAction(page.id, destination.librarian, 'write')
  }

  private readableSource(fact: MemoryFact, actor: string, circle: CircleId): boolean {
    const source = this.services.space.sessionBindings(actor).find(item => item.sessionId === fact.source.session)
    if (source === undefined || this.services.space.resolveReadableRevision(source.pageId, actor) === undefined) return false
    const members = this.services.org.roles(circle).flatMap(role => this.services.org.assignments(role.id))
      .filter(assignment => assignment.until === undefined).map(assignment => assignment.member.kind === 'human'
        ? assignment.member.principal : this.services.spacePrincipal(assignment.member.resident))
    if (members.length === 0 || members.some(member => this.services.space.resolveReadableRevision(source.pageId, member) === undefined)) {
      return false
    }
    try {
      this.services.space.assertPageAction(source.pageId, actor, 'copy')
      return true
    } catch (error) {
      if (error instanceof SpaceStateError && error.code === 'page/forbidden') return false
      throw error
    }
  }

  private requireResident(resident: ResidentId) {
    const current = this.services.residents.get(resident)
    if (current === undefined) throw new OffboardingFailed('resident-missing')
    return current
  }
}

/**
 * Install a real Host adapter and its commitment and credential-grant domains as reversible Cordis effects.
 * Admissions for residents left in `offboarding` are frozen before the host is published.
 * @param ctx - plugin owner with storageDomain installed.
 * @param services - owning providers, excluding the commitment ledger and credential-grant ledger opened here.
 * @returns the installed adapter; no fake cleanup defaults are provided.
 */
export async function registerOffboardingHost(ctx: Context,
  services: Omit<OffboardingHostServices, 'commitments' | 'credentials' | 'admission'>): Promise<ServiceOffboardingHost> {
  const admission = ctx.get('workforceAdmission')
  admission?.beginReconciliation()
  const commitments = await ctx.storageDomain.open(commitmentDomainSpec)
  let grants: Domain<typeof credentialGrantDomainSpec> | undefined
  try {
    const opened = await ctx.storageDomain.open(credentialGrantDomainSpec)
    grants = opened
    await commitments.transaction(() => undefined)
    await opened.transaction(() => undefined)
    const credentials = new ResidentCredentialGrantLedger(opened, () => Date.now())
    const host = new ServiceOffboardingHost({
      ...services,
      admission: admission ?? new WorkforceAdmission(services.workforce),
      commitments: new CommitmentLedger(commitments),
      credentials,
    }, () => ctx.fiber.state === FiberState.ACTIVE || ctx.fiber.state === FiberState.LOADING)
    installCredentialAccess(ctx, credentials, () => admission?.reconciling() === true)
    await host.blockOffboardingAdmissions()
    ctx.effect(function* () {
      yield async () => {
        await host.drain()
        await opened.close()
        await commitments.close()
      }
      yield ctx.provide('workforceOffboardingHost', host)
      yield ctx.provide('workforceCredentialGrants', credentials)
    }, 'workforce.offboardingHost')
    return host
  } catch (error) {
    if (grants !== undefined) await grants.close()
    await commitments.close()
    throw error
  } finally {
    admission?.endReconciliation()
  }
}

/**
 * Build a configured Host plugin over trusted service and identity resolvers.
 * @param deployment - trusted identities and approval resolvers; providers come from the injected context.
 * @returns a plugin that contributes and removes the real offboarding Host.
 */
export function createOffboardingHostPlugin(deployment: Pick<OffboardingHostServices,
  'spacePrincipal' | 'destination' | 'freshGrants'>): {
  readonly name: 'workforce-offboarding-host'
  readonly inject: readonly string[]
  readonly Config: typeof OffboardingHostConfig
  apply(ctx: Context, config: OffboardingHostConfig): Promise<void>
} {
  return {
    name: 'workforce-offboarding-host',
    inject: ['storageDomain', 'workforce', 'residents', 'residentControls', 'org', 'spaceRegistry',
      'agentBus', 'humanInbox', 'memory', 'sessionPersistence', 'duties'], Config: OffboardingHostConfig,
    apply: async (ctx: Context, config: OffboardingHostConfig): Promise<void> => {
      const logs = offboardingLogStore(ctx.get('sessionPersistence'))
      await registerOffboardingHost(ctx, { ...deployment, ...config, logs,
        workforce: ctx.workforce, residents: ctx.residents, controls: ctx.residentControls,
        org: ctx.org, space: ctx.spaceRegistry, bus: ctx.agentBus, inbox: ctx.humanInbox, memory: ctx.memory,
        duties: ctx.duties,
      })
    },
  }
}

/** Require the installed persistence to expose committed log paths for an immutable archive baseline.
 * @param store - active Session persistence backend.
 * @returns the same backend with read-only log inventory support.
 */
export function offboardingLogStore(store: SessionPersistence | undefined): OffboardingLogStore {
  if (store === undefined || !hasLogPaths(store)) throw new OffboardingFailed('session-log-paths-unavailable')
  return store
}

function hasLogPaths(store: SessionPersistence): store is SessionPersistence & OffboardingLogStore {
  return 'resolveCurrentLog' in store && typeof store.resolveCurrentLog === 'function'
}
