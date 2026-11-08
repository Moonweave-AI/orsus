/** Public community feeds and item operations for wave 4 group d07. */
import { randomUUID } from 'node:crypto'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { inputSources as c17Inputs } from '../wave3/c17.ts'
import { doubanFmCreator, doubanFmPlaylistDetail } from './d07-douban-fm.ts'
import { tapMomentDetail, tapMomentSearch } from './d07-taptap.ts'

const MOEGIRL = 'https://zh.moegirl.org.cn'
const TAPTAP = 'https://www.taptap.cn'
const HAOYOU = 'https://www.3839.com'
const HAOYOU_GAME = /^https:\/\/www\.3839\.com\/a\/([1-9]\d{0,8})\.htm$/
const HAOYOU_PROFILE = /^https:\/\/www\.3839\.com\/zone\/user\/([1-9]\d{0,15})$/
const HAOYOU_THREAD = /^https:\/\/bbs\.3839\.com\/thread-([1-9]\d{0,15})\.htm$/
const GAMERSKY_POST = /^https:\/\/club\.gamersky\.com\/activity\/([1-9]\d{0,12})\?club=(0|[1-9]\d{0,8})$/
const KEYLOL = 'https://keylol.com'
const KEYLOL_THREAD = /^https:\/\/keylol\.com\/t([1-9]\d{0,11})-1-1$/
const KEYLOL_SOURCE = 'SteamCN社区'
const LIZHI = 'https://www.lizhi.fm'
const LIZHI_MOBILE = 'https://m.lizhi.fm'
const LIZHI_HOME = 'https://m.lizhifm.com/vodapi/topic/getH5Home'
const LIZHI_SOURCE = '荔枝FM'
const QINGTING = 'https://www.qtfm.cn'
const KUGOU = 'https://www.kugou.com'
const LIZHI_ID = /^[1-9]\d{0,19}$/
const LIZHI_USER = /^(?:https:\/\/www\.lizhi\.fm\/user\/)?([1-9]\d{0,19})\/?$/
const LIZHI_EPISODE = /^https:\/\/www\.lizhi\.fm\/voice\/([1-9]\d{0,19})\?userId=([1-9]\d{0,19})$/
const keylolInput = c17Inputs.get(KEYLOL_SOURCE)
if (!keylolInput?.parse) throw new Error('Missing existing Keylol forum parser')
const keylolForum = keylolInput.parse
type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find(attr => attr.name === name)?.value
}

function hasClass(element: Element, name: string): boolean {
  return attribute(element, 'class')?.split(/\s+/).includes(name) ?? false
}

function* elements(root: Node): Iterable<Element> {
  const remaining = [root]
  while (remaining.length) {
    const node = remaining.pop()
    if (!node) continue
    if (defaultTreeAdapter.isElementNode(node)) {
      yield node
      if (node.tagName === 'template' && 'content' in node && attribute(node, 'id') === 'MOE_SKIN_TEMPLATE_BODYCONTENT') {
        remaining.push(node.content)
      }
    }
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        const child = node.childNodes[index]
        if (child) remaining.push(child)
      }
    }
  }
}

function first(root: Node, matches: (element: Element) => boolean): Element | undefined {
  for (const element of elements(root)) if (matches(element)) return element
  return undefined
}

function textContent(root: Node): string {
  if (defaultTreeAdapter.isTextNode(root)) return defaultTreeAdapter.getTextNodeContent(root)
  return 'childNodes' in root ? root.childNodes.map(textContent).join('') : ''
}

function parseTapEditors(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const section = first(page, element => hasClass(element, 'pc-game-module-item') && hasClass(element, 'pc-game-recommendations'))
  const cards = section && first(section, element => hasClass(element, 'pc-game-cards'))
  if (!section || !cards || !section.childNodes.some(node => node !== cards && textContent(node).trim() === '编辑推荐')) {
    throw new Error('TapTap returned no PC editor recommendations')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const card of elements(cards)) {
    if (!hasClass(card, 'pc-game-card') || !hasClass(card, 'home-app-card')) continue
    const link = first(card, element => element.tagName === 'a' && /^\/app\/[1-9]\d{0,15}$/.test(attribute(element, 'href') ?? ''))
    const id = link && attribute(link, 'href')?.slice('/app/'.length)
    const heading = first(card, element => element.tagName === 'p' && hasClass(element, 'home-app-card__title'))
    const title = heading && textContent(heading).trim()
    if (!id || !title) throw new Error('TapTap returned an invalid editor game card')
    if (!items.has(id)) items.set(id, { id, title, url: `${TAPTAP}/app/${id}`, summary: 'TapTap PC · 编辑推荐' })
  }
  if (!items.size) throw new Error('TapTap returned no editor game cards')
  return [...items.values()]
}

