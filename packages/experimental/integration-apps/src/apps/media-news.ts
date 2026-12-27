/** Publisher indexes, official news channel metadata and account-authorized media discovery. */
import { createHash } from 'node:crypto'
import { clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { collectionApp } from './collection.ts'
import { decodeSyndication, watchSyndication } from './syndication.ts'

type Headline = { title: string; url: string; published: string | null }
const label = (en: string, zh: string): LocalText => ({ en, zh })

function title(text: string): string {
  return clip(text.replace(/&#(x[0-9a-f]{1,6}|\d{1,7});/giu, (entity, code: string) => {
    const value = code.toLowerCase().startsWith('x') ? Number.parseInt(code.slice(1), 16) : Number(code)
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : entity
  }).replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&').replace(/\s+/gu, ' ').trim(), 300)
}

function southernWeekly(body: string): Headline[] {
  const items: Headline[] = []
  const articles = /<a href="\/contents\/(\d+)(?:\?[^"]*)?">([\s\S]{1,8000}?)<\/a>/gu
  for (const [, id, content] of body.matchAll(articles)) {
    const heading = /<header class="nfzm-content-item__title">\s*<h5>([^<]+)<\/h5>/u.exec(content ?? '')?.[1]
    if (heading && id) items.push({ title: title(heading), url: 'https://www.infzm.com/contents/' + id, published: null })
  }
  return items
}

function phoenix(body: string): Headline[] {
  const items: Headline[] = []
  const articles = /<a href="(?:https:)?(\/\/(?:news|original|v)\.ifeng\.com\/c\/[a-z0-9]+)" title="([^"]+)"/giu
  for (const [, path, heading] of body.matchAll(articles)) {
    if (path && heading) items.push({ title: title(heading), url: 'https:' + path, published: null })
  }
  return items
}

