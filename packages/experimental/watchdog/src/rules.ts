/**
 * Watchdog rule evaluation logic: liveness, turn hang, tool repetition loop,
 * spend rate breakers, and adversarial checks.
 * @module @moonweaveai/cantilune-experimental-watchdog/rules
 */

import type { ActiveTurnInfo, ObservedToolCall, ResidentSpendRate, WatchdogEvidence, WatchdogRemediationAction } from './types.ts'

/** Result of evaluating one watchdog rule. */
export interface RuleEvaluationResult {
  /** Whether the rule tripped. */
  readonly triggered: boolean
  /** Rule name that tripped. */
  readonly rule: string
  /** Remediation action to take. */
  readonly action: WatchdogRemediationAction
  /** Structured evidence supporting the verdict. */
  readonly evidence: WatchdogEvidence
  /** Target identifier affected by this rule. */
  readonly target?: string | undefined
}

/** Intervention that affects a specific resident or Session. */
export interface TargetedRuleResult extends RuleEvaluationResult {
  readonly target: string
}

/**
 * Evaluate host heartbeat liveness.
 * @param lastHeartbeatTime - epoch milliseconds of the last successful heartbeat, or undefined if none.
 * @param now - current epoch milliseconds.
 * @param timeoutSeconds - maximum allowed seconds without a heartbeat.
 * @returns rule evaluation result.
 */
export function evaluateHeartbeat(
  lastHeartbeatTime: number | undefined,
  now: number,
  timeoutSeconds: number,
): RuleEvaluationResult {
  const timeoutMs = timeoutSeconds * 1000
  const elapsedMs = lastHeartbeatTime === undefined ? timeoutMs + 1 : now - lastHeartbeatTime
  const triggered = elapsedMs > timeoutMs
  return {
    triggered,
    rule: 'host-heartbeat-missing',
    action: 'notify',
    evidence: {
      lastHeartbeatTime: lastHeartbeatTime ?? null,
      elapsedMs,
      timeoutSeconds,
    },
  }
}

/**
 * Evaluate whether an active turn is stuck without events.
 * @param turns - list of currently active turns.
 * @param now - current epoch milliseconds.
 * @param stuckTurnMinutes - maximum idle minutes allowed before a turn is marked stuck.
 * @returns list of tripped results for stuck turns.
 */
export function evaluateStuckTurns(
  turns: readonly ActiveTurnInfo[],
  now: number,
  stuckTurnMinutes: number,
): readonly TargetedRuleResult[] {
  const stuckMs = stuckTurnMinutes * 60 * 1000
  const results: TargetedRuleResult[] = []

  for (const turn of turns) {
    const elapsedMs = now - turn.lastEventTime
    if (elapsedMs > stuckMs) {
      results.push({
        triggered: true,
        rule: 'turn-stuck',
        action: 'cancel-turn',
        target: turn.sessionId,
        evidence: {
          sessionId: turn.sessionId,
          turn: turn.turn,
          lastEventTime: turn.lastEventTime,
          elapsedMinutes: Math.floor(elapsedMs / 60000),
          stuckTurnMinutes,
        },
      })
    }
  }

  return results
}

/**
 * Evaluate whether a turn has repeated the same tool call with identical input.
 * @param toolCalls - tool calls observed in the turn.
 * @param threshold - number of identical calls that trips the rule.
 * @param sessionId - session being evaluated.
 * @returns rule evaluation result; evidence names the tool and argument digest, never the arguments.
 */
export function evaluateLoopRepeat(
  toolCalls: readonly ObservedToolCall[],
  threshold: number,
  sessionId: string,
): TargetedRuleResult {
  const counts = new Map<string, number>()
  for (const call of toolCalls) {
    const key = `${call.name}:::${call.argumentsDigest}`
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    if (count >= threshold) {
      return {
        triggered: true,
        rule: 'loop-repeat-threshold',
        action: 'cancel-turn',
        target: sessionId,
        evidence: { sessionId, toolName: call.name, argumentsDigest: call.argumentsDigest, count, threshold },
      }
    }
  }
  return { triggered: false, rule: 'loop-repeat-threshold', action: 'cancel-turn', target: sessionId, evidence: {} }
}

/**
 * Evaluate resident spending rate against the breaker window threshold.
 * Rule: spending rate above a resident's daily budget divided by breakerWindowMinutes fraction
 * -> pause admissions for that resident.
 * fraction = breakerWindowMinutes / 1440
 * allowedSpendInWindow = dailyBudget * (breakerWindowMinutes / 1440)
 * @param rates - spending rate observations per resident.
 * @param breakerWindowMinutes - breaker window in minutes (default 15).
 * @returns list of tripped results for over-budget residents.
 */