function parseHaoyouForum(body: string, game: string, official: boolean): readonly ParsedFeedItem[] {
  const page = parse(body)
  const mobile = first(page, element => element.tagName === 'link' && attribute(element, 'rel') === 'alternate'
    && attribute(element, 'href') === `https://m.3839.com/a/${game}.htm`)
  const panel = first(page, element => attribute(element, 'id') === 'hot_topic_list')
  const tabList = panel && first(panel, element => hasClass(element, 'sideTab'))
  const postLists = panel && first(panel, element => hasClass(element, 'side-post'))
  if (!mobile || !tabList || !postLists) throw new Error('Haoyou did not return the selected game forum')
  const tabs = tabList.childNodes.filter((node): node is Element => defaultTreeAdapter.isElementNode(node) && node.tagName === 'li')
  const lists = postLists.childNodes.filter((node): node is Element => defaultTreeAdapter.isElementNode(node) && node.tagName === 'ul')
  if (tabs.length !== lists.length) throw new Error('Haoyou returned inconsistent forum tabs')
  const items = new Map<string, ParsedFeedItem>()
  for (const [index, tab] of tabs.entries()) {
    const label = textContent(tab).trim()
    if (official ? label !== '官方资讯' : label !== '爆友热聊' && label !== '精华帖') continue
    const rows = lists[index]
    if (!rows) continue
    for (const row of rows.childNodes) {
      if (!defaultTreeAdapter.isElementNode(row) || row.tagName !== 'li') continue
      const link = first(row, element => element.tagName === 'a')
      const url = link && attribute(link, 'href')
      const id = url && HAOYOU_THREAD.exec(url)?.[1]
      const titleElement = first(row, element => hasClass(element, 'title') || hasClass(element, 'p1') || hasClass(element, 'no_title'))
      const title = titleElement?.childNodes.filter(node => !defaultTreeAdapter.isElementNode(node) || !hasClass(node, 'sp-type'))
        .map(textContent).join('').trim()
      const excerpt = first(row, element => hasClass(element, 'p2'))
      const summary = excerpt && textContent(excerpt).trim()
      if (!url || !id || !title || items.has(id)) continue
      items.set(id, { id, url, title, ...(summary && { summary }) })
    }
  }
  if (!items.size) throw new Error('Haoyou returned no recognizable posts for the selected forum tabs')
  return [...items.values()]
}

