/** Public feeds for wave 1 group a03. */
import { parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const wordpressNews = 'https://wordpress.org/news/'
const wordpressPosts = wordpressNews + 'wp-json/wp/v2/posts'
const appleStore = 'https://itunes.apple.com'
const applePodcasts = 'https://podcasts.apple.com'
const appleEmbed = 'https://embed.podcasts.apple.com'
const numericId = /^[1-9]\d{0,18}$/

function row(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function httpsUrl(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith('https://') ? value : undefined
}

function plainText(node: DefaultTreeAdapterTypes.Node): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value
  if (node.nodeName === 'script' || node.nodeName === 'style' || node.nodeName === 'template') return ''
  return 'childNodes' in node ? node.childNodes.map(plainText).join(' ') : ''
}

function podcastDescription(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 128_000
    ? plainText(parseFragment(value)).replace(/\s+/gu, ' ').trim() || undefined : undefined
}

function applePage(value: unknown): { url: URL; id: string; episode: boolean } | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : undefined
  if (url?.origin !== applePodcasts || url.username || url.password || url.hash) return undefined
  const show = /^\/[a-z]{2}\/podcast\/[^/]+\/id([1-9]\d{0,18})\/?$/.exec(url.pathname)?.[1]
  const episode = url.searchParams.get('i')
  if (!show || (episode !== null && !numericId.test(episode)) || url.searchParams.getAll('i').length > 1) return undefined
  url.search = episode ? 'i=' + episode : ''
  return { url, id: episode ?? show, episode: episode !== null }
}

function appleShowEmbed(page: ReturnType<typeof applePage>): URL | undefined {
  if (page && !page.episode) return new URL(page.url.pathname.slice(0, 3) + '/podcast/' + page.id, appleEmbed)
}

function podcastSchema(node: DefaultTreeAdapterTypes.Node, id: string, type: string): string | undefined {
  if (node.nodeName === 'script' && 'attrs' in node && node.attrs.some(attr => attr.name === 'id' && attr.value === id)
    && node.attrs.some(attr => attr.name === 'type' && attr.value === type)) {
    return 'childNodes' in node ? node.childNodes.map(plainText).join('') : undefined
  }
  if ('childNodes' in node) for (const child of node.childNodes) {
    const data = podcastSchema(child, id, type)
    if (data) return data
  }
}

function podcastShowDescription(body: DefaultTreeAdapterTypes.Document,
  page: NonNullable<ReturnType<typeof applePage>>): string | undefined {
  const serialized = podcastSchema(body, 'serialized-server-data', 'application/json')
  const data = serialized ? row(JSON.parse(serialized))?.data : undefined
  if (!Array.isArray(data)) return undefined
  for (const entry of data) {
    const envelope = row(entry)
    const intent = row(envelope?.intent)
    const show = row(envelope?.data)
    if (!show || intent?.$kind !== 'PodcastsShowIntent' || intent.showId !== page.id
      || intent.storefront !== page.url.pathname.slice(1, 3) || applePage(show.url)?.id !== page.id
      || show.canonicalURL !== appleShowEmbed(page)?.href || !Array.isArray(show.sections)) continue
    const details = show.sections.map(row).find(section => section?.$kind === 'podcastShowDetailsSection')
    return podcastDescription(details?.description)
  }
}

function parseSteamTopSellers(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  const section = row(row(payload)?.top_sellers)
  if (!section || !Array.isArray(section.items)) throw new Error('Invalid Steam top sellers')
  return section.items.flatMap((value: unknown): ParsedFeedItem[] => {
    const item = row(value)
    if (!item || typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || typeof item.name !== 'string' || !item.name.trim()) return []
    return [{ id: String(item.id), title: item.name.trim(), url: `https://store.steampowered.com/app/${item.id}` }]
  })
}

