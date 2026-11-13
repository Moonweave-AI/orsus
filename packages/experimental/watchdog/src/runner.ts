/**
 * Watchdog monitor loop: reads the Host through a {@link WatchdogHostClient}, applies the
 * rules, and issues restricted control requests.
 * @module @moonweaveai/dsh-experimental-watchdog/runner
 */

import { randomUUID } from 'node:crypto'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import {
  evaluateExternalSendRate,
  evaluateHeartbeat,
  evaluateLoopRepeat,
  evaluateSpendingRates,
  evaluateStuckTurns,
  type RuleEvaluationResult,
  type TargetedRuleResult,
} from './rules.ts'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  WatchdogIncidentId,
  type WatchdogEnforcementMethod, type ActiveTurnInfo, type ControlAck, type EnforcementAck,
  type WatchdogHostClient, type WatchdogNotificationItem,
} from './types.ts'

function turnKey(turn: ActiveTurnInfo): string {
  return turn.turnId
}

/** Thresholds and intervals of one monitor. */
export interface WatchdogRunnerOptions {
  /** Seconds without a Host heartbeat before the Host counts as down. */
  readonly hostHeartbeatTimeoutSeconds: number
  /** Idle minutes after which a turn counts as stuck. */
  readonly stuckTurnMinutes: number
  /** Identical tool calls in one turn that trip the loop rule. */
  readonly loopRepeatThreshold: number
  /** Breaker window in minutes. */
  readonly breakerWindowMinutes: number
  /** External sends per minute above which a resident is clamped. */
  readonly externalSendRateLimit: number
  /** Milliseconds between passes. */
  readonly checkIntervalMs: number
  /** Whether a Host outage requests a restart of this profile. */
  readonly restartOnHeartbeatTimeout: boolean
  /** Time source. */
  readonly clock: Clock
  /** Receives every tripped rule, including those that cannot reach the Host. */
  readonly onIncident: (result: RuleEvaluationResult) => void
  /** Receives failures of Host requests and of the loop itself. */
  readonly onError: (error: unknown) => void
  /** Called once per outage when a restart is configured. */
  readonly onRestartRequested: () => void
}

/** Monitor loop; one instance owns one timer. */
export class WatchdogRunner {
  private timer: TimerHandle | undefined
  private pass: Promise<void> | undefined
  private lastHeartbeatAt: number
  private hostDown = false
  private enforcementMethods = new Set<WatchdogEnforcementMethod>()
  private readonly handledTurns = new Map<string, Set<string>>()
  private readonly notifiedTurns = new Map<string, Set<string>>()
  private readonly pausedResidents = new Set<string>()
  /** Incident alerts the Host has not acknowledged; each keeps its id so a retry cannot duplicate the incident. */
  private readonly unsentAlerts = new Map<WatchdogIncidentId, WatchdogNotificationItem>()

  /**
   * @param client - connection to the Host.
   * @param options - thresholds, callbacks, and clock.
   */
  constructor(
    private readonly client: WatchdogHostClient,
    private readonly options: WatchdogRunnerOptions,
  ) {
    this.lastHeartbeatAt = options.clock.now().getTime()
  }

  /** Start the periodic pass; calling it again has no effect. */
  start(): void {
    if (this.timer !== undefined) return
    this.timer = this.options.clock.setInterval(() => {
      this.pass ??= this.tick().then(() => undefined, this.options.onError).finally(() => { this.pass = undefined })
    }, this.options.checkIntervalMs)
  }

