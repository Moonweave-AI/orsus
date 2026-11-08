/** Public feeds for wave 1 group a05. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function microblogText(html: string): string {
  const text = html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim()
  if (text) return text
  return /alt="([^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() ?? ''
}

function parseMicroblog(body: string): readonly ParsedFeedItem[] {
  const items = record(JSON.parse(body)).items
  if (!Array.isArray(items)) throw new Error('Invalid Micro.blog feed')
  return items.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    if (typeof item.id !== 'string' || !item.id || typeof item.url !== 'string' || !item.url.startsWith('https://')) return []
    const summary = typeof item.summary === 'string' ? item.summary.trim() : ''
    const html = typeof item.content_html === 'string' ? item.content_html : ''
    const title = (typeof item.title === 'string' ? item.title.trim() : '') || summary || microblogText(html)
    if (!title) return []
    const publishedAt = typeof item.date_published === 'string' && item.date_published ? item.date_published : undefined
    return [{ id: item.id, title: title.slice(0, 512), url: item.url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseCodebergRepos(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload.ok !== true || !Array.isArray(payload.data)) throw new Error('Invalid Codeberg repository search')
  return payload.data.flatMap((value): ParsedFeedItem[] => {
    const repo = record(value)
    if (typeof repo.id !== 'number' || !Number.isSafeInteger(repo.id) || repo.id <= 0 || typeof repo.full_name !== 'string' || !repo.full_name.trim() || typeof repo.html_url !== 'string' || !repo.html_url.startsWith('https://codeberg.org/')) return []
    const publishedAt = typeof repo.updated_at === 'string' && repo.updated_at ? repo.updated_at : undefined
    const summary = typeof repo.description === 'string' && repo.description.trim() ? repo.description.trim() : undefined
    return [{ id: String(repo.id), title: repo.full_name.trim(), url: repo.html_url, ...(publishedAt && { publishedAt }),
      ...(summary && { summary }) }]
  })
}

function parsePmlrVolumes(body: string): readonly ParsedFeedItem[] {
  return parseFeed(body, 'https://proceedings.mlr.press/feed.xml').toReversed()
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Micro.blog', flow: 'F4', url: 'https://micro.blog/posts/discover', parse: parseMicroblog },
  { sourceName: 'Micro.blog', flow: 'F3', url: 'https://micro.blog/feeds/photos.json', parse: parseMicroblog },
  { sourceName: 'Codeberg', flow: 'F4', url: 'https://codeberg.org/api/v1/repos/search?sort=stars&order=desc&limit=20', parse: parseCodebergRepos },
  { sourceName: 'Codeberg', flow: 'F5', url: 'https://codeberg.org/api/v1/repos/search?sort=updated&order=desc&limit=20', parse: parseCodebergRepos },
  { sourceName: 'ACL Anthology', flow: 'F5', url: 'https://aclanthology.org/papers/index.xml' },
  { sourceName: 'PMLR', flow: 'F4', url: 'https://proceedings.mlr.press/feed.xml', parse: parsePmlrVolumes },
  { sourceName: 'bioRxiv', flow: 'F4', url: 'https://connect.biorxiv.org/biorxiv_xml.php?subject=all' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Beehiiv', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://rss.beehiiv.com',
    resolve(input, flow) {
      if (flow !== 'F5' || !/^[A-Za-z0-9]{8,32}$/.test(input)) return undefined
      return new URL(`/feeds/${input}.xml`, 'https://rss.beehiiv.com')
    },
  }],
  ['Blogger Blogspot', {
    input: 'account', flows: ['F5'], format: 'xml',
    resolve(input, flow) {
      const name = input.toLowerCase()
      if (flow !== 'F5' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) return undefined
      return new URL(`https://${name}.blogspot.com/feeds/posts/default`)
    },
  }],
  ['Buttondown', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://buttondown.com',
    resolve(input, flow) {
      const name = input.toLowerCase()
      if (flow !== 'F5' || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) return undefined
      return new URL(`/${name}/rss`, 'https://buttondown.com')
    },
  }],
  ['Hackaday', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: 'https://hackaday.com',
    resolve(input, flow) {
      const slug = input.toLowerCase()
      if (flow !== 'F3' || slug.length > 80 || !/^[a-z0-9]+(?:-[a-z0-9]+){0,8}$/.test(slug)) return undefined
      return new URL(`/category/${slug}/feed/`, 'https://hackaday.com')
    },
  }],
  ['Micro.blog', {
    input: 'account', flows: ['F2', 'F5'], format: 'xml',
    resolve(input, flow) {
      const name = input.toLowerCase()
      if (!/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/.test(name)) return undefined
      if (flow === 'F2') return new URL(`/feeds/${name}.xml`, 'https://micro.blog')
      if (flow === 'F5') return new URL(`https://${name}.micro.blog/feed.xml`)
      return undefined
    },
  }],
  ['Codeberg', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: 'https://codeberg.org', parse: parseCodebergRepos,
    resolve(input, flow) {
      const topic = input.toLowerCase()
      if (flow !== 'F3' || !/^[a-z0-9](?:[a-z0-9-]{0,33}[a-z0-9])?$/.test(topic)) return undefined
      const url = new URL('/api/v1/repos/search', 'https://codeberg.org')
      url.search = new URLSearchParams({ q: topic, topic: 'true', sort: 'updated', order: 'desc', limit: '20' }).toString()
      return url
    },
  }],
  ['ScienceDirect', {
    input: 'channel', flows: ['F5'], format: 'xml', fixedOrigin: 'https://rss.sciencedirect.com',
    resolve(input, flow) {
      const issn = input.toUpperCase().replace('-', '')
      if (flow !== 'F5' || !/^[0-9]{7}[0-9X]$/.test(issn)) return undefined
      return new URL(`/publication/science/${issn}`, 'https://rss.sciencedirect.com')
    },
  }],
  ['bioRxiv', {
    input: 'query', flows: ['F2'], format: 'xml', fixedOrigin: 'https://connect.biorxiv.org',
    resolve(input, flow) {
      const subject = input.trim().toLowerCase().replace(/\s+/g, '_')
      if (flow !== 'F2' || subject === 'all' || !/^[a-z]+(?:_[a-z]+)*$/.test(subject)) return undefined
      const url = new URL('/biorxiv_xml.php', 'https://connect.biorxiv.org')
      url.search = new URLSearchParams({ subject }).toString()
      return url
    },
  }],
])
