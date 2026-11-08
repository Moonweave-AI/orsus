/** Public feeds for wave 1 group a18. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const DAILYMOTION_USER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,29}$/
const ODYSEE_CHANNEL = /^@[A-Za-z0-9][A-Za-z0-9_-]{0,63}:[A-Za-z0-9]{1,40}$/
const DISQUS_FORUM = /^(?:[A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9-]{0,48}[A-Za-z0-9])$/
const DISQUS_USER = /^[A-Za-z0-9_-]{2,30}(?::[A-Za-z0-9_-]{2,30})?$/
const DISQUS_API_KEY = 'zgxiDh9lt6pW3WAq33sgp9bbWh3O1JvnThmS7P8vk7OlBGmtU9jkD4a5Y47S0BAn'
const JETBRAINS_PLUGIN = /^[1-9][0-9]{0,7}$/
const PACKAGIST_PACKAGE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*\/[a-z0-9]+(?:[._-][a-z0-9]+)*$/
const RUBYGEM_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const DAILYMOTION_FIELDS = 'fields=id,title,url,created_time,description&limit=20'

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(message, { cause: error })
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function epochSeconds(value: unknown): string | undefined {
  const seconds = typeof value === 'number' && Number.isSafeInteger(value) ? value
    : typeof value === 'string' && /^[0-9]{10}$/.test(value) ? Number(value) : undefined
  if (seconds === undefined || seconds < 1_000_000_000) return undefined
  return new Date(seconds * 1000).toISOString()
}

function epochMillis(value: unknown): string | undefined {
  const millis = typeof value === 'number' && Number.isSafeInteger(value) ? value
    : typeof value === 'string' && /^[0-9]{13}$/.test(value) ? Number(value) : undefined
  if (millis === undefined || millis < 1_000_000_000_000) return undefined
  return new Date(millis).toISOString()
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseDailymotion(body: string): readonly ParsedFeedItem[] {
  const list = record(readJson(body, 'Invalid Dailymotion feed'))?.list
  if (!Array.isArray(list)) throw new Error('Invalid Dailymotion feed')
  return list.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    if (!entry) return []
    const id = entry.id
    const title = text(entry.title)
    if (typeof id !== 'string' || !/^x[a-z0-9]{1,20}$/.test(id) || !title) return []
    const url = `https://www.dailymotion.com/video/${id}`
    if (entry.url !== url) return []
    const publishedAt = epochSeconds(entry.created_time)
    const summary = text(entry.description)
    return [{ id, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function parseDisqus(body: string, kind: 'threads' | 'posts'): readonly ParsedFeedItem[] {
  const message = kind === 'threads' ? 'Invalid Disqus popular threads' : 'Invalid Disqus author posts'
  const payload = record(readJson(body, message))
  const response = payload?.response
  if (payload?.code !== 0 || !Array.isArray(response)) throw new Error(message)
  if (response.length === 0) return []
  if (kind === 'posts') return parseDisqusPosts(response)
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const value of response) {
    if (items.length >= 30) break
    const thread = record(value)
    const rawId = thread?.id
    const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : text(rawId)
    const title = text(thread?.title)
    const link = text(thread?.link)
    if (!id || !title || !link || seen.has(id)) continue
    let url: string
    try {
      const parsed = new URL(link)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue
      url = parsed.href
    } catch {
      continue
    }
    seen.add(id)
    const publishedAt = text(thread?.createdAt)
    items.push({ id, title, url, ...(publishedAt && { publishedAt }) })
  }
  if (items.length === 0) throw new Error('Invalid Disqus popular threads')
  return items
}

function plainMessage(value: string): string {
  return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function parseDisqusPosts(response: readonly unknown[]): readonly ParsedFeedItem[] {
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const value of response) {
    if (items.length >= 30) break
    const post = record(value)
    const thread = record(post?.thread)
    const id = text(post?.id)
    const title = text(post?.raw_message) ?? (typeof post?.message === 'string' ? plainMessage(post.message) : undefined) ?? text(thread?.title)
    const link = text(thread?.link)
    if (!post || post.isDeleted === true || post.isSpam === true || !id || !title || !link || seen.has(id)) continue
    const parsed = URL.parse(link)
    if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) continue
    parsed.protocol = 'https:'
    seen.add(id)
    const publishedAt = text(post.createdAt)
    const body = text(post.raw_message)
    items.push({ id, title: title.slice(0, 512), url: parsed.href, ...(publishedAt && { publishedAt }),
      ...(body && { content: { text: body, format: 'text' } }) })
  }
  if (items.length === 0) throw new Error('Invalid Disqus author posts')
  return items
}

function odyseeQuery(order: 'trending_mixed' | 'effective_amount'): string {
  return JSON.stringify({
    jsonrpc: '2.0', method: 'claim_search', id: 1,
    params: { page_size: 20, no_totals: true, claim_type: 'stream', stream_types: ['video'], order_by: [order] },
  })
}

function odyseeUrl(canonical: unknown): string | undefined {
  if (typeof canonical !== 'string' || !canonical.startsWith('lbry://')) return undefined
  const path = canonical.slice('lbry://'.length)
  if (!/^@[^#\s/?\\]+#[0-9a-f]+\/[^#\s/?\\]+#[0-9a-f]+$/.test(path)) return undefined
  return `https://odysee.com/${path.replaceAll('#', ':')}`
}

function parseOdysee(body: string): readonly ParsedFeedItem[] {
  const items = record(record(readJson(body, 'Invalid Odysee feed'))?.result)?.items
  if (!Array.isArray(items)) throw new Error('Invalid Odysee feed')
  return items.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const details = record(entry?.value)
    if (!entry || !details) return []
    const claim = entry.claim_id
    const title = text(details.title)
    const url = odyseeUrl(entry.canonical_url)
    if (typeof claim !== 'string' || !/^[0-9a-f]{40}$/.test(claim) || !title || !url) return []
    const publishedAt = epochSeconds(details.release_time) ?? epochSeconds(record(entry.meta)?.creation_timestamp)
    return [{ id: claim, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function pluginUrl(link: unknown, pattern: RegExp): string | undefined {
  if (typeof link !== 'string' || link.includes('..') || !pattern.test(link)) return undefined
  return `https://plugins.jetbrains.com${link}`
}

function parseJetBrainsPlugins(body: string): readonly ParsedFeedItem[] {
  const plugins = record(readJson(body, 'Invalid JetBrains Marketplace feed'))?.plugins
  if (!Array.isArray(plugins)) throw new Error('Invalid JetBrains Marketplace feed')
  return plugins.flatMap((value): ParsedFeedItem[] => {
    const plugin = record(value)
    if (!plugin) return []
    const title = text(plugin.name)
    const url = pluginUrl(plugin.link, /^\/plugin\/[0-9]+-[A-Za-z0-9._-]+$/)
    if (typeof plugin.id !== 'number' || !Number.isSafeInteger(plugin.id) || plugin.id < 1 || !title || !url) return []
    const publishedAt = epochMillis(plugin.cdate)
    const summary = text(plugin.preview)
    return [{ id: `${plugin.id}:${typeof plugin.cdate === 'number' || typeof plugin.cdate === 'string' ? plugin.cdate : ''}`, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function parseJetBrainsUpdates(body: string): readonly ParsedFeedItem[] {
  const updates = readJson(body, 'Invalid JetBrains plugin updates')
  if (!Array.isArray(updates)) throw new Error('Invalid JetBrains plugin updates')
  return updates.flatMap((value): ParsedFeedItem[] => {
    const update = record(value)
    if (!update) return []
    const title = text(update.version)
    const url = pluginUrl(update.link, /^\/plugin\/[0-9]+-[A-Za-z0-9._-]+\/versions\/[A-Za-z]+\/[0-9]+$/)
    if (typeof update.id !== 'number' || !Number.isSafeInteger(update.id) || update.id < 1 || !title || !url) return []
    const publishedAt = epochMillis(update.cdate)
    return [{ id: String(update.id), title, url, ...(publishedAt && { publishedAt }) }]
  })
}

const JETBRAINS = 'https://plugins.jetbrains.com'

function jetBrainsIdentity(item: Pick<ParsedFeedItem, 'id' | 'url'>): { plugin: string; update?: string } | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== JETBRAINS || url.username || url.password || url.search || url.hash) return undefined
  const match = /^\/plugin\/([1-9]\d{0,11})-[A-Za-z0-9._-]+(?:\/versions\/[A-Za-z]+\/([1-9]\d{0,14}))?$/.exec(url.pathname)
  const plugin = match?.[1]
  const update = match?.[2]
  if (!plugin || (update ? item.id !== update : !item.id.startsWith(`${plugin}:`))) return undefined
  return { plugin, ...(update && { update }) }
}

/** Search the public JetBrains Marketplace plugin catalog. */
export const jetBrainsSearch: NativeFeedSearchRoute = {
  sourceName: 'JetBrains Marketplace', flow: 'F5', accept: 'application/json',
  resolve(query) {
    const url = new URL('/api/searchPlugins', JETBRAINS)
    url.search = new URLSearchParams({ search: query, max: '20', offset: '0' }).toString()
    return url
  },
  parse: parseJetBrainsPlugins,
}

