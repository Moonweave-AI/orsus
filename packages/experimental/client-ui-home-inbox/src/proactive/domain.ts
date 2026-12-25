/**
 * Host read and control controller for the `proactive` workspace kind (`ctx.proactive`). Composes real-time ambient
 * state from soft-wired `ctx.heartbeat`, `ctx.intervention`, and `ctx.environmentTakeover` services without requiring
 * hard cross-plugin couplings in isolated deployments.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/domain
 */

import { hostname } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import {
  EntityId, WorkspaceActionInvalid, type ApplyOutcome, type EntityFilter,
  type EntitySummary, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import { AggregateAnnouncer, AggregateRevisions } from '../member-aggregate.ts'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { memberActions, memberReads, servesMember } from '../member-domain.ts'
import {
  PROACTIVE_KIND, type AmbientPhase, type HomeProactiveSummary,
  type ProactiveAgentPresence, type ProactiveAsyncTaskItem, type ProactiveCircuitBreakerItem,
  type ProactiveContainerPowerState, type ProactiveDeliverableEntry, type ProactiveDeviceEntry, type ProactiveDigestItem,
  type ProactiveDreamNoteItem, type ProactiveEnvironmentItem, type ProactiveFoldedTick,
  type ProactiveIcebreakerItem, type ProactivePresenceState, type ProactivePresenceSummary,
  type ProactiveSnapshot, type ProactiveThoughtItem,
} from './types.ts'

/** Host services required by {@link ProactiveDomain}. */
export const proactiveDomainInject = ['spaceRegistry', 'workspaceDomain'] as const

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host read and control controller for proactive ambient state and actions. */
    proactive: ProactiveDomain
  }
}

interface HeartbeatTickLike {
  readonly id: string
  readonly residentId: string
  readonly at: number
  readonly state: 'nothing-to-report' | 'reported' | 'deferred' | 'dropped' | 'misconfigured' | 'dispatched'
  readonly reason: string
}

interface HeartbeatBreakerLike {
  readonly key: string
  readonly state: 'closed' | 'open' | 'half-open'
  readonly consecutiveFailures: number
  readonly burstCount: number
  readonly backoffMs: number
  readonly retryAt?: number | undefined
  readonly reason?: string | undefined
}

interface HeartbeatDreamNoteLike {
  readonly id: string
  readonly revision: number
  readonly topic: string
  readonly summary: string
  readonly findings: readonly string[]
  readonly createdAt: number
  readonly consumed: boolean
  readonly consumedAt?: number | undefined
}

interface HeartbeatDreamStatusLike {
  readonly phase: 'idle' | 'dreaming' | 'ready' | 'error'
  readonly totalCycles: number
  readonly unconsumedNotes: number
  readonly lastRunAt?: number | undefined
}

interface HeartbeatIcebreakerLike {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly highlights: readonly string[]
  readonly createdAt: number
}

interface HeartbeatAsyncTaskLike {
  readonly id: string
  readonly residentId?: string | undefined
  readonly sessionId: string
  readonly title: string
  readonly state: 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'
  readonly revision: number
  readonly latestCheckpoint?: { readonly summary: string } | undefined
  readonly pausedReason?: string | undefined
  readonly artifacts: readonly {
    readonly id: string
    readonly label: string
    readonly kind: string
    readonly path?: string | undefined
  }[]
  readonly updatedAt: number
}

interface HeartbeatServiceLike {
  allTicks(range?: { readonly limit?: number | undefined }): readonly HeartbeatTickLike[]
  activeScratchpads(): readonly unknown[]
  listCircuitBreakers(): readonly HeartbeatBreakerLike[]
  resetCircuitBreaker(key: string): HeartbeatBreakerLike
  pauseProactive(): void
  resumeProactive(): void
  isProactivePaused(): boolean
  onChange(listener: () => void): () => void
  runDreamCycle(options?: { readonly topic?: string | undefined }): Promise<HeartbeatDreamNoteLike | undefined>
  listDreamNotes(
    options?: { readonly includeConsumed?: boolean | undefined; readonly limit?: number | undefined },
  ): readonly HeartbeatDreamNoteLike[]
  getDreamStatus(): HeartbeatDreamStatusLike
  synthesizeIcebreaker(options?: {
    readonly thoughts?: readonly { readonly id: string; readonly summary: string; readonly salience: number }[] | undefined
    readonly isOpportuneMoment?: (() => boolean) | undefined
  }): Promise<HeartbeatIcebreakerLike | undefined>
  getLatestIcebreaker(): HeartbeatIcebreakerLike | undefined
  pauseTask(taskId: string, reason?: string): HeartbeatAsyncTaskLike
  resumeTask(taskId: string): HeartbeatAsyncTaskLike
  cancelTask(taskId: string, reason?: string): HeartbeatAsyncTaskLike
  listAsyncTasks(filter?: { readonly limit?: number | undefined }): readonly HeartbeatAsyncTaskLike[]
}

interface InterventionNotificationLike {
  readonly id: string
  readonly resident: string
  readonly agendaClass: string
  readonly human: string
  readonly title: string
  readonly body: string
  readonly outcome: 'delivered' | 'digest' | 'dropped'
  readonly reason: string
  readonly score: number
  readonly decidedAt: number
  readonly digestedAt?: number | undefined
}

interface InterventionThoughtLike {
  readonly id: string
  readonly source?: string | undefined
  readonly topic: string
  readonly summary: string
  readonly salience: number
  readonly urgency: number
  readonly effectiveScore: number
  readonly suppressionReason?: string | undefined
  readonly createdAt: number
}

interface InterventionPresenceLike {
  readonly state: ProactivePresenceState
  readonly idleSeconds: number
  readonly windowVisible: boolean
  readonly windowFocused: boolean
  readonly typing: boolean
  readonly fullscreen?: boolean | undefined
  readonly activeApp?: string | undefined
}

interface InterventionActiveHoursLike {
  readonly startHour: number
  readonly endHour: number
  readonly timeZone: string
  readonly idleOnly: boolean
}

interface InterventionReadinessLike {
  readonly allowed: boolean
  readonly reason: string
  readonly presence: InterventionPresenceLike
  readonly withinActiveHours: boolean
  readonly busy: { readonly busy: boolean; readonly reasons: readonly string[] } | boolean
  readonly busyReasons?: readonly string[] | undefined
}

