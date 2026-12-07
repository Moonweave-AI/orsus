/**
 * Deterministic trace graders: each reads one recorded Session and returns typed findings with the events they
 * rest on. Graders hold no state and make no model call.
 * @module @moonweaveai/cantilune-experimental-bench/traces/graders
 */

import { callRecords, parseArguments, type CallRecord, type CallResult } from './calls.ts'
import type { TraceConfig } from './config.ts'
import type {
  ApprovalClassifier, ApprovalFinding, CostFinding, EventRef, InterruptionFinding, LoopFinding, MediaSpendSource,
  NotificationFeedbackSource, RepeatedFailureFinding, SessionTrace, SilentTickFinding, TraceFinding,
} from './types.ts'

/** Name of the notification tool of the intervention package. */
const NOTIFY_TOOL = 'notify'
const MICROS_PER_USD = 1_000_000

function refs(trace: SessionTrace, seqs: readonly number[], config: TraceConfig): EventRef[] {
  return [...seqs].sort((a, b) => a - b).slice(0, config.maxEventRefs).map(seq => ({ sessionId: trace.sessionId, seq }))
}

function distinct(values: readonly string[]): number {
  return new Set(values).size
}

interface Cycle {
  readonly length: number
  readonly repetitions: number
}

/** Longest back-to-back cycle of at least two distinct calls that starts at `start`. */
function cycleAt(keys: readonly string[], start: number, config: TraceConfig): Cycle | undefined {
  let best: Cycle | undefined
  for (let length = 2; length <= config.cycleMaxLength; length += 1) {
    if (distinct(keys.slice(start, start + length)) < 2) continue
    let repetitions = 1
    const period = keys.slice(start, start + length)
    while (start + (repetitions + 1) * length <= keys.length
      && keys.slice(start + repetitions * length, start + (repetitions + 1) * length).every((key, offset) => key === period[offset])) {
      repetitions += 1
    }
    if (repetitions >= config.cycleRepetitions && (best === undefined || repetitions * length > best.repetitions * best.length)) {
      best = { length, repetitions }
    }
  }
  return best
}

/**
 * Find loops: one call repeated back to back, and cycles of distinct calls that repeat back to back.
 * @param trace - the recorded Session.
 * @param config - repeat, cycle length, and cycle repetition thresholds.
 * @returns one finding per loop, in log order.
 */
export function gradeLoops(trace: SessionTrace, config: TraceConfig): LoopFinding[] {
  const calls = callRecords(trace.events)
  const keys = calls.map(call => `${call.name}\0${call.argsKey}`)
  const findings: LoopFinding[] = []
  let index = 0
  while (index < calls.length) {
    let end = index
    while (end + 1 < calls.length && keys[end + 1] === keys[index]) end += 1
    const run = end - index + 1
    if (run >= config.loopRepeatThreshold) {
      const span = calls.slice(index, end + 1)
      const tools = span.slice(0, 1).map(call => call.name)
      findings.push({
        grader: 'loop', kind: 'repeat', sessionId: trace.sessionId, tools, repetitions: run,
        summary: `${tools.join('')} was called ${run} times in a row with the same arguments.`,
        refs: refs(trace, span.map(call => call.callSeq), config),
      })
      index = end + 1
      continue
    }
    const cycle = cycleAt(keys, index, config)
    if (cycle === undefined) {
      index += 1
      continue
    }
    const span = calls.slice(index, index + cycle.length * cycle.repetitions)
    const tools = span.slice(0, cycle.length).map(call => call.name)
    findings.push({
      grader: 'loop', kind: 'cycle', sessionId: trace.sessionId, tools, repetitions: cycle.repetitions,
      summary: `The calls ${tools.join(' -> ')} repeated ${cycle.repetitions} times in a row.`,
      refs: refs(trace, span.map(call => call.callSeq), config),
    })
    index += span.length
  }
  return findings
}

/**
 * Find tools that failed repeatedly: failures of one tool with no success of that tool in between.
 * @param trace - the recorded Session.
 * @param config - `failureRepeatThreshold`.
 * @returns one finding per streak that reaches the threshold, in log order of its last failure.
 */
