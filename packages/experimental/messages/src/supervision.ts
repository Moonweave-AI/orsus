/** Native runtime supervision independent of browser connections and model tool calls. */
import { setTimeout as delay } from 'node:timers/promises'
import type { MessageRuntime } from './runtime.ts'

/** Deployment-selected intervals for an owned continuing native connection. */
export interface SupervisionConfig {
  /** Delay between successful native liveness checks. */
  checkIntervalMs: number
  /** Delay after an unavailable native connection before retrying. */
  retryIntervalMs: number
}
/**
 * Probe and restore the accepted native runtime until the plugin lifetime ends.
 * @param runtime - serialized native owner; replacement waits for old child exit.
 * @param limits - accepted timing configuration, read before each wait.
 * @param signal - plugin cancellation, also used to abort timer waits.
 * @param report - content-free availability transition reporting.
 * @param available - result of initial native preparation.
 * @returns after cancellation and the last admitted probe settle.
 */
export async function supervise(
  runtime: MessageRuntime, limits: () => SupervisionConfig, signal: AbortSignal,
  report: (available: boolean) => void, available: boolean,
): Promise<void> {
  while (!signal.aborted) {
    const config = limits()
    try { await delay(available ? config.checkIntervalMs : config.retryIntervalMs, undefined, { signal }) }
    catch (error) { if (cancelled(signal)) return; throw error }
    if (cancelled(signal)) return
    let next: boolean
    try { next = await runtime.probe() }
    catch (error) { if (cancelled(signal)) return; throw error }
    if (next !== available) { available = next; report(next) }
  }
}
function cancelled(signal: AbortSignal): boolean { return signal.aborted }
