/**
 * Trace miner: collects failed or costly turns, deterministic bench trace grader findings, negative intervention
 * feedback, and watchdog incidents into deterministic, deduplicated {@link MinedIncident} records.
 * @module @moonweaveai/orsus-experimental-harness-learning/miner
 */

import { createHash } from 'node:crypto'
import {
  callRecords,
  gradeTrace,
  type NegativeTrace,
  type NegativeTraceOrigin,
  type SessionTrace,
  type TraceConfig,
  type TraceFinding,
  type TraceGradeSources,
  type TraceSessionSource,
} from '@moonweaveai/orsus-experimental-bench'
import type { WatchdogIncident } from '@moonweaveai/orsus-experimental-watchdog/types'
import { HarnessLearningError } from './errors.ts'
import { MinedIncidentId } from './ids.ts'
import type {
  MineRequest,
  MinedIncident,
  MinedIncidentCategory,
  MinedToolCallSummary,
  NegativeFeedbackRecord,
  NegativeFeedbackSource,
  SourceTraceRef,
  WatchdogIncidentSource,
} from './types.ts'

/** Ports and settings used by {@link mineIncidents}. */
export interface MinerRuntime {
  /** Reads recorded Sessions by id when `request.sessionIds` is provided. */
  readonly traceSource?: TraceSessionSource | undefined
  /** Optional media, feedback, and approval classifier sources for `gradeTrace`. */
  readonly gradeSources?: TraceGradeSources | undefined
  /** Source of negative intervention feedback records. */
  readonly feedbackSource?: NegativeFeedbackSource | undefined
  /** Source of recorded watchdog incidents. */
  readonly watchdogSource?: WatchdogIncidentSource | undefined
  /** Trace grader thresholds. */
  readonly traceThresholds: TraceConfig
  /** Maximum incidents returned. */
  readonly maxMinedIncidents: number
  /** Maximum notifications read when querying negative feedback. */
  readonly feedbackLookupLimit: number
  /** Cancellation signal. */
  readonly signal: AbortSignal
}

function stableIncidentId(seed: string): MinedIncidentId {
  const digest = createHash('sha256').update(seed).digest('hex').slice(0, 16)
  return MinedIncidentId(`inc-${digest}`)
}

function extractPromptFromTrace(trace: SessionTrace): string {
  for (const event of trace.events) {
    if (event.type === 'user/message') {
      const text = event.data.content
        .flatMap(block => (block.type === 'text' ? [block.text] : []))
        .join('\n')
        .trim()
      if (text.length > 0) return text
    }
  }
  return `Session ${trace.sessionId}`
}

function extractToolSummaries(trace: SessionTrace): readonly MinedToolCallSummary[] {
  return callRecords(trace.events).map(call => ({
    toolName: call.name,
    argsKey: call.argsKey,
    isError: call.result?.isError === true,
    ...(call.result?.errorCode === undefined ? {} : { errorCode: call.result.errorCode }),
    seq: call.callSeq,
  }))
}

function eventTimeOf(trace: SessionTrace, seqs: readonly number[]): number {
  const target = seqs[seqs.length - 1]
  if (target !== undefined) {
    const match = trace.events.find(event => event.seq === target)
    if (match !== undefined) return match.time
  }
  return trace.events[trace.events.length - 1]?.time ?? 0
}

function categoryForFinding(finding: TraceFinding): MinedIncidentCategory {
  switch (finding.grader) {
    case 'cost':
      return 'costly-turn'
    case 'interruption':
      return 'negative-feedback'
    case 'repeated-failure':
      return 'failed-turn'
    case 'loop':
    case 'approvals':
    case 'silent-ticks':
      return 'trace-finding'
  }
}