export function gradeRepeatedFailures(trace: SessionTrace, config: TraceConfig): RepeatedFailureFinding[] {
  const streaks = new Map<string, { call: CallRecord; result: CallResult }[]>()
  const findings: RepeatedFailureFinding[] = []
  const close = (name: string): void => {
    const streak = streaks.get(name)
    streaks.delete(name)
    if (streak === undefined || streak.length < config.failureRepeatThreshold) return
    findings.push({
      grader: 'repeated-failure', sessionId: trace.sessionId, tool: name, failures: streak.length,
      errorCode: streak.map(entry => entry.result.errorCode).slice(-1)[0],
      summary: `${name} failed ${streak.length} times without a success in between.`,
      refs: refs(trace, streak.map(entry => entry.result.seq), config),
    })
  }
  const settled = callRecords(trace.events).flatMap(call => (call.result === undefined ? [] : [{ call, result: call.result }]))
  settled.sort((a, b) => a.result.seq - b.result.seq)
  for (const entry of settled) {
    if (entry.result.isError) streaks.set(entry.call.name, [...streaks.get(entry.call.name) ?? [], entry])
    else close(entry.call.name)
  }
  for (const name of [...streaks.keys()]) close(name)
  return findings
}

/**
 * Flag a Session whose cost exceeds the limit.
 * @param trace - the recorded Session.
 * @param config - `maxCostUsd`.
 * @param media - media spend source; absent counts no media spend.
 * @returns the finding, or an empty list when the cost is within the limit.
 */
export function gradeCost(trace: SessionTrace, config: TraceConfig, media: MediaSpendSource | undefined): CostFinding[] {
  const priced: { seq: number; costUsd: number }[] = []
  for (const event of trace.events) {
    if (event.type !== 'assistant/message') continue
    const fee = event.data.usage?.costUsd
    if (fee !== undefined && fee > 0) priced.push({ seq: event.seq, costUsd: fee })
  }
  const modelUsd = priced.reduce((sum, entry) => sum + entry.costUsd, 0)
  const mediaUsd = (media?.spendMicros(trace.sessionId) ?? 0) / MICROS_PER_USD
  const totalUsd = modelUsd + mediaUsd
  if (totalUsd <= config.maxCostUsd) return []
  const costliest = [...priced].sort((a, b) => b.costUsd - a.costUsd).slice(0, config.maxEventRefs).map(entry => entry.seq)
  return [{
    grader: 'cost', sessionId: trace.sessionId, modelUsd, mediaUsd, totalUsd, limitUsd: config.maxCostUsd,
    summary: `The Session cost ${totalUsd.toFixed(4)} USD (model ${modelUsd.toFixed(4)}, media ${mediaUsd.toFixed(4)}); the limit is ${config.maxCostUsd} USD.`,
    refs: refs(trace, costliest, config),
  }]
}

interface AskedApproval {
  readonly seq: number
  readonly actionClass: string
  allowed: boolean
}

/**
 * Flag a Session that asked a human for too many approvals, in total or in one action class.
 * @param trace - the recorded Session.
 * @param config - `maxApprovalsPerTask` and `maxApprovalsPerClass`.
 * @param classify - names the action class of an asked tool call.
 * @returns the task finding first, then one finding per offending class in first-asked order.
 */
export function gradeApprovals(trace: SessionTrace, config: TraceConfig, classify: ApprovalClassifier): ApprovalFinding[] {
  const calls = new Map(callRecords(trace.events).map(call => [call.callId, call]))
  const asked = new Map<string, AskedApproval>()
  for (const event of trace.events) {
    if (event.type === 'approval/asked') {
      const call = event.data.callId === undefined ? undefined : calls.get(event.data.callId)
      asked.set(event.data.id, { seq: event.seq, actionClass: classify(event.data.toolName, call?.args), allowed: false })
    } else if (event.type === 'approval/decided' && event.data.outcome === 'allowed-once') {
      const entry = asked.get(event.data.id)
      if (entry !== undefined) entry.allowed = true
    }
  }
  const all = [...asked.values()]
  const findings: ApprovalFinding[] = []
  if (all.length > config.maxApprovalsPerTask) {
    findings.push({
      grader: 'approvals', scope: 'task', sessionId: trace.sessionId, asked: all.length, allowed: all.filter(entry => entry.allowed).length,
      limit: config.maxApprovalsPerTask,
      summary: `The Session asked for ${all.length} approvals; the limit is ${config.maxApprovalsPerTask}.`,
      refs: refs(trace, all.map(entry => entry.seq), config),
    })
  }
  const byClass = Map.groupBy(all, entry => entry.actionClass)
  for (const [actionClass, entries] of byClass) {
    if (entries.length <= config.maxApprovalsPerClass) continue
    findings.push({
      grader: 'approvals', scope: 'class', actionClass, sessionId: trace.sessionId, asked: entries.length,
      allowed: entries.filter(entry => entry.allowed).length, limit: config.maxApprovalsPerClass,
      summary: `The Session asked for ${entries.length} approvals of class ${actionClass}; the limit is ${config.maxApprovalsPerClass}.`,
      refs: refs(trace, entries.map(entry => entry.seq), config),
    })
  }
  return findings
}

