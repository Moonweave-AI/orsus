/** Read-only readiness check for the owner-local GPU test. */

import type { ChannelOpener } from '../../src/channel.ts'
import type { ComfyResponse, ComfyTransport } from '../../src/transport.ts'

/**
 * Wait for ComfyUI to serve its system stats, then call the GPU test once.
 * @param open - opens the readiness probe's channel through the environment relay.
 * @param signal - bounds startup and aborts a pending probe.
 * @param wait - waits between probes and rejects when the wait is aborted.
 * @param run - submits the test's workflow after the readiness channel closes.
 * @returns the workflow's result.
 * @throws when startup fails or the workflow fails.
 */
export async function runWhenComfyuiReady<T>(
  open: ChannelOpener, signal: AbortSignal, wait: (signal: AbortSignal) => Promise<void>, run: () => Promise<T>,
): Promise<T> {
  const channel = await open(signal)
  try {
    await waitForComfyui(channel.transport, signal, wait)
  } finally {
    await channel.close()
  }
  signal.throwIfAborted()
  return run()
}

async function waitForComfyui(
  transport: ComfyTransport, signal: AbortSignal, wait: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  for (;;) {
    signal.throwIfAborted()
    let response: ComfyResponse
    try {
      response = await transport({ method: 'GET', path: '/system_stats' }, signal)
    } catch (error) {
      if (signal.aborted) throw new Error('ComfyUI startup did not complete.', { cause: error })
      await wait(signal)
      continue
    }
    signal.throwIfAborted()
    if (response.status === 200) return
    if (response.status !== 503) throw new Error(`ComfyUI system stats returned HTTP ${response.status}.`)
    await wait(signal)
  }
}
