/**
 * Host-side watchdog service: observation queries, restricted control operations,
 * and durable incidents.
 * @module @moonweaveai/dsh-experimental-watchdog/service
 */

import { randomUUID } from 'node:crypto'
import { symbols, type Context } from '@moonweaveai/cordis'
import type { Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-session-query'
import { SessionId, type Session, type SessionSeq } from '@moonweaveai/dsh-session'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { watchdogDomainSpec } from './schema.ts'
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
  type FreezeThreadParams,
  type LowerAutonomyParams,
  type NotifyParams,
  type PauseAdmissionsParams,
  type RecordedAck,
  type ResidentSpendRate,
  type WatchdogHostService,
  type WatchdogIncident,
  type WatchdogTurnId,
} from './types.ts'

const MINUTE_MS = 60_000

/** Dependencies for constructing {@link WatchdogHostServiceImpl}. */
export interface WatchdogHostServiceOptions {
  /** Clock source for timestamps. */
  readonly clock: Clock
  /** Names of tools counted as external sends. */
  readonly externalSendTools: readonly string[]
}

/** Implementation of the watchdog host service. */
export class WatchdogHostServiceImpl implements WatchdogHostService {
  private readonly tracker: TurnTracker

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
    })
    ctx.on('session/disposed', (session) => {
      this.tracker.forget(session)
    })
  }

  /** @returns liveness and the Host clock. */
  heartbeat(): Promise<{ alive: boolean; timestamp: number }> {
    return Promise.resolve({ alive: true, timestamp: this.now() })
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
        const residentId = await this.residentForTurn(session)
        if (!this.isCurrentTurn(session, turnId, lastEventSeq)) continue
        observed.push({
          sessionId: session.id,
          turnId,
          turn: turn.turn,
          lastEventSeq,
          lastEventTime: turn.lastEventTime,
          recentToolCalls: turn.recentToolCalls,
          externalSendCount: turn.externalSendCount,
          ...(residentId === undefined ? {} : { residentId }),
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
   * Compare each resident's recorded cost in the window with its daily cost budget.
   * @param params - window length.
   * @returns one entry per resident with a daily cost budget; empty without the resident or duty services.
   */
  async queryBudgetRates(params: BudgetRatesParams): Promise<readonly ResidentSpendRate[]> {
    const residents = this.ctx.get('residents')
    const duties = this.ctx.get('duties')
    if (residents === undefined || duties === undefined) return []
    const range = this.ledgerRange(params.windowMinutes, WATCHDOG_LEDGER_LIMIT)
    const rates: ResidentSpendRate[] = []
    for (const resident of residents.list()) {
      const dailyBudget = resident.charter.budget.dailyCostLimitUsd
      if (dailyBudget === undefined) continue
      const records = await duties.ledger(resident.id, range)
      let subtotal: number | null = records.length === 0 ? 0 : null
      let unmeasuredRecords = 0
      for (const record of records.slice(0, WATCHDOG_LEDGER_LIMIT)) {
        if (record.cost === undefined) unmeasuredRecords++
        else subtotal = (subtotal ?? 0) + record.cost
      }
      rates.push({
        residentId: resident.id,
        spendInWindow: subtotal,
        unmeasuredRecords,
        truncated: records.length > WATCHDOG_LEDGER_LIMIT,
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
   * Store a thread freeze request and emit `watchdog/thread-frozen`. No package consumes the event.
   * @param params - thread to freeze.
   * @returns a recorded-only acknowledgement.
   */
  async freezeThread(params: FreezeThreadParams): Promise<RecordedAck> {
    const reason = params.reason ?? 'frozen by watchdog'
    await this.domain.table('frozen_threads').put(params.threadId, {
      threadId: params.threadId,
      reason,
      frozenAt: this.now(),
    })
    this.ctx.emit('watchdog/thread-frozen', params.threadId, reason)
    return { recorded: true, enforced: false }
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
   * Store a level 1 autonomy cap request and emit `watchdog/autonomy-lowered`. No package consumes the event.
   * @param params - resident and reason.
   * @returns a recorded-only acknowledgement.
   */
  async lowerAutonomy(params: LowerAutonomyParams): Promise<RecordedAck> {
    const reason = params.reason ?? 'autonomy lowered by watchdog'
    await this.domain.table('autonomy_caps').put(params.residentId, {
      residentId: params.residentId,
      level: 1,
      reason,
      loweredAt: this.now(),
    })
    this.ctx.emit('watchdog/autonomy-lowered', params.residentId, reason)
    return { recorded: true, enforced: false }
  }

  /**
   * Persist an incident and emit `watchdog/alert`. No package delivers the alert to an inbox.
   * @param params - notification with optional rule, action, and evidence.
   * @returns a recorded-only acknowledgement with the incident id.
   */
  async notify(params: NotifyParams): Promise<RecordedAck & { incidentId: WatchdogIncidentId }> {
    const { item } = params
    const incidentId = item.incidentId ?? WatchdogIncidentId(randomUUID())
    const incident: WatchdogIncident = {
      id: incidentId,
      rule: item.rule ?? 'manual-alert',
      evidence: { title: item.title, body: item.body, kind: item.kind, ...item.evidence },
      action: item.action ?? 'notify',
      target: item.target,
      createdAt: item.createdAt ?? this.now(),
    }
    await this.domain.table('watchdog_incidents').put(incidentId, incident)
    this.ctx.emit('watchdog/alert', { ...item, incidentId })
    return { recorded: true, enforced: false, incidentId }
  }

  /** @returns recorded incidents, oldest first. */
  listIncidents(): readonly WatchdogIncident[] {
    return [...this.domain.table('watchdog_incidents').entries()]
      .map(([, incident]) => incident)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * @param threadId - thread to check.
   * @returns whether the watchdog froze it.
   */
  isThreadFrozen(threadId: string): boolean {
    return this.domain.table('frozen_threads').get(threadId) !== undefined
  }

  /**
   * @param residentId - resident to check.
   * @returns 1 when the watchdog clamped the resident, otherwise undefined.
   */
  loweredAutonomy(residentId: ResidentId): 1 | undefined {
    return this.domain.table('autonomy_caps').get(residentId)?.level
  }

  private isCurrentTurn(session: Session, turnId: WatchdogTurnId, lastEventSeq: SessionSeq): boolean {
    return this.ctx.sessions.get(session.id) === session && session.seq === lastEventSeq + 1 && this.tracker.matches(session, turnId)
  }

  private async residentForTurn(session: Session): Promise<ResidentId | undefined> {
    const link = this.ctx.get('residentMemory')
    if (link === undefined || session.header.parentSession !== undefined) return undefined
    const residentId = await link.residentOf(session.id)
    const current = this.ctx.get('residentMemory')
    // Cordis creates a new service proxy on each lookup.
    if (current === undefined || Reflect.get(current, symbols.original) !== Reflect.get(link, symbols.original)
      || residentId === undefined) return undefined
    const residents = this.ctx.get('residents')
    if (residents === undefined) return residentId
    const state = residents.get(residentId)?.state
    return state === undefined || state === 'archived' ? undefined : residentId
  }

  private ledgerRange(windowMinutes: number, limit: number): { since: Date; until: Date; limit: number } {
    const until = this.now()
    return { since: new Date(until - windowMinutes * MINUTE_MS), until: new Date(until), limit: limit + 1 }
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }
}