function parseDiscourseCategories(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  const categories = row(row(payload)?.category_list)?.categories
  if (!Array.isArray(categories)) throw new Error('Invalid Discourse categories')
  return categories.flatMap((value: unknown): ParsedFeedItem[] => {
    const category = row(value)
    if (!category || category.read_restricted !== false || typeof category.id !== 'number' || !Number.isSafeInteger(category.id)) return []
    if (typeof category.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(category.slug)) return []
    if (typeof category.name !== 'string' || !category.name.trim()) return []
    return [{ id: String(category.id), title: category.name.trim(), url: `https://meta.discourse.org/c/${category.slug}/${category.id}.rss` }]
  })
}

function parseWordPressPosts(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid WordPress posts')
  return payload.flatMap((value: unknown): ParsedFeedItem[] => {
    const post = row(value)
    const title = row(post?.title)
    const link = httpsUrl(post?.link)
    if (!post || typeof post.id !== 'number' || !Number.isSafeInteger(post.id) || !title || typeof title.rendered !== 'string' || !link) return []
    const text = title.rendered.replace(/<[^>]*>/g, '').trim()
    if (!text) return []
    const publishedAt = typeof post.date === 'string' && post.date ? post.date : undefined
    return [{ id: String(post.id), title: text, url: link, ...(publishedAt ? { publishedAt } : {}) }]
  })
}

