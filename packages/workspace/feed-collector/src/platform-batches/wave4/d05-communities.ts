/** Public detail readers for native Chinese finance community posts. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { NativeFeedDetailRoute } from '../../public-api.ts'

const TIGER = 'https://www.laohu8.com'
const GUBA = 'https://guba.eastmoney.com'
const FUTU = 'https://q.futunn.com'
const numericId = /^[1-9]\d{0,19}$/
const gubaPost = /^\/news,([A-Za-z0-9_-]{1,24}),([1-9]\d{0,19})\.html$/
const futuPost = /^\/(?:hk\/|en\/)?feed\/([1-9]\d{0,19})$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function objectJson(body: string | undefined): Record<string, unknown> | undefined {
  if (!body) return undefined
  try {
    return record(JSON.parse(body))
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function target(href: string | undefined, origin: string): URL | undefined {
  if (!href || href.length > 2048 || !URL.canParse(href)) return undefined
  const url = new URL(href)
  if (url.origin !== origin || url.username || url.password || url.search || url.hash) return undefined
  return url
}

function decodeTextarea(text: string): string {
  return text.replace(/&(?:quot|amp|lt|gt|apos|#39);/g, (entity) => {
    switch (entity) {
      case '&quot;': return '"'
      case '&amp;': return '&'
      case '&lt;': return '<'
      case '&gt;': return '>'
      case '&apos;':
      case '&#39;': return "'"
      default: return entity
    }
  })
}

function futuText(nodes: readonly unknown[], depth = 0): string {
  if (depth >= 16) return ''
  const fragments: string[] = []
  for (const value of nodes) {
    const node = record(value)
    if (typeof node?.text === 'string') fragments.push(node.text)
    if (Array.isArray(node?.children)) fragments.push(futuText(node.children, depth + 1))
  }
  return fragments.join('')
}

/** Read only the validated main content of a public finance community post. */
export const wave4D05CommunityDetails: readonly NativeFeedDetailRoute[] = [
  {
    sourceName: '老虎社区', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      if (!numericId.test(item.id)) return undefined
      const url = target(item.url, TIGER) ?? target(item.url, 'https://laohu8.com')
      return url?.pathname === `/post/${item.id}` ? new URL(url.pathname, TIGER) : undefined
    },
    parse(body, item) {
      const textarea = /<textarea\b[^>]*\bid="__APP_DATA__"[^>]*>([\s\S]*?)<\/textarea>/.exec(body)?.[1]
      const post = textarea ? record(objectJson(decodeTextarea(textarea))?.data) : undefined
      if (String(post?.tweetId) !== item.id || post?.readableState !== 1
        || typeof post.text !== 'string' || !post.text.trim()) return undefined
      return { text: post.text.trim(), format: 'text' }
    },
  },
  {
    sourceName: '东方财富股吧', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      const url = target(item.url, GUBA)
      return url && gubaPost.exec(url.pathname)?.[2] === item.id ? url : undefined
    },
    parse(body, item) {
      const url = target(item.url, GUBA)
      const match = url && gubaPost.exec(url.pathname)
      const raw = /<script\b[^>]*>\s*var\s+post_article\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/.exec(body)?.[1]
      const post = objectJson(raw)
      if (!match || String(post?.post_id) !== item.id || match[2] !== item.id || record(post?.post_guba)?.stockbar_code !== match[1]
        || post?.post_state !== 0 || post.post_status !== 0 || post.payauth !== null) return undefined
      const content = post.post_content
      return typeof content === 'string' && content.trim() ? { text: content.trim(), format: 'html' } : undefined
    },
  },
  {
    sourceName: '富途牛牛社区', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      const url = target(item.url, FUTU)
      return url && futuPost.exec(url.pathname)?.[1] === item.id ? url : undefined
    },
    parse(body, item) {
      const raw = /<script\b[^>]*>\s*window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});\s*<\/script>/.exec(body)?.[1]
      const detail = record(objectJson(raw)?.detail)
      const post = record(detail?.feedCommon)
      const modules = detail?.moduleData
      if (detail?.code !== 0 || String(post?.feedId) !== item.id || post?.feedStatus !== 3
        || record(post.viewPermission)?.permissionType !== 0 || !Array.isArray(modules)) return undefined
      const paragraphs = modules.flatMap((value) => {
        const section = record(value)
        return section?.type === 0 && Array.isArray(section.data) ? [futuText(section.data).trim()] : []
      }).filter(Boolean)
      const text = paragraphs.join('\n\n')
      return text ? { text, format: 'text' } : undefined
    },
  },
]
