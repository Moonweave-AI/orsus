/** Public author outboxes on compatible federated platforms. */
import type { FeedInputAdapter } from '../input-routes.ts'
import { activityPubInput } from './activitypub.ts'

/** Resource-selected author feeds, keyed by catalog name. */
export const federatedFamilyInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Pleroma Akkoma', activityPubInput],
])
