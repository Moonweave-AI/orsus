/**
 * Direct creation, configuration, archive, and restore of agents. Every multi-step operation records its progress
 * first and holds the resident's durable admission fence while the agent is incomplete, so a failure or a crash
 * leaves it refused until the operation is repeated.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/agent-lifecycle
 */

import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { BudgetAccountId } from '@moonweaveai/orsus-experimental-budget'
import type {} from '@moonweaveai/orsus-experimental-duty'
import type {} from '@moonweaveai/orsus-experimental-agent-bus'
import type { HumanInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import type { RoleId } from '@moonweaveai/orsus-experimental-org'
import {
  ACTION_CLASSES, CharterInvalid, CharterRevisionConflict, CharterVerificationFailed, MCP_PLUGIN_PREFIX, PLUGIN_PERMISSIONS,
  ResidentId, ResidentInputInvalid, ResidentLimitReached, ResidentOffboardingFenceConflict, resolvePluginPermissions,
  type ActionClass, type AgentCapabilityConfig, type ApprovalRef, type AutonomyLevel, type CharterDraft,
  type OffboardingFenceOwner, type PageRef, type ResidentView,
} from '@moonweaveai/orsus-experimental-resident'
import type { ApprovalRecord } from '@moonweaveai/orsus-experimental-resident/types'
import type {} from '@moonweaveai/orsus-experimental-workforce'
import type {} from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-space'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { runArchiveCascade } from './archive-cascade.ts'
import { KeyedSerializer } from './keyed-serializer.ts'
import {
  AGENT_APPROVAL_SECTION,
  agentApprovalTrigger,
  charterAmendmentDigest,
  DIRECT_HUMAN_GRANT_PREFIX,
  DirectHumanGrantStore,
  type AgentOperation,
} from './charter-access.ts'
import type { agentJournalDomainSpec, AgentLifecycleRecord } from './agent-journal.ts'
import { currentAutonomy, type AgentDefaults } from './config.ts'
import {
  agentLimit, agentUnavailable, approvalRequired, creatorLimit, forbidden, invalidAgent, lifecycleConflict, requestConflict,
  revisionConflict, roleUnavailable,
} from './errors.ts'
import { configuredMcpServers, expandCapabilityPermissions, readPluginCatalog } from './plugin-catalog.ts'
import type {
  AgentCapabilityName, AgentPluginPermission, AgentStatus, ArchiveAgentResult, CreateAgentRequest, CreateAgentResult,
  RegrantItem, RestoreAgentResult, RevokedItem, UpdateAgentRequest, UpdateAgentResult,
} from './types.ts'

/**
 * Who decides an operation: a human acting as themselves, an agent acting inside its own grants, or a model tool call
 * in a member's own Session. A model tool call acts for that member's authority but never decides its own approval:
 * the member decides it in the Inbox.
 */
export type AgentOrigin =
  | { readonly kind: 'human' }
  | { readonly kind: 'agent'; readonly resident: ResidentId }
  | { readonly kind: 'member-tool' }

/**
 * The authorized caller an operation runs for. An agent actor carries the accountable human in `principal`: the
 * organization owner who is told of the operation and whose standing the charter approval check applies to.
 */
export interface AgentActor {
  /** The human who decided the operation, or for an agent origin the accountable owner. */
  readonly principal: string
  readonly spaceId: string
  /** Who the operation is for; an agent origin cannot exceed that agent's own permissions, autonomy, or cost limit. */
  readonly origin: AgentOrigin
  /** Authenticate the calling peer again and require its management authority; throws the Remote refusal. */
  recheck(): void
  /** Require the actor's current management authority from inside a storage transaction; throws the Remote refusal. */
  standing(): void
}

/** Items read per page while looking for an earlier approval request of the same operation. */
const APPROVAL_SCAN_PAGE = 100

/** Creation request prefix of the Space page that anchors a created agent's access grants. */
const PERSONA_REQUEST_PREFIX = 'agent-persona:'

/** The progress of agent operations over the `resident_agent_journal` domain. */
export class AgentLifecycle {
  private readonly queue = new KeyedSerializer()

  /**
   * @param ctx - Host context; optional services are read when an operation needs them.
   * @param defaults - deployment charter defaults of directly created agents.
   * @param journal - open journal domain, closed by the caller after {@link AgentLifecycle.close}.
   * @param directGrants - in-process grant store verified by charter access for direct human operations.
   */
  constructor(
    private readonly ctx: Context,
    private readonly defaults: AgentDefaults,
    private readonly journal: Domain<typeof agentJournalDomainSpec>,
    private readonly directGrants: DirectHumanGrantStore = new DirectHumanGrantStore(),
  ) {}

  /** Refuse further operations and wait for admitted ones, while their services and the journal remain open. */
  async close(): Promise<void> {
    await this.queue.close()
  }

  /** Wait for admitted operations without refusing new ones. */
  async drain(): Promise<void> {
    await this.queue.drain()
  }

  /**
   * Read the status people see for a stored agent.
   * @param resident - stored resident.
   * @returns the unfinished operation, or the resident's own archived or active state.
   */
  status(resident: ResidentView): AgentStatus {
    const row = this.journal.table('lifecycles').get(resident.id)
    if (row?.phase === 'archiving' || row?.phase === 'restoring') return row.phase
    if (resident.state === 'archived') return 'archived'
    return this.pendingCreation(resident.id) === undefined ? 'active' : 'creating'
  }

  /**
   * Whether a page creation request is the persona page of an agent created here.
   * The journal row is stored before the page, so the first snapshot that holds the page already matches.
   * @param creationRequestId - the page's creation request identity.
   * @returns true for the persona page of a journaled creation.
   */
  isPersonaCreation(creationRequestId: string): boolean {
    return creationRequestId.startsWith(PERSONA_REQUEST_PREFIX)
      && this.journal.table('creations').get(creationRequestId.slice(PERSONA_REQUEST_PREFIX.length)) !== undefined
  }

  /**
   * Find the persona page a live operation's approval is bound to.
   * @param operation - approved operation.
   * @param residentId - approved agent.
   * @returns the page, or undefined when no unfinished operation of that kind exists.
   */
  approvedPage(operation: AgentOperation, residentId: ResidentId): PageRef | undefined {
    if (operation === 'create') return this.pendingCreation(residentId)?.[1].personaPage
    const phase = operation === 'archive' ? 'archiving' : 'restoring'
    if (this.journal.table('lifecycles').get(residentId)?.phase !== phase) return undefined
    return this.ctx.residents.get(residentId)?.charter.personaPage
  }

  /**
   * Create an agent, or resume the creation this request id started.
   * @param actor - authorized human.
   * @param request - validated request.
   * @returns the created agent.
   */
  create(actor: AgentActor, request: CreateAgentRequest): Promise<CreateAgentResult> {
    const creator = actor.origin.kind === 'agent' ? actor.origin.resident : undefined
    const fingerprint = createHash('sha256').update(JSON.stringify([
      actor.spaceId, actor.principal, request.name, request.roleId ?? null, request.model, request.systemPrompt,
      Object.entries(request.pluginPermissions).sort(([left], [right]) => left.localeCompare(right)),
      ...creator === undefined ? [] : [creator],
    ])).digest('hex')
    this.queue.assertOpen()
    // One agent's creations run in order, so its limit check and its journal row cannot interleave.
    const ordered = <T>(work: () => Promise<T>): Promise<T> =>
      creator === undefined ? work() : this.queue.run(`creator:${creator}`, work)
    return ordered(() => this.queue.run(`request:${request.requestId}`, async () => {
      const stored = this.journal.table('creations').get(request.requestId)
      if (stored !== undefined && stored.fingerprint !== fingerprint) throw requestConflict(request.requestId)
      const id = stored?.residentId ?? ResidentId(randomUUID())
      return await this.queue.run(`resident:${id}`, async () => {
        const row = this.journal.table('creations').get(request.requestId)
          ?? { fingerprint, residentId: id, ...creator === undefined ? {} : { creator }, state: 'pending' as const }
        const existing = this.ctx.residents.get(id)
        if (row.state === 'abandoned') throw lifecycleConflict(id, 'archived')
        if (row.state === 'complete' && existing !== undefined && row.personaPage !== undefined) {
          return { residentId: id, personaPageId: row.personaPage.pageId, revision: existing.charterRevision }
        }
        if (this.journal.table('lifecycles').get(id) !== undefined) throw lifecycleConflict(id, 'archive-incomplete')
        mounted(this.ctx.get('humanInbox'), 'approval')
        if (request.roleId !== undefined) this.requireVacancy(actor, request.roleId, id, existing !== undefined)
        let draft: Omit<CharterDraft, 'personaPage'> | undefined
        if (existing === undefined) {
          const resolvedPermissions = await this.requireGrantable(request.pluginPermissions, undefined)
          const resolvedRequest: CreateAgentRequest = { ...request, pluginPermissions: resolvedPermissions }
          this.requireWithinCeiling(actor, resolvedPermissions)
          this.requireCreatorCapacity(actor, request.requestId)
          this.requireModel(request.model)
          draft = this.newCharter(actor, resolvedRequest)
          await this.translate(id, () => this.ctx.residents.validateCharter(draft as Omit<CharterDraft, 'personaPage'>))
          actor.recheck()
        }
        await this.journal.table('creations').put(request.requestId, row)
        const personaPage = row.personaPage ?? await this.createPersonaPage(actor, request)
        const prepared = { ...row, personaPage }
        await this.journal.table('creations').put(request.requestId, prepared)
        actor.recheck()
        const fence = creationFence(request.requestId)
        let resident = existing
        if (resident === undefined) {
          const charter = { ...draft as Omit<CharterDraft, 'personaPage'>, personaPage }
          const grant = await this.approve(actor, agentApprovalTrigger('create', id), request.name)
          try {
            actor.recheck()
            resident = await this.translate(id, () => this.ctx.residents.provision(
              { id, fence, name: request.name, charter }, grant.ref))
          } finally {
            grant.release()
          }
        }
        await this.ensureBudget(resident)
        actor.recheck()
        if (request.roleId !== undefined) await this.assignRole(request.roleId, id)
        actor.recheck()
        await this.controls().releaseOffboardingFence(id, fence)
        await this.journal.table('creations').put(request.requestId, { ...prepared, state: 'complete' })
        return { residentId: id, personaPageId: personaPage.pageId, revision: resident.charterRevision }
      })
    }))
  }

  /**
   * Change an agent's name and configuration in one revision.
   * @param actor - authorized human.
   * @param residentId - agent in the actor's Space.
   * @param request - validated request.
   * @returns the committed revision.
   */
  update(actor: AgentActor, residentId: ResidentId, request: UpdateAgentRequest): Promise<UpdateAgentResult> {
    this.queue.assertOpen()
    return this.queue.run(`resident:${residentId}`, async () => {
      const resident = this.requireResident(residentId)
      const status = this.status(resident)
      if (status !== 'active') throw lifecycleConflict(residentId, refusalOf(status))
      if (resident.charterRevision !== request.expectedRevision) {
        throw revisionConflict(residentId, request.expectedRevision, resident.charterRevision)
      }
      const current = resident.charter.capabilities
      this.requireTargetWithinCeiling(actor, resident)
      let resolvedRequest = request
      if (request.pluginPermissions !== undefined) {
        const resolvedPermissions = await this.requireGrantable(request.pluginPermissions, current)
        this.requireWithinCeiling(actor, resolvedPermissions)
        resolvedRequest = { ...request, pluginPermissions: resolvedPermissions }
      }
      if (request.model !== undefined && request.model !== current?.model) this.requireModel(request.model)
      const capabilities = this.nextCapabilities(current, resolvedRequest)
      actor.recheck()
      const normalizedName = request.name?.trim()
      const patch = capabilities === undefined ? {} : { capabilities }
      const amendmentDigest = charterAmendmentDigest({
        ...(normalizedName === undefined ? {} : { name: normalizedName }),
        ...patch,
      })
      const grant = await this.approve(actor,
        agentApprovalTrigger('update', residentId, request.expectedRevision, amendmentDigest), resident.name)
      try {
        actor.recheck()
        const updated = await this.translate(residentId, () => (
          normalizedName === undefined
            ? this.ctx.residents.amendCharter(residentId, patch, request.expectedRevision, grant.ref)
            : this.ctx.residents.rename(residentId, normalizedName, request.expectedRevision, grant.ref, patch)
        ))
        return { residentId, revision: updated.charterRevision }
      } finally {
        grant.release()
      }
    })
  }

  /**
   * Archive an agent and remove its access. Repeating the call resumes an unfinished archive under a new approval.
   * @param actor - authorized human.
   * @param residentId - agent in the actor's Space.
   * @returns the archived agent.
   */
  archive(actor: AgentActor, residentId: ResidentId): Promise<ArchiveAgentResult> {
    this.queue.assertOpen()
    return this.queue.run(`resident:${residentId}`, async () => {
      const resident = this.requireResident(residentId)
      const row = this.journal.table('lifecycles').get(residentId)
      if (resident.state === 'archived' && (row === undefined || row.phase === 'archived')) {
        return { residentId, status: 'archived', revoked: [] }
      }
      if (actor.origin.kind === 'agent' && actor.origin.resident === residentId) {
        throw forbidden('an agent cannot archive itself')
      }
      this.requireTargetWithinCeiling(actor, resident)
      const offboarding = this.storedOffboardingFence(residentId)
      this.revocation()
      const creation = this.pendingCreation(residentId)
      const fence = row?.fence ?? offboarding ?? (creation === undefined
        ? brandString<OffboardingFenceOwner>(`resident-archive:${residentId}:${randomUUID()}`)
        : creationFence(creation[0]))
      const grant = await this.approve(actor, agentApprovalTrigger('archive', residentId), resident.name)
      try {
        actor.recheck()
        const started: AgentLifecycleRecord = { phase: 'archiving', fence, archive: storedApproval(grant.ref) }
        await this.journal.table('lifecycles').put(residentId, started)
        const revoked = await this.finishArchive(residentId, started, grant.ref)
        return { residentId, status: 'archived', revoked }
      } finally {
        grant.release()
      }
    })
  }

  /**
   * Finish every archive an earlier process started, under its stored approval. A failure is logged and leaves
   * that agent fenced; repeating `archive` retries it.
   */
  async resumeArchives(): Promise<void> {
    const unfinished = [...this.journal.table('lifecycles').entries()].filter(([, row]) => row.phase === 'archiving')
    await Promise.all(unfinished.map(async ([key]) => {
      const residentId = ResidentId(key)
      try {
        await this.queue.run(`resident:${residentId}`, async () => {
          const row = this.journal.table('lifecycles').get(residentId)
          if (row?.phase !== 'archiving' || row.archive === undefined) return
          const isDirect = row.archive.requestId.startsWith(DIRECT_HUMAN_GRANT_PREFIX)
          const resumed = isDirect
            ? this.directGrants.issue(row.archive.principal, agentApprovalTrigger('archive', residentId), row.archive)
            : { ref: { ...row.archive, at: new Date(row.archive.at) }, release: () => {} }
          try {
            await this.finishArchive(residentId, row, resumed.ref)
          } finally {
            resumed.release()
          }
        })
      } catch (error: unknown) {
        this.ctx.logger.error(`resident profile: the archive of agent '${residentId}' is unfinished and the agent stays `
          + `refused. Repeat the archive after repairing the cause: ${String(error)}`)
      }
    }))
  }

  /**
   * Restore an archived agent. No credential grant, scope, or role comes back with it.
   * @param actor - authorized human.
   * @param residentId - agent in the actor's Space.
   * @returns the restored agent.
   */
  restore(actor: AgentActor, residentId: ResidentId): Promise<RestoreAgentResult> {
    this.queue.assertOpen()
    return this.queue.run(`resident:${residentId}`, async () => {
      const resident = this.requireResident(residentId)
      const row = this.journal.table('lifecycles').get(residentId)
      if (row?.phase === 'archiving') throw lifecycleConflict(residentId, 'archive-incomplete')
      if (resident.state !== 'archived' && row?.phase !== 'restoring') {
        if (this.pendingCreation(residentId) !== undefined) throw lifecycleConflict(residentId, 'creation-incomplete')
        return { residentId, status: 'active', revision: resident.charterRevision, regrant: [] }
      }
      this.requireTargetWithinCeiling(actor, resident)
      const revocation = this.revocation()
      const bus = mounted(this.ctx.get('agentBus'), 'revocation')
      const duties = mounted(this.ctx.get('duties'), 'revocation')
      this.requireWorkforceEligibility(residentId)
      const fence = row?.fence ?? brandString<OffboardingFenceOwner>(`resident-restore:${residentId}:${randomUUID()}`)
      const grant = await this.approve(actor, agentApprovalTrigger('restore', residentId), resident.name)
      try {
        actor.recheck()
        await this.journal.table('lifecycles').put(residentId, {
          phase: 'restoring', fence, archive: row?.archive, restore: storedApproval(grant.ref),
        })
        await this.translate(residentId, () => this.controls().fenceOffboarding(residentId, fence))
        if (this.requireResident(residentId).state === 'archived') {
          await this.translate(residentId, () => this.ctx.residents.reactivate(residentId,
            { approvedBy: grant.ref, reason: 'Restored by the organization owner' }))
        }
        // An agent archived without revocation could still hold grants; remove them before it is admitted again.
        await revocation.revoke(residentId, () => grant.ref, () => { actor.recheck() })
        const restored = this.requireResident(residentId)
        await this.ensureBudget(restored)
        await bus.restoreResident(residentId)
        await duties.resume(residentId, { kind: 'human', principal: actor.principal })
        this.requireWorkforceEligibility(residentId)
        actor.recheck()
        await this.controls().releaseOffboardingFence(residentId, fence)
        await this.journal.table('lifecycles').delete(residentId)
        return {
          residentId, status: 'active', revision: this.requireResident(residentId).charterRevision,
          regrant: await this.regrantList(residentId),
        }
      } finally {
        grant.release()
      }
    })
  }

  /**
   * Run the steps of an archive that follow its durable fence and report what each one changed. A resumed archive
   * reports only the work still left, because finished steps leave nothing of the agent's to change.
   */
  private async finishArchive(residentId: ResidentId, row: AgentLifecycleRecord, approval: ApprovalRef): Promise<RevokedItem[]> {
    const revocation = this.revocation()
    const duties = mounted(this.ctx.get('duties'), 'revocation')
    const before = this.requireResident(residentId)
    const revoked: RevokedItem[] = []
    const report = (kind: RevokedItem['kind'], outcome: RevokedItem['outcome'], count: number): void => {
      if (count > 0) revoked.push({ kind, outcome, count })
    }
    const grants = this.activeGrants(residentId)
    // The durable fence comes first: from here the agent is refused however the remaining steps end.
    await this.translate(residentId, () => revocation.freezeAndDrain(residentId, row.fence))
    await duties.pause(residentId, 'The agent was archived', { kind: 'human', principal: approval.principal })
    report('duties', 'paused', before.charter.duties.length)
    // Rules and follow-ups are paused while the agent still holds the access their owners recheck.
    revoked.push(...await runArchiveCascade(this.ctx, residentId, { principal: approval.principal }))
    if (before.state !== 'archived') {
      await revocation.revoke(residentId, () => approval)
      report('credential-grants', 'revoked', grants)
      report('scopes', 'revoked', before.charter.scopes.length)
    }
    const ledger = this.ctx.get('budget')
    const account = ledger?.accountFor({ kind: 'resident', ref: residentId })
    if (ledger !== undefined && account !== undefined && account.closed !== true) {
      await ledger.closeAccount(account.id)
      report('budget', 'revoked', 1)
    }
    report('roles', 'revoked', await this.endAssignments(residentId))
    if (this.requireResident(residentId).state !== 'archived') await this.ctx.residents.archive(residentId, approval)
    const creation = this.pendingCreation(residentId)
    if (creation !== undefined) {
      await this.journal.table('creations').put(creation[0], { ...creation[1], state: 'abandoned' })
    }
    await this.journal.table('lifecycles').put(residentId, { ...row, phase: 'archived' })
    return revoked
  }

  private activeGrants(residentId: ResidentId): number {
    return mounted(this.ctx.get('workforceCredentialGrants'), 'revocation').grantsFor(residentId).filter(grant => grant.state === 'active').length
  }

  /** What a restored agent lacks: revoked credentials, cleared scopes, vacated roles, and paused follow-ups. */
  private async regrantList(residentId: ResidentId): Promise<RegrantItem[]> {
    const items: RegrantItem[] = []
    const grants = mounted(this.ctx.get('workforceCredentialGrants'), 'revocation').grantsFor(residentId).length
    if (grants > 0) items.push({ kind: 'credential-grants', action: 'grant-again', count: grants })
    items.push({ kind: 'scopes', action: 'grant-again' })
    const org = mounted(this.ctx.get('org'), 'organization')
    const roles = org.circles(true).flatMap(circle => org.roles(circle.id)).filter((role) => {
      const history = org.assignments(role.id)
      return history.some(entry => entry.until !== undefined && entry.member.kind === 'agent' && entry.member.resident === residentId)
        && !history.some(entry => entry.until === undefined)
    }).length
    if (roles > 0) items.push({ kind: 'roles', action: 'grant-again', count: roles })
    const sessions = new Set<string>(this.ctx.residents.threads(residentId).map(thread => thread.sessionId))
    const paused = (await this.ctx.get('schedule')?.catalog() ?? [])
      .filter(entry => sessions.has(entry.sessionId) && entry.status === 'active' && entry.paused === true).length
    if (paused > 0) items.push({ kind: 'schedules', action: 'resume', count: paused })
    const rules = (this.ctx.get('automations')?.list() ?? [])
      .filter(rule => rule.authorizer === residentId && !rule.enabled && rule.origin.kind === 'native').length
    if (rules > 0) items.push({ kind: 'automations', action: 'resume', count: rules })
    return items
  }

  private async endAssignments(residentId: ResidentId): Promise<number> {
    const org = mounted(this.ctx.get('org'), 'organization')
    const holds = (roleId: RoleId): boolean => org.assignments(roleId).some(assignment => assignment.until === undefined
      && assignment.member.kind === 'agent' && assignment.member.resident === residentId)
    let ended = 0
    for (const circle of org.circles(true)) {
      for (const role of org.roles(circle.id)) {
        if (!holds(role.id)) continue
        await org.endAssignment(role.id, () => {
          if (!holds(role.id)) throw new Error(`role '${role.id}' changed members while its agent was being archived`)
        })
        ended++
      }
    }
    return ended
  }

  /**
   * Read the fence of a stored `offboarding` record. Restart reconciliation holds that fence under the record's
   * approval, so archiving must reuse its owner. A record without a recorded human approval refuses the archive.
   */
  private storedOffboardingFence(residentId: ResidentId): OffboardingFenceOwner | undefined {
    const record = this.ctx.get('workforce')?.record(residentId)
    if (record?.state !== 'offboarding') return undefined
    const approved = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'offboarding')
    if (approved?.kind !== 'transition' || approved.by.kind !== 'human' || approved.approvalRequestId === undefined) {
      throw lifecycleConflict(residentId, 'offboarding')
    }
    return brandString<OffboardingFenceOwner>(approved.approvalRequestId)
  }

  private requireWorkforceEligibility(residentId: ResidentId): void {
    const admission = mounted(this.ctx.get('workforceAdmission'), 'revocation')
    if (admission.refusal(residentId, 'thread') !== undefined) throw lifecycleConflict(residentId, 'workforce-refused')
  }

  private pendingCreation(residentId: ResidentId) {
    return [...this.journal.table('creations').entries()]
      .find(([, row]) => row.residentId === residentId && row.state === 'pending')
  }

  private requireResident(residentId: ResidentId): ResidentView {
    return mounted(this.ctx.residents.get(residentId), 'journal')
  }

  private revocation() {
    return mounted(this.ctx.get('residentRevocation'), 'revocation')
  }

  private controls() {
    return mounted(this.ctx.get('residentControls'), 'revocation')
  }

  /**
   * Issue the approval the charter resolvers verify. A direct authenticated human manager receives a single-use
   * in-process grant (never a synthetic Inbox approval). A member-tool call posts a request draft and waits for an
   * authentic human decision in the Inbox. An agent actor's operation was already authorized by its workforce
   * autonomy and posts a brief to the accountable owner, accepted only while the charter still grants that level.
   */
  private async approve(
    actor: AgentActor,
    trigger: string,
    title: string,
  ): Promise<{ readonly ref: ApprovalRef; readonly release: () => void }> {
    actor.recheck()
    if (actor.origin.kind === 'human') {
      return this.directGrants.issue(actor.principal, trigger)
    }
    if (actor.origin.kind === 'agent') {
      const inbox = mounted(this.ctx.get('humanInbox'), 'approval')
      const item = await inbox.post({
        kind: 'brief', from: { kind: 'agent', resident: actor.origin.resident }, to: [actor.principal], title,
        body: trigger, section: AGENT_APPROVAL_SECTION, basis: { trigger },
      })
      const posted = mounted(inbox.audit(item.id).find(entry => entry.action === 'posted'), 'approval')
      return { ref: { kind: 'human', principal: actor.principal, at: new Date(posted.at), requestId: item.id }, release: () => {} }
    }
    return { ref: await this.memberDecision(actor, trigger, title), release: () => {} }
  }

  /**
   * The approval of a model tool call in a member's Session. The call posts the request to the accountable owner and
   * never decides it: it stops with `approval-required` until the owner decides in the Inbox, and a repeat of the call
   * with the same request id continues with that decision.
   */
  private async memberDecision(actor: AgentActor, trigger: string, title: string): Promise<ApprovalRef> {
    const inbox = mounted(this.ctx.get('humanInbox'), 'approval')
    const human = { kind: 'human' as const, principal: actor.principal }
    let item: HumanInboxItem | undefined
    for (let offset = 0; item === undefined; offset += APPROVAL_SCAN_PAGE) {
      const page = inbox.list(actor.principal, AGENT_APPROVAL_SECTION, { offset, limit: APPROVAL_SCAN_PAGE })
      item = page.items.find(entry => entry.basis.trigger === trigger && entry.kind === 'draft'
        && entry.from.kind === 'human' && entry.from.principal === actor.principal)
      if (offset + APPROVAL_SCAN_PAGE >= page.total) break
    }
    item ??= await inbox.post({
      kind: 'draft', from: human, to: [actor.principal], title, body: trigger,
      section: AGENT_APPROVAL_SECTION, basis: { trigger },
    })
    if (item.state === 'open') throw approvalRequired(item.id)
    const decision = inbox.audit(item.id).find(entry => entry.action === 'approved')
    if (decision === undefined) throw forbidden('the accountable owner did not approve this operation')
    actor.recheck()
    return { ...human, at: new Date(decision.at), requestId: item.id }
  }

  /** The permissions an agent origin may hand out: its own. Human and member-tool origins have no ceiling. */
  private ceilingOf(actor: AgentActor): Readonly<Record<string, AgentPluginPermission>> | undefined {
    if (actor.origin.kind !== 'agent') return undefined
    const capabilities = this.requireResident(actor.origin.resident).charter.capabilities
    return capabilities === undefined ? {} : resolvePluginPermissions(capabilities)
  }

  /** The first requested permission above the ceiling, or undefined when every one is within it. */
  private exceedingCeiling(
    ceiling: Readonly<Record<string, AgentPluginPermission>>, requested: Readonly<Record<string, AgentPluginPermission>>,
  ): { readonly id: string; readonly permission: AgentPluginPermission } | undefined {
    const level = (permission: AgentPluginPermission): number => PLUGIN_PERMISSIONS.indexOf(permission)
    for (const [id, permission] of Object.entries(requested)) {
      const held = Object.hasOwn(ceiling, id) ? ceiling[id] : undefined
      if (held === undefined || level(permission) > level(held)) return { id, permission }
    }
    return undefined
  }

  /** Refuse a permission above the creating agent's own, so nobody grants more than they hold. */
  private requireWithinCeiling(actor: AgentActor, requested: Readonly<Record<string, AgentPluginPermission>>): void {
    const ceiling = this.ceilingOf(actor)
    if (ceiling === undefined) return
    const exceeding = this.exceedingCeiling(ceiling, requested)
    if (exceeding !== undefined) {
      throw invalidAgent('pluginPermissions', `'${exceeding.id}' cannot be granted '${exceeding.permission}': the creating agent does not hold that much`, exceeding.id)
    }
  }

  /** An agent origin may only change an agent whose current permissions are inside its own. */
  private requireTargetWithinCeiling(actor: AgentActor, target: ResidentView): void {
    const ceiling = this.ceilingOf(actor)
    if (ceiling === undefined) return
    const held = target.charter.capabilities === undefined ? {} : resolvePluginPermissions(target.charter.capabilities)
    if (this.exceedingCeiling(ceiling, held) !== undefined) throw forbidden('the agent holds permissions the acting agent does not')
  }

  private requireVacancy(actor: AgentActor, roleId: string, residentId: ResidentId, stored: boolean): void {
    const org = mounted(this.ctx.get('org'), 'organization')
    // Assigning a role is an organization change, which only the organization owner makes.
    if (!org.isOwner(actor.principal)) throw forbidden('only the organization owner can assign a role')
    const held = stored ? residentId : undefined
    const role = org.role(brandString<RoleId>(roleId))
    if (role === undefined || org.circle(role.circleId) === undefined) throw roleUnavailable(roleId, 'not-found', held)
    const open = org.assignments(role.id).find(assignment => assignment.until === undefined)
    if (open !== undefined && !(open.member.kind === 'agent' && open.member.resident === residentId)) {
      throw roleUnavailable(roleId, 'occupied', held)
    }
  }

  private async assignRole(roleId: string, residentId: ResidentId): Promise<void> {
    const org = mounted(this.ctx.get('org'), 'organization')
    const id = brandString<RoleId>(roleId)
    const open = () => org.assignments(id).find(assignment => assignment.until === undefined)
    if (open() === undefined) {
      try {
        await org.assignVacant(id, { kind: 'agent', resident: residentId })
      } catch (error: unknown) {
        if (open() === undefined) throw error
      }
    }
    const holder = open()?.member
    if (holder?.kind !== 'agent' || holder.resident !== residentId) throw roleUnavailable(roleId, 'occupied', residentId)
  }

  /**
   * A permission is accepted when the catalog offers the plugin (clamping above-max levels downward and accepting
   * lower levels such as `'read'` on write-only plugins), when it is a configured MCP server, an installed
   * skill/prompt bundle, or when the agent already holds the plugin at that level or higher.
   * Capability aliases (`files`, `shell`, `web`, etc.) expand to their matching catalog plugins.
   */
  private async requireGrantable(
    requested: Readonly<Record<string, AgentPluginPermission>>, current: AgentCapabilityConfig | undefined,
  ): Promise<Record<string, AgentPluginPermission>> {
    if (Object.keys(requested).length === 0) return {}
    const catalog = await readPluginCatalog(this.ctx, this.defaults.presetId, this.defaults.supportPlugins)
    const expanded = expandCapabilityPermissions(requested, catalog)
    const offered = new Map(catalog.plugins.map(plugin => [plugin.id, plugin.permissions]))
    const configuredMcp = configuredMcpServers(this.ctx)
    const nonToolBundles = new Set<string>(
      catalog.unavailable
        .filter(item => item.kind === 'preset' && item.reason === 'no-attested-tools')
        .map(item => item.id),
    )
    const rawPluginManager: unknown = this.ctx.get('pluginManager' as string)
    if (typeof rawPluginManager === 'object' && rawPluginManager !== null
      && 'listBundles' in rawPluginManager && typeof rawPluginManager.listBundles === 'function') {
      const bundles = await Promise.resolve(
        Reflect.apply(rawPluginManager.listBundles, rawPluginManager, []) as readonly {
          readonly name?: unknown
          readonly installed?: unknown
          readonly enabled?: unknown
          readonly rows?: readonly { readonly moduleName?: unknown }[]
        }[],
      )
      for (const bundle of bundles) {
        if (typeof bundle.name !== 'string' || bundle.name === '') continue
        if (bundle.installed !== true && bundle.enabled !== true) continue
        const rows: readonly unknown[] = Array.isArray(bundle.rows) ? bundle.rows : []
        const uiOnly = rows.length > 0 && rows.every((row) => {
          if (typeof row !== 'object' || row === null || !('moduleName' in row)) return false
          return typeof row.moduleName === 'string' && row.moduleName.includes('client-ui')
        })
        if (!uiOnly) nonToolBundles.add(bundle.name)
      }
    }
    const held = current === undefined ? {} : resolvePluginPermissions(current)
    const level = (permission: AgentPluginPermission): number => PLUGIN_PERMISSIONS.indexOf(permission)
    const normalized: Record<string, AgentPluginPermission> = {}
    for (const [id, permission] of Object.entries(expanded)) {
      const available = offered.get(id)
      if (available !== undefined) {
        if (available.includes(permission)) {
          normalized[id] = permission
        } else {
          const maxRank = level(permission)
          const fitting = available.filter(candidate => level(candidate) <= maxRank)
          normalized[id] = fitting.sort((left, right) => level(right) - level(left))[0] ?? permission
        }
        continue
      }
      if (id.startsWith(MCP_PLUGIN_PREFIX) && configuredMcp.has(id.slice(MCP_PLUGIN_PREFIX.length))) {
        normalized[id] = permission
        continue
      }
      const kept = Object.hasOwn(held, id) ? held[id] : undefined
      if (kept !== undefined && level(permission) <= level(kept)) {
        normalized[id] = permission
        continue
      }
      if (nonToolBundles.has(id)) {
        normalized[id] = permission
        continue
      }
      throw invalidAgent('pluginPermissions', `'${id}' cannot be granted '${permission}' on this Host`, id)
    }
    return normalized
  }

  private requireModel(model: string): void {
    const llm = mounted(this.ctx.get('llm'), 'model')
    const split = model.indexOf('/')
    const provider = model.slice(0, split)
    if (split <= 0 || split === model.length - 1 || !llm.listProviders().some(entry => entry.id === provider)) {
      throw invalidAgent('model', 'Select a model as provider/model from a provider this Host has configured')
    }
  }

  private nextCapabilities(
    current: AgentCapabilityConfig | undefined, request: UpdateAgentRequest,
  ): AgentCapabilityConfig | undefined {
    const { model, systemPrompt, pluginPermissions } = request
    if (model === undefined && systemPrompt === undefined && pluginPermissions === undefined) return undefined
    if (current === undefined) {
      if (model === undefined || systemPrompt === undefined || pluginPermissions === undefined) {
        throw invalidAgent('model', 'This agent has no stored configuration; save its model, system prompt, and plugins together')
      }
      return this.capabilities(model, systemPrompt, pluginPermissions)
    }
    const edited = { ...current, ...model === undefined ? {} : { model }, ...systemPrompt === undefined ? {} : { systemPrompt } }
    return pluginPermissions === undefined ? edited
      : this.capabilities(edited.model, edited.systemPrompt, pluginPermissions, current.skills)
  }

  /** Plugin permissions are the whole selection; an empty skill list then admits every skill the skill plugin sees. */
  private capabilities(
    model: string,
    systemPrompt: string,
    pluginPermissions: Readonly<Record<string, AgentPluginPermission>>,
    skills: readonly string[] = [],
  ): AgentCapabilityConfig {
    const ids = Object.keys(pluginPermissions).sort()
    return {
      model,
      systemPrompt,
      skills: [...skills],
      mcpServers: ids.filter(id => id.startsWith(MCP_PLUGIN_PREFIX)).map(id => id.slice(MCP_PLUGIN_PREFIX.length)),
      plugins: [...new Set([
        ...this.defaults.supportPlugins, ...ids.filter(id => !id.startsWith(MCP_PLUGIN_PREFIX)),
      ])],
      pluginPermissions: { ...pluginPermissions },
    }
  }

  /** The unarchived agents an agent created, not counting the creation a request id already stands for. */
  private createdBy(creator: ResidentId, requestId: string): ResidentView[] {
    return [...this.journal.table('creations').entries()]
      .filter(([key, row]) => key !== requestId && row.creator === creator && row.state !== 'abandoned')
      .flatMap(([, row]) => this.ctx.residents.get(row.residentId) ?? [])
      .filter(resident => resident.state !== 'archived')
  }

  /** Refuse a creation by an agent that already created its configured number of agents. */
  private requireCreatorCapacity(actor: AgentActor, requestId: string): void {
    if (actor.origin.kind !== 'agent') return
    const { maxAgentsPerCreator } = this.defaults
    if (this.createdBy(actor.origin.resident, requestId).length >= maxAgentsPerCreator) {
      throw creatorLimit(actor.origin.resident, maxAgentsPerCreator)
    }
  }

  /**
   * What a new agent may hold, so nobody grants more than they hold. A human origin hands out the deployment
   * defaults. An agent origin caps each autonomy class at its own level and the daily cost limit at what remains of
   * its own after the agents it already created.
   */
  private grantsOf(actor: AgentActor, requestId: string): Pick<CharterDraft, 'autonomy' | 'budget'> {
    const autonomy = currentAutonomy(this.defaults)
    const budget = { dailyCostLimitUsd: this.defaults.dailyCostLimitUsd }
    if (actor.origin.kind !== 'agent') return { autonomy, budget }
    const creator = this.requireResident(actor.origin.resident)
    const lower = (action: ActionClass): AutonomyLevel => Math.min(autonomy[action], creator.charter.autonomy[action]) as AutonomyLevel
    const delegated = this.createdBy(creator.id, requestId)
      .reduce((sum, resident) => sum + (resident.charter.budget.dailyCostLimitUsd ?? this.defaults.dailyCostLimitUsd), 0)
    const held = creator.charter.budget.dailyCostLimitUsd ?? this.defaults.dailyCostLimitUsd
    return {
      autonomy: Object.fromEntries(ACTION_CLASSES.map(action => [action, lower(action)])) as Record<ActionClass, AutonomyLevel>,
      budget: { dailyCostLimitUsd: Math.min(budget.dailyCostLimitUsd, Math.max(0, Math.round((held - delegated) * 1e6) / 1e6)) },
    }
  }

  /** A new agent gets deployment limits capped by its creator: no scope, duty, credential, or role comes from the request. */
  private newCharter(actor: AgentActor, request: CreateAgentRequest): Omit<CharterDraft, 'personaPage'> {
    const { autonomy, budget } = this.grantsOf(actor, request.requestId)
    return {
      capabilities: this.capabilities(request.model, request.systemPrompt, request.pluginPermissions),
      purpose: '',
      domains: [],
      accountabilities: [],
      duties: [],
      autonomy,
      budget,
      scopes: [],
      escalation: [{ kind: 'human', principal: actor.principal }],
      quietHours: [],
      presetId: this.defaults.presetId,
      kpis: [],
    }
  }

  private async createPersonaPage(actor: AgentActor, request: CreateAgentRequest): Promise<PageRef> {
    const { page } = await this.ctx.spaceRegistry.createPage({
      requestId: `${PERSONA_REQUEST_PREFIX}${request.requestId}`, actorId: actor.principal, spaceId: actor.spaceId,
      title: request.name, kind: 'organization', organizationRole: 'index', bodyKind: 'prose', mediaType: 'text/markdown', text: '',
    }, () => { actor.standing() })
    return { spaceId: actor.spaceId, pageId: page.id }
  }

  private async ensureBudget(resident: ResidentView): Promise<void> {
    const ledger = this.ctx.get('budget')
    if (ledger === undefined) return
    let account = ledger.accountFor({ kind: 'resident', ref: resident.id })
    if (account === undefined) {
      const { limitsFromDaily } = await import('@moonweaveai/orsus-experimental-budget')
      const limits = limitsFromDaily(resident.charter.budget.dailyCostLimitUsd ?? this.defaults.dailyCostLimitUsd,
        this.defaults)
      if (limits === undefined) throw invalidAgent('charter', 'The configured agent budget is too large to record')
      account = await ledger.createAccount({
        id: brandString<BudgetAccountId>(`budget-${resident.id}`), owner: { kind: 'resident', ref: resident.id }, ...limits,
      })
    }
    if (account.closed === true) await ledger.reopenAccount(account.id)
  }

  /** Turn the resident registry's expected refusals into Remote refusals; anything else stays an internal failure. */
  private async translate<T>(residentId: ResidentId, run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error: unknown) {
      const cause = error instanceof Error && error.cause instanceof ResidentLimitReached ? error.cause : error
      if (cause instanceof ResidentLimitReached) throw agentLimit(cause.limit)
      if (cause instanceof CharterRevisionConflict) throw revisionConflict(residentId, cause.expected, cause.current)
      if (cause instanceof ResidentOffboardingFenceConflict) throw lifecycleConflict(residentId, 'offboarding')
      if (cause instanceof CharterInvalid || cause instanceof ResidentInputInvalid) throw invalidAgent('charter', cause.message)
      if (cause instanceof CharterVerificationFailed) throw agentUnavailable('approval')
      throw error
    }
  }
}

/**
 * Require a value another Host plugin provides.
 * @returns the value.
 * @throws RemoteError `resident-profile/agent-unavailable` when it is absent.
 */
function mounted<T>(value: T | undefined, capability: AgentCapabilityName): T {
  if (value === undefined) throw agentUnavailable(capability)
  return value
}

function creationFence(requestId: string): OffboardingFenceOwner {
  return brandString<OffboardingFenceOwner>(`resident-create:${requestId}`)
}

function storedApproval(approval: ApprovalRef): ApprovalRecord {
  return { kind: 'human', principal: approval.principal, at: approval.at.getTime(), requestId: approval.requestId }
}

function refusalOf(status: Exclude<AgentStatus, 'active'>) {
  switch (status) {
    case 'creating': return 'creation-incomplete' as const
    case 'archiving': return 'archive-incomplete' as const
    case 'restoring': return 'restore-incomplete' as const
    case 'archived': return 'archived' as const
  }
}