/** Read the plugin description or the changelog of the retained Marketplace version. */
export const jetBrainsDetail: NativeFeedDetailRoute = {
  sourceName: 'JetBrains Marketplace', accept: 'application/json',
  resolve(item) {
    const identity = jetBrainsIdentity(item)
    if (!identity) return undefined
    return new URL(identity.update ? `/api/updates/${identity.update}` : `/api/plugins/${identity.plugin}`, JETBRAINS)
  },
  parse(body, item) {
    const identity = jetBrainsIdentity(item)
    const row = record(readJson(body, 'Invalid JetBrains Marketplace detail'))
    if (!identity || !row || typeof row.id !== 'number' || pluginUrl(row.link, /^\/plugin\//) !== item.url) return undefined
    if (identity.update ? String(row.id) !== identity.update
      || String(row.pluginId) !== identity.plugin : String(row.id) !== identity.plugin) return undefined
    const description = text(identity.update ? row.notes : row.description)
    return description ? { text: description, format: 'html' } : undefined
  },
}

function parsePackagistPopular(body: string): readonly ParsedFeedItem[] {
  const packages = record(readJson(body, 'Invalid Packagist popular packages'))?.packages
  if (!Array.isArray(packages)) throw new Error('Invalid Packagist popular packages')
  return packages.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    if (!entry || typeof entry.name !== 'string' || !PACKAGIST_PACKAGE.test(entry.name)) return []
    const url = `https://packagist.org/packages/${entry.name}`
    if (entry.url !== url) return []
    const summary = text(entry.description)
    return [{ id: entry.name, title: entry.name, url, ...(summary && { summary }) }]
  })
}

