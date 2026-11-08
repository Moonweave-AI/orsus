/** Read the Trending Stories list used by Reuters' public account page. */
import { FeedPublicVerificationRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.reuters.com'
const accountPage = `${origin}/account/sign-in/`
const size = 4
const articlePath = /^\/(?:[a-z0-9_-]+\/)+[a-z0-9_-]+-\d{4}-\d{2}-\d{2}\/$/i

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const read: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Reuters Trending Stories requires its platform browser')
  if (!await page.evaluate(expected => location.origin + location.pathname === expected, accountPage)) {
    throw new Error('Reuters opened a different page')
  }
  const target = new URL('/pf/api/v3/content/fetch/articles-by-trends-v1', origin)
  target.search = new URLSearchParams({ query: JSON.stringify({ website: 'reuters', size }), _website: 'reuters' }).toString()
  const response = await sessionFetch(target)
  if ((response.status === 401 || response.status === 403) && response.headers.get('x-datadome') === 'protected') {
    throw new FeedPublicVerificationRequiredError()
  }
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Reuters Trending Stories is unavailable')
  }
  const payload = object(await response.json())
  const rows = object(payload?.result)?.articles
  if (!Array.isArray(rows) || !rows.length || rows.length > size) throw new Error('Invalid Reuters Trending Stories list')
  const seen = new Set<string>()
  return rows.map((value) => {
    const row = object(value)
    const path = row?.canonical_url
    const title = typeof row?.title === 'string' ? row.title.trim() : ''
    const summary = typeof row?.description === 'string' ? row.description.trim() : ''
    if (row?.website !== 'reuters' || object(row.source)?.name !== 'Reuters' || typeof path !== 'string'
      || !articlePath.test(path) || path.length > 1024 || !title || title.length > 512 || seen.has(path)) {
      throw new Error('Invalid Reuters Trending Stories article')
    }
    seen.add(path)
    const url = origin + path
    return { id: url, url, title, ...(summary && { summary }) }
  })
}

/** Collect up to four public Trending Stories in the More menu's order. */
export const reutersTrending = {
  driver: 'local', browser: true, authentication: 'anonymous', origin: accountPage, args: {},
  networkOrigins: [origin], maxRequests: 1, read,
} satisfies FeedCommand
