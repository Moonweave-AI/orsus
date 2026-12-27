/**
 * Host controller for agent management, resident profiles, and memory corrections.
 * Authenticates callers through Space member peer bindings and verifies persona page grants.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller
 */

import type {} from '@moonweaveai/cordis-plugin-loader'
import type {} from '@moonweaveai/orsus-skill'
import type {} from '@moonweaveai/orsus-experimental-duty'
import { Context, Service } from '@moonweaveai/cordis'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-experimental-budget'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import { FactId, MemoryError, type MemoryActor, type MemoryFact } from '@moonweaveai/orsus-experimental-memory'
import {
  MAIN_TOPIC_KEY, PLUGIN_PERMISSIONS, ResidentId, residentBindingForSession, resolvePluginPermissions, type ResidentView,
} from '@moonweaveai/orsus-experimental-resident'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import { verifiedSpaceMember, type VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import { brandString } from '@moonweaveai/orsus-brand'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type { HeartbeatTickRecord } from '@moonweaveai/orsus-experimental-heartbeat'
import {
  instructionLines, readWorksAlone, WORKS_ALONE_LINE_CHARS, WORKS_ALONE_MAX_LINES, WORKS_ALONE_REASONS, writeWorksAlone,
} from './works-alone.ts'
import { activityOf } from './agent-activity.ts'
import { AgentStates } from './agent-state.ts'
import { registerAgentDirectory } from './agent-directory.ts'
import {
  agentApprovalTrigger, charterAmendmentDigest, DIRECT_HUMAN_GRANT_PREFIX, DirectHumanGrantStore, registerCharterAccess,
} from './charter-access.ts'
import { agentJournalDomainSpec } from './agent-journal.ts'
import { AgentLifecycle, type AgentActor } from './agent-lifecycle.ts'
import type { AgentLifecycleService, AgentManagementService, AgentManager } from './agent-lifecycle-service.ts'
import { Config } from './config.ts'
import { readPluginCatalog } from './plugin-catalog.ts'
import { dailySpend, modelUsage, visibleRoles } from './roster.ts'
import {
  agentUnavailable,
  factNotFound,
  forbidden,
  residentNotFound,
  unauthenticated,
} from './errors.ts'
import type {
  AgentActivity,
  AgentAssignment,
  AgentStatesFrame,
  AgentStateView,
  AgentPluginPermission,
  AgentRoster,
  ArchiveAgentRequest,
  ArchiveAgentResult,
  CreateAgentRequest,
  CreateAgentResult,
  PluginCatalog,
  RestoreAgentRequest,
  RestoreAgentResult,
  RosterAgent,
  SetAgentAssignmentRequest,
  UpdateAgentRequest,
  UpdateAgentResult,
  CorrectFactRequest,
  CorrectFactResult,
  GetProfileRequest,
  ListFactsRequest,
  OpenResidentThreadRequest,
  OpenResidentThreadResult,
  ResidentFactPage,
  ResidentFactView,
  ResidentProfileRun,
  ResidentProfileView,
  SetResidentPausedRequest,
  SetResidentPausedResult,
  SetWorksAloneRequest,
  TryWorksAloneResult,
  WorksAloneLook,
  WorksAloneSettings,
  WorksAloneView,
} from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './config.ts'
export * from './works-alone.ts'
export { AgentStates, BUILTIN_AGENT_STATE_ID, type AgentStateLimits } from './agent-state.ts'
export type { AgentLifecycleService, AgentManagementService, AgentManager, OwnerCreateAgentRequest } from './agent-lifecycle-service.ts'
export { PERMISSION_PRESET_IDS, permissionPresets } from './permission-presets.ts'
export { CAPABILITY_PLUGIN_MAP, KNOWN_AGENT_CAPABILITY_PLUGINS, capabilityOfPlugin, expandCapabilityPermissions } from './plugin-catalog.ts'
export {
  AGENT_APPROVAL_SECTION, agentApprovalTrigger, charterAmendmentDigest, verifyCharterAmendmentTrigger, type AgentOperation,
} from './charter-access.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Agent lifecycle for agent callers: create, configure, retire, and restore inside the caller's own grants. */
    agentLifecycle: AgentLifecycleService
    /** What each agent is doing now; the one source every surface reads. */
    agentStates: AgentStates
    /** Agent lifecycle for a human member who may manage agents. */
    agentManagement: AgentManagementService
  }
}

/** How often a followed state list is re-read when no event announced a change. */
const AGENT_STATE_RECHECK_MS = 2000

/** The services required by {@link ResidentProfileController}. */
export const inject = ['spaceRegistry', 'residents', 'residentBindings', 'memory', 'storageDomain']

/**
 * Controller exposing Typert Remote RPC endpoints for agent management, the member roster, resident profiles, and
 * memory facts under the `residentProfile` namespace.
 */
export class ResidentProfileController extends TypertRemoteService {
  static readonly inject = inject
  static readonly Config = Config

  private readonly config: Config
  private readonly directGrants = new DirectHumanGrantStore()
  private lifecycle: AgentLifecycle | undefined
  private states!: AgentStates
  private readonly lookedOnChange = new Map<ResidentId, number>()

  /**
   * Initialize the resident profile controller.
   * @param ctx - Host context containing the required services.
   * @param config - validated agent defaults; the plugin loader applies {@link Config} before construction.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'residentProfile')
    this.config = config
    registerCharterAccess(ctx, {
      approvedPage: (operation, residentId) => this.lifecycle?.approvedPage(operation, residentId),
      drain: async () => { await this.lifecycle?.drain() },
      directGrants: this.directGrants,
    })
  }

  /** Open the lifecycle journal and resume unfinished archives once their enforcement services are mounted. */
  protected async [Service.init](): Promise<void> {
    const journal = await this.ctx.storageDomain.open(agentJournalDomainSpec)
    const lifecycle = new AgentLifecycle(this.ctx, this.config.agentDefaults, journal, this.directGrants)
    this.ctx.effect(function* () {
      yield () => journal.close()
      // Reverse disposal drains admitted operations while the journal is still open.
      yield () => lifecycle.close()
    }, 'resident profile agent lifecycle')
    this.lifecycle = lifecycle
    const states = new AgentStates(this.ctx, this.config.agentStates, resident => lifecycle.status(resident),
      (viewer, resident) => this.canReadPersona(brandString<VerifiedSpaceMember['principalId']>(viewer), resident))
    states.start()
    this.states = states
    this.ctx.effect(() => this.ctx.provide('agentStates', states), 'shared agent state')
    this.ctx.effect(() => this.ctx.provide('agentLifecycle', this.agentService()), 'agent lifecycle for agents')
    this.ctx.effect(() => this.ctx.provide('agentManagement', this.managementService()), 'agent lifecycle for managing members')
    this.ctx.on('space/changed', ({ spaceId, reason }) => { this.lookOnChange(spaceId, reason) })
    registerAgentDirectory(this.ctx, resident => lifecycle.status(resident),
      (spaceId, request) => this.agentService().createForOwner(spaceId, request))
    // A persona page holds an agent's access grants; it is not a document people browse in the Space.
    this.ctx.effect(() => this.ctx.spaceRegistry.registerNavigationExclusion(
      creationRequestId => lifecycle.isPersonaCreation(creationRequestId)), 'agent persona pages outside Space navigation')
    await this.reconcileLegacyPersonaPages(journal)
    this.ctx.inject(['residentRevocation', 'humanInbox'], () => { void lifecycle.resumeArchives() })
  }