  /** Stop the timer and wait for a pass in progress. */
  async dispose(): Promise<void> {
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer)
    this.timer = undefined
    await this.pass
  }

  /**
   * Run one pass: liveness first, then turns and spend only while the Host answers.
   * @returns rules that tripped and were not already handled.
   */
  async tick(): Promise<readonly RuleEvaluationResult[]> {
    const now = this.options.clock.now().getTime()
    const tripped: RuleEvaluationResult[] = []
    if (!(await this.checkHeartbeat(now, tripped))) return tripped
    await this.resendAlerts()
    const turns = await this.guarded(() => this.client.queryActiveTurns())
    if (turns !== undefined) await this.checkTurns(turns, now, tripped)
    await this.checkSpend(tripped)
    return tripped
  }

  private async checkHeartbeat(now: number, tripped: RuleEvaluationResult[]): Promise<boolean> {
    const probe = await this.guarded(() => this.client.heartbeat())
    if (probe?.alive === true) {
      const capabilities = this.client.queryCapabilities
      const methods = capabilities === undefined ? [] : await this.guarded(() => capabilities.call(this.client))
      this.enforcementMethods = new Set(methods ?? this.enforcementMethods)
      this.lastHeartbeatAt = probe.timestamp
      this.hostDown = false
      return true
    }
    const result = evaluateHeartbeat(this.lastHeartbeatAt, now, this.options.hostHeartbeatTimeoutSeconds)
    if (!result.triggered || this.hostDown) return false
    this.hostDown = true
    tripped.push(result)
    this.options.onIncident(result)
    const incidentId = WatchdogIncidentId(randomUUID())
    const item = { ...this.item(result, 'Host heartbeat missing',
      `No Host heartbeat for ${String(result.evidence['elapsedMs'])} ms`), incidentId }
    if (!(await this.sendAlert(item))) this.unsentAlerts.set(incidentId, item)
    if (this.options.restartOnHeartbeatTimeout) this.options.onRestartRequested()
    return false
  }

  private async checkTurns(turns: readonly ActiveTurnInfo[], now: number, tripped: RuleEvaluationResult[]): Promise<void> {
    const live = new Set(turns.map(turnKey))
    for (const key of this.handledTurns.keys()) {
      if (!live.has(key)) this.handledTurns.delete(key)
    }
    for (const key of this.notifiedTurns.keys()) {
      if (!live.has(key)) this.notifiedTurns.delete(key)
    }
    for (const turn of turns) {
      for (const stuck of evaluateStuckTurns([turn], now, this.options.stuckTurnMinutes)) {
        await this.intervene(turn, stuck, 'Turn stuck', tripped, () => this.cancelRequest(turn, stuck))
      }
      const loop = evaluateLoopRepeat(turn.recentToolCalls ?? [], this.options.loopRepeatThreshold, turn.sessionId)
      if (loop.triggered) await this.intervene(turn, loop, 'Repeated tool call', tripped, () => this.cancelRequest(turn, loop))
      const sends = evaluateExternalSendRate(turn.externalSendCount ?? 0, this.options.externalSendRateLimit, turn.residentId, 60)
      if (sends.triggered) {
        const { residentId } = turn
        const result: TargetedRuleResult = residentId === undefined
          ? { ...sends, action: 'cancel-turn', target: turn.sessionId }
          : { ...sends, target: residentId }
        const title = 'External sends above rate limit'
        await this.intervene(turn, result, title, tripped, () => residentId === undefined
          ? this.cancelRequest(turn, result)
          : this.lowerAutonomy(turn, residentId, sends.rule))
      }
    }
  }

  private lowerAutonomy(turn: ActiveTurnInfo, residentId: ResidentId, rule: string): Promise<EnforcementAck> {
    const params = { residentId, toLevel: 1 as const, reason: `Watchdog: ${rule}` }
    if (this.enforcementMethods.has('enforceLowerAutonomy') && this.client.enforceLowerAutonomy !== undefined) {
      return this.client.enforceLowerAutonomy({ ...params, sessionId: turn.residentSessionId ?? turn.sessionId })
    }
    return this.client.lowerAutonomy(params)
  }

  private cancelRequest(turn: ActiveTurnInfo, result: RuleEvaluationResult): Promise<ControlAck> {
    return this.client.cancelTurn({
      sessionId: turn.sessionId, turnId: turn.turnId, lastEventSeq: turn.lastEventSeq, reason: `Watchdog: ${result.rule}`,
    })
  }

  private async intervene(
    turn: ActiveTurnInfo,
    result: TargetedRuleResult,
    title: string,
    tripped: RuleEvaluationResult[],
    request: () => Promise<ControlAck | EnforcementAck>,
  ): Promise<void> {
    const rules = this.handledTurns.get(turnKey(turn)) ?? new Set<string>()
    if (rules.has(result.rule)) return
    const ack = await this.guarded(request)
    if (ack === undefined || ('accepted' in ack && !ack.accepted) || ('recorded' in ack && !ack.recorded)) return
    if (!('enforced' in ack) || ack.enforced) {
      rules.add(result.rule)
      this.handledTurns.set(turnKey(turn), rules)
    }
    const notified = this.notifiedTurns.get(turnKey(turn)) ?? new Set<string>()
    if (notified.has(result.rule)) return
    notified.add(result.rule)
    this.notifiedTurns.set(turnKey(turn), notified)
    await this.record('enforced' in ack && !ack.enforced ? { ...result, action: 'notify' } : result, title, tripped, turn.residentId)
  }

  private async checkSpend(tripped: RuleEvaluationResult[]): Promise<void> {
    const rates = await this.guarded(() => this.client.queryBudgetRates({ windowMinutes: this.options.breakerWindowMinutes }))
    if (rates === undefined) return
    const over = evaluateSpendingRates(rates, this.options.breakerWindowMinutes)
    const overIds = new Set(over.map(result => result.target))
    for (const rate of rates) {
      if (!rate.truncated && rate.unmeasuredRecords === 0 && !overIds.has(rate.residentId)) {
        this.pausedResidents.delete(rate.residentId)
      }
    }
    for (const result of over) {
      const id = result.target
      if (this.pausedResidents.has(id)) continue
      const ack = await this.guarded(() => this.client.pauseAdmissions({ target: ResidentId(id), reason: `Watchdog: ${result.rule}` }))
      if (ack?.accepted !== true) continue
      this.pausedResidents.add(id)
      await this.record(result, 'Spending rate above budget', tripped, ResidentId(id))
    }
  }

  private async record(
    result: TargetedRuleResult, title: string, tripped: RuleEvaluationResult[], residentId?: ResidentId,
  ): Promise<void> {
    tripped.push(result)
    this.options.onIncident(result)
    const incidentId = WatchdogIncidentId(randomUUID())
    const item = { ...this.item(result, title, `${title}: ${result.target}`, residentId), incidentId }
    if (!(await this.sendAlert(item))) this.unsentAlerts.set(incidentId, item)
  }

  private async resendAlerts(): Promise<void> {
    for (const [incidentId, item] of [...this.unsentAlerts]) {
      if (await this.sendAlert(item)) this.unsentAlerts.delete(incidentId)
    }
  }

  private async sendAlert(item: WatchdogNotificationItem): Promise<boolean> {
    const deliver = this.client.deliverNotification?.bind(this.client)
    if (this.enforcementMethods.has('deliverNotification') && deliver !== undefined) {
      const ack = await this.guarded(() => deliver({ item }))
      return ack?.enforced === true
    }
    return await this.guarded(() => this.client.notify({ item })) !== undefined
  }

  private item(result: RuleEvaluationResult, title: string, body: string, residentId?: ResidentId): WatchdogNotificationItem {
    return {
      title, body, kind: 'alert', rule: result.rule, action: result.action, evidence: result.evidence, target: result.target,
      ...residentId === undefined ? {} : { residentId },
    }
  }

  private async guarded<T>(request: () => Promise<T>): Promise<T | undefined> {
    try {
      return await request()
    } catch (error) {
      this.options.onError(error)
      return undefined
    }
  }
}
