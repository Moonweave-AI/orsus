/** Host feed declarations for batch 01. */
import type { FeedRoute } from '../routes.ts'
import type { FeedInputAdapter } from '../input-routes.ts'

/** Public routes supplied by this batch. */
export const publicRoutes: readonly FeedRoute[] = []
/** Resource-selected adapters supplied by this batch. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
