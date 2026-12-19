/**
 * Communication kinds of the workspace domain: groups, messages, work sessions, Inbox items, allowances, and
 * checkpoints, backed by space-chat, human-inbox, and autonomy, plus a thin read-only `person` kind.
 * @module @moonweaveai/orsus-experimental-workspace-comms
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-session'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { installModelSelection, type Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-agent-bus'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import {
  autonomyVectorOf,
  latestSessionModelSelection,
  normalizeAutonomyMode,
  primeResidentModelCache,
  residentIdentityFields,
  resolveResidentModel,
  resolveResidentModelAsync,
  type AutonomyMode,
  type ResidentId,
  type ResidentView,
} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-space-chat'
import type { CollabWaveSnapshot, WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-user-questions'
import { grantSettled, registerAllowances } from './allowances.ts'
import { createChatReplyBridge, type ChatReplyBridge } from './chat-reply-bridge.ts'
import { createCollabCoordinator, type CollabCoordinatorHandle } from './collab-coordinator.ts'
import { bumpPatch, nameOf, spacesOf, type CommsContext } from './core.ts'
import { registerDomainInboxFeed } from './domain-inbox-feed.ts'
import { createFloorController, type FloorController } from './floor-controller.ts'
import { GROUP_KIND, registerGroups } from './groups.ts'
import { registerInbox } from './inbox.ts'
import { createJitProvisioner, type JitProvisioner } from './jit-provisioner.ts'
import { registerMessages } from './messages.ts'
import { createMissionScheduler, type MissionScheduler } from './mission-scheduler.ts'
import { createProactiveChatTools } from './proactive-tools.ts'
import { registerScheduleReminderPolicy } from './reminder-policy.ts'
import { RevisionBook } from './revisions.ts'
import { workspaceCommsSpec } from './schema.ts'
import { registerSessions, SESSION_KIND } from './sessions.ts'
import {
  registerSwarmHistoryActions,
  swarmHistoryDomainSpec,
  SwarmHistoryStore,
  type SwarmTeamEventType,
} from './swarm-history.ts'
import { watchChanges } from './sync.ts'
import type { GroupActiveWave } from './types.ts'

export * from './types.ts'
export { workspaceCommsSpec } from './schema.ts'
export { GROUP_KIND } from './groups.ts'
export { MESSAGE_KIND, resolveMentionedActors } from './messages.ts'
export { SESSION_KIND, CHECKPOINT_KIND } from './sessions.ts'
export { INBOX_KIND } from './inbox.ts'
export { ALLOWANCE_KIND, CAPABILITIES } from './allowances.ts'
export { createChatReplyBridge, extractAssistantText, type ChatReplyBridge, type ChatSessionRoute } from './chat-reply-bridge.ts'
export {
  createCollabCoordinator, lookupCollabCoordinator, planCollabWave, splitRequestIntoSlices, validateWaveDag,
  type CollabCoordinatorHandle, type CollabDispatchOptions, type PlanCollabWaveOptions, type SplitRequestResult,
} from './collab-coordinator.ts'
export {
  filterCuratedTurns, isCollaborativeTaskPrompt, roomAgentProfilesOf, routeGroupTurn,
  type GroupTurnRouteDecision, type GroupTurnRouteKind, type GroupTurnRouteRequest, type RecentRoomTurn, type RoomAgentProfile,
} from './turn-router.ts'
export {
  planDynamicWorkSlices,
  type DynamicAgentAssignment, type DynamicPlanInput, type DynamicPlanResult,
} from './dynamic-planner.ts'
export {
  RoomPostBudget, addressesEveryone, createFloorController, isPassReply, isStopCommand, maskQuotedAndCode,
  type EnqueueFloorSequenceRequest, type FloorController,
} from './floor-controller.ts'
export { createJitProvisioner, type JitProvisioner } from './jit-provisioner.ts'
export {
  CHAT_LIST_CHANNELS_TOOL, CHAT_SEND_TOOL, PROACTIVE_CHAT_TOOL_NAMES, createProactiveChatTools,
} from './proactive-tools.ts'
export {
  createMissionScheduler, decideNextTick, detectPlaceholderOrFluff, extractUrls, matchNamedRosterAgents,
  parseMissionRoster, requiresSpaceArtifactIntent, verifyMissionTurnDelta,
  type BlackboardFinding, type DeltaVerificationResult, type MissionBlackboard, type MissionExpectedDelta,
  type MissionMemberSpec, type MissionMemberStance, type MissionScheduler, type MissionTurnSettlement,
  type SchedulerCommand, type StartMissionRequest, type TurnExecutionMetrics, type VerifiedArtifact,
} from './mission-scheduler.ts'
export {
  registerSwarmHistoryActions, swarmHandoffRecordSchema, swarmHistoryDomainSpec, SwarmHistoryStore,
  swarmSpanRecordSchema, swarmStateTransitionRecordSchema, swarmTaskEventRecordSchema, swarmWaveRecordSchema,
  type SqliteReadOnlyFace, type SwarmBackfillChatMessage, type SwarmBackfillCommsSession,
  type SwarmBackfillProjCacheSession, type SwarmBackfillSources, type SwarmBackfillStats,
  type SwarmBusEnvelopeInput, type SwarmHandoffRecord, type SwarmHarnessRunInput, type SwarmHistoryService,
  type SwarmSpanRecord,
  type SwarmStateTransitionRecord, type SwarmTaskEventRecord, type SwarmTeamEventInput, type SwarmTeamEventType,
  type SwarmTimelineBucket, type SwarmTimelineQuery, type SwarmTimelineResult, type SwarmWaveRecord,
} from './swarm-history.ts'

/** Host lookup of Work Session to Resident bindings owned by `workspace-comms`. */
export interface WorkspaceCommsService {
  /**
   * Read the Resident bound to a product Work Session, if any.
   * @param sessionId - product Session id.
   * @returns the bound Resident id, or undefined when the Session has no Work Session binding.
   */
  boundResidentId(sessionId: SessionId): ResidentId | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Work Session to Resident lookup provided by `workspace-comms`. */
    workspaceComms: WorkspaceCommsService
  }
}

/** Cordis plugin name. */
export const name = 'workspace-comms'

/** Cordis injected services. */
export const inject = ['workspaceDomain', 'spaceChat', 'humanInbox', 'autonomyAllowances', 'residents', 'spaceRegistry', 'storageDomain']

/** Configuration of the communication kinds. */
export interface Config {
  /** Most recent messages of a conversation that `query` lists. */
  readonly historyWindow: number
  /** Most Inbox items `query` lists for a member. */
  readonly inboxWindow: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  historyWindow: z.number().step(1).min(1).default(200),
  inboxWindow: z.number().step(1).min(1).default(500),
})

/** Structural view of the Agent-scoped system-prompt registry. */
interface SystemPromptFace {
  getSectionOrder(name: string): number
  getContextOrder(name: string): number
  section(spec: {
    readonly name: string
    readonly order: number
    readonly interpolate: boolean
    readonly text: (context: { readonly agent?: Agent }) => string
  }): () => void
  context(spec: {
    readonly name: string
    readonly order: number
    readonly required: boolean
    readonly interpolate: boolean
    readonly text: (context: { readonly agent?: Agent }) => string
  }): () => void
}

/** Optional Host Session Controller face used to persist Session-scoped model selections and titles. */
interface SessionControllerModelFace {
  selectModel?(request: {
    readonly sessionId: SessionId
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }): Promise<unknown>
  rename?(request: {
    readonly sessionId: SessionId
    readonly title: string
  }): Promise<unknown>
}

