/** Desktop session feeds and native item operations for Chinese developer communities. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedSourceOptions, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { d02OschinaFeeds } from './d02-oschina.ts'
import { ctoBlogFollowing } from './d04-51cto-blog.ts'
import { aliyunDeveloperLogin, aliyunFollowing } from './d04-aliyun.ts'
import { baiduDeveloperLogin, baiduFollowing } from './d04-baidu.ts'
import { datawhaleContributorLogin, datawhaleFollowing } from './d04-datawhale.ts'
import { deepShareCourseLogin, deepShareSubscriptions } from './d04-deepshare.ts'
import { huaweiCloudFollowing } from './d04-huawei.ts'
import { liepinSearchFeed } from './d04-liepin.ts'
import { modelscopeFollowing, modelscopeLogin } from './d04-modelscope.ts'
import { tencentCloudFollowing } from './d04-tencent.ts'
import { giteeDailyTrending } from './d15-rankings.ts'

const csdnOrigin = 'https://www.csdn.net'
const csdnBlogOrigin = 'https://blog.csdn.net'
const csdnSearchOrigin = 'https://so.csdn.net'
const csdnArticlePattern = 'https://blog\\.csdn\\.net/[A-Za-z0-9_]{1,40}/article/details/[0-9]{4,12}'
const queryPattern = '[^\\x00-\\x1F\\x7F]{1,160}'
const csdnFollowPage = `${csdnOrigin}/i/follow`
const csdnFollowEndpoint = 'https://bizapi.csdn.net/silkroad-api/api/v2/assemble/list/channel/pc_follow_feed_v2'
const csdnBlog = /^https:\/\/blog\.csdn\.net\/[A-Za-z0-9_]{1,40}\/article\/details\/(\d{4,12})$/
const csdnHosts = new Set(['blog.csdn.net', 'ask.csdn.net', 'live.csdn.net', 'www.csdn.net', 'blink.csdn.net'])
const giteeOrigin = 'https://gitee.com'
const osChina = d02OschinaFeeds.find(source => source.sourceName === '开源中国社区')
if (!osChina?.commands.F2 || !osChina.loginUrl || !osChina.search || !osChina.detail) throw new Error('Missing OSChina community source')
const giteeSearchOrigin = 'https://so.gitee.com'
const giteeSearchPath = '/v1/search/widget/wong1slagnlmzwvsu5ya'
const giteePart = '[A-Za-z0-9][A-Za-z0-9_.-]{0,99}'
const giteeResource = new RegExp(`^/(${giteePart}/${giteePart})(?:/issues/([A-Za-z0-9]{1,32}))?/?$`)
const giteeTargetPattern = `https://gitee\\.com/${giteePart}/${giteePart}(?:/issues/[A-Za-z0-9]{1,32}(?:#note_[0-9]{1,20})?)?/?`
const aliyunOrigin = 'https://developer.aliyun.com'
const aliyunItem = 'https://developer\\.aliyun\\.com/(?:article|ask)/[1-9][0-9]{0,12}'
const datawhaleOrigin = 'https://www.datawhale.cn'
const datawhaleApi = 'https://backend.datawhale.cn'
const datawhaleAssets = ['https://assets.datawhale.cn', 'https://datawhale-business.oss-cn-hangzhou.aliyuncs.com']
const datawhaleArticle = 'https://www\\.datawhale\\.cn/article/([1-9][0-9]{0,9})'
const datawhaleBodyPath = /^\/dipwap\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/i

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
  return undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function fieldId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value)) return value
  return undefined
}

function csdnItem(raw: unknown): ParsedFeedItem | undefined {
  const entry = record(raw)
  const data = record(entry?.extend)
  if (!data) throw new Error('Invalid CSDN following entry')
  const kind = data.product_type
  if (kind !== 'blog' && kind !== 'ask' && kind !== 'video' && kind !== 'blink') return undefined
  const href = text(data.url)
  const blink = record(data.blink_content)
  const title = text(data.title) ?? text(blink?.content)?.slice(0, 160)
  if (!href || !title || !URL.canParse(href)) throw new Error('Invalid CSDN following item')
  const url = new URL(href)
  if (url.protocol !== 'https:' || !csdnHosts.has(url.hostname) || url.username || url.password || url.port) {
    throw new Error('Invalid CSDN following item URL')
  }
  url.search = ''
  url.hash = ''
  const id = kind === 'blog' ? csdnBlog.exec(url.href)?.[1] : fieldId(data.product_id)
  if (!id) throw new Error('Invalid CSDN following item ID')
  const summary = text(data.desc)
  return { id: kind === 'blog' ? id : `${kind}:${id}`, title, url: url.href, ...(summary && { summary }) }
}

function parseCsdnCapture(raw: unknown): { items: ParsedFeedItem[]; next?: string } {
  const capture = record(raw)
  const status = capture?.responseStatus
  if (status === 401 || status === 403) throw new FeedAuthRequiredError()
  if (!capture || status !== 200 || typeof capture.responsePreview !== 'string' || capture.responseBodyTruncated === true) {
    throw new Error('CSDN following response is unavailable')
  }
  const payload: unknown = JSON.parse(capture.responsePreview)
  const envelope = record(payload)
  if (envelope?.code === 401 || envelope?.code === 403) throw new FeedAuthRequiredError()
  const data = record(envelope?.data)
  if (envelope?.code !== 200 || !data) throw new Error('Invalid CSDN following response')
  if (data.is_bottoming === true) return { items: [] }
  if (!Array.isArray(data.items)) throw new Error('Invalid CSDN following list')
  const items = data.items.flatMap((rawItem) => {
    const item = csdnItem(rawItem)
    return item ? [item] : []
  })
  if (data.items.length > 0 && items.length === 0) throw new Error('No supported CSDN following items')
  const next = fieldId(data.offset)
  return { items, ...(next && { next }) }
}

function isCsdnCapture(raw: unknown, offset: string): boolean {
  const entry = record(raw)
  if (entry?.method !== 'GET' || entry.captureComplete !== true || typeof entry.url !== 'string' || !URL.canParse(entry.url)) return false
  const url = new URL(entry.url)
  return `${url.origin}${url.pathname}` === csdnFollowEndpoint && url.searchParams.get('offset_id') === offset
}

async function csdnCapture(page: IPage, offset: string): Promise<ReturnType<typeof parseCsdnCapture>> {
  if (!page.readNetworkCapture) throw new Error('CSDN following requires browser response capture')
  for (let poll = 0; poll < 10; poll += 1) {
    const captures = await page.readNetworkCapture({ retainIncomplete: true })
    const capture = captures.find(entry => isCsdnCapture(entry, offset))
    if (capture) return parseCsdnCapture(capture)
    await page.sleep(0.4)
  }
  throw new Error('CSDN following did not return the requested page')
}

async function readCsdnFollowing(page: IPage | null): Promise<readonly ParsedFeedItem[]> {
  if (!page?.startNetworkCapture) throw new Error('CSDN following requires browser response capture')
  const cookies = await page.getCookies({ url: csdnFollowPage })
  if (!cookies.some(cookie => cookie.name === 'UserName')) throw new FeedAuthRequiredError()
  if (!await page.startNetworkCapture(csdnFollowEndpoint)) throw new Error('CSDN following browser capture is unavailable')
  await page.goto(csdnFollowPage)
  const first = await csdnCapture(page, '0')
  const unique = new Map(first.items.map(item => [item.id, item]))
  if (!first.next || !first.items.length) return [...unique.values()]
  const scrolled = await page.evaluate(() => {
    const end = document.querySelector('#bottomLine')
    if (!end) return false
    end.scrollIntoView({ block: 'center' })
    return true
  })
  if (!scrolled) throw new Error('CSDN following pagination is unavailable')
  const second = await csdnCapture(page, first.next)
  for (const item of second.items) {
    if (!unique.has(item.id)) unique.set(item.id, item)
  }
  return [...unique.values()]
}

async function responseJson(response: Response, provider: string): Promise<unknown> {
  if (!response.ok) throw new Error(`${provider} returned HTTP ${response.status}`)
  return response.json()
}

async function searchCsdn(fetcher: typeof fetch, query: unknown): Promise<readonly ParsedFeedItem[]> {
  if (typeof query !== 'string' || !query.trim()) throw new Error('Invalid CSDN query')
  const url = new URL('/api/v3/search', csdnSearchOrigin)
  url.search = new URLSearchParams({ q: query.trim(), t: 'blog', p: '1', s: '0', tm: '0', pageSize: '20' }).toString()
  const headers = { accept: 'application/json', referer: `${csdnSearchOrigin}/` }
  const body = record(await responseJson(await fetcher(url, { headers }), 'CSDN search'))
  if (!Array.isArray(body?.result_vos)) throw new Error('Invalid CSDN search response')
  const items = new Map<string, ParsedFeedItem>()
  for (const raw of body.result_vos) {
    const hit = record(raw)
    if (hit?.type !== 'blog') continue
    const href = text(hit.url)
    const title = text(hit.title)?.replace(/<\/?em>/gi, '')
    if (!href || !title || !URL.canParse(href)) throw new Error('Invalid CSDN article result')
    const link = new URL(href)
    link.search = ''
    link.hash = ''
    const id = csdnBlog.exec(link.href)?.[1]
    if (!id || id !== fieldId(hit.articleid)) throw new Error('Invalid CSDN article result URL')
    const summary = text(hit.description)?.replace(/<\/?em>/gi, '')
    const publishedAt = text(hit.create_time_str)
    if (!items.has(id)) items.set(id, { id, title, url: link.href, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
    if (items.size === 20) break
  }
  if (body.result_vos.length && !items.size) throw new Error('Invalid CSDN article results')
  return [...items.values()]
}

async function readCsdnArticle(page: IPage | null, target: unknown): Promise<readonly ParsedFeedItem[]> {
  const id = typeof target === 'string' ? csdnBlog.exec(target)?.[1] : undefined
  if (!page || typeof target !== 'string' || !id) throw new Error('Invalid CSDN article URL')
  await page.goto(target)
  const raw = await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('#content_views')
    const clipped = document.querySelector('#article_content .read-all-content-btn')
    return {
      url: location.href,
      title: document.querySelector('h1.title-article')?.textContent.trim(),
      content: node?.checkVisibility() && !clipped ? node.innerText.trim() : undefined,
    }
  })
  const result = record(raw)
  const title = text(result?.title)
  const content = text(result?.content)
  if (result?.url !== target || !title || !content) throw new Error('CSDN article body is unavailable')
  return [{ id, title, url: target, content: { format: 'text', text: content } }]
}

async function searchGitee(fetcher: typeof fetch, query: unknown): Promise<readonly ParsedFeedItem[]> {
  if (typeof query !== 'string' || !query.trim()) throw new Error('Invalid Gitee query')
  const url = new URL(giteeSearchPath, giteeSearchOrigin)
  url.searchParams.set('q', query.trim())
  url.searchParams.set('from', '0')
  url.searchParams.set('size', '20')
  const body = record(await responseJson(await fetcher(url, { headers: { accept: 'application/json' } }), 'Gitee search'))
  const hits = record(body?.hits)?.hits
  if (!Array.isArray(hits)) throw new Error('Invalid Gitee search response')
  const first = (value: unknown): unknown => Array.isArray(value) ? value[0] : undefined
  const result = new Map<string, ParsedFeedItem>()
  for (const hit of hits) {
    const fields = record(record(hit)?.fields)
    const title = text(first(fields?.title))
    const href = text(first(fields?.url))
    if (!title || !href || !URL.canParse(href)) throw new Error('Invalid Gitee repository result')
    const link = new URL(href)
    const target = giteeResource.exec(link.pathname)
    const repository = target?.[1]
    if (!repository || target[2] || link.origin !== giteeOrigin || link.username || link.password) {
      throw new Error('Invalid Gitee repository result URL')
    }
    const itemUrl = `${giteeOrigin}/${repository}`
    const summary = text(first(fields?.description))
    if (!result.has(itemUrl)) result.set(itemUrl, { id: itemUrl, title, url: itemUrl, ...(summary && { summary }) })
  }
  return [...result.values()]
}

async function readGiteeRepository(fetcher: typeof fetch, repository: string, itemUrl: string): Promise<readonly ParsedFeedItem[]> {
  const endpoint = `${giteeOrigin}/api/v5/repos/${repository}`
  const headers = { accept: 'application/json' }
  const response = await fetcher(`${endpoint}/readme`, { headers })
  if (response.status === 404) {
    const metadata = record(await responseJson(await fetcher(endpoint, { headers }), 'Gitee repository'))
    const title = text(metadata?.full_name)
    if (!title || title.toLowerCase() !== repository.toLowerCase()) throw new Error('Invalid Gitee repository identity')
    const summary = text(metadata?.description)
    return [{ id: itemUrl, title, url: itemUrl, ...(summary && { summary }) }]
  }
  const readme = record(await responseJson(response, 'Gitee repository README'))
  const path = text(readme?.path)
  const url = typeof readme?.url === 'string' ? URL.parse(readme.url) : null
  const encoded = text(readme?.content)?.replace(/[\r\n]/g, '')
  if (!readme || !path || !/^README(?:[_.-][A-Z0-9_.-]+)?$/i.test(path) || path !== readme.name || readme.type !== 'file'
    || readme.encoding !== 'base64' || !url || url.username || url.password || url.search || url.hash
    || url.origin !== giteeOrigin || url.pathname.toLowerCase() !== `/api/v5/repos/${repository}/contents/${path}`.toLowerCase()
    || !encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error('Invalid Gitee repository README')
  }
  const decoded = Buffer.from(encoded, 'base64')
  if (decoded.byteLength !== readme.size) throw new Error('Invalid Gitee repository README size')
  const content = text(new TextDecoder('utf-8', { fatal: true }).decode(decoded))
  return content ? [{ id: itemUrl, title: repository, url: itemUrl, content: { format: 'text', text: content } }] : []
}

async function readGiteeDetail(fetcher: typeof fetch, target: unknown): Promise<readonly ParsedFeedItem[]> {
  if (typeof target !== 'string' || !URL.canParse(target)) throw new Error('Invalid Gitee item URL')
  const item = new URL(target)
  const match = giteeResource.exec(item.pathname)
  const repository = match?.[1]
  const issue = match?.[2]
  const comment = /^#note_(\d{1,20})$/.exec(item.hash)?.[1]
  if (!repository || item.origin !== giteeOrigin || item.username || item.password || item.search || (item.hash && (!issue || !comment))) {
    throw new Error('Invalid Gitee item URL')
  }
  if (!issue) return readGiteeRepository(fetcher, repository, item.href)
  const repositoryApi = `${giteeOrigin}/api/v5/repos/${repository}`
  const issueApi = `${repositoryApi}/issues/${issue}`
  const endpoint = comment ? `${repositoryApi}/issues/comments/${comment}` : issueApi
  const headers = { accept: 'application/json' }
  const body = record(await responseJson(await fetcher(endpoint, { headers }), 'Gitee detail'))
  if (!body) throw new Error('Invalid Gitee detail')
  const title = text(body.title)
  const content = text(body.body)
  const summary = text(body.description)
  if (comment) {
    const targetIssue = record(record(body.target)?.issue)
    const issueTitle = text(targetIssue?.title)
    if (String(body.id) !== comment || !content || !issueTitle || targetIssue?.number !== issue) {
      throw new Error('Invalid Gitee issue comment')
    }
    return [{ id: comment, title: issueTitle, url: item.href, content: { format: 'text', text: content } }]
  }
  if (!title || body.number !== issue) throw new Error('Invalid Gitee detail identity')
  return [{ id: item.href, title, url: item.href, ...(summary && { summary }), ...(content && { content: { format: 'text', text: content } }) }]
}

async function readAliyunDetail(page: IPage | null, target: unknown): Promise<readonly ParsedFeedItem[]> {
  if (!page || typeof target !== 'string' || !new RegExp(`^${aliyunItem}$`).test(target)) throw new Error('Invalid Aliyun item URL')
  await page.goto(target)
  const [kind, id] = new URL(target).pathname.slice(1).split('/')
  const read = async () => record(await page.evaluate(({ kind, id }) => {
    const question = kind === 'ask'
    const body = document.querySelector<HTMLElement>(question ? '.question-description' : '.article-content .article-inner')
    const config: unknown = Reflect.get(globalThis, 'GLOBAL_CONFIG')
    const articleId = config && typeof config === 'object' && 'articleId' in config ? config.articleId : undefined
    const needLarkJs = config && typeof config === 'object' && 'needLarkJs' in config ? config.needLarkJs : undefined
    const isLark = !question && body?.id === 'lark-content'
    const sameArticle = !isLark || articleId === id
    return {
      url: location.href,
      title: document.querySelector(question ? '.question-title h1' : 'h1.article-title')?.textContent.trim(),
      content: sameArticle ? body?.innerText.trim() : undefined,
      awaitingLark: isLark && sameArticle && needLarkJs === true,
    }
  }, { kind, id }))
  let result = await read()
  if (result?.url === target && !text(result.content) && result.awaitingLark === true) {
    await page.wait({ selector: '#lark-content :is(p,h1,h2,h3,pre,li,table)' })
    result = await read()
  }
  const title = text(result?.title)
  const content = text(result?.content)
  if (result?.url !== target || !title || !content) throw new Error('Invalid Aliyun item')
  return [{ id: `${kind}:${id}`, title, url: target, content: { format: 'text', text: content } }]
}

const datawhaleTextBlocks = new Set(['paragraph', 'heading', 'codeBlock', 'hardBreak'])

function datawhaleDocumentText(value: unknown): string | undefined {
  const document = record(value)
  if (document?.type !== 'doc' || !Array.isArray(document.content)) return undefined
  function readNode(node: unknown, depth: number): string {
    if (depth > 64) throw new Error('Datawhale article is too deeply nested')
    const entry = record(node)
    if (!entry || typeof entry.type !== 'string') throw new Error('Invalid Datawhale article node')
    if (entry.type === 'text') return typeof entry.text === 'string' ? entry.text : ''
    const children = Array.isArray(entry.content) ? entry.content.map(child => readNode(child, depth + 1)).join('') : ''
    return datawhaleTextBlocks.has(entry.type) ? `${children}\n` : children
  }
  return text(readNode(document, 0))
}

async function readDatawhaleDetail(fetcher: typeof fetch, target: unknown): Promise<readonly ParsedFeedItem[]> {
  const id = typeof target === 'string' ? new RegExp(`^${datawhaleArticle}$`).exec(target)?.[1] : undefined
  if (!id || typeof target !== 'string') throw new Error('Invalid Datawhale article URL')
  const endpoint = new URL(`/api/article/v2/query?id=${id}`, datawhaleApi)
  const payload = record(await responseJson(await fetcher(endpoint), 'Datawhale article'))
  const article = record(payload?.data)
  const title = text(article?.title)
  const contentUrl = typeof article?.contentUrl === 'string' ? URL.parse(article.contentUrl) : null
  if (payload?.code !== 0 || String(article?.id) !== id || article?.onShelve !== true || article.editorType !== 'DIPWAP' || article.jumpUrl
    || !title || !contentUrl || !datawhaleAssets.includes(contentUrl.origin) || contentUrl.username || contentUrl.password
    || contentUrl.search || contentUrl.hash || !datawhaleBodyPath.test(contentUrl.pathname)) throw new Error('Invalid Datawhale article')
  const content = datawhaleDocumentText(await responseJson(await fetcher(contentUrl), 'Datawhale article document'))
  if (!content) throw new Error('Datawhale article body is unavailable')
  return [{ id, title, url: target, content: { format: 'text', text: content } }]
}

/** Gitee repository, issue or issue comment detail on either Gitee catalog entry. */
export const giteeDetail: NonNullable<FeedSourceOptions['detail']> = { input: 'url', legacyId: ({ id, url }) => {
  if (url === `${giteeOrigin}/${id}` && giteeResource.exec('/' + id)?.[1] === id) return url
}, command: {
  driver: 'local', browser: false, args: {}, networkOrigins: [giteeOrigin], maxRequests: 2,
  input: { kind: 'url', argument: 'target', pattern: giteeTargetPattern },
  parameters: [{ name: 'target', required: true }], read: ({ args, fetch }) => readGiteeDetail(fetch, args.target),
} }

