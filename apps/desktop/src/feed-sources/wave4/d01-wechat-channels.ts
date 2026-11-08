/** Public video publications and keyword search for the connected WeChat Channels Assistant creator. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { date, json, list, record, text } from './d01-transport.ts'

const origin = 'https://channels.weixin.qq.com'
const videosPath = '/platform/post/list'
const pageUrl = origin + videosPath + '?tab=post'
const creatorKey = 'finder_username'
const accountId = '[A-Za-z0-9_-]{3,80}'
const accountPattern = new RegExp('^' + accountId + '$')
const queryPattern = '[^\\u0000-\\u001f\\u007f]{1,120}'
const searchPattern = new RegExp(`^(?:${queryPattern})$`)
const contentPath = '/micro/content/cgi-bin/mmfinderassistant-bin/post/'
const actorPath = '/cgi-bin/mmfinderassistant-bin/auth/auth_data'

async function assistantData(
  sessionFetch: typeof fetch, path: string, fields: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await json(sessionFetch, origin + path, 'WeChat Channels Assistant', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json;charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
    body: JSON.stringify({ ...fields, timestamp: String(Date.now()), scene: 7, reqScene: 7 }),
  })
  const data = record(response.data)
  const baseCode = record(data.baseResp).errcode
  if ([response.errCode, baseCode].some(code => typeof code === 'number' && code >= 300330 && code < 300350)) {
    throw new FeedAuthRequiredError()
  }
  if (response.errCode !== 0 || baseCode !== undefined && baseCode !== 0) {
    throw new Error('WeChat Channels Assistant rejected the read')
  }
  return data
}

function selectedCreator(identity: Record<string, unknown>, requested?: string): string {
  const creator = record(identity.finderUser)
  const username = text(creator.finderUsername)
  if (!username || requested !== undefined && creator.uniqId !== requested) {
    throw new Error('Select the requested creator in WeChat Channels Assistant')
  }
  return username
}

async function pageCreator(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
  return page.evaluate(async ({ origin, path, key }) => {
    // The saved creator can outlive the Assistant session.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (location.origin !== origin || location.pathname !== path) return null
      const selected = localStorage.getItem(key)
      if (!selected) return null
      const store: unknown = Reflect.get(window, '_store')
      const user = store && typeof store === 'object' && 'userStore' in store ? store.userStore : undefined
      if (user && typeof user === 'object' && 'isExpired' in user) {
        if (user.isExpired === true) return null
        const finder = 'finder' in user ? user.finder : undefined
        if (user.isExpired === false && finder && typeof finder === 'object' && 'finderUsername' in finder) {
          return finder.finderUsername === selected ? selected : null
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return null
  }, { origin, path: videosPath, key: creatorKey })
}

async function readVideos(
  page: IPage | null, sessionFetch: typeof fetch | null | undefined,
  operation: 'post_list' | 'post_search_user_page', fields: Record<string, unknown>,
  selection: { publicId?: string; username?: string },
) {
  if (!page || !sessionFetch) throw new Error('A connected WeChat Channels creator is required')
  const location: unknown = await page.evaluate(() => window.location.origin + window.location.pathname)
  if (location === origin + '/login.html') throw new FeedAuthRequiredError()
  if (location !== origin + videosPath) throw new Error('WeChat Channels did not open the creator videos page')
  const creator = selectedCreator(await assistantData(sessionFetch, actorPath, {}), selection.publicId)
  if (selection.username !== undefined && selection.username !== creator) throw new FeedAuthRequiredError()
  const data = await assistantData(sessionFetch, contentPath + operation, fields)
  const videos = list(data.list, 'WeChat Channels videos')
  if (creator !== selectedCreator(await assistantData(sessionFetch, actorPath, {}), selection.publicId)) {
    throw new Error('The selected WeChat Channels creator changed')
  }
  return videos.slice(0, 20).flatMap((value) => {
    const video = record(value)
    const description = record(video.desc)
    if (typeof description.mediaType !== 'number' || typeof video.visibleType !== 'number') {
      throw new Error('Invalid WeChat Channels video')
    }
    // The assistant labels scheduled and failed posts separately from published posts.
    if (description.mediaType !== 4 || video.visibleType !== 1 || video.status === 2 || video.status === 3
      || video.handleStatus !== undefined && video.handleStatus !== 2
      || video.effectiveTime != null && video.effectiveTime !== 0 && video.effectiveTime !== '0') return []
    const id = text(video.objectId)
    const publishedAt = date(video.createTime, 1000)
    if (!/^[A-Za-z0-9_=+/-]{6,256}$/.test(id) || !publishedAt) throw new Error('Invalid WeChat Channels video identity')
    const content = text(description.description)
    return [{ id, title: text(description.shortTitle) || content.split('\n')[0]?.slice(0, 200) || id,
      publishedAt, ...(content && { content }) }]
  })
}

const publishedVideos: LocalFeedReader = ({ page, args, sessionFetch }) => {
  const requested = text(args.creator)
  if (!accountPattern.test(requested)) throw new Error('A connected WeChat Channels creator is required')
  return readVideos(page, sessionFetch, 'post_list', { currentPage: 1, pageSize: 20, userpageType: 11 }, { publicId: requested })
}

const searchPublishedVideos: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  const wording = text(args.query)
  if (!searchPattern.test(wording)) throw new Error('Invalid WeChat Channels search query')
  if (!page) throw new FeedAuthRequiredError()
  const creator = await pageCreator(page)
  if (!creator) throw new FeedAuthRequiredError()
  const items = await readVideos(page, sessionFetch, 'post_search_user_page',
    { wording, lastBuffer: '', continueFlag: false }, { username: creator })
  if (creator !== await pageCreator(page)) throw new FeedAuthRequiredError()
  return items
}

const assistantCommand = {
  driver: 'local', browser: true, args: {}, origin: pageUrl, authentication: 'required',
  networkOrigins: [origin], maxRequests: 3,
} as const satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

/** Read and search the connected creator's public published videos in the Assistant session. */
export const wechatChannelsCreatorFeed = defineFeedSource('微信视频号', origin, {
  F5: {
    ...assistantCommand,
    authCookies: { url: origin, names: ['sessionid'] },
    authStorage: { origin, names: [creatorKey] },
    input: { kind: 'account', argument: 'creator', pattern: accountId },
    parameters: [{ name: 'creator', required: true }],
    read: publishedVideos,
  },
}, {
  loginUrl: pageUrl,
  search: { flow: 'F5', command: {
    ...assistantCommand,
    authPage: { url: pageUrl, verifyActor: pageCreator },
    input: { kind: 'query', argument: 'query', pattern: queryPattern },
    parameters: [{ name: 'query', required: true }],
    read: searchPublishedVideos,
  } },
})
