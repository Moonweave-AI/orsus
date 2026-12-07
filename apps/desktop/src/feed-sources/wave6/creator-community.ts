/** Fanbox's browser-local visited-creator history and identity-checked creator summaries. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { fanboxCreatorSummary, fanboxCreatorRequest } from './fanbox-creator-summary.ts'

const ORIGIN = 'https://www.fanbox.cc'
const API = 'https://api.fanbox.cc'
const HISTORY_LIMIT = 20
const historyActor: FeedPageActor = {
  url: `${ORIGIN}/history`,
  async verifyActor(page) {
    return page.evaluate((origin) => {
      if (location.origin !== origin) throw new Error('Unexpected Fanbox history origin')
      const raw = document.querySelector('meta[name="metadata"]')?.getAttribute('content')
      if (!raw) throw new Error('Missing Fanbox account metadata')
      const data: unknown = JSON.parse(raw)
      if (!data || typeof data !== 'object' || !('apiUrl' in data) || data.apiUrl !== 'https://api.fanbox.cc'
        || !('context' in data) || !data.context || typeof data.context !== 'object'
        || !('user' in data.context) || !data.context.user || typeof data.context.user !== 'object'
        || !('userId' in data.context.user)) throw new Error('Invalid Fanbox account metadata')
      const id = data.context.user.userId
      if (id === null) return null
      if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id)) throw new Error('Invalid Fanbox account identity')
      return id
    }, ORIGIN)
  },
}

const readHistory: LocalFeedReader = async ({ page, fetch, actor }) => {
  if (!page) throw new FeedAuthRequiredError()
  const viewer = await historyActor.verifyActor(page)
  if (!viewer || (actor !== undefined && viewer !== actor)) throw new FeedAuthRequiredError()
  const ids = await page.evaluate(({ origin, limit }) => {
    if (location.origin !== origin || location.pathname !== '/history' || location.search || location.hash) {
      throw new Error('Unexpected Fanbox history page')
    }
    const raw = localStorage.getItem('visitedCreatorHistory')
    if (raw === null) return []
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value) || value.length > limit || value.some(id => typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id))
      || new Set(value).size !== value.length) throw new Error('Invalid Fanbox browser-local creator history')
    return value.map(String)
  }, { origin: ORIGIN, limit: HISTORY_LIMIT })
  const items = new Map<string, ParsedFeedItem>()
  if (ids.length) {
    const params = new URLSearchParams()
    for (const id of ids) params.append('creatorUserIds[]', id)
    const body = await fanboxCreatorRequest(fetch, 'creator.listByIds', params)
    if (!Array.isArray(body)) throw new Error('Invalid Fanbox visited creators')
    for (const row of body) {
      const item = fanboxCreatorSummary(row)
      if (!item || !ids.includes(item.id.slice('creator:'.length)) || items.has(item.id)) throw new Error('Fanbox returned an unrelated visited creator')
      items.set(item.id, { ...item, summary: `Fanbox · browser-local visited creator${item.summary ? `\n${item.summary}` : ''}` })
    }
    if (items.size !== ids.length) throw new Error('Fanbox did not resolve every visited creator')
  }
  if (await historyActor.verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
  return ids.map((id) => {
    const item = items.get(`creator:${id}`)
    if (!item) throw new Error('Missing Fanbox visited creator')
    return item
  })
}

/** History contains at most twenty visited creators from this browser partition, not viewed posts or account-synced bookmarks. */
export const wave6CreatorCommunityFeeds: readonly OpenCliFeedDescriptor[] = [defineFeedSource('Fanbox', ORIGIN, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${ORIGIN}/history`, authPage: historyActor,
    networkOrigins: [ORIGIN, API], maxRequests: 1, read: readHistory,
  },
})]
