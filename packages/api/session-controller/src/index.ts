/** Session Remote owner: cold reads, explicit Agent commands, and live control state. */

import { hostname } from 'node:os'
import { resolve } from 'node:path'
import type { Agent, AgentHandle } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-fs'
import { Context, FiberState } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { errorChain, ReasoningEffortId, type MessageSource } from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-client-file-upload'
import { canOpenNativePath, nativeFileManager, nativeFileApplications, openNativeFileApplication, openNativeAssociatedPath, revealNativePath } from '@moonweaveai/orsus-native-command'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@moonweaveai/orsus-session'
import type { SessionInspection } from '@moonweaveai/orsus-session-persistence'
import type {} from '@moonweaveai/orsus-session-projection-cache'
import { SessionQueryError, type SessionObservation } from '@moonweaveai/orsus-session-query'
import { Remote, RemoteError, TypertRemoteService, peerUnaryRestriction, principalOf } from '@moonweaveai/orsus-typert-protocol'
import { canonicalClientTimeZone } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type {} from '@moonweaveai/orsus-api-remote-access'
import {
  ApiSessionAgentController,
  inspectApiSession,
  type ApiSessionAgentResult,
  AGENT_MISSING,
} from './agent.ts'
import { sessionOpenIssue } from './open-issue.ts'
import { SessionCheckpointController } from './checkpoints.ts'
import { SessionCommandController, hasPromptContent } from './commands.ts'
import { SessionControlController } from './control.ts'
import { SessionHistoryController } from './history.ts'
import { SessionFileReferences } from './file-references.ts'
import { ApiSessionList } from './list.ts'
import { buildModelCatalog, hasProviderApiKey } from './catalog.ts'
import { installModelSelectionProjection } from './model-selection-projection.ts'
import { SessionSkillCatalog } from './skill-catalog.ts'
import { SessionMediaReferences } from './media-references.ts'
import { ArchivedSessionGate } from './archived-session-gate.ts'
import { installSessionActivityProjection } from './activity-projection.ts'
import { SessionExcerpts } from './excerpt.ts'
import { SessionSideChats } from './side-chat.ts'
import { SessionWorkSessions } from './work-session.ts'
import {
  assertCallerMayCreateInSpace,
  ensureCallerActiveSpace,
  isMarkedWorkSession,
  isSharedGroupConversation,
  mayCallerContinueWorkSession,
  readSpaceRegistry,
  readSpaceRoot,
  resolveCallerDefaultSpaceId,
  resolveSpaceCaller,
} from './space-rights.ts'
import { collectUsage, type FoldedSession } from './usage-report.ts'
import {
  formatReadableSessionTitle,
  formatReadableWorkspaceName,
  isOpaqueIdentifier,
  type ReadableWorkspaceNameOptions,
} from './readable-names.ts'
import { SessionStorage } from './storage.ts'
import type {
  ModelCatalog,
  SessionWorkspacePathApplication,
  SessionAddress,
  SessionArtifactsRequest,
  SessionArtifactsValue,
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCloseSideChatRequest,
  SessionCreateRequest,
  SessionCreateValue,
  SessionExcerptRequest,
  SessionForWorkRequest,
  SessionForWorkValue,
  SessionWork,
  SessionExcerptValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionForkRequest,
  SessionForkValue,
  SessionListRequest,
  SessionListValue,
  SessionOpenWorkspacePathRequest,
  SessionOpenWorkspacePathValue,
  SessionPage,
  SessionPageRequest,
  SessionPromptRequest,
  SessionPromptValue,
  SessionPruneRequest,
  SessionPruneValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionRestorePointsRequest,
  SessionRestorePointsValue,
  SessionRestoreRequest,
  SessionRestoreValue,
  SessionSearchRequest,
  SessionStorageUsageValue,
  SessionSearchValue,
  SessionAllowFolderRequest,
  SessionAllowFolderValue,
  SessionOpenIssueRequest,
  SessionOpenIssueValue,
  SessionRepairRequest,
  SessionRepairValue,
  SessionContextBudgetRequest,
  SessionContextBudgetValue,
  SessionSelectModelRequest,
  SessionSetCompactionThresholdRequest,
  SessionSelectModelValue,
  SessionSideChatRequest,
  SessionSideChatValue,
  SessionProjectionsRequest,
  SessionProjectionsValue,
  SessionProjectionValues,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
  UsageReport,
} from './types.ts'

export type * from './types.ts'
export { ApiSessionNotFound } from './agent.ts'
export { SessionFileReferences } from './file-references.ts'
export { SessionSkillCatalog } from './skill-catalog.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host Session business API and Remote namespace owner. */
    sessionController: SessionController
  }
}

/**
 * Read the Session resource a history address names: the Session itself, or
 * the child Session whose transcript a subagent address reads.
 * @param request - history request carrying the durable address.
 * @returns the Session whose access the read requires.
 */
function addressedSession(request: { readonly address: SessionAddress }): SessionId {
  return request.address.kind === 'session' ? request.address.sessionId : request.address.childSessionId
}

/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
  /** Most side chats open at once across all Sessions. */
  readonly maxSideChats?: number
  /** Milliseconds one usage report spends reading stored Sessions before it answers with what it has. */
  readonly usageReadBudgetMs?: number
}

/** Deployment policy after schema defaults have been applied. */
type ResolvedConfig = Config & { readonly listWorkSliceMs: number; readonly maxSideChats: number; readonly usageReadBudgetMs: number }

/** Host integrations replaceable by direct unit tests. */
export interface SessionControllerInternals {
  /** Native default-application handoff. */
  readonly openPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native file-association query. */
  readonly fileApplications?: typeof nativeFileApplications
  /** Explicit registered-application handoff. */
  readonly openFileApplication?: typeof openNativeFileApplication
  /** Native file-manager handoff. */
  readonly revealPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native handoff availability probe. */
  readonly canOpenPath?: () => boolean
}

/** Host service backing the generated `ctx.remote.session` namespace. */
export class SessionController extends TypertRemoteService {
  static inject = [
    'agentDefaultModel',
    'agents',
    'attachments',
    'fileUploads',
    'fs',
    'llm',
    'remoteAccess',
    'sessions',
    'sessionProjections',
    'sessionQuery',
    'typert',
    'workspaceRegistry',
  ]

