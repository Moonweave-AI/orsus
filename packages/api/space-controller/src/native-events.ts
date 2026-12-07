/** Attempt-bounded live and persisted native Session observations. @module dsh-api-space-controller/native-events */

import type { NativeAgencyContext } from '@moonweaveai/cantilune-cantilune-tools'
import { NativeAgencyError } from '@moonweaveai/cantilune-cantilune-tools'
import { SessionId } from '@moonweaveai/cantilune-session'
import type SessionQueryEngine from '@moonweaveai/cantilune-session-query'
import type SpaceRegistry from '@moonweaveai/cantilune-space'
import type { RunRecord } from '@moonweaveai/cantilune-space/types'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'

type Run = RunRecord & { readonly id: string }

/** Reject unknown attempt limits rather than including another conversation's history. */
function sessionRange(run: Run): { from: number; to: number | null; sessionId: string } {
  if (run.sessionId === null || run.sessionSeqFrom === null) {
    throw new NativeAgencyError('agency/runtime-unavailable', 'this attempt has no recorded Session event range')
  }
  const from = run.sessionSeqFrom
  const to = run.sessionSeqTo
  if (!Number.isSafeInteger(from) || from < 0 || to !== null && (!Number.isSafeInteger(to) || to < from)) {
    throw new NativeAgencyError('agency/runtime-unavailable', 'this attempt has an invalid recorded Session event range')
  }
  if (to === null && (run.endedAt !== null || run.phase === 'submitted' || run.phase === 'failed' || run.phase === 'cancelled')) {
    throw new NativeAgencyError('agency/runtime-unavailable', 'this closed attempt has no recorded final Session event sequence')
  }
  return { from, to, sessionId: run.sessionId }
}

/** Detach validated Session data into the native tool's JSON result. */
function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new NativeAgencyError('agency/runtime-unavailable', 'the Session event cannot be represented as lossless JSON')
  return result as JsonValue
}

/**
 * Read only events produced by one attempt, including after its Session leaves memory.
 * Callers authorize the attempt authorizer, task, and every pinned input before and after awaiting this reader.
 * Both persisted sequence limits are inclusive. A closed attempt needs both; an active attempt uses one immutable current cut.
 * @param query - supported live-preferred Session observation service.
 * @param registry - current attempt lookup, rechecked after asynchronous Session loading.
 * @returns bounded runtime-event callback; offsets are relative to the attempt's first event.
 */
export function createNativeRuntimeEvents(query: Pick<SessionQueryEngine, 'observeSession'>,
  registry: Pick<SpaceRegistry, 'getRun'>): NonNullable<NativeAgencyContext['runtimeEvents']> {
  return async (run, request) => {
    request.signal.throwIfAborted()
    const before = sessionRange(registry.getRun(run.id))
    if (run.sessionId !== before.sessionId) throw new NativeAgencyError('agency/runtime-unavailable', 'the attempt Session changed; observe it again')
    using observation = await query.observeSession(SessionId(before.sessionId), { signal: request.signal, projectionMode: 'none' })
    request.signal.throwIfAborted()
    const current = registry.getRun(run.id)
    const range = sessionRange(current)
    if (range.sessionId !== before.sessionId || range.from !== before.from) {
      throw new NativeAgencyError('agency/runtime-unavailable', 'the attempt Session range changed; observe it again')
    }
    const observedTo = Number(observation.cursor) + 1
    if (range.from > observedTo || range.to !== null && range.to >= observedTo) {
      throw new NativeAgencyError('agency/runtime-unavailable', 'the Session log has not reached the recorded attempt range; retry observation')
    }
    const to = range.to === null ? observedTo : range.to + 1
    const total = to - range.from
    const start = range.from + Math.min(request.offset, total)
    const end = Math.min(to, start + request.limit)
    const items = start === end ? [] : observation.events.slice(start, end).map(event => json({
      attemptId: current.id, sessionId: range.sessionId, event,
    }))
    return { items, total }
  }
}
