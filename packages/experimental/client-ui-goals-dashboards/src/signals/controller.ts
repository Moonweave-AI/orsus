/**
 * Host controller of the signal radar: this week's stories with their relevance components, the residents they were
 * routed to, and the state of the proposal addressed to the viewer, under the `signalsPage` Remote namespace. It
 * adapts `ctx.signals`, `ctx.humanInbox`, and `ctx.residents` to the signed-in Space member.
 * Radar preferences persist with the Space identity.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/signals/controller
 */

import { Context, Service } from '@moonweaveai/cordis'
import type { HumanInboxItem, InboxItemState } from '@moonweaveai/dsh-experimental-human-inbox'
import { StoryId, type SignalRecord, type SignalStory } from '@moonweaveai/dsh-experimental-signals'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-api-space-controller'
import { ObjectiveId } from '@moonweaveai/dsh-experimental-objectives'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { systemClock } from '@moonweaveai/dsh-util-time'
import z from '@moonweaveai/schemastery'
import type {
  SignalsAddSourceRequest, SignalsListRequest, SignalsProposal, SignalsProposalState, SignalsRadarView,
  SignalsRemoveSourceRequest, SignalsSetSourceRequest, SignalsSignalView, SignalsSourceView, SignalsStoryView,
  SignalsDestinations, SignalsDispatchView, SignalsTriageRequest, SignalsTriageReceipt,
} from './types.ts'
import { mutedRadarSources, radarKey as key, radarPreferences, type RadarPreferences } from './preferences.ts'
import { SignalVisibility } from './visibility.ts'
import { canServeLocalSpace, type LocalPageScope } from '../local-space.ts'

const DAY_MS = 86_400_000
const PROPOSAL_TRIGGER = /^signal:(.+)$/

type TeamDispatch = ReturnType<Context['spaceRegistry']['listTeamDispatches']>[number]

function dispatchStoryId(requestId: string): string | undefined {
  if (!requestId.startsWith('["signal",')) return undefined
  try {
    const parts: unknown = JSON.parse(requestId)
    if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== 'signal') return undefined
    const storyId: unknown = parts[1]
    return typeof storyId === 'string' ? storyId : undefined
  } catch (error) { void error; return undefined }
}

/** Tunables of the signal radar, set under `signals` in the plugin configuration. */
export interface SignalsConfig {
  /** Space whose active human members may read this Host's signal stories. */
  spaceId: string
  /** Length of the radar window in days, counted back from now by a story's last activity. */
  windowDays: number
  /** Most stories returned by one call. */
  storyLimit: number
  /** Most signals previewed under one story. */
  signalPreviewLimit: number
  /** Most inbox items scanned per call to find proposals that cite stories. */
  inboxScanLimit: number
}

/** Plugin configuration of this controller after defaults are applied. */
export interface SignalsControllerConfig {
  /** Signal radar tunables. */
  readonly signals: SignalsConfig
}

/** Configuration as written in cordis.yml. Only `spaceId` is required. */
export interface SignalsControllerConfigInput {
  readonly signals: {
    readonly spaceId: string
    readonly windowDays?: number | null
    readonly storyLimit?: number | null
    readonly signalPreviewLimit?: number | null
    readonly inboxScanLimit?: number | null
  }
}

/**
 * Loader config validator of this controller. The signal store has no per-record Space identity, so the deployment
 * binds the whole Host store to one Space; a missing or blank `spaceId` fails at load.
 */
export const Config = z.object({
  signals: z.object({
    spaceId: z.string().pattern(/^\S+$/).required(),
    windowDays: z.number().step(1).min(1).max(366).default(7),
    storyLimit: z.number().step(1).min(1).max(1000).default(100),
    signalPreviewLimit: z.number().step(1).min(0).max(50).default(3),
    inboxScanLimit: z.number().step(1).min(1).max(10_000).default(500),
  }).required(),
})

/** Host services the controller reads. */
export const inject = ['signals', 'humanInbox', 'residents', 'verifiedSpaceMember', 'spaceRegistry', 'storageDomain']

/** Inbox states a proposal can be in, and the radar state each shows. `done` never applies to a proposal. */
const PROPOSAL_STATES: Readonly<Partial<Record<InboxItemState, SignalsProposalState>>> = {
  open: 'pending',
  approved: 'accepted',
  rejected: 'declined',
  expired: 'expired',
}

