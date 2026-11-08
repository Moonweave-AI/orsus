/** International social feeds backed by installed OpenCLI adapters. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'
import { socialSession } from './global-social-session.ts'

/** Read-only social timelines and personal collections. */
export const globalSocialFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('X Twitter', 'https://x.com', {
    F1: { site: 'twitter', name: 'timeline', args: { type: 'for-you' }, ...socialSession.twitter, fields: { publishedAt: 'created_at' } },
    F2: { site: 'twitter', name: 'timeline', args: { type: 'following' }, ...socialSession.twitter, fields: { publishedAt: 'created_at' } },
    F4: { site: 'twitter', name: 'trending', args: {}, ...socialSession.twitter, fields: { id: 'topic', title: 'topic' } },
    F6: { site: 'twitter', name: 'bookmarks', args: {}, ...socialSession.twitter, fields: { publishedAt: 'created_at' } },
  }),
  defineFeedSource('LinkedIn', 'https://www.linkedin.com', {
    F1: { site: 'linkedin', name: 'timeline', args: {}, ...socialSession.linkedin, fields: { publishedAt: 'posted_at' } },
  }),
  defineFeedSource('TikTok Live', 'https://www.tiktok.com', {
    F1: { site: 'tiktok', name: 'live', args: {}, ...socialSession.tiktok, fields: { id: 'url', title: 'name' } },
  }),
]