  /**
   * Reclassify legacy persona pages stored as user-facing content docs to `organizationRole: 'index'` so they stay
   * hidden from Space document listings. Idempotent across restarts.
   */
  private async reconcileLegacyPersonaPages(
    journal: Domain<typeof agentJournalDomainSpec>,
  ): Promise<void> {
    const candidateIds = new Set<string>()
    for (const resident of this.ctx.residents.list()) {
      candidateIds.add(resident.charter.personaPage.pageId)
    }
    for (const [, row] of journal.table('creations').entries()) {
      if (row.personaPage !== undefined) candidateIds.add(row.personaPage.pageId)
    }
    for (const pageId of candidateIds) {
      const page = this.ctx.spaceRegistry.getPage(pageId)
      if (page === undefined || page.lifecycle === 'purged') continue
      if (page.kind === 'content' && (page.organizationRole === null || page.organizationRole === 'folder')) {
        await this.ctx.spaceRegistry.updatePage(page.id, { organizationRole: 'index' })
      }
    }
  }

  /**
   * List the plugins that can be granted to an agent, from the Host's live tool registry.
   * @param signal - optional cancellation signal.
   * @returns grantable plugins and what cannot be granted.
   */
  @Remote
  async pluginCatalog(signal?: AbortSignal): Promise<PluginCatalog> {
    signal?.throwIfAborted()
    const requester = this.authenticate()
    this.assertHuman(requester)
    const { presetId, supportPlugins } = this.config.agentDefaults
    const catalog = await readPluginCatalog(this.ctx, presetId, supportPlugins)
    signal?.throwIfAborted()
    this.assertHuman(this.reauthenticate(requester))
    return catalog
  }

  /**
   * List the organization's humans and agents, each with zero or more roles. Archived agents are included.
   * @param signal - optional cancellation signal.
   * @returns the members the viewer may see.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async listRoster(signal?: AbortSignal): Promise<AgentRoster> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    this.assertHuman(member)
    const lifecycle = this.agents()
    const registry = this.ctx.spaceRegistry
    const rolesOf = visibleRoles(this.ctx, member.principalId)
    const humans = registry.listMembers(member.spaceId).flatMap((row) => {
      const principal = registry.getPrincipal(row.principalId)
      if (row.status !== 'active' || (principal?.kind !== 'local-user' && principal?.kind !== 'account')) return []
      return [{
        principalId: row.principalId, name: principal.displayName, spaceRole: row.role,
        roles: rolesOf({ kind: 'human', principal: row.principalId }),
      }]
    })
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const duties = this.ctx.get('duties')
    const agents = this.ctx.residents.list().flatMap((resident): RosterAgent[] => {
      if (resident.charter.personaPage.spaceId !== member.spaceId || !this.canReadPersona(member.principalId, resident)) return []
      const model = resident.charter.capabilities?.model
      return [{
        residentId: resident.id,
        name: resident.name,
        status: lifecycle.status(resident),
        frozen: this.ctx.get('residentControls')?.isResidentFrozen(resident.id) === true,
        revision: resident.charterRevision,
        personaPageId: resident.charter.personaPage.pageId,
        ...model === undefined ? {} : { model },
        ...duties === undefined ? {} : { paused: duties.isPaused(resident.id) },
        roles: rolesOf({ kind: 'agent', resident: resident.id }),
        ...dailySpend(this.ctx, resident, today.getTime()),
      }]
    })
    return { humans, agents, canManage: this.canManage(member) }
  }

  /**
   * Create an agent with its configuration and, optionally, one vacant role. Repeat a failed call with the same
   * request id and fields to resume it; until it succeeds the agent is refused every use.
   * @param request - creation request.
   * @param signal - cancels before the operation starts.
   * @returns the created agent.
   */
  @Remote
  async createAgent(request: CreateAgentRequest, signal?: AbortSignal): Promise<CreateAgentResult> {
    signal?.throwIfAborted()
    return await this.createAgentFor(this.manager(), request)
  }

  private async createAgentFor(actor: ReturnType<ResidentProfileController['manager']>, request: CreateAgentRequest): Promise<CreateAgentResult> {
    assertKeys(request, ['requestId', 'name', 'roleId', 'model', 'systemPrompt', 'pluginPermissions'])
    assertCreation(request)
    if (request.roleId !== undefined) assertBounded(request.roleId, 'roleId', MAX_ID_LENGTH)
    return await this.refreshing(actor, this.agents().create(actor, { ...request, name: request.name.trim() }))
  }

  /**
   * Change an agent's name, model, system prompt, or plugin permissions at the revision the editor read.
   * @param request - changed fields.
   * @param signal - cancels before the operation starts.
   * @returns the committed revision.
   */
  @Remote
  async updateAgent(request: UpdateAgentRequest, signal?: AbortSignal): Promise<UpdateAgentResult> {
    signal?.throwIfAborted()
    const actor = this.manager()
    assertKeys(request, ['residentId', 'expectedRevision', 'name', 'model', 'systemPrompt', 'pluginPermissions'])
    assertUpdate(request)
    const resident = this.managed(request.residentId)
    return await this.agents().update(actor, resident.id,
      request.name === undefined ? request : { ...request, name: request.name.trim() })
  }