interface AgentManagementUpdateFace {
  update?(
    manager: { readonly principalId: string; readonly spaceId: string },
    request: { readonly residentId: ResidentId; readonly expectedRevision: number; readonly model: string },
  ): Promise<unknown>
}

interface SessionProjectionsTurnFace {
  stateOf?(session: Agent['session'], key: 'turnBoundary'): {
    readonly openTurnStartSeq: number | null
    readonly lastTurn: number
  } | undefined
}

interface SessionModelData {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

interface SessionAppendModelFace {
  append(type: 'model/selection', data: SessionModelData): void
}

function hasSessionTurns(ctx: Context, session: Agent['session']): boolean {
  if (typeof session.requestHeader === 'function' && session.requestHeader() !== undefined) return true
  const projections = (ctx as Context & {
    get(key: 'sessionProjections'): SessionProjectionsTurnFace | undefined
  }).get('sessionProjections')
  const boundary = projections?.stateOf?.(session, 'turnBoundary')
  return boundary !== undefined && (boundary.openTurnStartSeq !== null || boundary.lastTurn > 0)
}

function sameModelSelection(
  left: SessionModelData | undefined,
  right: SessionModelData | undefined,
): boolean {
  if (left === undefined || right === undefined) return false
  if (left.provider !== right.provider || left.model !== right.model) return false
  return right.reasoningEffort === undefined || left.reasoningEffort === right.reasoningEffort
}

function presetToAutonomyMode(value: string | undefined): AutonomyMode | undefined {
  switch (value) {
    case 'read-only': return 'ask'
    case 'workspace-write':
    case 'auto-review':
    case 'auto': return 'auto'
    case 'danger-full-access': return 'full'
    default: return undefined
  }
}

function autonomyModeToPreset(mode: AutonomyMode): string {
  switch (mode) {
    case 'ask': return 'read-only'
    case 'auto': return 'workspace-write'
    case 'full': return 'danger-full-access'
  }
}

function readStringField(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null || !(key in value)) return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'string' ? field : undefined
}

function normalizeTitleKey(title: string): string {
  return title.trim().replace(/\s+/gu, ' ')
}

