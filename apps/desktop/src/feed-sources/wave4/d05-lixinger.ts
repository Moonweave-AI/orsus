/** Lixinger account securities, attention ranking and public author articles. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.lixinger.com'
const objectId = /^[a-f\d]{24}$/i
const accountId = /^[A-Za-z0-9_-]{1,64}$/
const profile = origin + '/profile'
const articlePattern = 'https://www\\.lixinger\\.com/profile/center/post-detail/([a-fA-F0-9]{24})'
const articleUrl = new RegExp(`^${articlePattern}$`)
const accountCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: origin + '/', args: {},
  networkOrigins: [origin], maxRequests: 3, authCookies: { url: origin + '/', names: ['jwt'] },
} as const

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function readApi(fetcher: typeof fetch, path: string, data?: object): Promise<unknown> {
  const response = await fetcher(new URL('/api/' + path, origin), {
    headers: { accept: 'application/json', ...(data && { 'content-type': 'application/json' }) },
    ...(data && { method: 'POST', body: JSON.stringify(data) }),
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Lixinger returned HTTP ${response.status}`)
  return response.json()
}

async function user(fetcher: typeof fetch): Promise<string> {
  const id = object(await readApi(fetcher, 'user/users/current'))?._id
  if (typeof id !== 'string' || !accountId.test(id)) throw new FeedAuthRequiredError()
  return id
}

function stocks(rows: unknown): readonly { id: string; title: string; url: string }[] {
  if (!Array.isArray(rows)) throw new Error('Invalid Lixinger securities response')
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const value of rows) {
    const row = object(value)
    const id = typeof row?._id === 'number' && Number.isSafeInteger(row._id) ? String(row._id) : row?._id
    const code = row?.stockCode
    const exchange = typeof row?.exchange === 'string' ? row.exchange.toLowerCase() : undefined
    const name = typeof row?.name === 'string' ? row.name.trim().slice(0, 450) : ''
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(id) || typeof code !== 'string' || !/^[A-Za-z0-9.]{1,16}$/.test(code)
      || !exchange || !/^(?:sh|sz|bj|hk|nasdaq|nyse|amex|us)$/.test(exchange) || !name) continue
    if (!items.has(id)) items.set(id, { id, title: `${name} · ${code}`, url: `${origin}/equity/company/detail/${exchange}/${code}/${id}` })
    if (items.size >= 50) break
  }
  if (rows.length > 0 && items.size === 0) throw new Error('Invalid Lixinger security identifiers')
  return [...items.values()]
}

function articles(payload: unknown, author: string) {
  const page = object(payload)
  const rows = page?.postList
  if (!Array.isArray(rows) || page?.isPreview === true) throw new Error('Invalid Lixinger author articles')
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
  for (const value of rows) {
    const row = object(value)
    const id = row?._id
    const title = typeof row?.title === 'string' ? row.title.trim().slice(0, 512) : ''
    const authorId = object(row?.user)?._id
    if (authorId !== author || row?.type !== 'article' || row.visibility !== 'public'
      || typeof id !== 'string' || !objectId.test(id) || !title) continue
    const instant = typeof row.publishDate === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(row.publishDate) ? Date.parse(row.publishDate) : NaN
    if (!items.has(id)) items.set(id, {
      id, title, url: `${profile}/center/post-detail/${id}`,
      ...(Number.isFinite(instant) && { publishedAt: new Date(instant).toISOString() }),
    })
  }
  if (rows.length > 0 && items.size === 0) throw new Error('Invalid Lixinger author article identities')
  return [...items.values()].slice(0, 20)
}

function read(kind: 'followed' | 'ranking' | 'author'): LocalFeedReader {
  return async ({ page, sessionFetch, args }) => {
    if (!page || !sessionFetch) throw new Error('Lixinger requires a browser session')
    if (await page.evaluate(() => location.origin) !== origin) throw new FeedAuthRequiredError()
    const before = await user(sessionFetch)
    const author = args.user
    if (kind === 'author' && (typeof author !== 'string' || !objectId.test(author))) throw new Error('Invalid Lixinger author')
    const rows = kind === 'followed' ? stocks(await readApi(sessionFetch, 'stock/stocks/followed', { stockType: 'company' }))
      : kind === 'ranking' ? stocks(object(await readApi(sessionFetch, 'company/price-metrics/followed-dashboard', {
        market: 'a', sortName: 'followedNum', sortOrder: 'desc', pageIndex: 0, pageSize: 30, priceMetricsNames: [],
      }))?.stocks)
        : articles(await readApi(sessionFetch, 'user-post/posts/discussions', {
          userId: author, type: 'article', status: 'published', sortName: 'publishDate', trailing: true, pageSize: 20,
        }), String(author))
    if (before !== await user(sessionFetch)) throw new FeedAuthRequiredError()
    return rows
  }
}

function command(kind: 'followed' | 'ranking' | 'author'): FeedCommand {
  return {
    ...accountCommand,
    ...(kind === 'author' && {
      input: { kind: 'account', argument: 'user', pattern: '[a-fA-F0-9]{24}' },
      parameters: [{ name: 'user', required: true }], fields: { publishedAt: 'publishedAt' },
    }),
    read: read(kind),
  }
}

const readArticle: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  const id = typeof args.article === 'string' ? articleUrl.exec(args.article)?.[1] : undefined
  if (!id) throw new Error('Invalid Lixinger article')
  if (!page || !sessionFetch) throw new Error('Lixinger requires a browser session')
  if (await page.evaluate(() => location.origin) !== origin) throw new FeedAuthRequiredError()
  const before = await user(sessionFetch)
  const row = object(await readApi(sessionFetch, `user-post/posts/${id}`))
  if (before !== await user(sessionFetch)) throw new FeedAuthRequiredError()
  if (row?._id !== id || row.type !== 'article' || row.visibility !== 'public' || row.status !== 'published'
    || typeof row.title !== 'string' || !row.title.trim() || typeof row.content !== 'string' || !row.content.trim()) {
    throw new Error('Lixinger public article body unavailable')
  }
  return [{ id, title: row.title.trim().slice(0, 512), url: `${profile}/center/post-detail/${id}`, content: row.content }]
}

/** Account follows, the named Lixinger attention ranking, and selected public author articles. */
export const lixingerFeed = defineFeedSource('理杏仁', origin, {
  F2: command('followed'),
  F4: command('ranking'),
  F5: command('author'),
}, {
  detail: {
    input: 'url',
    command: {
      ...accountCommand,
      input: { kind: 'url', argument: 'article', pattern: articlePattern },
      parameters: [{ name: 'article', required: true }],
      fields: { content: 'content', contentFormat: 'html' },
      read: readArticle,
    },
  },
})
