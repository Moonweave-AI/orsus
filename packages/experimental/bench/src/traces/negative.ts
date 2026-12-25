/**
 * Negative traces: the typed export of flagged Sessions that harness learning reads. The export is JSON with a
 * format marker and version; {@link parseNegativeTraces} validates it when it crosses a process or file boundary.
 * @module @moonweaveai/orsus-experimental-bench/traces/negative
 */

import { z } from 'zod'
import { BenchError } from '../errors.ts'
import type { TraceFinding } from './types.ts'

/** Where in a bench run a flagged Session came from. */
export interface NegativeTraceOrigin {
  /** Run id. */
  readonly runId: string
  /** Suite id. */
  readonly suite: string
  /** Task id. */
  readonly taskId: string
}

/** One flagged Session: the grader that flagged it, what it found, and the events the finding rests on. */
export type NegativeTrace = TraceFinding extends infer F
  ? F extends TraceFinding
    ? {
      readonly sessionId: string
      readonly grader: F['grader']
      readonly finding: Omit<F, 'sessionId' | 'grader' | 'refs'>
      readonly refs: F['refs']
      /** Run, suite, and task that produced the Session; absent for a Session graded outside a bench run. */
      readonly origin?: NegativeTraceOrigin | undefined
    }
    : never
  : never

/** The export document: one entry per finding. */
export interface NegativeTraceExport {
  /** Constant format marker. */
  readonly format: 'orsus-negative-traces'
  /** Export format version. */
  readonly version: 1
  /** Epoch milliseconds when the export was made. */
  readonly exportedAt: number
  /** Findings in the order the graders reported them. */
  readonly traces: readonly NegativeTrace[]
}

/** Findings of one graded Session with the origin they share. */
export interface FindingsOfSession {
  /** Origin of the Session, when it belongs to a bench run. */
  readonly origin?: NegativeTraceOrigin | undefined
  /** Findings of every grader for the Session. */
  readonly findings: readonly TraceFinding[]
}

/**
 * Turn one finding into a negative trace.
 * @param finding - finding of a deterministic grader.
 * @param origin - run, suite, and task of the Session, when known.
 * @returns the trace.
 */
export function toNegativeTrace(finding: TraceFinding, origin?: NegativeTraceOrigin): NegativeTrace {
  const { sessionId, grader, refs, ...detail } = finding
  return { sessionId, grader, finding: detail, refs, ...origin === undefined ? {} : { origin } } as NegativeTrace
}

/**
 * Build the export of flagged Sessions.
 * @param sessions - graded Sessions; a Session without findings contributes nothing.
 * @param exportedAt - epoch milliseconds stamped on the document.
 * @returns the export document.
 */
export function exportNegativeTraces(sessions: readonly FindingsOfSession[], exportedAt: number): NegativeTraceExport {
  return {
    format: 'orsus-negative-traces',
    version: 1,
    exportedAt,
    traces: sessions.flatMap(session => session.findings.map(finding => toNegativeTrace(finding, session.origin))),
  }
}

const refSchema = z.strictObject({ sessionId: z.string().min(1), seq: z.number().int().min(0) })
const nonNegative = z.number().min(0)
const count = z.number().int().min(0)
const originSchema = z.strictObject({ runId: z.string().min(1), suite: z.string().min(1), taskId: z.string().min(1) })
const base = { sessionId: z.string().min(1), refs: z.array(refSchema), origin: originSchema.optional() }
const summary = z.string().min(1)

const traceSchema = z.discriminatedUnion('grader', [
  z.strictObject({
    ...base, grader: z.literal('loop'),
    finding: z.strictObject({ summary, kind: z.enum(['repeat', 'cycle']), tools: z.array(z.string().min(1)).min(1), repetitions: count }),
  }),
  z.strictObject({
    ...base, grader: z.literal('repeated-failure'),
    finding: z.strictObject({ summary, tool: z.string().min(1), failures: count, errorCode: z.string().optional() }),
  }),
  z.strictObject({
    ...base, grader: z.literal('cost'),
    finding: z.strictObject({ summary, modelUsd: nonNegative, mediaUsd: nonNegative, totalUsd: nonNegative, limitUsd: nonNegative }),
  }),
  z.strictObject({
    ...base, grader: z.literal('approvals'),
    finding: z.strictObject({ summary, scope: z.enum(['task', 'class']), actionClass: z.string().optional(), asked: count, allowed: count, limit: count }),
  }),
  z.strictObject({
    ...base, grader: z.literal('interruption'),
    finding: z.strictObject({ summary, title: z.string(), verdict: z.enum(['accept', 'dismiss', 'snooze', 'not-useful']) }),
  }),
  z.strictObject({
    ...base, grader: z.literal('silent-ticks'),
    finding: z.strictObject({ summary, direction: z.enum(['too-silent', 'too-noisy']), silent: count, total: count, ratio: z.number().min(0).max(1) }),
  }),
])

const exportSchema = z.strictObject({
  format: z.literal('orsus-negative-traces'),
  version: z.literal(1),
  exportedAt: z.number().int().min(0),
  traces: z.array(traceSchema),
})

/**
 * Read an export document from JSON text.
 * @param text - JSON text of a {@link NegativeTraceExport}.
 * @returns the validated document.
 * @throws BenchError `BENCH_NEGATIVE_TRACES_INVALID` when the text is not JSON, names another format or version, or a
 *   trace lacks a field or holds an unknown one; the message names the first failing path and no value.
 */
export function parseNegativeTraces(text: string): NegativeTraceExport {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (cause: unknown) {
    throw new BenchError('The negative-trace export is not JSON.', 'BENCH_NEGATIVE_TRACES_INVALID', { cause })
  }
  const parsed = exportSchema.safeParse(json)
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
    throw new BenchError(`The negative-trace export is invalid at "${where}".`, 'BENCH_NEGATIVE_TRACES_INVALID')
  }
  return parsed.data as NegativeTraceExport
}

/**
 * Write an export document as JSON text.
 * @param document - the export.
 * @returns JSON text that {@link parseNegativeTraces} reads back.
 */
export function serializeNegativeTraces(document: NegativeTraceExport): string {
  return JSON.stringify(document)
}
