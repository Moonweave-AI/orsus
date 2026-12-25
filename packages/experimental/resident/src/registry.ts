/**
 * Service Provider of `ctx.residents` over the `resident` storage domain.
 * @module @moonweaveai/orsus-experimental-resident/src/registry
 */

import { randomUUID } from 'node:crypto'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { ZodType } from 'zod'
import {
  CharterProposalNotFound, CharterRevisionConflict, ResidentArchived, ResidentInputInvalid, ResidentLimitReached, ResidentNotFound,
  ResidentChartersClosed, ResidentSessionUnbound, ResidentStoreInvalid, ResidentReactivationFailed,
} from './errors.ts'
import type { ResidentBindingService } from './binding.ts'
import type { CharterResolver } from './charter-resolvers.ts'
import { CharterResolvers } from './charter-resolvers.ts'
import { CharterProposalId, charterProposalKey } from './charter-proposal.ts'
import { residentBoundTo } from './memory-link.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import { CHARTER_FIELDS } from './charter-types.ts'
import type { CharterDraft } from './types.ts'
import { CharterValidator } from './charter-validation.ts'
import { serializeByKey } from './serialize.ts'
import { appliedCharterRevisionSchema, charterProposalRequestSchema, charterRevisionKey, charterSchema, draftCharterRevisionSchema, residentRecordSchema } from './schema.ts'
import type { CharterRevisionRecord, residentDomainSpec, ResidentRecord } from './schema.ts'
import { ResidentAdmissionChecks } from './admission.ts'
import type { CharterProposalRequest, ProvisionRequest, ResidentAdmissionPrecondition, ResidentAdmissionOwner, ResidentChange, ResidentChangeListener, ResidentCharterService, ResidentProbationActivation, ResidentService } from './service.ts'
import { DEFAULT_RESIDENT_CHARTER_ENVIRONMENT, ResidentId } from './types.ts'
import type { ApprovalRecord, ApprovalRef, Charter, CharterPatch, PrincipalId, ResidentView, TopicKey } from './types.ts'

/** Where listener failures are reported. */
export interface ResidentLogger {
  warn(message: string): void
}

/**
 * Convert an approval to its stored form.
 * @param approval - the caller's approval.
 * @returns the approval with `at` as epoch milliseconds.
 */
function storeApproval(approval: ApprovalRef): ApprovalRecord {
  return { kind: approval.kind, principal: approval.principal, at: approval.at.getTime(), requestId: approval.requestId }
}

/**
 * Normalize a new display name.
 * @param name - caller's name.
 * @returns the name without surrounding whitespace.
 * @throws ResidentInputInvalid when nothing remains.
 */
function displayName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') throw new ResidentInputInvalid([{ path: 'name', message: 'a name is required' }])
  return trimmed
}

/**
 * Build the view of a resident.
 * @param record - the stored resident.
 * @param charter - the charter at `record.charterRevision`.
 * @returns the view served to callers.
 */
function toView(record: ResidentRecord, charter: Charter): ResidentView {
  return {
    id: record.id,
    name: record.name,
    state: record.state,
    charterRevision: record.charterRevision,
    charter,
    createdAt: record.createdAt,
    ...record.archivedAt === undefined ? {} : { archivedAt: record.archivedAt },
    ...record.archivedBy === undefined ? {} : { archivedBy: record.archivedBy },
  }
}

/**
 * Validate a record the registry is about to stage.
 * @param schema - the stored record schema.
 * @param value - the record to validate.
 * @returns the parsed record.
 * @throws ResidentInputInvalid listing every schema issue.
 */
function parseRecord<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  throw new ResidentInputInvalid(result.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })))
}

/**
 * Residents and charter revisions in one `resident` domain. Every mutation
 * validates its records against the stored schemas before staging them and
 * commits in one transaction, so stored data always loads again.
 */
export class ResidentRegistry implements ResidentService, ResidentCharterService {
  private readonly listeners = new Set<ResidentChangeListener>()
  /**
   * Validation reads the charter before its transaction, so operations that
   * change one resident must not interleave between that read and the commit.
   */
  private readonly queues = new Map<ResidentId, Promise<undefined>>()
  private readonly charterOperations = new Set<Promise<unknown>>()
  private chartersClosed = false
  private readonly resolvers = new CharterResolvers()
  private readonly admission: ResidentAdmissionChecks
  private readonly threadAdmission = new ResidentAdmissionChecks()
  private readonly validator = new CharterValidator(this.resolvers, id => this.isLive(id))