  /**
   * Archive an agent: refuse it durably, then revoke its credential grants, messaging, approvals, scopes, Space
   * access, budget account, and roles. Repeat a failed call to finish it.
   * @param request - agent to archive.
   * @param signal - cancels before the operation starts.
   * @returns the archived agent.
   */
  @Remote
  async archiveAgent(request: ArchiveAgentRequest, signal?: AbortSignal): Promise<ArchiveAgentResult> {
    signal?.throwIfAborted()
    const actor = this.manager()
    assertKeys(request, ['residentId'])
    return await this.refreshing(actor, this.agents().archive(actor, this.managed(request.residentId).id))
  }

  /**
   * Restore an archived agent without its former credential grants, scopes, or roles. An agent whose Workforce
   * probation failed or whose enrollment ended stays refused.
   * @param request - agent to restore.
   * @param signal - cancels before the operation starts.
   * @returns the restored agent.
   */
  @Remote
  async restoreAgent(request: RestoreAgentRequest, signal?: AbortSignal): Promise<RestoreAgentResult> {
    signal?.throwIfAborted()
    const actor = this.manager()
    assertKeys(request, ['residentId'])
    return await this.refreshing(actor, this.agents().restore(actor, this.managed(request.residentId).id))
  }

  /**
   * Read what every agent the viewer can see is doing now: its state and, while it works, the task.
   * @param signal - optional cancellation signal.
   * @returns one entry per readable agent, oldest first, archived agents included.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async agentActivity(signal?: AbortSignal): Promise<readonly AgentActivity[]> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    this.assertHuman(member)
    return this.activitiesOf(this.agentStateList(member))
  }

  private activitiesOf(states: readonly AgentStateView[]): AgentActivity[] {
    const lifecycle = this.agents()
    const views = new Map(states.map(view => [view.agentId, view]))
    return this.ctx.residents.list().flatMap((resident) => {
      const view = views.get(resident.id)
      const frozen = this.ctx.get('residentControls')?.isResidentFrozen(resident.id) === true
      return view === undefined ? [] : [activityOf(view, lifecycle.status(resident), frozen)]
    })
  }

  /**
   * Follow what every agent the viewer can see is doing now, and what each running Session does. This is the one
   * pushed source every page reads. The first value is the current state; every later value replaces it.
   * @param signal - ends the stream.
   * @returns complete frames, one per change.
   */
  @Remote({ mode: 'stream' })
  async *followAgentStates(signal: AbortSignal): AsyncIterable<AgentStatesFrame> {
    const member = this.authenticate()
    this.assertHuman(member)
    let wake = (): void => {}
    let dirty = false
    const stop = this.states.onChange(() => { dirty = true; wake() })
    const stopped = (): void => { wake() }
    signal.addEventListener('abort', stopped)
    try {
      let last = ''
      while (!signal.aborted) {
        dirty = false
        // A member removed while the stream is open receives nothing more.
        this.assertHuman(member)
        const { agents, sessions } = this.states.snapshot(member.spaceId, member.principalId)
        const body = { agents, activities: this.activitiesOf(agents), sessions }
        const next = JSON.stringify(body)
        if (next !== last) {
          last = next
          yield { revision: this.states.revision, ...body }
        }
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- Both change while the reader handles the yielded list.
        if (dirty || signal.aborted) continue
        // Time limits, pauses, and grants change the answer without an event of their own.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, AGENT_STATE_RECHECK_MS)
          wake = () => { clearTimeout(timer); resolve() }
        })
      }
    }
    finally {
      stop()
      signal.removeEventListener('abort', stopped)
    }
  }

  private agentStateList(member: VerifiedSpaceMember): AgentStateView[] {
    return this.states.list(member.spaceId, member.principalId)
  }

  /**
   * Read the plugin and MCP assignment of one agent. Every agent is a resident, so one read serves the Space
   * directory, Org, and Customize.
   * @param request - agent to read.
   * @param signal - optional cancellation signal.
   * @returns the permission of each plugin or MCP server the agent can use, and the revision to write against.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async getAssignment(request: GetProfileRequest, signal?: AbortSignal): Promise<AgentAssignment> {
    signal?.throwIfAborted()
    assertKeys(request, ['residentId'])
    const resident = this.resolve(this.authenticate(), request.residentId, 'read')
    const capabilities = resident.charter.capabilities
    return {
      residentId: resident.id,
      revision: resident.charterRevision,
      pluginPermissions: capabilities === undefined ? {} : resolvePluginPermissions(capabilities),
    }
  }

  /**
   * Replace the plugin and MCP assignment of one agent at the revision the editor read.
   * @param request - the whole new assignment.
   * @param signal - cancels before the operation starts.
   * @returns the committed revision.
   */
  @Remote
  async setAssignment(request: SetAgentAssignmentRequest, signal?: AbortSignal): Promise<UpdateAgentResult> {
    signal?.throwIfAborted()
    const actor = this.manager()
    assertKeys(request, ['residentId', 'expectedRevision', 'pluginPermissions'])
    assertUpdate(request)
    return await this.agents().update(actor, this.managed(request.residentId).id, request)
  }

  /**
   * Refresh the Space after a lifecycle operation settles: its last step writes only the journal, which decides whether
   * the agent accepts assignments and emits no resident change.
   */
  private async refreshing<Result>(actor: AgentActor, operation: Promise<Result>): Promise<Result> {
    try {
      return await operation
    } finally {
      this.ctx.spaceRegistry.refreshAgentDirectory(actor.spaceId)
    }
  }

  private agents(): AgentLifecycle {
    if (this.lifecycle === undefined) throw agentUnavailable('journal')
    return this.lifecycle
  }

  /** Authenticate a caller who may create, configure, archive, and restore agents. */
  private manager(): AgentActor {
    const member = this.authenticate()
    const standing = (): void => {
      this.assertHuman(member)
      if (!this.canManage(member)) throw forbidden('only the organization owner or an admin can manage agents')
    }
    standing()
    return {
      principal: member.principalId,
      spaceId: member.spaceId,
      origin: { kind: 'human' },
      standing,
      recheck: () => {
        this.reauthenticate(member)
        standing()
      },
    }
  }

  /** Resolve an agent of the caller's Space whose persona page the caller can write. */
  private managed(residentId: string): ResidentView {
    return this.resolve(this.authenticate(), residentId, 'write')
  }

  /**
   * The same authority charter approvals require: the Space owner matching the bound local organization, or an admin
   * of the organization's Space.
   */
  private canManage(member: VerifiedSpaceMember): boolean {
    const role = this.roleOf(member)
    if (role !== 'owner' && role !== 'admin') return false
    const binding = this.ctx.get('localOrganizationSpace')
    const owner = binding?.readOwner()
    return binding === undefined
      || (owner?.spaceId === member.spaceId && (role === 'admin' || owner.principalId === member.principalId))
  }

  private roleOf(member: VerifiedSpaceMember): string | undefined {
    return this.ctx.spaceRegistry.listMembers(member.spaceId)
      .find(row => row.principalId === member.principalId && row.status === 'active')?.role
  }

  /** The human an agent's operation is accountable to: the bound organization owner, else the Space's active owner. */
  private accountableOwner(spaceId: string): string {
    const bound = this.ctx.get('localOrganizationSpace')?.readOwner()
    if (bound?.spaceId === spaceId) return bound.principalId
    const owner = this.ctx.spaceRegistry.listMembers(spaceId).find(row => row.status === 'active' && row.role === 'owner')
    if (owner === undefined) throw forbidden('the organization has no owner to account for this operation')
    return owner.principalId
  }

  /** Authorize an agent caller; every recheck repeats the checks that made its call admissible. */
  private agentActor(creator: ResidentId): AgentActor {
    const standing = (): void => {
      const resident = this.ctx.residents.get(creator)
      if (resident === undefined || resident.state === 'archived') throw forbidden('the acting agent is not active')
      if (resident.charter.autonomy.workforce < 2) throw forbidden('the acting agent holds no workforce autonomy')
      if (this.ctx.get('residentControls')?.isResidentFrozen(creator) === true) throw forbidden('the acting agent is frozen')
    }
    standing()
    const spaceId = this.ctx.residents.get(creator)?.charter.personaPage.spaceId as string
    return { principal: this.accountableOwner(spaceId), spaceId, origin: { kind: 'agent', resident: creator }, standing, recheck: standing }
  }

  /**
   * Authorize a model tool call in the member's own Session for the accountable owner of a Space; every recheck repeats
   * the checks. The call acts with the owner's authority but never decides its own approval.
   */
  private memberToolActor(spaceId: string): AgentActor {
    const principal = this.accountableOwner(spaceId)
    const standing = (): void => {
      const member = this.accountableOwner(spaceId)
      if (member !== principal) throw forbidden('the accountable owner of the organization changed')
      this.assertHuman({ kind: 'space-member', spaceId: brandString<VerifiedSpaceMember['spaceId']>(spaceId),
        principalId: brandString<VerifiedSpaceMember['principalId']>(principal) })
    }
    standing()
    return { principal, spaceId, origin: { kind: 'member-tool' }, standing, recheck: standing }
  }

  /**
   * The actor of a model tool call: the resident whose Session makes the call, so its own grants, autonomy, and cost
   * limit bound the result, or the accountable owner when the Session is a member's own.
   * @throws RemoteError `resident-profile/forbidden` when no Session is making the call or the agent belongs to another Space.
   */
  private toolCallActor(spaceId: string): AgentActor {
    const caller = this.ctx.get('agents')?.currentInitiator()
    if (caller === undefined) throw forbidden('agents are created by a Session; no calling Session is active')
    const binding = residentBindingForSession(this.ctx.residentBindings, caller.session, id => this.ctx.get('sessions')?.get(id))
    if (binding === undefined) return this.memberToolActor(spaceId)
    const actor = this.agentActor(binding.residentId)
    if (actor.spaceId !== spaceId) throw forbidden('the acting agent belongs to another Space')
    return actor
  }

  /** Lifecycle operations for agent callers, validated like the Remote requests. */
  private agentService(): AgentLifecycleService {
    return {
      create: async (creator, request) => {
        const actor = this.agentActor(creator)
        assertKeys(request, ['requestId', 'name', 'model', 'systemPrompt', 'pluginPermissions'])
        assertCreation(request)
        return await this.refreshing(actor, this.agents().create(actor, { ...request, name: request.name.trim() }))
      },
      createForOwner: async (spaceId, request) => {
        assertKeys(request, ['requestId', 'name', 'model', 'systemPrompt', 'permissionPreset'])
        const actor = this.toolCallActor(spaceId)
        const { presetId, supportPlugins } = this.config.agentDefaults
        const preset = (await readPluginCatalog(this.ctx, presetId, supportPlugins)).presets
          .find(item => item.id === request.permissionPreset)
        if (preset === undefined) throw badRequest(`unknown permission preset '${request.permissionPreset}'`)
        const { permissionPreset: _, ...fields } = request
        const creation = { ...fields, name: request.name.trim(), pluginPermissions: preset.permissions }
        assertCreation(creation)
        return await this.refreshing(actor, this.agents().create(actor, creation))
      },
      configure: async (creator, request) => {
        const actor = this.agentActor(creator)
        assertKeys(request, ['residentId', 'expectedRevision', 'name', 'model', 'systemPrompt', 'pluginPermissions'])
        assertUpdate(request)
        const resident = this.sameSpace(actor, request.residentId)
        return await this.refreshing(actor, this.agents().update(actor, resident.id,
          request.name === undefined ? request : { ...request, name: request.name.trim() }))
      },
      retire: async (creator, residentId) => {
        const actor = this.agentActor(creator)
        return await this.refreshing(actor, this.agents().archive(actor, this.sameSpace(actor, residentId).id))
      },
      restore: async (creator, residentId) => {
        const actor = this.agentActor(creator)
        return await this.refreshing(actor, this.agents().restore(actor, this.sameSpace(actor, residentId).id))
      },
    }
  }

  /** Lifecycle operations for a managing member, validated like the Remote requests. */
  private managementService(): AgentManagementService {
    return {
      create: async (manager, request) => await this.createAgentFor(this.managerActor(manager), request),
      update: async (manager, request) => {
        const actor = this.managerActor(manager)
        assertKeys(request, ['residentId', 'expectedRevision', 'name', 'model', 'systemPrompt', 'pluginPermissions'])
        assertUpdate(request)
        const resident = this.sameSpace(actor, request.residentId)
        return await this.agents().update(actor, resident.id,
          request.name === undefined ? request : { ...request, name: request.name.trim() })
      },
      archive: async (manager, residentId) => {
        const actor = this.managerActor(manager)
        return await this.refreshing(actor, this.agents().archive(actor, this.sameSpace(actor, residentId).id))
      },
      restore: async (manager, residentId) => {
        const actor = this.managerActor(manager)
        return await this.refreshing(actor, this.agents().restore(actor, this.sameSpace(actor, residentId).id))
      },
      amendCharter: async (manager, residentId, expectedRevision, amendment) => {
        const actor = this.managerActor(manager)
        const resident = this.sameSpace(actor, residentId)
        const grant = this.directGrants.issue(
          actor.principal,
          agentApprovalTrigger('update', resident.id, expectedRevision, charterAmendmentDigest(amendment)),
        )
        try {
          actor.recheck()
          return await this.refreshing(actor, this.ctx.residents.amendCharter(resident.id, amendment, expectedRevision, grant.ref))
        } finally {
          grant.release()
        }
      },
    }
  }

  /** Authorize a managing member named by the workspace domain; every recheck repeats the standing checks. */
  private managerActor(manager: AgentManager): AgentActor {
    const member: VerifiedSpaceMember = { kind: 'space-member', spaceId: brandString<VerifiedSpaceMember['spaceId']>(manager.spaceId),
      principalId: brandString<VerifiedSpaceMember['principalId']>(manager.principalId) }
    const standing = (): void => {
      this.assertHuman(member)
      if (!this.canManage(member)) throw forbidden('only the organization owner or an admin can manage agents')
    }
    standing()
    return { principal: manager.principalId, spaceId: manager.spaceId, origin: { kind: 'human' }, standing, recheck: standing }
  }

  /** Resolve an agent of the acting agent's Space. An unknown agent and one of another Space look the same. */
  private sameSpace(actor: AgentActor, residentId: string): ResidentView {
    assertString(residentId, 'residentId')
    const resident = this.ctx.residents.get(ResidentId(residentId))
    if (resident === undefined || resident.charter.personaPage.spaceId !== actor.spaceId) throw residentNotFound(ResidentId(residentId))
    return resident
  }

  private canReadPersona(principalId: VerifiedSpaceMember['principalId'], resident: ResidentView): boolean {
    // An agent whose persona page is gone stays listed, as in `resolve`; one missing page must not hide every agent.
    if (this.ctx.spaceRegistry.getPage(resident.charter.personaPage.pageId) === undefined) return true
    try {
      this.ctx.spaceRegistry.assertPageAction(resident.charter.personaPage.pageId, principalId, 'read')
      return true
    } catch (error: unknown) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }

  private reauthenticate(requester: VerifiedSpaceMember): VerifiedSpaceMember {
    const current = this.authenticate()
    if (current.principalId !== requester.principalId || current.spaceId !== requester.spaceId) {
      throw unauthenticated('authenticated Space member peer changed')
    }
    return current
  }


  /**
   * Retrieve a resident's profile including charter, current threads, spend, and authorized task execution history.
   * @param request - Profile request containing the resident identifier.
   * @param signal - Optional cancellation signal.
   * @returns Complete resident profile view.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async getProfile(request: GetProfileRequest, signal?: AbortSignal): Promise<ResidentProfileView> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId'])
    const resident = this.resolve(member, request.residentId, 'read')
    const duties = this.ctx.get('duties')
    const threads = this.ctx.residents.threads(resident.id)
    const now = new Date()
    const today = new Date(now)
    today.setHours(0, 0, 0, 0)
    const since = calendarDayBefore(today, PROFILE_HISTORY_DAYS - 1)
    const spend = this.spend(resident.id, since, today, now)
    const sessions = new Set<string>(threads.map(thread => thread.sessionId))
    const recentRuns = sessions.size === 0 ? [] : this.recentRuns(member, sessions, since.getTime(), now.getTime())
    const capabilities = resident.charter.capabilities
    return {
      residentId: resident.id,
      name: resident.name,
      state: resident.state,
      status: this.agents().status(resident),
      roles: visibleRoles(this.ctx, member.principalId)({ kind: 'agent', resident: resident.id }),
      ...capabilities === undefined ? {} : {
        config: {
          model: capabilities.model, systemPrompt: capabilities.systemPrompt,
          pluginPermissions: resolvePluginPermissions(capabilities),
        },
      },
      canManage: this.canManage(member),
      ...(duties === undefined ? {} : {
        paused: duties.isPaused(resident.id),
        canSetPaused: resident.state !== 'archived' && this.isOwner(member),
      }),
      revision: resident.charterRevision,
      charter: resident.charter,
      duties: resident.charter.duties,
      autonomy: resident.charter.autonomy,
      threads,
      ...(spend === undefined ? {} : { spend }),
      activity: {
        recentRuns: recentRuns.slice(0, PROFILE_RUN_LIMIT),
        ...(recentRuns.length > PROFILE_RUN_LIMIT ? { truncated: true } : {}),
      },
    }
  }

  private spend(residentId: ResidentId, since: Date, today: Date, now: Date): ResidentProfileView['spend'] {
    const ledger = this.ctx.get('budget')
    if (ledger === undefined) return undefined
    const account = ledger.accountFor({ kind: 'resident', ref: residentId })
    if (account === undefined) return undefined
    const daily = new Map<string, number>()
    for (let offset = PROFILE_HISTORY_DAYS - 1; offset >= 0; offset--) {
      daily.set(localCalendarDate(calendarDayBefore(today, offset)), 0)
    }
    let totalMicros = 0
    for (const entry of modelUsage(ledger.entries(account.id), since.getTime(), now.getTime())) {
      const key = localCalendarDate(new Date(entry.at))
      daily.set(key, (daily.get(key) ?? 0) + entry.costMicros)
      totalMicros += entry.costMicros
    }
    return {
      dailyUsd: (daily.get(localCalendarDate(today)) ?? 0) / 1_000_000,
      last30DaysUsd: totalMicros / 1_000_000,
      dailyHistory: [...daily].map(([day, micros]) => ({ day, costUsd: micros / 1_000_000 })),
      historyTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
  }

  private recentRuns(member: VerifiedSpaceMember, sessions: ReadonlySet<string>, since: number, now: number): ResidentProfileRun[] {
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const tasks = new Map(snapshot.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active').map(page => [page.id, page]))
    const activity: ResidentProfileRun[] = []
    for (const run of snapshot.runs) {
      if (run.sessionId === null || !sessions.has(run.sessionId)) continue
      const task = tasks.get(run.taskPageId)
      const startedAt = Date.parse(run.startedAt)
      if (task === undefined || !Number.isFinite(startedAt) || startedAt < since || startedAt > now) continue
      const endedAt = Date.parse(run.endedAt ?? '')
      activity.push({
        id: run.id,
        taskId: task.id,
        title: task.title,
        phase: run.phase,
        startedAt,
        ...(Number.isFinite(endedAt) ? { endedAt } : {}),
      })
    }
    return activity.sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))
  }

  /**
   * Pause or resume duty admission for one resident as the current Space owner.
   * @param request - target resident and desired pause.
   * @param signal - optional cancellation signal.
   * @returns effective admission pause, including any deployment-wide pause.
   */
  @Remote
  async setPaused(request: SetResidentPausedRequest, signal?: AbortSignal): Promise<SetResidentPausedResult> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId', 'paused'])
    if (typeof request.paused !== 'boolean') throw badRequest('paused must be a boolean')
    const resident = this.resolve(member, request.residentId, 'read')
    if (!this.isOwner(member) || resident.state === 'archived') throw forbidden('only the Space owner can pause an unarchived resident')
    const duties = this.ctx.get('duties')
    if (duties === undefined) throw forbidden('duty admission is unavailable')
    const actor = { kind: 'human' as const, principal: member.principalId }
    if (request.paused) await duties.pause(resident.id, 'Paused by the Space owner', actor)
    else await duties.resume(resident.id, actor)
    this.states.changed()
    this.ctx.spaceRegistry.refreshAgentDirectory(resident.charter.personaPage.spaceId)
    return { paused: duties.isPaused(resident.id) }
  }

  /**
   * Read whether and how an agent works on its own, and its newest look.
   * @param request - agent to read.
   * @param signal - optional cancellation signal.
   * @returns the setting and the newest look.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async getWorksAlone(request: GetProfileRequest, signal?: AbortSignal): Promise<WorksAloneView> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId'])
    return this.worksAloneView(member, this.resolve(member, request.residentId, 'read'))
  }

  /**
   * Store how an agent works on its own, as a managing member.
   * @param request - agent and settings.
   * @param signal - optional cancellation signal.
   * @returns the stored setting.
   */
  @Remote
  async setWorksAlone(request: SetWorksAloneRequest, signal?: AbortSignal): Promise<WorksAloneView> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId', 'settings'])
    const resident = this.resolve(member, request.residentId, 'write')
    if (!this.canManage(member)) throw forbidden('only a Space owner or admin decides what an agent does on its own')
    assertWorksAlone(request.settings)
    const amended = await this.managementService().amendCharter?.(
      { spaceId: member.spaceId, principalId: member.principalId },
      resident.id, resident.charterRevision, writeWorksAlone(resident.charter, request.settings),
    )
    if (amended === undefined) throw forbidden('agent settings cannot be changed on this Host')
    return this.worksAloneView(member, amended)
  }

  /**
   * Let an agent look once now.
   * @param request - agent that looks.
   * @param signal - optional cancellation signal.
   * @returns the session that looks, or why nothing started.
   */
  @Remote
  async tryWorksAlone(request: GetProfileRequest, signal?: AbortSignal): Promise<TryWorksAloneResult> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId'])
    const resident = this.resolve(member, request.residentId, 'write')
    const heartbeat = this.ctx.get('heartbeat')
    if (heartbeat === undefined) return { started: false, reason: 'unavailable' }
    return await heartbeat.runNow(resident.id)
  }

  private worksAloneView(member: VerifiedSpaceMember, resident: ResidentView): WorksAloneView {
    const heartbeat = this.ctx.get('heartbeat')
    const tick = heartbeat?.ticks(resident.id).find(entry => entry.sessionId !== undefined)
    let resolved
    try {
      resolved = heartbeat?.spec(resident.id)
    } catch (error: unknown) {
      // A section heartbeat cannot run is shown as stored, so the person can correct and save it.
      this.ctx.logger.warn(`resident profile: agent '${resident.name}' has a heartbeat section that cannot run.`, error)
    }
    return {
      ...readWorksAlone(resident.charter, resolved),
      available: heartbeat !== undefined,
      canManage: this.canManage(member),
      ...tick === undefined ? {} : { last: lookOf(tick) },
    }
  }

  /** Agents that listen to this kind of change look, inside their working hours and at most once per gap. */
  private lookOnChange(spaceId: string, reason: string): void {
    const heartbeat = this.ctx.get('heartbeat')
    if (heartbeat === undefined) return
    const now = Date.now()
    for (const resident of this.ctx.residents.list()) {
      if (resident.state === 'archived' || resident.charter.personaPage.spaceId !== spaceId) continue
      const settings = readWorksAlone(resident.charter)
      if (!settings.enabled || !settings.events.some(event => WORKS_ALONE_REASONS[event].includes(reason))) continue
      // What the agent changes during its own turn is its own work, so it does not look at it again.
      if (this.ctx.residents.threads(resident.id).some(thread => this.ctx.get('agents')?.get(thread.sessionId)?.status === 'running')) continue
      if (now - (this.lookedOnChange.get(resident.id) ?? -Infinity) < this.config.worksAlone.eventGapMinutes * 60_000) continue
      this.lookedOnChange.set(resident.id, now)
      const why = WORKS_ALONE_REASONS.comment.includes(reason) ? 'comment' : 'task'
      void heartbeat.runNow(resident.id, { respectWindows: true, why }).catch((error: unknown) => {
        this.ctx.logger.warn(`resident profile: agent '${resident.name}' could not look after a change.`, error)
      })
    }
  }

  /**
   * List current facts for a resident.
   * @param request - Paged facts query; `limit` defaults to {@link DEFAULT_FACT_PAGE_SIZE} and may not exceed {@link MAX_FACT_PAGE_SIZE}.
   * @param signal - Optional cancellation signal.
   * @returns Paged memory facts.
   */
  @Remote
  async listFacts(request: ListFactsRequest, signal?: AbortSignal): Promise<ResidentFactPage> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId', 'limit', 'after'])
    const limit: unknown = request.limit === undefined ? DEFAULT_FACT_PAGE_SIZE : request.limit
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_FACT_PAGE_SIZE) {
      throw badRequest(`limit must be an integer from 1 to ${MAX_FACT_PAGE_SIZE}`)
    }
    if (request.after !== undefined) assertString(request.after, 'after')
    const resident = this.resolve(member, request.residentId, 'read')
    try {
      const page = await this.ctx.memory.listCurrent(
        resident.id,
        request.after === undefined ? { limit } : { limit, after: FactId(request.after) },
      )
      return page.next === undefined
        ? { items: page.items.map(factView) }
        : { items: page.items.map(factView), next: page.next }
    } catch (error: unknown) {
      if (error instanceof MemoryError && error.code === 'MEMORY_FACT_NOT_FOUND') {
        throw badRequest('after names no current fact of this resident')
      }
      throw error
    }
  }

  /**
   * Mark a flawed or outdated fact invalid with human attribution and Host timestamp.
   * @param request - Fact invalidation parameters; `reason` is non-empty and at most {@link MAX_REASON_LENGTH} characters.
   * @param signal - Optional cancellation signal.
   * @returns Invalidation confirmation.
   */
  @Remote
  async correctFact(request: CorrectFactRequest, signal?: AbortSignal): Promise<CorrectFactResult> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId', 'factId', 'reason'])
    assertString(request.factId, 'factId')
    assertReason(request.reason)
    const resident = this.resolve(member, request.residentId, 'write')
    const hostTime = new Date()
    const actor: MemoryActor = { kind: 'human', principal: member.principalId }
    try {
      await this.ctx.memory.correctFact(resident.id, FactId(request.factId), hostTime, request.reason, actor)
    } catch (error: unknown) {
      if (error instanceof MemoryError && error.code === 'MEMORY_FACT_NOT_FOUND') {
        throw factNotFound(resident.id, FactId(request.factId))
      }
      throw error
    }
    return { ok: true }
  }

  /**
   * Open the main resident thread for an authorized persona-page editor.
   * @param request - resident to contact.
   * @param signal - optional cancellation signal.
   * @returns native Session backing the main thread.
   */
  @Remote
  async openThread(request: OpenResidentThreadRequest, signal?: AbortSignal): Promise<OpenResidentThreadResult> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId'])
    const resident = this.resolve(member, request.residentId, 'write')
    const agent = await this.ctx.residents.openThread(resident.id, MAIN_TOPIC_KEY)
    return { sessionId: agent.session.id }
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) {
      throw unauthenticated('invocation context is missing')
    }
    const member = verifiedSpaceMember(invocation.peer)
    if (member === undefined) {
      throw unauthenticated('authenticated Space member peer is required')
    }
    return member
  }

  /**
   * Resolve the resident and check the caller's current standing. An unknown resident and a resident whose persona
   * page is in another Space are indistinguishable, so callers cannot probe resident ids of other Spaces.
   */
  private resolve(member: VerifiedSpaceMember, residentId: string, action: 'read' | 'write'): ResidentView {
    assertString(residentId, 'residentId')
    const resident = this.ctx.residents.get(ResidentId(residentId))
    if (resident === undefined || resident.charter.personaPage.spaceId !== member.spaceId) {
      throw residentNotFound(ResidentId(residentId))
    }
    const personaPage = resident.charter.personaPage

    this.assertHuman(member)

    const existingPage = this.ctx.spaceRegistry.getPage(personaPage.pageId)
    if (existingPage === undefined) {
      if (action === 'write' && !this.canManage(member)) {
        throw forbidden('persona page access denied')
      }
      return resident
    }

    try {
      this.ctx.spaceRegistry.assertPageAction(personaPage.pageId, member.principalId, action)
    } catch (error: unknown) {
      throw forbidden(error instanceof Error ? error.message : 'persona page access denied')
    }

    return resident
  }

  private isOwner(member: VerifiedSpaceMember): boolean {
    return this.ctx.spaceRegistry.listMembers(member.spaceId).some(row => (
      row.principalId === member.principalId && row.status === 'active' && row.role === 'owner'
    ))
  }

  private assertHuman(member: VerifiedSpaceMember): void {
    const registry = this.ctx.spaceRegistry
    const activeMember = registry.listMembers(member.spaceId)
      .find(item => item.principalId === member.principalId && item.status === 'active')
    if (activeMember === undefined) {
      throw forbidden('caller is not an active member of this Space')
    }

    const principal = registry.getPrincipal(member.principalId)
    if (principal === undefined || !['local-user', 'account'].includes(principal.kind)) {
      throw forbidden('caller is not an active human Space principal')
    }
  }
}

