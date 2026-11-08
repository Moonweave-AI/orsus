/** Compose the current native feed, search, and item readers. */
import type { FeedRoute } from '../../routes.ts'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import { nov7ChinaCommerceDetailRoutes } from './nov7-china-commerce.ts'
import { gitAtomCommitDetail, gitAtomCommitSearch } from './forum-search-audit.ts'
import { jobsRemainingRoutes, jobsRemainingDetailRoutes, lagouCompanyPostings } from './jobs_remaining.ts'
import { newsFinanceInputs, newsFinanceDetailRoutes } from './news_finance.ts'
import { kugouTop500Detail } from './source07-kugou.ts'
import { recoveredPublicFeeds } from './nov7-public-feeds.ts'
import { nov7VideoGamesRoutes, nov7VideoGamesInputs } from './nov7-video-games.ts'

/** Fixed provider feeds contributed by the current integration batch. */
export const wave6Routes: readonly FeedRoute[] = [...nov7VideoGamesRoutes, ...jobsRemainingRoutes, ...recoveredPublicFeeds]

/** Explicit resource readers contributed by the current integration batch. */
export const wave6Inputs: readonly (readonly [string, FeedInputAdapter])[] = [...nov7VideoGamesInputs, ...newsFinanceInputs, ['拉勾招聘', lagouCompanyPostings]]

/** Native searches contributed by the current integration batch. */
export const wave6SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [gitAtomCommitSearch]

/** Native item bodies contributed by the current integration batch. */
export const wave6DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [...nov7ChinaCommerceDetailRoutes,
  gitAtomCommitDetail, ...jobsRemainingDetailRoutes, ...newsFinanceDetailRoutes, kugouTop500Detail]