  static Config: z<Config, ResolvedConfig> = z.object({
    nativeOpen: z.boolean(),
    listWorkSliceMs: z.natural().min(1).default(16),
    maxSideChats: z.natural().min(1).default(4),
    usageReadBudgetMs: z.natural().min(1).default(1000),
  })

  private readonly agents: ApiSessionAgentController
  private readonly commands: SessionCommandController
  private readonly workSessions: SessionWorkSessions
  private readonly checkpoints: SessionCheckpointController
  private readonly controlState: SessionControlController
  private readonly history: SessionHistoryController
  private readonly listState: ApiSessionList
  private readonly excerpts: SessionExcerpts
  private readonly sideChats: SessionSideChats
  private readonly storage: SessionStorage
  /** Usage folded from stored logs, so a report reads only the Sessions that changed. */
  private readonly foldedUsage = new Map<string, FoldedSession>()
  private readonly usageReadBudgetMs: number
  private readonly openPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly fileApplications: typeof nativeFileApplications
  private readonly openFileApplication: typeof openNativeFileApplication
  private readonly revealPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly canOpenPath: () => boolean
  private readonly promotions = new Set<Promise<void>>()

  /**
   * @param ctx - Host context containing the Session capability assembly.
   * @param config - native-opener and list-scheduling deployment policy.
   * @param internals - host integrations replaceable by direct unit tests.
   */
  constructor(ctx: Context, config: Config, internals: SessionControllerInternals = {}) {
    super(ctx, 'sessionController', { namespace: 'session' })
    ctx.typert.resources.register('session', { field: 'sessionId' })
    const resolved = SessionController.Config(config)
    installModelSelectionProjection(ctx)
    installSessionActivityProjection(ctx)
    this.agents = new ApiSessionAgentController(ctx)
    this.excerpts = new SessionExcerpts(ctx)
    this.sideChats = new SessionSideChats(ctx, this.agents, resolved.maxSideChats)
    this.usageReadBudgetMs = resolved.usageReadBudgetMs
    this.commands = new SessionCommandController(ctx, this.agents, process.cwd())
    this.checkpoints = new SessionCheckpointController(ctx)
    this.workSessions = new SessionWorkSessions(ctx, this.commands, async (sessionId) => {
      const resolved = await this.agents.resolveAgent(sessionId)
      return 'agent' in resolved ? resolved.agent.session : undefined
    }, async sessionId => (await visibleSessionIds(ctx, [sessionId])).has(sessionId))
    ctx.effect(() => ctx.fileUploads.registerAgentResolver(async (sessionId) => {
      const result = await this.agents.resolveAgent(sessionId)
      if ('error' in result) throw result.error
      return result.agent
    }), 'session-controller: file-upload Agent resolver')
    this.controlState = new SessionControlController(ctx)
    // Registered before history so reverse-order teardown closes every
    // follower before waiting for already-admitted promotions.
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.promotions])
    }, 'session-controller.promotions')
    this.history = new SessionHistoryController(ctx, (observation) => { this.promote(observation) })
    this.listState = new ApiSessionList(ctx, resolved.listWorkSliceMs)
    this.storage = new SessionStorage(ctx, signal => this.listState.list(signal), ids => visibleSessionIds(ctx, ids))
    this.fileApplications = internals.fileApplications ?? nativeFileApplications
    this.openFileApplication = internals.openFileApplication ?? openNativeFileApplication
    this.openPath = internals.openPath ?? openNativeAssociatedPath
    this.revealPath = internals.revealPath ?? revealNativePath
    this.canOpenPath = internals.canOpenPath
      ?? (() => config.nativeOpen ?? (internals.openPath !== undefined || canOpenNativePath()))
    ctx.plugin(SessionFileReferences)
    ctx.plugin(SessionMediaReferences)
    ctx.plugin(SessionSkillCatalog)
    // An archived Session, or a subagent descendant of one, runs no model step
    // until it is restored; what it still runs is stopped by the owners that
    // answer the Workspace registry's archive-admission events.
    ctx.plugin(ArchivedSessionGate)

    ctx.on('session/created', (session) => {
      if (this.sideChats.owns(session.id)) return
      const account = accountScope(ctx)
      const publish = (): void => { ctx.emit('api-session/added', this.listState.summaryFor(session)) }
      if (account === undefined) { publish(); return }
      // Ownership is Host bookkeeping: a Session created by an Agent's tool (a subagent child) must not record it as
      // that Agent, whose credential grants do not cover the account directory.
      void ctx.agents.withoutInitiator(() => account.noteSession(session.id))
        .catch((error: unknown) => {
          ctx.logger.error(`session-controller: recording the owner of "${session.id}" failed: ${errorChain(error)}`)
        })
        .finally(() => {
          // The Host may have stopped, or the Session may have been removed, while the account recorded its owner.
          if (ctx.fiber.state === FiberState.ACTIVE && ctx.sessions.get(session.id) === session) publish()
        })
    })
    ctx.on('session/disposed', (session) => {
      if (!this.sideChats.owns(session.id)) ctx.emit('api-session/removed', session.id)
    })
    const publishAgentAvailability = ({ agent }: { agent: Agent }): undefined => {
      if (!this.sideChats.owns(agent.id) && ctx.sessions.get(agent.id) === agent.session) {
        ctx.emit('api-session/added', this.listState.summaryFor(agent.session))
      }
    }
    ctx.on('agent/created', publishAgentAvailability)
    ctx.on('agent/disposed', publishAgentAvailability)
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.agents.activateDeferredSelection(agent)
      if (!this.sideChats.owns(agent.id)) ctx.emit('api-session/status', agent.id, status === 'running')
    })
    ctx.on('agent/error', ({ agent, error }) => {
      if (!this.sideChats.owns(agent.id)) ctx.emit('api-session/error', agent.id, errorChain(error))
    })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/end') {
        const agent = ctx.agents.get(session.id)
        if (agent?.session === session) this.agents.activateDeferredSelection(agent)
      }
      if (event.type === 'request/header') {
        const agent = ctx.agents.get(session.id)
        if (agent?.session === session) this.agents.consumeSelection(
          agent,
          event.data.header.config.provider,
          event.data.header.config.model,
          event.data.header.config.reasoningEffort,
        )
      }
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
      ctx.emit('api-session/activity', session.id, event.time)
    })
  }

  private promote(observation: SessionObservation): void {
    const sessionId = observation.header.id
    const task = (async () => {
      using ownedObservation = observation
      const result = await this.agents.resolveObservedAgent(ownedObservation)
      // The open conversation already says that its agent is gone and offers another.
      if ('error' in result && !(result.error.code === 'session/agent-busy' && 'reason' in result.error.details
        && result.error.details.reason === AGENT_MISSING)) {
        this.ctx.emit('api-session/error', sessionId, result.error.message)
      }
    })().catch((error: unknown) => {
      this.ctx.logger.error(`session-controller: background activation for "${sessionId}" failed: ${errorChain(error)}`)
    })
    this.promotions.add(task)
    void task.finally(() => { this.promotions.delete(task) })
  }

  /**
   * Resolve or resume one ordinary Session for another Host API domain.
   * @param sessionId - Session identity whose Agent owns the operation.
   * @returns the live Agent or the stable Session-domain failure.
   */
  resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.agents.resolveAgent(sessionId)
  }

  /**
   * Inspect one attached or persisted Session without activating its Agent.
   * @param sessionId - durable Session identity.
   * @param signal - optional caller cancellation for persistence reads.
   * @returns the current attached state or persisted header and event prefix.
   */
  inspect(
    sessionId: SessionId,
    signal?: AbortSignal,
  ): Promise<SessionInspection> {
    const attached = this.ctx.sessions.get(sessionId)
    if (attached !== undefined) {
      return Promise.resolve({
        meta: attached.header,
        inheritedEventCount: attached.inheritedEventCount,
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        events: attached.snapshotEvents(),
      })
    }
    return inspectApiSession(this.ctx, sessionId, signal)
  }

  /**
   * Fold token, cache, tool, and message usage from recent local sessions.
   * @param _request - window end in Unix milliseconds.
   * @param signal - cancellation for the session listing and each log read.
   * @returns usage from the last 30 days; `pending` counts the Sessions a further request adds.
   */
  @Remote('usageReport')
  async usageReport(_request: { readonly now: number }, signal: AbortSignal): Promise<UsageReport> {
    const listed = await this.ctx.sessionQuery.listSessions(signal)
    const visible = await visibleSessionIds(this.ctx, listed.map(record => record.header.id))
    const stored = await this.ctx.get('sessionPersistence')?.list({ signal }) ?? []
    return collectUsage(this.ctx.sessionQuery, _request.now, signal, {
      visible: id => Promise.resolve(visible.has(id)),
      revisions: new Map(stored.map(snapshot => [snapshot.header.id, snapshot.revision])),
      folded: this.foldedUsage,
      budgetMs: this.usageReadBudgetMs,
      resolveTitle: (sessionId, header, events) => resolveUsageSessionTitle(this.ctx, sessionId as SessionId, header, events),
    })
  }

  /**
   * Total the stored Session logs the caller can see.
   * @param _request - reserved empty request.
   * @param signal - cancellation for the persistence listing.
   * @returns Session, event, and byte counts and the oldest creation time.
   */
  @Remote('storageUsage')
  storageUsage(_request: Record<string, never>, signal: AbortSignal): Promise<SessionStorageUsageValue> {
    return this.storage.usage(signal)
  }

  /**
   * Preview or remove stored Sessions idle for a number of days. A removal is permanent and owner-only.
   * @param request - idle days, preview flag, and for a removal the previewed Session count.
   * @param signal - cancellation for the selection and between removals.
   * @returns the selection and how many Sessions were removed.
   */
  @Remote('prune')
  prune(request: SessionPruneRequest, signal: AbortSignal): Promise<SessionPruneValue> {
    return this.storage.prune(request, this.calledByOwner('prune'), signal)
  }

  /**
   * Read all visible Session rows without resuming an Agent.
   * @param _request - reserved empty list request.
   * @param signal - cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  @Remote('list')
  async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue> {
    const items = await this.listState.list(signal)
    const visible = await visibleSessionIds(this.ctx, items.map(item => item.sessionId))
    return {
      items: items.filter(item => !this.sideChats.owns(item.sessionId) && visible.has(item.sessionId)
        && this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })),
      ...this.listProblems(),
    }
  }

  /** What the listing left out: paths for the Host owner, the number alone for everyone else. */
  private listProblems(): Pick<SessionListValue, 'problems'> {
    const persistence = this.ctx.get('sessionPersistence')
    const entries = typeof persistence?.problems === 'function' ? persistence.problems() : []
    if (entries.length === 0) return {}
    return { problems: { count: entries.length, ...(this.calledByOwner('list') ? { entries } : {}) } }
  }

  /**
   * Search visible Session content without resuming an Agent. A non-owner
   * receives only the hits whose Session `allows()` admits; `hasMore`
   * describes the bounded result before that filtering.
   * @param request - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  @Remote('search')
  async search(request: SessionSearchRequest, signal: AbortSignal): Promise<SessionSearchValue> {
    const result = await this.listState.search(request.query, signal)
    const visible = await visibleSessionIds(this.ctx, result.items.map(item => item.sessionId))
    return { ...result, items: result.items.filter(item => visible.has(item.sessionId) && this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named blank Session while it is reusable.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  @Remote('create')
  create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    return this.commands.create(request, this.ctx.invocation?.peer)
  }

  /**
   * The one work session of a task, goal, automation, computer job, side chat or CLI worker.
   * @param request - kind, item identity, and what a newly created session starts with.
   * @returns the session identity and whether it was created now.
   */
  @Remote('forWork')
  async forWork(request: SessionForWorkRequest): Promise<SessionForWorkValue> {
    await ensureCallerActiveSpace(this.ctx, this.ctx.invocation)
    return this.workSessions.forWork(request, this.ctx.invocation)
  }

  /**
   * The identity `forWork` would give an item without a kept link, for Host starters that record it first.
   * @param work - kind and item identity.
   * @returns the derived Session identity.
   */
  workSessionIdFor(work: SessionWork): SessionId {
    return this.workSessions.idFor(work)
  }

  /**
   * Record what a live Session works on, for Host starters that build the Agent themselves.
   * @param session - the live Session.
   * @param work - kind and item identity.
   */
  markWork(session: Session, work: SessionWork): void {
    this.workSessions.mark(session, work)
  }

  /**
   * Create a fresh Session with the ordinary defaults for a Host caller that manages its Agent's lifetime.
   * @param owner - Host Context that owns the Agent.
   * @param signal - cancellation during creation.
   * @param sessionId - identity of an item's work Session, from `workSessionIdFor`; a fresh one when omitted.
   * @returns the caller-owned Agent and disposer.
   */
  createOwnedSession(owner: Context, signal: AbortSignal, sessionId?: SessionId): Promise<AgentHandle> {
    return this.commands.createOwnedSession(owner, signal, sessionId)
  }

  /**
   * Select one Session-local model after explicitly resuming the Session; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session, without waiting for default persistence.
   */
  @Remote('selectModel')
  selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    return this.commands.selectModel(request)
  }

  /**
   * Read the compaction thresholds and server instructions the context popover shows.
   * @param request - Session identity.
   * @returns the offered thresholds and the instruction estimate.
   */
  @Remote('contextBudget')
  contextBudget(request: SessionContextBudgetRequest): Promise<SessionContextBudgetValue> {
    return this.commands.contextBudget(request)
  }

  /**
   * Record one Session's own automatic compaction threshold.
   * @param request - Session identity and an offered choice, or null for the backend policy.
   * @returns after the choice is in the Session log.
   */
  @Remote('setCompactionThreshold')
  setCompactionThreshold(request: SessionSetCompactionThresholdRequest): Promise<void> {
    return this.commands.setCompactionThreshold(request)
  }

  /**
   * Let one Session also write under a folder outside its workspace.
   * @param request - Session identity and the folder a person confirmed.
   * @returns the canonical folder recorded in the Session log.
   */
  @Remote('allowFolder')
  allowFolder(request: SessionAllowFolderRequest): Promise<SessionAllowFolderValue> {
    return this.commands.allowFolder(request)
  }

  /**
   * Say what a stored Session lacks to continue, without resuming it.
   * @param request - Session identity.
   * @returns the missing folder, agent, or model, or null.
   */
  @Remote('openIssue')
  async openIssue(request: SessionOpenIssueRequest): Promise<SessionOpenIssueValue> {
    await this.assertSessionVisible(request.sessionId)
    return { issue: await sessionOpenIssue(this.ctx, request.sessionId) }
  }

  /**
   * Replace the missing agent or folder of one Session with the one a person chose.
   * @param request - Session identity and the replacement.
   * @param signal - cancellation before the folder is recorded.
   * @returns what the Session still lacks.
   */
  @Remote('repair')
  async repair(request: SessionRepairRequest, signal: AbortSignal): Promise<SessionRepairValue> {
    await this.assertSessionVisible(request.sessionId)
    if (request.agentPreset !== undefined) await this.agents.replaceMissingPreset(request.sessionId, request.agentPreset)
    if (request.folder !== undefined) {
      await this.commands.changeFolder(
        request.sessionId,
        request.location === undefined ? request.folder : { folder: request.folder, location: request.location },
        signal,
      )
    }
    return { issue: await sessionOpenIssue(this.ctx, request.sessionId) }
  }

  /**
   * Select the first available account model after login when no provider API key is configured.
   * @returns after saving the first available model or retaining the existing default.
   */
  @Remote
  async initializeDefaultModel(): Promise<void> {
    const provider = 'orsus-account'
    if (await hasProviderApiKey(this.ctx)) return
    const catalog = await buildModelCatalog(this.ctx)
    const model = catalog.groups.find(group => group.id === provider)?.models[0]
    if (model === undefined) throw new RemoteError('session/provider-models-unavailable',
      `provider "${provider}" has no available models`, { provider })
    const selection = { provider, model: model.id,
      ...model.reasoning?.defaultEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(model.reasoning.defaultEffort) },
    }
    await this.ctx.agentDefaultModel.saveSelection(selection)
  }

  /**
   * Describe every currently routable model for Host-generation selectors.
   * @returns provider-grouped models, the deployment default, and isolated provider failures.
   */
  @Remote('modelCatalog')
  modelCatalog(): Promise<ModelCatalog> {
    return buildModelCatalog(this.ctx)
  }

  /**
   * Report whether this deployment can hand a Session workspace path to a native desktop.
   * @returns true when the matching open operation is available.
   */
  @Remote
  canOpenWorkspacePath(): boolean {
    return this.canOpenPath()
  }

  /**
   * Describe the serving desktop for authenticated file-action routes.
   * @returns Host name, configured availability, and platform-specific file-manager behavior.
   */
  workspaceDesktop(): { name: string; available: boolean; fileManager: 'finder' | 'explorer' | 'directory' | null } {
    const fileManager = nativeFileManager()
    return { name: hostname(), available: fileManager !== null && this.canOpenPath(), fileManager }
  }

  /**
   * Verify one path through the composed filesystem and open it on the Host desktop.
   * @param request - path after best-effort Session workspace resolution.
   * @param signal - caller lifetime; abort terminates the native command.
   * @returns confirmation after the native opener accepts the path.
   * @throws RemoteError when the request is invalid, has no verified Host mapping, is cancelled, or the opener fails.
   */
  @Remote('openWorkspacePath')
  async openWorkspacePath(
    request: SessionOpenWorkspacePathRequest,
    signal: AbortSignal,
  ): Promise<SessionOpenWorkspacePathValue> {
    return this.openAuthorizedWorkspacePath(request, signal)
  }

  /**
   * Verify a Host path and optionally apply a domain's final authorization before native handoff.
   * @param request - existing native open or reveal operation.
   * @param signal - caller lifetime; cancellation is checked after authorization.
   * @param authorize - Host-only asynchronous validation returning its final synchronous grant check.
   * @returns confirmation after the native opener accepts the path; no Agent is activated.
   */
  async openAuthorizedWorkspacePath(
    request: SessionOpenWorkspacePathRequest,
    signal: AbortSignal,
    authorize?: (path: string) => Promise<() => void>,
  ): Promise<SessionOpenWorkspacePathValue> {
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      const check = authorize === undefined ? undefined : await authorize(path)
      signal.throwIfAborted()
      check?.()
      if (request.action === 'reveal') await this.revealPath(path, signal)
      else if (request.application !== undefined) await this.openFileApplication(path, request.application, signal)
      else await this.openPath(path, signal)
      return { opened: true }
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'path open was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError(
        'gateway/internal',
        'path open failed',
        {},
        { cause: error },
      )
    }
  }

  /**
   * Query current file handlers on the serving desktop without activating an Agent.
   * @param request - file path in Host filesystem syntax.
   * @param signal - caller lifetime, propagated to filesystem and desktop queries.
   * @returns OS application names, icons, and default selection; empty when desktop opening is unavailable.
   * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
   */
  @Remote('workspacePathApplications')
  async workspacePathApplications(
    request: { readonly path: string }, signal: AbortSignal,
  ): Promise<readonly SessionWorkspacePathApplication[]> {
    if (!this.canOpenPath()) return []
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      return await this.fileApplications(path, signal)
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'application query was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError('gateway/internal', 'file application query failed', {}, { cause: error })
    }
  }

  private async verifyDesktopPath(path: string, signal: AbortSignal): Promise<string> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'A non-empty file path is required', {})
    signal.throwIfAborted()
    const hostPath = resolve(path)
    const { fs } = this.ctx
    const mapped = fs.processPathFromHostPath(hostPath)
    if (mapped === undefined || fs.processPath(await fs.resolve(mapped, { signal })) !== hostPath) {
      throw new RemoteError('gateway/bad-request', 'Path has no verified Host path', {})
    }
    signal.throwIfAborted()
    return hostPath
  }

  /**
   * Rename one Session after explicitly resuming it.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  @Remote('rename')
  rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    return this.commands.rename(request)
  }

  /**
   * Fork one cold-readable exact event prefix into a new Session. An omitted
   * boundary selects the latest completed-turn prefix; an open cut receives
   * synthetic fork closers.
   * @param request - source Session, optional exact inclusive event boundary, and migration preflight choice.
   * @returns the new Session identity.
   */
  @Remote('fork')
  fork(request: SessionForkRequest): Promise<SessionForkValue> {
    return this.commands.fork(request, this.ctx.invocation)
  }

  /**
   * List the restore points a Session's log announces and whether this Host can still restore each one.
   * @param request - Session identity.
   * @returns the points in log order.
   */
  @Remote('restorePoints')
  restorePoints(request: SessionRestorePointsRequest): Promise<SessionRestorePointsValue> {
    return this.checkpoints.restorePoints(request)
  }

  /**
   * Return a live Session's workspace to a restore point ("revert all"). The call is sensitive: only the owner's
   * own call, or one carrying an allowed approval request for exactly this point, proceeds. The current state is
   * saved first as a point of its own, and branching from a point is `fork` at its `cutSeq`.
   * @param request - Session, restore point, and the approval request id for a non-owner caller.
   * @param signal - cancels the restore between files.
   * @returns the saved point, the audit event, and the file counts.
   */
  @Remote('restore')
  restore(request: SessionRestoreRequest, signal: AbortSignal): Promise<SessionRestoreValue> {
    return this.checkpoints.restore(request, this.calledByOwner('restore'), signal)
  }

  /**
   * Index the files a Session's turns handed to the user: presented files and each turn's observed changes.
   * @param request - Session identity.
   * @returns the artifacts in turn order and the turns whose changes this Host can no longer list.
   */
  @Remote('artifacts')
  artifacts(request: SessionArtifactsRequest): Promise<SessionArtifactsValue> {
    return this.checkpoints.artifacts(request)
  }

  /**
   * Read the newest visible messages of a Session without activating its Agent: user and assistant text only,
   * each cut to a fixed length, with no tool traffic, reasoning, system text, or attachments.
   * @param request - Session and message budget.
   * @param signal - cancellation for the persistence read.
   * @returns the messages, oldest first.
   */
  @Remote('excerpt')
  excerpt(request: SessionExcerptRequest, signal: AbortSignal): Promise<SessionExcerptValue> {
    return this.excerpts.read(request, signal)
  }

  /**
   * Ask a side question about a Session's conversation. The first call forks the Session's latest completed turn
   * into an in-memory Agent that has no tools and writes nothing to the Session or to storage; later calls with
   * the returned id continue that side chat.
   * @param request - Session, optional open side chat, and the question.
   * @param signal - cancellation before the question is admitted.
   * @returns the side chat id and the answer.
   */
  @Remote('sideChat')
  sideChat(request: SessionSideChatRequest, signal: AbortSignal): Promise<SessionSideChatValue> {
    return this.sideChats.ask(request, signal)
  }

  /**
   * Discard one side chat and its in-memory conversation.
   * @param request - side chat to close; an id that is not open is already closed.
   */
  @Remote('closeSideChat')
  async closeSideChat(request: SessionCloseSideChatRequest): Promise<void> {
    await this.sideChats.close(request)
  }

  /**
   * Admit one prompt after explicitly resuming its Session.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param signal - caller cancellation before prompt admission begins.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  @Remote('prompt')
  async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    signal.throwIfAborted()
    await this.assertSessionVisible(request.sessionId)
    await this.assertMaySendToWorkSession(request.sessionId, 'session/prompt', signal)
    if (!hasPromptContent(request.content)) {
      throw new RemoteError('gateway/bad-request', 'prompt content must include non-whitespace text or an attachment', {})
    }
    const clientTimeZone = request.clientTimeZone === undefined
      ? undefined
      : canonicalClientTimeZone(request.clientTimeZone)
    if (request.clientTimeZone !== undefined && clientTimeZone === undefined) {
      throw new RemoteError(
        'session/invalid-time-zone',
        'clientTimeZone must be UTC or a valid IANA Area/Location name',
        { value: request.clientTimeZone },
      )
    }
    // The caller is recorded only when it is not the owner, so owner messages keep their exact source.
    const principal = principalOf(this.ctx.invocation)
    const source: MessageSource = {
      kind: 'user',
      rpcId: request.requestId,
      ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      ...(principal === undefined ? {} : { principal }),
      ...(this.calledByOwner('prompt') && this.ctx.waterfall('api-session/records-owner-prompt', request.sessionId, () => false)
        ? { ownerEntry: true as const }
        : {}),
    }
    return this.commands.prompt(request, source)
  }

  /**
   * Read one image proven reachable from the addressed Session log.
   * @param request - Session and attachment identities used for authorization.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  @Remote('attachment')
  attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    return this.commands.attachment(request)
  }

  /**
   * Mutate one still-pending queue occurrence, resuming a cold Agent first.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  @Remote('updateQueue')
  async updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    await this.assertMaySendToWorkSession(request.sessionId, 'session/updateQueue', AbortSignal.timeout(5_000))
    return this.commands.updateQueue(request, this.calledByOwner('updateQueue'))
  }

  private async assertMaySendToWorkSession(
    sessionId: SessionId,
    action: 'session/prompt' | 'session/updateQueue',
    signal: AbortSignal,
  ): Promise<void> {
    const invocation = this.ctx.invocation
    // A member calls through this service's own Remote methods; Host code and other services check their caller first.
    if (invocation?.service !== 'sessionController') return
    const caller = resolveSpaceCaller(this.ctx, invocation)
    if (caller.kind === 'unmounted') return
    const live = this.ctx.sessions.get(sessionId)
    let hasWorkProjection = live !== undefined && this.ctx.sessionProjections.stateOf(live, 'sessionWork') !== null
    if (!hasWorkProjection && live === undefined) {
      const projected = await this.projections({ sessionId }, signal).catch(() => null)
      hasWorkProjection = projected?.values.sessionWork != null
    }
    if (!isMarkedWorkSession(this.ctx, sessionId, hasWorkProjection)) return
    const root = readSpaceRoot(this.ctx)
    const registry = readSpaceRegistry(this.ctx)
    const spaceId = root?.spaceOfSession?.(sessionId)
      ?? registry?.getSessionWorkSet?.(sessionId)?.spaceId
      ?? registry?.getSessionRun?.(sessionId)?.spaceId
      ?? resolveCallerDefaultSpaceId(this.ctx, caller)
    if (caller.kind === 'person') {
      if (isSharedGroupConversation(this.ctx, sessionId, caller.principalId)) return
      if (spaceId !== undefined && registry?.hasAccessGrant?.(spaceId, 'session', sessionId, caller.principalId) === true
        && registry.hasLeftSpace?.(spaceId, caller.principalId) !== true) {
        return
      }
    }
    assertCallerMayCreateInSpace(this.ctx, caller, spaceId, action)
    if (!mayCallerContinueWorkSession(this.ctx, sessionId, spaceId, caller)) {
      throw new RemoteError('remote-access/denied', 'This conversation belongs to another member.', {
        action,
        reason: 'This conversation belongs to another member.',
      })
    }
  }

  /**
   * Whether this call is the named Remote method of this service, made by an unrestricted owner Peer. A call
   * from Host code is not one, also when that code runs inside another Remote call and so shares its Context.
   * A Peer limited to listed endpoints (a Space sign-in or the watchdog) carries the owner principal and does
   * not qualify.
   */
  private calledByOwner(method: 'list' | 'prompt' | 'updateQueue' | 'restore' | 'prune'): boolean {
    const invocation = this.ctx.invocation
    if (invocation === undefined || invocation.service !== 'sessionController' || invocation.request.method !== method) return false
    // Widened so a Principal kind added later is excluded by this comparison.
    const principalKind: string = invocation.peer.principal.kind
    return principalKind === 'owner' && peerUnaryRestriction(invocation.peer) === undefined
  }

  /**
   * Cancel one active Agent turn without dropping its pending inbox.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  @Remote('cancel')
  cancel(request: SessionCancelRequest): SessionCancelValue {
    return this.commands.cancel(request)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @param request - durable address, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page.
   */
  @Remote({ name: 'page', resources: { session: addressedSession } })
  async page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionPage> {
    await this.assertSessionVisible(addressedSession(request))
    return this.history.page(request, signal)
  }

  /**
   * Follow one Session log from its opening or resume cursor.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns a complete opening snapshot followed by gap-free durable event
   *   frames and optional cursorless assistant-stream frames.
   */
  @Remote({ mode: 'stream', resources: { session: addressedSession } })
  async *follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    await this.assertSessionVisible(addressedSession(request))
    yield* this.history.follow(request, signal)
  }

  /**
   * Read exact projections, returning cached hints only when migration is required.
   * @param request - Session whose current values are required.
   * @param signal - cancellation for the Session read.
   * @returns a sequenced baseline, cached hints when migration is deferred, or null when absent.
   */
  @Remote('projections')
  async projections(request: SessionProjectionsRequest, signal: AbortSignal): Promise<SessionProjectionsValue> {
    const { sessionId } = request
    if (sessionId.length === 0) {
      throw new RemoteError('gateway/bad-request', 'sessionId must not be empty', {})
    }
    const visible = await visibleSessionIds(this.ctx, [sessionId])
    if (!visible.has(sessionId)) return null
    try {
      signal.throwIfAborted()
      const live = this.liveProjections(sessionId)
      if (live !== undefined) return live
      const stored = await this.ctx.get('sessionPersistence')?.stat(sessionId, { signal })
      signal.throwIfAborted()
      const attached = this.liveProjections(sessionId)
      if (attached !== undefined) return attached
      if (stored === undefined) return null
      if (stored.formatStatus === 'migration-required') {
        const cached = this.ctx.get('sessionProjectionCache')?.cachedSnapshot(stored.header)
        return { kind: 'migration-required', values: { ...cached?.values } as SessionProjectionValues }
      }
      using observation = await this.ctx.sessionQuery.observeSession(sessionId, { signal })
      const projections = observation.projections
      if (projections === undefined) {
        throw new RemoteError('session/projections-unavailable', 'Session projections are unavailable', {})
      }
      return { kind: 'sequenced', asOfSeq: projections.asOfSeq, values: projections.values as SessionProjectionValues }
    } catch (error: unknown) {
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        return this.liveProjections(sessionId) ?? null
      }
      if (signal.aborted || (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_ABORTED')) {
        throw new RemoteError('gateway/cancelled', 'Session projection read was cancelled', {}, { cause: error })
      }
      if (error instanceof RemoteError) throw error
      throw new RemoteError('gateway/internal', 'Session projection read failed', {}, { cause: error })
    }
  }

  private liveProjections(
    sessionId: SessionId,
  ): Extract<SessionProjectionsValue, { readonly kind: 'sequenced' }> | undefined {
    const session = this.ctx.sessions.get(sessionId)
    if (session === undefined) return undefined
    const snapshot = this.ctx.sessionProjections.snapshot(session)
    return { kind: 'sequenced', asOfSeq: snapshot.asOfSeq, values: snapshot.values as SessionProjectionValues }
  }

  /**
   * Stream a complete live-control baseline followed by replacement frames.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns one complete baseline followed by live replacement frames.
   */
  @Remote({ mode: 'stream' })
  async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    for await (const frame of this.controlState.control(signal)) {
      switch (frame.type) {
        case 'baseline': {
          const ids = Object.keys(frame.value.projections)
          const visible = await visibleSessionIds(this.ctx, ids)
          const projections = Object.fromEntries(Object.entries(frame.value.projections)
            .filter(([sessionId]) => visible.has(sessionId) && this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })))
          yield { type: 'baseline', value: { ...frame.value, projections } }
          break
        }
        case 'projection': {
          const visible = await visibleSessionIds(this.ctx, [frame.sessionId])
          if (visible.has(frame.sessionId) && this.ctx.remoteAccess.allows({ kind: 'session', id: frame.sessionId })) yield frame
          break
        }
        /* v8 ignore next -- closed control-frame union. */
        default:
          assertNever(frame)
      }
    }
  }

  private async assertSessionVisible(sessionId: SessionId): Promise<void> {
    const visible = await visibleSessionIds(this.ctx, [sessionId])
    if (!visible.has(sessionId)) {
      throw new RemoteError('session/not-found', `Session "${sessionId}" not found`, { sessionId })
    }
  }

}

