/** Public feeds for wave 1 group a09. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function jsonDocument(body: string, invalid: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(invalid, { cause: error })
  }
}

function httpsUrl(value: string, hostname: string): string | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) return undefined
  if (url.hostname !== hostname && !url.hostname.endsWith(`.${hostname}`)) return undefined
  return url.href
}

function peopleArticleUrl(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined
  if (url.hostname !== 'people.com.cn' && !url.hostname.endsWith('.people.com.cn')) return undefined
  return url.href
}

/** Homepage hot list. Rows without a People article URL are dropped. */
function parsePeopleHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, 'Invalid People hot list'))
  if (!payload || !Array.isArray(payload.data1)) throw new Error('Invalid People hot list')
  return payload.data1.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const title = typeof entry?.title === 'string' ? entry.title.trim() : ''
    const url = typeof entry?.url === 'string' ? peopleArticleUrl(entry.url) : undefined
    if (!title || !url) return []
    return [{ id: url, title, url }]
  })
}

function jsonArray(source: string): unknown {
  if (!source.startsWith('[')) throw new Error('Invalid People local news')
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) return jsonDocument(source.slice(0, index + 1), 'Invalid People local news')
    }
  }
  throw new Error('Invalid People local news')
}

/** Provincial article lists embedded in the homepage script. Malformed rows are dropped. */
function parsePeopleLocal(body: string): readonly ParsedFeedItem[] {
  if (!body.startsWith('var list')) throw new Error('Invalid People local news')
  const items: ParsedFeedItem[] = []
  const marks = body.matchAll(/var list\d+[a-z]?=/g)
  let found = false
  for (const mark of marks) {
    found = true
    const start = mark.index + mark[0].length
    const value = jsonArray(body.slice(start).trimStart())
    if (!Array.isArray(value)) throw new Error('Invalid People local news')
    for (const entry of value) {
      const row = record(entry)
      const title = typeof row?.title === 'string' ? row.title.trim() : ''
      const url = typeof row?.url === 'string' ? peopleArticleUrl(row.url) : undefined
      if (title && url) items.push({ id: url, title, url })
    }
  }
  if (!found) throw new Error('Invalid People local news')
  return items
}

function xinhuaTitle(entry: Record<string, unknown>): string {
  const links = Array.isArray(entry.linkUrls) ? entry.linkUrls : []
  const first = record(links[0])
  const linked = typeof first?.linkTitle === 'string' ? first.linkTitle.trim() : ''
  if (linked) return linked
  return typeof entry.showTitle === 'string' ? entry.showTitle.replace(/<[^>]+>/g, '').trim() : ''
}

/** One Xinhua homepage module. Rows without an article id and URL are dropped. */
function parseXinhua(body: string, invalid: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, invalid))
  if (!payload || !Array.isArray(payload.datasource)) throw new Error(invalid)
  return payload.datasource.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const id = entry?.contentId
    if (!entry || typeof id !== 'string' || !/^[A-Za-z0-9]{8,80}$/.test(id)) return []
    const title = xinhuaTitle(entry)
    const url = typeof entry.publishUrl === 'string' ? httpsUrl(entry.publishUrl, 'news.cn') : undefined
    if (!title || !url) return []
    const publishedAt = typeof entry.publishTime === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(entry.publishTime)
      ? entry.publishTime
      : undefined
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function element(block: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(block)
  if (!match?.[1]) return undefined
  const text = decodeXml(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, '').trim()
  return text || undefined
}

/** Google News sitemap of current Benzinga articles. Rows outside Benzinga are dropped. */
function parseBenzingaNews(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('<urlset') || !body.includes('http://www.sitemaps.org/schemas/sitemap/0.9')) {
    throw new Error('Invalid Benzinga news sitemap')
  }
  return body.split('<url>').slice(1).flatMap((block): ParsedFeedItem[] => {
    const end = block.indexOf('</url>')
    if (end < 0) return []
    const entry = block.slice(0, end)
    const loc = element(entry, 'loc')
    const title = element(entry, 'news:title')
    const publishedAt = element(entry, 'news:publication_date')
    if (!loc || !title || !/^https:\/\/www\.benzinga\.com\/\S+$/.test(loc)) return []
    return [{ id: loc, title, url: loc, ...(publishedAt && { publishedAt }) }]
  })
}

function gamePayload(body: string, invalid: string): Record<string, unknown> {
  const payload = record(record(jsonDocument(body, invalid))?.payload)
  if (!payload) throw new Error(invalid)
  return payload
}

function epoch(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  return new Date(value).toISOString()
}

function gameSlug(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,80}$/.test(value) ? value : undefined
}

