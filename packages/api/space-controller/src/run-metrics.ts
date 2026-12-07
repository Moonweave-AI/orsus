/** Recorded task metrics from one authorized attempt's Session range. */

import { lastAssistantStreamChunk } from '@moonweaveai/cantilune-llm'
import { SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import { SessionQueryError } from '@moonweaveai/cantilune-session-query'
import type SessionQueryEngine from '@moonweaveai/cantilune-session-query'
import type { RunRecord } from '@moonweaveai/cantilune-space/types'
import type { SpaceTaskRunMetrics } from './types.ts'

function attemptRange(run: RunRecord): { sessionId: SessionId; from: number; to: number | null } | null {
  const { sessionId, sessionSeqFrom: from, sessionSeqTo: to } = run
  if (sessionId === null || from === null || !Number.isSafeInteger(from) || from < 0) return null
  if (to === null ? run.endedAt !== null || run.phase === 'submitted' || run.phase === 'failed' || run.phase === 'cancelled'
    : !Number.isSafeInteger(to) || to < from) return null
  return { sessionId: SessionId(sessionId), from, to }
}

/**
 * Read one live-preferred cut and project its attempt-owned counters, independent of other turns in a reused Session.
 * @param query - Session observation service.
 * @param readRun - reauthorize and read the same attempt at each call, or return null if no longer accessible.
 * @param signal - cancellation of this read.
 * @returns metrics, or null when access, the attempt range, or its retained Session is unavailable.
 */
export async function readTaskRunMetrics(query: Pick<SessionQueryEngine, 'observeSession'>,
  readRun: () => RunRecord | null, signal: AbortSignal): Promise<SpaceTaskRunMetrics | null> {
  const before = readRun()
  const initial = before === null ? null : attemptRange(before)
  if (initial === null) return null
  signal.throwIfAborted()
  try {
    using observation = await query.observeSession(initial.sessionId, { signal, projectionMode: 'none' })
    signal.throwIfAborted()
    const current = readRun()
    const range = current === null ? null : attemptRange(current)
    if (range === null || range.sessionId !== initial.sessionId || range.from !== initial.from
      || range.from < observation.inheritedEventCount) return null
    const observedTo = observation.cursor + 1
    const to = range.to === null ? observedTo : range.to + 1
    if (range.from > to || to > observedTo) return null
    return summarize(observation.events, range.from, to)
  } catch (error) {
    if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return null
    throw error
  }
}

function summarize(events: readonly SessionEvent[], from: number, to: number): SpaceTaskRunMetrics | null {
  let latestStep: SpaceTaskRunMetrics['latestStep'] = null
  let startedSteps = 0
  let completedSteps = 0
  let settledCalls = 0
  let tokens: number | null = 0
  let costUsd: number | null = 0
  for (let index = from; index < to; index++) {
    const event = events[index]
    if (event === undefined) return null
    switch (event.type) {
      case 'step/start':
        startedSteps++
        latestStep = { turn: event.data.turn, step: event.data.step, startedAt: event.time, elapsedMs: null }
        break
      case 'step/end': {
        if (latestStep?.turn !== event.data.turn || latestStep.step !== event.data.step) break
        const next = index + 1 < to ? events[index + 1] : undefined
        // Read and restart repair append interrupted closers at the last recorded timestamp.
        if (next?.type === 'turn/end' && next.data.reason.kind === 'interrupted'
          && next.time === event.time && events[index - 1]?.time === event.time) break
        completedSteps++
        const elapsedMs: number = event.time - latestStep.startedAt
        latestStep = { turn: latestStep.turn, step: latestStep.step, startedAt: latestStep.startedAt,
          elapsedMs: elapsedMs < 0 ? null : elapsedMs }
        break
      }
      case 'assistant/message':
      case 'assistant/attempt': {
        if (latestStep?.turn !== event.data.turn || latestStep.step !== event.data.step) break
        const usage = (event.type === 'assistant/message' ? event.data.usage : undefined)
          ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
        settledCalls++
        tokens = usage === undefined || tokens === null ? null : tokens + (usage.totalTokens
          ?? usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) + usage.outputTokens)
        costUsd = usage?.costUsd === undefined || costUsd === null ? null : costUsd + usage.costUsd
        break
      }
      // Other events have no step timing or settled model usage.
      default:
        break
    }
  }
  return { startedSteps, completedSteps, latestStep, tokens: settledCalls === 0 ? null : tokens,
    costUsd: settledCalls === 0 ? null : costUsd }
}