function publisher(
  id: string, name: string, host: string, path: string, accent: string, topic: LocalText,
  directory?: (body: string) => Headline[],
): AppDefinition {
  async function read({ http }: AppContext) {
    const accept = directory ? 'text/html' : 'application/rss+xml, application/atom+xml, application/xml, text/xml'
    const result = await http.send({ path, headers: { accept } })
    const body = result.text()
    const rows = directory ? directory(body) : decodeSyndication(body).flatMap((row) => {
      if (!URL.canParse(row.url)) return []
      const target = new URL(row.url)
      if (target.origin !== 'https://' + host) return []
      return [{ title: title(row.title), url: row.url, published: row.published }]
    })
    const links = new Map(rows.filter(row => row.title).map(row => [row.url, row]))
    if (!links.size) throw new IntegrationError('No recognized publisher entries', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
    return [...links.values()]
  }

  return collectionApp({
    events: watchSyndication(async context => (await read(context)).map(row => ({
      ...row, id: createHash('sha256').update(row.url).digest('hex'),
    }))),
    id, name, family: 'feeds', cost: 'free', server: { kind: 'fixed', url: 'https://' + host }, accent,
    auth: [noAuth()], summary: topic, tested: 'Public index metadata and local HTTP fixtures',
    example: label(`Collect recent links from ${name}`, `整理${name}的近期链接`),
    list: {
      id: 'entries.list', title: topic, view: { kind: 'items', title: 'title', url: 'url', at: 'published' },
      description: `List ${name} ${topic.en} with source links in publisher order. Only metadata is available.`,
      read,
    },
  })
}

function videoNews(id: string, name: string, channel: string, accent: string): AppDefinition {
  return publisher(id, name, 'www.youtube.com', 'feeds/videos.xml?channel_id=' + channel, accent,
    label('Official channel news videos', '官方频道新闻视频'))
}

const xiguaToken = tokenAuth({
  header: 'access-token',
  help: label('Use an authorized Xigua token with xigua.video.data and its matching open_id. Replace expired tokens.',
    '填写有 xigua.video.data 权限的西瓜视频用户授权令牌和对应的 open_id。过期后请更换令牌。'),
})
const videoPage = z.object({ data: z.object({
  error_code: z.literal(0), cursor: z.number().int().nonnegative(), has_more: z.boolean(),
  list: z.array(z.object({
    title: z.string(), create_time: z.number().int().nonnegative().max(8640000000000),
    statistics: z.object({ play_count: z.number().int().nonnegative(), comment_count: z.number().int().nonnegative() }),
  })),
}) })

async function videos(context: AppContext, cursor: number, count: number) {
  const openId = z.string().trim().min(1).max(256).parse(context.secret('openId'))
  const page = await context.http.json(videoPage, { path: 'xigua/video/list/', query: { open_id: openId, cursor, count } })
  return { more: page.data.has_more, data: page.data.list.slice(0, count).map(row => ({
    title: clip(row.title, 300), published: new Date(row.create_time * 1000).toISOString(),
    plays: row.statistics.play_count, comments: row.statistics.comment_count, nextCursor: page.data.cursor,
  })) }
}

const recent = label('Account videos', '账号视频')
const xigua = defineApp({
  id: 'xigua', name: '西瓜视频', family: 'feeds', cost: 'own-account', server: { kind: 'fixed', url: 'https://open.douyin.com' },
  summary: label('Authorized video titles, plays and comments', '已授权账号的视频标题、播放量和评论数'),
  auth: [{ ...xiguaToken, fields: [...xiguaToken.fields, { key: 'openId', kind: 'text', label: label('Xigua open_id', '西瓜视频 open_id') }] }],
  tested: 'Xigua Open API · local HTTP fixtures',
  operations: [operation({
    id: 'videos.list', title: recent, effect: 'read', input: z.strictObject({ cursor: z.number().int().nonnegative().default(0) }),
    description: 'List videos belonging to the authorized Xigua account. Continue with nextCursor when more is true.',
    run: (context, { cursor }) => videos(context, cursor, Math.min(context.maxItems, 10)),
  })],
  presentation: {
    accent: '#ef3750',
    views: [{ id: 'recent', title: recent, operation: 'videos.list', input: {}, empty: label('No videos', '没有视频') }],
    results: { 'videos.list': { kind: 'items', title: 'title', at: 'published' } },
  },
  examples: [label('List my Xigua videos', '列出我的西瓜视频作品'), label('Compare recent play counts', '比较近期作品的播放量')],
  async check(context) {
    await videos(context, 0, 1)
    return { account: '西瓜视频', renewal: 'separate' }
  },
})

const screens = z.object({ screens: z.array(z.object({
  app_name: z.string().min(1), platform: z.enum(['ios', 'web']),
  mobbin_url: z.url().refine((value) => {
    const url = new URL(value)
    return ['https://mobbin.com', 'https://www.mobbin.com'].includes(url.origin) && !url.username && !url.password
  }),
})) })
const query = z.strictObject({ query: z.string().trim().min(1).max(500), platform: z.enum(['ios', 'web']) })
const initial = { query: 'login screen', platform: 'web' } as const
const searchTitle = label('Search screens', '搜索界面')
async function search(context: AppContext, input: z.infer<typeof query>, limit: number) {
  const result = await context.http.json(screens, {
    path: 'v1/screens/search', method: 'POST', json: { ...input, mode: 'standard', limit },
  })
  return { data: result.screens.slice(0, limit).map(row => ({
    title: clip(row.app_name, 160), platform: row.platform, url: row.mobbin_url,
  })) }
}

const mobbin = defineApp({
  id: 'mobbin', name: 'Mobbin', family: 'design', cost: 'metered', server: { kind: 'fixed', url: 'https://api.mobbin.com' },
  summary: label('Find iOS and web design references by description', '按描述查找 iOS 和网页设计参考'),
  auth: [tokenAuth({ help: label('Create a workspace key under Settings → API keys. Checks and previews run searches that may use credits.',
    '在设置 → API keys 中创建工作区密钥。连接检查和预览会执行搜索，可能消耗额度。') })],
  tested: 'Mobbin REST v1 · local HTTP fixtures',
  operations: [operation({
    id: 'screens.search', title: searchTitle, effect: 'read', unscoped: true, input: query,
    description: 'Find Mobbin screen references by natural language and platform. Returns app names and Mobbin links only.',
    run: (context, input) => search(context, input, Math.min(context.maxItems, 10)),
  })],
  presentation: {
    accent: '#494949',
    views: [{ id: 'login', title: label('Web login screens', '网页登录界面'), operation: 'screens.search', input: initial,
      empty: label('No screens', '没有匹配的界面') }],
    results: { 'screens.search': { kind: 'items', title: 'title', details: ['platform'], url: 'url' } },
  },
  examples: [label('Find web checkout screens', '查找网页结账界面'), label('Find iOS login screens', '查找 iOS 登录界面')],
  async check(context) {
    await search(context, initial, 1)
    return { account: 'Mobbin', renewal: 'separate' }
  },
})

/** Public publisher selections and credentialed discovery services. */
export const mediaNewsApps: readonly AppDefinition[] = [
  publisher('southern-weekly', '南方周末', 'www.infzm.com', 'contents?term_id=202', '#9d2329',
    label('In-depth articles', '深度报道'), southernWeekly),
  publisher('ifeng', '凤凰网', 'news.ifeng.com', '/', '#ba2837', label('News headlines', '资讯头条'), phoenix),
  videoNews('afp', 'AFP News Agency', 'UC86dbj-lbDks_hZ5gRKL49Q', '#125cb3'),
  videoNews('dw', 'DW News', 'UCknLrEdhRCp1aegoMqRaCZg', '#008bc6'),
  publisher('financial-times', 'Financial Times', 'www.ft.com', 'world?format=rss', '#a74718', label('World news', '世界新闻')),
  publisher('gamespot', 'GameSpot', 'www.gamespot.com', 'feeds/mashup/', '#ee6d00', label('Latest coverage', '最新报道')),
  xigua, mobbin,
]
