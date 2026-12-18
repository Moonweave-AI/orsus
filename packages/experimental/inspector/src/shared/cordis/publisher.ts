/** Shared Host/Client publication of browser-safe Cordis snapshots. */

import type { Context } from '@moonweaveai/cordis'
import { singleStatePayloadBytes } from '../bridge/buffer.ts'
import { CORDIS_TREE_TOPIC } from '../bridge/messages/cordis.ts'
import type { InspectorStatePublisher } from '../bridge/publisher.ts'
import type { InspectorJsonValue } from '../json.ts'
import type { CordisTreeLimits } from './collector.ts'
import { observeCordisTree } from './observer.ts'

/**
 * Observe one Cordis runtime and retain its latest source snapshot.
 * @param ctx - Plugin context whose root is inspected.
 * @param publisher - Active Host or Client source publisher.
 * @param limits - Snapshot node limit and complete source frame byte limit.
 * @returns A disposer that stops observation and releases retained objects.
 */
export function publishCordisTree(
  ctx: Context,
  publisher: InspectorStatePublisher,
  limits: CordisTreeLimits,
): () => void {
  return observeCordisTree(ctx, (snapshot) => {
    publisher.setState(CORDIS_TREE_TOPIC, snapshot as unknown as InspectorJsonValue)
  }, { maxNodes: limits.maxNodes, maxBytes: singleStatePayloadBytes(limits.maxBytes, CORDIS_TREE_TOPIC) })
}
