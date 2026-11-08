/** Stocktwits For You and Following posts from the current account. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://stocktwits.com'
const home = `${origin}/`

const actor: FeedPageActor = {
  url: home,
  verifyActor: page => page.evaluate(() => {
    if (location.origin !== 'https://stocktwits.com' || location.pathname !== '/') throw new Error('Unexpected Stocktwits home')
    const text = document.getElementById('__NEXT_DATA__')?.textContent
    if (!text) throw new Error('Stocktwits account page unavailable')
    const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object'
      ? value as Record<string, unknown> : {}
    const state = object(object(object(object(JSON.parse(text)).props).pageProps).userData)
    if (state.isAuthenticated === false && state.id == null) return null
    if (state.isAuthenticated === false || !/^[1-9]\d{0,19}$/.test(String(state.id))) throw new Error('Invalid Stocktwits account')
    const cookie = document.cookie.split(';').some(value => /^access_token=.+/.test(value.trim()))
    return cookie ? String(state.id) : null
  }),
}

function accountStream(stream: 'for-you' | 'following'): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new Error('Stocktwits feed requires a browser session')
    if (!await actor.verifyActor(page)) throw new FeedAuthRequiredError()
    const result = await page.evaluate(async (selected) => {
      if (location.origin !== 'https://stocktwits.com' || location.pathname !== '/') throw new Error('Unexpected Stocktwits home')
      const token = () => document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('access_token='))?.slice(13)
      const initialToken = token()
      if (!initialToken) return null
      if (initialToken.length > 16_384) throw new Error('Invalid Stocktwits access token')
      const endpoint = selected === 'following' ? 'https://api.stocktwits.com/api/2/streams/v2/following'
        : 'https://api.stocktwits.com/api/3/for_you/feed?limit=20&page=1'
      const response = await fetch(endpoint, {
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8_000),
        headers: { accept: 'application/json', authorization: `OAuth ${decodeURIComponent(initialToken)}` },
      })
      if (response.status === 401) return null
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json') || !response.body) {
        throw new Error('Stocktwits feed response unavailable')
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let text = ''
      let bytes = 0
      try {
        for (;;) {
          const next = await reader.read()
          if (next.done) break
          bytes += next.value.length
          if (bytes > 2 * 1024 * 1024) throw new Error('Stocktwits feed response too large')
          text += decoder.decode(next.value, { stream: true })
        }
        text += decoder.decode()
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object'
        ? value as Record<string, unknown> : {}
      const payload = object(JSON.parse(text))
      const status = object(payload.response).status
      if (status === 401) return null
      if (status !== undefined && status !== 200) throw new Error('Invalid Stocktwits feed status')
      const nativePosts: { post: unknown; expected?: string }[] = []
      if (selected === 'for-you') {
        if (!Array.isArray(payload.items)) throw new Error('Invalid Stocktwits For You response')
        const values: readonly unknown[] = payload.items
        for (const raw of values.slice(0, 20)) {
          const value = object(raw)
          if (value.type === 'post') nativePosts.push({ post: value.data })
        }
      } else {
        const entries = payload.entries ?? payload.threads
        if (!Array.isArray(entries) || !payload.messages || typeof payload.messages !== 'object') {
          throw new Error('Invalid Stocktwits Following response')
        }
        const values: readonly unknown[] = entries
        const messages = object(payload.messages)
        for (const raw of values.slice(0, 20)) {
          const entry = object(raw)
          const parts: readonly unknown[] = Array.isArray(entry.entries) ? entry.entries : []
          const message = object(entry.type === 'conversation-thread' && Array.isArray(entry.entries)
            ? parts.find(part => object(part).type === 'timeline-message') : entry)
          const expected = String(message.message_id)
          if (message.type === 'timeline-message' && /^[1-9]\d{0,19}$/.test(expected)) {
            nativePosts.push({ post: messages[expected], expected })
          }
        }
      }
      const rows = new Map<string, { id: string; title: string; url: string; publishedAt: string }>()
      for (const { post, expected } of nativePosts) {
        if (!post || typeof post !== 'object') continue
        const id = 'id' in post ? String(post.id) : ''
        const inlineUser = 'user' in post ? post.user : undefined
        const userId = 'user_id' in post ? String(post.user_id) : ''
        const user: unknown = inlineUser ?? (/^[1-9]\d{0,19}$/.test(userId) ? object(object(payload.references).users)[userId] : undefined)
        const author = user && typeof user === 'object' && 'username' in user ? user.username : undefined
        const title = 'body' in post && typeof post.body === 'string' ? post.body.replace(/\s+/g, ' ').trim().slice(0, 512) : ''
        const time = 'created_at' in post && typeof post.created_at === 'string' ? Date.parse(post.created_at) : NaN
        if (!/^[1-9]\d{0,19}$/.test(id) || (expected && id !== expected) || typeof author !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,29}$/.test(author)
          || !title || !Number.isFinite(time) || rows.has(id)) continue
        rows.set(id, { id, title, url: `https://stocktwits.com/${author}/message/${id}`, publishedAt: new Date(time).toISOString() })
      }
      if (nativePosts.length && !rows.size) throw new Error('No recognized Stocktwits feed posts')
      return token() === initialToken ? [...rows.values()] : null
    }, stream)
    if (!result) throw new FeedAuthRequiredError()
    return result
  }
}

const privateHome = {
  driver: 'local', browser: true, authentication: 'required', origin: home, authPage: actor, args: {},
  networkOrigins: ['https://api.stocktwits.com'],
} as const

/** The signed-in Stocktwits For You and Following feeds in publisher order. */
export const stocktwitsForYouFeed = defineFeedSource('Stocktwits', origin, {
  F1: { ...privateHome, read: accountStream('for-you') },
  F2: { ...privateHome, read: accountStream('following') },
}, { loginUrl: `${origin}/signin` })