function incidentFromFinding(
  finding: TraceFinding,
  trace: SessionTrace | undefined,
  origin: NegativeTraceOrigin | undefined,
): MinedIncident {
  const category = categoryForFinding(finding)
  const eventSeqs = [...new Set(finding.refs.map(ref => ref.seq))].sort((a, b) => a - b)
  const inputPrompt = trace === undefined ? `Session ${finding.sessionId}` : extractPromptFromTrace(trace)
  const toolCalls = trace === undefined ? [] : extractToolSummaries(trace)
  const occurredAt = trace === undefined ? 0 : eventTimeOf(trace, eventSeqs)
  const discriminator = finding.grader === 'repeated-failure'
    ? `${finding.tool}:${finding.errorCode ?? ''}`
    : finding.grader === 'loop'
      ? `${finding.kind}:${finding.tools.join(',')}`
      : finding.grader === 'interruption'
        ? `${finding.title}:${finding.verdict}`
        : finding.grader === 'approvals'
          ? `${finding.scope}:${finding.actionClass ?? ''}`
          : finding.grader === 'silent-ticks'
            ? finding.direction
            : finding.totalUsd.toFixed(6)
  const id = stableIncidentId(`finding|${finding.sessionId}|${finding.grader}|${eventSeqs.join(',')}|${discriminator}`)

  const envMeta: Record<string, string> = { grader: finding.grader }
  if (origin !== undefined) {
    envMeta.benchRunId = origin.runId
    envMeta.benchSuite = origin.suite
    envMeta.benchTaskId = origin.taskId
  }

  return {
    id,
    category,
    summary: finding.summary,
    sourceRef: {
      sessionId: finding.sessionId,
      eventSeqs,
      ...(origin === undefined ? {} : { benchOrigin: origin }),
    },
    inputPrompt,
    toolCalls,
    grader: finding.grader,
    ...(finding.grader === 'cost' ? { costUsd: finding.totalUsd, costLimitUsd: finding.limitUsd } : {}),
    ...(finding.grader === 'interruption' ? { feedbackVerdict: finding.verdict, notificationTitle: finding.title } : {}),
    occurredAt,
    environmentMetadata: envMeta,
  }
}

function findingFromNegativeTrace(negative: NegativeTrace): TraceFinding {
  const base = { sessionId: negative.sessionId, refs: negative.refs }
  switch (negative.grader) {
    case 'loop':
      return { ...base, grader: 'loop', ...negative.finding }
    case 'repeated-failure':
      return { ...base, grader: 'repeated-failure', ...negative.finding }
    case 'cost':
      return { ...base, grader: 'cost', ...negative.finding }
    case 'approvals':
      return { ...base, grader: 'approvals', ...negative.finding }
    case 'interruption':
      return { ...base, grader: 'interruption', ...negative.finding }
    case 'silent-ticks':
      return { ...base, grader: 'silent-ticks', ...negative.finding }
  }
}

function mineFailedCalls(trace: SessionTrace, alreadyCoveredSeqs: ReadonlySet<number>): readonly MinedIncident[] {
  const summaries = extractToolSummaries(trace)
  const failed = summaries.filter(call => call.isError && !alreadyCoveredSeqs.has(call.seq))
  if (failed.length === 0) return []
  const prompt = extractPromptFromTrace(trace)
  const seqs = failed.map(call => call.seq).sort((a, b) => a - b)
  const tools = [...new Set(failed.map(call => call.toolName))].sort()
  const lastCode = failed[failed.length - 1]?.errorCode
  const summary = lastCode === undefined
    ? `Turn in Session ${trace.sessionId} had ${failed.length} failed tool call(s) (${tools.join(', ')}).`
    : `Turn in Session ${trace.sessionId} had ${failed.length} failed tool call(s) (${tools.join(', ')}; error ${lastCode}).`
  return [{
    id: stableIncidentId(`failed-turn|${trace.sessionId}|${seqs.join(',')}|${tools.join(',')}`),
    category: 'failed-turn',
    summary,
    sourceRef: { sessionId: trace.sessionId, eventSeqs: seqs },
    inputPrompt: prompt,
    toolCalls: summaries,
    occurredAt: eventTimeOf(trace, seqs),
    environmentMetadata: {
      failedTools: tools.join(','),
      ...(lastCode === undefined ? {} : { errorCode: lastCode }),
    },
  }]
}

