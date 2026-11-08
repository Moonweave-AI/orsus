/** Compose native feed and item readers added during the remaining-flow implementation. */
import type { FeedRoute } from '../../routes.ts'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import { himalayasMcpJobDetail, himalayasRelatedJobs } from './jobs.ts'
import { round8NeteaseDetailRoutes } from './round8-netease.ts'
import { wave7CreatorCommunityRoutes } from './creator-community.ts'
import { travelSocialInputs, travelSocialPublicRoutes, travelSocialQyerDetail, travelSocialYelpDetail } from './travel-social.ts'
import { newsFinanceDetailRoutes, newsFinanceInputs, newsFinanceRoutes } from './news-finance.ts'
import { doubanNativePlaylistRanking } from './audio-douban.ts'
import { apNativeArticleDetail, apNativeMostReadRoute } from './ap-native-ranking.ts'

/** Fixed native collection routes. */
export const wave7Routes: readonly FeedRoute[] = [
  ...wave7CreatorCommunityRoutes, ...travelSocialPublicRoutes, ...newsFinanceRoutes, doubanNativePlaylistRanking,
  apNativeMostReadRoute,
]

/** Native collections selected by an explicit resource. */
export const wave7Inputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['Himalayas Jobs', himalayasRelatedJobs],
  ...travelSocialInputs, ...newsFinanceInputs,
]

/** Independent native source searches. */
export const wave7SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = []

/** Exact native item details. */
export const wave7DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [
  himalayasMcpJobDetail, ...round8NeteaseDetailRoutes, travelSocialQyerDetail, travelSocialYelpDetail,
  ...newsFinanceDetailRoutes, apNativeArticleDetail,
]
