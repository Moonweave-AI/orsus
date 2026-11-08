/** Public feeds for wave 3 group c12. Hot column authors are not the article ranking. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = []

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
