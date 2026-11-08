/** Feed scope and permission gaps retained after reviewing the bundled readers. */
import type { FeedFlow } from './types.ts'

/** One feed whose requested access or scope remains unresolved. */
export interface HeldFeedFlow {
  sourceName: string
  flow: FeedFlow
  reason: 'paid' | 'scope'
  /** Dataset exposed by a narrower reader and the portion of the requested flow still missing. */
  partialReason?: string
}

/** Cooperation, paid access, and scope-correction flows. */
export const heldFeedFlows: readonly HeldFeedFlow[] = []