interface AccountSessionScope {
  sessionVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>>
  noteSession(id: string): Promise<void>
}

/** Account service when the account plugin is mounted; absent in a session-only host. */
function accountScope(ctx: Context): AccountSessionScope | undefined {
  const account = ctx.get('orsusAccount') as Partial<AccountSessionScope> | undefined
  if (account?.sessionVisibleIds === undefined || account.noteSession === undefined) return undefined
  return account as AccountSessionScope
}

/** @param ctx - host context. @param ids - listed session ids. @returns every id when no account is mounted. */
async function visibleSessionIds(ctx: Context, ids: readonly string[]): Promise<ReadonlySet<string>> {
  const account = accountScope(ctx)
  if (account === undefined) return new Set(ids)
  return account.sessionVisibleIds(ids)
}

interface ResidentSummaryLike {
  readonly id: string
  readonly name?: string
  readonly charter?: { readonly role?: { readonly title?: string } }
}

interface ResidentThreadLike {
  readonly sessionId: string
  readonly residentId: string
  readonly topicKey: string
  readonly kind?: string
}

interface ResidentRegistryLike {
  get?(id: string): ResidentSummaryLike | undefined
  list?(): readonly ResidentSummaryLike[]
  threads?(id: string): readonly ResidentThreadLike[]
}