function haoyouForum(official: boolean): FeedInputAdapter {
  const flow = official ? 'F5' : 'F3'
  return {
    input: official ? 'account' : 'community', flows: [flow], fixedOrigin: HAOYOU, format: 'xml',
    resolve(input, requestedFlow) {
      if (requestedFlow !== flow) return undefined
      if (official && HAOYOU_PROFILE.test(input)) return new URL(input)
      const id = /^[1-9]\d{0,8}$/.test(input) ? input : HAOYOU_GAME.exec(input)?.[1]
      return id ? new URL(`/a/${id}.htm`, HAOYOU) : undefined
    },
    async readFixed(url, fetcher) {
      const author = official ? HAOYOU_PROFILE.exec(url.href)?.[1] : undefined
      if (author) return readHaoyouAuthor(url, author, fetcher)
      const game = HAOYOU_GAME.exec(url.href)?.[1]
      if (!game) throw new Error('Invalid Haoyou game resource')
      const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Haoyou returned HTTP ${response.status}`)
      return parseHaoyouForum(await response.text(), game, official)
    },
  }
}

function parseKeylolWeekly(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const table = first(page, element => attribute(element, 'id') === 'threadlisttableid' && attribute(element, 'summary') === 'forum_129')
  const active = [...elements(page)].filter(element => hasClass(element, 'active'))
  const hasFilter = (filter: string, key: string, value: string) => active.some((element) => {
    const link = first(element, candidate => candidate.tagName === 'a')
    const href = link && attribute(link, 'href')
    const url = href && URL.parse(href, KEYLOL)
    return url && url.origin === KEYLOL && url.pathname === '/forum.php' && url.searchParams.get('mod') === 'forumdisplay'
      && url.searchParams.get('fid') === '129' && url.searchParams.get('filter') === filter && url.searchParams.get(key) === value
  })
  if (!table || !hasFilter('heat', 'orderby', 'heats') || !hasFilter('dateline', 'dateline', '604800')) {
    throw new Error('Keylol returned an invalid weekly ranking')
  }
  return keylolForum(serialize(table))
}

function parseQingtingRanking(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const heading = first(page, element => element.tagName === 'h1' && hasClass(element, 'tool-bar'))
  const script = first(page, element => element.tagName === 'script' && !attribute(element, 'src')
    && /^\s*window\.ssrURL="%2Frank%2F"/m.test(textContent(element)))
  const state = script && /^\s*window\.__initStores=(\{[^\r\n]+\})\s*;?$/m.exec(textContent(script))?.[1]
  if (!heading || textContent(heading).trim() !== '排行榜' || !state) throw new Error('Qingting returned an invalid ranking page')
  const rows = record(record(JSON.parse(state))?.RankStore)?.rankList
  if (!Array.isArray(rows) || !rows.length) throw new Error('Qingting returned no ranked albums')
  const items = new Map<string, ParsedFeedItem>()
  for (const [index, row] of rows.entries()) {
    const entry = record(row)
    const title = typeof entry?.title === 'string' ? entry.title.trim() : ''
    const id = typeof entry?.urlScheme === 'string' ? /^\/vchannels\/([1-9]\d{0,15})$/.exec(entry.urlScheme)?.[1] : undefined
    if (entry?.type !== 'channel' || !id || !title) throw new Error('Qingting returned an invalid ranked album')
    const description = typeof entry.desc === 'string' ? entry.desc.trim() : ''
    const rank = `蜻蜓 FM 每日热门音频专辑 · 第 ${index + 1} 名`
    if (!items.has(id)) items.set(id, { id, title, url: `${QINGTING}/channels/${id}/`, summary: description ? `${rank}\n${description}` : rank })
  }
  return [...items.values()]
}

function parseKugouEditors(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const section = first(page, element => attribute(element, 'id') === 'secoundContent')
  const heading = section && first(section, element => element.tagName === 'h3' && hasClass(element, 'homep_cm_title_h31'))
  if (!section || !heading || textContent(heading).trim() !== '精选歌单') throw new Error('Kugou returned no curated playlists section')
  const playlists = new Map<string, ParsedFeedItem>()
  for (const link of elements(section)) {
    if (link.tagName !== 'a' || !hasClass(link, 'homep_cm_item_st1_a2')) continue
    const href = attribute(link, 'href') ?? ''
    const id = /^https:\/\/www\.kugou\.com\/songlist\/(gcid_[a-z0-9]{6,28})\/$/.exec(href)?.[1]
    const title = textContent(link).trim()
    if (!id || !title) throw new Error('Kugou returned an invalid curated playlist')
    if (!playlists.has(id)) playlists.set(id, { id, title, url: href, summary: '酷狗音乐 · 精选歌单' })
  }
  if (!playlists.size) throw new Error('Kugou returned no curated playlists')
  return [...playlists.values()]
}

/** Official charts and editorial recommendations. */
export const wave4D07Routes: readonly FeedRoute[] = [{
  sourceName: KEYLOL_SOURCE,
  flow: 'F4',
  url: `${KEYLOL}/forum.php?mod=forumdisplay&fid=129&orderby=heats&filter=dateline&dateline=604800`,
  parse: parseKeylolWeekly,
}, {
  sourceName: 'TapTap', flow: 'F1', url: `${TAPTAP}/pc`, userAgent: DEFAULT_USER_AGENT, parse: parseTapEditors,
}, {
  sourceName: '蜻蜓FM', flow: 'F4', url: 'https://m.qtfm.cn/rank/', userAgent: DEFAULT_USER_AGENT, parse: parseQingtingRanking,
}, {
  sourceName: '酷狗音乐', flow: 'F1', url: `${KUGOU}/`, userAgent: DEFAULT_USER_AGENT, parse: parseKugouEditors,
}, {
  sourceName: LIZHI_SOURCE, flow: 'F1', url: LIZHI_HOME, read: lizhiHome('F1'),
}, {
  sourceName: LIZHI_SOURCE, flow: 'F4', url: LIZHI_HOME, read: lizhiHome('F4'),
}]

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function readHaoyouAuthor(url: URL, author: string, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(new URL('/app/hykb_web/api/api_user.php', HAOYOU), {
    method: 'POST', headers: { accept: 'application/json', origin: HAOYOU, referer: url.href, 'user-agent': DEFAULT_USER_AGENT },
    body: new URLSearchParams({ ac: 'dynamic_topic', last_id: '', cursor: '', vuid: author }),
  })
  if (!response.ok) throw new Error(`Haoyou returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const rows = record(payload?.result)?.data
  if (String(payload?.code) !== '100' || !Array.isArray(rows)) throw new Error('Haoyou rejected creator posts')
  const posts = new Map<string, ParsedFeedItem>()
  for (const row of rows) {
    const entry = record(row)
    const topic = record(entry?.topic_info)
    const href = entry?.link
    const id = typeof href === 'string' ? HAOYOU_THREAD.exec(href)?.[1] : undefined
    if (entry?.dynamic_type !== 'topic' || !id || topic?.id !== id || record(entry.user)?.uid !== author) {
      throw new Error('Haoyou returned a post outside the selected creator')
    }
    const summary = typeof topic.original_content === 'string' ? topic.original_content.trim() : ''
    const title = (typeof topic.title === 'string' && topic.title.trim()) || summary.slice(0, 120)
    if (!title || posts.has(id)) continue
    posts.set(id, { id, title, url: `https://bbs.3839.com/thread-${id}.htm`, ...(summary && { summary }) })
  }
  if (rows.length && !posts.size) throw new Error('Haoyou returned no recognizable creator posts')
  return [...posts.values()]
}

function* lizhiPageProps(html: string): Iterable<Record<string, unknown>> {
  const flight = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)]
    .map((match) => {
      const chunk: unknown = JSON.parse(match[1] ?? 'null')
      return typeof chunk === 'string' ? chunk : ''
    }).join('')
  const bytes = Buffer.from(flight)
  const remaining: unknown[] = []
  let offset = 0
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset)
    const end = newline === -1 ? bytes.length : newline
    const line = bytes.toString('utf8', offset, end)
    const textFrame = /^[0-9a-f]+:T([0-9a-f]+),/.exec(line)
    if (textFrame?.[1]) {
      offset += textFrame[0].length + Number.parseInt(textFrame[1], 16)
      if (offset > bytes.length) throw new Error('Lizhi returned an incomplete page')
      continue
    }
    const row = /^[0-9a-f]+:([\[{].*)$/.exec(line)?.[1]
    if (row) remaining.push(JSON.parse(row))
    offset = end + 1
  }
  while (remaining.length) {
    const value = remaining.pop()
    if (Array.isArray(value)) {
      for (const child of value) remaining.push(child)
    } else {
      const props = record(value)
      if (!props) continue
      yield props
      for (const child of Object.values(props)) remaining.push(child)
    }
  }
}

