/** Desktop session feeds for wave 2 group b11. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { linkedInRecommendedJobs, linkedInSavedJobs } from '../wave4/d13-linkedin-jobs.ts'
import { upworkBestMatches, upworkSavedJobs, upworkSavedSearchUpdates } from '../wave4/d13-upwork.ts'

const query = { kind: 'query', argument: 'query', pattern: '\\S.{0,79}' } as const
const account = { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9._]{1,30}' } as const
const job = { id: 'id', title: 'title', url: 'url' } as const
const posted = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedOn' } as const

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('淘宝', 'https://www.taobao.com', {
    F4: { site: 'taobao', name: 'search', args: { sort: 'sale', limit: 20 }, input: query, fields: { id: 'item_id', title: 'title', url: 'url' } },
    F6: { site: 'taobao', name: 'cart', args: { limit: 20 }, fields: { id: 'index', title: 'title' } },
  }),
  defineFeedSource('闲鱼', 'https://www.goofish.com', {
    F1: { site: 'xianyu', name: 'search', args: { limit: 20 }, input: query, fields: { id: 'item_id', title: 'title', url: 'url' } },
  }),
  defineFeedSource('Instagram Reels', 'https://www.instagram.com', {
    F1: { site: 'instagram', name: 'explore', args: { limit: 20 }, fields: { id: 'rank', title: 'caption' } },
    F2: { site: 'instagram', name: 'following', args: { limit: 20 }, input: account, fields: { id: 'username', title: 'name' } },
    F5: { site: 'instagram', name: 'user', args: { limit: 20 }, input: account, fields: { id: 'index', title: 'caption', publishedAt: 'date' } },
  }),
  defineFeedSource('TikTok Live', 'https://www.tiktok.com', {
    F2: { site: 'tiktok', name: 'following', args: { limit: 20 }, fields: { id: 'username', title: 'name', url: 'url' } },
  }),
  defineFeedSource('Amazon', 'https://www.amazon.com', {
    F1: { site: 'amazon', name: 'movers-shakers', args: { limit: 20 }, fields: { id: 'asin', title: 'title' } },
  }),
  defineFeedSource('Product Hunt商店发现', 'https://www.producthunt.com', {
    F4: { site: 'producthunt', name: 'browse', args: { category: 'shopping', limit: 20 }, fields: { id: 'url', title: 'name', url: 'url' } },
  }),
  defineFeedSource('BOSS直聘职位流', 'https://www.zhipin.com', {
    F1: { site: 'boss', name: 'search', args: { city: '北京', limit: 15 }, fields: { id: 'security_id', title: 'name', url: 'url' } },
  }),
  defineFeedSource('Indeed', 'https://www.indeed.com', {
    F1: { site: 'indeed', name: 'search', args: { sort: 'relevance', limit: 15 }, input: query, fields: job },
    F5: { site: 'indeed', name: 'search', args: { sort: 'date', fromage: '1', limit: 15 }, input: query, fields: job },
  }),
  defineFeedSource('LinkedIn Jobs', 'https://www.linkedin.com', {
    F1: linkedInRecommendedJobs,
    F2: { site: 'linkedin', name: 'jobs-preferences', args: {}, fields: { id: 'preferences_url', title: 'job_alerts', url: 'alerts_url' } },
    F4: { site: 'linkedin', name: 'search', args: { location: 'United States', limit: 10 }, input: query, fields: { title: 'title', url: 'url', publishedAt: 'listed' } },
    F6: linkedInSavedJobs,
  }),
  defineFeedSource('Upwork', 'https://www.upwork.com', {
    F1: upworkBestMatches,
    F2: upworkSavedSearchUpdates,
    F4: { site: 'upwork', name: 'search', args: { sort: 'relevance' }, input: query, fields: posted },
    F5: { site: 'upwork', name: 'feed', args: { tab: 'most-recent', limit: 20 }, fields: posted },
    F6: upworkSavedJobs,
  }, { loginUrl: 'https://www.upwork.com/ab/account-security/login' }),
]