function enterGuard(guards: Map<string, number>, key: string): () => void {
  guards.set(key, (guards.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    queueMicrotask(() => {
      const count = (guards.get(key) ?? 0) - 1
      if (count <= 0) guards.delete(key)
      else guards.set(key, count)
    })
  }
}

function readLatestSessionModelSelection(session: Agent['session']): SessionModelData | undefined {
  if (!('snapshotEvents' in session)) return undefined
  return latestSessionModelSelection(session)
}

function appendSessionModelSelection(session: Agent['session'], selection: SessionModelData): void {
  const target: Partial<SessionAppendModelFace> = session
  target.append?.('model/selection', selection)
}

/** Concise presentation guidance registered when `ctx.systemPrompt` is mounted. */
const INTELLIGENT_UI_SYSTEM_PROMPT = [
  '## Intelligent UI & Rich Markdown Presentation',
  'Both Work Sessions and Messages render Intelligent Markdown. When structured visual layout or interactivity helps the user decide faster, emit a compact valid JSON block inside a ```ui fence:',
  '- `spatial-map`: `{ "type": "spatial-map", "title": "...", "legend": [{ "label": "...", "tone": "accent"|"neutral" }], "items": [{ "label": "...", "sublabel": "...", "icon": "monitor"|"tablet"|"keyboard"|"mouse"|"trackpad"|"controller"|"box"|"node", "x": 10, "y": 15, "width": 26, "height": 34, "highlight": "accent"|"neutral", "detail": "..." }] }` for desk/hardware/topology layouts.',
  '- `flow-stack`: `{ "type": "flow-stack", "title": "...", "direction": "vertical"|"horizontal", "layers": [{ "title": "...", "subtitle": "...", "badge": "...", "items": [{ "title": "...", "icon": "windows"|"macos"|"linux"|"web"|"api"|"db"|"agent" }] }], "caption": "..." }` for architecture and pipeline flows.',
  '- `entity-cards`: `{ "type": "entity-cards", "title": "...", "items": [{ "title": "...", "subtitle": "...", "price": "...", "bullets": ["..."], "url": "https://...", "linkLabel": "...", "sources": [{ "label": "...", "url": "https://..." }] }] }` for product/paper/tool recommendations and comparisons.',
  '- `interactive-selector`: `{ "type": "interactive-selector", "title": "...", "variant": "radio"|"segmented", "options": [{ "id": "...", "label": "...", "result": { "title": "...", "price": "...", "summary": "...", "bullets": ["..."], "url": "https://..." } }] }` for budget filters, tradeoffs, or tabbed choices (or `calculator` with `sliders` and `outputs`).',
  '- `stat-grid`: `{ "type": "stat-grid", "title": "...", "stats": [{ "label": "...", "value": "...", "delta": "+12%", "trend": "up" }], "chart": { "kind": "bar"|"horizontal-bar"|"line", "series": [{ "label": "...", "value": 42 }] } }` for metrics and comparisons.',
  'You may also emit ```mermaid, ```svg, or self-contained ```html blocks when a diagram or live preview clarifies the answer. For paper/video/product roundups, use Markdown lists starting with `**[Title](https://...)**` followed by `Published:`, `Author:`, `Summary:`, and `Tags:` lines, and cite sources inline as `([Source](https://...))` — they automatically upgrade into cards and citation pills. Use plain prose when no visual block is needed, and ensure every ```ui fence contains strictly valid JSON.',
].join('\n')

function formatBoundIdentity(
  view: ResidentView,
  roleTitles: readonly string[] | undefined,
  lookupResident: (id: ResidentId) => ResidentView | undefined,
): string {
  const fields = residentIdentityFields(view, roleTitles)
  const rolesLine = fields.roleTitles !== undefined
    ? `Roles: ${JSON.stringify(fields.roleTitles)}`
    : fields.roleTitle === undefined ? 'Roles: []' : `Role: ${JSON.stringify(fields.roleTitle)}`
  const escalation = fields.escalation.map(member => member.kind === 'agent'
    ? lookupResident(member.resident)?.name ?? member.resident
    : member.principal)
  return [
    `Resident name: ${JSON.stringify(fields.name)}`,
    rolesLine,
    `Purpose: ${JSON.stringify(fields.purpose)}`,
    `Accountabilities: ${JSON.stringify(fields.accountabilities)}`,
    `Duties: ${JSON.stringify(fields.duties)}`,
    `Autonomy: ${fields.autonomy}`,
    `Escalation: ${JSON.stringify(escalation)}`,
  ].join('\n')
}

interface SessionPersistenceListFace {
  list?(): Promise<readonly { readonly id: SessionId; readonly cwd?: string; readonly createdAt?: string; readonly spaceId?: string }[]>
}

interface SessionProjectionCacheReadFace {
  cachedSnapshot?(meta: unknown, keys?: readonly string[]): { readonly values: Record<string, unknown> } | undefined
}

interface HarnessSchedulerObserveFace {
  listRuns?(): readonly {
    readonly runId: string
    readonly fanOutId?: string
    readonly harnessId: string
    readonly family?: string
    readonly label: string
    readonly prompt?: string
    readonly status: string
    readonly createdAt: number
    readonly startedAt?: number
    readonly endedAt?: number
    readonly cwd?: string
    readonly telemetry?: {
      readonly inputTokens?: number
      readonly outputTokens?: number
      readonly totalTokens?: number
      readonly durationMs?: number
    }
  }[]
  getRun?(runId: string): {
    readonly runId: string
    readonly fanOutId?: string
    readonly harnessId: string
    readonly family?: string
    readonly label: string
    readonly prompt?: string
    readonly status: string
    readonly createdAt: number
    readonly startedAt?: number
    readonly endedAt?: number
    readonly cwd?: string
    readonly telemetry?: {
      readonly inputTokens?: number
      readonly outputTokens?: number
      readonly totalTokens?: number
      readonly durationMs?: number
    }
  } | undefined
  onEvent?(listener: (event: { readonly runId: string; readonly harnessId: string }) => void): () => void
}

const SWARM_TEAM_EVENT_TYPES: ReadonlySet<string> = new Set<SwarmTeamEventType>([
  'team/wave',
  'team/span',
  'team/handoff',
  'team/state',
  'team/task',
  'team/insight',
])

function isSwarmTeamEventType(type: string): type is SwarmTeamEventType {
  return SWARM_TEAM_EVENT_TYPES.has(type)
}

/**
 * Register the communication kinds and actions on the workspace domain and announce changes of the owner services.
 * @param ctx - Host context.
 * @param config - validated settings.
 * @returns after the storage domain opened and every registration is an effect of the plugin.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(workspaceCommsSpec)
  const swarmHistoryDomain = await ctx.storageDomain.open(swarmHistoryDomainSpec)
  const swarmHistory = new SwarmHistoryStore(swarmHistoryDomain, (error) => {
    ctx.logger.warn(`workspace-comms: swarm history write failed: ${String(error)}`)
  })
  const boundResidents = new Map<string, ResidentId>()
  const boundDisposers = new Map<string, () => void>()
  const bindingDisposers = new Map<string, () => void>()
  const programmaticModelSyncs = new Map<string, number>()
  const programmaticPresetSyncs = new Map<string, number>()
  const programmaticTitleSyncs = new Map<string, number>()
  const residentSyncQueue = new Map<string, Promise<void>>()
  const titleSyncQueue = new Map<string, Promise<void>>()
  let closed = false
  const isClosed = (): boolean => closed

  const enqueueResidentSync = (residentId: ResidentId, work: () => Promise<void>): void => {
    const previous = residentSyncQueue.get(residentId) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        if (closed) return
        await work()
      })
      .catch((error: unknown) => {
        if (!closed) ctx.logger.warn(`workspace-comms: resident sync failed for "${residentId}": ${String(error)}`)
      })
      .finally(() => {
        if (residentSyncQueue.get(residentId) === next) residentSyncQueue.delete(residentId)
      })
    residentSyncQueue.set(residentId, next)
  }

  const enqueueTitleSync = (sessionId: string, work: () => Promise<void>): void => {
    const previous = titleSyncQueue.get(sessionId) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        if (closed) return
        await work()
      })
      .catch((error: unknown) => {
        if (!closed) ctx.logger.warn(`workspace-comms: session title sync failed for "${sessionId}": ${String(error)}`)
      })
      .finally(() => {
        if (titleSyncQueue.get(sessionId) === next) titleSyncQueue.delete(sessionId)
      })
    titleSyncQueue.set(sessionId, next)
  }

  const managerActorFor = (spaceId: string): WorkspaceActor | undefined => {
    const members = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
    const manager = members.find(member => member.role === 'owner')
      ?? members.find(member => member.role === 'admin')
    if (manager === undefined) return undefined
    return { kind: 'human', id: manager.principalId, spaceId }
  }

  const detachExternalBinding = (sessionId: string): void => {
    bindingDisposers.get(sessionId)?.()
    bindingDisposers.delete(sessionId)
  }

  const syncExternalBinding = (sessionId: SessionId, residentId: ResidentId): void => {
    detachExternalBinding(sessionId)
    const bindings = ctx.get('residentBindings')
    if (bindings?.boundResidentId(sessionId) !== undefined) return
    const dispose = bindings?.registerSessionBinding?.(sessionId, residentId)
    if (dispose !== undefined) bindingDisposers.set(sessionId, dispose)
  }

  const detachAgent = (sessionId: string): void => {
    boundDisposers.get(sessionId)?.()
    boundDisposers.delete(sessionId)
  }

  const resolveResidentForSession = (sessionId: string): ResidentId | undefined => {
    const direct = boundResidents.get(sessionId)
    if (direct !== undefined) return direct
    if (closed) return undefined
    for (const [, row] of domain.table('session').entries()) {
      if (row.sessionId === sessionId && row.closedAt === undefined) return row.agent as ResidentId
    }
    return undefined
  }

  const openBoundSessionsForResident = (residentId: ResidentId): SessionId[] => {
    const found = new Set<SessionId>()
    for (const [sid, rid] of boundResidents.entries()) {
      if (rid === residentId) found.add(SessionId(sid))
    }
    if (typeof ctx.residents.threads === 'function') {
      for (const thread of ctx.residents.threads(residentId)) {
        found.add(SessionId(thread.sessionId))
      }
    }
    if (!closed) {
      for (const [, row] of domain.table('session').entries()) {
        if (row.closedAt === undefined && row.sessionId !== undefined && row.agent === residentId) {
          const sid = SessionId(row.sessionId)
          if (resolveResidentForSession(sid) === residentId) found.add(sid)
        }
      }
    }
    return [...found]
  }

  const syncWorkSessionPermission = (agent: Agent, view: ResidentView): void => {
    const wantedAutonomy = normalizeAutonomyMode(autonomyVectorOf(view.charter.autonomy))
    if (wantedAutonomy === undefined) return
    const targetPreset = autonomyModeToPreset(wantedAutonomy)
    const presets = ctx.get('permissionPresets' as string) as {
      readonly names?: readonly string[]
      current?(session: Agent['session']): string
      set?(session: Agent['session'], preset: string): void
    } | undefined
    if (presets?.set === undefined || presets.names?.includes(targetPreset) !== true) return
    const currentPreset = presets.current?.(agent.session)
    if (currentPreset === targetPreset) return
    if (wantedAutonomy === 'auto' && (currentPreset === 'auto-review' || currentPreset === 'auto')) return
    const release = enterGuard(programmaticPresetSyncs, `${agent.id}\0${wantedAutonomy}`)
    try {
      presets.set(agent.session, targetPreset)
    } finally {
      release()
    }
  }

  const attachResidentCharter = (agent: Agent, residentId: ResidentId): void => {
    detachAgent(agent.id)
    detachExternalBinding(agent.id)
    if (ctx.get('residentBindings')?.boundResidentId(agent.id) !== undefined) return
    const residents = ctx.get('residents')
    const currentView = (): ResidentView | undefined => {
      const view = residents?.get(residentId)
      return view?.state === 'active' ? view : undefined
    }
    const initial = currentView()
    if (initial === undefined) return
    syncExternalBinding(agent.id, residentId)
    syncWorkSessionPermission(agent, initial)
    const agentCtx = 'ctx' in agent ? (agent as { readonly ctx?: Context }).ctx : undefined
    if (agentCtx === undefined || typeof agentCtx.get !== 'function') return
    const cleanups: (() => void)[] = []
    const systemPrompt = agentCtx.get('systemPrompt') as SystemPromptFace | undefined
    if (systemPrompt !== undefined) {
      cleanups.push(systemPrompt.section({
        name: 'workspace-comms:resident-instructions',
        order: systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),
        interpolate: false,
        text: ({ agent: subject }) => subject === agent ? currentView()?.charter.capabilities?.systemPrompt ?? '' : '',
      }))
      cleanups.push(systemPrompt.context({
        name: 'workspace-comms:resident-identity',
        order: systemPrompt.getContextOrder('RESIDENT_IDENTITY'),
        required: true,
        interpolate: false,
        text: ({ agent: subject }) => {
          if (subject !== agent) return ''
          const view = currentView()
          if (view === undefined) return ''
          return formatBoundIdentity(view, residents?.roleTitles(view.id), id => residents?.get(id))
        },
      }))
    }
    if (typeof agentCtx.on === 'function') {
      const resolveCharterModel = () => {
        if (latestSessionModelSelection(agent.session) !== undefined) return undefined
        return resolveResidentModel(ctx, currentView()?.charter.capabilities?.model)
      }
      cleanups.push(installModelSelection(agentCtx, {
        get current() { return resolveCharterModel() },
        get fallback() { return latestSessionModelSelection(agent.session) },
        assembled: undefined,
      }))
    }
    if (cleanups.length > 0) {
      boundDisposers.set(agent.id, () => {
        for (const dispose of cleanups) dispose()
      })
    }
  }

  const syncResidentSessionModel = async (
    sessionId: SessionId,
    residentId: ResidentId,
    explicitSwitch: boolean,
    liveAgent?: Agent,
  ): Promise<void> => {
    const view = ctx.get('residents')?.get(residentId)
    if (view === undefined || view.state !== 'active') return
    const rawModel = typeof view.charter.capabilities?.model === 'string'
      ? view.charter.capabilities.model.trim()
      : ''
    const charterModel = rawModel.length > 0 ? rawModel : undefined
    if (!explicitSwitch && charterModel === undefined) return
    const currentAgent = liveAgent ?? ctx.get('agents')?.get(sessionId)
    const initialSession = (currentAgent !== undefined && 'session' in currentAgent ? currentAgent.session : undefined)
      ?? ctx.get('sessions')?.get(sessionId)
    if (!explicitSwitch) {
      if (initialSession === undefined) return
      if (hasSessionTurns(ctx, initialSession) || readLatestSessionModelSelection(initialSession) !== undefined) return
    }
    const controller = (ctx as Context & {
      get(key: 'sessionController'): SessionControllerModelFace | undefined
    }).get('sessionController')
    if (initialSession === undefined && controller?.selectModel === undefined) return
    const resolved = (await resolveResidentModelAsync(ctx, charterModel).catch(() => undefined))
      ?? resolveResidentModel(ctx, charterModel)
    if (resolved === undefined) return
    if (resolveResidentForSession(sessionId) !== residentId) return
    const freshAgent = liveAgent ?? ctx.get('agents')?.get(sessionId)
    const session = (freshAgent !== undefined && 'session' in freshAgent ? freshAgent.session : undefined)
      ?? ctx.get('sessions')?.get(sessionId)
    const existingSelection = session === undefined ? undefined : readLatestSessionModelSelection(session)
    if (!explicitSwitch) {
      if (session === undefined) return
      if (hasSessionTurns(ctx, session) || existingSelection !== undefined) return
    }
    const selectionData: SessionModelData = {
      provider: resolved.provider,
      model: resolved.model,
      ...(resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort }),
    }
    if (sameModelSelection(existingSelection, selectionData)) return
    const release = enterGuard(programmaticModelSyncs, `${sessionId}\0${selectionData.provider}/${selectionData.model}`)
    try {
      if (controller?.selectModel !== undefined) {
        await controller.selectModel({ sessionId, ...selectionData })
        return
      }
      if (session !== undefined) {
        appendSessionModelSelection(session, selectionData)
      }
    } catch (error: unknown) {
      ctx.logger.warn(`workspace-comms: session model sync failed for "${sessionId}": ${String(error)}`)
    } finally {
      release()
    }
  }

  const onRenameSession = async (sessionId: SessionId, title: string): Promise<void> => {
    const controller = (ctx as Context & {
      get(key: 'sessionController'): SessionControllerModelFace | undefined
    }).get('sessionController')
    if (controller?.rename === undefined) return
    const release = enterGuard(programmaticTitleSyncs, `${sessionId}\0${normalizeTitleKey(title)}`)
    try {
      await controller.rename({ sessionId, title })
    } catch (error: unknown) {
      ctx.logger.warn(`workspace-comms: session title sync failed for "${sessionId}": ${String(error)}`)
    } finally {
      release()
    }
  }

  const toGroupActiveWave = (wave: CollabWaveSnapshot): GroupActiveWave => ({
    waveId: wave.waveId,
    mode: wave.mode,
    summary: wave.summary,
    status: wave.status,
    updatedAt: wave.updatedAt,
    steps: wave.steps.map(step => ({
      stepId: step.stepId,
      title: step.title,
      assigneeKind: step.assignee.kind,
      assigneeId: step.assignee.kind === 'human' ? step.assignee.principal : step.assignee.resident,
      ...(step.assigneeName === undefined ? {} : { assigneeName: step.assigneeName }),
      objective: step.objective,
      status: step.status,
      ...(step.humanPrompt === undefined ? {} : { humanPrompt: step.humanPrompt }),
      dependsOn: step.dependsOn,
    })),
  })

  let replyBridge: ChatReplyBridge | undefined
  let collabCoordinator: CollabCoordinatorHandle | undefined
  let floorController: FloorController | undefined
  let missionScheduler: MissionScheduler | undefined
  let jitProvisioner: JitProvisioner | undefined
  const syncChatPermissions = (channelId: string, residentIds: readonly string[]): void => {
    const residentsService = ctx.get('residents')
    const agentsService = ctx.get('agents')
    if (residentsService === undefined || agentsService === undefined) return
    const targetTopic = `chat:${channelId}`
    for (const id of residentIds) {
      const residentId = id as ResidentId
      const view = residentsService.get(residentId)
      if (view === undefined || view.state !== 'active') continue
      if (typeof residentsService.threads !== 'function') continue
      for (const thread of residentsService.threads(residentId)) {
        if (thread.topicKey !== targetTopic) continue
        const liveAgent = agentsService.get(thread.sessionId)
        if (liveAgent !== undefined) syncWorkSessionPermission(liveAgent, view)
      }
    }
  }
  const c: CommsContext = {
    chat: ctx.spaceChat,
    inbox: ctx.humanInbox,
    allowances: ctx.autonomyAllowances,
    residents: ctx.residents,
    registry: ctx.spaceRegistry,
    domain,
    revs: new RevisionBook(domain, (error) => { ctx.logger.warn(`workspace-comms: revision write failed: ${String(error)}`) }),
    workspace: ctx.workspaceDomain,
    deliverAnswer: (call, answer) => {
      const agent = ctx.agents.get(call.sessionId)
      return agent !== undefined && ctx.get('userQuestions')?.answer(agent, call.callId, answer) === true
    },
    envelope: (envelopeId, author) => {
      const bus = ctx.get('agentBus')
      if (bus === undefined) return undefined
      for (const thread of bus.threads(author)) {
        const found = bus.read(thread.id, author).envelopes.find(entry => entry.id === envelopeId)
        if (found !== undefined) return found
      }
      return undefined
    },
    typingAgents: channelId => replyBridge?.typingAgents(channelId) ?? [],
    liveActivities: channelId => replyBridge?.liveActivities(channelId) ?? [],
    activeWave: (channelId) => {
      const missionWave = missionScheduler?.activeWave(channelId)
      if (missionWave !== undefined) return missionWave
      const wave = collabCoordinator?.activeWaveForThread(channelId)
      return wave === undefined ? undefined : toGroupActiveWave(wave)
    },
    floorQueue: channelId => missionScheduler?.floorQueue(channelId) ?? floorController?.snapshot(channelId),
    get floorController() { return floorController },
    get missionScheduler() { return missionScheduler },
    swarmHistory,
    awaitPendingReply: sessionId => replyBridge?.awaitPendingReply(sessionId),
    syncChatPermissions,
    onDelivered: (channelId, resident, sessionId) => { replyBridge?.trackDelivery(channelId, resident, sessionId) },
    onHumanMessage: (channelId) => { replyBridge?.resetChannelHandoffs(channelId) },
    ctx,
    isSessionActive: (sessionId) => {
      const agent = ctx.get('agents')?.get(sessionId as SessionId)
      return agent !== undefined && 'status' in agent && agent.status === 'running'
    },
    bindSessionResident: async (sessionId, residentId) => {
      const previousResident = boundResidents.get(sessionId)
      const explicitSwitch = previousResident !== undefined && previousResident !== residentId
      boundResidents.set(sessionId, residentId)
      syncExternalBinding(sessionId, residentId)
      const agent = ctx.get('agents')?.get(sessionId)
      if (agent !== undefined) attachResidentCharter(agent, residentId)
      await syncResidentSessionModel(sessionId, residentId, explicitSwitch, agent)
    },
    ensureProductSession: async ({ sessionId, agent, cwd }) => {
      if (sessionId !== undefined) return sessionId
      if (cwd === undefined) return undefined
      const agents = ctx.get('agents')
      if (agents === undefined || typeof agents.create !== 'function') return undefined
      const createdId = SessionId(`ses-${randomUUID()}`)
      boundResidents.set(createdId, agent)
      try {
        const charterModel = ctx.get('residents')?.get(agent)?.charter.capabilities?.model
        const agentOptions = await resolveResidentModelAsync(ctx, charterModel).catch(() => undefined)
        await agents.create({
          sessionId: createdId,
          meta: { cwd },
          ...(agentOptions === undefined ? {} : { agentOptions }),
        })
        return createdId
      } catch (error: unknown) {
        boundResidents.delete(createdId)
        ctx.logger.warn(`workspace-comms: product session creation failed: ${String(error)}`)
        return undefined
      }
    },
    now: () => systemClock.now().getTime(),
    limits: config,
  }
  void primeResidentModelCache(ctx)
  ctx.effect(function* () {
    yield async () => {
      closed = true
      for (const dispose of boundDisposers.values()) dispose()
      boundDisposers.clear()
      for (const dispose of bindingDisposers.values()) dispose()
      bindingDisposers.clear()
      boundResidents.clear()
      programmaticModelSyncs.clear()
      programmaticPresetSyncs.clear()
      programmaticTitleSyncs.clear()
      await c.revs.flush()
      await swarmHistory.close()
      await domain.close()
    }
    for (const [, row] of domain.table('session').entries()) {
      if (row.sessionId !== undefined && row.closedAt === undefined) {
        const sid = SessionId(row.sessionId)
        boundResidents.set(sid, row.agent as ResidentId)
        syncExternalBinding(sid, row.agent as ResidentId)
      }
    }
    yield ctx.provide('workspaceComms', {
      boundResidentId: (sessionId: SessionId) => resolveResidentForSession(sessionId),
    })
    yield ctx.provide('swarmHistory', swarmHistory)
    yield registerSwarmHistoryActions(c.workspace, swarmHistory)
    yield (ctx as Context & { on(event: 'llm/adapters-updated', listener: () => void): () => void })
      .on('llm/adapters-updated', () => { void primeResidentModelCache(ctx) })
    yield ctx.on('agent/created', ({ agent }) => {
      const residentId = resolveResidentForSession(agent.id)
      if (residentId !== undefined) {
        attachResidentCharter(agent, residentId)
        void syncResidentSessionModel(agent.id, residentId, false, agent)
      }
    })
    yield ctx.on('agent/disposed', ({ agent }) => {
      detachAgent(agent.id)
      detachExternalBinding(agent.id)
    })
    const resolveSpaceForSession = (session: Agent['session']): string | undefined => {
      const residentId = resolveResidentForSession(session.id)
        ?? ctx.get('residentBindings')?.boundResidentId(session.id)
      if (residentId !== undefined) {
        const residentSpace = ctx.get('residents')?.get(residentId)?.charter.personaPage.spaceId
        if (residentSpace !== undefined) return residentSpace
      }
      for (const [, row] of domain.table('session').entries()) {
        if (row.sessionId === session.id) return row.spaceId
      }
      const headerSpace = readStringField(session.header, 'spaceId')
      if (headerSpace !== undefined && headerSpace.trim() !== '') return headerSpace
      const activeSpaces = ctx.spaceRegistry.listSpaces().filter(space => !space.deleted)
      return activeSpaces.length === 1 ? activeSpaces[0]?.id : undefined
    }
    yield ctx.on('session/event', (session, event) => {
      if (closed) return
      const eventType: string = event.type
      if (isSwarmTeamEventType(eventType)) {
        const spaceId = resolveSpaceForSession(session)
        if (spaceId !== undefined) {
          swarmHistory.recordTeamEvent({
            spaceId,
            sessionId: session.id,
            type: eventType,
            data: event.data,
            timestamp: c.now(),
          })
        }
        return
      }
      if (eventType === 'model/selection') {
        const provider = readStringField(event.data, 'provider')?.trim() ?? ''
        const model = readStringField(event.data, 'model')?.trim() ?? ''
        if (provider === '' || model === '') return
        const residentId = resolveResidentForSession(session.id) ?? ctx.get('residentBindings')?.boundResidentId(session.id)
        if (residentId === undefined) return
        const nextModel = `${provider}/${model}`
        const guardKey = `${session.id}\0${nextModel}`
        if (programmaticModelSyncs.has(guardKey)) return
        enqueueResidentSync(residentId, async () => {
          const view = ctx.get('residents')?.get(residentId)
          if (view?.state !== 'active') return
          if (view.charter.capabilities?.model.trim() === nextModel) return
          const managerActor = managerActorFor(view.charter.personaPage.spaceId)
          if (managerActor === undefined) return
          const result = await ctx.workspaceDomain.act('updateAgent', { id: residentId, patch: { model: nextModel } }, managerActor)
          if (result.ok) return
          if (result.status === 'invalid' && result.reason.key === 'act.unknown-action') {
            const agentManagement = ctx.get('agentManagement' as string) as AgentManagementUpdateFace | undefined
            if (typeof agentManagement?.update === 'function') {
              await agentManagement.update(
                { principalId: managerActor.id, spaceId: managerActor.spaceId },
                { residentId: view.id, expectedRevision: view.charterRevision, model: nextModel },
              )
              return
            }
            const residentsService = ctx.get('residents')
            if (typeof residentsService?.amendCharter === 'function' && view.charter.capabilities !== undefined) {
              const human = { kind: 'human' as const, principal: managerActor.id }
              const trigger = `resident:update:${view.id}:${view.charterRevision}`
              const existing = typeof ctx.humanInbox.list === 'function'
                ? ctx.humanInbox.list(managerActor.id, 'resident-lifecycle', { offset: 0, limit: 200 }).items.find(
                  entry => entry.basis.trigger === trigger && entry.kind === 'draft'
                    && entry.from.kind === 'human' && entry.from.principal === managerActor.id,
                )
                : undefined
              if (existing === undefined) {
                await ctx.humanInbox.post({
                  kind: 'draft', from: human, to: [managerActor.id], title: view.name, body: trigger, section: 'resident-lifecycle',
                  spaceId: managerActor.spaceId, basis: { trigger },
                })
                return
              }
              if (existing.state !== 'approved') return
              const approvedEntries = typeof ctx.humanInbox.audit === 'function'
                ? ctx.humanInbox.audit(existing.id)
                  .filter(entry => entry.action === 'approved' && entry.actor.kind === 'human' && entry.actor.principal === managerActor.id)
                  .map(entry => entry.at)
                : []
              if (approvedEntries.length === 0) return
              const decided = Math.max(...approvedEntries)
              await residentsService.amendCharter(
                view.id,
                { capabilities: { ...view.charter.capabilities, model: nextModel } },
                view.charterRevision,
                { ...human, at: new Date(decided), requestId: existing.id },
              )
            }
          }
        })
        return
      }
      if (eventType === 'permission/preset' || eventType === 'sandbox/mode') {
        const rawValue = eventType === 'permission/preset'
          ? readStringField(event.data, 'preset')
          : readStringField(event.data, 'mode')
        const wantedAutonomy = presetToAutonomyMode(rawValue)
        if (wantedAutonomy === undefined) return
        const residentId = resolveResidentForSession(session.id) ?? ctx.get('residentBindings')?.boundResidentId(session.id)
        if (residentId === undefined) return
        const guardKey = `${session.id}\0${wantedAutonomy}`
        if (programmaticPresetSyncs.has(guardKey)) return
        enqueueResidentSync(residentId, async () => {
          const view = ctx.get('residents')?.get(residentId)
          if (view?.state !== 'active') return
          if (normalizeAutonomyMode(autonomyVectorOf(view.charter.autonomy)) === wantedAutonomy) return
          const managerActor = managerActorFor(view.charter.personaPage.spaceId)
          if (managerActor === undefined) return
          await ctx.workspaceDomain.act('setAutonomy', { agent: residentId, autonomy: wantedAutonomy }, managerActor)
        })
        return
      }
      if (eventType === 'session/title') {
        const rawTitle = readStringField(event.data, 'title')?.trim() ?? ''
        if (rawTitle === '') return
        const guardKey = `${session.id}\0${normalizeTitleKey(rawTitle)}`
        if (programmaticTitleSyncs.has(guardKey)) return
        const matchingIds: string[] = []
        for (const [, row] of domain.table('session').entries()) {
          if (row.sessionId === session.id && row.title !== rawTitle) matchingIds.push(row.id)
        }
        if (matchingIds.length === 0) return
        enqueueTitleSync(session.id, async () => {
          for (const rowId of matchingIds) {
            if (closed) return
            const fresh = domain.table('session').get(rowId)
            if (fresh === undefined || fresh.title === rawTitle) continue
            await domain.table('session').put(fresh.id, { ...fresh, title: rawTitle })
            if (isClosed()) return
            c.workspace.announce(fresh.spaceId, [bumpPatch(c, SESSION_KIND, fresh.id)])
          }
        })
      }
    })
    if (typeof ctx.residents.onChange === 'function') {
      yield ctx.residents.onChange((change) => {
        if (closed || change.kind !== 'charter-amended' || change.resident.state !== 'active') return
        const sessionIds = openBoundSessionsForResident(change.resident.id)
        const rawModel = typeof change.resident.charter.capabilities?.model === 'string'
          ? change.resident.charter.capabilities.model.trim()
          : ''
        for (const sessionId of sessionIds) {
          if (rawModel !== '') {
            void syncResidentSessionModel(sessionId, change.resident.id, true)
          }
          const liveAgent = ctx.get('agents')?.get(sessionId)
          if (liveAgent !== undefined) {
            syncWorkSessionPermission(liveAgent, change.resident)
          }
        }
        // Announce bound session and channel rows so renamed/updated agents reflect live everywhere.
        for (const [, row] of domain.table('session').entries()) {
          if (row.agent === change.resident.id && row.closedAt === undefined) {
            c.workspace.announce(row.spaceId, [bumpPatch(c, SESSION_KIND, row.id)])
          }
        }
        const channels = c.chat.channels({ kind: 'agent', resident: change.resident.id })
        for (const channel of channels) {
          const patch = bumpPatch(c, GROUP_KIND, channel.id)
          for (const space of spacesOf(c, channel.members)) {
            c.workspace.announce(space, [patch])
          }
        }
      })
    }
    yield registerGroups(c, c.workspace)
    yield registerMessages(c, c.workspace)
    yield registerSessions(c, c.workspace, { onRenameSession })
    yield registerInbox(c, c.workspace)
    yield registerAllowances(c, c.workspace)
    collabCoordinator = createCollabCoordinator(ctx, c)
    yield ctx.provide('collabCoordinator', collabCoordinator)
    yield collabCoordinator.onWaveChange((wave) => {
      if (closed) return
      if (wave.sourceKind === 'group' || wave.sourceKind === 'dm') {
        c.workspace.announce(wave.spaceId, [bumpPatch(c, GROUP_KIND, wave.sourceId)])
      }
    })
    yield () => {
      collabCoordinator?.dispose()
      collabCoordinator = undefined
    }
    floorController = createFloorController(ctx, c)
    yield () => {
      floorController?.dispose()
      floorController = undefined
    }
    missionScheduler = createMissionScheduler(ctx, c)
    yield () => {
      missionScheduler?.dispose()
      missionScheduler = undefined
    }
    replyBridge = createChatReplyBridge(ctx, c)
    yield () => {
      replyBridge?.dispose()
      replyBridge = undefined
    }
    jitProvisioner = createJitProvisioner(ctx, resolveResidentForSession)
    yield () => {
      jitProvisioner?.dispose()
      jitProvisioner = undefined
    }
    // Record ownerEntry on every interactive root workspace Session prompt from Turn 1 so
    // binding a Resident to a blank Session never marks the owner's own first prompt unverified.
    type OwnerPromptEventsContext = Context & {
      on(name: 'api-session/records-owner-prompt', listener: (sessionId: SessionId, next: () => boolean) => boolean): () => void
    }
    yield (ctx as OwnerPromptEventsContext).on('api-session/records-owner-prompt', (sessionId: SessionId, next: () => boolean) => {
      const session = ctx.get('sessions')?.get(sessionId)
      if (session !== undefined && session.header.origin !== 'subagent') return true
      return next()
    })
    yield watchChanges(ctx, c)
    yield registerDomainInboxFeed(c)
    yield c.workspace.watch((change) => {
      if (closed) return
      const manager = managerActorFor(change.spaceId)
      if (manager === undefined) return
      for (const patch of change.patches) {
        if (patch.kind !== 'run' || patch.op === 'drop') continue
        const entity = c.workspace.get('run', patch.id, manager)
        if (entity !== undefined) swarmHistory.recordWorkRun(change.spaceId, entity)
      }
    })
    yield c.workspace.onSettled(async (settled) => { await grantSettled(c, settled) })

    // Idempotent startup backfill from existing workspace-comms sessions, space-chat message runs,
    // and workspace work runs so existing databases populate full historical Swarm timelines immediately.
    const channelSpaceMap = new Map<string, string>()
    const resolveBackfillSpaceId = (hint: {
      readonly sessionId?: string | undefined
      readonly cwd?: string | undefined
      readonly agentId?: string | undefined
      readonly channelId?: string | undefined
    }): string | undefined => {
      if (hint.agentId !== undefined) {
        const residentSpace = ctx.residents.get(hint.agentId as ResidentId)?.charter.personaPage.spaceId
        if (residentSpace !== undefined) return residentSpace
      }
      if (hint.sessionId !== undefined) {
        const bound = resolveResidentForSession(hint.sessionId)
          ?? ctx.get('residentBindings')?.boundResidentId(SessionId(hint.sessionId))
        if (bound !== undefined) {
          const residentSpace = ctx.residents.get(bound)?.charter.personaPage.spaceId
          if (residentSpace !== undefined) return residentSpace
        }
        for (const [, row] of domain.table('session').entries()) {
          if (row.sessionId === hint.sessionId || row.id === hint.sessionId) return row.spaceId
        }
      }
      if (hint.channelId !== undefined) {
        const mappedSpace = channelSpaceMap.get(hint.channelId)
        if (mappedSpace !== undefined) return mappedSpace
      }
      if (hint.cwd !== undefined) {
        const normalized = hint.cwd.replace(/\\/gu, '/')
        for (const space of ctx.spaceRegistry.listSpaces()) {
          if (space.deleted) continue
          if (normalized.includes(`/workspaces/${space.id}`) || normalized.includes(`/spaces/${space.id}`)) {
            return space.id
          }
        }
      }
      const activeSpaces = ctx.spaceRegistry.listSpaces().filter(space => !space.deleted)
      return activeSpaces.length === 1 ? activeSpaces[0]?.id : undefined
    }

    const commsSessionRows = [...domain.table('session').entries()].map(([, row]) => ({
      id: row.id,
      spaceId: row.spaceId,
      title: row.title,
      agent: row.agent,
      sessionId: row.sessionId,
      created: row.created,
      closedAt: row.closedAt,
      teamId: row.swarmMode?.teamId,
    }))
    const seenChannelIds = new Set<string>()
    const chatMessages: Array<{
      readonly id: string
      readonly channelId: string
      readonly spaceId?: string | undefined
      readonly authorId?: string | undefined
      readonly authorKind?: 'human' | 'agent' | undefined
      readonly content: string
      readonly createdAt: number
      readonly runs?: readonly { readonly resident: string; readonly sessionId: string; readonly via?: string }[] | undefined
      readonly traceSteps?: readonly {
        readonly tool: string
        readonly summary?: string | undefined
        readonly durationMs?: number | undefined
        readonly workSessionId?: string | undefined
        readonly status?: 'done' | 'error' | undefined
      }[] | undefined
    }> = []
    const collectChannelsFor = (member: { readonly kind: 'agent'; readonly resident: ResidentId } | { readonly kind: 'human'; readonly principal: string }): void => {
      for (const channel of c.chat.channels(member)) {
        if (seenChannelIds.has(channel.id)) continue
        seenChannelIds.add(channel.id)
        const channelSpaces = spacesOf(c, channel.members)
        const channelSpaceId = channelSpaces.length === 1 ? channelSpaces[0] : undefined
        if (channelSpaceId !== undefined) channelSpaceMap.set(channel.id, channelSpaceId)
        const messages = c.chat.messages(channel.id, member)
        for (const msg of messages) {
          if ((msg.runs?.length ?? 0) === 0 && (msg.traceSteps?.length ?? 0) === 0) continue
          chatMessages.push({
            id: msg.id,
            channelId: msg.channelId,
            spaceId: channelSpaceId,
            authorKind: msg.author.kind,
            authorId: msg.author.kind === 'agent' ? msg.author.resident : msg.author.principal,
            content: msg.content,
            createdAt: msg.createdAt,
            runs: msg.runs,
            traceSteps: msg.traceSteps,
          })
        }
      }
    }
    for (const resident of ctx.residents.list()) {
      collectChannelsFor({ kind: 'agent', resident: resident.id })
    }
    for (const space of ctx.spaceRegistry.listSpaces()) {
      if (space.deleted) continue
      for (const member of ctx.spaceRegistry.listMembers(space.id)) {
        if (member.status === 'active') collectChannelsFor({ kind: 'human', principal: member.principalId })
      }
    }
    swarmHistory.backfillFromRecords({
      commsSessions: commsSessionRows,
      chatMessages,
      resolveName: id => nameOf(c, id),
      resolveSpaceId: resolveBackfillSpaceId,
    })

    // Backfill existing workspace `run` entities after sibling plugins finish registering kinds.
    queueMicrotask(() => {
      if (closed) return
      const workRuns: Array<{ readonly spaceId: string; readonly entity: import('@moonweaveai/orsus-experimental-workspace-domain').WorkspaceEntity }> = []
      for (const space of ctx.spaceRegistry.listSpaces()) {
        if (space.deleted) continue
        const manager = managerActorFor(space.id)
        if (manager === undefined) continue
        try {
          const page = c.workspace.query('run', {}, manager)
          for (const entity of page.items) {
            workRuns.push({ spaceId: space.id, entity })
          }
        } catch {
          // `run` kind may not be mounted in minimal unit tests; skip cleanly.
        }
      }
      if (workRuns.length > 0) {
        swarmHistory.backfillFromRecords({
          workRuns,
          resolveName: id => nameOf(c, id),
          resolveSpaceId: resolveBackfillSpaceId,
        })
      }
    })
  }, 'workspace-comms')
  ctx.inject(['agentBus'], (scope) => {
    const resolveEnvelopeSpace = (envelope: import('@moonweaveai/orsus-experimental-agent-bus').BusEnvelope): string | undefined => {
      const candidateSpaces = new Set<string>()
      const addAgentSpace = (residentId: ResidentId): void => {
        const spaceId = ctx.residents.get(residentId)?.charter.personaPage.spaceId
        if (spaceId !== undefined) candidateSpaces.add(spaceId)
      }
      if (envelope.from.kind === 'agent') addAgentSpace(envelope.from.resident)
      if (envelope.to.kind === 'agent') addAgentSpace(envelope.to.resident)
      for (const receipt of envelope.delivery.receipts) {
        if (receipt.recipient.kind === 'agent') addAgentSpace(receipt.recipient.resident)
      }
      if (candidateSpaces.size === 1) return [...candidateSpaces][0]
      if (candidateSpaces.size === 0) {
        const activeSpaces = ctx.spaceRegistry.listSpaces().filter(space => !space.deleted)
        if (activeSpaces.length === 1) return activeSpaces[0]?.id
      }
      return undefined
    }
    // Idempotent startup backfill of persisted agent-bus envelopes.
    const seenThreads = new Set<string>()
    const busEnvelopes: Array<{ readonly spaceId?: string | undefined; readonly envelope: import('@moonweaveai/orsus-experimental-agent-bus').BusEnvelope }> = []
    const collectThreadsFor = (member: { readonly kind: 'agent'; readonly resident: ResidentId } | { readonly kind: 'human'; readonly principal: string }): void => {
      for (const thread of scope.agentBus.threads(member)) {
        if (seenThreads.has(thread.id)) continue
        seenThreads.add(thread.id)
        try {
          const transcript = scope.agentBus.read(thread.id, member)
          for (const envelope of transcript.envelopes) {
            busEnvelopes.push({ spaceId: resolveEnvelopeSpace(envelope), envelope })
          }
        } catch {
          // Skip threads unreadable by this member.
        }
      }
    }
    for (const resident of ctx.residents.list()) {
      collectThreadsFor({ kind: 'agent', resident: resident.id })
    }
    for (const space of ctx.spaceRegistry.listSpaces()) {
      if (space.deleted) continue
      for (const member of ctx.spaceRegistry.listMembers(space.id)) {
        if (member.status === 'active') collectThreadsFor({ kind: 'human', principal: member.principalId })
      }
    }
    if (busEnvelopes.length > 0) {
      swarmHistory.backfillFromRecords({
        busEnvelopes,
        resolveName: id => nameOf(c, id),
      })
    }
    scope.effect(() => scope.agentBus.onEnvelope((envelope) => {
      if (closed) return
      const targetSpaceId = resolveEnvelopeSpace(envelope)
      if (targetSpaceId !== undefined) {
        swarmHistory.recordBusEnvelope(targetSpaceId, envelope, id => nameOf(c, id))
      }
    }), 'workspace-comms:swarm-history-bus')
  })
  ctx.inject(['sessionPersistence', 'sessionProjectionCache'], (scope) => {
    const persistence = scope.get('sessionPersistence' as string) as SessionPersistenceListFace | undefined
    const projCache = scope.get('sessionProjectionCache' as string) as SessionProjectionCacheReadFace | undefined
    if (persistence === undefined || projCache === undefined) return
    if (typeof persistence.list !== 'function' || typeof projCache.cachedSnapshot !== 'function') return
    void persistence.list().then((headers) => {
      if (closed) return
      const projcacheSessions: Array<{
        readonly sessionId: string
        readonly spaceId?: string | undefined
        readonly cwd?: string | undefined
        readonly createdAt?: number | undefined
        readonly agentTeam?: unknown
        readonly subagents?: unknown
      }> = []
      for (const header of headers) {
        const snapshot = projCache.cachedSnapshot?.(header)
        if (snapshot === undefined) continue
        const agentTeam = snapshot.values['agentTeam']
        const subagents = snapshot.values['subagents'] ?? snapshot.values['subagent']
        if (agentTeam === undefined && subagents === undefined) continue
        const parsedCreated = header.createdAt !== undefined ? Date.parse(header.createdAt) : NaN
        projcacheSessions.push({
          sessionId: header.id,
          spaceId: header.spaceId,
          cwd: header.cwd,
          createdAt: Number.isFinite(parsedCreated) && parsedCreated >= 0 ? parsedCreated : undefined,
          agentTeam,
          subagents,
        })
      }
      if (projcacheSessions.length > 0) {
        swarmHistory.backfillFromRecords({
          projcacheSessions,
          resolveName: id => nameOf(c, id),
          resolveSpaceId: (hint) => {
            if (hint.sessionId !== undefined) {
              const bound = resolveResidentForSession(hint.sessionId)
                ?? ctx.get('residentBindings')?.boundResidentId(SessionId(hint.sessionId))
              if (bound !== undefined) {
                const spaceId = ctx.residents.get(bound)?.charter.personaPage.spaceId
                if (spaceId !== undefined) return spaceId
              }
              for (const [, row] of domain.table('session').entries()) {
                if (row.sessionId === hint.sessionId || row.id === hint.sessionId) return row.spaceId
              }
            }
            if (hint.cwd !== undefined) {
              const normalized = hint.cwd.replace(/\\/gu, '/')
              for (const space of ctx.spaceRegistry.listSpaces()) {
                if (!space.deleted && (normalized.includes(`/workspaces/${space.id}`) || normalized.includes(`/spaces/${space.id}`))) {
                  return space.id
                }
              }
            }
            const activeSpaces = ctx.spaceRegistry.listSpaces().filter(space => !space.deleted)
            return activeSpaces.length === 1 ? activeSpaces[0]?.id : undefined
          },
        })
      }
    }).catch((error: unknown) => {
      if (!closed) ctx.logger.warn(`workspace-comms: swarm history projcache backfill failed: ${String(error)}`)
    })
  })
  ctx.inject(['harnessScheduler'], (scope) => {
    const scheduler = scope.get('harnessScheduler' as string) as HarnessSchedulerObserveFace | undefined
    if (scheduler === undefined) return
    const resolveHarnessSpaceId = (cwd: string | undefined): string | undefined => {
      if (cwd !== undefined) {
        const normalized = cwd.replace(/\\/gu, '/')
        for (const space of ctx.spaceRegistry.listSpaces()) {
          if (!space.deleted && (normalized.includes(`/workspaces/${space.id}`) || normalized.includes(`/spaces/${space.id}`))) {
            return space.id
          }
        }
      }
      const activeSpaces = ctx.spaceRegistry.listSpaces().filter(space => !space.deleted)
      return activeSpaces.length === 1 ? activeSpaces[0]?.id : undefined
    }
    const recordRun = (run: NonNullable<ReturnType<NonNullable<HarnessSchedulerObserveFace['getRun']>>>): void => {
      const spaceId = resolveHarnessSpaceId(run.cwd)
      if (spaceId === undefined) return
      swarmHistory.recordHarnessRun(spaceId, run)
    }
    for (const run of scheduler.listRuns?.() ?? []) {
      recordRun(run)
    }
    if (typeof scheduler.onEvent === 'function') {
      scope.effect(() => scheduler.onEvent?.((event) => {
        if (closed) return
        const run = scheduler.getRun?.(event.runId)
        if (run !== undefined) recordRun(run)
      }) ?? (() => {}), 'workspace-comms:swarm-history-harness')
    }
  })
  registerScheduleReminderPolicy(ctx)
  ctx.inject(['autonomy'], (scope) => {
    const readTools = new Set(['chat_list_channels', 'schedule_list', 'job_output'])
    const routineTools = new Set([
      'chat_send', 'workflow', 'subagent', 'subagent_fork',
      'schedule_create', 'schedule_update', 'schedule_delete', 'goal_set', 'goal_update',
    ])
    scope.effect(() => scope.autonomy.registerClassifier((call) => {
      if (readTools.has(call.toolName)) return { kind: 'class', actionClass: 'read' }
      if (routineTools.has(call.toolName)) return { kind: 'class', actionClass: 'write-domain' }
      return undefined
    }), 'workspace-comms:autonomy')
  })
  ctx.inject(['tools'], (scope) => {
    const proactiveTools = createProactiveChatTools(ctx, c, resolveResidentForSession)
    scope.effect(function* () {
      for (const entry of proactiveTools) {
        yield scope.tools.register(entry.tool)
        yield scope.tools.attestEffect(entry.tool, {
          plugin: '@moonweaveai/orsus-experimental-workspace-comms',
          effect: entry.effect,
        })
      }
    }, 'workspace-comms:proactive-tools')
  })
  ctx.inject(['systemPrompt'], (scope) => {
    const systemPrompt = scope.get('systemPrompt') as SystemPromptFace | undefined
    if (systemPrompt === undefined) return
    scope.effect(() => systemPrompt.section({
      name: 'workspace-comms:intelligent-ui',
      order: systemPrompt.getSectionOrder('WEB_SURFACE'),
      interpolate: false,
      text: () => INTELLIGENT_UI_SYSTEM_PROMPT,
    }), 'workspace-comms:intelligent-ui')
  })
}
