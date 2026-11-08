/** Saved Investing.com instruments from the provider's regional account sessions. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { investingSavedInstrumentFeeds } from '../wave6/asia_sources.ts'

/** Desktop readers for wave 5 batch e06. BOSS interested jobs do not supply its following flow. */
export const wave5E06Feeds: readonly OpenCliFeedDescriptor[] = investingSavedInstrumentFeeds
