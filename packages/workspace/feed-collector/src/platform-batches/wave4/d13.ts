/** Author-selected discussions and publisher-owned product changelogs. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { nowcoderDiscussions } from '../wave3/c15.ts'
import { changelogDetail, changelogInputs, changelogSearch } from './d13-changelog.ts'
import { eventbritePopular, eventbritePublicDetail, eventbritePublicInputs, eventbritePublicSearch } from './d13-eventbrite.ts'
import { glassdoorBowlPosts, glassdoorJobSearch } from './d13-glassdoor.ts'
import { d13JobDetailRoutes, d13JobSearchRoutes, glassdoorEmployerRank, himalayasCompanyUpdates, himalayasSalaryRank, lagouCampusRank, linkedInCompanyJobs } from './d13-jobs.ts'
import { himalayasPopularRoles, indeedDemandInput, indeedDemandRank, linkedInRisingRoles, ycActiveJobs, ycJobDetail } from './d13-job-discovery.ts'
import { levelsCompanyJobs, levelsJobDetail, levelsJobSearch, levelsSalaryRank } from './d13-levels.ts'
import { nowcoderTopicUpdates } from './d13-nowcoder.ts'

const NOWCODER_SOURCE = '牛客求职讨论流'
const NOWCODER_API = 'https://gw-c.nowcoder.com'
const DISCUSSION_ID = /^[1-9][0-9]{0,19}$/
/** Native public rankings for the wave 4 work and jobs sources. */
export const wave4D13Routes: readonly FeedRoute[] = [levelsSalaryRank, himalayasSalaryRank, glassdoorEmployerRank,
  lagouCampusRank, eventbritePopular, indeedDemandRank, ycActiveJobs, linkedInRisingRoles]

/** Public flows for selected authors and publisher feeds. */
export const wave4D13Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  [NOWCODER_SOURCE, nowcoderDiscussions],
  ['Himalayas Jobs', himalayasCompanyUpdates],
  ['Indeed', indeedDemandInput],
  ['Levels.fyi', levelsCompanyJobs],
  ['LinkedIn Jobs', linkedInCompanyJobs],
  ['Eventbrite', eventbritePublicInputs],
  ['官方产品Changelog', changelogInputs],
])

/** Secondary public selections for sources with multiple resource flows. */
export const wave4D13TopicInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  [NOWCODER_SOURCE, nowcoderTopicUpdates], ['Himalayas Jobs', himalayasPopularRoles], ['Glassdoor', glassdoorBowlPosts],
])

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function nowcoderData(body: string): Record<string, unknown> {
  const payload = record(JSON.parse(body))
  if (payload.success !== true || payload.code !== 0) throw new Error('Invalid Nowcoder discussion response')
  return record(payload.data)
}

function discussionUrl(id: string): string {
  return `https://www.nowcoder.com/discuss/${id}`
}

/** First-party keyword search for public discussions, jobs, events, and changelogs. */
export const wave4D13SearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: NOWCODER_SOURCE,
  flow: 'F3',
  resolve: () => new URL('/api/sparta/pc/search', NOWCODER_API),
  postJson: query => JSON.stringify({ query, type: 'post', page: 1, pageSize: 20 }),
  parse(body) {
    const rows = nowcoderData(body).records
    if (!Array.isArray(rows)) throw new Error('Invalid Nowcoder discussion search')
    const items = new Map<string, ParsedFeedItem>()
    for (const value of rows) {
      const row = record(value)
      const post = record(row.contentData)
      const id = typeof post.id === 'string' ? post.id : Number.isSafeInteger(post.id) ? String(post.id) : ''
      const title = typeof post.title === 'string' ? post.title.trim() : ''
      if (row.contentType !== 250 || post.entityType !== 8 || post.beMyOnly === true || !DISCUSSION_ID.test(id) || !title
        || items.has(id)) continue
      items.set(id, { id, title, url: discussionUrl(id) })
      if (items.size >= 20) break
    }
    return [...items.values()]
  },
}, ...d13JobSearchRoutes, changelogSearch, levelsJobSearch, eventbritePublicSearch, glassdoorJobSearch]

/** Retrieve publisher bodies for retained discussions, jobs, events, and changelogs. */
export const wave4D13DetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: NOWCODER_SOURCE,
  resolve(item) {
    if (!DISCUSSION_ID.test(item.id) || item.url !== discussionUrl(item.id)) return undefined
    return new URL(`/api/sparta/detail/content-data/detail/${item.id}`, NOWCODER_API)
  },
  parse(body, item) {
    const post = nowcoderData(body)
    if (String(post.id) !== item.id || post.entityType !== 8 || post.beMyOnly === true
      || record(post.showMessage).showContent !== true) return undefined
    const text = typeof post.richText === 'string' ? post.richText : post.content
    return typeof text === 'string' && text.trim() ? { text, format: 'html' } : undefined
  },
}, ...d13JobDetailRoutes, changelogDetail, levelsJobDetail, eventbritePublicDetail, ycJobDetail]
