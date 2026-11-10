/**
 * Host-side watchdog service: observation queries, restricted control operations,
 * and durable incidents.
 * @module @moonweaveai/dsh-experimental-watchdog/service
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-resident'
import { SessionId } from '@moonweaveai/dsh-session'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { watchdogDomainSpec } from './schema.ts'
import { TurnTracker } from './tracker.ts'
import {
  WatchdogIncidentId,
  type ActiveTurnInfo,
  type BudgetRatesParams,
  type CancelTurnParams,
  type ControlAck,
  type FreezeThreadParams,
  type LowerAutonomyParams,
  type NotifyParams,
  type PauseAdmissionsParams,
  type ResidentSpendRate,
  type WatchdogHostService,
  type WatchdogIncident,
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

  /** @returns turns in progress with last-event times and tool-call digests. */
  queryActiveTurns(): Promise<readonly ActiveTurnInfo[]> {
    return Promise.resolve(this.tracker.snapshot(this.now()))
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
    const since = new Date(this.now() - params.windowMinutes * MINUTE_MS)
    const rates: ResidentSpendRate[] = []
    for (const resident of residents.list()) {
      const dailyBudget = resident.charter.budget.dailyCostLimitUsd
      if (dailyBudget === undefined) continue
      const records = await duties.ledger(resident.id, { since })
      const spendInWindow = records.reduce((total, record) => total + (record.cost ?? 0), 0)
      rates.push({ residentId: resident.id, spendInWindow, dailyBudget })
    }
    return rates
  }

  /**
   * Cancel the running turn of a live Session, keeping its inbox.
   * @param params - Session and observed turn identity.
   * @returns `accepted: false` when the observed turn is no longer the live turn.
   */
  cancelTurn(params: CancelTurnParams): Promise<ControlAck> {
    const agent = this.ctx.get('agents')?.get(SessionId(params.sessionId))
    if (agent?.status !== 'running' || !this.tracker.matches(agent.session, params.turnId)) {
      return Promise.resolve({ accepted: false })
    }
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    return Promise.resolve({ accepted: true })
  }

  /**
   * Record a frozen thread and announce it to thread owners.
   * @param params - thread to freeze.
   * @returns acknowledgement.
   */
  async freezeThread(params: FreezeThreadParams): Promise<ControlAck> {
    const reason = params.reason ?? 'frozen by watchdog'
    await this.domain.table('frozen_threads').put(params.threadId, {
      threadId: params.threadId,
      reason,
      frozenAt: this.now(),
    })
    this.ctx.emit('watchdog/thread-frozen', params.threadId, reason)
    return { accepted: true }
  }

  /**
   * Pause duty admissions through the duty service.
   * @param params - target and reason.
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
   * Clamp a resident to autonomy level 1 and announce the cap to autonomy enforcement.
   * @param params - resident and reason.
   * @returns acknowledgement with the effective level.
   */
  async lowerAutonomy(params: LowerAutonomyParams): Promise<ControlAck & { level: 1 }> {
    const reason = params.reason ?? 'autonomy lowered by watchdog'
    await this.domain.table('autonomy_caps').put(params.residentId, {
      residentId: params.residentId,
      level: 1,
      reason,
      loweredAt: this.now(),
    })
    this.ctx.emit('watchdog/autonomy-lowered', params.residentId, reason)
    return { accepted: true, level: 1 }
  }

  /**
   * Persist an incident and emit `watchdog/alert` for the inbox.
   * @param params - notification with optional rule, action, and evidence.
   * @returns the incident id.
   */
  async notify(params: NotifyParams): Promise<ControlAck & { incidentId: WatchdogIncidentId }> {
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
    return { accepted: true, incidentId }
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

  private now(): number {
    return this.options.clock.now().getTime()
  }
}
