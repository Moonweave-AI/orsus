/**
 * Host read and control controller for the `proactive` workspace kind (`ctx.proactive`). Composes real-time ambient
 * state from soft-wired `ctx.heartbeat`, `ctx.intervention`, and `ctx.environmentTakeover` services without requiring
 * hard cross-plugin couplings in isolated deployments.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/domain
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-space'
import {
  EntityId, WorkspaceActionInvalid, type ActionDefinition, type ActionPlan, type ApplyOutcome, type EntityFilter,
  type EntityPage, type EntitySummary, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  PROACTIVE_KIND, type AmbientPhase, type HomeProactiveSummary, type ProactiveAsyncTaskItem,
  type ProactiveCircuitBreakerItem, type ProactiveDigestItem, type ProactiveDreamNoteItem,
  type ProactiveEnvironmentItem, type ProactiveFoldedTick, type ProactiveIcebreakerItem,
  type ProactivePresenceSummary, type ProactiveSnapshot, type ProactiveThoughtItem,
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
  readonly state: 'active' | 'idle' | 'away' | 'busy' | 'unknown'
  readonly idleSeconds: number
  readonly windowVisible: boolean
  readonly windowFocused: boolean
  readonly typing: boolean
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
  readonly busy: { readonly busy: boolean; readonly reasons: readonly string[] }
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
    readonly state: 'active' | 'idle' | 'away' | 'busy' | 'unknown'
    readonly idleSeconds?: number | undefined
    readonly windowVisible?: boolean | undefined
    readonly windowFocused?: boolean | undefined
    readonly typing?: boolean | undefined
    readonly activeApp?: string | undefined
    readonly source?: 'browser' | 'electron-power-monitor' | 'manual' | 'os' | undefined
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

interface OptionalProactiveHostContext {
  get(name: 'heartbeat'): HeartbeatServiceLike | undefined
  get(name: 'intervention'): InterventionServiceLike | undefined
  get(name: 'environmentTakeover'): EnvironmentTakeoverLike | undefined
  inject(deps: readonly string[], callback: (scope: OptionalProactiveHostContext & Context) => void): void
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

class ProactiveRevisions {
  private readonly seen = new Map<string, { readonly rev: number; readonly print: string }>()

  stamp(key: string, print: string): number {
    const known = this.seen.get(key)
    if (known?.print === print) return known.rev
    const rev = Math.max(Date.now(), (known?.rev ?? 0) + 1)
    this.seen.set(key, { rev, print })
    return rev
  }
}

/**
 * Host read/control controller for the `proactive` workspace kind (`ctx.proactive`).
 */
export class ProactiveDomain {
  static readonly inject = [...proactiveDomainInject]
  private readonly revisions = new ProactiveRevisions()

  /**
   * @param ctx - Host context with `spaceRegistry` and `workspaceDomain`.
   */
  constructor(private readonly ctx: Context) {
    ctx.effect(() => this.register(), 'proactive: workspace kind')
  }

  private optionalHost(): OptionalProactiveHostContext {
    return this.ctx as OptionalProactiveHostContext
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
    const disposers: (() => void)[] = [
      this.ctx.workspaceDomain.registerKind(PROACTIVE_KIND, {
        descriptor: {
          summary: 'Per-member proactive ambient status, folded heartbeat ticks, held digests, thoughts, Dreamer notes, and async tasks.',
          searchableFields: ['phase'],
          summarize: summarizeProactive,
        },
        list: (_filter: EntityFilter, actor) => this.list(actor),
        get: (id, actor) => this.read(id, actor),
      }),
      ...this.actions(),
      this.ctx.provide('proactive', this),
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
      for (const dispose of disposers.toReversed()) dispose()
    }
  }

  private serves(actor: WorkspaceActor): boolean {
    return actor.kind === 'human'
      && this.ctx.spaceRegistry.listMembers(actor.spaceId).some(row => row.principalId === actor.id && row.status === 'active')
  }

  private list(actor: WorkspaceActor): EntityPage {
    return { items: this.serves(actor) ? [this.entity(actor)] : [], nextCursor: null }
  }

