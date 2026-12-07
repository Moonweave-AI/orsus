/** Read native Truth Social feeds in the owner's saved browser session. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const TRUTH = 'https://truthsocial.com'
const HANDLE = '[A-Za-z0-9_]{1,30}'
const AUTHOR = `(?:https://truthsocial\\.com/)?@?${HANDLE}/?`
const POST_URL = `https://truthsocial\\.com/@${HANDLE}/posts/[1-9][0-9]{0,23}`
const LIMIT = 15
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const DEADLINE_MS = 8_000
type Flow = 'F1' | 'F2' | 'F4' | 'F5'
type Snapshot = { actor: string; items: ParsedFeedItem[] } | { actor: null }

async function truthRead(page: Pick<IPage, 'evaluate'>, flow?: Flow | 'search' | 'detail', selection?: string): Promise<Snapshot> {
  return page.evaluate(async ({ origin, flow, selection, limit, maxBytes, timeout }): Promise<Snapshot> => {
    if (location.origin !== origin) return { actor: null }
    const signal = AbortSignal.timeout(timeout)
    const signedOut = new Error('Truth Social account signed out')
    const idPattern = /^[1-9][0-9]{0,23}$/
    const handlePattern = /^[A-Za-z0-9_]{1,30}$/

    function record(value: unknown): Record<string, unknown> | undefined {
      if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
    }

    function session(): { token: string; account: string } | undefined {
      const raw = localStorage.getItem('truth:auth')
      if (!raw || raw.length > maxBytes) return undefined
      const state = record(JSON.parse(raw))
      const active = sessionStorage.getItem('truth:auth:me') ?? state?.me
      if (typeof active !== 'string' || active.length > 256) return undefined
      const user = record(record(state?.users)?.[active])
      const id = user?.id
      const token = user?.access_token
      if (typeof id !== 'string' || !idPattern.test(id) || typeof token !== 'string' || !/^[A-Za-z0-9._~-]{20,2048}$/.test(token)) return undefined
      return { token, account: id }
    }

    const saved = session()
    if (!saved) return { actor: null }
    const { token, account } = saved
    async function get(path: string): Promise<unknown> {
      const response = await fetch(origin + path, {
        headers: { accept: 'application/json', authorization: `Bearer ${token}` },
        credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401) throw signedOut
        throw new Error('Truth Social rejected the account read')
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Missing Truth Social response')
      const decoder = new TextDecoder()
      let bytes = 0
      let raw = ''
      try {
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          bytes += part.value.byteLength
          if (bytes > maxBytes) throw new Error('Truth Social response exceeded the read limit')
          raw += decoder.decode(part.value, { stream: true })
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      return JSON.parse(raw + decoder.decode())
    }

    async function verify() {
      const who = record(await get('/api/v1/accounts/verify_credentials'))
      const live = session()
      if (who?.id !== account || live?.account !== account || live.token !== token) throw signedOut
      if (typeof who.username !== 'string' || !handlePattern.test(who.username)) throw new Error('Invalid Truth Social identity')
      return who
    }

    function plain(value: unknown): string {
      if (typeof value !== 'string') return ''
      const entities: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }
      return value.slice(0, 24_000).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<\/?[a-z][a-z0-9:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, ' ')
        .replace(/&(amp|lt|gt|quot|#39|nbsp);/gi, (entity, code: string) => entities[code.toLowerCase()] ?? entity)
        .replace(/\bhttps?:\/\/[^\s<>]+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 4_000)
    }

    try {
      const viewer = await verify()
      if (!flow) return { actor: account, items: [] }
      let path = flow === 'F2' ? '/api/v1/timelines/home' : '/api/v1/truth/trending/truths'
      let selected: string | undefined
      let detail: { handle: string; id: string } | undefined
      const params = new URLSearchParams({ limit: String(limit) })
      if (flow === 'F1') {
        const feeds = await get('/api/v2/feeds')
        if (!Array.isArray(feeds)) throw new Error('Invalid Truth Social feed list')
        const recommendations = feeds.map(record).filter(feed => feed?.feed_type === 'for_you')
        const id = recommendations[0]?.id
        if (recommendations.length !== 1 || (id !== 'for_you' && id !== 'recommended')) {
          throw new Error('Truth Social For You feed could not be verified')
        }
        path = `/api/v1/timelines/${id}`
        const preferences = record(record(record(viewer.settings)?.home)?.shows)
        params.set('exclude_replies', String(preferences?.reply !== true))
        params.set('exclude_retruths', String(preferences?.reblog !== true))
      } else if (flow === 'F5') {
        const author = selection
        if (!author || !handlePattern.test(author)) throw new Error('Invalid Truth Social author')
        const lookup = record(await get(`/api/v1/accounts/lookup?${new URLSearchParams({ acct: author })}`))
        if (typeof lookup?.id !== 'string' || !idPattern.test(lookup.id) || typeof lookup.username !== 'string'
          || lookup.username.toLowerCase() !== author.toLowerCase()) throw new Error('Truth Social did not return the selected author')
        selected = lookup.id
        path = `/api/v1/accounts/${selected}/statuses`
        params.set('exclude_reblogs', 'true')
      } else if (flow === 'search') {
        if (!selection || selection.length > 512) throw new Error('Invalid Truth Social search')
        path = '/api/v2/search'
        params.set('q', selection)
        params.set('type', 'statuses')
      } else if (flow === 'detail') {
        const url = selection ? new URL(selection) : undefined
        const match = url?.origin === origin && !url.search && !url.hash && !url.username && !url.password
          ? /^\/@([A-Za-z0-9_]{1,30})\/posts\/([1-9][0-9]{0,23})$/.exec(url.pathname) : undefined
        if (!match?.[1] || !match[2]) throw new Error('Invalid Truth Social post')
        detail = { handle: match[1], id: match[2] }
        path = `/api/v1/statuses/${detail.id}`
      }
      const payload = await get(detail ? path : `${path}?${params}`)
      const response = detail ? [payload] : flow === 'search' ? record(payload)?.statuses : payload
      if (!Array.isArray(response)) throw new Error('Invalid Truth Social collection')
      const items = new Map<string, ParsedFeedItem>()
      for (const value of response.slice(0, 50)) {
        const row = record(value)
        if (!row || row.sponsored || row.sensitive === true || row.spoiler_text || row.visibility === 'direct') continue
        const post = flow === 'F1' || flow === 'F2' ? record(row.reblog) ?? row : row
        const poster = record(post.account)
        const id = post.id
        const handle = poster?.username
        if (selected && (post.reblog || poster?.id !== selected)) continue
        if (detail && (id !== detail.id || typeof handle !== 'string' || handle.toLowerCase() !== detail.handle.toLowerCase() || post.reblog)) continue
        const visible = post.visibility === 'public' || (flow === 'F1' || flow === 'F2' || flow === 'F5' || flow === 'detail')
          && (post.visibility === 'unlisted' || post.visibility === 'private')
        if (typeof id !== 'string' || !idPattern.test(id) || typeof handle !== 'string' || !handlePattern.test(handle)
          || !visible || post.sponsored || post.sensitive === true || post.spoiler_text) continue
        const text = plain(post.content)
        if (!text || items.has(id)) continue
        const date = row.created_at
        const publishedAt = typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined
        const url = `${origin}/@${handle}/posts/${id}`
        const content = (flow === 'F1' || flow === 'search' || flow === 'detail') && typeof post.content === 'string'
          ? { format: 'html' as const, text: post.content }
          : { format: 'text' as const, text }
        items.set(id, { id, title: text.slice(0, 250), url, ...(publishedAt && { publishedAt }), content })
        if (items.size >= limit) break
      }
      await verify()
      return { actor: account, items: [...items.values()] }
    } catch (error) {
      if (error === signedOut) return { actor: null }
      throw error
    }
  }, { origin: TRUTH, flow, selection, limit: LIMIT, maxBytes: MAX_RESPONSE_BYTES, timeout: DEADLINE_MS })
}

const authPage = { url: TRUTH, verifyActor: async (page: Pick<IPage, 'evaluate'>) => (await truthRead(page)).actor }

function command(flow: Flow): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: TRUTH, authPage,
    ...(flow === 'F5' && {
      input: { kind: 'account', argument: 'author', pattern: AUTHOR }, parameters: [{ name: 'author', required: true }],
    }),
    async read({ page, args }) {
      if (!page) throw new FeedAuthRequiredError()
      const author = typeof args.author === 'string' ? args.author.trim().replace(/^https:\/\/truthsocial\.com\//i, '').replace(/^@|\/$/g, '') : undefined
      const snapshot = await truthRead(page, flow, author)
      if (!snapshot.actor) throw new FeedAuthRequiredError()
      return snapshot.items
    },
  }
}

const search: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: TRUTH, authPage,
  input: { kind: 'query', argument: 'query', pattern: '[\\s\\S]{1,512}' }, parameters: [{ name: 'query', required: true }],
  async read({ page, args }) {
    if (!page) throw new FeedAuthRequiredError()
    const query = typeof args.query === 'string' ? args.query.trim() : undefined
    const snapshot = await truthRead(page, 'search', query)
    if (!snapshot.actor) throw new FeedAuthRequiredError()
    return snapshot.items
  },
}

const detail: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: TRUTH, authPage,
  input: { kind: 'url', argument: 'url', pattern: POST_URL }, parameters: [{ name: 'url', required: true }],
  async read({ page, args }) {
    if (!page) throw new FeedAuthRequiredError()
    const selection = typeof args.url === 'string' ? args.url : undefined
    const snapshot = await truthRead(page, 'detail', selection)
    if (!snapshot.actor) throw new FeedAuthRequiredError()
    return snapshot.items
  },
}

/** Recommendations, Following, trending, selected authors, search and post detail in the owner's Truth Social session. */
export const truthSocialFeeds: readonly OpenCliFeedDescriptor[] = [defineFeedSource('Truth Social', TRUTH, {
  F1: command('F1'), F2: command('F2'), F4: command('F4'), F5: command('F5'),
}, { loginUrl: `${TRUTH}/login`, search: { flow: 'F4', command: search }, detail: { input: 'url', command: detail } })]