function isDelivered(result: CallResult): boolean {
  if (result.isError) return false
  const parsed = parseArguments(result.text).args
  return typeof parsed === 'object' && parsed !== null && 'outcome' in parsed && parsed.outcome === 'delivered'
}

function textField(args: unknown, field: string): string {
  if (typeof args !== 'object' || args === null || !(field in args)) return ''
  const value = (args as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : ''
}

/**
 * Flag delivered notifications that the human dismissed or rated unhelpful.
 * @param trace - the recorded Session.
 * @param config - `interruptionVerdicts`.
 * @param feedback - looks up the rating of each delivered `notify` call; absent finds none.
 * @returns one finding per such notification, in log order.
 */
export function gradeInterruptions(
  trace: SessionTrace, config: TraceConfig, feedback: NotificationFeedbackSource | undefined,
): InterruptionFinding[] {
  const findings: InterruptionFinding[] = []
  for (const call of callRecords(trace.events)) {
    const { result } = call
    if (call.name !== NOTIFY_TOOL || result === undefined || !isDelivered(result)) continue
    const title = textField(call.args, 'title')
    const verdict = feedback?.verdictOf({
      sessionId: trace.sessionId, title, body: textField(call.args, 'body'), at: result.time,
    })
    if (verdict === undefined || !config.interruptionVerdicts.includes(verdict)) continue
    findings.push({
      grader: 'interruption', sessionId: trace.sessionId, title, verdict,
      summary: `The notification "${title}" was delivered and rated ${verdict}.`,
      refs: refs(trace, [call.callSeq, result.seq], config),
    })
  }
  return findings
}

/**
 * Judge the share of heartbeat ticks that ended silent.
 * @param trace - the recorded Session.
 * @param config - ratio bounds and the fewest ticks that are judged.
 * @returns the finding, or an empty list when the Session has too few ticks or the ratio is within bounds.
 */
export function gradeSilentTicks(trace: SessionTrace, config: TraceConfig): SilentTickFinding[] {
  const ticks: { seq: number; silent: boolean }[] = []
  for (const event of trace.events) {
    if (event.type === 'heartbeat/tick') ticks.push({ seq: event.seq, silent: event.data.outcome === 'nothing-to-report' })
  }
  if (ticks.length < config.minTicksForRatio) return []
  const silent = ticks.filter(tick => tick.silent).length
  const ratio = silent / ticks.length
  const direction = ratio > config.maxSilentTickRatio ? 'too-silent' : ratio < config.minSilentTickRatio ? 'too-noisy' : undefined
  if (direction === undefined) return []
  const bound = direction === 'too-silent' ? config.maxSilentTickRatio : config.minSilentTickRatio
  return [{
    grader: 'silent-ticks', sessionId: trace.sessionId, direction, silent, total: ticks.length, ratio,
    summary: `${silent} of ${ticks.length} heartbeat ticks ended silent (${ratio.toFixed(2)}); the ${direction === 'too-silent' ? 'maximum' : 'minimum'} is ${bound}.`,
    refs: refs(trace, ticks.filter(tick => tick.silent === (direction === 'too-silent')).map(tick => tick.seq), config),
  }]
}

/** Optional data sources and the classifier that the combined grader passes on. */
export interface TraceGradeSources {
  /** Media spend; absent counts none. */
  readonly media?: MediaSpendSource | undefined
  /** Ratings of delivered notifications; absent finds no unnecessary interruption. */
  readonly feedback?: NotificationFeedbackSource | undefined
  /** Action class of an approval; absent groups by tool name. */
  readonly classify?: ApprovalClassifier | undefined
}

const byToolName: ApprovalClassifier = toolName => toolName

/**
 * Run every deterministic grader over one Session.
 * @param trace - the recorded Session.
 * @param config - thresholds.
 * @param sources - media spend, notification ratings, and approval classes.
 * @returns the findings of all graders, ordered by grader then log order.
 */
export function gradeTrace(trace: SessionTrace, config: TraceConfig, sources: TraceGradeSources = {}): TraceFinding[] {
  return [
    ...gradeLoops(trace, config),
    ...gradeRepeatedFailures(trace, config),
    ...gradeCost(trace, config, sources.media),
    ...gradeApprovals(trace, config, sources.classify ?? byToolName),
    ...gradeInterruptions(trace, config, sources.feedback),
    ...gradeSilentTicks(trace, config),
  ]
}