function parseRubyGemsUpdated(body: string): readonly ParsedFeedItem[] {
  const gems = readJson(body, 'Invalid RubyGems just-updated feed')
  if (!Array.isArray(gems)) throw new Error('Invalid RubyGems just-updated feed')
  return gems.flatMap((value): ParsedFeedItem[] => {
    const gem = record(value)
    const name = gem?.name
    const version = text(gem?.version)
    if (!gem || gem.yanked === true || typeof name !== 'string' || !RUBYGEM_NAME.test(name) || !version) return []
    const url = `https://rubygems.org/gems/${name}`
    if (gem.project_uri !== url) return []
    const publishedAt = typeof gem.version_created_at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(gem.version_created_at) ? gem.version_created_at : undefined
    const summary = text(gem.info)
    return [{ id: `${name}:${version}`, title: `${name} ${version}`, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Dailymotion', flow: 'F1', url: `https://api.dailymotion.com/videos?${DAILYMOTION_FIELDS}&sort=trending`, parse: parseDailymotion },
  { sourceName: 'Dailymotion', flow: 'F4', url: `https://api.dailymotion.com/videos?${DAILYMOTION_FIELDS}&sort=visited-today`, parse: parseDailymotion },
  { sourceName: 'Odysee', flow: 'F1', url: 'https://api.na-backend.odysee.com/api/v1/proxy', postJson: odyseeQuery('trending_mixed'), parse: parseOdysee },
  { sourceName: 'Odysee', flow: 'F4', url: 'https://api.na-backend.odysee.com/api/v1/proxy', postJson: odyseeQuery('effective_amount'), parse: parseOdysee },
  { sourceName: 'JetBrains Marketplace', flow: 'F4', url: 'https://plugins.jetbrains.com/api/searchPlugins?max=20&offset=0&orderBy=downloads', parse: parseJetBrainsPlugins },
  { sourceName: 'JetBrains Marketplace', flow: 'F5', url: 'https://plugins.jetbrains.com/api/searchPlugins?max=20&offset=0&orderBy=update%20date', parse: parseJetBrainsPlugins },
  { sourceName: 'Packagist', flow: 'F4', url: 'https://packagist.org/explore/popular.json?page=1&per_page=20', parse: parsePackagistPopular },
  { sourceName: 'RubyGems', flow: 'F4', url: 'https://rubygems.org/api/v1/activity/just_updated.json', parse: parseRubyGemsUpdated },
  { sourceName: 'Replicate', flow: 'F5', url: 'https://replicate.com/blog/rss' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['Dailymotion', {
    input: 'account', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://api.dailymotion.com', parse: parseDailymotion,
    resolve(input, flow) {
      if (!DAILYMOTION_USER.test(input)) return undefined
      if (flow === 'F2') return new URL(`https://api.dailymotion.com/user/${input}/subscriptions?${DAILYMOTION_FIELDS}`)
      if (flow === 'F5') return new URL(`https://api.dailymotion.com/user/${input}/videos?${DAILYMOTION_FIELDS}`)
      return undefined
    },
  }],
  ['Odysee', {
    input: 'channel', flows: ['F5'], format: 'xml', fixedOrigin: 'https://odysee.com',
    resolve(input, flow) {
      if (flow !== 'F5' || !ODYSEE_CHANNEL.test(input)) return undefined
      return new URL(`https://odysee.com/$/rss/${input}`)
    },
  }],
  ['Disqus公开讨论', {
    input: 'community', inputByFlow: { F5: 'account' }, flows: ['F3', 'F4', 'F5'], format: 'xml',
    resolve(input, flow) {
      if (flow === 'F5') {
        if (!DISQUS_USER.test(input)) return undefined
        const url = new URL('https://disqus.com/api/3.0/users/listPosts.json')
        url.searchParams.set('user', input)
        url.searchParams.set('related', 'thread')
        url.searchParams.set('limit', '20')
        url.searchParams.set('api_key', DISQUS_API_KEY)
        return url
      }
      if (!DISQUS_FORUM.test(input)) return undefined
      if (flow === 'F3') return new URL(`https://${input}.disqus.com/latest.rss`)
      if (flow !== 'F4') return undefined
      const url = new URL('https://disqus.com/api/3.0/threads/listPopular.json')
      url.searchParams.set('forum', input)
      url.searchParams.set('interval', '7d')
      url.searchParams.set('limit', '20')
      url.searchParams.set('api_key', DISQUS_API_KEY)
      return url
    },
    async read(url, get) {
      const body = await get(url)
      if (url.pathname === '/latest.rss') return parseFeed(body, url.href)
      // Both API methods include raw_message. The selected endpoint determines the result type.
      return parseDisqus(body, url.pathname === '/api/3.0/threads/listPopular.json' ? 'threads' : 'posts')
    },
  }],
  ['JetBrains Marketplace', {
    input: 'channel', flows: ['F2'], format: 'json', fixedOrigin: 'https://plugins.jetbrains.com', parse: parseJetBrainsUpdates,
    resolve(input, flow) {
      if (flow !== 'F2' || !JETBRAINS_PLUGIN.test(input)) return undefined
      return new URL(`https://plugins.jetbrains.com/api/plugins/${input}/updates?size=20`)
    },
  }],
  ['Packagist', {
    input: 'repository', flows: ['F2'], format: 'xml', fixedOrigin: 'https://packagist.org',
    resolve(input, flow) {
      if (flow !== 'F2' || !PACKAGIST_PACKAGE.test(input)) return undefined
      const slash = input.indexOf('/')
      return new URL(`https://packagist.org/feeds/package.${input.slice(0, slash)}/${input.slice(slash + 1)}.rss`)
    },
  }],
  ['RubyGems', {
    input: 'repository', flows: ['F2'], format: 'xml', fixedOrigin: 'https://rubygems.org',
    resolve(input, flow) {
      if (flow !== 'F2' || !RUBYGEM_NAME.test(input)) return undefined
      return new URL(`https://rubygems.org/gems/${input}/versions.atom`)
    },
  }],
])

/** The newest public comments for a retained Disqus thread. */
export const disqusThreadDetail: NativeFeedDetailRoute = {
  sourceName: 'Disqus公开讨论', coverage: 'summary', accept: 'application/json',
  resolve(item, flow) {
    if (flow !== 'F4' || !/^[1-9][0-9]{0,19}$/.test(item.id) || !item.url) return undefined
    const url = new URL('https://disqus.com/api/3.0/threads/listPosts.json')
    url.search = new URLSearchParams({
      thread: item.id, limit: '20', order: 'desc', include: 'approved', api_key: DISQUS_API_KEY,
    }).toString()
    return url
  },
  parse(body, item) {
    const data = record(readJson(body, 'Invalid Disqus thread comments'))
    if (data?.code !== 0 || !Array.isArray(data.response)) return undefined
    const messages = data.response.slice(0, 20).flatMap((value) => {
      const post = record(value)
      const message = text(post?.message)
      return post?.thread === item.id && post.isDeleted === false && post.isSpam === false
        && post.isApproved === true && message ? [message] : []
    })
    return messages.length ? { text: messages.join('<hr>'), format: 'html' } : undefined
  },
}
