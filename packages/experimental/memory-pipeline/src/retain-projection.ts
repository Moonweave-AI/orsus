/** Classify the session result from authoritative Retain receipt counters. */

import type { EngineFlushSessionResult } from '@moonweaveai/orsus-experimental-memory'
import type { FlushSessionResult } from './types.ts'

/**
 * Describe current session projection completeness without inferring old dispositions.
 * @param result - committed or replayed session flush receipt.
 * @returns status and a fixed reason for incomplete projections.
 */
export function describeRetainProjection(result: FlushSessionResult): EngineFlushSessionResult['retainProjection'] {
  if (result.derivation_failure !== undefined) return { status: 'partial', reason: 'derivation_failed' }
  if (result.session_unresolved_transition_count > 0) {
    return { status: 'partial', reason: 'unresolved_transition' }
  }
  const summary = result.session_source_summary
  if ((summary?.unresolved_source_count ?? 0) > 0) return { status: 'partial', reason: 'unresolved_source' }
  if ((summary?.unsupported_source_count ?? 0) > 0) return { status: 'partial', reason: 'unsupported_source' }
  if (summary?.schema_version === 'retain-session-sources.v2' && summary.source_only_source_count > 0) {
    return { status: 'partial', reason: 'source_only' }
  }
  if (summary === undefined || summary.unknown_prefix) return { status: 'unknown', reason: 'source_disposition_unknown' }
  return { status: 'complete' }
}
