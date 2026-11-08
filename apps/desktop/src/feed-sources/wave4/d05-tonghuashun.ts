/** Tonghuashun's signed-in article collection from its native favorites list. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://stock.10jqka.com.cn'
const comments = 'https://comment.10jqka.com.cn'
const collectionOrigin = `${comments}/favicon.ico`
const collection = `${origin}/my/collection.shtml`
const signIn = `https://upass.10jqka.com.cn/login?redir=${encodeURIComponent(collection)}`
const listPath = '/collect/index.php'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const read: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  if (!await page.evaluate(expected => location.href === expected, collectionOrigin)) {
    throw new Error('Tonghuashun article favorites unavailable')
  }
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (let index = 1; index <= 2; index++) {
    const request = new URL(listPath, comments)
    request.search = new URLSearchParams({ act: 'list', page: String(index), limit: '9', jsoncallback: 'callback' }).toString()
    // Read JSONP as text so the legacy sign-in redirect never executes.
    const response = await sessionFetch(request)
    if (response.status === 401) throw new FeedAuthRequiredError()
    const body = await response.text()
    if (body.length > 256 * 1024) throw new Error('Tonghuashun article favorites unavailable')
    if (/window\.location\.href\s*=/.test(body) && body.replace(/\\/g, '').includes('//upass.10jqka.com.cn/login?redir=')) {
      throw new FeedAuthRequiredError()
    }
    const jsonp = response.ok && /^\s*callback\s*\(([\s\S]+)\)\s*;?\s*$/.exec(body)
    if (!jsonp || !jsonp[1]) throw new Error('Tonghuashun article favorites unavailable')
    const payload = record(JSON.parse(jsonp[1]))
    const lastPage = typeof payload?.pageSum === 'string' && /^\d{1,9}$/.test(payload.pageSum) ? Number(payload.pageSum) : payload?.pageSum
    if (!Array.isArray(payload?.data) || typeof lastPage !== 'number' || !Number.isSafeInteger(lastPage) || lastPage < 0) {
      throw new Error('Invalid Tonghuashun article favorites')
    }
    let recognized = 0
    for (const value of payload.data.slice(0, 9)) {
      const row = record(value)
      const id = String(row?.id)
      const title = typeof row?.title === 'string' ? row.title.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 512) : ''
      if (!/^[1-9]\d{0,19}$/.test(id) || !title || typeof row?.url !== 'string' || !URL.canParse(row.url)) continue
      const url = new URL(row.url)
      if (!['http:', 'https:'].includes(url.protocol) || !/(?:^|\.)10jqka\.com\.cn$/.test(url.hostname) || url.username || url.password || url.port) continue
      url.protocol = 'https:'
      recognized++
      if (!items.has(id)) items.set(id, { id, title, url: url.href })
    }
    if (payload.data.length && !recognized) throw new Error('No recognized Tonghuashun article favorites')
    if (index >= lastPage) break
  }
  return [...items.values()]
}

/** Saved article identities and links from the current Tonghuashun account. */
export const tonghuashunArticleFavorites = defineFeedSource('同花顺', origin, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: {}, read,
    origin: collectionOrigin, networkOrigins: [comments], maxRequests: 2,
    authCookies: { url: `${comments}${listPath}`, names: ['user', 'userid'] },
  },
}, { loginUrl: signIn })
