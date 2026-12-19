/** Desktop session feeds for wave 1 group a12. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { createSessionFetch } from '../../feed-session-fetch.ts'
import { githubNotifications } from './a12-github-notifications.ts'
import { socialSession } from '../global-social-session.ts'

const MISSKEY = 'https://misskey.io'
const OPENXLAB = 'https://openxlab.org.cn'
const OPENXLAB_DATASET = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/
const OPENXLAB_PAGE_SIZE = 10

interface FeedRow {
  id: string
  title: string
  url?: string
  publishedAt?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : undefined
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function tumblrRows(value: unknown): FeedRow[] {
  const root = record(value)
  const meta = record(root?.meta)
  if (!root || meta?.status !== 200) throw new Error('Invalid Tumblr posts')
  const response = root.response
  const body = record(response)
  const elements = Array.isArray(response) ? response
    : Array.isArray(record(body?.timeline)?.elements) ? record(body?.timeline)?.elements
      : body?.posts
  if (!Array.isArray(elements)) throw new Error('Invalid Tumblr posts')
  return elements.flatMap((value): FeedRow[] => {
    const post = record(value)
    if (post?.object_type !== 'post') return []
    const id = text(post.id_string)
    const title = text(post.summary) || text(post.slug)?.replace(/-/g, ' ').trim() || text(post.blog_name)
    if (!id || !/^[0-9]{1,24}$/.test(id) || !title) return []
    const url = httpsUrl(post.post_url)
    const publishedAt = text(post.date)
    return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

async function tumblrDocument(fetch: typeof globalThis.fetch, path: string): Promise<unknown> {
  const page = await fetch('https://www.tumblr.com/explore/trending')
  if (!page.ok) throw new Error(`Tumblr returned HTTP ${page.status}`)
  const token = /"API_TOKEN":"([A-Za-z0-9]{20,80})"/.exec(await page.text())?.[1]
  if (!token) throw new Error('Invalid Tumblr page token')
  const response = await fetch(`https://www.tumblr.com/api/v2/${path}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(`Tumblr returned HTTP ${response.status}`)
  return response.json()
}

function tumblrPublic(path: string): FeedCommand {
  return {
    driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.tumblr.com'], maxRequests: 2,
    fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
    read: async ({ fetch }) => tumblrRows(await tumblrDocument(fetch, path)),
  }
}

async function tumblrToken(page: IPage): Promise<string> {
  await page.goto('https://www.tumblr.com/explore/trending', { waitUntil: 'load' })
  const token: unknown = await page.evaluate(`(() => {
    const match = document.documentElement.innerHTML.match(/"API_TOKEN":"([A-Za-z0-9]{20,80})"/)
    return match ? match[1] : ''
  })()`)
  if (typeof token !== 'string' || !/^[A-Za-z0-9]{20,80}$/.test(token)) throw new Error('Invalid Tumblr page token')
  return token
}

function tumblrAccount(path: string): FeedCommand {
  return {
    driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.tumblr.com'], maxRequests: 2,
    fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
    read: async ({ page }) => {
      if (!page) throw new Error('Tumblr account feed requires a signed-in page')
      const token = await tumblrToken(page)
      return tumblrRows(await page.fetchJson(`https://www.tumblr.com/api/v2/${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      }))
    },
  }
}

function outlookRows(value: unknown): FeedRow[] {
  const messages = record(value)?.value
  if (!Array.isArray(messages)) throw new Error('Invalid Outlook messages')
  return messages.flatMap((item): FeedRow[] => {
    const message = record(item)
    const id = text(message?.Id)
    const title = text(message?.Subject)
    if (!id || !title) return []
    const url = httpsUrl(message?.WebLink)
    const publishedAt = text(message?.ReceivedDateTime)
    return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

async function outlookFeed(page: IPage | null, url: string): Promise<FeedRow[]> {
  if (!page) throw new Error('Outlook mail requires a signed-in page')
  return outlookRows(await page.fetchJson(url))
}

function misskeyRows(value: unknown): FeedRow[] {
  if (!Array.isArray(value)) throw new Error('Invalid Misskey notes')
  return value.flatMap((item): FeedRow[] => {
    const note = record(item)
    const id = text(note?.id)
    const title = text(note?.text) || text(note?.cw)
    if (!id || !/^[A-Za-z0-9]{1,32}$/.test(id) || !title) return []
    const publishedAt = text(note?.createdAt)
    return [{ id, title, url: `https://misskey.io/notes/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

async function misskeyRead(page: Pick<IPage, 'evaluate'>, operation: 'actor' | 'timeline'): Promise<unknown> {
  return page.evaluate(async ({ origin, operation }) => {
    if (location.origin !== origin) return null
    let raw: string | null
    let account: unknown
    try {
      raw = localStorage.getItem('account')
      if (!raw) return null
      account = JSON.parse(raw)
    } catch (_storageError) {
      // Blocked storage or malformed Misskey session JSON resolves to signed-out state.
      return null
    }
    if (!account || typeof account !== 'object' || !('id' in account) || !('token' in account)
      || typeof account.id !== 'string' || !/^[a-z0-9]{5,64}$/i.test(account.id)
      || typeof account.token !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(account.token)) return null
    const actor = operation === 'actor'
    const response = await fetch(actor ? '/api/i' : '/api/notes/timeline', {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ i: account.token, ...(!actor && { limit: 20 }) }),
    })
    if (response.status === 401 || response.status === 403) return null
    if (!response.ok) throw new Error('Misskey account read unavailable')
    const payload: unknown = await response.json()
    if (!actor) return payload
    if (!payload || typeof payload !== 'object' || !('id' in payload) || payload.id !== account.id) {
      throw new Error('Misskey current account does not match')
    }
    return account.id
  }, { origin: MISSKEY, operation })
}

interface OpenXLabFavorite extends FeedRow {
  dataset: string
}

async function openXLabFavorites(fetcher: typeof fetch, token: string): Promise<readonly OpenXLabFavorite[]> {
  const seen = new Set<string>()
  const favorites: OpenXLabFavorite[] = []
  for (let pageNo = 1; ; pageNo++) {
    const response = await fetcher(`${OPENXLAB}/gw/openxlab-user/user/favor`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ dataType: 3, pageNo, pageSize: OPENXLAB_PAGE_SIZE }),
    })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error('OpenXLab favorites request failed')
    const payload = record(await response.json())
    const list = record(payload?.data)?.list
    if (payload?.code !== 0 || !Array.isArray(list) || list.length > OPENXLAB_PAGE_SIZE) throw new Error('Invalid OpenXLab favorites')
    for (const item of list) {
      const entry = record(item)
      const dataset = text(entry?.name)
      const id = (typeof entry?.id === 'number' && Number.isSafeInteger(entry.id)) || typeof entry?.id === 'string'
        ? String(entry.id) : dataset
      if (!id || seen.has(id)) throw new Error('OpenXLab favorite pagination did not advance')
      seen.add(id)
      if (dataset && OPENXLAB_DATASET.test(dataset)) {
        favorites.push({ id, title: text(entry?.displayName) || dataset, dataset, url: `${OPENXLAB}/datasets/${dataset}` })
      }
    }
    if (list.length < OPENXLAB_PAGE_SIZE) return favorites
  }
}

async function openXLabPublicRevision(
  dataset: string, fetcher: typeof globalThis.fetch,
): Promise<{ revision: string; publishedAt: string } | undefined> {
  const slug = dataset.split('/').map(encodeURIComponent).join(',')
  const response = await fetcher(`${OPENXLAB}/datasets/api/v3/datasets/${slug}`, {
    credentials: 'omit', headers: { accept: 'application/json' },
  })
  if (response.status === 403 || response.status === 404) return undefined
  if (!response.ok) throw new Error('OpenXLab dataset revision request failed')
  const payload = record(await response.json())
  if (payload?.code === -20003) return undefined
  const detail = record(payload?.data)
  const revision = text(detail?.publicCommit)
  const stamp = detail?.updatedAt
  if (payload?.code !== 0 || detail?.name !== dataset) throw new Error('OpenXLab returned a different dataset')
  if (detail.state !== 'public' || !revision || !/^[a-f0-9]{64}$/.test(revision) || typeof stamp !== 'number'
    || !Number.isSafeInteger(stamp) || stamp <= 0 || stamp > 8.64e15) return undefined
  return { publishedAt: new Date(stamp).toISOString(), revision }
}

async function openXLabToken(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
  return page.evaluate((origin) => {
    if (location.origin !== origin) throw new Error('OpenXLab document changed')
    const match = document.cookie.match(/(?:^|;\s*)uaa-token=([^;]+)/u)
    return match?.[1] ? decodeURIComponent(match[1]) : null
  }, OPENXLAB)
}

const openXLabActor = {
  url: `${OPENXLAB}/`,
  async verifyActor(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
    const token = await openXLabToken(page)
    if (!token) return null
    const timeout = 7000
    const fetcher = createSessionFetch(page, [OPENXLAB], 1, 64 * 1024, timeout, AbortSignal.timeout(timeout), OPENXLAB)
    const response = await fetcher(`${OPENXLAB}/gw/openxlab-xlab/api/v1/getUserInfo`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'cache-control': 'no-cache' },
    })
    if (response.status === 401) return null
    if (!response.ok) throw new Error('OpenXLab account request failed')
    const actor = record(await response.json())
    if (actor?.success === true && actor.data === null) return null
    const id = record(actor?.data)?.ssoUid
    if (actor?.success !== true || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(id)) {
      throw new Error('Invalid OpenXLab account identity')
    }
    return id
  },
}

function pinterestScript(resource: string, sourceUrl: string): string {
  const url = `/resource/${resource}/get/`
  const body = `source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(JSON.stringify({ options: { page_size: 20 }, context: {} }))}`
  return `(async () => {
    const readCsrf = () => (document.cookie.match(/csrftoken=([^;]+)/) || [])[1] || ''
    let csrf = readCsrf()
    for (let attempt = 0; attempt < 30 && !csrf; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 100))
      csrf = readCsrf()
    }
    if (!csrf) return { error: 'missing csrf' }
    const response = await fetch(${JSON.stringify(url)}, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRFToken': csrf, 'X-Pinterest-PWS-Handler': 'www/[username]/[slug].js' },
      body: ${JSON.stringify(body)},
    })
    const text = await response.text()
    if (!response.ok) return { error: 'http', status: response.status }
    try { return JSON.parse(text) } catch (error) { return { error: 'malformed' } }
  })()`
}

function pinterestRows(value: unknown): FeedRow[] {
  const data = record(record(value)?.resource_response)?.data
  const results = Array.isArray(data) ? data : record(data)?.results
  if (!Array.isArray(results)) throw new Error('Invalid Pinterest pins')
  return results.flatMap((item): FeedRow[] => {
    const pin = record(item)
    const id = text(pin?.id)
    const title = text(pin?.title) || text(pin?.grid_title) || text(pin?.description)
    if (!id || !title) return []
    const url = /^[0-9]{1,24}$/.test(id) ? `https://www.pinterest.com/pin/${id}/` : httpsUrl(pin?.link)
    return [{ id, title, ...(url && { url }) }]
  })
}

async function pinterestFeed(page: IPage | null, resource: string, sourceUrl: string): Promise<FeedRow[]> {
  if (!page) throw new Error('Pinterest feed requires a signed-in page')
  const value: unknown = await page.evaluate(pinterestScript(resource, sourceUrl))
  const failure = record(value)
  if (failure?.error === 'missing csrf') throw new Error('Pinterest session cookie is missing')
  if (failure?.error === 'http') throw new Error(`Pinterest returned HTTP ${typeof failure.status === 'number' ? failure.status : 0}`)
  if (failure?.error === 'malformed') throw new Error('Invalid Pinterest pins')
  return pinterestRows(value)
}

const gmailFields = { id: 'threadId', title: 'subject', publishedAt: 'date' } as const
const githubFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const
const outlookFields = githubFields
const rowFields = githubFields

const outlookSelect = '$select=Id,Subject,ReceivedDateTime,WebLink'

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Gmail', 'https://mail.google.com', {
    F5: { site: 'gmail', name: 'unread', module: 'gmail/search.js', args: {}, fields: gmailFields },
    F6: { site: 'gmail', name: 'starred', module: 'gmail/search.js', args: {}, fields: gmailFields },
  }),
  defineFeedSource('Outlook.com', 'https://outlook.live.com', {
    F2: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://outlook.live.com'], maxRequests: 1, fields: outlookFields,
      read: ({ page }) => outlookFeed(page, `https://outlook.live.com/api/v2.0/me/mailfolders/inbox/messages?$top=25&${outlookSelect}`),
    },
    F5: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://outlook.live.com'], maxRequests: 1, fields: outlookFields,
      read: ({ page }) => outlookFeed(page, `https://outlook.live.com/api/v2.0/me/messages?$top=25&${outlookSelect}&$filter=IsRead%20eq%20false`),
    },
    F6: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://outlook.live.com'], maxRequests: 1, fields: outlookFields,
      read: ({ page }) => outlookFeed(page, `https://outlook.live.com/api/v2.0/me/messages?$top=25&${outlookSelect}&$filter=Flag/FlagStatus%20eq%20'Flagged'`),
    },
  }),
  githubNotifications,
  defineFeedSource('Facebook', 'https://www.facebook.com', {
    F1: { site: 'facebook', name: 'friends', args: { limit: 20 }, fields: { id: 'index', title: 'name' } },
    F2: { site: 'facebook', name: 'feed', args: { limit: 20 }, fields: { id: 'index', title: 'content' } },
    F4: { site: 'facebook', name: 'events', args: { limit: 15 }, fields: { id: 'index', title: 'name' } },
    F6: { site: 'facebook', name: 'memories', args: { limit: 20 }, ...socialSession.facebook, fields: { id: 'index', title: 'content', publishedAt: 'time' } },
  }),
  defineFeedSource('Misskey', MISSKEY, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: MISSKEY,
      authPage: {
        url: MISSKEY,
        async verifyActor(page) {
          const actor = await misskeyRead(page, 'actor')
          if (actor !== null && typeof actor !== 'string') throw new Error('Invalid Misskey actor')
          return actor
        },
      },
      networkOrigins: [MISSKEY], maxRequests: 1, fields: rowFields,
      read: async ({ page }) => {
        if (!page) throw new Error('Misskey following timeline requires a signed-in page')
        const payload = await misskeyRead(page, 'timeline')
        if (payload === null) throw new FeedAuthRequiredError()
        return misskeyRows(payload)
      },
    },
  }),
  defineFeedSource('OpenXLab', OPENXLAB, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: openXLabActor.url, authPage: openXLabActor,
      args: {}, networkOrigins: [OPENXLAB], maxRequests: 256, fields: { ...rowFields, summary: 'revision' },
      read: async ({ page, sessionFetch, fetch }) => {
        if (!page || !sessionFetch) throw new FeedAuthRequiredError()
        const token = await openXLabToken(page)
        if (!token) throw new FeedAuthRequiredError()
        const items = []
        for (const { dataset, ...favorite } of await openXLabFavorites(sessionFetch, token)) {
          const revision = await openXLabPublicRevision(dataset, fetch)
          if (revision) items.push({ ...favorite, ...revision })
        }
        return items.sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
      },
    },
  }),
  defineFeedSource('Pinterest', 'https://www.pinterest.com', {
    F1: {
      site: 'pinterest', name: 'search-pins', args: {},
      input: { kind: 'query', argument: 'query', pattern: '.{1,80}' },
      fields: { id: 'pinId', title: 'title', url: 'url' },
    },
    F2: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.pinterest.com'], maxRequests: 1, fields: rowFields,
      read: ({ page }) => pinterestFeed(page, 'UserHomefeedResource', '/'),
    },
  }),
  defineFeedSource('Tumblr', 'https://www.tumblr.com', {
    F1: tumblrPublic('explore/recommended?limit=20'),
    F2: tumblrAccount('user/dashboard?limit=20'),
    F3: tumblrPublic('radar?limit=20'),
    F4: tumblrPublic('explore/trending?limit=20'),
    F6: tumblrAccount('user/likes?limit=20'),
  }),
]
