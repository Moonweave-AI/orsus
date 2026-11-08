/** Public routes for feed batch 04. */
import type { FeedRoute } from '../routes.ts'
import type { FeedInputAdapter } from '../input-routes.ts'

/** Fixed public routes added by this batch. */
export const publicRoutes: readonly FeedRoute[] = []
/** Resource-selected routes added by this batch. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