/** Creator posts on the Game Jolt discovery page. Rows without a post URL are dropped. */
function parseGameJoltDiscovery(body: string): readonly ParsedFeedItem[] {
  const posts = gamePayload(body, 'Invalid Game Jolt discovery').creatorPosts
  if (!Array.isArray(posts)) throw new Error('Invalid Game Jolt discovery')
  return posts.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const id = post?.id
    const title = typeof post?.leadStr === 'string' ? post.leadStr.trim() : ''
    const url = typeof post?.url === 'string' ? httpsUrl(post.url, 'gamejolt.com') : undefined
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !title || !url) return []
    const publishedAt = epoch(post?.published_on)
    return [{ id: String(id), title, url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Hot or newly published Game Jolt games. Rows without a slug are dropped. */
function parseGameJoltGames(body: string, invalid: string): readonly ParsedFeedItem[] {
  const games = gamePayload(body, invalid).games
  if (!Array.isArray(games)) throw new Error(invalid)
  return games.flatMap((value): ParsedFeedItem[] => {
    const game = record(value)
    const id = game?.id
    const slug = gameSlug(game?.slug)
    const title = typeof game?.title === 'string' ? game.title.trim() : ''
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !slug || !title) return []
    const publishedAt = epoch(game?.published_on)
    return [{ id: String(id), title, url: `https://gamejolt.com/games/${slug}/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Communities listed on Game Jolt discovery. Rows without a path are dropped. */
function parseGameJoltCommunities(body: string): readonly ParsedFeedItem[] {
  const communities = gamePayload(body, 'Invalid Game Jolt communities').communities
  if (!Array.isArray(communities)) throw new Error('Invalid Game Jolt communities')
  return communities.flatMap((value): ParsedFeedItem[] => {
    const community = record(value)
    const id = community?.id
    const path = gameSlug(community?.path)
    const title = typeof community?.name === 'string' ? community.name.trim() : ''
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !path || !title) return []
    return [{ id: String(id), title, url: `https://gamejolt.com/c/${path}` }]
  })
}

const writeAsAlias = /^[a-z0-9](?:-?[a-z0-9]){0,31}$/
const sourceForgeProject = /^[A-Za-z](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?$/
const gameJoltUser = /^[A-Za-z][A-Za-z0-9_]{1,31}$/

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '人民网', flow: 'F4', url: 'https://www.people.com.cn/GB/435010/435011/461535/461544/index.html', parse: parsePeopleHot },
  { sourceName: '人民网', flow: 'F5', url: 'https://www.people.com.cn/js/unn/index.html', parse: parsePeopleLocal },
  { sourceName: '新华网', flow: 'F4', url: 'https://www.news.cn/ds_75b0cda5ddb74d76b1e84b47387049ef.json', parse: body => parseXinhua(body, 'Invalid Xinhua headlines') },
  { sourceName: '新华网', flow: 'F5', url: 'https://www.news.cn/ds_61fa48fc3d1e428d8132f309cd65de13.json', parse: body => parseXinhua(body, 'Invalid Xinhua news') },
  { sourceName: 'Write.as', flow: 'F4', url: 'https://read.write.as/feed/' },
  { sourceName: 'Write.as', flow: 'F5', url: 'https://write.as/blog/feed/' },
  { sourceName: 'HackerNoon', flow: 'F4', url: 'https://hackernoon.com/tagged/hackernoon-top-story/feed' },
  { sourceName: 'Benzinga', flow: 'F4', url: 'https://www.benzinga.com/sitemap-benzinga.com/www/googlenews.xml', parse: parseBenzingaNews },
  { sourceName: 'MarketWatch', flow: 'F4', url: 'https://feeds.content.dowjones.io/public/rss/mw_bulletins' },
  { sourceName: 'Game Jolt', flow: 'F1', url: 'https://gamejolt.com/site-api/web/discover', parse: parseGameJoltDiscovery },
  { sourceName: 'Game Jolt', flow: 'F3', url: 'https://gamejolt.com/site-api/web/discover/communities', parse: parseGameJoltCommunities },
  { sourceName: 'Game Jolt', flow: 'F4', url: 'https://gamejolt.com/site-api/web/discover/games?section=hot', parse: body => parseGameJoltGames(body, 'Invalid Game Jolt hot games') },
  { sourceName: 'Game Jolt', flow: 'F5', url: 'https://gamejolt.com/site-api/web/discover/games?section=new', parse: body => parseGameJoltGames(body, 'Invalid Game Jolt new games') },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Write.as', {
    input: 'account', flows: ['F2'], format: 'xml', fixedOrigin: 'https://write.as',
    resolve(input, flow) {
      if (flow !== 'F2' || !writeAsAlias.test(input)) return undefined
      return new URL(`https://write.as/${input}/feed/`)
    },
  }],
  ['SourceForge', {
    input: 'repository', flows: ['F2', 'F5'], format: 'xml', fixedOrigin: 'https://sourceforge.net',
    resolve(input, flow) {
      if (!sourceForgeProject.test(input)) return undefined
      if (flow === 'F2') return new URL(`https://sourceforge.net/p/${input}/activity/feed.rss`)
      if (flow === 'F5') return new URL(`https://sourceforge.net/projects/${input}/rss`)
      return undefined
    },
  }],
  ['Game Jolt', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://gamejolt.com',
    resolve(input, flow) {
      if (flow !== 'F2' || !gameJoltUser.test(input)) return undefined
      return new URL(`https://gamejolt.com/site-api/web/library/games/followed/@${input}`)
    },
    parse: body => parseGameJoltGames(body, 'Invalid Game Jolt follows'),
  }],
])
