/** Compose the current platform-specific browser readers. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { commerceAccountProviderFeeds } from './commerce-account-providers.ts'
import { etsyBestsellerFeed } from './etsy-bestsellers.ts'
import { misskeyRecommendationFeed } from './federated-accounts.ts'
import { wave6ChinaTravelFeeds } from './china-travel.ts'
import { youtubeAtomNativeFeed } from './youtube-atom-native.ts'

import { wave6Source07Feeds } from './source07.ts'

import { wave6CreatorCommunityFeeds } from './creator-community.ts'

import { nov7EpicPublisherFeed } from './nov7-epic-publisher.ts'

import { globalCommerceFeeds, expediaFanRecommendationFeeds } from './global-commerce.ts'

/** Browser readers contributed by the current integration batch. */
export const wave6Feeds: readonly OpenCliFeedDescriptor[] = [
  misskeyRecommendationFeed, ...wave6ChinaTravelFeeds, ...wave6Source07Feeds, ...wave6CreatorCommunityFeeds,
  nov7EpicPublisherFeed, ...globalCommerceFeeds, expediaFanRecommendationFeeds, etsyBestsellerFeed,
  ...commerceAccountProviderFeeds, youtubeAtomNativeFeed,
]
