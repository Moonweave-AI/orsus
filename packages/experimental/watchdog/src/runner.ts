/**
 * Watchdog monitor loop: reads the Host through a {@link WatchdogHostClient}, applies the
 * rules, and issues restricted control requests.
 * @module @moonweaveai/dsh-experimental-watchdog/runner
 */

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
import type { ActiveTurnInfo, ControlAck, RecordedAck, WatchdogHostClient, WatchdogNotificationItem } from './types.ts'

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
  private readonly handledTurns = new Map<string, Set<string>>()
  private readonly pausedResidents = new Set<string>()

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
    const turns = await this.guarded(() => this.client.queryActiveTurns())
    if (turns !== undefined) await this.checkTurns(turns, now, tripped)
    await this.checkSpend(tripped)
    return tripped
  }

  private async checkHeartbeat(now: number, tripped: RuleEvaluationResult[]): Promise<boolean> {
    const probe = await this.guarded(() => this.client.heartbeat())
    if (probe?.alive === true) {
      this.lastHeartbeatAt = probe.timestamp
      this.hostDown = false
      return true
    }
    const result = evaluateHeartbeat(this.lastHeartbeatAt, now, this.options.hostHeartbeatTimeoutSeconds)
    if (!result.triggered || this.hostDown) return false
    this.hostDown = true
    tripped.push(result)
    this.options.onIncident(result)
    await this.guarded(() => this.client.notify({
      item: this.item(result, 'Host heartbeat missing', `No Host heartbeat for ${String(result.evidence['elapsedMs'])} ms`),
    }))
    if (this.options.restartOnHeartbeatTimeout) this.options.onRestartRequested()
    return false
  }

  private async checkTurns(turns: readonly ActiveTurnInfo[], now: number, tripped: RuleEvaluationResult[]): Promise<void> {
    const live = new Set(turns.map(turnKey))
    for (const key of this.handledTurns.keys()) {
      if (!live.has(key)) this.handledTurns.delete(key)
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
        const title = residentId === undefined
          ? 'External sends above rate limit'
          : 'External sends above rate limit; autonomy cap recorded, not enforced'
        await this.intervene(turn, result, title, tripped, () => residentId === undefined
          ? this.cancelRequest(turn, result)
          : this.client.lowerAutonomy({ residentId, toLevel: 1, reason: `Watchdog: ${sends.rule}` }))
      }
    }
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
    request: () => Promise<ControlAck | RecordedAck>,
  ): Promise<void> {
    const rules = this.handledTurns.get(turnKey(turn)) ?? new Set<string>()
    if (rules.has(result.rule)) return
    const ack = await this.guarded(request)
    if (ack === undefined || ('accepted' in ack && !ack.accepted)) return
    rules.add(result.rule)
    this.handledTurns.set(turnKey(turn), rules)
    // A recorded-only request had no effect, so the incident must not claim the remediation.
    await this.record('recorded' in ack ? { ...result, action: 'notify' } : result, title, tripped)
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
      await this.record(result, 'Spending rate above budget', tripped)
    }
  }

  private async record(result: TargetedRuleResult, title: string, tripped: RuleEvaluationResult[]): Promise<void> {
    tripped.push(result)
    this.options.onIncident(result)
    await this.guarded(() => this.client.notify({ item: this.item(result, title, `${title}: ${result.target}`) }))
  }

  private item(result: RuleEvaluationResult, title: string, body: string): WatchdogNotificationItem {
    return { title, body, kind: 'alert', rule: result.rule, action: result.action, evidence: result.evidence, target: result.target }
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