function appleItem(value: unknown, kind: 'podcast' | 'podcast-episode'): ParsedFeedItem[] {
  const item = row(value)
  const url = httpsUrl(item?.trackViewUrl)
  if (!item || item.kind !== kind || typeof item.trackId !== 'number' || !Number.isSafeInteger(item.trackId) || typeof item.trackName !== 'string' || !item.trackName.trim() || !url) return []
  const publishedAt = typeof item.releaseDate === 'string' && item.releaseDate ? item.releaseDate : undefined
  const summary = kind === 'podcast-episode' ? podcastDescription(item.description ?? item.shortDescription) : undefined
  return [{ id: String(item.trackId), title: item.trackName.trim(), url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
}

function parseApplePodcastLookup(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  const results = row(payload)?.results
  if (!Array.isArray(results)) throw new Error('Invalid Apple Podcasts lookup')
  const episodes = results.flatMap(item => appleItem(item, 'podcast-episode'))
  return episodes.length > 0 ? episodes : results.flatMap(item => appleItem(item, 'podcast'))
}

function appleLookup(id: string, entity: 'podcast' | 'podcastEpisode'): URL {
  return new URL(`/lookup?id=${id}&entity=${entity}${entity === 'podcastEpisode' ? '&limit=50' : ''}`, appleStore)
}

const appleSources = [['Apple Podcasts', 'US'], ['Apple Podcasts中文内容', 'CN']] as const

/** Apple's show and episode indexes for the two storefronts. */
export const wave1A03NativeSearch: readonly NativeFeedSearchRoute[] = [
  ...appleSources.flatMap(([sourceName, country]) => (['F4', 'F5'] as const).map((flow): NativeFeedSearchRoute => ({
    sourceName, flow, accept: 'application/json',
    resolve(query) {
      const url = new URL('/search', appleStore)
      url.search = new URLSearchParams({ term: query, media: 'podcast', entity: flow === 'F4' ? 'podcast' : 'podcastEpisode', country, limit: '20' }).toString()
      return url
    },
    parse(body) {
      const results = row(JSON.parse(body))?.results
      if (!Array.isArray(results)) throw new Error('Invalid Apple Podcasts search')
      return results.flatMap(value => appleItem(value, flow === 'F4' ? 'podcast' : 'podcast-episode')).flatMap((item) => {
        const page = applePage(item.url)
        return page?.id === item.id && page.episode === (flow === 'F5') && page.url.pathname.slice(1, 3) === country.toLowerCase()
          ? [{ ...item, url: page.url.href }] : []
      })
    },
  }))),

]

/** Exact Apple show and episode descriptions. */
export const wave1A03NativeDetail: readonly NativeFeedDetailRoute[] = [
  ...appleSources.map(([sourceName]): NativeFeedDetailRoute => ({
    sourceName, coverage: 'summary', accept: 'text/html',
    resolve(item) {
      const page = applePage(item.url ?? item.id)
      if (page && (page.id === item.id || applePage(item.id)?.id === page.id)) return appleShowEmbed(page) ?? page.url
    },
    parse(body, item) {
      const page = applePage(item.url ?? item.id)
      if (!page) return undefined
      const document = parse(body)
      if (!page.episode) {
        const text = podcastShowDescription(document, page)
        return text ? { text, format: 'text' } : undefined
      }
      const data = podcastSchema(document, 'schema:episode', 'application/ld+json')
      const schema = data && row(JSON.parse(data))
      const canonical = applePage(schema && schema.url)
      if (!schema || schema['@type'] !== 'PodcastEpisode' || canonical?.id !== page.id || !canonical.episode) return undefined
      const text = podcastDescription(schema.description)
      return text ? { text, format: 'text' } : undefined
    },
  })),

]

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'MIT Technology Review', flow: 'F4', url: 'https://www.technologyreview.com/feed/' },
  { sourceName: 'TechCrunch', flow: 'F4', url: 'https://techcrunch.com/feed/' },
  { sourceName: 'The Verge', flow: 'F4', url: 'https://www.theverge.com/rss/index.xml' },
  { sourceName: 'The Guardian', flow: 'F4', url: 'https://www.theguardian.com/theguardian/mainsection/topstories/rss' },
  { sourceName: 'Apple Podcasts', flow: 'F4', url: 'https://itunes.apple.com/us/rss/toppodcasts/limit=25/xml' },
  { sourceName: 'Steam', flow: 'F1', url: 'https://store.steampowered.com/feeds/newreleases.xml' },
  { sourceName: 'Steam', flow: 'F3', url: 'https://store.steampowered.com/feeds/news/app/730/' },
  { sourceName: 'Steam', flow: 'F4', url: 'https://store.steampowered.com/api/featuredcategories/?cc=US&l=english', parse: parseSteamTopSellers },
  { sourceName: 'Discourse站点集群', flow: 'F2', url: 'https://meta.discourse.org/categories.json', parse: parseDiscourseCategories },
  { sourceName: 'Discourse站点集群', flow: 'F4', url: 'https://meta.discourse.org/top.rss' },
  { sourceName: 'Discourse站点集群', flow: 'F5', url: 'https://meta.discourse.org/posts.rss' },
  { sourceName: '博客CMS公开API', flow: 'F2', url: 'https://wordpress.org/news/feed/' },
  { sourceName: '博客CMS公开API', flow: 'F5', url: wordpressPosts + '?per_page=20', parse: parseWordPressPosts },
  { sourceName: '官方产品Changelog', flow: 'F5', url: 'https://github.blog/changelog/feed/' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Apple Podcasts', {
    input: 'channel', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://itunes.apple.com',
    resolve(input, flow) {
      const id = input.trim()
      if (!/^[0-9]{1,20}$/.test(id)) return undefined
      if (flow === 'F2') return appleLookup(id, 'podcast')
      if (flow === 'F5') return appleLookup(id, 'podcastEpisode')
      return undefined
    },
    parse: parseApplePodcastLookup,
  }],
  ['Substack邮件订阅', {
    input: 'account', flows: ['F5'], format: 'xml',
    resolve(input, flow) {
      const name = input.trim().toLowerCase()
      if (flow !== 'F5' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) return undefined
      return new URL(`https://${name}.substack.com/feed`)
    },
  }],
  ['博客园', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://feed.cnblogs.com',
    resolve(input, flow) {
      const id = input.trim()
      if (flow !== 'F5' || !/^[1-9][0-9]{0,9}$/.test(id)) return undefined
      return new URL(`https://feed.cnblogs.com/blog/u/${id}/rss/`)
    },
  }],
])
