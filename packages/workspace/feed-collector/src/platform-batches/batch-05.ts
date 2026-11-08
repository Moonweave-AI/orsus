/** Public feeds for batch 05. */
import type { FeedInputAdapter } from '../input-routes.ts'
import type { FeedRoute } from '../routes.ts'

/** Additional anonymous routes for batch 05. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '虎嗅', flow: 'F5', url: 'https://rss.huxiu.com/' },
]
/** Additional resource-selected routes for batch 05. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
