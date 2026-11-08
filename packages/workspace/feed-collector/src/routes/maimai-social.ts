/** Maimai's public topic chart, selected discussions and creator posts. */
import { JSDOM } from 'jsdom'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { NativeFeedDetailRoute } from '../public-api.ts'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

const origin = 'https://maimai.cn'
const topicPath = '/n/content/global-topic'
const rankPath = '/n/content/hot-rank/topic'
const creatorPath = '/n/content/gossip-profile/'
const topicCode = /^[A-Za-z0-9]{6,24}$/
const postId = /^[1-9]\d{0,15}$/
const gossipKey = /^[a-f0-9]{32}$/
const articleKey = /^[A-Za-z0-9_-]{12,64}$/
const creatorCode = /^[A-Za-z0-9+/_-]{8,32}$/
const accept = 'text/html, application/xhtml+xml'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function selectedTopic(url: URL): string | undefined {
  const id = url.searchParams.get('topic_id')
  return url.origin === origin && !url.username && !url.password && !url.hash && url.pathname === topicPath
    && url.searchParams.getAll('topic_id').length === 1 && id && topicCode.test(id) ? id : undefined
}

function topicUrl(id: string): URL {
  const url = new URL(topicPath, origin)
  url.searchParams.set('topic_id', id)
  return url
}

function topicTags(value: unknown, topic: string): boolean {
  return Array.isArray(value) && value.some(tag => record(tag)?.id === topic)
}

function postItem(row: Record<string, unknown>, label: string): ParsedFeedItem {
  const style = record(row.style1)
  const isGossip = row.egid !== undefined
  const id = typeof row.id === 'number' && Number.isSafeInteger(row.id) ? String(row.id) : text(row.id)
  const key = text(isGossip ? row.egid : row.efid)
  if (!id || !postId.test(id) || !key || !(isGossip ? gossipKey : articleKey).test(key)) {
    throw new Error('Invalid Maimai post identity')
  }
  const target = isGossip ? new URL(`/community/gossip-detail/${id}`, origin) : new URL('/article/detail', origin)
  target.search = new URLSearchParams(isGossip ? { egid: key, gid: id } : { efid: key, fid: id }).toString()

  const body = isGossip ? text(row.copy_text) ?? text(row.text) : text(style?.copy_text)
  const title = text(isGossip ? row.title : style?.title) ?? body?.split('\n', 1)[0]?.trim() ?? label
  const author = text(record(isGossip ? row.author_info : style?.header)?.name)
  return {
    id: isGossip ? `gossip:${id}` : id,
    title: title.slice(0, 160),
    url: target.href,
    summary: [label, author === label ? undefined : author].filter(Boolean).join(' · '),
    ...(body && { content: { text: body.slice(0, 16_000), format: 'text', truncated: true } }),
  }
}

function pageState(body: string) {
  const { window } = new JSDOM(body)
  try {
    const json = window.document.querySelector('script#__NEXT_DATA__[type="application/json"]')?.textContent
    const state = json ? record(JSON.parse(json)) : undefined
    return { state, page: record(record(state?.props)?.pageProps) }
  } finally {
    window.close()
  }
}

function parseTopic(body: string, topic: string): readonly ParsedFeedItem[] {
  const { state, page } = pageState(body)
  const header = record(page?.topicHeader)
  const label = text(header?.topic_name)
  const feeds = page?.topicFeeds
  if (state?.page !== '/global-topic' || record(state.query)?.topic_id !== topic || page?.pageError !== null
    || header?.id !== topic || !label || !Array.isArray(feeds) || feeds.length > 20) {
    throw new Error('Invalid Maimai public topic')
  }
  const items = new Map<string, ParsedFeedItem>()
  const topicTarget = encodeURIComponent(`taoumaimai://rct?component=GossipGlobalTopicList&topic_id=${topic}&`)
  for (const row of feeds) {
    const post = record(row)
    if (!post) throw new Error('Invalid Maimai topic post')
    const style = record(post.style1)
    const matches = post.egid !== undefined ? topicTags(post.global_topics, topic)
      : topicTags(style?.topics, topic) || text(style?.text)?.includes(` v=${topicTarget}`)
    if (!matches) continue
    const item = postItem(post, label)
    if (!items.has(item.id)) items.set(item.id, item)
  }
  if (!items.size && header.feed_count !== 0) throw new Error('Maimai topic returned no identifiable posts')
  return [...items.values()]
}

function parseHotTopics(body: string): readonly ParsedFeedItem[] {
  const { state, page } = pageState(body)
  const topics = page?.topics
  if (state?.page !== '/hot-rank/topic' || page?.pageStatus !== 'success' || page.pageTitle !== '脉脉热榜'
    || !Array.isArray(topics) || !topics.length || topics.length > 100) throw new Error('Invalid Maimai hot topic chart')
  const seen = new Set<string>()
  return topics.map((value, index) => {
    const topic = record(value)
    const id = text(topic?.id)
    const title = text(topic?.name)
    const schema = typeof topic?.schema === 'string' ? URL.parse(topic.schema) : null
    if (!id || !topicCode.test(id) || !title || seen.has(id) || schema?.protocol !== 'taoumaimai:'
      || schema.hostname !== 'rct' || schema.searchParams.get('component') !== 'GossipGlobalTopicList'
      || schema.searchParams.getAll('topic_id').length !== 1 || schema.searchParams.get('topic_id') !== id) {
      throw new Error('Invalid Maimai ranked topic')
    }
    seen.add(id)
    const badge = text(record(topic?.hot_type_card)?.text)
    return { id: `topic:${id}`, title, url: topicUrl(id).href, summary: [`#${index + 1}`, badge].filter(Boolean).join(' · ') }
  })
}