interface InterventionServiceLike {
  notifications(range?: { readonly human?: string | undefined; readonly outcome?: 'digest' | undefined; readonly limit?: number | undefined }): readonly InterventionNotificationLike[]
  promoteDigest(id: string): Promise<InterventionNotificationLike>
  dismissDigest(id: string): Promise<InterventionNotificationLike>
  listThoughts(query?: { readonly human?: string | undefined; readonly limit?: number | undefined }): readonly InterventionThoughtLike[]
  promoteThought(id: string, human: string): Promise<unknown>
  dismissThought(id: string): boolean
  reportPresence(telemetry: {
    readonly human: string
    readonly state: 'active' | 'idle' | 'away' | 'focus' | 'dnd' | 'unknown'
    readonly idleSeconds?: number | undefined
    readonly windowVisible?: boolean | undefined
    readonly windowFocused?: boolean | undefined
    readonly typing?: boolean | undefined
    readonly fullscreen?: boolean | undefined
    readonly activeApp?: string | undefined
    readonly source?: 'browser' | 'electron' | 'manual' | 'os' | undefined
  }): InterventionPresenceLike
  getActiveHours(human: string): InterventionActiveHoursLike | undefined
  canInterruptNow(human: string): InterventionReadinessLike
  onChange(listener: () => void): () => void
}

interface EnvironmentTakeoverLike {
  list(): readonly {
    readonly id: string
    readonly sessionId: string
    readonly environmentId: string
    readonly surface: 'browser' | 'desktop'
    readonly startedAt: number
  }[]
}

interface SshProfileEntryLike {
  readonly id?: string
  readonly alias?: string
  readonly name?: string
  readonly host?: string
  readonly hostname?: string
  readonly connectionState?: 'connecting' | 'connected' | 'reconnecting' | 'disconnected'
  readonly connected?: boolean
  readonly status?: string
}

interface SshProfilesServiceLike {
  listProfiles?(): readonly SshProfileEntryLike[] | Promise<readonly SshProfileEntryLike[]>
}

interface CharterEnvironmentLike {
  readonly mode?: string
  readonly request?: {
    readonly provider?: string
    readonly providers?: readonly string[]
    readonly image?: string
  }
}

interface EnvironmentRecordLike {
  readonly id: string
  readonly name?: string
  readonly provider?: string
  readonly isolation?: string
  readonly status?: string
  readonly state?: string
  readonly owner?: { readonly kind: string; readonly id: string }
}

interface EnvironmentsServiceLike {
  list?(): readonly EnvironmentRecordLike[]
  listProviders?(): readonly string[]
  startEnv?(id: string): Promise<unknown>
  ensureGui?(id: string): Promise<unknown>
}

interface ResidentThreadLike {
  readonly sessionId: string
  readonly topic?: string
  readonly lastActiveAt?: number
  readonly updatedAt?: number
  readonly state?: string
}

interface ResidentLike {
  readonly id: string
  readonly name?: string
  readonly state?: string
  readonly charter?: {
    readonly role?: string
    readonly displayName?: string
    readonly personaPage?: { readonly spaceId: string; readonly pageId?: string }
    readonly environment?: CharterEnvironmentLike
  }
}

interface ResidentAgentLike {
  readonly id: string
}

interface ResidentsServiceLike {
  get?(id: string): ResidentLike | undefined
  list?(): readonly ResidentLike[]
  threads?(id: string): readonly ResidentThreadLike[]
  openThread?(id: string, topic: string): Promise<ResidentAgentLike>
}

interface EnvironmentBindingsServiceLike {
  current(agent: ResidentAgentLike): {
    readonly degradedReason?: string | undefined
    readonly data: {
      readonly environmentId: string
      readonly provider: string
      readonly isolation: string
      readonly owner: { readonly kind: string; readonly id: string }
    }
  } | undefined
  upgradeDegraded(agent: ResidentAgentLike): Promise<'upgraded' | 'still-degraded' | 'not-degraded'>
}

function normalizeContainerPowerState(raw: string | undefined): ProactiveContainerPowerState {
  if (raw === 'running') return 'running'
  if (raw === 'provisioning') return 'provisioning'
  if (raw === 'suspended') return 'suspended'
  if (raw === 'stopped') return 'stopped'
  return 'unavailable'
}

function charterRequestsSsh(env: CharterEnvironmentLike | undefined): boolean {
  if (env === undefined) return false
  const req = env.request
  return req?.provider === 'ssh'
    || (Array.isArray(req?.providers) && req.providers.includes('ssh'))
    || (typeof req?.image === 'string' && req.image.startsWith('ssh/'))
}

function charterRequestsHost(env: CharterEnvironmentLike | undefined): boolean {
  if (env === undefined) return false
  return env.mode === 'host' || env.request?.provider === 'host'
}

function isCharterEnvironment(value: unknown): value is CharterEnvironmentLike {
  return typeof value === 'object' && value !== null
}

function asCharterEnvironment(value: unknown): CharterEnvironmentLike | undefined {
  return isCharterEnvironment(value) ? value : undefined
}

function sshProfilesFingerprint(profiles: readonly SshProfileEntryLike[]): string {
  return JSON.stringify(profiles.map(p => [
    p.id ?? '', p.alias ?? '', p.name ?? '', p.host ?? '', p.hostname ?? '',
    p.connectionState ?? '', p.connected ?? '', p.status ?? '',
  ]))
}

interface OptionalProactiveHostContext {
  get(name: 'heartbeat'): HeartbeatServiceLike | undefined
  get(name: 'intervention'): InterventionServiceLike | undefined
  get(name: 'environmentTakeover'): EnvironmentTakeoverLike | undefined
  get(name: 'sshProfiles'): SshProfilesServiceLike | undefined
  get(name: 'environments'): EnvironmentsServiceLike | undefined
  get(name: 'residents'): ResidentsServiceLike | undefined
  get(name: 'environmentBindings'): EnvironmentBindingsServiceLike | undefined
  inject(deps: readonly string[], callback: (scope: OptionalProactiveHostContext & Context) => void): void
}

function inferDeliverableKind(target: string, kind: string): ProactiveDeliverableEntry['kind'] {
  const lower = target.toLowerCase()
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md'
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html'
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.zip') || lower.endsWith('.tar.gz')) return 'zip'
  if (kind === 'page' || kind === 'doc' || kind === 'note') return 'page'
  return 'file'
}

function normalizePresenceStateForGate(state: ProactivePresenceState): 'active' | 'idle' | 'away' | 'focus' | 'dnd' | 'unknown' {
  return state === 'busy' ? 'focus' : state
}

function normalizePresenceSourceForGate(
  source: 'browser' | 'electron-power-monitor' | 'manual' | 'os' | undefined,
): 'browser' | 'electron' | 'manual' | 'os' | undefined {
  if (source === 'electron-power-monitor') return 'electron'
  return source
}