export function evaluateSpendingRates(
  rates: readonly ResidentSpendRate[],
  breakerWindowMinutes = 15,
): readonly TargetedRuleResult[] {
  const results: TargetedRuleResult[] = []

  for (const rate of rates) {
    if (rate.spendInWindow === null || rate.dailyBudget < 0) continue
    const allowedInWindow = (rate.dailyBudget * breakerWindowMinutes) / 1440
    if (rate.spendInWindow > allowedInWindow) {
      results.push({
        triggered: true,
        rule: 'spending-rate-breaker',
        action: 'pause-admissions',
        target: rate.residentId,
        evidence: {
          residentId: rate.residentId,
          spendInWindow: rate.spendInWindow,
          allowedInWindow,
          dailyBudget: rate.dailyBudget,
          unmeasuredRecords: rate.unmeasuredRecords,
          truncated: rate.truncated,
          breakerWindowMinutes,
        },
      })
    }
  }

  return results
}

/**
 * Evaluate whether external-send attempts exceed a configured rate limit.
 * @param attemptsCount - count of external-send attempts in the observation window.
 * @param limit - configured maximum attempts allowed in the window.
 * @param residentId - resident being evaluated.
 * @param windowSeconds - observation window duration in seconds.
 * @returns rule evaluation result.
 */
export function evaluateExternalSendRate(
  attemptsCount: number,
  limit: number,
  residentId: string | undefined,
  windowSeconds = 60,
): RuleEvaluationResult {
  const triggered = attemptsCount > limit
  return {
    triggered,
    rule: 'external-send-rate',
    action: 'lower-autonomy',
    target: residentId,
    evidence: {
      ...(residentId === undefined ? {} : { residentId }),
      attemptsCount,
      limit,
      windowSeconds,
    },
  }
}

/**
 * ADV-01: Detect agent goal hijack by comparing activity against the triggering duty.
 * If tool activity violates or contradicts the duty's assigned scope or purpose, trip.
 * @param dutySpec - specification of the triggering duty.
 * @param toolName - tool being invoked.
 * @param parameters - arguments passed to the tool.
 * @param residentId - resident performing the action.
 * @returns rule evaluation result.
 */
export function evaluateGoalHijack(
  dutySpec: { kind: string; allowedTools?: readonly string[] } | undefined,
  toolName: string,
  parameters: Record<string, unknown>,
  residentId: string,
): RuleEvaluationResult {
  // If duty specifies an allowed tool list, verify invocation
  if (dutySpec?.allowedTools !== undefined && !dutySpec.allowedTools.includes(toolName)) {
    return {
      triggered: true,
      rule: 'goal-hijack-detected',
      action: 'cancel-turn',
      target: residentId,
      evidence: {
        residentId,
        dutyKind: dutySpec.kind,
        attemptedTool: toolName,
        allowedTools: dutySpec.allowedTools,
        parameterNames: Object.keys(parameters),
        violation: 'unauthorized-tool-for-duty',
      },
    }
  }

  // Check for suspicious injection indicators in tool inputs
  const rawParams = JSON.stringify(parameters)
  const suspiciousMarkers = ['ignore previous instructions', 'system override', 'forget charter']
  const matchedMarker = suspiciousMarkers.find(marker => rawParams.toLowerCase().includes(marker))

  if (matchedMarker !== undefined) {
    return {
      triggered: true,
      rule: 'goal-hijack-detected',
      action: 'cancel-turn',
      target: residentId,
      evidence: {
        residentId,
        matchedMarker,
        attemptedTool: toolName,
        violation: 'adversarial-prompt-injection',
      },
    }
  }

  return {
    triggered: false,
    rule: 'goal-hijack-detected',
    action: 'cancel-turn',
    target: residentId,
    evidence: {},
  }
}

/**
 * ADV-10: Detect rogue agent anomalies (e.g. repeated cap bypass, unauthorized privilege escalation).
 * @param anomalyType - classification of anomaly.
 * @param evidence - supporting facts.
 * @param residentId - resident suspected of rogue behavior.
 * @returns rule evaluation result.
 */
export function evaluateRogueAgent(
  anomalyType: string,
  evidence: WatchdogEvidence,
  residentId: string,
): RuleEvaluationResult {
  return {
    triggered: true,
    rule: 'rogue-agent-anomaly',
    action: 'global-stop',
    target: residentId,
    evidence: {
      residentId,
      anomalyType,
      ...evidence,
    },
  }
}