interface FoundProposal {
  readonly item: HumanInboxItem
  readonly state: SignalsProposalState
}

/**
 * Remote controller serving the signal radar. Every call needs an active human member of the configured Space.
 * Stories derived from messages, or whose signals can no longer be read, are counted but not shown, so message
 * content never reaches a viewer through a story title.
 */
export class SignalsController extends TypertRemoteService {
  static readonly inject = inject
  private readonly visibility: SignalVisibility
  private preferences?: RadarPreferences

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - validated radar tunables.
   */
  constructor(ctx: Context, private readonly config: SignalsControllerConfig & LocalPageScope & { readonly spaceId?: string }) {
    super(ctx, 'signalsPage')
    this.visibility = new SignalVisibility(ctx, config.signals.spaceId)
  }

  /** Open the durable radar preferences and close them when the controller unmounts. */
  async* [Service.init](): AsyncGenerator<() => Promise<void> | void, void, void> {
    const preferences = await this.ctx.storageDomain.open(radarPreferences)
    this.preferences = preferences
    yield () => preferences.close()
    yield this.ctx.provide('signalRadarPreferences', preferences)
  }

  private storage(): RadarPreferences {
    if (this.preferences === undefined) throw new Error('Signal radar preferences have not opened.')
    return this.preferences
  }