  /**
   * @param domain - the opened `resident` domain, closed by the caller.
   * @param maxResidents - limit on non-archived residents.
   * @param logger - receives listener failures.
   * @param threadOps - serves {@link ResidentRegistry.openThread}.
   * @param requiredOwners - admission owners that must register before admission is permitted.
   * @param boundResidentId - optional fallback lookup of externally bound Sessions.
   */
  constructor(
    private readonly domain: Domain<typeof residentDomainSpec>,
    private readonly maxResidents: number,
    private readonly logger: ResidentLogger,
    private readonly threadOps: Pick<ResidentService, 'openThread' | 'threads' | 'registerIdentityMessage' | 'registerRoleTitles' | 'roleTitles'>,
    requiredOwners: readonly ResidentAdmissionOwner[] = [],
    private readonly boundResidentId?: ResidentBindingService['boundResidentId'],
  ) {
    this.admission = new ResidentAdmissionChecks(requiredOwners)
  }

  /**
   * The refusal that applies to every resident while a required admission owner is absent.
   * @returns the reason, or undefined when every required owner is registered.
   */
  missingAdmissionOwner(): string | undefined {
    return this.admission.missingOwner()
  }

  /** @inheritDoc */
  async validateCharter(draft: Omit<CharterDraft, 'role' | 'personaPage'>): Promise<void> {
    await this.validator.checkContent(draft, CHARTER_FIELDS)
  }

  async provision(request: ProvisionRequest, approval: ApprovalRef): Promise<ResidentView> {
    const id = request.id ?? ResidentId(randomUUID())
    const now = Date.now()
    const resident = parseRecord(residentRecordSchema, {
      id, name: request.name, state: 'active', charterRevision: 1, createdAt: now,
    })
    const revision = parseRecord(appliedCharterRevisionSchema, {
      state: 'applied',
      residentId: id,
      revision: 1,
      charter: {
        ...request.charter,
        environment: request.charter.environment ?? DEFAULT_RESIDENT_CHARTER_ENVIRONMENT,
        residentId: id,
        revision: 1,
      },
      approvedBy: storeApproval(approval),
      createdAt: now,
    })
    await this.validator.checkProvision(revision.charter, approval)
    const view = await this.domain.transaction((tx) => {
      const residents = tx.table('residents')
      if (residents.get(id) !== undefined) {
        throw new ResidentInputInvalid([{ path: 'id', message: 'a resident already has this id' }])
      }
      let live = 0
      for (const [, record] of residents.entries()) if (record.state !== 'archived') live += 1
      if (live >= this.maxResidents) throw new ResidentLimitReached(this.maxResidents)
      if (request.fence !== undefined) tx.table('offboarding_admission_fences').put(id, request.fence)
      tx.table('charter_revisions').put(charterRevisionKey(id, 1), revision)
      residents.put(id, resident)
      return toView(resident, revision.charter)
    })
    this.notify({ kind: 'provisioned', resident: view })
    return view
  }

  get(id: ResidentId): ResidentView | undefined {
    const record = this.domain.table('residents').get(id)
    return record === undefined ? undefined : toView(record, this.currentCharter(record))
  }

  /** @inheritdoc */
  lastNamedDailyCostLimitUsd(id: ResidentId): number | undefined {
    const record = this.domain.table('residents').get(id)
    if (record === undefined) return undefined
    const revisions = this.domain.table('charter_revisions')
    for (let revision = record.charterRevision; revision >= 1; revision -= 1) {
      const limit = requireRevision(revisions.get(charterRevisionKey(id, revision)), id, revision)
        .charter.budget.dailyCostLimitUsd
      if (limit !== undefined) return limit
    }
    return undefined
  }

  list(): readonly ResidentView[] {
    const records = [...this.domain.table('residents').entries()].map(([, record]) => record)
    records.sort((a, b) => a.createdAt - b.createdAt || Number(a.id > b.id) - Number(a.id < b.id))
    return records.map(record => toView(record, this.currentCharter(record)))
  }

  amendCharter(
    id: ResidentId,
    patch: CharterPatch,
    expectedRevision: number,
    approval?: ApprovalRef,
  ): Promise<ResidentView> {
    return serializeByKey(this.queues, id, () => this.amend(id, patch, expectedRevision, approval))
  }