function lizhiEpisode(id: unknown, title: unknown, user: unknown, stamp: unknown): ParsedFeedItem | undefined {
  if (typeof id !== 'string' || !LIZHI_ID.test(id) || typeof title !== 'string' || !title.trim()
    || typeof user !== 'string' || !LIZHI_ID.test(user)) return undefined
  const publishedAt = typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0 && stamp < 10_000_000_000
    ? new Date(stamp * 1000).toISOString() : undefined
  return { id, title: title.trim(), url: `${LIZHI}/voice/${id}?userId=${user}`, ...(publishedAt && { publishedAt }) }
}

function lizhiHome(flow: 'F1' | 'F4'): NonNullable<FeedRoute['read']> {
  const sectionType = flow === 'F1' ? 24 : 20
  const origin = new URL(LIZHI_HOME).origin
  return {
    origins: [origin], maxRequests: 1,
    async collect(fetcher) {
      // The public discovery page requests its first page with a browser-generated device ID.
      const url = new URL(LIZHI_HOME)
      url.search = new URLSearchParams({
        performanceId: JSON.stringify({ pageNo: 1, moduleNum: 0, position: 0 }),
        channelClassId: '90013', deviceId: `web-${randomUUID()}`, verCode: '156200', deviceType: 'Android 14',
      }).toString()
      const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Lizhi returned HTTP ${response.status}`)
      const payload = record(await response.json())
      const sections = record(payload?.data)?.sections
      if (payload?.code !== 0 || !Array.isArray(sections)) throw new Error('Lizhi returned an invalid discovery page')
      const items = new Map<string, ParsedFeedItem>()
      for (const raw of sections) {
        const section = record(raw)
        if (section?.sectionTypeId !== sectionType) continue
        if (!Array.isArray(section.items)) throw new Error('Lizhi returned an invalid discovery section')
        for (const rawItem of section.items) {
          const row = record(rawItem)
          if (flow === 'F1') {
            if (row?.itemId !== 45) continue
            const { userId, title, targetId } = row
            if (typeof userId !== 'string' || !LIZHI_ID.test(userId) || targetId !== userId
              || typeof title !== 'string' || !title.trim() || typeof section.title !== 'string' || !section.title.trim()) {
              throw new Error('Lizhi returned an invalid recommended podcast')
            }
            if (!items.has(userId)) items.set(userId, { id: userId, title: title.trim(), url: `${LIZHI}/user/${userId}`, summary: section.title.trim() })
          } else {
            if (row?.itemId !== 41 || row.rankId !== '1') continue
            const item = lizhiEpisode(row.voiceId, row.title, row.userId, undefined)
            if (!item || row.targetId !== item.id || row.rankTitle !== '人气榜' || items.has(item.id)) {
              throw new Error('Lizhi returned an invalid popular episode')
            }
            const creator = typeof row.imageRBText === 'string' ? row.imageRBText.trim() : ''
            const summary = [`${row.rankTitle}第${items.size + 1}名`, creator].filter(Boolean).join(' · ')
            items.set(item.id, { ...item, summary })
          }
        }
      }
      if (!items.size) throw new Error('Lizhi returned no items for the requested discovery section')
      return [...items.values()]
    },
  }
}

function parseLizhiCreator(body: string, user: string): readonly ParsedFeedItem[] {
  const list = [...lizhiPageProps(body)].find(props => props.userId === user && typeof props.total === 'number' && Array.isArray(props.list))?.list
  if (!Array.isArray(list)) throw new Error('Lizhi returned a different creator')
  const episodes = new Map<string, ParsedFeedItem>()
  for (const raw of list) {
    const episode = record(raw)
    const creator = record(episode?.userInfo)?.userId
    const item = lizhiEpisode(episode?.voiceId, episode?.name, creator, episode?.createTime)
    if (!item || creator !== user) throw new Error('Lizhi returned an invalid creator episode')
    if (!episodes.has(item.id)) episodes.set(item.id, item)
  }
  return [...episodes.values()]
}

function parseLizhiSearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.code !== 0 || !Array.isArray(payload.data)) throw new Error('Lizhi returned an invalid episode search')
  const episodes = new Map<string, ParsedFeedItem>()
  for (const raw of payload.data) {
    const row = record(raw)
    const info = record(row?.voiceInfo)
    const creator = record(row?.userInfo)
    const item = lizhiEpisode(info?.voiceId, info?.name, creator?.userId, info?.createTime)
    if (!item || episodes.has(item.id)) continue
    const summary = typeof creator?.name === 'string' ? creator.name.trim() : ''
    episodes.set(item.id, { ...item, ...(summary && { summary }) })
  }
  if (payload.data.length && !episodes.size) throw new Error('Lizhi returned no recognizable episodes')
  return [...episodes.values()]
}

/** Selected publisher episodes and game forum posts. */
export const wave4D07Inputs: readonly (readonly [string, FeedInputAdapter])[] = [[LIZHI_SOURCE, {
  input: 'account', flows: ['F5'], fixedOrigin: LIZHI, format: 'xml',
  resolve(input, flow) {
    const user = LIZHI_USER.exec(input)?.[1]
    return flow === 'F5' && user ? new URL(`/user/${user}`, LIZHI) : undefined
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Lizhi returned HTTP ${response.status}`)
    return parseLizhiCreator(await response.text(), url.pathname.slice('/user/'.length))
  },
}], ['Apple Podcasts中文内容', {
  input: 'url', flows: ['F2'], format: 'xml',
  accept: 'application/rss+xml, text/xml, application/xml',
  resolve(input, flow) {
    const url = flow === 'F2' ? URL.parse(input) : null
    return url?.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash ? url : undefined
  },
  async read(url, get) {
    const body = await get(url)
    if (!/<rss[\s>]/i.test(body) || !/<enclosure[\s>]/i.test(body)) throw new Error('Publisher did not return a podcast RSS feed')
    return parseFeed(body, url.href)
  },
}], ['好游快爆', haoyouForum(false)], ['好游快爆', haoyouForum(true)], doubanFmCreator]

