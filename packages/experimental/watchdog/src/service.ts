/**
 * Host-side watchdog service: observation queries, restricted control operations,
 * and durable incidents.
 * @module @moonweaveai/cantilune-experimental-watchdog/service
 */

import { randomUUID } from 'node:crypto'
import { symbols, type Context } from '@moonweaveai/cordis'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type {} from '@moonweaveai/cantilune-agent'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-duty'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type { EgressAuditEvent } from '@moonweaveai/cantilune-experimental-environment-egress'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-session-query'
import { SessionId, type Session, type SessionSeq } from '@moonweaveai/cantilune-session'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { residentBindingForSession } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId, type PrincipalId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { watchdogDomainSpec } from './schema.ts'
import { WatchdogAlertUnavailable, WatchdogAuditFailed, WatchdogClosed, WatchdogEnvironmentControlUnavailable } from './errors.ts'
import { EnvironmentActivity } from './environment-activity.ts'
import { TurnTracker } from './tracker.ts'
import {
  WATCHDOG_LEDGER_LIMIT,
  WatchdogIncidentId,
  type ActiveTurnInfo,
  type BudgetRatesParams,
  type CancelTurnParams,
  type ControlAck,
  type DutyLedgerObservation,
  type DutyLedgerParams,
  type EnvironmentSamplesParams,
  type SuspendEnvironmentParams,
  type WatchdogEnvironmentSample,
  type EnforcementAck,
  type RecordedAck,
  type EnforceFreezeThreadParams,
  type EnforceLowerAutonomyParams,
  type WatchdogHeartbeat,
  type WatchdogEnforcementMethod,
  type FreezeThreadParams,
  type LowerAutonomyParams,
  type NotifyParams,
  type PauseAdmissionsParams,
  type ResidentSpendRate,
  type WatchdogHostService,
  type WatchdogIncident,
  type WatchdogTurnId,
} from './types.ts'

const MINUTE_MS = 60_000

/** Inbox source name and author of every watchdog alert. */
const ALERT_SOURCE = 'watchdog'

/** Longest delivery failure text kept on an incident. */
const MAX_ERROR_CHARS = 500