  /** @inheritDoc */
  rename(
    id: ResidentId, name: string, expectedRevision: number, approval?: ApprovalRef, patch: CharterPatch = {},
  ): Promise<ResidentView> {
    return serializeByKey(this.queues, id, async () => await this.amend(id, patch, expectedRevision, approval, displayName(name)))
  }

  private async amend(
    id: ResidentId,
    patch: CharterPatch,
    expectedRevision: number,
    approval: ApprovalRef | undefined,
    name?: string,
  ): Promise<ResidentView> {
    const base = this.amendableCharter(id, expectedRevision)
    if (base !== undefined) {
      const next = parseRecord(charterSchema, { ...base, ...patch, residentId: id, revision: base.revision + 1 })
      const amendment = name === undefined ? patch : { name, ...patch }
      await this.validator.checkAmendment(base, next, approval, amendment)
    }
    const { view, previous } = await this.domain.transaction((tx) => {
      const now = Date.now()
      const residents = tx.table('residents')
      const revisions = tx.table('charter_revisions')
      const current = residents.get(id)
      if (current === undefined) throw new ResidentNotFound(id)
      if (current.state === 'archived') throw new ResidentArchived(id, 'have its charter amended')
      if (current.charterRevision !== expectedRevision) {
        throw new CharterRevisionConflict(id, expectedRevision, current.charterRevision)
      }
      const next = current.charterRevision + 1
      const base = requireRevision(revisions.get(charterRevisionKey(id, current.charterRevision)), id, current.charterRevision)
      const revision = parseRecord(appliedCharterRevisionSchema, {
        state: 'applied',
        residentId: id,
        revision: next,
        charter: { ...base.charter, ...patch, residentId: id, revision: next },
        ...approval === undefined ? {} : { approvedBy: storeApproval(approval) },
        createdAt: now,
      })
      const updated = parseRecord(residentRecordSchema, {
        ...current, charterRevision: next, ...name === undefined ? {} : { name },
      })
      revisions.put(charterRevisionKey(id, next), revision)
      residents.put(id, updated)
      return { view: toView(updated, revision.charter), previous: base.charter }
    })
    this.notify({ kind: 'charter-amended', resident: view, previous })
    return view
  }

  charterForSession(session: SessionId): Charter {
    this.assertChartersOpen()
    return this.currentCharter(this.residentForSession(session))
  }

  async proposeCharter(
    session: SessionId, request: CharterProposalRequest, signal?: AbortSignal,
  ): Promise<CharterProposalId> {
    this.assertChartersOpen()
    const { id } = this.residentForSession(session)
    const proposal = parseRecord(charterProposalRequestSchema, request)
    return await this.trackCharterOperation(serializeByKey(this.queues, id, async () => {
      signal?.throwIfAborted()
      const base = this.currentCharter(this.residentForSession(session))
      if (base.revision !== proposal.baseRevision) {
        throw new CharterRevisionConflict(id, proposal.baseRevision, base.revision)
      }
      return await this.storeCharterDraft(id, base, proposal, { kind: 'agent', residentId: id, sessionId: session }, signal)
    }))
  }

  async draftCharter(
    residentId: ResidentId,
    request: CharterProposalRequest,
    proposer: { readonly kind: 'human'; readonly principal: string },
    signal?: AbortSignal,
  ): Promise<CharterProposalId> {
    this.assertChartersOpen()
    const proposal = parseRecord(charterProposalRequestSchema, request)
    return await this.trackCharterOperation(serializeByKey(this.queues, residentId, async () => {
      signal?.throwIfAborted()
      const record = this.domain.table('residents').get(residentId)
      if (record === undefined) throw new ResidentNotFound(residentId)
      if (record.state === 'archived') throw new ResidentArchived(residentId, 'draft a charter revision')
      const base = this.currentCharter(record)
      if (base.revision !== proposal.baseRevision) {
        throw new CharterRevisionConflict(residentId, proposal.baseRevision, base.revision)
      }
      return await this.storeCharterDraft(residentId, base, proposal, { kind: 'human', principal: proposer.principal }, signal)
    }))
  }

