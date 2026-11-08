/** Public feed routes loaded with the default collector. */
import { publicApiRoutes } from './public-api.ts'
import { publicRoutes } from './public-routes.ts'
import { chinaSocialRoutes } from './routes/china-social.ts'
import { articleApiRoutes } from './routes/article-api.ts'
import { scholarApiRoutes } from './routes/scholar-api.ts'
import { developerApiRoutes } from './routes/developer-api.ts'
import { marketApiRoutes } from './routes/market-api.ts'
import { jobApiRoutes } from './routes/jobs-api.ts'
import { publicRoutes as batch05Routes } from './platform-batches/batch-05.ts'
import { publicRoutes as batch06Routes } from './platform-batches/batch-06.ts'
import { wave1Routes } from './platform-batches/wave1/registry.ts'
import { wave2Routes } from './platform-batches/wave2/registry.ts'
import { wave3Routes } from './platform-batches/wave3/registry.ts'

import { isLegacyFeedFlowExcluded } from './legacy-flow-exclusions.ts'
import { wave4Routes } from './platform-batches/wave4/registry.ts'
import { wave5Routes } from './platform-batches/wave5/registry.ts'
import { wave6Routes } from './platform-batches/wave6/registry.ts'
import { wave7Routes } from './platform-batches/wave7/registry.ts'
import type { FeedFlow, ParsedFeedItem } from './types.ts'

/** One platform-hosted stream and its optional response parser. */
export interface FeedRoute {
  sourceName: string
  flow: FeedFlow
  url: string
  /** JSON request for a read-only first-party feed served through POST. */
  postJson?: string
  /** Product identification required by this provider. */
  userAgent?: string
  /** Permit one alternate-family GET after a direct TLS connection reset. */
  alternateAddressOnReset?: true
  parse?: (body: string) => readonly ParsedFeedItem[]
  /** Bounded requests for feeds whose items require another provider document. */
  read?: {
    readonly origins: readonly string[]
    readonly maxRequests: number
    /** Permit one alternate-family GET per transport reset within the request budget. */
    readonly alternateAddressOnReset?: true
    collect(fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]>
  }
}

/** Fixed endpoints indexed by catalog source and feed type. */
const legacyRouteEntries: readonly FeedRoute[] = [
  ...publicRoutes, ...publicApiRoutes, ...chinaSocialRoutes,
  ...articleApiRoutes, ...jobApiRoutes, ...marketApiRoutes, ...scholarApiRoutes, ...developerApiRoutes,
  ...batch05Routes, ...batch06Routes, ...wave1Routes, ...wave2Routes, ...wave3Routes,
]

/** One active fixed endpoint per source and flow, with newer readers taking precedence. */
export const routes: readonly FeedRoute[] = [...new Map([...legacyRouteEntries.filter(route => !isLegacyFeedFlowExcluded('host-fixed', route.sourceName, route.flow)), ...wave4Routes, ...wave5Routes, ...wave6Routes, ...wave7Routes].map(route => [`${route.sourceName}/${route.flow}`, route])).values()]
