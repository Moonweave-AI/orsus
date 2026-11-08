/** Public Reuters author updates through the publisher's topic endpoint. */
import { FeedPublicVerificationRequiredError, type FeedCommand, type FeedSourceOptions, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.reuters.com'
const accountPage = `${origin}/account/sign-in/`
const authorSlug = /^(?=.{1,100}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const articlePath = /^\/(?:[a-z0-9_-]+\/)+[a-z0-9_-]+-\d{4}-\d{2}-\d{2}\/$/i

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function publisherResult(sessionFetch: typeof fetch, target: URL): Promise<Record<string, unknown>> {
  const response = await sessionFetch(target)
  if ((response.status === 401 || response.status === 403) && response.headers.get('x-datadome') === 'protected') {
    throw new FeedPublicVerificationRequiredError()
  }
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Reuters content is unavailable')
  }
  const result = object(object(await response.json())?.result)
  if (!result) throw new Error('Invalid Reuters content response')
  return result
}

const read: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Reuters author updates require the platform browser')
  const author = args.author
  if (typeof author !== 'string' || !authorSlug.test(author)) throw new Error('Invalid Reuters author selector')
  if (!await page.evaluate(expected => location.origin + location.pathname === expected, accountPage)) {
    throw new Error('Reuters opened a different page')
  }
  const target = new URL('/pf/api/v3/content/fetch/articles-by-topic-v1', origin)
  target.search = new URLSearchParams({ query: JSON.stringify({
    offset: 0, size: 20, topic_url: `/authors/${author}/`, website: 'reuters',
  }) }).toString()
  const rows = (await publisherResult(sessionFetch, target)).articles
  if (!Array.isArray(rows) || !rows.length || rows.length > 20) throw new Error('Invalid Reuters author article list')
  const seen = new Set<string>()
  return rows.map((value) => {
    const row = object(value)
    const path = row?.canonical_url
    const title = typeof row?.title === 'string' ? row.title.trim() : ''
    const summary = typeof row?.description === 'string' ? row.description.trim() : ''
    const publishedAt = row?.published_time
    const authors = row?.authors
    if (row?.website !== 'reuters' || !Array.isArray(authors)
      || !authors.some(value => object(value)?.topic_url === `/authors/${author}/`)
      || typeof path !== 'string' || !articlePath.test(path) || path.length > 1024 || seen.has(path)
      || !title || title.length > 1024
      || publishedAt !== undefined && (typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt)))) {
      throw new Error('Invalid Reuters author article')
    }
    seen.add(path)
    const url = origin + path
    return { id: url, url, title, ...(summary && { summary }), ...(typeof publishedAt === 'string' && { publishedAt }) }
  })
}

/** The selected author's first public page, in publisher order; bodies require the existing same-URL detail reader. */
export const reutersAuthorUpdates = {
  driver: 'local', browser: true, authentication: 'anonymous', origin: accountPage,
  parameters: [{ name: 'author', required: true }],
  args: {}, input: { kind: 'account', argument: 'author', pattern: authorSlug.source.slice(1, -1) },
  networkOrigins: [origin], maxRequests: 1, read,
} satisfies FeedCommand

const readArticle: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Reuters article reads require the platform browser')
  const selected = typeof args.url === 'string' ? URL.parse(args.url) : null
  const path = selected && (selected.pathname.endsWith('/') ? selected.pathname : `${selected.pathname}/`)
  if (!selected || selected.origin !== origin && selected.origin !== 'https://reuters.com'
    || selected.username || selected.password || selected.search || selected.hash
    || !path || !articlePath.test(path)) throw new Error('Invalid Reuters article URL')
  if (!await page.evaluate(expected => location.origin + location.pathname === expected, accountPage)) {
    throw new Error('Reuters opened a different page')
  }
  const target = new URL('/pf/api/v3/content/fetch/article-by-id-or-url-v1', origin)
  target.search = new URLSearchParams({ query: JSON.stringify({ website: 'reuters', website_url: path }) }).toString()
  const article = await publisherResult(sessionFetch, target)
  const title = typeof article.title === 'string' ? article.title.trim() : ''
  const publishedAt = article.published_time
  if (article.website !== 'reuters' || article.canonical_url !== path || !title
    || !Array.isArray(article.content_elements)
    || publishedAt !== undefined && (typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt)))) {
    throw new Error('Invalid Reuters article identity or body')
  }
  const blocks: string[] = []
  let truncated = false
  for (const value of article.content_elements) {
    const element = object(value)
    if (!element || typeof element.type !== 'string') throw new Error('Invalid Reuters article element')
    if (element.type !== 'paragraph' && element.type !== 'header') { truncated = true; continue }
    if (typeof element.content !== 'string' || !element.content.trim()) throw new Error('Invalid Reuters article text')
    blocks.push(`<${element.type === 'paragraph' ? 'p' : 'h2'}>${element.content}</${element.type === 'paragraph' ? 'p' : 'h2'}>`)
  }
  if (!blocks.length) throw new Error('Reuters article text is unavailable')
  return [{ id: selected.href, url: origin + path, title,
    ...(typeof publishedAt === 'string' && { publishedAt }),
    content: { text: blocks.join('\n'), format: 'html', ...(truncated && { truncated: true }) } }]
}

/** Read matching paragraph/header HTML; retain requested URL aliases and mark omitted media as truncated. */
export const reutersArticleDetail: NonNullable<FeedSourceOptions['detail']> = { input: 'url', command: {
  driver: 'local', browser: true, authentication: 'anonymous', origin: accountPage, args: {},
  parameters: [{ name: 'url', required: true }], input: { kind: 'url', argument: 'url',
    pattern: 'https://(?:www\\.)?reuters\\.com/(?:[a-zA-Z0-9_-]+/)+[a-zA-Z0-9_-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}/?' },
  networkOrigins: [origin], maxRequests: 1, read: readArticle,
} }