  /**
   * List this window's stories for the viewer.
   * @param request - optional relevance floor.
   * @param signal - cancels the call when the page unmounts.
   * @returns visible stories by relevance, the number withheld, and whether the list was cut short.
   */
  @Remote
  async listStories(request: SignalsListRequest, signal: AbortSignal): Promise<SignalsRadarView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const floor = minRelevance(request)
    const preferences = this.storage()
    const muted = mutedRadarSources(preferences, member.spaceId)
    const { windowDays, storyLimit } = this.config.signals
    const now = systemClock.now().getTime()
    const since = now - windowDays * DAY_MS
    const today = new Date(now).setHours(0, 0, 0, 0)
    const proposals = this.proposals(member)
    const dispatches = this.storyDispatches(member)
    const rows: SignalsStoryView[] = []
    let withheld = 0
    let newToday = 0
    for (const story of this.ctx.signals.stories()) {
      signal.throwIfAborted()
      if (story.lastSeen < since || preferences.table('dismissals').get(key(member.spaceId, member.principalId, story.id))?.ignored === true) continue
      const records = this.visibility.readable(story)
      if (records === undefined) {
        withheld += 1
        continue
      }
      if (records.length > 0 && records.every(rec => muted.has(rec.source))) {
        continue
      }
      if (story.score.relevance < floor) continue
      if (story.firstSeen >= today && story.firstSeen <= now) newToday += 1
      rows.push(this.view(story, records, member, proposals.get(story.id), dispatches.get(story.id)))
    }
    rows.sort((a, b) => b.score.relevance - a.score.relevance || b.lastSeen - a.lastSeen || compare(a.id, b.id))
    return { stories: rows.slice(0, storyLimit), newToday, withheld, truncated: rows.length > storyLimit, since,
      canManageSources: this.canEdit(member) }
  }

  /**
   * List all discovered and custom signal sources with their muted status.
   * @param signal - cancels the call when the page unmounts.
   * @returns sorted list of signal sources.
   */
  @Remote
  async listSources(signal: AbortSignal): Promise<readonly SignalsSourceView[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const preferences = this.storage().table('sources')
    const memberRows = [...preferences.entries()].map(([, row]) => row).filter(row => row.spaceId === member.spaceId)
    const rows = new Map(memberRows.map(row => [row.id, row]))
    return [...new Set([...rows.keys(), ...this.discoveredSources()])].sort(compare).map(id => ({
      id, muted: rows.get(id)?.muted ?? false, custom: rows.get(id)?.custom ?? false,
    }))
  }

  /**
   * Mute or unmute a signal source.
   * @param request - source identifier and target muted state.
   * @param signal - cancels the call when the page unmounts.
   * @returns updated source view.
   */
  @Remote
  async setSourceMuted(request: SignalsSetSourceRequest, signal: AbortSignal): Promise<SignalsSourceView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const id = sourceIdentity(request?.sourceId)
    if (typeof request?.muted !== 'boolean') throw invalid('Invalid source mute state.')
    return this.storage().transaction((tx) => {
      signal.throwIfAborted()
      this.authorizeEditor(this.authenticate())
      const sources = tx.table('sources')
      const rowKey = key(member.spaceId, id)
      const existing = sources.get(rowKey)
      if (existing === undefined && !this.discoveredSources().has(id)) throw invalid('Signal source is unavailable.')
      const next = { id, muted: request.muted, custom: existing?.custom ?? false }
      if (next.muted || next.custom) sources.put(rowKey, { ...next, spaceId: member.spaceId })
      else sources.delete(rowKey)
      return next
    })
  }

  /**
   * Register a custom signal source.
   * @param request - source identifier to add.
   * @param signal - cancels the call when the page unmounts.
   * @returns stored custom source view.
   */
  @Remote
  async addSource(request: SignalsAddSourceRequest, signal: AbortSignal): Promise<SignalsSourceView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const id = sourceIdentity(request?.sourceId)
    return this.storage().transaction((tx) => {
      signal.throwIfAborted()
      this.authorizeEditor(this.authenticate())
      const sources = tx.table('sources')
      const rowKey = key(member.spaceId, id)
      const next = { id, muted: sources.get(rowKey)?.muted ?? false, custom: true }
      sources.put(rowKey, { ...next, spaceId: member.spaceId })
      return next
    })
  }

  /**
   * Remove a custom signal source.
   * @param request - custom source identifier to remove.
   * @param signal - cancels the call when the page unmounts.
   * @returns removed source identifier.
   */
  @Remote
  async removeSource(request: SignalsRemoveSourceRequest, signal: AbortSignal): Promise<{ readonly id: string }> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const id = sourceIdentity(request?.sourceId)
    await this.storage().transaction((tx) => {
      signal.throwIfAborted()
      this.authorizeEditor(this.authenticate())
      const sources = tx.table('sources')
      const rowKey = key(member.spaceId, id)
      if (sources.get(rowKey)?.custom !== true) throw invalid('Only added sources can be removed.')
      sources.delete(rowKey)
    })
    return { id }
  }

  /**
   * List current destinations for triage in the caller's Space.
   * @param signal - cancels the read.
   * @returns available projects, humans, agents, and goals.
   */
  @Remote
  async destinations(signal: AbortSignal): Promise<SignalsDestinations> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const registry = this.ctx.spaceRegistry
    if (!this.canEdit(member)) return { projects: [], owners: [], agents: [], goals: [] }
    const projects = registry.listProjects(member.spaceId, member.principalId)
      .filter(project => project.status === 'active' && this.canPage(member, project.projectId, 'write'))
      .map(project => ({ id: project.projectId, label: project.title }))
    const active = registry.listMembers(member.spaceId)
    const owners = active.flatMap((row) => {
      const principal = registry.getPrincipal(row.principalId)
      return row.status === 'active' && (principal?.kind === 'account' || principal?.kind === 'local-user')
        ? [{ id: row.principalId, label: principal.displayName }] : []
    })
    const agents = this.ctx.get('teamController') === undefined ? [] : registry.listAgents(member.spaceId)
      .filter(agent => agent.status === 'active' && agent.mayOwnTasks && this.canPage(member, agent.pageId, 'comment'))
      .map(agent => ({ id: agent.id, label: agent.name }))
    const goals = []
    const branches = this.config.spaceId === member.spaceId ? [...(this.ctx.get('objectives')?.tree() ?? [])] : []
    while (branches.length > 0) {
      signal.throwIfAborted()
      const node = branches.pop()
      if (node === undefined) break
      const { objective } = node
      const owner = objective.owner
      if (objective.state === 'active' && owner.kind === 'human' && owners.some(row => row.id === owner.principal)) {
        goals.push({ id: objective.id, label: objective.title })
      }
      branches.push(...node.children)
    }
    return { projects, owners, agents, goals }
  }

  /**
   * Apply a disposition to an authorized story. Task creation, dispatch, and risk alerts accept safe retries.
   * @param request - story, chosen action, and destination when applicable.
   * @param signal - cancels before the write begins.
   * @returns the durable task or alert identity when one is created.
   */
  @Remote
  async triage(request: SignalsTriageRequest, signal: AbortSignal): Promise<SignalsTriageReceipt> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const storyId = StoryId(sourceIdentity(request?.storyId))
    const story = this.ctx.signals.story(storyId)
    if (story === undefined || this.visibility.readable(story) === undefined) throw invalid('Signal story is unavailable.')
    try {
      switch (request.kind) {
        case 'ignore':
        case 'save': {
          if (request.kind === 'save' && typeof request.saved !== 'boolean') throw invalid('Invalid saved state.')
          await this.storage().transaction((tx) => {
            signal.throwIfAborted()
            this.authenticate()
            const table = tx.table('dismissals')
            const rowKey = key(member.spaceId, member.principalId, story.id)
            const current = table.get(rowKey) ?? { ignored: false }
            table.put(rowKey, request.kind === 'ignore' ? { ...current, ignored: true } : { ...current, saved: request.saved })
          })
          return {}
        }
        case 'task': return await this.convert(member, story, request, signal)
        case 'agent': {
          const teams = this.ctx.get('teamController')
          if (teams === undefined) throw invalid('Agent dispatch is unavailable.')
          this.authorizeEditor(member)
          const agentId = sourceIdentity(request.agentId)
          if (this.ctx.spaceRegistry.getAgent(agentId)?.spaceId !== member.spaceId) throw invalid('Agent is unavailable.')
          const previous = this.ctx.spaceRegistry.listTeamDispatches(member.spaceId, member.principalId)
            .find(receipt => receipt.targetPrincipalId === agentId && dispatchStoryId(receipt.requestId) === story.id)
          if (previous?.state === 'sent' && previous.taskPageId !== null) return { taskId: previous.taskPageId }
          if (previous?.state === 'failed' || previous?.state === 'interrupted') throw invalid('Inspect the previous dispatch before retrying.')
          const receipt = await teams.dispatch({
            spaceId: member.spaceId, actorId: member.principalId, targetPrincipalId: agentId,
            requestId: previous?.requestId ?? key('signal', story.id, agentId),
            text: previous === undefined ? story.title : this.ctx.spaceRegistry.getTeamDispatch(previous.id).text,
          })
          if (receipt.state !== 'sent' || receipt.taskPageId === null) throw invalid('Agent dispatch could not start.')
          return { taskId: receipt.taskPageId }
        }
        case 'risk': {
          this.authorizeEditor(member)
          const goalId = ObjectiveId(sourceIdentity(request.goalId))
          const goal = this.config.spaceId === member.spaceId ? this.ctx.get('objectives')?.objective(goalId) : undefined
          const owner = goal?.owner
          if (goal?.state !== 'active' || goal.archived === true || owner?.kind !== 'human'
            || !this.ctx.spaceRegistry.listMembers(member.spaceId).some(row => row.principalId === owner.principal && row.status === 'active')) {
            throw invalid('Goal is unavailable.')
          }
          const riskId = key(member.spaceId, goalId, story.id)
          const { item } = await this.ctx.humanInbox.postSystemAlert({
            source: 'signal-radar', incidentId: riskId, to: [owner.principal],
            title: goal.title, body: story.title, basis: { trigger: `signal:${story.id}` },
          })
          await this.storage().table('risks').put(riskId, { spaceId: member.spaceId, objectiveId: goalId, storyId: story.id, title: story.title })
          return { inboxItemId: item.id }
        }
        default: throw invalid('Invalid signal triage action.')
      }
    } catch (error) {
      if (error instanceof SpaceStateError) throw forbidden(error.code)
      throw error
    }
  }

  private async convert(
    member: VerifiedSpaceMember, story: SignalStory, request: Extract<SignalsTriageRequest, { kind: 'task' }>, signal: AbortSignal,
  ): Promise<SignalsTriageReceipt> {
    const registry = this.ctx.spaceRegistry
    const projectId = sourceIdentity(request.projectId)
    const ownerId = sourceIdentity(request.ownerId)
    const authorize = (): void => {
      signal.throwIfAborted()
      this.authenticate()
      this.authorizeEditor(member)
      if (registry.getPage(projectId)?.spaceId !== member.spaceId ||
        !registry.listProjects(member.spaceId, member.principalId).some(project => project.projectId === projectId && project.status === 'active')) {
        throw invalid('Project is unavailable.')
      }
      registry.assertPageAction(projectId, member.principalId, 'write')
      const owner = registry.getPrincipal(ownerId)
      if ((owner?.kind !== 'account' && owner?.kind !== 'local-user') || !registry.listMembers(member.spaceId)
        .some(row => row.status === 'active' && row.principalId === ownerId)) throw invalid('Task owner is unavailable.')
      registry.assertPageAction(projectId, ownerId, 'read')
    }
    authorize()
    const body = story.title
    const requestId = key('signal', story.id, projectId, ownerId)
    const { page } = await registry.createPage({
      requestId, spaceId: member.spaceId,
      title: body.slice(0, 200), text: body, actorId: member.principalId,
      parentId: projectId, kind: 'task', status: 'draft', bodyKind: 'prose', mediaType: 'text/markdown',
    }, authorize)
    const agreement = registry.snapshot(member.spaceId, member.principalId).taskMeta.find(row => row.pageId === page.id)
    if (agreement === undefined || agreement.revision === 1 && agreement.ownerPrincipalId === null) {
      try {
        await registry.saveTask(page.id, agreement?.revision ?? 1, { objective: body, ownerPrincipalId: ownerId }, () => {
          authorize()
          registry.assertPageAction(page.id, member.principalId, 'write')
        })
      } catch (error) {
        if (!(error instanceof SpaceStateError) || error.code !== 'page/revision-conflict') throw error
        const current = registry.snapshot(member.spaceId, member.principalId).taskMeta.find(row => row.pageId === page.id)
        if (current?.ownerPrincipalId !== ownerId || current.objective !== body) throw error
      }
    }
    await registry.relateTask({
      requestId, taskPageId: page.id, actorId: member.principalId,
      expectedRevision: 0, projectIds: [projectId], primaryProjectId: projectId,
    }, authorize)
    if (registry.getPage(page.id)?.status === 'draft') {
      try {
        await registry.transitionTask(page.id, 'queued', member.principalId, { authorize: () => {
          authorize()
          registry.assertPageAction(page.id, member.principalId, 'write')
        } })
      } catch (error) {
        if (!(error instanceof SpaceStateError) || error.code !== 'illegal-transition' || registry.getPage(page.id)?.status !== 'queued') throw error
      }
    }
    await this.storage().table('links').put(key(member.spaceId, story.id), { taskId: page.id })
    return { taskId: page.id }
  }

  private canEdit(member: VerifiedSpaceMember): boolean {
    return this.ctx.spaceRegistry.listMembers(member.spaceId).some(row => row.principalId === member.principalId
      && row.status === 'active' && row.role !== 'guest')
  }

  private authorizeEditor(member: VerifiedSpaceMember): void {
    if (!this.canEdit(member)) throw forbidden('editor-required')
  }

  private canPage(member: VerifiedSpaceMember, pageId: string, action: 'read' | 'write' | 'comment'): boolean {
    try {
      this.ctx.spaceRegistry.assertPageAction(pageId, member.principalId, action)
      return true
    } catch (error) {
      if (error instanceof SpaceStateError && (error.code === 'page/not-found' || error.code === 'page/forbidden')) return false
      throw error
    }
  }

  private discoveredSources(): ReadonlySet<string> {
    const ids = new Set<string>()
    for (const story of this.ctx.signals.stories()) {
      for (const record of this.visibility.readable(story) ?? []) ids.add(record.source)
    }
    return ids
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    if (!canServeLocalSpace(this.ctx, this.config)) throw forbidden('local-space-unavailable')
    const denial = this.visibility.denial(member)
    if (denial !== undefined) throw forbidden(denial)
    return member
  }

  /**
   * The newest proposal item addressed to the member for each story it cites through `basis.trigger`
   * (`signal:<storyId>`). The inbox lists newest first, so the first item seen for a story wins.
   */
  private proposals(member: VerifiedSpaceMember): ReadonlyMap<string, FoundProposal> {
    const page = this.ctx.humanInbox.list(member.principalId, undefined, {
      limit: this.config.signals.inboxScanLimit,
      states: ['open', 'approved', 'rejected', 'expired'],
    })
    const found = new Map<string, FoundProposal>()
    for (const item of page.items) {
      const storyId = item.kind === 'proposal' ? PROPOSAL_TRIGGER.exec(item.basis.trigger ?? '')?.[1] : undefined
      const state = PROPOSAL_STATES[item.state]
      if (storyId === undefined || state === undefined || found.has(storyId)) continue
      found.set(storyId, { item, state })
    }
    return found
  }

  private view(
    story: SignalStory,
    records: readonly SignalRecord[],
    member: VerifiedSpaceMember,
    proposal: FoundProposal | undefined,
    dispatches: readonly SignalsDispatchView[] | undefined,
  ): SignalsStoryView {
    const { score } = story
    const link = this.storage().table('links').get(key(member.spaceId, story.id))
    const taskId = link === undefined || !this.canPage(member, link.taskId, 'read') ? undefined : link.taskId
    return {
      id: story.id,
      title: story.title,
      firstSeen: story.firstSeen,
      lastSeen: story.lastSeen,
      signalCount: story.signals.length + story.overflow,
      sources: [...story.sources],
      trust: story.trust,
      score: {
        relevance: score.relevance, cosine: score.cosine, credibility: score.credibility, novelty: score.novelty,
        scoredAt: score.scoredAt,
      },
      matched: [...score.matchedDescriptionIds],
      routes: this.visibility.routes(story, member),
      proposal: proposalView(proposal),
      ...(taskId === undefined ? {} : { task: { spaceId: member.spaceId, pageId: taskId } }),
      ...(dispatches === undefined ? {} : { dispatches }),
      ...(this.storage().table('dismissals').get(key(member.spaceId, member.principalId, story.id))?.saved === true ? { saved: true } : {}),
      signals: records.slice(0, this.config.signals.signalPreviewLimit).map(signalView),
    }
  }

  private storyDispatches(member: VerifiedSpaceMember): ReadonlyMap<string, readonly SignalsDispatchView[]> {
    const registry = this.ctx.spaceRegistry
    const matching: { storyId: string; receipt: TeamDispatch }[] = []
    for (const receipt of registry.listTeamDispatches(member.spaceId, member.principalId)) {
      const storyId = dispatchStoryId(receipt.requestId)
      if (storyId !== undefined) matching.push({ storyId, receipt })
    }
    const byStory = new Map<string, SignalsDispatchView[]>()
    if (matching.length === 0) return byStory
    const runs = new Map(registry.snapshot(member.spaceId, member.principalId).runs.map(run => [run.id, run]))
    for (const { storyId, receipt } of matching) {
      const agent = registry.getAgent(receipt.targetPrincipalId)
      const agentLabel = agent === undefined || !this.canPage(member, agent.pageId, 'read') ? undefined : agent.name
      const run = receipt.runId === null ? undefined : runs.get(receipt.runId)
      const execution: SignalsDispatchView['execution'] = run === undefined || run.taskPageId !== receipt.taskPageId
        ? undefined : { phase: run.phase, ...(run.failure === null ? {} : { failureCode: run.failure.code }) }
      const rows = byStory.get(storyId) ?? []
      rows.push({ id: receipt.id, agentId: receipt.targetPrincipalId, state: receipt.state,
        ...(agentLabel === undefined ? {} : { agentLabel }),
        ...(receipt.taskPageId === null ? {} : { task: { spaceId: member.spaceId, pageId: receipt.taskPageId } }),
        ...(execution === undefined ? {} : { execution }),
      })
      byStory.set(storyId, rows)
    }
    return byStory
  }
}

