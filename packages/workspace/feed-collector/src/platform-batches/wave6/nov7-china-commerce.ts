/** Exact retained Dewu image-post reads from the publisher's public share document. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://m.dewu.com'
const POST_ID = /^[1-9]\d{0,15}$/
const SHARE_PATHS = new Set(['/rn-activity/community-share', '/h5-sociality/community/community-share'])

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : undefined
}

function postId(value: unknown): string | undefined {
  const id = typeof value === 'string' ? value
    : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
  return POST_ID.test(id) ? id : undefined
}

function resolvePost(item: Pick<ParsedFeedItem, 'id' | 'url'>): URL | undefined {
  const url = item.url ? URL.parse(item.url) : undefined
  if (!POST_ID.test(item.id) || !url || url.origin !== ORIGIN || url.username || url.password
    || !SHARE_PATHS.has(url.pathname) || url.searchParams.getAll('trendId').length !== 1
    || url.searchParams.get('trendId') !== item.id) return undefined
  return new URL(`${ORIGIN}/rn-activity/community-share?trendId=${item.id}`)
}

function parseImagePost(body: string, item: Pick<ParsedFeedItem, 'id' | 'url'>): FeedItemBody | undefined {
  if (!resolvePost(item)) return undefined
  const raw = /<script\b[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(body)?.[1]
  if (!raw) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
  const state = record(parsed)
  const props = record(record(state?.props)?.pageProps)
  const response = record(props?.metaOGInfo)
  if (state?.page !== '/community/community-share' || postId(record(state.query)?.trendId) !== item.id
    || postId(props?.trendId) !== item.id || response?.code !== 200 || !Array.isArray(response.data)) return undefined
  const matching = response.data.flatMap((value) => {
    const content = record(record(value)?.content)
    return postId(content?.contentId) === item.id && content ? [content] : []
  })
  const content = matching.length === 1 ? matching[0] : undefined
  const caption = typeof content?.content === 'string' ? content.content.trim() : ''
  const media = record(content?.media)?.list
  if (!content || content.contentType !== 0 || !Array.isArray(media)) return undefined
  const images: string[] = []
  for (const value of media) {
    const image = record(value)
    const url = typeof image?.url === 'string' ? URL.parse(image.url) : undefined
    if (image?.mediaType !== 'img' || !url || url.protocol !== 'https:' || url.username || url.password) return undefined
    images.push(url.href)
  }
  if (!caption && images.length === 0) return undefined
  return { text: [caption, ...new Set(images)].filter(Boolean).join('\n\n'), format: 'text' }
}

/** Image-post text and original image links; video and unavailable shares return no body. */
export const nov7ChinaCommerceDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: '得物',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'text/html',
  resolve: resolvePost,
  parse: parseImagePost,
}]
