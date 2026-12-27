/** Recognizes the notice that stands for a CLI worker, which the worker plugin draws as one line. */
import type { ChatWorkerInput } from '../contract/slots.ts'

/**
 * Read a message source as a CLI worker line.
 * @param source - a recorded message source.
 * @returns the worker line's facts, or undefined for any other source.
 */
export function chatWorker(source: unknown): ChatWorkerInput | undefined {
  if (typeof source !== 'object' || source === null || !('kind' in source) || source.kind !== 'cli-worker') return undefined
  const { runId, harnessId, task, state } = source as Readonly<Record<string, unknown>>
  if (typeof runId !== 'string' || typeof harnessId !== 'string' || typeof task !== 'string') return undefined
  if (state !== 'started' && state !== 'completed' && state !== 'failed' && state !== 'stopped' && state !== 'unavailable') return undefined
  return { runId, harnessId, task, event: state }
}
