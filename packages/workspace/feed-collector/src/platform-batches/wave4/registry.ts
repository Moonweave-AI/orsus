/** Compose verified platform readers and provider-native operations. */
import type { FeedRoute } from '../../routes.ts'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { RegisteredNativeFeedSearchRoute, RegisteredNativeFeedDetailRoute } from '../../public-api.ts'
import { chinesePublisherInputs } from '../../routes/china-publishers.ts'
import { chineseJobInputs, chineseJobRoutes } from '../../routes/china-jobs.ts'
import { maimaiSocialDetails, maimaiSocialInputs, maimaiSocialRoutes } from '../../routes/maimai-social.ts'
import { aclVolumeAwards, cvfAwardPaperSearch, cvfBestPapers, neuripsBestPapers, pmlrIcmlAwards } from './d10-proceedings-awards.ts'
import { acmSigcommAwardDetail, acmSigcommAwardRoute } from './d10-acm-sigcomm-awards.ts'
import { openReviewOutstandingAwardDetail, openReviewOutstandingAwardRoute } from './d10-openreview-awards.ts'
import { yelpTalkDetail, yelpTalkInputs, yelpTalkSearch } from './d11-yelp-talk.ts'
import { wyssLabPopularDetail, wyssLabPopularInput } from './d11-wyss-mostread.ts'
import { cmsFeedInput } from '../../routes/cms-feeds.ts'
import { figsharePublicRanking } from '../../routes/repository-native.ts'
import { wave4D01Inputs, wave4D01Routes, wave4D01SearchRoutes, wave4D01DetailRoutes } from './d01.ts'
import { wave4D03Inputs, wave4D03Routes, wave4D03SearchRoutes, wave4D03DetailRoutes } from './d03.ts'
import { wave4D04SearchRoutes, wave4D04DetailRoutes, wave4D04Routes, wave4D04Inputs, wave4D04WishlistInputs } from './d04.ts'
import { cointelegraphMostReadRoute } from './d05-crypto-mostread.ts'
import { blockworksMarketCapRanking } from './d11-finance.ts'
import { marketWatchMostPopularRoute } from './d05-news-rank.ts'
import { wave4D05Routes, wave4D05NativeSearch, wave4D05Inputs, wave4D05TopicInputs, wave4D05NativeDetails } from './d05.ts'
import { meituanBlackPearlInputs } from './d06-meituan-blackpearl.ts'
import { ctripRankingInputs } from './d06-ctrip-ranking.ts'
import { wave4D06Routes, wave4D06Inputs } from './d06.ts'
import { wave4D07Routes, wave4D07Inputs, wave4D07SearchRoutes, wave4D07DetailRoutes } from './d07.ts'
import { wave4D08Routes, wave4D08Inputs, wave4D08Search, wave4D08Details, wave4D08NextdoorInputs } from './d08.ts'
import { selectedCommunityDetails, selectedCommunityInputs } from './d09-selected-communities.ts'
import { hackerNewsTopRoutes } from './d09-hn-top.ts'
import { wave4D09Inputs, wave4D09RankingInputs, wave4D09Routes, wave4D09SearchRoutes, wave4D09DetailRoutes } from './d09.ts'
import { wave4D10Routes, wave4D10Inputs, wave4D10NativeDetails, wave4D10NativeSearch } from './d10.ts'
import { wave4D11CommerceRankingInputs } from './d11-commerce-rankings.ts'
import { caixinHotNewsDetails, caixinNewsSearch, nikkeiPopularDetails, wave4D11PopularRoutes } from './d11-popular.ts'
import { engadgetBestOf2026, engadgetAwardDetails } from './d11-engadget-awards.ts'
import { cctv13PopularPrograms, cctv13PopularProgramDetails } from './d11-cctv.ts'
import { steamDbWeeklyRankRoute } from './d12-steamdb.ts'
import { guardianMostReadRoutes } from './d11-guardian-mostread.ts'
import { wave4D11NewsInputs, wave4D11NewsSearchRoutes, wave4D11NewsRoutes, wave4D11NewsDetailRoutes } from './d11-news.ts'
import { wave4D11YelpInputs, wave4D11YahooInputs, wave4D11Inputs, wave4D11Routes, wave4D11SearchRoutes, wave4D11DetailRoutes, wave4D11FinancePublisherInputs } from './d11.ts'
import { wave4D12Routes, wave4D12SearchRoutes, wave4D12DetailRoutes, wave4D12Inputs } from './d12.ts'
import { wave4D13Routes, wave4D13Inputs, wave4D13TopicInputs, wave4D13SearchRoutes, wave4D13DetailRoutes } from './d13.ts'
import { wave4D16Routes, wave4D16SearchRoutes, wave4D16DetailRoutes } from './d16.ts'
import { wave4D19Inputs } from './d19.ts'
import { semanticPublicDetailRoutes, semanticPublicF1Routes, semanticPublicF2Inputs } from './semantic-public-f1f2.ts'