const maimaiTopic: FeedInputAdapter = {
  input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: origin, maxRequests: 1,
  resolve(input) {
    if (topicCode.test(input)) return topicUrl(input)
    const url = URL.parse(input)
    const topic = url && selectedTopic(url)
    return topic ? topicUrl(topic) : undefined
  },
  async readFixed(url, fetcher) {
    const topic = selectedTopic(url)
    if (!topic) throw new Error('Missing Maimai topic identity')
    const response = await fetcher(url, { headers: { accept } })
    return parseTopic(await response.text(), topic)
  },
}

function creatorUrl(guid: string): URL {
  return new URL(creatorPath + encodeURIComponent(guid), origin)
}

function selectedCreator(url: URL): string | undefined {
  if (url.origin !== origin || url.username || url.password || url.hash || !url.pathname.startsWith(creatorPath)) return undefined
  const encoded = url.pathname.slice(creatorPath.length)
  if (!/^(?:[A-Z0-9+_-]|%2[BF]){8,32}$/i.test(encoded)) return undefined
  const guid = decodeURIComponent(encoded)
  return creatorCode.test(guid) ? guid : undefined
}

const maimaiCreator: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: origin, maxRequests: 1,
  resolve(input) {
    if (creatorCode.test(input)) return creatorUrl(input)
    const url = URL.parse(input)
    const guid = url && selectedCreator(url)
    return guid ? creatorUrl(guid) : undefined
  },
  async readFixed(url, fetcher) {
    const guid = selectedCreator(url)
    if (!guid) throw new Error('Missing Maimai creator identity')
    const response = await fetcher(url, { headers: { accept } })
    const { state, page } = pageState(await response.text())
    const profile = record(page?.profileHeader)
    const profileIdentity = record(profile?.community_info_status)
    const nickname = text(record(profileIdentity?.nickname_status)?.nickname)
    const avatarUrl = text(record(profileIdentity?.avatar_status)?.avatar_url)
    const avatar = avatarUrl && URL.parse(avatarUrl)
    const authorAvatar = avatar && avatar.protocol === 'https:' && /^[if]\d+\.taou\.com$/.test(avatar.hostname)
      && !avatar.username && !avatar.password && /^\/maimai\/p\/\d+\//.test(avatar.pathname) ? avatarUrl : undefined
    const share = text(record(page?.shareData)?.link)
    const declared = share && URL.parse(share)
    const gossips = page?.gossips
    if (state?.page !== '/gossip-profile/[guid]' || record(state.query)?.guid !== guid || page?.pageStatus !== 'success'
      || profile?.guid !== guid || profile.result !== 'ok' || !nickname || !declared || selectedCreator(declared) !== guid
      || !Array.isArray(gossips) || gossips.length > 20) throw new Error('Invalid Maimai creator page')
    const items = new Map<string, ParsedFeedItem>()
    for (const row of gossips) {
      const post = record(row)
      const author = record(post?.author_info)
      if (!post || !text(post.egid) || text(author?.name) !== nickname
        || (post.guid ? post.guid !== guid : !authorAvatar || author?.avatar !== authorAvatar)) {
        throw new Error('Maimai post belongs to another creator')
      }
      const item = postItem(post, nickname)
      if (!items.has(item.id)) items.set(item.id, item)
    }
    if (!items.size && record(profile.author_stats)?.gossip !== 0) throw new Error('Maimai creator returned no identifiable posts')
    return [...items.values()]
  },
}

/** Public share-page readers for selected Maimai topics and creators. */
export const maimaiSocialInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['脉脉', maimaiTopic], ['脉脉职场动态', maimaiTopic], ['脉脉', maimaiCreator], ['脉脉职场动态', maimaiCreator],
]

/** The numbered public topic chart in the Maimai catalog. */
export const maimaiSocialRoutes: readonly FeedRoute[] = [{
  sourceName: '脉脉', flow: 'F4', url: origin + rankPath, parse: parseHotTopics,
}]

/** Exact public topic metadata for a retained Maimai chart entry. */
export const maimaiSocialDetails: readonly NativeFeedDetailRoute[] = [{
  sourceName: '脉脉', coverage: 'summary', accept,
  resolve(item, flow) {
    const url = item.url && URL.parse(item.url)
    const topic = url && selectedTopic(url)
    return flow === 'F4' && topic && item.id === `topic:${topic}` ? topicUrl(topic) : undefined
  },
  parse(body, item) {
    const topic = item.id.slice('topic:'.length)
    const { state, page } = pageState(body)
    const header = record(page?.topicHeader)
    const title = text(header?.topic_name)
    const count = header?.feed_count
    if (state?.page !== '/global-topic' || record(state.query)?.topic_id !== topic || page?.pageError !== null
      || header?.id !== topic || !title || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return undefined
    const description = text(header.topic_desc)
    return { format: 'text', text: [title, description, `${count} 条帖子`].filter(Boolean).join('\n') }
  },
}]