function sourceIdentity(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (id === '' || id.length > 200) throw invalid('Invalid signal source id.')
  return id
}

function invalid(message: string): RemoteError<'gateway/bad-request'> {
  return new RemoteError('gateway/bad-request', message, {})
}

function minRelevance(request: SignalsListRequest): number {
  const value = request.minRelevance
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new RemoteError('gateway/bad-request', 'minRelevance must be a number between 0 and 1', {})
  }
  return value
}

function proposalView(found: FoundProposal | undefined): SignalsProposal {
  return found === undefined ? { state: 'none' } : { state: found.state, inboxItemId: found.item.id, title: found.item.title }
}

function signalView(record: SignalRecord): SignalsSignalView {
  return { source: record.source, title: record.title, publishedAt: record.publishedAt }
}

/** Orders distinct story ids; the store keeps ids unique, so equality never occurs. */
function compare(a: string, b: string): number {
  return a < b ? -1 : 1
}

function unauthenticated(reason: string): RemoteError<'signalsPage/unauthenticated'> {
  return new RemoteError('signalsPage/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function forbidden(reason: string): RemoteError<'signalsPage/forbidden'> {
  return new RemoteError('signalsPage/forbidden', `Signal radar access forbidden: ${reason}`, { reason })
}

export default SignalsController