const PROFILE_RUN_LIMIT = 100
const PROFILE_HISTORY_DAYS = 30

function calendarDayBefore(today: Date, days: number): Date {
  const date = new Date(today)
  date.setDate(date.getDate() - days)
  date.setHours(0, 0, 0, 0)
  return date
}

function localCalendarDate(date: Date): string {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-')
}

/** Longest accepted agent name, in UTF-16 code units. */
export const MAX_AGENT_NAME_LENGTH = 200

/** Longest accepted agent system prompt, in UTF-16 code units. */
export const MAX_SYSTEM_PROMPT_LENGTH = 100_000

/** Most plugins one agent configuration may select. */
export const MAX_AGENT_PLUGINS = 200

const MAX_ID_LENGTH = 200

/** Page size used when a `listFacts` request omits `limit`. */
export const DEFAULT_FACT_PAGE_SIZE = 20

/** Largest `limit` a `listFacts` request may ask for. */
export const MAX_FACT_PAGE_SIZE = 100

/** Longest accepted `reason` for fact corrections, in UTF-16 code units. */
export const MAX_REASON_LENGTH = 500

function lookOf(tick: HeartbeatTickRecord): WorksAloneLook {
  const state = tick.state === 'dispatched' ? 'running'
    : tick.state === 'reported' ? tick.needsPerson === true ? 'needs-you' : 'reported'
      : tick.state === 'nothing-to-report' ? 'quiet' : 'failed'
  return {
    at: tick.at, state,
    ...tick.summary === undefined ? {} : { summary: tick.summary },
    ...tick.sessionId === undefined ? {} : { sessionId: tick.sessionId },
  }
}

