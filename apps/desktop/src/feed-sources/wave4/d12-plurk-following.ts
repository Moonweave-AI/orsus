/** The signed-in Plurk web timeline, restricted to posts by native followed accounts. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { createSessionFetch } from '../../feed-session-fetch.ts'
import { decimal, json, list, record, text } from './d01-transport.ts'

const PLURK = 'https://www.plurk.com'
const HOME = `${PLURK}/m/`
const SESSION = '/api/sessions/user/get'
const FOLLOW_PAGE = 40
const FOLLOW_PAGES = 50
const TIMELINE_PAGE = 20
const TIMELINE_PAGES = 20

async function post(fetcher: typeof fetch, path: string, data: object): Promise<unknown> {
  const value = await json(fetcher, `${PLURK}${path}`, 'Plurk', {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
  if (value.reason === 'logged-in-required' || value.code === 'logged-in-required' || value.code === 'invalid-form-token') {
    throw new FeedAuthRequiredError()
  }
  if (value.success !== true) throw new Error('Invalid Plurk response')
  return value.result
}

async function readSession(fetcher: typeof fetch) {
  const value = record(await post(fetcher, SESSION, { full_info: false }))
  const id = decimal(value.id)
  const token = text(value.token)
  if (!id || !token || token.length > 512) throw new Error('Invalid Plurk session identity')
  return { id, token }
}

const actor: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    const timeoutMs = 5000
    const fetcher = createSessionFetch(page, [PLURK], 1, 128 * 1024, timeoutMs, AbortSignal.timeout(timeoutMs), PLURK)
    try {
      return (await readSession(fetcher)).id
    } catch (error) {
      if (error instanceof FeedAuthRequiredError) return null
      throw error
    }
  },
}

async function follows(fetcher: typeof fetch, owner: string): Promise<ReadonlySet<string>> {
  const members = new Set<string>()
  for (let page = 0; page < FOLLOW_PAGES; page++) {
    const rows = list(await post(fetcher, '/api/follows/get', { offset: page * FOLLOW_PAGE, limit: FOLLOW_PAGE }), 'Plurk follow')
    if (rows.length > FOLLOW_PAGE) throw new Error('Invalid Plurk follow page')
    for (const value of rows) {
      const id = decimal(record(value).id)
      if (!id || id === owner || members.has(id)) throw new Error('Invalid Plurk followed account')
      members.add(id)
    }
    if (rows.length < FOLLOW_PAGE) return members
  }
  throw new Error('Plurk Following exceeds the read budget')
}

const readFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const owner = await readSession(sessionFetch)
  const membership = await follows(sessionFetch, owner.id)
  const items = new Map<string, { id: string; title: string; url: string; publishedAt: string; content: string }>()
  let offset: string | undefined
  let exhausted = membership.size === 0
  for (let page = 0; page < TIMELINE_PAGES && !exhausted; page++) {
    const timeline = record(await post(sessionFetch, '/api/timeline/get', {
      filter: 'all', limit: TIMELINE_PAGE, form_token: owner.token, ...(offset && { offset }),
    }))
    const rows = list(timeline.plurks, 'Plurk timeline')
    if (rows.length > TIMELINE_PAGE) throw new Error('Invalid Plurk timeline page')
    for (const value of rows) {
      const row = record(value)
      const author = decimal(row.owner_id)
      if (!membership.has(author) || author !== decimal(row.user_id) || row.replurker_id != null || row.anonymous === true) continue
      const id = decimal(row.plurk_id)
      const stamp = Date.parse(text(row.posted))
      if (!id || !Number.isFinite(stamp)) throw new Error('Invalid Plurk timeline post')
      const content = text(row.content_raw)
      const title = content.split(/\r?\n/u, 1)[0]?.trim()
      if (!title || items.has(id)) continue
      const publishedAt = new Date(stamp).toISOString()
      items.set(id, { id, title, publishedAt, content, url: `${PLURK}/p/${BigInt(id).toString(36)}` })
    }
    if (items.size >= TIMELINE_PAGE || rows.length < TIMELINE_PAGE) {
      exhausted = true
      break
    }
    const last = Date.parse(text(record(rows.at(-1)).posted))
    if (!Number.isFinite(last) || offset && last >= Date.parse(offset)) throw new Error('Invalid Plurk timeline cursor')
    offset = new Date(last).toISOString()
  }
  if ((await readSession(sessionFetch)).id !== owner.id) throw new FeedAuthRequiredError()
  if (!exhausted) throw new Error('Plurk timeline exceeds the read budget')
  return [...items.values()].slice(0, TIMELINE_PAGE)
}

/** Recent original posts in the signed-in timeline from accounts in the native Following list. */
export const plurkFollowingFeed = defineFeedSource('Plurk', PLURK, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: HOME, authPage: actor,
    args: {}, networkOrigins: [PLURK], maxRequests: 2 + FOLLOW_PAGES + TIMELINE_PAGES, read: readFollowing,
  },
}, { loginUrl: `${PLURK}/login` })