function normalizeArtifactKind(kind: string): 'file' | 'note' | 'url' | 'device' | 'other' {
  if (kind === 'file' || kind === 'note' || kind === 'url' || kind === 'device') return kind
  return 'other'
}

const MAX_TICKS = 40
const MAX_DIGESTS = 16
const MAX_THOUGHTS = 12
const MAX_DREAM_NOTES = 10
const MAX_ASYNC_TASKS = 12

function invalid(key: string, params?: Record<string, string | number>): WorkspaceActionInvalid {
  return new WorkspaceActionInvalid(params === undefined ? { key } : { key, params })
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/**
 * Collapse consecutive silent (`nothing-to-report`) heartbeat ticks into compact folded runs while preserving all
 * notable ticks (`reported`, `deferred`, `dropped`, `misconfigured`, `dispatched`).
 * @param ticks - raw heartbeat ticks newest first.
 * @returns folded timeline entries and total count of silent ticks.
 */
export function foldHeartbeatTicks(
  ticks: readonly HeartbeatTickLike[],
): { readonly folded: ProactiveFoldedTick[]; readonly silentCount: number } {
  const folded: ProactiveFoldedTick[] = []
  let silentCount = 0
  let runStart: HeartbeatTickLike | undefined
  let runEnd: HeartbeatTickLike | undefined
  let runLength = 0

  const flushRun = (): void => {
    if (runStart === undefined || runEnd === undefined || runLength === 0) return
    folded.push({
      kind: 'silent-run',
      id: `silent:${runStart.id}:${runLength}`,
      count: runLength,
      fromAt: Math.min(runStart.at, runEnd.at),
      toAt: Math.max(runStart.at, runEnd.at),
      reason: runStart.reason,
    })
    runStart = undefined
    runEnd = undefined
    runLength = 0
  }

  for (const tick of ticks) {
    if (tick.state === 'nothing-to-report') {
      silentCount += 1
      if (runStart === undefined) runStart = tick
      runEnd = tick
      runLength += 1
      continue
    }
    flushRun()
    folded.push({
      kind: 'tick',
      id: tick.id,
      residentId: tick.residentId,
      at: tick.at,
      state: tick.state,
      reason: tick.reason,
    })
  }
  flushRun()
  return { folded, silentCount }
}

/**
 * Compute the single ambient visual phase for the Ambient Status Dot.
 * @param input - live proactive counters and statuses.
 * @returns canonical ambient phase in priority order.
 */
export function resolveAmbientPhase(input: {
  readonly digestCount: number
  readonly highPriorityThoughtCount: number
  readonly openBreakerCount: number
  readonly runningTaskCount: number
  readonly dreaming: boolean
  readonly heartbeating: boolean
}): AmbientPhase {
  if (input.digestCount > 0 || input.highPriorityThoughtCount > 0 || input.openBreakerCount > 0) {
    return 'needs-attention'
  }
  if (input.runningTaskCount > 0) return 'acting'
  if (input.dreaming) return 'dreaming'
  if (input.heartbeating) return 'heartbeating'
  return 'idle'
}

function summarizeProactive(entity: WorkspaceEntity): EntitySummary {
  const phase = typeof entity['phase'] === 'string' ? entity['phase'] : 'idle'
  const paused = entity['paused'] === true
  const digests = Array.isArray(entity['digests']) ? entity['digests'].length : 0
  const subtitle = paused ? 'Paused' : digests > 0 ? `${phase} · ${digests} held` : phase
  return {
    title: 'Proactive status',
    subtitle,
    icon: 'activity',
    statusTone: phase === 'needs-attention' ? 'warning' : phase === 'acting' || phase === 'heartbeating' ? 'info' : 'neutral',
    href: `orsus://${PROACTIVE_KIND}/${encodeURIComponent(String(entity.id))}`,
  }
}

/**
 * Host read/control controller for the `proactive` workspace kind (`ctx.proactive`).
 */
export class ProactiveDomain {
  static readonly inject = [...proactiveDomainInject]
  private readonly revisions = new AggregateRevisions()
  private readonly announcer: AggregateAnnouncer
  private cachedSshProfiles: readonly SshProfileEntryLike[] = []
  private sshProfilesInFlight = false
  private sshProfilesQueued = false
  private disposed = false

  /**
   * @param ctx - Host context with `spaceRegistry` and `workspaceDomain`.
   */
  constructor(private readonly ctx: Context) {
    this.announcer = new AggregateAnnouncer(ctx, PROACTIVE_KIND, actor => this.entity(actor).rev)
    ctx.effect(() => this.register(), 'proactive: workspace kind')
  }

  private optionalHost(): OptionalProactiveHostContext {
    return this.ctx
  }

  private heartbeat(): HeartbeatServiceLike | undefined {
    return this.optionalHost().get('heartbeat')
  }

  private intervention(): InterventionServiceLike | undefined {
    return this.optionalHost().get('intervention')
  }

  private takeover(): EnvironmentTakeoverLike | undefined {
    return this.optionalHost().get('environmentTakeover')
  }

  private register(): () => void {
    const reads = memberReads(this.ctx, actor => this.entity(actor))
    const disposers: (() => void)[] = [
      this.ctx.workspaceDomain.registerKind(PROACTIVE_KIND, {
        descriptor: {
          summary: 'Per-member proactive ambient status, folded heartbeat ticks, held digests, thoughts, Dreamer notes, and async tasks.',
          searchableFields: ['phase'],
          summarize: summarizeProactive,
        },
        list: (_filter: EntityFilter, actor) => reads.list(actor),
        get: (id, actor) => reads.read(id, actor),
      }),
      ...this.actions(),
      this.ctx.provide('proactive', this),
      () => { this.announcer.dispose() },
    ]

    const host = this.optionalHost()
    host.inject(['heartbeat'], (scope) => {
      const hb = scope.get('heartbeat')
      if (hb === undefined || typeof hb.onChange !== 'function') return
      scope.effect(() => hb.onChange(() => { this.announceAllSpaces() }), 'proactive: heartbeat listener')
    })
    host.inject(['intervention'], (scope) => {
      const iv = scope.get('intervention')
      if (iv === undefined || typeof iv.onChange !== 'function') return
      scope.effect(() => iv.onChange(() => { this.announceAllSpaces() }), 'proactive: intervention listener')
    })

    return () => {
      this.disposed = true
      for (const dispose of disposers.toReversed()) dispose()
    }
  }

  /**
   * Build the live {@link ProactiveSnapshot} for one workspace member.
   * @param actor - workspace member requesting the snapshot.
   * @returns snapshot of heartbeat, intervention, Dreamer, async tasks, and presence state.
   */
  snapshot(actor: WorkspaceActor): ProactiveSnapshot {
    const now = Date.now()
    const hb = this.heartbeat()
    const iv = this.intervention()
    const tk = this.takeover()

    const rawTicks = hb?.allTicks({ limit: MAX_TICKS }) ?? []
    const { folded: foldedTicks, silentCount: silentTickCount } = foldHeartbeatTicks(rawTicks)
    const activeScratchpads = hb?.activeScratchpads() ?? []
    const paused = hb?.isProactivePaused() ?? false

    const rawBreakers = hb?.listCircuitBreakers() ?? []
    const circuitBreakers: ProactiveCircuitBreakerItem[] = rawBreakers
      .filter(item => item.state !== 'closed' || item.consecutiveFailures > 0 || item.burstCount > 0)
      .map(item => ({
        key: item.key,
        state: item.state,
        consecutiveFailures: item.consecutiveFailures,
        burstCount: item.burstCount,
        backoffMs: item.backoffMs,
        nextAllowedAt: item.retryAt ?? 0,
        ...(item.reason === undefined ? {} : { reason: item.reason }),
      }))

    const dreamStatus = hb?.getDreamStatus() ?? { phase: 'idle' as const, totalCycles: 0, unconsumedNotes: 0 }
    const dreaming = dreamStatus.phase === 'dreaming'
    const dreamNotes: ProactiveDreamNoteItem[] = (hb?.listDreamNotes({ limit: MAX_DREAM_NOTES }) ?? []).map(note => ({
      id: note.id,
      revision: note.revision,
      topic: note.topic,
      summary: note.summary,
      findings: [...note.findings],
      createdAt: note.createdAt,
      consumed: note.consumed || note.consumedAt !== undefined,
    }))
    const rawIcebreaker = hb?.getLatestIcebreaker()
    const icebreaker: ProactiveIcebreakerItem | undefined = rawIcebreaker === undefined
      ? undefined
      : {
        id: rawIcebreaker.id,
        title: rawIcebreaker.title,
        summary: rawIcebreaker.summary,
        highlights: [...rawIcebreaker.highlights],
        createdAt: rawIcebreaker.createdAt,
      }

    const asyncTasks: ProactiveAsyncTaskItem[] = (hb?.listAsyncTasks({ limit: MAX_ASYNC_TASKS }) ?? []).map(task => ({
      id: task.id,
      residentId: task.residentId ?? 'personal',
      subSessionId: task.sessionId,
      title: task.title,
      state: task.state,
      revision: task.revision,
      checkpointSummary: task.latestCheckpoint?.summary ?? task.title,
      ...(task.pausedReason === undefined ? {} : { pauseReason: task.pausedReason }),
      artifacts: task.artifacts.map(art => ({
        id: art.id,
        label: art.label,
        kind: normalizeArtifactKind(art.kind),
        target: art.path ?? art.label,
      })),
      updatedAt: task.updatedAt,
    }))

    const digests: ProactiveDigestItem[] = (iv?.notifications({ human: actor.id, outcome: 'digest', limit: MAX_DIGESTS }) ?? [])
      .filter(record => record.digestedAt === undefined && record.reason !== 'dismissed')
      .map(record => ({
        id: record.id,
        residentId: record.resident,
        agendaClass: record.agendaClass,
        title: record.title,
        body: record.body,
        reason: record.reason,
        score: record.score,
        decidedAt: record.decidedAt,
      }))

    const thoughts: ProactiveThoughtItem[] = (iv?.listThoughts({ human: actor.id, limit: MAX_THOUGHTS }) ?? []).map(thought => ({
      id: thought.id,
      source: thought.source ?? 'heartbeat',
      topic: thought.topic,
      summary: thought.summary,
      salience: thought.salience,
      urgency: thought.urgency,
      effectiveScore: thought.effectiveScore,
      ...(thought.suppressionReason === undefined ? {} : { suppressionReason: thought.suppressionReason }),
      createdAt: thought.createdAt,
    }))

    const readiness = iv?.canInterruptNow(actor.id)
    const activeHours = iv?.getActiveHours(actor.id)
    const presence: ProactivePresenceSummary = readiness === undefined
      ? {
        state: 'unknown',
        idleSeconds: 0,
        windowVisible: true,
        windowFocused: true,
        typing: false,
        withinActiveHours: true,
        environmentBusy: false,
        busyReasons: [],
        canInterrupt: true,
        gateReason: 'ready',
        idleOnly: false,
      }
      : {
        state: readiness.presence.state,
        idleSeconds: readiness.presence.idleSeconds,
        windowVisible: readiness.presence.windowVisible,
        windowFocused: readiness.presence.windowFocused,
        typing: readiness.presence.typing,
        ...(readiness.presence.fullscreen === undefined ? {} : { fullscreen: readiness.presence.fullscreen }),
        ...(readiness.presence.activeApp === undefined ? {} : { activeApp: readiness.presence.activeApp }),
        withinActiveHours: readiness.withinActiveHours,
        environmentBusy: typeof readiness.busy === 'boolean' ? readiness.busy : readiness.busy.busy,
        busyReasons: typeof readiness.busy === 'boolean'
          ? [...(readiness.busyReasons ?? [])]
          : [...readiness.busy.reasons],
        canInterrupt: readiness.allowed,
        gateReason: readiness.reason,
        ...(activeHours === undefined ? {} : { activeHoursLabel: `${formatHour(activeHours.startHour)}–${formatHour(activeHours.endHour)}` }),
        idleOnly: activeHours?.idleOnly ?? false,
      }

    const environments: ProactiveEnvironmentItem[] = (tk?.list() ?? []).map(item => ({
      id: item.id,
      sessionId: item.sessionId,
      environmentId: item.environmentId,
      surface: item.surface,
      startedAt: item.startedAt,
    }))

    const agents = this.collectAgents(actor, asyncTasks, environments)
    const devices = this.collectDevices(agents, environments)
    const deliverables = this.collectDeliverables(actor, asyncTasks, dreamNotes)

    const phase = resolveAmbientPhase({
      digestCount: digests.length,
      highPriorityThoughtCount: thoughts.filter(item => item.effectiveScore >= 0.7).length,
      openBreakerCount: circuitBreakers.filter(item => item.state === 'open').length,
      runningTaskCount: asyncTasks.filter(task => task.state === 'running').length,
      dreaming,
      heartbeating: activeScratchpads.length > 0 || rawTicks.some(tick => tick.state === 'dispatched'),
    })

    return {
      now,
      phase,
      paused,
      presence,
      silentTickCount,
      foldedTicks,
      digests,
      thoughts,
      dreamStatus: {
        dreaming,
        totalCycles: dreamStatus.totalCycles,
        unconsumedNotes: dreamStatus.unconsumedNotes,
        ...(dreamStatus.lastRunAt === undefined ? {} : { lastRunAt: dreamStatus.lastRunAt }),
      },
      dreamNotes,
      ...(icebreaker === undefined ? {} : { icebreaker }),
      asyncTasks,
      environments,
      circuitBreakers,
      agents,
      devices,
      deliverables,
    }
  }

  private collectAgents(
    actor: WorkspaceActor,
    asyncTasks: readonly ProactiveAsyncTaskItem[],
    environments: readonly ProactiveEnvironmentItem[],
  ): ProactiveAgentPresence[] {
    const host = this.optionalHost()
    const residentsService = host.get('residents')
    const envService = host.get('environments')
    const allEnvs = envService?.list?.() ?? []
    const containerEnvs = allEnvs.filter(env => env.provider !== 'host' && env.provider !== 'ssh')
    const sshEnvs = allEnvs.filter(env => env.provider === 'ssh'
      && (env.state ?? env.status) !== 'destroyed' && (env.state ?? env.status) !== 'failed')
    const hasContainerProvider = (envService?.listProviders?.() ?? []).some(
      kind => kind === 'docker' || kind === 'apple-container',
    )
    const resolveResidentContainer = (agentId: string): {
      readonly containerId?: string | undefined
      readonly containerState: ProactiveContainerPowerState
    } => {
      const owned = containerEnvs.find(env => env.owner?.kind === 'resident' && env.owner.id === agentId
        && (env.state ?? env.status) !== 'destroyed' && (env.state ?? env.status) !== 'failed')
      if (owned !== undefined) {
        return { containerId: owned.id, containerState: normalizeContainerPowerState(owned.state ?? owned.status) }
      }
      return { containerState: hasContainerProvider ? 'suspended' : 'unavailable' }
    }
    const resolveExecutionSurface = (
      agentId: string,
      containerState: ProactiveContainerPowerState,
      charterEnv: CharterEnvironmentLike | undefined,
    ): ProactiveDeviceEntry['kind'] => {
      const ownedSsh = sshEnvs.find(env => env.owner?.kind === 'resident' && env.owner.id === agentId)
      if (ownedSsh !== undefined || charterRequestsSsh(charterEnv)) return 'ssh'
      if (charterRequestsHost(charterEnv)) return 'host'
      return containerState !== 'unavailable' ? 'container' : 'host'
    }
    const resolveResidentSession = (agentId: string): {
      readonly residentSessionId?: string | undefined
      readonly lastThreadAt?: number | undefined
    } => {
      try {
        const threads = residentsService?.threads?.(agentId) ?? []
        const primary = threads[0]
        if (primary === undefined) return {}
        const lastThreadAt = primary.lastActiveAt ?? primary.updatedAt
        return {
          residentSessionId: primary.sessionId,
          ...(lastThreadAt === undefined ? {} : { lastThreadAt }),
        }
      } catch (_error: unknown) {
        // Resident thread lookup is optional when the agent is not registered as a resident.
        return {}
      }
    }
    const byId = new Map<string, ProactiveAgentPresence>()
    const groups = this.safeQuery('group', actor)
    const dmChannelFor = (agentId: string): string | undefined => {
      const dm = groups.find(group =>
        group['kind'] === 'dm'
        && Array.isArray(group['members'])
        && group['members'].includes(agentId)
        && group['members'].includes(actor.id))
      return typeof dm?.['id'] === 'string' ? dm['id'] : undefined
    }
    // The Session, container and task facts one agent's row is built from.
    const activityOf = (agentId: string, charterEnv: CharterEnvironmentLike | undefined) => {
      const task = asyncTasks.find(item => item.residentId === agentId)
      const { residentSessionId, lastThreadAt } = resolveResidentSession(agentId)
      const { containerId, containerState } = resolveResidentContainer(agentId)
      const executionSurface = resolveExecutionSurface(agentId, containerState, charterEnv)
      const activeEnv = environments.find(env =>
        (residentSessionId !== undefined && env.sessionId === residentSessionId)
        || (containerId !== undefined && env.environmentId === containerId))
      const activeSessionId = residentSessionId ?? task?.subSessionId
      const browserSessionId = activeEnv?.sessionId ?? residentSessionId ?? task?.subSessionId
      const lastActiveAt = task?.updatedAt ?? lastThreadAt
      const dmChannelId = dmChannelFor(agentId)
      // The row fields both kinds of agent carry.
      const facts = {
        ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
        ...(residentSessionId === undefined ? {} : { residentSessionId }),
        ...(activeSessionId === undefined ? {} : { activeSessionId }),
        ...(dmChannelId === undefined ? {} : { dmChannelId }),
        ...(browserSessionId === undefined ? {} : { browserSessionId }),
        ...(containerId === undefined ? {} : { containerId }),
        containerState,
        executionSurface,
        channels: [],
        running: task?.state === 'running',
      }
      return facts
    }
    for (const person of this.safeQuery('person', actor)) {
      if (person['kind'] !== 'agent' || person['status'] === 'retired') continue
      const id = typeof person['id'] === 'string' ? person['id'] : ''
      if (id === '') continue
      const name = typeof person['name'] === 'string' && person['name'].trim() !== '' ? person['name'] : id
      const residentCharterEnv = residentsService?.get?.(id)?.charter?.environment
      const charterEnv = asCharterEnvironment(person['environment']) ?? residentCharterEnv
      const role = typeof person['role'] === 'string' ? person['role'] : undefined
      const avatar = typeof person['avatar'] === 'string' ? person['avatar'] : undefined
      byId.set(id, {
        id,
        name,
        ...(role === undefined ? {} : { role }),
        ...(avatar === undefined ? {} : { avatar }),
        ...activityOf(id, charterEnv),
      })
    }
    for (const resident of residentsService?.list?.() ?? []) {
      if (resident.state === 'archived' || byId.has(resident.id)
        || resident.charter?.personaPage?.spaceId !== actor.spaceId) continue
      const role = resident.charter.role
      byId.set(resident.id, {
        id: resident.id,
        name: resident.charter.displayName ?? resident.name ?? resident.id,
        ...(role === undefined ? {} : { role }),
        ...activityOf(resident.id, resident.charter.environment),
      })
    }
    return [...byId.values()]
  }

  private refreshSshProfiles(ssh: SshProfilesServiceLike): void {
    if (typeof ssh.listProfiles !== 'function' || this.disposed) return
    if (this.sshProfilesInFlight) {
      this.sshProfilesQueued = true
      return
    }
    try {
      const listed = ssh.listProfiles()
      if (Array.isArray(listed)) {
        this.cachedSshProfiles = listed
        return
      }
      if (typeof (listed as Promise<readonly SshProfileEntryLike[]>).then === 'function') {
        this.sshProfilesInFlight = true
        void (listed as Promise<readonly SshProfileEntryLike[]>).then((resolved) => {
          if (this.disposed) return
          const changed = sshProfilesFingerprint(resolved) !== sshProfilesFingerprint(this.cachedSshProfiles)
          this.cachedSshProfiles = resolved
          if (changed) this.announceAllSpaces()
        }).catch((error: unknown) => {
          if (this.disposed) return
          const hadCached = this.cachedSshProfiles.length > 0
          this.cachedSshProfiles = []
          this.ctx.logger('proactive').warn('Failed to refresh SSH profiles: %o', error)
          if (hadCached) this.announceAllSpaces()
        }).finally(() => {
          this.sshProfilesInFlight = false
          if (this.sshProfilesQueued && !this.disposed) {
            this.sshProfilesQueued = false
            this.refreshSshProfiles(ssh)
          }
        })
      }
    } catch (error: unknown) {
      this.cachedSshProfiles = []
      this.ctx.logger('proactive').warn('Failed to list SSH profiles: %o', error)
    }
  }

  private collectDevices(
    agents: readonly ProactiveAgentPresence[],
    environments: readonly ProactiveEnvironmentItem[],
  ): ProactiveDeviceEntry[] {
    const host = this.optionalHost()
    const ssh = host.get('sshProfiles')
    if (ssh !== undefined) this.refreshSshProfiles(ssh)
    const uniformAccess = (allowed: boolean): Record<string, boolean> => {
      const map: Record<string, boolean> = {}
      for (const agent of agents) map[agent.id] = allowed
      return map
    }
    const localHostName = (() => {
      try {
        return hostname() || 'Local Machine'
      } catch (_error: unknown) {
        // Restricted host environments fall back to a generic local device label.
        return 'Local Machine'
      }
    })()
    const envService = host.get('environments')
    const allEnvs = envService?.list?.() ?? []
    const containerEnvs = allEnvs.filter(env => env.provider !== 'host' && env.provider !== 'ssh')
    const runningContainer = containerEnvs.find(env => (env.state ?? env.status) === 'running')
    const provisioningContainer = containerEnvs.find(env => (env.state ?? env.status) === 'provisioning')
    const hasContainerProvider = (envService?.listProviders?.() ?? []).some(
      kind => kind === 'docker' || kind === 'apple-container',
    )
    const primaryContainer = runningContainer ?? provisioningContainer ?? containerEnvs[0]
    const containerPowerState: ProactiveContainerPowerState = runningContainer !== undefined
      ? 'running'
      : provisioningContainer !== undefined
        ? 'provisioning'
        : primaryContainer !== undefined
          ? normalizeContainerPowerState(primaryContainer.state ?? primaryContainer.status)
          : hasContainerProvider
            ? 'suspended'
            : 'unavailable'
    const containerOnline = containerPowerState === 'running'
      || environments.some(env => containerEnvs.some(rec => rec.id === env.environmentId))
    const devices: ProactiveDeviceEntry[] = [
      {
        id: 'local-host',
        name: localHostName,
        kind: 'host',
        online: true,
        powerState: 'running',
        defaultAllowed: true,
        allowedByAgent: uniformAccess(true),
      },
      {
        id: 'virtual-desktop',
        name: primaryContainer?.name ?? 'Virtual Desktop',
        kind: 'container',
        online: containerOnline,
        powerState: containerPowerState,
        ...(primaryContainer === undefined ? {} : { environmentId: primaryContainer.id }),
        defaultAllowed: true,
        allowedByAgent: uniformAccess(true),
      },
    ]
    const sshAccessByAgent: Record<string, boolean> = {}
    for (const agent of agents) sshAccessByAgent[agent.id] = agent.executionSurface === 'ssh'
    for (const profile of this.cachedSshProfiles) {
      const alias = profile.alias ?? profile.name ?? profile.host ?? profile.id
      if (alias === undefined || alias.trim() === '') continue
      const deviceId = `ssh:${profile.id ?? alias}`
      const detail = profile.host ?? profile.hostname
      const sshOnline = profile.connectionState !== undefined
        ? profile.connectionState === 'connected'
        : profile.connected === true && profile.status !== 'offline'
      const sshPowerState: ProactiveContainerPowerState = profile.connectionState === 'connecting' || profile.connectionState === 'reconnecting'
        ? 'provisioning'
        : sshOnline
          ? 'running'
          : 'suspended'
      devices.push({
        id: deviceId,
        name: alias,
        kind: 'ssh',
        ...(detail === undefined ? {} : { detail }),
        online: sshOnline,
        powerState: sshPowerState,
        defaultAllowed: false,
        allowedByAgent: { ...sshAccessByAgent },
      })
    }
    return devices
  }

  private collectDeliverables(
    actor: WorkspaceActor,
    asyncTasks: readonly ProactiveAsyncTaskItem[],
    dreamNotes: readonly ProactiveDreamNoteItem[],
  ): ProactiveDeliverableEntry[] {
    const items: ProactiveDeliverableEntry[] = []
    const seen = new Set<string>()
    for (const task of asyncTasks) {
      for (const art of task.artifacts) {
        const id = `art:${task.id}:${art.id}`
        if (seen.has(id)) continue
        seen.add(id)
        items.push({
          id,
          agentId: task.residentId,
          title: art.label,
          kind: inferDeliverableKind(art.target || art.label, art.kind),
          target: art.target || art.label,
          updatedAt: task.updatedAt,
        })
      }
    }
    for (const doc of this.safeQuery('doc', actor)) {
      if (doc['trashed'] === true) continue
      const docId = typeof doc['id'] === 'string' ? doc['id'] : ''
      if (docId === '' || seen.has(`doc:${docId}`)) continue
      seen.add(`doc:${docId}`)
      const title = typeof doc['title'] === 'string' && doc['title'].trim() !== '' ? doc['title'] : docId
      const updatedAt = typeof doc['updatedAt'] === 'number' ? doc['updatedAt'] : Date.now()
      const authorId = typeof doc['updatedBy'] === 'string'
        ? doc['updatedBy']
        : typeof doc['createdBy'] === 'string'
          ? doc['createdBy']
          : undefined
      items.push({
        id: `doc:${docId}`,
        ...(authorId === undefined ? {} : { agentId: authorId }),
        title,
        kind: 'page',
        target: `orsus://doc/${encodeURIComponent(docId)}`,
        updatedAt,
      })
    }
    for (const note of dreamNotes.slice(0, 6)) {
      const id = `note:${note.id}`
      if (seen.has(id)) continue
      seen.add(id)
      items.push({
        id,
        title: `${note.topic}.md`,
        kind: 'md',
        target: `dreamer://${note.id}`,
        updatedAt: note.createdAt,
      })
    }
    return items.sort((left, right) => right.updatedAt - left.updatedAt).slice(0, 24)
  }

  private safeQuery(kind: string, actor: WorkspaceActor): readonly Record<string, unknown>[] {
    try {
      const page = this.ctx.workspaceDomain.query(kind, {}, actor)
      return page.items
    } catch (_error: unknown) {
      // Optional kinds not mounted in minimal test hosts return an empty list.
      return []
    }
  }

  /**
   * Build the compact Home-embedded proactive summary when there are held digests, an icebreaker card, eligible
   * thoughts, or running background tasks. Returns `undefined` when nothing actionable is present so empty Home
   * snapshots stay uncluttered.
   * @param actor - workspace member viewing Home.
   * @returns compact proactive summary, or `undefined` when empty.
   */
  summaryForHome(actor: WorkspaceActor): HomeProactiveSummary | undefined {
    if (this.heartbeat() === undefined && this.intervention() === undefined) return undefined
    const snap = this.snapshot(actor)
    const runningTasks = snap.asyncTasks.filter(task => task.state === 'running').length
    if (snap.digests.length === 0 && snap.thoughts.length === 0 && snap.icebreaker === undefined && runningTasks === 0) {
      return undefined
    }
    return {
      phase: snap.phase,
      paused: snap.paused,
      ...(snap.icebreaker === undefined ? {} : { icebreaker: snap.icebreaker }),
      digests: snap.digests.slice(0, 4),
      thoughts: snap.thoughts.slice(0, 4),
      runningTasks,
    }
  }

  private entity(actor: WorkspaceActor): WorkspaceEntity {
    const snap = this.snapshot(actor)
    const stablePrint = JSON.stringify({ ...snap, now: 0 })
    const rev = this.revisions.stamp(actor, stablePrint)
    return { id: EntityId(actor.id), rev, ...snap }
  }

  private patch(actor: WorkspaceActor, value: JsonValue = { id: actor.id }): ApplyOutcome<JsonValue> {
    const { rev } = this.entity(actor)
    return {
      value,
      patches: [{ kind: PROACTIVE_KIND, id: EntityId(actor.id), rev, op: 'put' }],
    }
  }

  /**
   * Announce the `proactive` entity of every active Space member whose status changed, after the current turn.
   */
  announceAllSpaces(): void {
    for (const space of this.ctx.spaceRegistry.listSpaces()) this.announcer.mark(space.id)
  }


  private actions(): (() => void)[] {
    const define = memberActions(this.ctx)
    const sk = this.ctx.workspaceDomain.schemaKit
    const pausedInput = sk.object({ paused: sk.boolean() })
    const presenceInput = sk.object({
      state: sk.enum(['active', 'idle', 'away', 'focus', 'dnd', 'busy', 'unknown'] as const),
      idleSeconds: sk.optional(sk.number({ min: 0 })),
      windowVisible: sk.optional(sk.boolean()),
      windowFocused: sk.optional(sk.boolean()),
      typing: sk.optional(sk.boolean()),
      fullscreen: sk.optional(sk.boolean()),
      activeApp: sk.optional(sk.string({ max: 200 })),
      source: sk.optional(sk.enum(['browser', 'electron-power-monitor', 'manual', 'os'] as const)),
    })
    const ensureSessionInput = sk.object({
      agentId: sk.string({ trim: true, min: 1, max: 200 }),
      startContainer: sk.optional(sk.boolean()),
    })
    const idInput = sk.object({ id: sk.string({ trim: true, min: 1, max: 200 }) })
    const taskReasonInput = sk.object({
      id: sk.string({ trim: true, min: 1, max: 200 }),
      reason: sk.optional(sk.string({ trim: true, max: 300 })),
    })
    const dreamInput = sk.object({
      topic: sk.optional(sk.string({ trim: true, max: 120 })),
    })
    const icebreakerInput = sk.object({
      force: sk.optional(sk.boolean()),
    })
    const breakerInput = sk.object({
      key: sk.string({ trim: true, min: 1, max: 200 }),
    })

    return [
      define('setProactivePaused', 'Pause or resume proactive background ticks.', PROACTIVE_KIND, pausedInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: input.paused ? 'proactive.paused' : 'proactive.resumed' },
        apply: () => Promise.resolve().then(() => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          if (input.paused) hb.pauseProactive()
          else hb.resumeProactive()
          return this.patch(actor, { paused: hb.isProactivePaused() })
        }),
      })),
      define('reportPresence', 'Report live browser or desktop presence telemetry to the interrupt gate.', PROACTIVE_KIND, presenceInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.presence-updated' },
        // A ping describes the caller's own window: no activity row, and a read-only member may send it.
        silent: true,
        apply: () => Promise.resolve().then(() => {
          const iv = this.intervention()
          if (iv === undefined) return this.patch(actor, { recorded: false })
          const snap = iv.reportPresence({
            human: actor.id,
            state: normalizePresenceStateForGate(input.state),
            ...(input.idleSeconds === undefined ? {} : { idleSeconds: input.idleSeconds }),
            ...(input.windowVisible === undefined ? {} : { windowVisible: input.windowVisible }),
            ...(input.windowFocused === undefined ? {} : { windowFocused: input.windowFocused }),
            ...(input.typing === undefined ? {} : { typing: input.typing }),
            ...(input.fullscreen === undefined ? {} : { fullscreen: input.fullscreen }),
            ...(input.activeApp === undefined ? {} : { activeApp: input.activeApp }),
            ...(input.source === undefined ? {} : { source: normalizePresenceSourceForGate(input.source) }),
          })
          return this.patch(actor, { state: snap.state, idleSeconds: snap.idleSeconds })
        }),
      })),
      define('promoteDigest', 'Promote a held proactive digest item into an immediate inbox alert.', PROACTIVE_KIND, idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.digest-promoted' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          const record = await iv.promoteDigest(input.id)
          return this.patch(actor, { id: record.id, outcome: record.outcome })
        },
      })),
      define('dismissDigest', 'Dismiss a held proactive digest item.', PROACTIVE_KIND, idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.digest-dismissed' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          const record = await iv.dismissDigest(input.id)
          return this.patch(actor, { id: record.id, outcome: record.outcome })
        },
      })),
      define('promoteThought', 'Promote an Inner Thoughts reservoir observation into a notification.', PROACTIVE_KIND, idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.thought-promoted' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          await iv.promoteThought(input.id, actor.id)
          return this.patch(actor, { id: input.id })
        },
      })),
      define('dismissThought', 'Dismiss an Inner Thoughts reservoir observation.', PROACTIVE_KIND, idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.thought-dismissed' },
        apply: () => Promise.resolve().then(() => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          const dismissed = iv.dismissThought(input.id)
          if (!dismissed) throw invalid('proactive.not-found')
          return this.patch(actor, { id: input.id, dismissed })
        }),
      })),
      define('pauseAsyncTask', 'Pause a running isolated background task at its latest checkpoint.', PROACTIVE_KIND, taskReasonInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.task-paused' },
        apply: () => Promise.resolve().then(() => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const task = hb.pauseTask(input.id, input.reason)
          return this.patch(actor, { id: task.id, state: task.state, revision: task.revision })
        }),
      })),
      define('resumeAsyncTask', 'Resume a paused isolated background task from its latest checkpoint.', PROACTIVE_KIND, idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.task-resumed' },
        apply: () => Promise.resolve().then(() => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const task = hb.resumeTask(input.id)
          return this.patch(actor, { id: task.id, state: task.state, revision: task.revision })
        }),
      })),
      define('cancelAsyncTask', 'Cancel an isolated background task cleanly.', PROACTIVE_KIND, taskReasonInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.task-cancelled' },
        apply: () => Promise.resolve().then(() => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const task = hb.cancelTask(input.id, input.reason)
          return this.patch(actor, { id: task.id, state: task.state })
        }),
      })),
      define('runDreamCycle', 'Run one read-only background Dreamer exploration cycle.', PROACTIVE_KIND, dreamInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.dream-ran' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const note = await hb.runDreamCycle(input.topic === undefined ? undefined : { topic: input.topic })
          return this.patch(actor, note === undefined ? { noteId: null } : { noteId: note.id, revision: note.revision })
        },
      })),
      define('synthesizeIcebreaker', 'Synthesize Dreamer notes and reservoir thoughts into a concise check-in card.', PROACTIVE_KIND, icebreakerInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.icebreaker-ready' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const iv = this.intervention()
          const thoughts = (iv?.listThoughts({ human: actor.id, limit: 6 }) ?? []).map(item => ({
            id: item.id,
            summary: item.summary,
            salience: item.effectiveScore,
          }))
          const force = input.force === true
          const card = await hb.synthesizeIcebreaker({
            thoughts,
            isOpportuneMoment: () => force || (iv?.canInterruptNow(actor.id).allowed ?? true),
          })
          return this.patch(actor, card === undefined ? { cardId: null } : { cardId: card.id, title: card.title })
        },
      })),
      define('resetCircuitBreaker', 'Manually reset an open or degraded proactive circuit breaker.', PROACTIVE_KIND, breakerInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.breaker-reset' },
        apply: () => Promise.resolve().then(() => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const snap = hb.resetCircuitBreaker(input.key)
          return this.patch(actor, { key: snap.key, state: snap.state })
        }),
      })),
      define('ensureAgentSession', 'Ensure the resident agent has an active container-bound thread and wake its container if sleeping.', PROACTIVE_KIND, ensureSessionInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.agent-session-ready' },
        apply: async () => {
          const host = this.optionalHost()
          const residents = host.get('residents')
          const envService = host.get('environments')
          const assertAccess = (): void => {
            if (!servesMember(this.ctx, actor)) throw invalid('home.not-a-member')
            const resident = residents?.get?.(input.agentId) ?? residents?.list?.().find(item => item.id === input.agentId)
            const personaPage = resident?.charter?.personaPage
            if (resident === undefined || resident.state === 'archived' || personaPage?.spaceId !== actor.spaceId) {
              throw invalid('home.assignee-unknown')
            }
            if (personaPage.pageId !== undefined) {
              try {
                this.ctx.spaceRegistry.assertPageAction(personaPage.pageId, actor.id, 'read')
              } catch (error: unknown) {
                if (error instanceof SpaceStateError) throw invalid('home.assignee-unknown')
                throw error
              }
            }
          }
          assertAccess()
          if (residents?.openThread === undefined) throw invalid('proactive.unavailable')
          const agent = await residents.openThread(input.agentId, 'main')
          assertAccess()
          if (input.startContainer !== false && envService !== undefined && typeof envService.list === 'function') {
            const bindings = host.get('environmentBindings')
            if (bindings?.current(agent)?.degradedReason !== undefined) {
              const outcome = await bindings.upgradeDegraded(agent)
              assertAccess()
              if (outcome === 'still-degraded' || bindings.current(agent)?.degradedReason !== undefined) {
                throw invalid('proactive.container-unavailable')
              }
            }
            const binding = bindings?.current(agent)
            const boundToContainer = binding !== undefined && binding.data.provider !== 'host' && binding.data.provider !== 'ssh'
            const owned = binding !== undefined && !boundToContainer ? undefined : envService.list().find(env =>
              env.provider !== 'host'
              && env.provider !== 'ssh'
              && (binding === undefined
                ? env.owner?.kind === 'resident' && env.owner.id === input.agentId
                  && (env.state ?? env.status) !== 'destroyed' && (env.state ?? env.status) !== 'failed'
                : env.id === binding.data.environmentId && env.owner?.kind === binding.data.owner.kind
                  && env.owner.id === binding.data.owner.id
                  && (env.owner.kind !== 'resident' || env.owner.id === input.agentId)))
            if (boundToContainer && owned === undefined) throw invalid('proactive.container-unavailable')
            if (owned !== undefined && (owned.state ?? owned.status) !== 'running') {
              if (envService.startEnv === undefined) throw invalid('proactive.container-unavailable')
              await envService.startEnv(owned.id)
              assertAccess()
            }
          }
          return this.patch(actor, {
            agentId: input.agentId,
            sessionId: agent.id,
          })
        },
      })),
    ]
  }
}