interface ResidentBindingLike {
  boundResidentId?(sessionId: SessionId): string | undefined
}

interface SpaceChatChannelLike {
  readonly id: string
  readonly scope?: { readonly kind?: string; readonly ref?: string }
  readonly group?: { readonly name?: string }
  readonly topic?: string
}

interface SpaceChatLookupLike {
  channel?(id: string): SpaceChatChannelLike | undefined
  channels?(member: unknown): readonly SpaceChatChannelLike[]
}

const GENERIC_RESIDENT_LABELS = new Set(['智能体会话', 'agent session', 'resident session', 'standard'])

function readableNonGeneric(value: string | undefined): string {
  const clean = formatReadableSessionTitle(value)
  if (clean === '') return ''
  return GENERIC_RESIDENT_LABELS.has(clean.toLowerCase()) ? '' : clean
}

function findResidentThreadRecord(
  residents: ResidentRegistryLike | undefined,
  sessionId: SessionId,
  boundId: string | undefined,
): ResidentThreadLike | undefined {
  if (residents?.threads === undefined) return undefined
  if (boundId !== undefined) {
    const direct = residents.threads(boundId).find(thread => thread.sessionId === sessionId)
    if (direct !== undefined) return direct
  }
  const allResidents = residents.list?.() ?? []
  for (const candidate of allResidents) {
    if (candidate.id === boundId) continue
    const hit = residents.threads(candidate.id).find(thread => thread.sessionId === sessionId)
    if (hit !== undefined) return hit
  }
  return undefined
}

