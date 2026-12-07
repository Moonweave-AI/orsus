/** Reads the test run a tool result publishes in its `meta.testRun`. */
import type { SessionEvent } from '@moonweaveai/cantilune-session'
import type { WorkspaceTestRun } from './types.ts'

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * The test run one settled tool result published.
 * @param event - the appended `tool/result` event.
 * @returns the run with the event's sequence, or undefined when the result carries no well-formed `meta.testRun`.
 */
export function testRunOf(event: SessionEvent<'tool/result'>): WorkspaceTestRun | undefined {
  const { meta } = event.data
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
  const run = meta['testRun']
  if (typeof run !== 'object' || run === null || Array.isArray(run)) return undefined
  const { passed, failed, skipped, command } = run
  if (!isCount(passed) || !isCount(failed) || (skipped !== undefined && !isCount(skipped))) return undefined
  return {
    passed, failed, skipped: skipped ?? 0, seq: event.seq,
    ...typeof command === 'string' && command !== '' ? { command } : {},
  }
}