  getCharterProposal(id: CharterProposalId, residentId: ResidentId): {
    baseRevision: number
    reason: string
    charter: Charter
  } | undefined {
    this.assertChartersOpen()
    const draft = this.domain.table('charter_revisions').get(charterProposalKey(id))
    return draft?.state === 'draft' && draft.residentId === residentId
      ? { baseRevision: draft.baseRevision, reason: draft.reason, charter: draft.charter } : undefined
  }

  async applyCharterProposal(id: CharterProposalId, approval: ApprovalRef, expectedResidentId?: ResidentId): Promise<ResidentView> {
    this.assertChartersOpen()
    const draft = this.domain.table('charter_revisions').get(charterProposalKey(id))
    if (draft?.state !== 'draft' || (expectedResidentId !== undefined && draft.residentId !== expectedResidentId)) throw new CharterProposalNotFound(id)
    const { residentId, revision: _revision, ...patch } = draft.charter
    const submittedApproval = { ...approval, at: new Date(approval.at) }
    return await this.trackCharterOperation(this.amendCharter(residentId, patch, draft.baseRevision, submittedApproval))
  }

  /**
   * Stop accepting charter calls and wait for admitted operations before storage closes.
   * @returns after admitted charter operations settle.
   */
  async closeCharters(): Promise<void> {
    this.chartersClosed = true
    await Promise.allSettled(this.charterOperations)
  }

  private assertChartersOpen(): void {
    if (this.chartersClosed) throw new ResidentChartersClosed()
  }

  private async trackCharterOperation<T>(operation: Promise<T>): Promise<T> {
    this.charterOperations.add(operation)
    try {
      return await operation
    } finally {
      this.charterOperations.delete(operation)
    }
  }

  private residentForSession(session: SessionId): ResidentRecord {
    const resident = residentBoundTo(this.domain, session) ?? this.externalResidentOf(session)
    if (resident === undefined) throw new ResidentSessionUnbound(session)
    return resident
  }

  private externalResidentOf(session: SessionId): ResidentRecord | undefined {
    if (this.domain.table('resident_thread').get(session) !== undefined) return undefined
    const extId = this.boundResidentId?.(session)
    if (extId === undefined) return undefined
    const record = this.domain.table('residents').get(extId)
    return record === undefined || record.state === 'archived' ? undefined : record
  }

  openThread(id: ResidentId, topic: TopicKey): Promise<Agent> {
    return this.threadOps.openThread(id, topic)
  }

  threads(id: ResidentId): readonly ResidentThreadRecord[] {
    return this.threadOps.threads(id)
  }


  archive(id: ResidentId, approval: ApprovalRef): Promise<ResidentView> {
    return serializeByKey(this.queues, id, () => this.retire(id, approval))
  }

  /** @inheritdoc */
  activateProbation(id: ResidentId, settledAt: number): Promise<ResidentProbationActivation> {
    return serializeByKey(this.queues, id, async () => {
      const result = await this.domain.transaction((tx) => {
        const residents = tx.table('residents')
        const record = residents.get(id)
        if (record === undefined || (record.reactivation !== undefined && record.reactivation.approvedBy.at >= settledAt)) {
          return 'ineligible'
        }
        if (tx.table('admission_freezes').get(id) !== undefined
          || tx.table('offboarding_admission_fences').get(id) !== undefined) return 'ineligible'
        if (record.state === 'active') return 'already-active'
        if (record.state !== 'probation') return 'ineligible'
        const activated = { ...record, state: 'active' as const }
        const charter = requireRevision(
          tx.table('charter_revisions').get(charterRevisionKey(id, record.charterRevision)), id, record.charterRevision,
        ).charter
        residents.put(id, activated)
        return toView(activated, charter)
      })
      if (typeof result === 'string') return result
      this.notify({ kind: 'activated', resident: result })
      return 'activated'
    })
  }