function resolveTopicContextLabel(
  ctx: Context,
  thread: ResidentThreadLike | undefined,
  topicSuffix: string | undefined,
  resident: ResidentSummaryLike | undefined,
): string {
  const topicKey = thread?.topicKey
  if (topicKey !== undefined) {
    if (topicKey.startsWith('chat:')) {
      const channelId = topicKey.slice('chat:'.length)
      const spaceChat = ctx.get('spaceChat' as string) as SpaceChatLookupLike | undefined
      const channel = spaceChat?.channel?.(channelId)
      const groupName = readableNonGeneric(channel?.group?.name)
      if (groupName !== '') return groupName
      if (channel?.scope?.kind === 'dm') return '私信'
      const topic = readableNonGeneric(channel?.topic)
      if (topic !== '') return topic
      const fallbackChannel = readableNonGeneric(channelId)
      return fallbackChannel !== '' ? fallbackChannel : '私信'
    }
    if (
      thread?.kind === 'triage'
      || thread?.kind === 'maintenance'
      || topicKey.startsWith('triage:')
      || topicKey.startsWith('maintenance:')
      || /^(?:heartbeat|patrol|duty)/iu.test(topicKey)
    ) {
      return '例行巡检'
    }
    if (topicKey === 'main' || thread?.kind === 'main') {
      return readableNonGeneric(resident?.charter?.role?.title) || '主会话'
    }
    const readableTopic = readableNonGeneric(topicKey)
    if (readableTopic !== '') return readableTopic
  }
  const suffixLabel = readableNonGeneric(topicSuffix)
  if (suffixLabel !== '') return suffixLabel
  return readableNonGeneric(resident?.charter?.role?.title)
}