/** Whether `error` is a typed owner refusal with this stable code, as opposed to an unexpected failure. */
function refusedWith(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

/** Which egress audit actions are requests of the environment, as opposed to policy and taint bookkeeping. */
const EGRESS_TRAFFIC: Readonly<Record<EgressAuditEvent['action'], boolean>> = {
  'http-forward': true,
  'tls-sni': true,
  'http-connect': true,
  'http-proxy': true,
  'dns-resolve': true,
  'git-credential': true,
  'policy-update': false,
  'taint-change': false,
  'tunnel-revoke': false,
}

/** Stable code of an owner failure, or `unknown` for anything else; messages can carry Host paths. */
function errorCodeOf(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown'
}

/** Dependencies for constructing {@link WatchdogHostServiceImpl}. */
export interface WatchdogHostServiceOptions {
  /** Clock source for timestamps. */
  readonly clock: Clock
  /** Names of tools counted as external sends. */
  readonly externalSendTools: readonly string[]
  /** Principals that receive Host-wide alerts once the resident directory confirms them as humans. */
  readonly operators?: readonly string[] | undefined
  /** Longest hold reason stored on a suspended environment, in characters, counted after redaction; absent means the audit text limit. */
  readonly holdReasonMaxChars?: number | undefined
}

/** Implementation of the watchdog host service. */
export class WatchdogHostServiceImpl implements WatchdogHostService {
  private readonly tracker: TurnTracker
  private readonly activity = new EnvironmentActivity()
  /** Environments whose instance the last sample found not running; one outage counts one exit. */
  private readonly instanceDown = new Set<EnvironmentId>()
  private readonly deliveries = new Map<WatchdogIncidentId, Promise<void>>()
  /** Residents already reported per Session, so one Session raises one archived-identity incident per resident. */
  private readonly archivedReported = new Map<SessionId, Set<ResidentId>>()
  private closed = false

  /**
   * Subscribes to Session events for the lifetime of `ctx`.
   * @param ctx - Host context.
   * @param domain - opened watchdog storage domain.
   * @param options - clock and observation settings.
   */
  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof watchdogDomainSpec>,
    private readonly options: WatchdogHostServiceOptions,
  ) {
    this.tracker = new TurnTracker(new Set(options.externalSendTools))
    ctx.on('session/event', (session, event) => {
      this.tracker.observe(session, event)
      if (event.type === 'tool/call') void this.recordArchivedIdentity(session, event.data.name)
    })
    ctx.on('session/disposed', (session) => {
      this.tracker.forget(session)
      this.archivedReported.delete(session.id)
    })
    ctx.on('environment/lifecycle', (event) => {
      if (event.kind === 'destroyed') {
        this.activity.forget(event.environmentId)
        this.instanceDown.delete(event.environmentId)
      }
    })
    ctx.on('egress/audit', (event) => {
      if (EGRESS_TRAFFIC[event.action]) this.activity.recordEgress(event.environmentId, event.timestamp, event.decision === 'deny')
    })
    ctx.on('autonomy/untrusted-send-drafted', (residentId, sessionId, toolName) => {
      void this.recordGoalHijack(residentId, sessionId, toolName)
    })
    ctx.on('autonomy/archived-resident-tool-attempt', (residentId, sessionId, toolName) => {
      void this.recordArchivedIdentityFor(residentId, sessionId, toolName)
    })
  }

  /** Close mutation admission and drain incident writes and delivery before storage closes. */
  async dispose(): Promise<void> {
    this.closed = true
    await Promise.all(this.deliveries.values())
  }

  /**
   * Record a goal-hijack incident for an external send that Autonomy drafted from an untrusted turn.
   * Evidence names the tool, class, and Session, never the arguments.
   * @param residentId - resident that attempted the send.
   * @param sessionId - calling Session id.
   * @param toolName - the drafted tool.
   */
  private async recordGoalHijack(residentId: ResidentId, sessionId: string, toolName: string): Promise<void> {
    try {
      await this.notify({
        item: {
          title: 'Untrusted input attempted an external send',
          body: `Resident ${residentId} tried '${toolName}' after untrusted input; it was held as an inbox draft.`,
          kind: 'alert',
          rule: 'goal-hijack-detected',
          action: 'notify',
          target: residentId,
          residentId,
          evidence: { toolName, actionClass: 'external-send', session: sessionId, violation: 'untrusted-external-send' },
        },
      })
    } catch (error) {
      this.ctx.logger.warn('Watchdog could not record a goal-hijack incident.', { session: sessionId, error })
    }
  }

  /**
   * Record an incident when a Session acts under a resident that is archived. The resident is the one bound to the
   * Session or its nearest bound ancestor. Evidence names the tool, resident, and Session, never the arguments.
   * Without the resident registry or the binding service nothing can be judged, so nothing is recorded.
   * @param session - the Session that requested a tool call.
   * @param toolName - the requested tool.
   */
  private async recordArchivedIdentity(session: Session, toolName: string): Promise<void> {
    const bindings = this.ctx.get('residentBindings')
    const residents = this.ctx.get('residents')
    if (bindings === undefined || residents === undefined) return
    let residentId: ResidentId | undefined
    try {
      residentId = residentBindingForSession(bindings, session, id => this.ctx.sessions.get(id))?.residentId
    } catch (error) {
      // An unreadable ancestor chain cannot show whose identity the Session uses; other Sessions are unaffected.
      this.ctx.logger.warn('Watchdog could not resolve the resident of a Session.', { session: session.id, error })
      return
    }
    if (residentId === undefined || residents.get(residentId)?.state !== 'archived') return
    await this.recordArchivedIdentityFor(residentId, session.id, toolName)
  }

  private async recordArchivedIdentityFor(residentId: ResidentId, sessionId: SessionId, toolName: string): Promise<void> {
    const reported = this.archivedReported.get(sessionId) ?? new Set<ResidentId>()
    if (reported.has(residentId)) return
    reported.add(residentId)
    this.archivedReported.set(sessionId, reported)
    try {
      await this.notify({
        item: {
          incidentId: WatchdogIncidentId(`archived-identity:${sessionId}:${residentId}`),
          title: 'A Session acted under an archived resident',
          body: `Session ${sessionId} requested '${toolName}' as archived resident ${residentId}.`,
          kind: 'alert',
          rule: 'archived-identity-acted',
          action: 'notify',
          target: residentId,
          residentId,
          evidence: { toolName, session: sessionId, violation: 'archived-identity-acted' },
        },
      })
    } catch (error) {
      reported.delete(residentId)
      if (reported.size === 0) this.archivedReported.delete(sessionId)
      this.ctx.logger.warn('Watchdog could not record an archived-identity incident.', { session: sessionId, error })
    }
  }

  /** @returns liveness and the Host clock. */
  heartbeat(): Promise<WatchdogHeartbeat> {
    return Promise.resolve({ alive: true, timestamp: this.now() })
  }

  /** @returns the additive owner-confirmed operations this Host supports. */
  queryCapabilities(): Promise<readonly WatchdogEnforcementMethod[]> {
    const methods: WatchdogEnforcementMethod[] = []
    if (this.ctx.get('residentControls') !== undefined) methods.push('enforceFreezeThread')
    if (this.ctx.get('autonomyCaps') !== undefined) methods.push('enforceLowerAutonomy')
    methods.push('deliverNotification')
    if (this.ctx.get('environments') !== undefined) {
      methods.push('queryEnvironments')
      if (this.ctx.get('humanInbox')?.auditStream !== undefined) methods.push('suspendEnvironment')
    }
    return Promise.resolve(methods)
  }

  /**
   * Read metered state of the running environments.
   * @param params - counting window.
   * @returns one sample per running environment; an environment whose provider cannot report is logged and omitted.
   */
  async queryEnvironments(params: EnvironmentSamplesParams): Promise<readonly WatchdogEnvironmentSample[]> {
    const environments = this.ctx.get('environments')
    if (environments === undefined) return []
    const now = this.now()
    const samples: WatchdogEnvironmentSample[] = []
    for (const record of environments.list({ state: 'running' })) {
      try {
        const stats = await environments.stats(record.id)
        this.observeExit(record.id, stats.running, now)
        samples.push({
          environmentId: record.id,
          ownerKind: record.owner.kind,
          cpuSeconds: stats.cpuSeconds,
          diskMiB: stats.diskMiB ?? null,
          ...this.activity.counts(record.id, now, params.windowMinutes),
        })
      } catch (error) {
        this.ctx.logger.warn('Watchdog could not read the stats of an environment.', { environment: record.id, error })
      }
    }
    return samples
  }

  /** Count an exit once per outage: a running environment whose instance is not running. */
  private observeExit(id: EnvironmentId, running: boolean, now: number): void {
    if (running) {
      this.instanceDown.delete(id)
    } else if (!this.instanceDown.has(id)) {
      this.instanceDown.add(id)
      this.activity.recordExit(id, now)
    }
  }

  /**
   * Suspend one running environment and hold it suspended until a human releases it, so the owner's next tool
   * call cannot resume it. The request is stored in the audit stream first; a failed append leaves the
   * environment running. The outcome is stored after the suspension.
   * @param params - environment, rule, and reason.
   * @returns `recorded` once the request is stored; `enforced` once the environment is suspended and held.
   * @throws WatchdogEnvironmentControlUnavailable when the environment service or the audit stream is missing.
   * @throws WatchdogAuditFailed when the request could not be stored.
   */
  async suspendEnvironment(params: SuspendEnvironmentParams): Promise<EnforcementAck> {
    if (this.closed) throw new WatchdogClosed()
    const environments = this.ctx.get('environments')
    if (environments === undefined) throw new WatchdogEnvironmentControlUnavailable('environments')
    const stream = this.ctx.get('humanInbox')?.auditStream
    if (stream === undefined) throw new WatchdogEnvironmentControlUnavailable('audit-stream')
    const id = environments.list({ state: 'running' }).find(record => record.id === params.environmentId)?.id
    if (id === undefined) return { recorded: false, enforced: false }
    const record = (phase: 'requested' | 'suspended' | 'failed', summary: string, extra: Record<string, string> = {}) => stream.append({
      kind: 'environment-control',
      actor: { kind: 'system', source: ALERT_SOURCE },
      subject: id,
      summary,
      detail: { operation: 'suspend', requestedBy: ALERT_SOURCE, reason: params.reason, rule: params.rule, phase, ...extra },
    }, { redact: true })
    let reason: string
    try {
      const stored = await record('requested', `watchdog asked to suspend the environment (${params.rule})`)
      // The audit stream already removed credential values and Host paths; the hold stores that redacted text.
      reason = String(stored.detail['reason']).slice(0, this.options.holdReasonMaxChars)
    } catch (error) {
      throw new WatchdogAuditFailed('suspend the environment', { cause: error })
    }
    try {
      await environments.suspend(id, { force: true, hold: { by: ALERT_SOURCE, reason } })
    } catch (error) {
      await this.recordOutcome(record('failed', 'the environment suspension failed', { errorCode: errorCodeOf(error) }), id)
      return { recorded: true, enforced: false }
    }
    if (environments.get(id)?.hold === undefined) {
      await this.recordOutcome(record('failed', 'the environment was suspended without the hold being stored', { errorCode: 'HOLD_NOT_STORED' }), id)
      return { recorded: true, enforced: false }
    }
    await this.recordOutcome(record('suspended', 'the environment was suspended and is held until a human releases it'), id)
    return { recorded: true, enforced: true }
  }

  /** Store an outcome record; a failure is logged because the request record already stands. */
  private async recordOutcome(pending: Promise<unknown>, environmentId: EnvironmentId): Promise<void> {
    try {
      await pending
    } catch (error) {
      this.ctx.logger.warn('Watchdog could not store the outcome of an environment suspension.', { environment: environmentId, error })
    }
  }

  /** @returns turns in progress with last-event times and tool-call digests; a Session that cannot be observed is logged and omitted. */
  async queryActiveTurns(): Promise<readonly ActiveTurnInfo[]> {
    const observed: ActiveTurnInfo[] = []
    for (const turn of this.tracker.snapshot(this.now())) {
      const { session, turnId, lastEventSeq } = turn
      if (!this.isCurrentTurn(session, turnId, lastEventSeq)) continue
      try {
        using cut = await this.ctx.sessionQuery.observeSession(session.id, { projectionMode: 'none' })
        if (cut.source !== 'live' || cut.cursor !== lastEventSeq || !this.isCurrentTurn(session, turnId, lastEventSeq)) continue
        const binding = await this.residentForTurn(session)
        if (!this.isCurrentTurn(session, turnId, lastEventSeq)) continue
        observed.push({
          sessionId: session.id,
          turnId,
          turn: turn.turn,
          lastEventSeq,
          lastEventTime: turn.lastEventTime,
          recentToolCalls: turn.recentToolCalls,
          externalSendCount: turn.externalSendCount,
          ...binding,
        })
      } catch (error) {
        if (!this.isCurrentTurn(session, turnId, lastEventSeq)) continue
        this.ctx.logger.warn('Watchdog could not observe a Session; other Sessions are still reported.', { session: session.id, error })
      }
    }
    return observed
  }

  /**
   * Read a redacted window of one resident's Duty ledger.
   * @param params - resident, lookback, and result limit.
   * @returns matching records or null when Duty is unavailable.
   */
  async queryDutyLedger(params: DutyLedgerParams): Promise<DutyLedgerObservation | null> {
    const duties = this.ctx.get('duties')
    if (duties === undefined) return null
    const records = await duties.ledger(params.residentId, this.ledgerRange(params.windowMinutes, params.limit))
    return {
      records: records.slice(0, params.limit).map(record => ({
        occurredAt: record.occurredAt,
        outcome: record.decision.decision,
        costUsd: record.cost ?? null,
      })),
      truncated: records.length > params.limit,
    }
  }

  /**
   * Compare the fees Duty recorded for each resident's turns in the window with its daily cost budget.
   * @param params - window length.
   * @returns one entry per resident with a daily cost budget; empty without the resident or duty services.
   */
  async queryBudgetRates(params: BudgetRatesParams): Promise<readonly ResidentSpendRate[]> {
    const residents = this.ctx.get('residents')
    const duties = this.ctx.get('duties')
    if (residents === undefined || duties === undefined) return []
    const { since } = this.ledgerRange(params.windowMinutes, WATCHDOG_LEDGER_LIMIT)
    const rates: ResidentSpendRate[] = []
    for (const resident of residents.list()) {
      const dailyBudget = resident.charter.budget.dailyCostLimitUsd
      if (dailyBudget === undefined) continue
      const turns = await duties.usageSince(resident.id, since)
      let subtotal: number | null = turns.length === 0 ? 0 : null
      let unmeasuredRecords = 0
      for (const turn of turns) {
        if (turn.costUsd === undefined) unmeasuredRecords++
        else subtotal = (subtotal ?? 0) + turn.costUsd
      }
      rates.push({
        residentId: resident.id,
        spendInWindow: subtotal,
        unmeasuredRecords,
        truncated: false,
        dailyBudget,
      })
    }
    return rates
  }

  /**
   * Cancel the running turn of a live Session, keeping its inbox.
   * @param params - Session, observed turn identity, and its exact latest event.
   * @returns `accepted: false` when the Session or turn changed, or another event was appended.
   */
  cancelTurn(params: CancelTurnParams): Promise<ControlAck> {
    const agent = this.ctx.get('agents')?.get(SessionId(params.sessionId))
    if (agent?.status !== 'running' || !this.isCurrentTurn(agent.session, params.turnId, params.lastEventSeq)) {
      return Promise.resolve({ accepted: false })
    }
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    return Promise.resolve({ accepted: true })
  }

  /**
   * Record a legacy thread freeze request without claiming owner enforcement.
   * @param params - thread and reason.
   * @returns the compatible recorded-only acknowledgement.
   */
  async freezeThread(params: FreezeThreadParams): Promise<RecordedAck> {
    const reason = params.reason ?? 'frozen by watchdog'
    await this.domain.table('frozen_threads').put(params.threadId, { threadId: params.threadId, reason, frozenAt: this.now() })
    this.ctx.emit('watchdog/thread-frozen', params.threadId, reason)
    return { recorded: true, enforced: false }
  }

  /**
   * Persist a freeze through Resident after it rechecks the exact binding, keeping pending input.
   * @param params - thread Session, observed owner, and reason.
   * @returns owner confirmation, or a refusal when unavailable or stale.
   * @throws the owner failure when enforcement cannot be confirmed.
   */
  async enforceFreezeThread(params: EnforceFreezeThreadParams): Promise<EnforcementAck> {
    const reason = params.reason ?? 'frozen by watchdog'
    const controls = this.ctx.get('residentControls')
    if (controls === undefined) return { recorded: false, enforced: false }
    try {
      await controls.freezeThread({ sessionId: SessionId(params.threadId), residentId: params.residentId, reason })
    } catch (error) {
      if (refusedWith(error, 'freeze-stale')) return { recorded: false, enforced: false }
      throw error
    }
    this.ctx.emit('watchdog/thread-frozen', params.threadId, reason)
    return { recorded: true, enforced: true }
  }

  /**
   * Pause duty admissions for one resident through the duty service.
   * @param params - resident and reason.
   * @returns `accepted: false` when the duty service is not mounted.
   */
  async pauseAdmissions(params: PauseAdmissionsParams): Promise<ControlAck> {
    const duties = this.ctx.get('duties')
    if (duties === undefined) return { accepted: false }
    await duties.pause(params.target, params.reason ?? 'paused by watchdog', {
      kind: 'agent',
      resident: ResidentId('watchdog'),
    })
    return { accepted: true }
  }

  /**
   * Store a legacy cap request without claiming owner enforcement.
   * @param params - resident and reason.
   * @returns the compatible recorded-only acknowledgement.
   */
  async lowerAutonomy(params: LowerAutonomyParams): Promise<RecordedAck> {
    const reason = params.reason ?? 'autonomy lowered by watchdog'
    await this.domain.table('autonomy_caps').put(params.residentId, {
      residentId: params.residentId, level: 1, reason, loweredAt: this.now(),
    })
    this.ctx.emit('watchdog/autonomy-lowered', params.residentId, reason)
    return { recorded: true, enforced: false }
  }

  /**
   * Persist a level 1 cap through Autonomy after it rechecks the observed Session binding.
   * @param params - resident, observed Session, and reason.
   * @returns owner confirmation, or a refusal when unavailable or stale.
   * @throws the owner failure when enforcement cannot be confirmed.
   */
  async enforceLowerAutonomy(params: EnforceLowerAutonomyParams): Promise<EnforcementAck> {
    const reason = params.reason ?? 'autonomy lowered by watchdog'
    const caps = this.ctx.get('autonomyCaps')
    if (caps === undefined) return { recorded: false, enforced: false }
    try {
      await caps.lower({ residentId: params.residentId, sessionId: SessionId(params.sessionId), reason })
    } catch (error) {
      if (refusedWith(error, 'cap-stale')) return { recorded: false, enforced: false }
      throw error
    }
    this.ctx.emit('watchdog/autonomy-lowered', params.residentId, reason)
    return { recorded: true, enforced: true }
  }

  /**
   * Persist an incident once per incident id and deliver its alert through Human Inbox. A repeated call with a known
   * id stores nothing new and retries delivery only while it is pending. A failed delivery stays pending and is
   * retried by {@link WatchdogHostServiceImpl.retryPendingAlerts}.
   * @param params - notification with optional rule, action, resident, and evidence.
   * @returns the incident id with the compatible recorded-only acknowledgement.
   */
  async notify(params: NotifyParams): Promise<RecordedAck & { incidentId: WatchdogIncidentId }> {
    const ack = await this.deliverNotification(params)
    return { recorded: true, enforced: false, incidentId: ack.incidentId }
  }

  /**
   * Store an incident and retry idempotent inbox delivery.
   * @param params - notification; a stable incident id makes retries idempotent.
   * @returns confirmed inbox delivery or pending status after a failed attempt.
   */
  async deliverNotification(params: NotifyParams): Promise<EnforcementAck & { incidentId: WatchdogIncidentId }> {
    this.assertOpen()
    const { item } = structuredClone(params)
    const incidentId = item.incidentId ?? WatchdogIncidentId(randomUUID())
    return this.serializedDelivery(incidentId, async () => {
      const table = this.domain.table('watchdog_incidents')
      let incident = table.get(incidentId)
      if (incident === undefined) {
        incident = {
          id: incidentId,
          rule: item.rule ?? 'manual-alert',
          evidence: { title: item.title, body: item.body, kind: item.kind, ...item.evidence },
          action: item.action ?? 'notify',
          target: item.target,
          createdAt: item.createdAt ?? this.now(),
          ...item.residentId === undefined ? {} : { residentId: item.residentId },
          delivery: { state: 'pending', attempts: 0 },
        }
        await table.put(incidentId, incident)
        this.ctx.emit('watchdog/alert', { ...item, incidentId })
      }
      const delivered = await this.attemptDelivery(incidentId)
      return { recorded: true as const, enforced: delivered.delivery?.state === 'delivered', incidentId }
    })
  }

  /**
   * Retry every incident whose alert is pending, one at a time.
   * @returns how many alerts were delivered and how many stay pending.
   */
  async retryPendingAlerts(): Promise<{ readonly delivered: number; readonly pending: number }> {
    this.assertOpen()
    let delivered = 0
    let pending = 0
    for (const incident of this.listIncidents()) {
      if (this.closed) break
      if (incident.delivery?.state !== 'pending') continue
      if ((await this.deliver(incident)).delivery?.state === 'delivered') delivered++
      else pending++
    }
    return { delivered, pending }
  }

  /** @returns recorded incidents, oldest first. */
  listIncidents(): readonly WatchdogIncident[] {
    return [...this.domain.table('watchdog_incidents').entries()]
      .map(([, incident]) => incident)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * @param threadId - thread to check.
   * @returns whether Resident froze that Session or the watchdog recorded a freeze request for it.
   */
  isThreadFrozen(threadId: string): boolean {
    return this.ctx.get('residentControls')?.isFrozen(SessionId(threadId)) === true
      || this.domain.table('frozen_threads').get(threadId) !== undefined
  }

  /**
   * @param residentId - resident to check.
   * @returns 1 for an Autonomy cap or legacy recorded request, otherwise undefined.
   */
  loweredAutonomy(residentId: ResidentId): 1 | undefined {
    return this.ctx.get('autonomyCaps')?.capOf(residentId)?.level
      ?? this.domain.table('autonomy_caps').get(residentId)?.level
  }

  /** Serialize incident creation and delivery together so concurrent retries cannot reset a delivered record. */
  private async serializedDelivery<T>(id: WatchdogIncidentId, run: () => Promise<T>): Promise<T> {
    const attempt = (this.deliveries.get(id) ?? Promise.resolve()).then(run)
    const tail = attempt.then(() => undefined, (_error: unknown) => undefined)
    this.deliveries.set(id, tail)
    try {
      return await attempt
    } finally {
      if (this.deliveries.get(id) === tail) this.deliveries.delete(id)
    }
  }

  private deliver(incident: WatchdogIncident): Promise<WatchdogIncident> {
    return this.serializedDelivery(incident.id, () => this.attemptDelivery(incident.id))
  }

  private assertOpen(): void {
    if (this.closed) throw new WatchdogClosed()
  }

  private async attemptDelivery(id: WatchdogIncidentId): Promise<WatchdogIncident> {
    const table = this.domain.table('watchdog_incidents')
    const current = table.get(id)
    if (current === undefined) throw new WatchdogAlertUnavailable('services-unavailable')
    if (current.delivery === undefined || current.delivery.state === 'delivered') return current
    const attempts = current.delivery.attempts + 1
    try {
      const item = await this.postAlert(current)
      const delivered: WatchdogIncident = {
        ...current,
        delivery: { state: 'delivered', attempts, lastAttemptAt: this.now(), deliveredAt: this.now(), inboxItem: item },
      }
      await table.put(id, delivered)
      return delivered
    } catch (error) {
      this.ctx.logger.warn('Watchdog alert delivery failed; it stays pending and is retried.', { incident: id, error })
      const pending: WatchdogIncident = {
        ...current,
        delivery: { state: 'pending', attempts, lastAttemptAt: this.now(), lastError: String(error).slice(0, MAX_ERROR_CHARS) },
      }
      await table.put(id, pending)
      return pending
    }
  }

  /** Post the alert to the current authorized recipients; Human Inbox keeps one alert per incident id. */
  private async postAlert(incident: WatchdogIncident): Promise<string> {
    const inbox = this.ctx.get('humanInbox')
    const controls = this.ctx.get('residentControls')
    if (inbox === undefined || controls === undefined) throw new WatchdogAlertUnavailable('services-unavailable')
    const to = incident.residentId === undefined
      ? await controls.authorizedHumans(this.options.operators ?? [])
      : await this.recipientsForResident(controls, incident.residentId)
    if (to.length === 0) throw new WatchdogAlertUnavailable('no-authorized-recipient')
    const title = String(incident.evidence['title'])
    const { item } = await inbox.postSystemAlert({
      source: ALERT_SOURCE,
      incidentId: incident.id,
      to,
      title,
      body: [
        String(incident.evidence['body']),
        `Rule: ${incident.rule}`,
        `Action: ${incident.action}`,
        ...incident.target === undefined ? [] : [`Target: ${incident.target}`],
      ].join('\n'),
      basis: { trigger: `watchdog incident ${incident.id}` },
    })
    return item.id
  }

  /**
   * Resolve authorized alert recipients for a resident. Archived residents cannot receive ordinary escalations, so
   * `ResidentArchived` falls back to the archived charter's still-authorized humans and then configured operators.
   */
  private async recipientsForResident(
    controls: Context['residentControls'],
    residentId: ResidentId,
  ): Promise<readonly PrincipalId[]> {
    try {
      return await controls.escalationRecipients(residentId)
    } catch (error) {
      if (!refusedWith(error, 'archived')) throw error
      const view = this.ctx.get('residents')?.get(residentId)
      const charterHumans = view?.charter.escalation.flatMap(member => member.kind === 'human' ? [member.principal] : []) ?? []
      const charterRecipients = charterHumans.length > 0 ? await controls.authorizedHumans(charterHumans) : []
      return charterRecipients.length > 0
        ? charterRecipients
        : await controls.authorizedHumans(this.options.operators ?? [])
    }
  }

  private isCurrentTurn(session: Session, turnId: WatchdogTurnId, lastEventSeq: SessionSeq): boolean {
    return this.ctx.sessions.get(session.id) === session && session.seq === lastEventSeq + 1 && this.tracker.matches(session, turnId)
  }

  private async residentForTurn(session: Session): Promise<{ residentId: ResidentId; residentSessionId?: string } | undefined> {
    const link = this.ctx.get('residentMemory')
    if (link === undefined) return undefined
    const visited = new Set<string>()
    let ancestor = session
    let residentId: ResidentId | undefined
    while (!visited.has(ancestor.id)) {
      visited.add(ancestor.id)
      residentId = await link.residentOf(ancestor.id)
      if (residentId !== undefined || ancestor.header.parentSession === undefined) break
      const parent = this.ctx.sessions.get(ancestor.header.parentSession)
      if (parent === undefined) return undefined
      ancestor = parent
    }
    const current = this.ctx.get('residentMemory')
    // Cordis creates a new service proxy on each lookup.
    if (current === undefined || Reflect.get(current, symbols.original) !== Reflect.get(link, symbols.original)
      || residentId === undefined) return undefined
    const residents = this.ctx.get('residents')
    if (residents !== undefined) {
      const state = residents.get(residentId)?.state
      if (state === undefined || state === 'archived') return undefined
    }
    return { residentId, ...ancestor === session ? {} : { residentSessionId: ancestor.id } }
  }

  private ledgerRange(windowMinutes: number, limit: number): { since: Date; until: Date; limit: number; directMessages: true } {
    const until = this.now()
    // Direct messages start resident work too, so an observation without them would report an active resident as idle.
    return { since: new Date(until - windowMinutes * MINUTE_MS), until: new Date(until), limit: limit + 1, directMessages: true }
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }
}