function wikiArticleUrl(value: string): URL | undefined {
  const url = URL.parse(value, MOEGIRL)
  if (!url || url.origin !== MOEGIRL || url.username || url.password || url.search || url.hash
    || !/^\/(?![^/]*\.(?:php|js)(?:\/|$))[^/:]{1,1024}(?:\/[^/:]+)*$/.test(url.pathname)) return undefined
  return url
}

function parseMoegirlSearch(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const container = first(page, element => hasClass(element, 'searchresults'))
  if (!container) throw new Error('Moegirlpedia returned an invalid search page')
  if (first(container, element => hasClass(element, 'mw-search-nonefound'))) return []
  const matches = [...elements(container)].filter(element => element.tagName === 'li' && hasClass(element, 'mw-search-result-ns-0'))
  const items = new Map<string, ParsedFeedItem>()
  for (const match of matches) {
    const heading = first(match, element => hasClass(element, 'mw-search-result-heading'))
    const link = heading && first(heading, element => element.tagName === 'a' && attribute(element, 'data-serp-pos') !== undefined)
    const href = link && attribute(link, 'href')
    const title = link && attribute(link, 'title')?.trim()
    const url = href && wikiArticleUrl(href)
    if (!url || !title) throw new Error('Moegirlpedia returned an invalid article link')
    if (!items.has(url.href)) items.set(url.href, { id: url.href, title, url: url.href })
  }
  if (!items.size) throw new Error('Moegirlpedia returned no recognizable article search results')
  return [...items.values()]
}

