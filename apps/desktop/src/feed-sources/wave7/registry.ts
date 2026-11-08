/** Compose native browser readers added during the remaining-flow implementation. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { chinaCommerceRecommendFollowFeeds } from './china-commerce-recommend-follow.ts'
import { wave7CreatorCommunityFeeds } from './creator-community.ts'
import { ebaySavedSearchAlertFeed, ebayWatchlistFeed, epicNewsletterFeed } from './ebay-epic-native.ts'
import { wave7JobsFeeds } from './jobs.ts'
import { wave7JobAlertFeeds } from './jobs-mails.ts'
import { wave7NewsFinanceFeeds } from './news-finance.ts'
import { ssrnArchivedDownloadFeed } from './retired-migrations.ts'
import { tiktokLiveRankingsFeed } from './tiktok-live-rankings.ts'
import { travelSocialFeeds } from './travel-social.ts'
import { xianyuFollowedSellerFeeds } from './xianyu-followed-seller.ts'
import { snapchatFriendsFeed } from './snapchat-friends.ts'
import { indeedLagouFeeds } from './indeed-lagou.ts'
import { facebookWatchFollowingFeed } from './facebook-watch-following.ts'
import { lagouSubscribedCompanyFeed } from './lagou-subscription-updates.ts'
import { wave7AngelListFeeds } from './angellist.ts'
import { dewuXianyuDiscoveryFeeds } from './dewu-xianyu-discovery.ts'
import { qingtingSubscribedAlbumFeed } from './audio-qingting.ts'

/** Source-specific readers with native account, membership and item identities. */
export const wave7Feeds: readonly OpenCliFeedDescriptor[] = [
  ...chinaCommerceRecommendFollowFeeds, ebayWatchlistFeed, ...wave7JobsFeeds,
  ...wave7NewsFinanceFeeds, ssrnArchivedDownloadFeed, ...wave7CreatorCommunityFeeds,
  ...wave7JobAlertFeeds, tiktokLiveRankingsFeed, ...travelSocialFeeds,
  epicNewsletterFeed, ebaySavedSearchAlertFeed, ...xianyuFollowedSellerFeeds, snapchatFriendsFeed, ...indeedLagouFeeds,
  facebookWatchFollowingFeed, lagouSubscribedCompanyFeed, ...wave7AngelListFeeds, ...dewuXianyuDiscoveryFeeds,
  qingtingSubscribedAlbumFeed,
]