  /** @inheritdoc */
  reactivate(id: ResidentId, request: { readonly approvedBy: ApprovalRef; readonly reason: string }): Promise<ResidentView> {
    const input = structuredClone(request)
    return serializeByKey(this.queues, id, async () => {
      let view: ResidentView
      try {
        const record = this.domain.table('residents').get(id)
        if (record === undefined) throw new ResidentNotFound(id)
        const charter = this.currentCharter(record)
        await this.validator.checkProvision(charter, input.approvedBy)
        const reactivation = { approvedBy: storeApproval(input.approvedBy), reason: input.reason.trim() }
        if (record.state !== 'archived') {
          if (JSON.stringify(record.reactivation) === JSON.stringify(reactivation)) return toView(record, charter)
          throw new ResidentInputInvalid([{ path: 'state', message: 'only archived residents may be reactivated' }])
        }
        if (record.archivedBy?.requestId === input.approvedBy.requestId
          || record.reactivation?.approvedBy.requestId === input.approvedBy.requestId) {
          throw new ResidentInputInvalid([{ path: 'approvedBy.requestId', message: 'reactivation requires a fresh approval' }])
        }
        const { archivedAt: _at, archivedBy: _by, ...retained } = record
        const updated = parseRecord(residentRecordSchema, { ...retained, state: 'active', reactivation })
        await this.domain.transaction((tx) => {
          let live = 0
          for (const [, row] of tx.table('residents').entries()) if (row.state !== 'archived') live += 1
          if (live >= this.maxResidents) throw new ResidentLimitReached(this.maxResidents)
          tx.table('residents').put(id, updated)
        })
        view = toView(updated, charter)
      } catch (cause) {
        throw new ResidentReactivationFailed(id, cause)
      }
      this.notify({ kind: 'reactivated', resident: view })
      return view
    })
  }

  private async retire(id: ResidentId, approval: ApprovalRef): Promise<ResidentView> {
    const record = this.domain.table('residents').get(id)
    if (record !== undefined && record.state !== 'archived') {
      await this.validator.checkArchive(this.currentCharter(record), approval)
    }
    const view = await this.domain.transaction((tx) => {
      const now = Date.now()
      const residents = tx.table('residents')
      const current = residents.get(id)
      if (current === undefined) throw new ResidentNotFound(id)
      if (current.state === 'archived') throw new ResidentArchived(id, 'be archived again')
      const archived = parseRecord(residentRecordSchema, {
        ...current, state: 'archived', archivedAt: now, archivedBy: storeApproval(approval),
      })
      residents.put(id, archived)
      return toView(archived, requireRevision(
        tx.table('charter_revisions').get(charterRevisionKey(id, archived.charterRevision)), id, archived.charterRevision,
      ).charter)
    })
    this.notify({ kind: 'archived', resident: view })
    return view
  }

  /**
   * Judge an approval against the persona page of an existing resident, archived or not.
   * @param id - resident whose persona page judges the approval.
   * @param approval - approval to judge.
   * @throws ResidentNotFound when no resident has that id.
   * @throws CharterApprovalRejected when the approval's principal may not approve.
   * @throws CharterVerificationFailed when the check cannot run.
   */
  async verifyEditor(id: ResidentId, approval: ApprovalRef): Promise<void> {
    const record = this.domain.table('residents').get(id)
    if (record === undefined) throw new ResidentNotFound(id)
    await this.validator.checkEditor(this.currentCharter(record), approval)
  }

  /**
   * Keep the principals the registered resolvers confirm as human members.
   * @param principals - candidate principals.
   * @returns the confirmed principals in input order.
   * @throws CharterVerificationFailed when no resolver implements the check or one fails.
   */
  async authorizedHumans(principals: readonly PrincipalId[]): Promise<readonly PrincipalId[]> {
    const confirmed: PrincipalId[] = []
    for (const principal of principals) {
      if (await this.resolvers.exists('member', resolver => resolver.hasHuman?.(principal))) confirmed.push(principal)
    }
    return confirmed
  }

  registerCharterResolver(resolver: CharterResolver): () => void {
    return this.resolvers.register(resolver)
  }

  /** @inheritDoc */
  registerIdentityMessage(reader: Parameters<ResidentService['registerIdentityMessage']>[0]): ReturnType<ResidentService['registerIdentityMessage']> {
    return this.threadOps.registerIdentityMessage(reader)
  }

