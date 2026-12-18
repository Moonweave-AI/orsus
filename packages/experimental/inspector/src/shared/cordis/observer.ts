/** Lifecycle-driven Cordis tree publication shared by Host and Client plugin faces. */

import type { Context } from '@moonweaveai/cordis'
import type { CordisTreeSnapshot } from './snapshot.ts'
import { CordisTreeCollector, type CordisTreeLimits } from './collector.ts'

/** Receives one complete semantic snapshot after a coalesced Cordis mutation. */
export type CordisTreeSnapshotListener = (snapshot: CordisTreeSnapshot) => void

/**
 * Observe one Cordis realm and publish immutable tree replacements.
 * Initial publication failures reject setup. A failed update detaches this observer and reports stale data once.
 * @param ctx - Plugin context whose root is inspected and whose effects own listeners.
 * @param listener - Consumer of complete snapshots in the inspected realm.
 * @param limits - Snapshot node and encoded-byte limits.
 * @returns A disposer that unregisters listeners and releases retained objects.
 */
export function observeCordisTree(
  ctx: Context,
  listener: CordisTreeSnapshotListener,
  limits: CordisTreeLimits,
): () => void {
  const collector = new CordisTreeCollector(ctx.root, limits)
  let scheduled = false
  let closed = false
  const publish = (): void => {
    scheduled = false
    if (closed) return
    listener(collector.snapshot())
  }
  const schedule = (): void => {
    if (scheduled || closed) return
    scheduled = true
    queueMicrotask(() => {
      try {
        publish()
      } catch (error) {
        dispose()
        ctx.logger.warn('inspector: Cordis tree updates stopped. Reload the inspected runtime to resume.', error)
      }
    })
  }
  const disposers = [
    ctx.on('internal/plugin', schedule, { global: true }),
    ctx.on('internal/status', schedule, { global: true }),
  ]
  const dispose = (): void => {
    if (closed) return
    closed = true
    for (const dispose of disposers) dispose()
    collector.close()
  }
  try {
    publish()
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
