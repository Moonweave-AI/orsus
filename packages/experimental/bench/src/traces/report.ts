/**
 * Trace report of one bench run: every recorded task Session graded by the deterministic graders, with the findings
 * kept as negative traces.
 * @module @moonweaveai/cantilune-experimental-bench/traces/report
 */

import type { BenchResultRecord, BenchRunRecord } from '../types.ts'
import type { TraceConfig } from './config.ts'
import { gradeTrace, type TraceGradeSources } from './graders.ts'
import { exportNegativeTraces, type NegativeTraceExport } from './negative.ts'
import type { TraceFinding, TraceGrader, TraceSessionSource } from './types.ts'

/** Everything a report reads. */
export interface TraceReportInputs {
  /** Reads the recorded Sessions. */
  readonly source: TraceSessionSource
  /** Thresholds. */
  readonly config: TraceConfig
  /** Optional data the graders join with the Session log. */
  readonly sources: TraceGradeSources
  /** Epoch milliseconds stamped on the negative-trace export. */
  readonly now: number
}

/** Findings of one task of the run. */
export interface TaskTraceReport {
  /** Task id. */
  readonly taskId: string
  /** Recorded Session of the task. */
  readonly sessionId: string
  /** Findings of every deterministic grader; empty for a clean trace. */
  readonly findings: readonly TraceFinding[]
  /** Set instead of findings when the Session log could not be read: the error code, never a message with a path. */
  readonly unreadable?: string | undefined
}

/** Trace findings attached to one run. */
export interface BenchTraceReport {
  /** Run id. */
  readonly runId: string
  /** Suite id. */
  readonly suite: string
  /** One entry per task result that recorded a Session, ordered by task id. */
  readonly tasks: readonly TaskTraceReport[]
  /** Findings per grader over the whole run. */
  readonly counts: Readonly<Record<TraceGrader, number>>
  /** The same findings as negative traces for harness learning. */
  readonly negativeTraces: NegativeTraceExport
}

const GRADERS: readonly TraceGrader[] = ['loop', 'repeated-failure', 'cost', 'approvals', 'interruption', 'silent-ticks']

function codeOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'BENCH_TRACE_READ_FAILED'
}

/**
 * Grade the Sessions of a run.
 * @param run - the stored run.
 * @param results - the run's task results; a result without a recorded Session is skipped.
 * @param inputs - Session source, thresholds, optional data sources, and the export time.
 * @returns the report. A Session that cannot be read is listed as unreadable and does not stop the others.
 */
export async function reportRunTraces(
  run: BenchRunRecord, results: readonly BenchResultRecord[], inputs: TraceReportInputs,
): Promise<BenchTraceReport> {
  const tasks: TaskTraceReport[] = []
  for (const result of results) {
    if (result.sessionId === undefined) continue
    try {
      const trace = await inputs.source.read(result.sessionId)
      tasks.push({ taskId: result.taskId, sessionId: result.sessionId, findings: gradeTrace(trace, inputs.config, inputs.sources) })
    } catch (error: unknown) {
      tasks.push({ taskId: result.taskId, sessionId: result.sessionId, findings: [], unreadable: codeOf(error) })
    }
  }
  const counts = Object.fromEntries(GRADERS.map(grader => [grader, 0])) as Record<TraceGrader, number>
  for (const finding of tasks.flatMap(task => task.findings)) counts[finding.grader] += 1
  const origin = (taskId: string) => ({ runId: run.id, suite: run.suite, taskId })
  return {
    runId: run.id,
    suite: run.suite,
    tasks,
    counts,
    negativeTraces: exportNegativeTraces(tasks.map(task => ({ origin: origin(task.taskId), findings: task.findings })), inputs.now),
  }
}