/** Longest interval between two looks: one week. */
const MAX_EVERY_MINUTES = 10_080
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/u
const WORKS_ALONE_ALLOWS = new Set<string>(['tell', 'ask', 'act'])
const WORKS_ALONE_EVENTS = new Set<string>(Object.keys(WORKS_ALONE_REASONS))

/**
 * Validate a `WorksAloneSettings` wire payload before amending a resident charter.
 * @param settings - candidate settings received over RPC.
 */
export function assertWorksAlone(settings: WorksAloneSettings): void {
  assertKeys(settings, ['enabled', 'instructions', 'everyMinutes', 'events', 'hours', 'timeZone', 'allow', 'dailyLimit'])
  if (typeof settings.enabled !== 'boolean') throw badRequest('enabled must be a boolean')
  assertString(settings.instructions, 'instructions')
  const lines = instructionLines(settings.instructions)
  if (lines.length > WORKS_ALONE_MAX_LINES || lines.some(line => line.length > WORKS_ALONE_LINE_CHARS)) {
    throw badRequest(`instructions may have ${WORKS_ALONE_MAX_LINES} lines of ${WORKS_ALONE_LINE_CHARS} characters`)
  }
  if (settings.enabled && lines.length === 0) throw badRequest('say what the agent looks after')
  if (!Number.isSafeInteger(settings.everyMinutes) || settings.everyMinutes < 15 || settings.everyMinutes > MAX_EVERY_MINUTES) {
    throw badRequest(`everyMinutes must be from 15 to ${MAX_EVERY_MINUTES}`)
  }
  if (!Array.isArray(settings.events) || settings.events.some(event => typeof event !== 'string' || !WORKS_ALONE_EVENTS.has(event))) {
    throw badRequest(`events must list only ${[...WORKS_ALONE_EVENTS].join(', ')}`)
  }
  if (typeof settings.allow !== 'string' || !WORKS_ALONE_ALLOWS.has(settings.allow)) {
    throw badRequest('allow must be tell, ask, or act')
  }
  if (!Number.isSafeInteger(settings.dailyLimit) || settings.dailyLimit < 1 || settings.dailyLimit > 100) {
    throw badRequest('dailyLimit must be from 1 to 100')
  }
  assertString(settings.timeZone, 'timeZone')
  if (settings.timeZone.trim() === '' || settings.timeZone !== settings.timeZone.trim()) {
    throw badRequest('timeZone must be a valid IANA time zone')
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: settings.timeZone })
  } catch (_tzError: unknown) {
    // Reject non-IANA time zone identifiers (such as Windows display names) before persisting charter state.
    throw badRequest('timeZone must be a valid IANA time zone')
  }
  const { hours } = settings
  if (hours !== null) {
    assertKeys(hours, ['start', 'end'])
    if (
      typeof hours.start !== 'string'
      || typeof hours.end !== 'string'
      || !CLOCK.test(hours.start)
      || !CLOCK.test(hours.end)
      || hours.start === hours.end
    ) {
      throw badRequest('hours must be two different HH:MM times')
    }
  }
}