  private read(id: string, actor: WorkspaceActor): WorkspaceEntity | undefined {
    return id === actor.id && this.serves(actor) ? this.entity(actor) : undefined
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
        withinActiveHours: readiness.withinActiveHours,
        environmentBusy: readiness.busy.busy,
        busyReasons: [...readiness.busy.reasons],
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
    const rev = this.revisions.stamp(actor.id, stablePrint)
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
   * Broadcast updated `proactive` entity patches across every active Space member.
   */
  announceAllSpaces(): void {
    const spaces = this.ctx.spaceRegistry.listSpaces()
    for (const space of spaces) {
      const members = this.ctx.spaceRegistry.listMembers(space.id).filter(row => row.status === 'active')
      const patches = members.map((row) => {
        const actor: WorkspaceActor = { kind: 'human', id: row.principalId, spaceId: space.id }
        const { rev } = this.entity(actor)
        return { kind: PROACTIVE_KIND, id: EntityId(row.principalId), rev, op: 'put' as const }
      })
      if (patches.length > 0) this.ctx.workspaceDomain.announce(space.id, patches)
    }
  }

  private define<I, R>(
    name: string,
    summary: string,
    input: ActionDefinition<I, R>['input'],
    plan: (input: I, actor: WorkspaceActor) => ActionPlan<R>,
  ): () => void {
    return this.ctx.workspaceDomain.registerAction(name, {
      authority: 'routine',
      area: 'home',
      kind: PROACTIVE_KIND,
      summary,
      input,
      plan: (value, actor) => {
        if (!this.serves(actor)) throw invalid('home.not-a-member')
        return plan(value, actor)
      },
    })
  }

  private actions(): (() => void)[] {
    const sk = this.ctx.workspaceDomain.schemaKit
    const pausedInput = sk.object({ paused: sk.boolean() })
    const presenceInput = sk.object({
      state: sk.enum(['active', 'idle', 'away', 'busy', 'unknown'] as const),
      idleSeconds: sk.optional(sk.number({ min: 0 })),
      windowVisible: sk.optional(sk.boolean()),
      windowFocused: sk.optional(sk.boolean()),
      typing: sk.optional(sk.boolean()),
      activeApp: sk.optional(sk.string({ max: 200 })),
      source: sk.optional(sk.enum(['browser', 'electron-power-monitor', 'manual', 'os'] as const)),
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
      this.define('setProactivePaused', 'Pause or resume proactive background ticks.', pausedInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: input.paused ? 'proactive.paused' : 'proactive.resumed' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          if (input.paused) hb.pauseProactive()
          else hb.resumeProactive()
          return this.patch(actor, { paused: hb.isProactivePaused() })
        },
      })),
      this.define('reportPresence', 'Report live browser or desktop presence telemetry to the interrupt gate.', presenceInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.presence-updated' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) return this.patch(actor, { recorded: false })
          const snap = iv.reportPresence({
            human: actor.id,
            state: input.state,
            ...(input.idleSeconds === undefined ? {} : { idleSeconds: input.idleSeconds }),
            ...(input.windowVisible === undefined ? {} : { windowVisible: input.windowVisible }),
            ...(input.windowFocused === undefined ? {} : { windowFocused: input.windowFocused }),
            ...(input.typing === undefined ? {} : { typing: input.typing }),
            ...(input.activeApp === undefined ? {} : { activeApp: input.activeApp }),
            ...(input.source === undefined ? {} : { source: input.source }),
          })
          return this.patch(actor, { state: snap.state, idleSeconds: snap.idleSeconds })
        },
      })),
      this.define('promoteDigest', 'Promote a held proactive digest item into an immediate inbox alert.', idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.digest-promoted' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          const record = await iv.promoteDigest(input.id)
          return this.patch(actor, { id: record.id, outcome: record.outcome })
        },
      })),
      this.define('dismissDigest', 'Dismiss a held proactive digest item.', idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.digest-dismissed' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          const record = await iv.dismissDigest(input.id)
          return this.patch(actor, { id: record.id, outcome: record.outcome })
        },
      })),
      this.define('promoteThought', 'Promote an Inner Thoughts reservoir observation into a notification.', idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.thought-promoted' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          await iv.promoteThought(input.id, actor.id)
          return this.patch(actor, { id: input.id })
        },
      })),
      this.define('dismissThought', 'Dismiss an Inner Thoughts reservoir observation.', idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.thought-dismissed' },
        apply: async () => {
          const iv = this.intervention()
          if (iv === undefined) throw invalid('proactive.unavailable')
          const dismissed = iv.dismissThought(input.id)
          if (!dismissed) throw invalid('proactive.not-found')
          return this.patch(actor, { id: input.id, dismissed })
        },
      })),
      this.define('pauseAsyncTask', 'Pause a running isolated background task at its latest checkpoint.', taskReasonInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.task-paused' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const task = hb.pauseTask(input.id, input.reason)
          return this.patch(actor, { id: task.id, state: task.state, revision: task.revision })
        },
      })),
      this.define('resumeAsyncTask', 'Resume a paused isolated background task from its latest checkpoint.', idInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.task-resumed' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const task = hb.resumeTask(input.id)
          return this.patch(actor, { id: task.id, state: task.state, revision: task.revision })
        },
      })),
      this.define('cancelAsyncTask', 'Cancel an isolated background task cleanly.', taskReasonInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(input.id) },
        text: { key: 'proactive.task-cancelled' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const task = hb.cancelTask(input.id, input.reason)
          return this.patch(actor, { id: task.id, state: task.state })
        },
      })),
      this.define('runDreamCycle', 'Run one read-only background Dreamer exploration cycle.', dreamInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.dream-ran' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const note = await hb.runDreamCycle(input.topic === undefined ? undefined : { topic: input.topic })
          return this.patch(actor, note === undefined ? { noteId: null } : { noteId: note.id, revision: note.revision })
        },
      })),
      this.define('synthesizeIcebreaker', 'Synthesize Dreamer notes and reservoir thoughts into a concise check-in card.', icebreakerInput, (input, actor) => ({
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
      this.define('resetCircuitBreaker', 'Manually reset an open or degraded proactive circuit breaker.', breakerInput, (input, actor) => ({
        target: { kind: PROACTIVE_KIND, id: EntityId(actor.id) },
        text: { key: 'proactive.breaker-reset' },
        apply: async () => {
          const hb = this.heartbeat()
          if (hb === undefined) throw invalid('proactive.unavailable')
          const snap = hb.resetCircuitBreaker(input.key)
          return this.patch(actor, { key: snap.key, state: snap.state })
        },
      })),
    ]
  }
}