/** Fixed provider feeds. */
export const wave4Routes: readonly FeedRoute[] = [...wave4D01Routes, ...wave4D03Routes, ...wave4D04Routes, ...wave4D05Routes,
  cointelegraphMostReadRoute, marketWatchMostPopularRoute, ...wave4D06Routes, ...wave4D07Routes, ...wave4D08Routes,
  ...wave4D09Routes, ...hackerNewsTopRoutes, ...wave4D10Routes, ...wave4D11NewsRoutes, ...wave4D11PopularRoutes,
  ...guardianMostReadRoutes, ...wave4D11Routes, ...wave4D12Routes, ...wave4D13Routes, ...wave4D16Routes,
  ...semanticPublicF1Routes, ...chineseJobRoutes, ...maimaiSocialRoutes, neuripsBestPapers, cvfBestPapers,
  pmlrIcmlAwards, openReviewOutstandingAwardRoute, acmSigcommAwardRoute, cctv13PopularPrograms,
  steamDbWeeklyRankRoute, engadgetBestOf2026, blockworksMarketCapRanking]

/** Per-flow resource readers, retained without source-level overwrites. */
export const wave4Inputs: readonly (readonly [string, FeedInputAdapter])[] = [...wave4D01Inputs, ...wave4D03Inputs, ...wave4D04Inputs, ...wave4D04WishlistInputs, ...wave4D05Inputs, ...wave4D05TopicInputs, ...wave4D06Inputs, ...ctripRankingInputs, ...meituanBlackPearlInputs, ...wave4D07Inputs, ...wave4D08Inputs, ...wave4D08NextdoorInputs, ...wave4D09Inputs, ...wave4D09RankingInputs, ...wave4D10Inputs, ['Figshare', figsharePublicRanking], ['ACL Anthology', aclVolumeAwards], ...wave4D11CommerceRankingInputs, ...wave4D11NewsInputs, ...wave4D11YelpInputs, ...yelpTalkInputs, ['高校实验室公告', wyssLabPopularInput], ...wave4D11YahooInputs, ...wave4D11Inputs, ...wave4D11FinancePublisherInputs, ...wave4D12Inputs, ...wave4D13Inputs, ...wave4D13TopicInputs, ...wave4D19Inputs, ...semanticPublicF2Inputs, ...chinesePublisherInputs, ...chineseJobInputs, ...maimaiSocialInputs, ...selectedCommunityInputs, ['博客CMS公开API', cmsFeedInput]]

/** Provider-native search operations. */
export const wave4SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [...wave4D01SearchRoutes,
  ...wave4D03SearchRoutes, ...wave4D04SearchRoutes, ...wave4D05NativeSearch, ...wave4D07SearchRoutes, ...wave4D08Search,
  ...wave4D09SearchRoutes, ...wave4D10NativeSearch, cvfAwardPaperSearch, yelpTalkSearch, caixinNewsSearch,
  ...wave4D11NewsSearchRoutes, ...wave4D11SearchRoutes, ...wave4D12SearchRoutes, ...wave4D13SearchRoutes, ...wave4D16SearchRoutes]

/** Provider-native item detail operations. */
export const wave4DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [...wave4D01DetailRoutes,
  ...wave4D03DetailRoutes, ...wave4D04DetailRoutes, ...wave4D05NativeDetails, ...wave4D07DetailRoutes, ...wave4D08Details,
  ...wave4D09DetailRoutes, ...wave4D10NativeDetails, openReviewOutstandingAwardDetail, acmSigcommAwardDetail,
  yelpTalkDetail, wyssLabPopularDetail, ...wave4D11NewsDetailRoutes, cctv13PopularProgramDetails, engadgetAwardDetails,
  nikkeiPopularDetails, caixinHotNewsDetails, ...wave4D11DetailRoutes, ...wave4D12DetailRoutes,
  ...wave4D13DetailRoutes, ...wave4D16DetailRoutes, ...semanticPublicDetailRoutes, ...selectedCommunityDetails,
  ...maimaiSocialDetails]