function incidentFromNegativeFeedback(record: NegativeFeedbackRecord): MinedIncident {
  const id = stableIncidentId(`feedback|${record.notificationId}|${record.verdict}`)
  return {
    id,
    category: 'negative-feedback',
    summary: `Notification "${record.title}" received negative human feedback (${record.verdict}).`,
    sourceRef: {
      sessionId: record.sessionId,
      eventSeqs: [],
      notificationId: record.notificationId,
    },
    inputPrompt: record.body.trim().length > 0 ? `${record.title}: ${record.body}` : record.title,
    toolCalls: [],
    feedbackVerdict: record.verdict,
    notificationTitle: record.title,
    occurredAt: record.recordedAt,
    environmentMetadata: {
      feedbackVerdict: record.verdict,
      notificationId: record.notificationId,
    },
  }
}

function sanitizeEvidenceValue(value: string | number | boolean | null | readonly string[]): string {
  const raw = Array.isArray(value) ? value.join(',') : String(value)
  return raw.replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, '<path>')
}

function incidentFromWatchdog(incident: WatchdogIncident): MinedIncident {
  const sessionId = incident.target !== undefined && incident.target.trim().length > 0
    ? incident.target.trim()
    : `watchdog:${incident.id}`
  const metadata: Record<string, string> = {
    watchdogRule: incident.rule,
    watchdogAction: incident.action,
  }
  for (const [key, value] of Object.entries(incident.evidence).sort(([a], [b]) => (a < b ? -1 : 1))) {
    metadata[`evidence.${key}`] = sanitizeEvidenceValue(value)
  }
  if (incident.residentId !== undefined) metadata.residentId = incident.residentId
  const id = stableIncidentId(`watchdog|${incident.id}|${incident.rule}|${incident.action}`)
  return {
    id,
    category: 'watchdog-incident',
    summary: `Watchdog rule "${incident.rule}" triggered action "${incident.action}" on target "${sessionId}".`,
    sourceRef: {
      sessionId,
      eventSeqs: [],
      watchdogIncidentId: incident.id,
    },
    inputPrompt: `Prevent watchdog rule "${incident.rule}" (action: ${incident.action}) on ${sessionId}`,
    toolCalls: [],
    watchdogRule: incident.rule,
    watchdogAction: incident.action,
    occurredAt: incident.createdAt,
    environmentMetadata: metadata,
  }
}

/**
 * Order two trace references by Session id, then by their first event sequence number.
 * @param a - first reference.
 * @param b - second reference.
 * @returns a negative number when `a` comes first, a positive number when `b` comes first, and 0 for the same position;
 *   a reference without events counts as sequence number `Number.MAX_SAFE_INTEGER`.
 */
export function compareSourceTraceRefs(a: SourceTraceRef, b: SourceTraceRef): number {
  if (a.sessionId !== b.sessionId) {
    return a.sessionId < b.sessionId ? -1 : 1
  }
  const aSeq = a.eventSeqs[0] ?? Number.MAX_SAFE_INTEGER
  const bSeq = b.eventSeqs[0] ?? Number.MAX_SAFE_INTEGER
  return aSeq - bSeq
}