function extractTextFromEvents(events: readonly SessionEvent[] | undefined): {
  readonly systemTexts: readonly string[]
  readonly userTexts: readonly string[]
} {
  if (events === undefined || events.length === 0) return { systemTexts: [], userTexts: [] }
  const systemTexts: string[] = []
  const userTexts: string[] = []
  for (const event of events) {
    if (event.type === 'request/header') {
      const headerData = event.data as { readonly header?: { readonly system?: unknown } }
      if (typeof headerData.header?.system === 'string' && headerData.header.system.trim() !== '') {
        systemTexts.push(headerData.header.system)
      }
    } else if (event.type === 'user/message') {
      const content = event.data.content
      if (Array.isArray(content)) {
        const blocks: readonly unknown[] = content
        for (const block of blocks) {
          if (
            typeof block === 'object'
            && block !== null
            && 'type' in block
            && block.type === 'text'
            && 'text' in block
            && typeof block.text === 'string'
            && block.text.trim() !== ''
          ) {
            userTexts.push(block.text)
            break
          }
        }
      }
    }
    if (systemTexts.length >= 2 && userTexts.length >= 3) break
  }
  return { systemTexts, userTexts }
}

function inferEvictedResidentIdentity(
  residents: ResidentRegistryLike | undefined,
  header: SessionHeader | undefined,
  events: readonly SessionEvent[] | undefined,
): { readonly resident?: ResidentSummaryLike; readonly fallbackName?: string; readonly inferredContext?: string } {
  const { systemTexts, userTexts } = extractTextFromEvents(events)
  const combined = [...systemTexts, ...userTexts].join('\n')
  const allResidents = residents?.list?.() ?? []
  let matchedResident: ResidentSummaryLike | undefined
  for (const candidate of allResidents) {
    if (candidate.id !== '' && combined.includes(candidate.id)) {
      matchedResident = candidate
      break
    }
    const cleanName = readableNonGeneric(candidate.name)
    if (cleanName !== '' && systemTexts.some(text => text.includes(cleanName))) {
      matchedResident = candidate
      break
    }
  }
  let fallbackName: string | undefined
  if (matchedResident === undefined) {
    for (const sys of systemTexts) {
      const match = /(?:You are|你是|Resident[:：]|Agent[:：])\s*[「"']?([^\n「」"'，,。.()（）]{2,40})/iu.exec(sys)
      const extracted = readableNonGeneric(match?.[1])
      if (extracted !== '') {
        fallbackName = extracted
        break
      }
    }
    if (fallbackName === undefined) {
      const preset = readableNonGeneric(header?.agentPreset)
      if (preset !== '') fallbackName = preset
    }
  }
  let inferredContext: string | undefined
  if (/(?:triage|maintenance|heartbeat|patrol|例行巡检|定期巡检)/iu.test(combined)) {
    inferredContext = '例行巡检'
  } else {
    const channelMatch = /(?:channel|群聊|频道)[:：\s]+[「"']?([^\n「」"'，,。.]{2,40})/iu.exec(combined)
    const channelName = readableNonGeneric(channelMatch?.[1])
    if (channelName !== '') inferredContext = channelName
    else if (/(?:\bDM\b|私信|direct message)/iu.test(combined)) inferredContext = '私信'
  }
  return {
    ...(matchedResident === undefined ? {} : { resident: matchedResident }),
    ...(fallbackName === undefined ? {} : { fallbackName }),
    ...(inferredContext === undefined ? {} : { inferredContext }),
  }
}

function resolveUsageSessionTitle(
  ctx: Context,
  sessionId: SessionId,
  header?: SessionHeader,
  events?: readonly SessionEvent[],
): string | undefined {
  const bindings = ctx.get('residentBindings' as string) as ResidentBindingLike | undefined
  const comms = ctx.get('workspaceComms' as string) as ResidentBindingLike | undefined
  const residents = ctx.get('residents' as string) as ResidentRegistryLike | undefined
  const directBoundId = bindings?.boundResidentId?.(sessionId) ?? comms?.boundResidentId?.(sessionId)
  const threadRecord = findResidentThreadRecord(residents, sessionId, directBoundId)
  const boundId = directBoundId ?? threadRecord?.residentId
  let resident: ResidentSummaryLike | undefined
  let topicSuffix: string | undefined
  if (boundId !== undefined && residents?.get !== undefined) {
    resident = residents.get(boundId)
  }
  if (resident === undefined && sessionId.startsWith('resident-') && residents !== undefined) {
    const suffix = sessionId.slice('resident-'.length)
    resident = residents.get?.(suffix)
    if (resident === undefined && residents.list !== undefined) {
      for (const candidate of residents.list()) {
        if (suffix === candidate.id) {
          resident = candidate
          break
        }
        if (suffix.startsWith(`${candidate.id}-`)) {
          resident = candidate
          topicSuffix = suffix.slice(candidate.id.length + 1)
          break
        }
      }
    }
  }
  let fallbackName: string | undefined
  let inferredContext: string | undefined
  if (resident === undefined || threadRecord === undefined) {
    const inferred = inferEvictedResidentIdentity(residents, header, events)
    resident ??= inferred.resident
    fallbackName = inferred.fallbackName
    inferredContext = inferred.inferredContext
  }
  const displayName = readableNonGeneric(resident?.name) || readableNonGeneric(fallbackName)
  const contextLabel = resolveTopicContextLabel(ctx, threadRecord, topicSuffix, resident) || inferredContext || ''
  if (displayName === '') {
    return contextLabel !== '' ? contextLabel : undefined
  }
  return contextLabel !== '' && contextLabel !== displayName
    ? `${displayName} · ${contextLabel}`
    : displayName
}

export { buildModelCatalog, formatReadableSessionTitle, formatReadableWorkspaceName, isOpaqueIdentifier }
export type { ReadableWorkspaceNameOptions }
export { recordSessionWork, workSessionId } from './work-session.ts'
export default SessionController