function badRequest(message: string): RemoteError<'gateway/bad-request'> {
  return new RemoteError('gateway/bad-request', message, {})
}

function assertString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`)
}

function assertReason(value: unknown): asserts value is string {
  assertString(value, 'reason')
  if (value.trim() === '' || value.length > MAX_REASON_LENGTH) {
    throw badRequest(`reason must be non-empty and at most ${MAX_REASON_LENGTH} characters`)
  }
}

function assertCreation(request: Pick<CreateAgentRequest, 'requestId' | 'name' | 'model' | 'systemPrompt' | 'pluginPermissions'>): void {
  assertBounded(request.requestId, 'requestId', MAX_ID_LENGTH)
  assertBounded(request.name, 'name', MAX_AGENT_NAME_LENGTH)
  assertBounded(request.model, 'model', MAX_ID_LENGTH)
  assertPrompt(request.systemPrompt)
  assertPermissions(request.pluginPermissions)
}

function assertUpdate(request: UpdateAgentRequest): void {
  if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) {
    throw badRequest('expectedRevision must be a positive safe integer')
  }
  if (request.name !== undefined) assertBounded(request.name, 'name', MAX_AGENT_NAME_LENGTH)
  if (request.model !== undefined) assertBounded(request.model, 'model', MAX_ID_LENGTH)
  if (request.systemPrompt !== undefined) assertPrompt(request.systemPrompt)
  if (request.pluginPermissions !== undefined) assertPermissions(request.pluginPermissions)
  if (request.name === undefined && request.model === undefined && request.systemPrompt === undefined
    && request.pluginPermissions === undefined) throw badRequest('no change was requested')
}

function assertBounded(value: unknown, name: string, limit: number): asserts value is string {
  assertString(value, name)
  if (value.trim() === '' || value.length > limit) throw badRequest(`${name} must be non-empty and at most ${limit} characters`)
}

function assertPrompt(value: unknown): asserts value is string {
  assertString(value, 'systemPrompt')
  if (value.length > MAX_SYSTEM_PROMPT_LENGTH) throw badRequest(`systemPrompt must be at most ${MAX_SYSTEM_PROMPT_LENGTH} characters`)
}

function assertPermissions(value: unknown): asserts value is Readonly<Record<string, AgentPluginPermission>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw badRequest('pluginPermissions must be an object')
  const entries: [string, unknown][] = Object.entries(value)
  if (entries.length > MAX_AGENT_PLUGINS) throw badRequest(`pluginPermissions may name at most ${MAX_AGENT_PLUGINS} plugins`)
  for (const [id, permission] of entries) {
    if (id === '' || !PLUGIN_PERMISSIONS.some(level => level === permission)) {
      throw badRequest(`pluginPermissions values must be one of ${PLUGIN_PERMISSIONS.join(', ')}`)
    }
  }
}

/** Accept exactly the listed request keys; identity keys such as `actor` are never accepted. */
function assertKeys(request: unknown, allowed: readonly string[]): void {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw badRequest('request must be an object')
  }
  for (const key of Object.keys(request)) {
    if (!allowed.includes(key)) throw badRequest(`unexpected request field '${key}'`)
  }
}

function factView(fact: MemoryFact): ResidentFactView {
  const view = {
    id: fact.id,
    statement: fact.statement,
    entities: [...fact.entities],
    validFrom: fact.validFrom.getTime(),
    source: { session: fact.source.session, seq: fact.source.seq },
    trust: fact.trust,
  }
  return fact.invalidAt === undefined ? view : { ...view, invalidAt: fact.invalidAt.getTime() }
}

export { DIRECT_HUMAN_GRANT_PREFIX }
export default ResidentProfileController