/** Native public article, episode and forum search operations. */
export const wave4D07SearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: '萌娘百科',
  flow: 'F3',
  resolve(query) {
    const url = new URL('/Special:搜索', MOEGIRL)
    url.search = new URLSearchParams({ search: query, fulltext: '1', ns0: '1' }).toString()
    return url
  },
  parse: parseMoegirlSearch,
}, {
  sourceName: LIZHI_SOURCE, flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/vodapi/search/voice', LIZHI_MOBILE)
    url.search = new URLSearchParams({ keywords: query, page: '1', receiptData: '', deviceId: `canti-${randomUUID()}` }).toString()
    return url
  },
  parse: parseLizhiSearch,
}, tapMomentSearch]

/** Article and community post bodies for canonical public links. */
export const wave4D07DetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: '萌娘百科',
  resolve(item) {
    return item.url ? wikiArticleUrl(item.url) : undefined
  },
  parse(body, item) {
    const page = parse(body)
    const canonical = first(page, element => element.tagName === 'link' && attribute(element, 'rel') === 'canonical')
    const href = canonical && attribute(canonical, 'href')
    const expected = item.url && wikiArticleUrl(item.url)
    if (!href || !expected || wikiArticleUrl(href)?.href !== expected.href) return undefined
    const main = first(page, element => attribute(element, 'id') === 'mw-content-text')
    const article = main && first(main, element => hasClass(element, 'mw-parser-output'))
    const content = article && serialize(article).trim()
    return content ? { text: content, format: 'html' } : undefined
  },
}, {
  sourceName: '游民星空',
  resolve(item, flow) {
    const target = item.url && GAMERSKY_POST.exec(item.url)
    return flow === 'F3' && target && target[1] === item.id ? new URL(target[0]) : undefined
  },
  parse(body, item) {
    const target = item.url && GAMERSKY_POST.exec(item.url)
    if (!target || target[1] !== item.id) return undefined
    const page = parse(body)
    const club = first(page, element => hasClass(element, 'clubId'))
    if (!club || attribute(club, 'data-clubid') !== target[2]) return undefined
    const post = first(page, element => hasClass(element, 'qzcmt-cont') && attribute(element, 'cmtid') === item.id)
    const bodyElement = post && first(post, element => hasClass(element, 'qzcmt-content-txt') && hasClass(element, 'GSContent'))
    const content = bodyElement && serialize(bodyElement).trim()
    return content ? { text: content, format: 'html' } : undefined
  },
}, {
  sourceName: KEYLOL_SOURCE,
  resolve(item, flow) {
    const target = item.url && KEYLOL_THREAD.exec(item.url)
    return (flow === 'F3' || flow === 'F4') && target && target[1] === item.id ? new URL(target[0]) : undefined
  },
  parse(body, item) {
    const target = item.url && KEYLOL_THREAD.exec(item.url)
    if (!target || target[1] !== item.id) return undefined
    const page = parse(body)
    const canonical = first(page, element => element.tagName === 'link' && attribute(element, 'rel') === 'canonical')
    if (!canonical || attribute(canonical, 'href') !== target[0]) return undefined
    const list = first(page, element => attribute(element, 'id') === 'postlist')
    const post = list && first(list, element => /^post_[1-9]\d*$/.test(attribute(element, 'id') ?? ''))
    const postId = post && attribute(post, 'id')?.slice('post_'.length)
    const message = post && postId && first(post, element => hasClass(element, 't_f') && attribute(element, 'id') === `postmessage_${postId}`)
    if (!message) return undefined
    for (const ad of [...elements(message)].filter(element => hasClass(element, 'rnd_ai_pr'))) {
      defaultTreeAdapter.detachNode(ad)
    }
    const content = serialize(message).trim()
    return content ? { text: content, format: 'html' } : undefined
  },
}, {
  sourceName: LIZHI_SOURCE,
  userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    if (flow === 'F1' && LIZHI_ID.test(item.id) && item.url === `${LIZHI}/user/${item.id}`) return new URL(item.url)
    const target = item.url && LIZHI_EPISODE.exec(item.url)
    return (flow === 'F4' || flow === 'F5') && target && target[1] === item.id ? new URL(`/vodapi/voice/info/${item.id}`, LIZHI_MOBILE) : undefined
  },
  parse(body, item) {
    if (LIZHI_ID.test(item.id) && item.url === `${LIZHI}/user/${item.id}`) {
      const matches = [...lizhiPageProps(body)].filter(props => Array.isArray(props.list) && typeof props.total === 'number')
      if (!matches.some(props => props.userId === item.id)) return undefined
      const bio = first(parse(body), element => attribute(element, 'data-testid') === 'userIntro')
      const content = bio && textContent(bio).trim()
      return content ? { text: content, format: 'text' } : undefined
    }
    const target = item.url && LIZHI_EPISODE.exec(item.url)
    if (!target || target[1] !== item.id) return undefined
    const payload = record(JSON.parse(body))
    const episode = record(record(payload?.data)?.userVoice)
    if (payload?.code !== 0 || record(episode?.voiceInfo)?.voiceId !== item.id
      || record(episode?.userInfo)?.userId !== target[2]) return undefined
    const description = record(episode?.voiceDetailProperty)?.text
    const content = typeof description === 'string' ? description.trim() : ''
    return content ? { text: content, format: 'html' } : undefined
  },
}, tapMomentDetail, doubanFmPlaylistDetail]
