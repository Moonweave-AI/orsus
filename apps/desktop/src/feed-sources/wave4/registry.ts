/** Compose bundled platform session readers. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { wave4D01Feeds } from './d01.ts'
import { wave4D02Feeds } from './d02.ts'
import { wave4D03Feeds } from './d03.ts'
import { wave4D04Feeds } from './d04.ts'
import { wave4D05Feeds } from './d05.ts'
import { wave4D06Feeds } from './d06.ts'
import { wave4D07Feeds } from './d07.ts'
import { wave4D08Feeds } from './d08.ts'
import { wave4D09Feeds } from './d09.ts'
import { wave4D10Feeds } from './d10.ts'
import { wave4D11Feeds } from './d11.ts'
import { wave4D12Feeds } from './d12.ts'
import { wave4D14Feeds } from './d14.ts'
import { wave4D15Feeds } from './d15.ts'
import { wave4D17Feeds } from './d17.ts'
import { wave4D18Feeds } from './d18.ts'
import { wave4D19Feeds } from './d19.ts'
import { wave4D20Feeds } from './d20.ts'
import { notionLibraryFeeds } from './d13-notion.ts'
import { yuqueLibraryFeeds } from './d13-yuque.ts'
import { feishuLibraryFeeds } from './d13-feishu.ts'
import { pocketCastsAccountFeeds } from './d12-pocket-account.ts'
import { ycNativeJobSearch } from './d13-yc-jobs.ts'
import { remoteOkDiscoveryFeed } from './d13-remoteok.ts'
import { levelsPublicFeeds } from './d13-levels-public.ts'
import { huodongxingFollowedFeeds } from './d13-huodongxing.ts'
import { upworkJobPageFeeds } from './d13-upwork.ts'
import { wave4D13WhatsAppFeeds } from './d13-whatsapp.ts'
import { slackThreadFeeds } from './d13-slack-threads.ts'
import { teamsThreadFeeds } from './d13-teams-threads.ts'
import { wave4D06TravelFeeds } from './d06-travel.ts'
import { wave4D06AutohomeFeeds } from './d06-autohome-following.ts'
import { autohomeForumFeeds } from './d18-autohome-forum.ts'
import { wave4D06DianpingFeeds } from './d06-dianping.ts'
import { wave4D06MeituanFeeds } from './d06-meituan.ts'
import { telegramRecommendedChannels } from './d13-telegram.ts'
import { truthSocialFeeds } from './d08-truth-social.ts'
import { wave4D11NewsFeeds } from './d11-news.ts'
import { okFollowingFeeds } from './d08-ok-following.ts'
import { nextdoorAccountFeed } from './d08-nextdoor.ts'
import { discordWebFeeds } from './d13-discord.ts'
import { weWorkRemotelyFeeds } from './d13-wwr.ts'
import { bloombergBillionairesFeed } from './d11-bloomberg-index.ts'
import { cultureRemainingFeeds } from './culture-remaining.ts'
import { amebaFollowingFeed } from './d12-ameba.ts'
import { brunchFollowingFeed } from './d12-brunch-following.ts'
import { wellfoundSavedSearchFeeds } from './d13-wellfound.ts'
import { maimaiPublicDetailFeeds } from './d13-maimai-public.ts'
import { eventbriteAccountFeeds } from './d13-eventbrite.ts'
import { apMostReadFeed } from './d11-ap-most-read.ts'
import { expediaIslandFeeds } from './d11-expedia-islands.ts'
import { amazonConsumerFeeds } from './d11-amazon.ts'
import { etsyConsumerFeeds } from './d11-etsy.ts'
import { etsyPublicFeeds } from './d11-etsy-public.ts'
import { trustpilotPublicFeeds } from './d11-trustpilot.ts'
import { googleMapsReviewFeeds } from './d11-google-maps-reviews.ts'
import { tripadvisorForumFeeds } from './d11-tripadvisor-forums.ts'
import { yelpBusinessFeeds } from './d11-yelp-business.ts'
import { dcardPublicFeeds } from './d12-dcard.ts'
import { airbnbConsumerFeeds } from './d11-airbnb.ts'
import { bookingConsumerFeeds } from './d11-booking-consumer.ts'
import { bahamutFollowingFeed } from './d12-bahamut-following.ts'
import { infoqPopularFeed } from './d11-popular.ts'
import { publisherRankingFeeds } from './d11-publisher-rankings.ts'
import { dribbbleEditorialFeed, letterboxdEditorialFeed } from './culture-editorial-native.ts'
import { matrixRoomFeeds } from './d13-matrix.ts'
import { plurkFollowingFeed } from './d12-plurk-following.ts'
import { itchFollowingFeed } from './d12-itch-following.ts'
import { mafengwoTravelFeeds } from './d06-mafengwo.ts'
import { dongchediContentFeeds } from './d06-dongchedi.ts'
import { productHuntStoreRanking } from '../product-hunt-store-rank.ts'
import { jobs51PublicRecommendationsFeed } from './d04-51job.ts'
import { benzingaTrendingFeed } from './d05-news-rank.ts'

/** Platform readers and native search/detail operations. */
export const wave4Feeds: readonly OpenCliFeedDescriptor[] = [
  ...wave4D01Feeds,
  ...wave4D02Feeds,
  ...wave4D03Feeds,
  ...wave4D04Feeds,
  ...wave4D05Feeds,
  ...wave4D06Feeds,
  ...wave4D07Feeds,
  ...wave4D08Feeds,
  ...wave4D09Feeds,
  ...wave4D10Feeds,
  ...wave4D11Feeds,
  ...wave4D12Feeds,
  ...wave4D14Feeds,
  ...wave4D15Feeds,
  ...wave4D17Feeds,
  ...wave4D18Feeds,
  ...wave4D19Feeds,
  ...wave4D20Feeds,
  ...notionLibraryFeeds,
  ...yuqueLibraryFeeds,
  ...feishuLibraryFeeds,
  ...pocketCastsAccountFeeds,
  ...wave4D13WhatsAppFeeds,
  levelsPublicFeeds,
  huodongxingFollowedFeeds,
  remoteOkDiscoveryFeed,
  ycNativeJobSearch,
  upworkJobPageFeeds,
  ...slackThreadFeeds,
  ...teamsThreadFeeds,
  ...wave4D06TravelFeeds,
  ...wave4D06AutohomeFeeds,
  ...autohomeForumFeeds,
  ...wave4D06DianpingFeeds,
  ...wave4D06MeituanFeeds,
  ...truthSocialFeeds,
  telegramRecommendedChannels,
  ...wave4D11NewsFeeds,
  bloombergBillionairesFeed,
  ...okFollowingFeeds,
  ...[nextdoorAccountFeed],
  ...discordWebFeeds,
  ...weWorkRemotelyFeeds,
  ...cultureRemainingFeeds,
  ...[amebaFollowingFeed],
  ...[brunchFollowingFeed],
  ...wellfoundSavedSearchFeeds,
  ...maimaiPublicDetailFeeds,
  ...eventbriteAccountFeeds,
  ...[apMostReadFeed],
  ...[expediaIslandFeeds],
  ...[amazonConsumerFeeds],
  ...[etsyConsumerFeeds],
  etsyPublicFeeds,
  trustpilotPublicFeeds,
  googleMapsReviewFeeds,
  tripadvisorForumFeeds,
  yelpBusinessFeeds,
  dcardPublicFeeds,
  airbnbConsumerFeeds,
  bookingConsumerFeeds,
  bahamutFollowingFeed,
  infoqPopularFeed,
  ...publisherRankingFeeds,
  letterboxdEditorialFeed,
  dribbbleEditorialFeed,
  ...matrixRoomFeeds,
  benzingaTrendingFeed,
  plurkFollowingFeed,
  itchFollowingFeed,
  mafengwoTravelFeeds,
  dongchediContentFeeds,
  jobs51PublicRecommendationsFeed,
  productHuntStoreRanking,
]