/** Site-owned session flows and native reads contributed by this group. */
export const wave4D04Feeds: readonly OpenCliFeedDescriptor[] = [
  liepinSearchFeed,
  huaweiCloudFollowing,
  tencentCloudFollowing,
  defineFeedSource('魔搭ModelScope', 'https://modelscope.cn', { F2: modelscopeFollowing }, { loginUrl: modelscopeLogin }),
  defineFeedSource('CSDN博客', csdnOrigin, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {},
      authCookies: { url: csdnFollowPage, names: ['UserName'] },
      networkOrigins: ['https://bizapi.csdn.net'], maxRequests: 2,
      read: ({ page }) => readCsdnFollowing(page),
    },
  }, {
    loginUrl: 'https://passport.csdn.net/login',
    search: { flow: 'F3', command: {
      driver: 'local', browser: false, args: {}, networkOrigins: [csdnSearchOrigin], maxRequests: 1,
      input: { kind: 'query', argument: 'query', pattern: queryPattern },
      parameters: [{ name: 'query', required: true }], read: ({ args, fetch }) => searchCsdn(fetch, args.query),
    } },
    detail: { input: 'url', command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [csdnBlogOrigin], maxRequests: 1,
      input: { kind: 'url', argument: 'target', pattern: csdnArticlePattern },
      parameters: [{ name: 'target', required: true }], read: ({ args, page }) => readCsdnArticle(page, args.target),
    } },
  }),
  defineFeedSource('Gitee', giteeOrigin, { F4: giteeDailyTrending }, {
    search: { flow: 'F4', command: {
      driver: 'local', browser: false, args: {}, networkOrigins: [giteeSearchOrigin], maxRequests: 1,
      input: { kind: 'query', argument: 'query', pattern: queryPattern },
      parameters: [{ name: 'query', required: true }], read: ({ args, fetch }) => searchGitee(fetch, args.query),
    } },
    detail: giteeDetail,
  }),
  defineFeedSource('开源中国OSChina', osChina.origin, { F2: osChina.commands.F2 }, {
    loginUrl: osChina.loginUrl, search: osChina.search, detail: osChina.detail,
  }),
  ctoBlogFollowing,
  defineFeedSource('阿里云开发者社区', aliyunOrigin, { F2: aliyunFollowing }, {
    loginUrl: aliyunDeveloperLogin,
    detail: { input: 'url', command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [aliyunOrigin], maxRequests: 1,
      input: { kind: 'url', argument: 'target', pattern: aliyunItem },
      parameters: [{ name: 'target', required: true }], read: ({ args, page }) => readAliyunDetail(page, args.target),
    } },
  }),
  defineFeedSource('百度智能云社区', 'https://developer.baidu.com', { F2: baiduFollowing }, { loginUrl: baiduDeveloperLogin }),
  defineFeedSource('深度之眼', 'https://ai.deepshare.net', { F2: deepShareSubscriptions }, { loginUrl: deepShareCourseLogin }),
  defineFeedSource('Datawhale社区', datawhaleOrigin, { F2: datawhaleFollowing }, {
    loginUrl: datawhaleContributorLogin,
    detail: { input: 'url', command: {
      driver: 'local', browser: false, args: {}, networkOrigins: [datawhaleApi, ...datawhaleAssets], maxRequests: 2,
      input: { kind: 'url', argument: 'target', pattern: datawhaleArticle },
      parameters: [{ name: 'target', required: true }], read: ({ args, fetch }) => readDatawhaleDetail(fetch, args.target),
    } },
  }),
  defineFeedSource('牛客', 'https://www.nowcoder.com', {}, {
    search: { flow: 'F1', command: {
      site: 'nowcoder', name: 'search', authentication: 'anonymous', args: { type: 'post', limit: 20 },
      networkOrigins: ['https://gw-c.nowcoder.com'], maxRequests: 1,
      input: { kind: 'query', argument: 'query', pattern: queryPattern },
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'time', summary: 'content', content: 'body' },
    } },
    detail: { input: 'url', command: {
      site: 'nowcoder', name: 'detail', authentication: 'anonymous', args: {}, networkOrigins: ['https://gw-c.nowcoder.com'], maxRequests: 1,
      input: { kind: 'url', argument: 'id', pattern: 'https://www\\.nowcoder\\.com/(?:discuss/[0-9]{1,20}|feed/main/detail/[a-fA-F0-9]{32})' },
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'time', content: 'content' },
    } },
  }),
]