  onChange(listener: ResidentChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @inheritDoc */
  registerAdmissionPrecondition(precondition: ResidentAdmissionPrecondition, owner?: ResidentAdmissionOwner): () => void {
    return this.admission.register(precondition, owner)
  }

  /** @inheritDoc */
  registerThreadAdmissionPrecondition(precondition: ResidentAdmissionPrecondition): () => void {
    return this.threadAdmission.register(precondition)
  }

  /** @inheritDoc */
  registerRoleTitles(source: Parameters<ResidentService['registerRoleTitles']>[0]): ReturnType<ResidentService['registerRoleTitles']> {
    return this.threadOps.registerRoleTitles(source)
  }

  /** @inheritDoc */
  roleTitles(residentId: ResidentId): readonly string[] | undefined {
    return this.threadOps.roleTitles(residentId)
  }

  /**
   * Publish the activation of a legacy resident that a freeze release moved to `active`.
   * @param id - resident that became active.
   */
  announceActivation(id: ResidentId): void {
    const resident = this.get(id)
    if (resident !== undefined) this.notify({ kind: 'activated', resident })
  }

  /**
   * The first registered denial of a new thread admission for this resident.
   * @param id - resident whose thread would open.
   * @returns the denial reason, or undefined when every thread check allows the resident.
   */
  denyThreadAdmission(id: ResidentId): string | undefined {
    return this.threadAdmission.deny(id)
  }

  /**
   * The first registered denial for this resident.
   * @param id - resident that would be admitted.
   * @returns the denial reason, or undefined when every check allows the resident.
   */
  denyAdmission(id: ResidentId): string | undefined {
    return this.admission.deny(id)
  }

  /** Remove every listener; called when the plugin unloads. */
  dispose(): void {
    this.admission.close()
    this.threadAdmission.close()
    this.listeners.clear()
    this.resolvers.clear()
  }

  /** Validate one proposed charter and store it as a draft. Nothing is stored once `signal` has aborted. */
  private async storeCharterDraft(
    residentId: ResidentId, base: Charter, proposal: CharterProposalRequest,
    proposer: { readonly kind: 'agent'; readonly residentId: ResidentId; readonly sessionId: SessionId }
      | { readonly kind: 'human'; readonly principal: string }, signal: AbortSignal | undefined,
  ): Promise<CharterProposalId> {
    const draft = parseRecord(draftCharterRevisionSchema, {
      state: 'draft',
      id: CharterProposalId(randomUUID()),
      residentId,
      baseRevision: base.revision,
      charter: { ...base, ...proposal.patch, revision: base.revision + 1 },
      reason: proposal.reason,
      proposer,
      createdAt: Date.now(),
    })
    await this.validator.checkProposal(base, draft.charter)
    await this.domain.transaction((tx) => {
      signal?.throwIfAborted()
      tx.table('charter_revisions').put(charterProposalKey(draft.id), draft)
    })
    return draft.id
  }

  private isLive(id: ResidentId): boolean {
    const record = this.domain.table('residents').get(id)
    return record !== undefined && record.state !== 'archived'
  }

  /**
   * The charter an amendment would build on, or `undefined` when the
   * transaction is going to refuse it (unknown or archived resident, or a
   * revision other than the current one) so it can raise the precise error.
   */
  private amendableCharter(id: ResidentId, expectedRevision: number): Charter | undefined {
    const record = this.domain.table('residents').get(id)
    if (record === undefined || record.state === 'archived' || record.charterRevision !== expectedRevision) return undefined
    return this.currentCharter(record)
  }

  private currentCharter(record: ResidentRecord): Charter {
    return requireRevision(
      this.domain.table('charter_revisions').get(charterRevisionKey(record.id, record.charterRevision)),
      record.id,
      record.charterRevision,
    ).charter
  }

  private notify(change: ResidentChange): void {
    for (const listener of [...this.listeners]) {
      try {
        Promise.resolve(listener(change)).catch((error: unknown) => { this.reportListenerFailure(change, error) })
      } catch (error) {
        this.reportListenerFailure(change, error)
      }
    }
  }

  private reportListenerFailure(change: ResidentChange, error: unknown): void {
    this.logger.warn(`A resident change listener failed while handling '${change.kind}' for '${change.resident.id}': ${String(error)}`)
  }
}

/**
 * Return the revision record a resident points at. Loading verifies every
 * pointer and transactions write both records together, so a miss means the
 * stored data changed outside the registry.
 * @param record - the looked-up revision record.
 * @param id - owning resident.
 * @param revision - the revision that was looked up.
 * @returns the same record.
 * @throws ResidentStoreInvalid when the record is absent.
 */
function requireRevision(record: CharterRevisionRecord | undefined, id: ResidentId, revision: number): Extract<CharterRevisionRecord, { state: 'applied' }> {
  /* v8 ignore next 3 -- load-time verification and atomic writes make this unreachable from the registry. */
  if (record?.state !== 'applied') {
    throw new ResidentStoreInvalid([{ kind: 'missing-revision', residentId: id, revision }])
  }
  return record
}
