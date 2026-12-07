/** VK Clips Trends and Following from their native mobile web views. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type FeedCommand, type FeedPageActor } from '../../feed-descriptor.ts'

const MOBILE = 'https://m.vk.ru'
const VK = 'https://vk.ru'
const API = 'https://web.api.vk.ru'
const LIMIT = 20
const POLLS = 88
const trends = { path: '/clips_trends', method: '/method/shortVideo.getRecom', screen: 'clips_tab_trends' }
const following = { path: '/clips/subscriptions', method: '/method/shortVideo.getSubscriptionsShortVideos', screen: 'clips' }

const mobileActor: FeedPageActor = {
  url: `${MOBILE}/`,
  async verifyActor(page) {
    return page.evaluate((origin) => {
      if (location.origin !== origin) return null
      const state: unknown = Reflect.get(globalThis, 'vk')
      const id: unknown = state && typeof state === 'object' && 'id' in state ? state.id : undefined
      return (typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
        || (typeof id === 'string' && /^[1-9][0-9]{0,15}$/.test(id)) ? String(id) : null
    }, MOBILE)
  },
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function followedOwners(response: Record<string, unknown> | undefined, actor: string): Set<number> {
  const owners = new Set<number>()
  for (const [kind, candidates] of [['profile', response?.profiles], ['group', response?.groups]] as const) {
    if (!Array.isArray(candidates)) continue
    for (const value of candidates) {
      const entry = record(value)
      const id = entry?.id
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || (kind === 'profile' && String(id) === actor)) continue
      if (kind === 'profile' && (entry?.friend_status === 1 || entry?.friend_status === 3)) owners.add(id)
      if (kind === 'group' && (entry?.is_member === 1 || entry?.is_member === true)) owners.add(-id)
    }
  }
  return owners
}

function clips(payload: unknown, actor?: string): ParsedFeedItem[] {
  const response = record(record(payload)?.response)
  const items = record(response?.feed)?.items
  if (!Array.isArray(items)) throw new Error('Invalid VK Clips feed')
  const owners = actor ? followedOwners(response, actor) : undefined
  const output = new Map<string, ParsedFeedItem>()
  for (const value of items) {
    const row = record(value)
    const clip = record(row?.item)
    if (!clip || (row?.type !== 'short_video_full_legacy' || clip.type !== 'short_video')
      && !(actor && row?.type === 'short_video_full')) continue
    const { id, owner_id: owner, date } = clip
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0
      || typeof owner !== 'number' || !Number.isSafeInteger(owner) || owner === 0 || (owners && !owners.has(owner))) continue
    const identity = `${owner}_${id}`
    const description = text(clip.description)?.slice(0, 8000)
    const title = (text(clip.title) ?? description)?.slice(0, 300)
    if (!title || output.has(identity)) continue
    const publishedAt = typeof date === 'number' && Number.isSafeInteger(date) && date > 0 && date < 1e10
      ? new Date(date * 1000).toISOString() : undefined
    output.set(identity, { id: identity, title, url: `${VK}/clip${identity}`, ...(publishedAt && { publishedAt }),
      ...(description && { content: { format: 'text', text: description } }) })
    if (output.size === LIMIT) break
  }
  if (items.length && !output.size && !actor) throw new Error('VK Clips Trends returned no recognized clips')
  return [...output.values()]
}

async function readClips(page: IPage | null, view: typeof trends, actor?: string): Promise<ParsedFeedItem[]> {
  if (!page?.readNetworkCapture || !await page.startNetworkCapture?.(view.method)) throw new Error('VK Clips capture unavailable')
  await page.goto(MOBILE + view.path)
  for (let attempt = 0; attempt < POLLS; attempt++) {
    const selected = await page.evaluate(({ origin, path, screen }) => {
      const state: unknown = Reflect.get(globalThis, 'cur')
      return location.origin === origin
      && (location.pathname === path || location.pathname.startsWith(path + '/')
        && /^clip-?[1-9][0-9]*_[1-9][0-9]*$/.test(location.pathname.slice(path.length + 1)))
      && !!state && typeof state === 'object' && 'screen' in state && state.screen === screen
    }, { origin: MOBILE, path: view.path, screen: view.screen })
    if (selected) {
      for (const value of await page.readNetworkCapture({ retainIncomplete: true })) {
        const response = record(value)
        const url = typeof response?.url === 'string' ? URL.parse(response.url) : null
        if (url?.origin !== API || url.pathname !== view.method || response?.method !== 'POST' || response.captureComplete !== true
          || response.requestBodyTruncated !== false || typeof response.requestBodyPreview !== 'string') continue
        const request = new URLSearchParams(response.requestBodyPreview)
        if (request.get('page_anchor') || (view === trends && request.get('ref') !== 'clips_trends_tab')
          || (view === following && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(request.get('count') ?? ''))) continue
        if (actor && response.responseStatus === 401) throw new FeedAuthRequiredError()
        if (response.responseStatus !== 200 || response.responseBodyTruncated !== false || typeof response.responsePreview !== 'string') {
          throw new Error('VK Clips response unavailable')
        }
        const body = response.responsePreview.startsWith('base64:')
          ? Buffer.from(response.responsePreview.slice(7), 'base64').toString('utf8') : response.responsePreview
        if (actor && await mobileActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
        return clips(JSON.parse(body), actor)
      }
    }
    await page.sleep(0.25)
  }
  if (actor && await mobileActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  throw new Error(`VK Clips ${view === trends ? 'Trends' : 'Following'} did not return its native feed`)
}

/** The provider's initial Clips Trends batch, with captions and native clip links. */
export const vkClipTrends: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {},
  read: ({ page }) => readClips(page, trends),
}

/** The connected user's native Clips Following batch, restricted to current followed clip owners. */
export const vkClipFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: MOBILE, networkOrigins: [MOBILE], authPage: mobileActor,
  async read({ page }) {
    const actor = page && await mobileActor.verifyActor(page)
    if (!actor) throw new FeedAuthRequiredError()
    return readClips(page, following, actor)
  },
}