function compareIncidents(a: MinedIncident, b: MinedIncident): number {
  const byTrace = compareSourceTraceRefs(a.sourceRef, b.sourceRef)
  if (byTrace !== 0) return byTrace
  if (a.category !== b.category) return a.category < b.category ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Mine failed or costly turns, bench trace findings, negative intervention feedback, and watchdog incidents
 * into a bounded, deduplicated, deterministically sorted list of {@link MinedIncident} records.
 * @param request - session ids, traces, bench reports, feedback, and watchdog inputs.
 * @param runtime - ports, thresholds, limits, and cancellation signal.
 * @returns deterministic list of mined incidents.
 * @throws HarnessLearningError `HARNESS_LEARNING_SERVICE_UNAVAILABLE` when `sessionIds` are requested without a trace source.
 * @throws HarnessLearningError `HARNESS_LEARNING_ABORTED` when cancelled.
 */
export async function mineIncidents(request: MineRequest, runtime: MinerRuntime): Promise<readonly MinedIncident[]> {
  const checkAborted = (): void => {
    if (runtime.signal.aborted) throw new HarnessLearningError('harness-learning mining was aborted', 'HARNESS_LEARNING_ABORTED')
  }
  checkAborted()

  const traceById = new Map<string, SessionTrace>()
  for (const trace of request.traces ?? []) {
    traceById.set(trace.sessionId, trace)
  }

  const sessionIds = request.sessionIds ?? []
  if (sessionIds.length > 0) {
    const source = runtime.traceSource
    if (source === undefined) {
      throw new HarnessLearningError(
        'harness-learning: mining sessionIds requires ctx.sessionQuery or an explicit traceSource port',
        'HARNESS_LEARNING_SERVICE_UNAVAILABLE',
      )
    }
    for (const sessionId of [...new Set(sessionIds)].sort()) {
      checkAborted()
      if (traceById.has(sessionId)) continue
      const loaded = await source.read(sessionId)
      traceById.set(loaded.sessionId, loaded)
    }
  }
  checkAborted()

  const mined = new Map<MinedIncidentId, MinedIncident>()
  const add = (incident: MinedIncident): void => {
    if (!mined.has(incident.id)) mined.set(incident.id, incident)
  }

  // 1. Grade all loaded Session traces (failed turns, costly turns, loops, approvals, interruptions, silent ticks).
  for (const trace of [...traceById.values()].sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1))) {
    checkAborted()
    const findings = gradeTrace(trace, runtime.traceThresholds, runtime.gradeSources)
    const coveredFailureSeqs = new Set<number>()
    for (const finding of findings) {
      add(incidentFromFinding(finding, trace, undefined))
      if (finding.grader === 'repeated-failure') {
        for (const ref of finding.refs) coveredFailureSeqs.add(ref.seq)
        for (const call of callRecords(trace.events)) {
          if (call.name === finding.tool && call.result?.isError === true) coveredFailureSeqs.add(call.callSeq)
        }
      }
    }
    for (const failedTurn of mineFailedCalls(trace, coveredFailureSeqs)) {
      add(failedTurn)
    }
  }

  // 2. Mine bench trace reports, negative-trace exports, standalone negative traces, and extra findings.
  for (const report of request.benchReports ?? []) {
    for (const negative of report.negativeTraces.traces) {
      const finding = findingFromNegativeTrace(negative)
      add(incidentFromFinding(finding, traceById.get(finding.sessionId), negative.origin))
    }
  }
  for (const exported of request.negativeTraceExports ?? []) {
    for (const negative of exported.traces) {
      const finding = findingFromNegativeTrace(negative)
      add(incidentFromFinding(finding, traceById.get(finding.sessionId), negative.origin))
    }
  }
  for (const negative of request.negativeTraces ?? []) {
    const finding = findingFromNegativeTrace(negative)
    add(incidentFromFinding(finding, traceById.get(finding.sessionId), negative.origin))
  }
  for (const finding of request.extraFindings ?? []) {
    add(incidentFromFinding(finding, traceById.get(finding.sessionId), undefined))
  }

  // 3. Mine negative intervention feedback.
  const negativeVerdicts = runtime.traceThresholds.interruptionVerdicts
  const feedbackRecords: NegativeFeedbackRecord[] = [...(request.negativeFeedback ?? [])]
  if (request.includeNegativeFeedback !== false && runtime.feedbackSource !== undefined) {
    feedbackRecords.push(...runtime.feedbackSource.listNegativeFeedback(negativeVerdicts, runtime.feedbackLookupLimit))
  }
  for (const record of feedbackRecords) {
    if (!negativeVerdicts.includes(record.verdict)) continue
    add(incidentFromNegativeFeedback(record))
  }

  // 4. Mine watchdog incidents.
  const watchdogRecords: WatchdogIncident[] = [...(request.watchdogIncidents ?? [])]
  if (request.includeWatchdogIncidents !== false && runtime.watchdogSource !== undefined) {
    watchdogRecords.push(...runtime.watchdogSource.listIncidents())
  }
  for (const incident of watchdogRecords) {
    add(incidentFromWatchdog(incident))
  }

  return [...mined.values()].sort(compareIncidents).slice(0, runtime.maxMinedIncidents)
}
