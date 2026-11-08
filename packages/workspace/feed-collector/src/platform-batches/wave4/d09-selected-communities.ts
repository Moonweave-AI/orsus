/** Public discussions and list activity on explicitly selected communities. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const BANGUMI = 'https://bgm.tv'
const BANGUMI_API = 'https://next.bgm.tv'
const ANILIST = 'https://anilist.co'
const ANILIST_API = 'https://graphql.anilist.co'
const GAMEJOLT = 'https://gamejolt.com'
const GOODREADS = 'https://www.goodreads.com'
const HACKERONE = 'https://hackerone.com'
const HACKERONE_API = 'https://api.hackerone.com'
const BANGUMI_TOPIC = /^\/group\/topic\/([1-9]\d{0,9})$/
const GAMEJOLT_POST = /^\/p\/([a-z0-9][a-z0-9-]{0,140}-([a-z0-9]{8}))$/
const GOODREADS_TOPIC = /^\/topic\/show\/([1-9]\d{0,9})(?:-[^/?#]+)?$/
const GOODREADS_GROUP = /^\/group\/show\/([1-9]\d{0,9})(?:-[^/?#]+)?$/
const HACKERONE_REPORT = /^\/reports\/([1-9]\d{0,9})$/
const COMMUNITY = /^[a-z0-9][a-z0-9_-]{0,79}$/i

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function array(value: unknown, message: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(message)
  return value
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function id(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
}

function date(value: unknown, scale = 1000): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value * scale > 8.64e15) return undefined
  return new Date(value * scale).toISOString()
}

function page(value: string | undefined, origin: string): URL | undefined {
  const url = value && URL.parse(value, origin)
  if (url && url.origin === origin && !url.username && !url.password && !url.search && !url.hash) return url
}

async function responseText(fetcher: typeof fetch, url: URL, accept = 'application/json', body?: string): Promise<string> {
  const response = await fetcher(url, {
    headers: { accept, 'user-agent': DEFAULT_USER_AGENT, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { method: 'POST', body }),
  })
  if (!response.ok) throw new Error(`Community read returned HTTP ${response.status}`)
  return response.text()
}

function groupName(input: string): string | undefined {
  if (COMMUNITY.test(input)) return input
  const url = URL.parse(input)
  if (!url || !['https://bgm.tv', 'https://bangumi.tv', 'https://chii.in'].includes(url.origin) || url.search || url.hash || url.username || url.password) return undefined
  return /^\/group\/([a-z0-9][a-z0-9_-]{0,79})(?:\/forum)?\/?$/i.exec(url.pathname)?.[1]
}

const bangumiGroups: FeedInputAdapter = {
  input: 'community', flows: ['F3'], format: 'json', fixedOrigin: BANGUMI_API, maxRequests: 2,
  resolve(input) {
    const name = groupName(input)
    return name ? new URL(`/p1/groups/${name}/topics?limit=20`, BANGUMI_API) : undefined
  },
  async readFixed(url, fetcher) {
    const metadata = new URL(url.pathname.replace(/\/topics$/, ''), url.origin)
    const group = object(JSON.parse(await responseText(fetcher, metadata)))
    const groupId = id(group.id)
    const requested = metadata.pathname.split('/').at(-1)
    if (!groupId || typeof group.name !== 'string' || group.name.toLowerCase() !== requested?.toLowerCase()
      || group.accessible !== true || group.nsfw !== false) throw new Error('Unexpected Bangumi group')
    const data = array(object(JSON.parse(await responseText(fetcher, url))).data, 'Invalid Bangumi group topics')
    return data.flatMap((entry): ParsedFeedItem[] => {
      const topic = object(entry)
      const topicId = id(topic.id)
      const title = text(topic.title)
      if (!topicId || !title || id(topic.parentID) !== groupId || topic.display !== 1 || topic.state !== 0) return []
      const publishedAt = date(topic.createdAt)
      return [{ id: topicId, title, url: `${BANGUMI}/group/topic/${topicId}`, ...(publishedAt && { publishedAt }) }]
    })
  },
}

const bangumiTopicDetail: NativeFeedDetailRoute = {
  sourceName: 'Bangumi番组计划', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(item, flow) {
    const target = page(item.url, BANGUMI)
    const selected = target && BANGUMI_TOPIC.exec(target.pathname)?.[1]
    return flow === 'F3' && selected && selected === item.id
      ? new URL(`/p1/groups/-/topics/${selected}`, BANGUMI_API) : undefined
  },
  parse(body, item) {
    const topic = object(JSON.parse(body))
    if (id(topic.id) !== item.id || topic.display !== 1 || topic.state !== 0 || object(topic.group).nsfw !== false) return undefined
    const first = Array.isArray(topic.replies) ? object(topic.replies[0]) : {}
    const content = first.state === 0 && first.creatorID === topic.creatorID ? text(first.content) : undefined
    return content ? { text: content, format: 'text' } : undefined
  },
}

const ANILIST_FIELDS = 'id status progress createdAt siteUrl user { name } media { id type title { romaji } }'
const ANILIST_ACTIVITY = `query ($id: Int!) { Media(id: $id) { id type } Page(page: 1, perPage: 20) {
  activities(mediaId: $id, type: MEDIA_LIST, sort: ID_DESC) { ... on ListActivity { ${ANILIST_FIELDS} } }
} }`

const anilistActivities: FeedInputAdapter = {
  input: 'url', flows: ['F3'], format: 'json', fixedOrigin: ANILIST_API,
  resolve(input) {
    const target = page(input, ANILIST)
    const match = target && /^\/(anime|manga)\/([1-9]\d{0,8})(?:\/[A-Za-z0-9_-]+)?\/?$/.exec(target.pathname)
    if (!match?.[1] || !match[2]) return undefined
    const url = new URL(ANILIST_API)
    url.search = new URLSearchParams({ media: match[2], type: match[1].toUpperCase() }).toString()
    return url
  },
  async readFixed(url, fetcher) {
    const mediaId = url.searchParams.get('media')
    const type = url.searchParams.get('type')
    const response = object(JSON.parse(await responseText(fetcher, new URL(ANILIST_API), 'application/json',
      JSON.stringify({ query: ANILIST_ACTIVITY, variables: { id: Number(mediaId) } }))))
    const data = object(response.data)
    const selected = object(data.Media)
    if (response.errors !== undefined || id(selected.id) !== mediaId || selected.type !== type) throw new Error('Unexpected AniList work')
    return array(object(data.Page).activities, 'Invalid AniList list activity').flatMap((entry): ParsedFeedItem[] => {
      const activity = object(entry)
      const activityId = id(activity.id)
      const media = object(activity.media)
      const name = text(object(media.title).romaji)
      const user = text(object(activity.user).name)
      const status = text(activity.status)
      const url = `${ANILIST}/activity/${activityId}`
      if (!activityId || !name || !user || !status || id(media.id) !== mediaId || media.type !== type || activity.siteUrl !== url) return []
      const title = [user, status, text(activity.progress), name].filter(Boolean).join(' ')
      const publishedAt = date(activity.createdAt)
      return [{ id: activityId, title, url, ...(publishedAt && { publishedAt }), content: { text: title, format: 'text' } }]
    })
  },
}

function gameJoltSelection(input: string): { group: string; channel?: string } | undefined {
  if (COMMUNITY.test(input)) return { group: input }
  const target = page(input, GAMEJOLT)
  const match = target && /^\/c\/([a-z0-9][a-z0-9_-]{0,79})(?:\/([a-z0-9][a-z0-9_-]{0,79}))?\/?$/i.exec(target.pathname)
  return match?.[1] ? { group: match[1], ...(match[2] && { channel: match[2] }) } : undefined
}

function gameJoltPost(value: unknown): { post: Record<string, unknown>; id: string; url: string } | undefined {
  const post = object(value)
  const postId = id(post.id)
  const target = page(text(post.url), GAMEJOLT)
  const match = target && GAMEJOLT_POST.exec(target.pathname)
  if (!postId || !target || !match?.[2] || match[1] !== post.slug || match[2] !== post.hash || post.status !== 'active') return undefined
  return { post, id: postId, url: target.href }
}

const gameJoltPosts: FeedInputAdapter = {
  input: 'community', flows: ['F3'], format: 'json', fixedOrigin: GAMEJOLT,
  resolve(input) {
    const selected = gameJoltSelection(input)
    if (!selected) return undefined
    const url = new URL(`/site-api/web/posts/fetch/community/${selected.group}`, GAMEJOLT)
    url.searchParams.append('channels[]', 'new')
    if (selected.channel) url.searchParams.append('channels[]', selected.channel)
    return url
  },
  async readFixed(url, fetcher) {
    const group = url.pathname.split('/').at(-1)?.toLowerCase()
    const channel = url.searchParams.getAll('channels[]')[1]?.toLowerCase()
    const response = object(object(JSON.parse(await responseText(fetcher, url))).payload)
    return array(response.items, 'Invalid Game Jolt community posts').flatMap((entry): ParsedFeedItem[] => {
      const item = object(entry)
      if (item.action_resource !== 'Fireside_Post' || item.type !== 'post-add') return []
      const match = gameJoltPost(item.action_resource_model)
      if (!match || match.id !== id(item.action_resource_id)) return []
      const memberships = match.post.communities
      if (!Array.isArray(memberships) || !memberships.some((value) => {
        const entry = object(value)
        const community = object(entry.community)
        const board = object(entry.channel)
        return text(community.path)?.toLowerCase() === group && id(community.id) !== undefined
          && community.id === board.community_id && board.visibility === 'published'
          && (channel === undefined || text(board.title)?.toLowerCase() === channel)
      })) return []
      const title = text(match.post.leadStr)
      if (!title) return []
      const publishedAt = date(match.post.published_on, 1)
      return [{ id: match.id, title: title.slice(0, 250), url: match.url, ...(publishedAt && { publishedAt }) }]
    })
  },
}

function contentDocument(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  function nodeText(value: unknown, depth: number): string {
    if (depth > 24) return ''
    const node = object(value)
    if (node.type === 'text' && typeof node.text === 'string') return node.text
    if (node.type === 'hardBreak') return '\n'
    if (!Array.isArray(node.content)) return ''
    const body = node.content.map(child => nodeText(child, depth + 1)).join('')
    return node.type === 'paragraph' || node.type === 'heading' ? `${body}\n` : body
  }
  return text(nodeText(JSON.parse(value), 0))
}

const gameJoltPostDetail: NativeFeedDetailRoute = {
  sourceName: 'Game Jolt', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(item, flow) {
    const target = page(item.url, GAMEJOLT)
    const hash = target && GAMEJOLT_POST.exec(target.pathname)?.[2]
    return flow === 'F3' && hash ? new URL(`/site-api/web/posts/view/${hash}`, GAMEJOLT) : undefined
  },
  parse(body, item) {
    const post = gameJoltPost(object(object(JSON.parse(body)).payload).post)
    if (!post || post.id !== item.id || post.url !== item.url) return undefined
    const lead = contentDocument(post.post.lead_content) ?? text(post.post.leadStr)
    const article = contentDocument(post.post.article_content)
    const content = [lead, article].filter(Boolean).join('\n\n')
    return content ? { text: content, format: 'text' } : undefined
  },
}

type TreeNode = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function* elements(node: TreeNode): Generator<Element> {
  if (defaultTreeAdapter.isElementNode(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
}

function attribute(node: Element, name: string): string | undefined {
  return node.attrs.find(attr => attr.name === name)?.value
}

function hasClass(node: Element, name: string): boolean {
  return attribute(node, 'class')?.split(/\s+/).includes(name) === true
}

function visibleText(node: TreeNode): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  if (defaultTreeAdapter.isElementNode(node) && (node.tagName === 'script' || node.tagName === 'style')) return ''
  if (defaultTreeAdapter.isElementNode(node) && node.tagName === 'br') return '\n'
  return 'childNodes' in node ? node.childNodes.map(visibleText).join('') : ''
}

function canonical(root: TreeNode): URL | undefined {
  const link = Array.from(elements(root)).find(node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  return link ? page(attribute(link, 'href'), GOODREADS) : undefined
}

const goodreadsTopics: FeedInputAdapter = {
  input: 'community', flows: ['F3'], format: 'xml', accept: 'text/html',
  resolve(input) {
    if (/^[1-9]\d{0,9}$/.test(input)) return new URL(`/group/show/${input}`, GOODREADS)
    const target = page(input, GOODREADS)
    return target && GOODREADS_GROUP.test(target.pathname) ? target : undefined
  },
  async read(url, get) {
    const root = parse(await get(url))
    const selected = GOODREADS_GROUP.exec(url.pathname)?.[1]
    const actual = canonical(root)
    const board = Array.from(elements(root)).find(node => attribute(node, 'id') === 'discussionBoard')
    if (!actual || !selected || GOODREADS_GROUP.exec(actual.pathname)?.[1] !== selected || !board) throw new Error('Unexpected Goodreads group discussions')
    const topics = new Map<string, ParsedFeedItem>()
    for (const node of elements(board)) {
      if (node.tagName !== 'a' || !hasClass(node, 'mediumText')) continue
      const url = page(attribute(node, 'href'), GOODREADS)
      const id = url && GOODREADS_TOPIC.exec(url.pathname)?.[1]
      const title = visibleText(node).replace(/\s+/g, ' ').trim()
      if (url && id && title && !topics.has(id)) topics.set(id, { id, title, url: url.href })
      if (topics.size >= 25) break
    }
    return [...topics.values()]
  },
}

const hackerOneProgramReports: FeedInputAdapter = {
  input: 'community', flows: ['F3'], format: 'json', fixedOrigin: HACKERONE_API,
  resolve(input) {
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._&'()+-]{0,79}$/u.test(input)) return undefined
    const url = new URL('/v1/hackers/hacktivity', HACKERONE_API)
    url.search = new URLSearchParams({
      queryString: `disclosed:true AND team:"${input}"`, 'page[size]': '20', sort: '-latest_disclosable_activity_at',
    }).toString()
    return url
  },
  async readFixed(url, fetcher) {
    const selected = /^disclosed:true AND team:"([^"]+)"$/.exec(url.searchParams.get('queryString') ?? '')?.[1]?.toLowerCase()
    const payload = object(JSON.parse(await responseText(fetcher, url)))
    return array(payload.data, 'Invalid HackerOne disclosures').flatMap((entry): ParsedFeedItem[] => {
      const item = object(entry)
      const attributes = object(item.attributes)
      const relations = object(item.relationships)
      const program = object(object(object(relations.program).data).attributes)
      const reportId = id(item.id)
      const title = text(attributes.title)
      const target = page(text(attributes.url), HACKERONE)
      if (!selected || !reportId || !title || !target || HACKERONE_REPORT.exec(target.pathname)?.[1] !== reportId
        || item.type !== 'hacktivity_item' || attributes.disclosed !== true || text(program.name)?.toLowerCase() !== selected) return []
      const original = text(attributes.vulnerability_information)
      const generated = object(object(object(relations.report_generated_content).data).attributes)
      const summary = text(generated.hacktivity_summary)
      const publishedAt = text(attributes.disclosed_at)
      return [{ id: reportId, title, url: target.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }),
        ...(original && { content: { text: original, format: 'text' } }) }]
    })
  },
}

const hackerOneDetail: NativeFeedDetailRoute = {
  sourceName: 'HackerOne公开披露', accept: 'application/json',
  resolve(item) {
    const target = page(item.url, HACKERONE)
    return target && HACKERONE_REPORT.exec(target.pathname)?.[1] === item.id ? new URL('/graphql', HACKERONE) : undefined
  },
  postJson(item) {
    return JSON.stringify({
      query: `query ($id: Int!) { report(id: $id) {
        id disclosed_at vulnerability_information
        activities(first: 15) { nodes { __typename ... on ActivitiesComment { internal message } } }
      } }`,
      variables: { id: Number(item.id) },
    })
  },
  parse(body, item) {
    const payload = object(JSON.parse(body))
    const report = object(object(payload.data).report)
    const expected = Buffer.from(`gid://hackerone/Report/${item.id}`).toString('base64')
    if (payload.errors !== undefined || report.id !== expected || !text(report.disclosed_at)) return undefined
    const original = text(report.vulnerability_information)
    if (original) return { text: original, format: 'text' }
    const activity = object(report.activities)
    const comments = Array.isArray(activity.nodes) ? activity.nodes.flatMap((value) => {
      const node = object(value)
      // The signed-out report timeline returns a null internal flag for public comments.
      const publicComment = node.internal === false || node.internal === null
      const message = node.__typename === 'ActivitiesComment' && publicComment ? text(node.message) : undefined
      return message ? [message] : []
    }) : []
    if (!comments.length) return undefined
    return { text: comments.join('\n\n'), format: 'text', truncated: true }
  },
}

const goodreadsTopicDetail: NativeFeedDetailRoute = {
  sourceName: 'Goodreads', accept: 'text/html',
  resolve(item, flow) {
    const target = page(item.url, GOODREADS)
    return flow === 'F3' && target && GOODREADS_TOPIC.exec(target.pathname)?.[1] === item.id ? target : undefined
  },
  parse(body, item) {
    const root = parse(body)
    const actual = canonical(root)
    if (!actual || actual.href !== item.url || GOODREADS_TOPIC.exec(actual.pathname)?.[1] !== item.id) return undefined
    const comments = Array.from(elements(root)).find(node => attribute(node, 'id') === 'comment_list')
    const first = comments && Array.from(elements(comments)).find(node => attribute(node, 'id') === 'comment_number_1')
    const comment = first?.parentNode
    const opening = comment && Array.from(elements(comment)).find(node => hasClass(node, 'reviewText'))
    const text = opening && visibleText(opening).trim()
    return text ? { text, format: 'text' } : undefined
  },
}

/** User-selected public discussion and list activity readers. */
export const selectedCommunityInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['Bangumi番组计划', bangumiGroups], ['AniList', anilistActivities], ['Game Jolt', gameJoltPosts], ['Goodreads', goodreadsTopics],
  ['HackerOne公开披露', hackerOneProgramReports],
]

/** Exact opening post or article for retained public community hits. */
export const selectedCommunityDetails: readonly NativeFeedDetailRoute[] = [
  bangumiTopicDetail, gameJoltPostDetail, goodreadsTopicDetail, hackerOneDetail,
]
