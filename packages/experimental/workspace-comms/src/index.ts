/**
 * Communication kinds of the workspace domain: groups, messages, work sessions, Inbox items, allowances, and
 * checkpoints, backed by space-chat, human-inbox, and autonomy, plus a thin read-only `person` kind.
 * @module @moonweaveai/orsus-experimental-workspace-comms
 */

import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock } from '@moonweaveai/orsus-util-time'
import type { Session } from '@moonweaveai/orsus-session'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { installModelSelection, type Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-agent-bus'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import {
  AGENT_APPROVAL_SECTION,
  agentApprovalTrigger,
  canonicalizeJson,
  type HumanInboxItem,
} from '@moonweaveai/orsus-experimental-human-inbox'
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
import type { WorkspaceActor, WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-user-questions'
import { grantSettled, registerAllowances } from './allowances.ts'
import { createChatReplyBridge, type ChatReplyBridge } from './chat-reply-bridge.ts'
import { bumpPatch, nameOf, spacesOf, type CommsContext } from './core.ts'
import { registerDomainInboxFeed } from './domain-inbox-feed.ts'
import { createFloorController, type FloorController } from './floor-controller.ts'
import { GROUP_KIND, registerGroups } from './groups.ts'
import { registerInbox } from './inbox.ts'
import { createJitProvisioner, type JitProvisioner } from './jit-provisioner.ts'
import { registerMessages } from './messages.ts'
import { createMissionScheduler, type EndedWorkRun, type UnifiedMissionCoordinator } from './mission-scheduler.ts'
import { createProactiveChatTools } from './proactive-tools.ts'
import { registerScheduleReminderPolicy } from './reminder-policy.ts'
import { RevisionBook } from './revisions.ts'
import { workspaceCommsSpec } from './schema.ts'
import { registerSessions, SESSION_KIND } from './sessions.ts'
import { registerStartCheckpoints, type StartCheckpointLimits } from './start-checkpoint.ts'
import {
  registerSwarmHistoryActions,
  swarmHistoryDomainSpec,
  SwarmHistoryStore,
  type SwarmTeamEventType,
  type SwarmBackfillChatMessage,
} from './swarm-history.ts'
import { registerSwarmWorkActions, type SwarmWorkLimits } from './swarm-work.ts'
import { watchChanges } from './sync.ts'
import { createTurnWatch } from './turn-watch.ts'

export * from './types.ts'
export { workspaceCommsSpec } from './schema.ts'
export { GROUP_KIND } from './groups.ts'
export { MESSAGE_KIND, resolveMentionedActors } from './messages.ts'
export { SESSION_KIND, CHECKPOINT_KIND } from './sessions.ts'
export { INBOX_KIND } from './inbox.ts'
export { ALLOWANCE_KIND, CAPABILITIES } from './allowances.ts'
export { createChatReplyBridge, extractAssistantText, type ChatReplyBridge, type ChatSessionRoute } from './chat-reply-bridge.ts'
export {
  lookupCollabCoordinator,
  type CollabCoordinatorHandle, type CollabDispatchOptions, type EndedWorkRun, type UnifiedMissionCoordinator,
} from './mission-scheduler.ts'
export {
  MAX_FANOUT_AGENTS, planCollabWave, splitRequestIntoSlices, toGroupActiveWave, validateWaveDag,
  type PlanCollabWaveOptions, type SplitRequestResult,
} from './wave-planner.ts'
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
  type FloorController, type HandOverRequest, type RoundTarget, type StartRoundRequest, type TurnOutcome,
} from './floor-controller.ts'
export { createTurnWatch, type TurnWatch, type TurnWatchHooks } from './turn-watch.ts'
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
export interface Config extends StartCheckpointLimits, SwarmWorkLimits {
  /** Most recent messages of a conversation that `query` lists. */
  readonly historyWindow: number
  /** Maximum combined user and assistant text characters shared in one session excerpt. */
  readonly sessionExcerptChars: number
  /** Most Inbox items `query` lists for a member. */
  readonly inboxWindow: number
  /** Most Agents of one conversation that work at the same time; the others wait their turn. */
  readonly agentsAtOnce: number
  /** Time a turn may log and stream nothing, while it waits for nobody, before it is cancelled and marked failed. */
  readonly turnSilenceMs: number
  /** The same limit while one of the turn's tool calls is running, which may stay quiet for longer. */
  readonly toolSilenceMs: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  historyWindow: z.number().step(1).min(1).default(200),
  sessionExcerptChars: z.number().step(1).min(1).default(8192),
  inboxWindow: z.number().step(1).min(1).default(500),
  agentsAtOnce: z.number().step(1).min(1).default(3),
  turnSilenceMs: z.number().step(1).min(1_000).default(180_000),
  toolSilenceMs: z.number().step(1).min(1_000).default(1_800_000),
  swarmWorkDays: z.number().step(1).min(1).default(14),
  swarmWorkSessions: z.number().step(1).min(1).default(500),
  swarmWorkRefreshMs: z.number().step(1).min(500).default(4_000),
  swarmWorkReadBatch: z.number().step(1).min(1).default(40),
  swarmWorkReadMs: z.number().step(1).min(1).default(400),
  swarmSearchLimit: z.number().step(1).min(1).default(50),
  startCheckpointTimeoutMs: z.number().step(1).min(1).default(30_000),
  startCheckpointMaxFiles: z.number().step(1).min(1).default(100_000),
  startCheckpointMaxBytes: z.number().step(1).min(1).default(1024 * 1024 * 1024),
  startCheckpointKeep: z.number().step(1).min(1).default(200),
  startCheckpointKeepDays: z.number().step(1).min(1).default(30),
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

/** The part of `ctx.autonomy` that tells which permission changes triggered work makes; the plugin is optional. */
interface TriggerPermissions {
  appliesPermission?(session: Agent['session']): boolean
  triggerPermission?(session: Agent['session']): string | undefined
}

function triggerPermissionsOf(ctx: Context): TriggerPermissions | undefined {
  return (ctx as { get?: (key: string) => TriggerPermissions | undefined }).get?.('autonomy')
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

function hasDirectorySegmentPair(haystack: string, prefix: string): boolean {
  let from = 0
  while (from <= haystack.length) {
    const index = haystack.indexOf(prefix, from)
    if (index === -1) return false
    const next = haystack[index + prefix.length]
    if (next === undefined || next === '/') return true
    from = index + 1
  }
  return false
}

/**
 * Resolve the live Space whose managed directory contains `cwd`.
 * @param ctx - Host context.
 * @param cwd - Session working directory.
 * @param platform - target host platform (`process.platform` by default).
 * @returns matching Space id, or undefined when `cwd` is outside all live Space directories.
 */
export function spaceOfDirectory(
  ctx: Context,
  cwd: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (cwd === undefined || cwd.trim() === '') return undefined
  const located = ctx.get('spaceRoot')?.locatePath(cwd, platform)?.spaceId
  if (located !== undefined) {
    const space = ctx.spaceRegistry.listSpaces().find(entry => !entry.deleted && entry.id === located)
    if (space !== undefined) return space.id
  }
  const normalized = (platform === 'win32' ? cwd.toLowerCase() : cwd).replace(/\\/gu, '/').replace(/\/+$/u, '')
  return ctx.spaceRegistry.listSpaces().find((space) => {
    if (space.deleted) return false
    const needle = platform === 'win32' ? space.id.toLowerCase() : space.id
    return hasDirectorySegmentPair(normalized, `/workspaces/${needle}`)
      || hasDirectorySegmentPair(normalized, `/spaces/${needle}`)
  })?.id
}

function endedWorkRun(spaceId: string, entity: WorkspaceEntity, endedAt: number | undefined): EndedWorkRun | undefined {
  const { status, startedAt, task, session, result } = entity
  if ((status !== 'done' && status !== 'stopped') || typeof startedAt !== 'number') return undefined
  const sourceId = typeof task === 'string' ? task : String(entity.id)
  const recorded = typeof result === 'object' && result !== null ? result as { readonly endedAt?: unknown; readonly summary?: unknown } : {}
  const end = endedAt ?? (typeof recorded.endedAt === 'number' ? recorded.endedAt : undefined)
  return {
    spaceId, sourceId, status, startedAt,
    threadId: typeof session === 'string' ? session : sourceId,
    ...(end === undefined ? {} : { endedAt: end }),
    ...(typeof recorded.summary === 'string' ? { summary: recorded.summary } : {}),
  }
}

/** One run as the harness scheduler reports it. */
interface HarnessRunView {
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
}

interface HarnessSchedulerObserveFace {
  listRuns?(): readonly HarnessRunView[]
  getRun?(runId: string): HarnessRunView | undefined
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

  /** Pair the Session of a rule or of an agent working on its own with that agent, as `bindSessionAgent` does for a person. */
  const recordAgentWork = async (session: Session, agentId: ResidentId): Promise<void> => {
    const view = ctx.residents.get(agentId)
    if (view === undefined || [...domain.table('session').entries()].some(([, row]) => row.sessionId === session.id)) return
    const { spaceId } = view.charter.personaPage
    const id = `ses_${randomUUID()}`
    const titles = (ctx as { get(key: 'sessionTitle'): { get(session: Session): { readonly title: string } | undefined } | undefined })
      .get('sessionTitle')
    await domain.table('session').put(id, {
      id, spaceId, title: titles?.get(session)?.title ?? view.name, agent: agentId, sessionId: session.id, created: c.now(),
    })
    if (!closed) c.workspace.announce(spaceId, [bumpPatch(c, SESSION_KIND, id)])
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

  // The Session of a member changes its agent only with that member's own rights, never with the owner's.
  const managerActorFor = (spaceId: string, sessionId?: string, changer?: string): WorkspaceActor | undefined => {
    const members = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
    if (sessionId === undefined) {
      const manager = members.find(member => member.role === 'owner') ?? members.find(member => member.role === 'admin')
      return manager === undefined ? undefined : { kind: 'human', id: manager.principalId, spaceId }
    }
    if (changer === '') return undefined
    const account = ctx.spaceRegistry.getAccountScope()
    if (changer === undefined && account.mode === 'signed-out') return undefined
    const effectivePerson = changer ?? (account.mode === 'account' ? account.principalId : undefined)
    if (effectivePerson !== undefined) {
      if (ctx.spaceRegistry.hasLeftSpace(spaceId, effectivePerson)) return undefined
      if (ctx.spaceRegistry.isLocalOwnerPrincipal(effectivePerson)) {
        const localManager = members.find(member =>
          (member.principalId === effectivePerson || ctx.spaceRegistry.isLocalOwnerPrincipal(member.principalId))
          && (member.role === 'owner' || member.role === 'admin'))
        return localManager === undefined ? undefined : { kind: 'human', id: localManager.principalId, spaceId }
      }
      const manager = members.find(member =>
        member.principalId === effectivePerson && (member.role === 'owner' || member.role === 'admin'))
      return manager === undefined ? undefined : { kind: 'human', id: manager.principalId, spaceId }
    }
    const starter = ctx.get('spaceRoot')?.starterOfSession(sessionId)
    if (starter !== undefined && ctx.spaceRegistry.isLocalOwnerPrincipal(starter)) {
      const localManager = members.find(member =>
        (member.principalId === starter || ctx.spaceRegistry.isLocalOwnerPrincipal(member.principalId))
        && (member.role === 'owner' || member.role === 'admin'))
        ?? members.find(member => member.role === 'owner')
      return localManager === undefined ? undefined : { kind: 'human', id: localManager.principalId, spaceId }
    }
    // An id no Space knows names nobody, as before an account was linked.
    const known = starter !== undefined && (ctx.spaceRegistry.hasLeftSpace(spaceId, starter)
      || !ctx.spaceRegistry.isLocalOwnerPrincipal(starter) && ctx.spaceRegistry.listSpaces()
        .some(space => ctx.spaceRegistry.listMembers(space.id).some(member => member.principalId === starter))
      || members.some(member => member.principalId === starter))
    const manager = known
      ? members.find(member => member.principalId === starter && (member.role === 'owner' || member.role === 'admin'))
      : members.find(member => member.role === 'owner') ?? members.find(member => member.role === 'admin')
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

  const syncWorkSessionPermission = (agent: Agent, view: ResidentView, custom?: AutonomyMode): void => {
    const wantedAutonomy = normalizeAutonomyMode(autonomyVectorOf(view.charter.autonomy)) ?? custom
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

  /** Start a resident's own thread at the resident's level. A custom matrix never starts at Full access. */
  const syncThreadPermission = (agent: Agent, view: ResidentView): void => {
    const presets = ctx.get('permissionPresets' as string) as { current?(session: Agent['session']): string } | undefined
    const custom = presets?.current?.(agent.session) === 'danger-full-access' ? 'auto' : undefined
    startWorkSessionPermission(agent, view, custom)
  }

  /** Put the agent's level on a Session that opens, unless a rule's permission governs its latest work. */
  const startWorkSessionPermission = (agent: Agent, view: ResidentView, custom?: AutonomyMode): void => {
    if (triggerPermissionsOf(ctx)?.triggerPermission?.(agent.session) !== undefined) return
    syncWorkSessionPermission(agent, view, custom)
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
    startWorkSessionPermission(agent, initial)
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

  let replyBridge: ChatReplyBridge | undefined
  let floorController: FloorController | undefined
  let missionScheduler: UnifiedMissionCoordinator | undefined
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
    activeWave: channelId => missionScheduler?.activeWave(channelId),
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
    yield registerSwarmWorkActions(c, ctx, config)
    yield (ctx as Context & { on(event: 'llm/adapters-updated', listener: () => void): () => void })
      .on('llm/adapters-updated', () => { void primeResidentModelCache(ctx) })
    // Values written while a session is being created are its start values, not a person's choice.
    const startingSessions = new Set<string>()
    const pendingSessionCallers = new Map<string, Array<{ readonly kind: 'command' | 'model'; readonly changer: string }>>()
    const activeCommandChangers = new Map<string, string>()
    const pushSessionCaller = (sessionId: string, kind: 'command' | 'model', changer: string): void => {
      const queue = pendingSessionCallers.get(sessionId) ?? []
      if (queue.length >= 8) queue.shift()
      queue.push({ kind, changer })
      pendingSessionCallers.set(sessionId, queue)
    }
    const takeSessionCaller = (sessionId: string, kind: 'command' | 'model'): string | undefined => {
      const queue = pendingSessionCallers.get(sessionId)
      if (queue === undefined) return undefined
      const index = queue.findIndex(entry => entry.kind === kind)
      if (index < 0) return undefined
      const [found] = queue.splice(index, 1)
      if (queue.length === 0) pendingSessionCallers.delete(sessionId)
      return found?.changer
    }
    type RemoteAdmitCallLike = {
      readonly endpoint: string
      readonly args: Readonly<Record<string, unknown>>
      readonly peer: {
        readonly principal: { readonly kind: string; readonly principalId?: unknown }
      }
    }
    type RemoteAdmitEventsContext = Context & {
      on(
        name: 'remote/admit-call',
        listener: (call: RemoteAdmitCallLike, next: () => Promise<unknown>) => Promise<unknown>,
      ): () => void
    }
    type VerifiedSpaceMemberLookup = ((peer: unknown) => { readonly principalId: string } | undefined) | undefined
    yield (ctx as RemoteAdmitEventsContext).on('remote/admit-call', async (call, next) => {
      const kind = call.endpoint === 'commands/execute'
        ? 'command'
        : call.endpoint === 'session/selectModel'
          ? 'model'
          : undefined
      const verdict = await next()
      if (kind === undefined) return verdict
      if (typeof verdict === 'object' && verdict !== null && 'refused' in verdict
        && (verdict as { readonly refused?: unknown }).refused !== undefined) {
        return verdict
      }
      const nested = typeof call.args['request'] === 'object' && call.args['request'] !== null
        ? call.args['request'] as Readonly<Record<string, unknown>>
        : undefined
      const rawSessionId = call.args['sessionId'] ?? call.args['agentId'] ?? nested?.['sessionId'] ?? nested?.['agentId']
      const sessionId = typeof rawSessionId === 'string' && rawSessionId !== '' ? rawSessionId : undefined
      if (sessionId === undefined) return verdict
      const verify = (ctx as Context & { get(key: 'verifiedSpaceMember'): VerifiedSpaceMemberLookup }).get('verifiedSpaceMember')
      const verified = verify?.(call.peer)
      let changer: string | undefined
      if (typeof verified?.principalId === 'string' && verified.principalId !== '') {
        changer = verified.principalId
      } else if (typeof call.peer.principal.principalId === 'string' && call.peer.principal.principalId !== '') {
        changer = call.peer.principal.principalId
      } else if (call.peer.principal.kind === 'owner') {
        const account = ctx.spaceRegistry.getAccountScope()
        changer = account.mode === 'account' ? account.principalId : account.mode === 'signed-out' ? '' : undefined
      } else {
        changer = ''
      }
      if (changer !== undefined) pushSessionCaller(sessionId, kind, changer)
      return verdict
    })
    yield ctx.on('session/created', (session) => {
      startingSessions.add(session.id)
      queueMicrotask(() => { startingSessions.delete(session.id) })
    }, { prepend: true })
    yield ctx.on('agent/created', ({ agent }) => {
      const threadResident = ctx.get('residentBindings')?.boundResidentId(agent.id)
      const threadView = threadResident === undefined ? undefined : ctx.get('residents')?.get(threadResident)
      if (threadView?.state === 'active') syncThreadPermission(agent, threadView)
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
      return undefined
    }
    yield ctx.on('session/event', (session, event) => {
      if (closed) return
      const eventType: string = event.type
      if (event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'step/start'
        || event.type === 'step/end' || event.type === 'tool/call' || event.type === 'tool/result') {
        for (const [, row] of domain.table('session').entries()) {
          if (row.sessionId !== session.id || row.closedAt !== undefined) continue
          swarmHistory.recordSessionActivity({
            spaceId: row.spaceId, sessionId: session.id, agentId: row.agent, agentName: nameOf(c, row.agent), title: row.title,
          }, event)
          break
        }
        return
      }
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
      if (eventType === 'command/run') {
        const changer = takeSessionCaller(session.id, 'command')
        if (changer !== undefined) activeCommandChangers.set(session.id, changer)
        return
      }
      if (eventType === 'command/done') {
        activeCommandChangers.delete(session.id)
        return
      }
      if (eventType === 'model/selection') {
        const changer = takeSessionCaller(session.id, 'model') ?? activeCommandChangers.get(session.id)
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
          const managerActor = managerActorFor(view.charter.personaPage.spaceId, session.id, changer)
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
              const amendment = { capabilities: { ...view.charter.capabilities, model: nextModel } }
              const amendmentDigest = createHash('sha256').update(canonicalizeJson(amendment)).digest('hex')
              const trigger = agentApprovalTrigger('update', view.id, view.charterRevision, amendmentDigest)
              const draftBody = `${trigger}\n${JSON.stringify({
                residentId: view.id,
                revision: view.charterRevision,
                amendmentDigest,
                amendment,
              })}`
              let existing: HumanInboxItem | undefined
              if (typeof ctx.humanInbox.list === 'function') {
                for (let offset = 0; existing === undefined; offset += 200) {
                  const page = ctx.humanInbox.list(managerActor.id, AGENT_APPROVAL_SECTION, { offset, limit: 200 })
                  existing = page.items.find(
                    entry => entry.basis.trigger === trigger && entry.kind === 'draft'
                      && entry.from.kind === 'human' && entry.from.principal === managerActor.id,
                  )
                  if (offset + 200 >= page.total || page.items.length === 0) break
                }
              }
              if (existing === undefined) {
                await ctx.humanInbox.post({
                  kind: 'draft', from: human, to: [managerActor.id], title: view.name, body: draftBody,
                  section: AGENT_APPROVAL_SECTION, spaceId: managerActor.spaceId, basis: { trigger },
                  activity: {
                    verb: 'agentChange', actor: nameOf(c, managerActor.id), title: view.name,
                    meta: { summary: canonicalizeJson(amendment) },
                  },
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
                amendment,
                view.charterRevision,
                { ...human, at: new Date(decided), requestId: existing.id },
              )
            }
          }
        })
        return
      }
      if (eventType === 'permission/preset' || eventType === 'sandbox/mode') {
        const changer = activeCommandChangers.get(session.id) ?? takeSessionCaller(session.id, 'command')
        const rawValue = eventType === 'permission/preset'
          ? readStringField(event.data, 'preset')
          : readStringField(event.data, 'mode')
        const wantedAutonomy = presetToAutonomyMode(rawValue)
        if (wantedAutonomy === undefined || startingSessions.has(session.id)) return
        // A rule's permission is for its own run; it must not become the agent's level.
        if (triggerPermissionsOf(ctx)?.appliesPermission?.(session) === true) return
        const residentId = resolveResidentForSession(session.id) ?? ctx.get('residentBindings')?.boundResidentId(session.id)
        if (residentId === undefined) return
        const guardKey = `${session.id}\0${wantedAutonomy}`
        if (programmaticPresetSyncs.has(guardKey)) return
        enqueueResidentSync(residentId, async () => {
          const view = ctx.get('residents')?.get(residentId)
          if (view?.state !== 'active') return
          if (normalizeAutonomyMode(autonomyVectorOf(view.charter.autonomy)) === wantedAutonomy) return
          const managerActor = managerActorFor(view.charter.personaPage.spaceId, session.id, changer)
          if (managerActor === undefined) return
          await ctx.workspaceDomain.act('setAutonomy', { agent: residentId, autonomy: wantedAutonomy }, managerActor)
        })
        return
      }
      if (eventType === 'session/work') {
        const agentId = readStringField(event.data, 'kind') === 'automation'
          ? ctx.get('residentBindings')?.boundResidentId(session.id)
          : undefined
        if (agentId !== undefined) enqueueTitleSync(session.id, () => recordAgentWork(session, agentId))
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
    yield registerStartCheckpoints(ctx, c, config)
    yield registerInbox(c, c.workspace)
    yield registerAllowances(c, c.workspace)
    const turnWatch = createTurnWatch(ctx, c)
    yield () => { turnWatch.dispose() }
    floorController = createFloorController(ctx, c, turnWatch)
    const rounds = floorController
    yield async () => {
      rounds.dispose()
      floorController = undefined
      await rounds.flush()
    }
    missionScheduler = createMissionScheduler(ctx, c, turnWatch)
    yield ctx.provide('collabCoordinator', missionScheduler)
    yield missionScheduler.onWaveChange((wave) => {
      if (closed) return
      if (wave.sourceKind === 'group' || wave.sourceKind === 'dm') {
        c.workspace.announce(wave.spaceId, [bumpPatch(c, GROUP_KIND, wave.sourceId)])
      }
    })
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
        if (entity === undefined) continue
        const endedAt = swarmHistory.recordWorkRun(change.spaceId, entity, c.now())
        const run = endedAt === undefined ? undefined : endedWorkRun(change.spaceId, entity, endedAt)
        if (run !== undefined) missionScheduler?.endRunWaves(run)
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
      return spaceOfDirectory(ctx, hint.cwd)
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
    const chatMessages: SwarmBackfillChatMessage[] = []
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
      const workRuns: Array<{ readonly spaceId: string; readonly entity: WorkspaceEntity }> = []
      for (const space of ctx.spaceRegistry.listSpaces()) {
        if (space.deleted) continue
        const manager = managerActorFor(space.id)
        if (manager === undefined) continue
        const first = workRuns.length
        try {
          for (let cursor: string | null | undefined; cursor !== null;) {
            const page = c.workspace.query('run', cursor === undefined ? {} : { cursor }, manager)
            for (const entity of page.items) workRuns.push({ spaceId: space.id, entity })
            cursor = page.nextCursor
          }
        } catch {
          // `run` kind may not be mounted in minimal unit tests; skip cleanly.
        }
        missionScheduler?.endInterruptedWaves(space.id, workRuns.slice(first)
          .flatMap(item => endedWorkRun(item.spaceId, item.entity, undefined) ?? []))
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
            return spaceOfDirectory(ctx, hint.cwd)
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
    const recordRun = (run: HarnessRunView): void => {
      const spaceId = spaceOfDirectory(ctx, run.cwd)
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
}
