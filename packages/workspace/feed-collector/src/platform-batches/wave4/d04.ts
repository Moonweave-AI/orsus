/** Public repository, channel, profile and ranking feeds for Chinese developer communities. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedSearchHit, ParsedFeedItem } from '../../types.ts'
import { mavenReleaseInput } from '../wave1/a14.ts'
import { ctoBlogDetail } from '../wave2/b03.ts'
import { inputSources as communityInputs } from '../wave3/c04.ts'
import { openXLabDatasetDetail, openXLabDatasetSearch } from './d04-openxlab.ts'
import { steamPublicWishlist } from './d04-steam-wishlist.ts'

const giteeOrigin = 'https://gitee.com'
const csdnOrigin = 'https://blog.csdn.net'
const aliyunOrigin = 'https://developer.aliyun.com'
const modelscopeOrigin = 'https://modelscope.cn'
const tencentOrigin = 'https://developer.cloud.tencent.com'
const legacyTencentOrigin = 'https://cloud.tencent.com'
const huaweiBlogOrigin = 'https://bbs.huaweicloud.com'
const baiduDeveloperOrigin = 'https://developer.baidu.com'
const aliyunSearchOrigin = 'https://t.aliyun.com'
const bossMobileOrigin = 'https://m.zhipin.com'
const bossOrigin = 'https://www.zhipin.com'
const jobs51Mobile = 'https://m.51job.com'
const jobs51Listing = 'https://msearch.51job.com'
const huggingFace = 'https://huggingface.co'
const chineseTrendingModels = `${huggingFace}/api/models?filter=chinese&sort=trendingScore&direction=-1&limit=20`
const deepShareOrigin = 'https://deepshare.net'
const datawhaleContributorOrigin = 'https://contributor.datawhale.cn'
const packagistOrigin = 'https://packagist.org'
const steamStoreOrigin = 'https://store.steampowered.com'
const steamCommunityOrigin = 'https://steamcommunity.com'
const repoPart = '[A-Za-z0-9][A-Za-z0-9_.-]{0,99}'
const repoPath = new RegExp(`^/?(${repoPart}/${repoPart})/?$`)
const giteeEventPath = new RegExp(`^/api/v5/repos/(${repoPart}/${repoPart})/events$`)
const csdnChannel = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const aliyunProfile = /^[a-z0-9]{8,32}$/
const aliyunProfilePath = /^\/profile\/(?:expert\/)?([a-z0-9]{8,32})\/?$/
const aliyunItemId = /^[1-9]\d{0,12}$/
const aliyunLabelPath = /^\/?label\/((?:ask_|article_)?de-[a-z0-9][a-z0-9-]{0,79})\/?$/
const aliyunLegacyGroup = communityInputs.get('阿里云开发者社区')
const numericArticleId = /^[1-9]\d{0,11}$/
const modelId = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,127}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/
const aliyunSearchItem = /^\/(article|ask)\/([1-9]\d{0,12})\/?$/
const bossCompanyId = /^[A-Za-z0-9_-]{8,80}~{0,2}$/
const deepShareMentor = /^\/mentor\/mentor-[a-f0-9]{12}$/
const deepShareTopic = /^\/research\/small-group\/topic-[a-f0-9]{12}$/
const packagistPackage = /^[a-z0-9]+(?:[._-][a-z0-9]+)*\/[a-z0-9]+(?:[._-][a-z0-9]+)*$/
const steamAppId = /^[1-9]\d{0,9}$/
const steamDiscussionHub = /^\/app\/([1-9]\d{0,9})\/discussions(?:\/0)?\/?$/
const steamThreadPath = /^\/app\/([1-9]\d{0,9})\/discussions\/0\/([1-9]\d{0,19})\/?$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
  return undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function htmlText(markup: string | undefined): string | undefined {
  return text(markup?.replace(/<[^>]+>/g, '').replaceAll('&quot;', '"').replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
    .replace(/\s+/g, ' '))
}

function selectionPath(value: string, origin: string): string | undefined {
  if (!URL.canParse(value)) return value
  const url = new URL(value)
  if (url.origin === origin && !url.username && !url.password && !url.search && !url.hash) return url.pathname
  return undefined
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const time = Date.parse(value)
  if (Number.isFinite(time)) return new Date(time).toISOString()
  return undefined
}

function giteeDiscussionLink(value: unknown, repository: string, comment: boolean): URL | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const link = new URL(value)
  if (link.origin !== giteeOrigin || link.username || link.password) return undefined
  const [owner, repo, issues, number, extra] = link.pathname.slice(1).split('/')
  if (!owner || !repo || `${owner}/${repo}`.toLowerCase() !== repository.toLowerCase() || issues !== 'issues'
    || !number || !/^[A-Za-z0-9]{1,32}$/.test(number) || extra !== undefined || (comment
      && !/^#note_\d+$/.test(link.hash))) return undefined
  link.search = ''
  return link
}

async function readGiteeDiscussions(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const repository = giteeEventPath.exec(url.pathname)?.[1]
  if (!repository) throw new Error('Invalid Gitee repository')
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Gitee repository events returned HTTP ${response.status}`)
  const events: unknown = await response.json()
  if (!Array.isArray(events)) throw new Error('Invalid Gitee repository events')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const raw of events) {
    const event = record(raw)
    const id = text(event?.id)
    const type = text(event?.type)
    if (!id || !type) throw new Error('Invalid Gitee repository event')
    if (seen.has(id) || (type !== 'IssueEvent' && type !== 'IssueCommentEvent')) continue
    const payload = record(event?.payload)
    const isComment = type === 'IssueCommentEvent'
    const issue = isComment ? record(payload?.issue) : payload
    const content = isComment ? record(payload?.comment) : issue
    const title = text(issue?.title)
    const link = giteeDiscussionLink(content?.html_url, repository, isComment)
    const publishedAt = isoDate(event?.created_at)
    if (!title || !link || !publishedAt) throw new Error('Invalid Gitee issue event')
    seen.add(id)
    const body = text(content?.body)
    items.push({ id, title, url: link.href, publishedAt, ...(body && { content: { text: body, format: 'text' } }) })
  }
  return items
}

function parseCsdnChannel(body: string, url: URL): readonly ParsedFeedItem[] {
  const canonical = /<link rel="canonical" href="https?:\/\/blog\.csdn\.net(\/nav\/[a-z0-9-]+)\/?"/.exec(body)?.[1]
  if (canonical !== url.pathname) throw new Error('Invalid CSDN channel articles')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const part of body.split('class="article-item"').slice(1)) {
    const article = /href="https:\/\/blog\.csdn\.net\/([A-Za-z0-9_]{1,40})\/article\/details\/(\d{4,12})(?:[?#][^"]*)?"/.exec(part)
    const user = article?.[1]
    const id = article?.[2]
    const title = htmlText(/class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\//.exec(part)?.[1])
    if (!user || !id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `${csdnOrigin}/${user}/article/details/${id}` })
  }
  if (!items.length) throw new Error('Invalid CSDN channel articles')
  return items
}

async function readHtml(url: URL, fetcher: typeof fetch, provider: string): Promise<string> {
  const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`${provider} returned HTTP ${response.status}`)
  return response.text()
}

function parseAliyunProfile(body: string, url: URL): readonly ParsedFeedItem[] {
  if (!body.includes(`<link rel="canonical" href="${url.href}"`) || !body.includes('class="tab-item tab-active news"')) {
    throw new Error('Invalid Aliyun profile activity')
  }
  const start = body.indexOf('class="news-module"')
  const end = body.indexOf('class="pagination-wrap"', start)
  if (start < 0) throw new Error('Invalid Aliyun profile activity list')
  const section = body.slice(start, end < 0 ? undefined : end)
  const items: ParsedFeedItem[] = []
  for (const match of section.matchAll(/<li class="news-item"[^>]*>([\s\S]*?)<\/li>/g)) {
    const card = match[1] ?? ''
    if (!card.includes('<span>发表了文章</span>')) continue
    const article = /<h3 class="dynamic-title">\s*<a [^>]*href="\/article\/(\d+)"[^>]*>([\s\S]*?)<\/a>/.exec(card)
    const id = article?.[1]
    const title = htmlText(article?.[2])
    const date = /<span class="article-time">(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})<\/span>/.exec(card)
    const publishedAt = date && isoDate(`${date[1]}T${date[2]}+08:00`)
    if (!id || !aliyunItemId.test(id) || !title || !publishedAt) throw new Error('Invalid Aliyun profile article')
    const summary = htmlText(/<div class="dynamic-summary">([\s\S]*?)<\/div>/.exec(card)?.[1])
    items.push({ id: `article:${id}`, title, url: `${aliyunOrigin}/article/${id}`, publishedAt, ...(summary && { summary }) })
  }
  return items
}

async function readAliyunAuthor(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const firstPage = await readHtml(url, fetcher, 'Aliyun profile')
  const items = parseAliyunProfile(firstPage, url)
  // The site labels its first and second activity pages independently of the profile tabs.
  const secondUrl = new URL(`${url.pathname}/news_2`, url.origin)
  if (!firstPage.includes(`href="${secondUrl.pathname}"`) && !firstPage.includes(`href="/profile/expert/${url.pathname.slice('/profile/'.length)}/news_2"`)) {
    return [...new Map(items.map(item => [item.id, item])).values()]
  }
  const secondPage = await readHtml(secondUrl, fetcher, 'Aliyun profile activity page 2')
  const unique = new Map<string, ParsedFeedItem>()
  for (const item of [...items, ...parseAliyunProfile(secondPage, secondUrl)]) {
    if (!unique.has(item.id)) unique.set(item.id, item)
  }
  return [...unique.values()]
}

function parseAliyunHot(body: string): readonly ParsedFeedItem[] {
  const section = new RegExp(
    String.raw`<h2 class="right-item-top-title">\s*话题讨论榜\s*<\/h2>[\s\S]*?<div class="aside-topic-list asi`
    + String.raw`de-topic-list-hot active">([\s\S]*?)<\/li>\s*<\/div>`,
    '',
  ).exec(body)?.[1]
  if (!section) throw new Error('Invalid Aliyun topic discussion ranking')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const match of section.matchAll(new RegExp(
    String.raw`<a class="aside-topic-item"[^>]*href="\/ask\/(\d+)"[^>]*>[\s\S]*?<div class="aside-topic-i`
    + String.raw`tem-left">(\d+)<\/div>[\s\S]*?<b class="aside-topic-title">([\s\S]*?)<\/b>`,
    'g',
  ))) {
    const id = match[1]
    const title = htmlText(match[3])
    if (!id || !aliyunItemId.test(id) || !title || seen.has(id) || Number(match[2]) !== items.length + 1) {
      throw new Error('Invalid Aliyun topic discussion rank')
    }
    seen.add(id)
    items.push({ id: `ask:${id}`, title, url: `${aliyunOrigin}/ask/${id}` })
  }
  if (!items.length) throw new Error('Invalid Aliyun topic discussion ranking')
  return items
}

function retainedUrl(item: FeedSearchHit['item']): URL | undefined {
  if (!item.url || !URL.canParse(item.url)) return undefined
  const url = new URL(item.url)
  return url.username || url.password ? undefined : url
}

function retainedModel(item: FeedSearchHit['item']): string | undefined {
  const url = retainedUrl(item)
  if (url?.origin !== modelscopeOrigin || !url.pathname.startsWith('/models/')) return undefined
  return modelId.exec(url.pathname.slice('/models/'.length).replace(/\/$/, ''))?.[1]
}

function retainedTencentArticle(item: FeedSearchHit['item']): string | undefined {
  const url = retainedUrl(item)
  const id = url?.origin === tencentOrigin ? /^\/article\/(\d+)\/?$/.exec(url.pathname)?.[1]
    : url?.origin === legacyTencentOrigin ? /^\/developer\/article\/(\d+)\/?$/.exec(url.pathname)?.[1] : undefined
  return id && id === item.id && numericArticleId.test(id) ? id : undefined
}

function retainedHuaweiBlog(item: FeedSearchHit['item']): string | undefined {
  const url = retainedUrl(item)
  if (url?.origin !== huaweiBlogOrigin || !numericArticleId.test(item.id) || url.pathname !== `/blogs/${item.id}`) return undefined
  return item.id
}

function retainedBaiduItem(item: FeedSearchHit['item']): { kind: 'article' | 'question'; id: string } | undefined {
  const url = retainedUrl(item)
  if (url?.origin !== baiduDeveloperOrigin) return undefined
  const question = item.id.startsWith('question:')
  const kind = question ? 'question' : 'article'
  const id = question ? item.id.slice('question:'.length) : item.id
  if (url.pathname !== `/${kind}/detail.html` || !numericArticleId.test(id) || (question && url.searchParams.has('p'))) return undefined
  const ids = url.searchParams.getAll('id')
  return ids.length === 1 && ids[0] === id ? { kind, id } : undefined
}

function retainedAliyunItem(item: FeedSearchHit['item']): { url: URL; kind: 'article' | 'ask'; answer?: string } | undefined {
  const url = retainedUrl(item)
  const match = url?.origin === aliyunOrigin && !url.search && !url.hash ? aliyunSearchItem.exec(url.pathname) : undefined
  if (!match) return undefined
  const [, kind, id] = match
  if (!url || (kind !== 'article' && kind !== 'ask') || !id) return undefined
  if (item.id === `${kind}:${id}`) return { url: new URL(`/${kind}/${id}`, aliyunOrigin), kind }
  const answer = kind === 'ask' ? /^answer:[1-9]\d{0,12}:([1-9]\d{0,12})$/.exec(item.id)?.[1] : undefined
  return answer && item.id === `answer:${id}:${answer}` ? { url: new URL(`/ask/${id}`, aliyunOrigin), kind, answer } : undefined
}

function retainedDeepShare(item: FeedSearchHit['item']): { url: URL; kind: 'mentor' | 'topic' } | undefined {
  const url = retainedUrl(item)
  if (url?.origin !== deepShareOrigin || !numericArticleId.test(item.id)) return undefined
  if (deepShareMentor.test(url.pathname)) return { url: new URL(url.pathname, deepShareOrigin), kind: 'mentor' }
  if (deepShareTopic.test(url.pathname)) return { url: new URL(url.pathname, deepShareOrigin), kind: 'topic' }
  return undefined
}

function* htmlElements(node: DefaultTreeAdapterTypes.Node): Iterable<DefaultTreeAdapterTypes.Element> {
  if (defaultTreeAdapter.isElementNode(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* htmlElements(child)
}

function htmlAttribute(element: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  return element.attrs.find(attribute => attribute.name === name)?.value
}

function hasClass(element: DefaultTreeAdapterTypes.Element, name: string): boolean {
  return htmlAttribute(element, 'class')?.split(/\s+/).includes(name) ?? false
}

function aliyunDetailElements(body: string, url: URL) {
  const elements = [...htmlElements(parse(body))]
  return elements.some(node => node.tagName === 'link' && htmlAttribute(node, 'rel') === 'canonical'
    && htmlAttribute(node, 'href') === url.href) ? elements : undefined
}

function parse51jobHotOpenings(body: string): readonly ParsedFeedItem[] {
  const section = [...htmlElements(parse(body))].find(node => hasClass(node, 'hbox')
    && node.childNodes.some(child => defaultTreeAdapter.isElementNode(child) && hasClass(child, 'ht')
      && [...htmlElements(child)].some(heading => heading.tagName === 'span' && htmlText(serialize(heading)) === '热招职位')))
  const list = section?.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && hasClass(node, 'list'))
  if (!list) throw new Error('Missing 51job hot openings')
  const items = new Map<string, ParsedFeedItem>()
  for (const card of htmlElements(list)) {
    if (card.tagName !== 'a' || !hasClass(card, 'item')) continue
    const url = URL.parse(htmlAttribute(card, 'href') ?? '')
    const id = url?.origin === jobs51Listing && !url.username && !url.password
      && url.searchParams.get('rc') === 'home|hotjob|jobfxlist'
      && /^\/jobs\/[a-z0-9-]+\/([1-9]\d{5,11})\.html$/.exec(url.pathname)?.[1]
    if (!id) throw new Error('Invalid 51job hot opening URL')
    const fields = [...htmlElements(card)]
    const name = fields.find(node => hasClass(node, 'name'))
    const title = name && htmlText(serialize(name))
    if (!title) throw new Error('Missing 51job hot opening title')
    const company = fields.find(node => node.tagName === 'aside')
    const salary = fields.find(node => hasClass(node, 'salary'))
    const tabs = fields.find(node => hasClass(node, 'tabs'))
    const location = tabs && [...htmlElements(tabs)].find(node => node.tagName === 'span')
    const summary = [company, location, salary].map(node => node && htmlText(serialize(node))).filter(Boolean).join(' · ')
    if (!items.has(id)) items.set(id, { id, title, url: url.origin + url.pathname, ...(summary && { summary }) })
    if (items.size === 20) break
  }
  if (!items.size) throw new Error('Missing 51job hot opening rows')
  return [...items.values()]
}

function parseChineseTrendingModels(body: string): readonly ParsedFeedItem[] {
  const result: unknown = JSON.parse(body)
  if (!Array.isArray(result) || result.length > 20) throw new Error('Invalid Hugging Face Chinese model ranking')
  const ids = new Set<string>()
  let lastScore = Infinity
  return result.map((value, index): ParsedFeedItem => {
    const row = record(value)
    const id = text(row?.id)
    const score = row?.trendingScore
    if (!id || !modelId.test(id) || ids.has(id) || row?.private !== false
      || !Array.isArray(row.tags) || !row.tags.includes('chinese') || typeof score !== 'number'
      || !Number.isFinite(score) || score < 0 || score > lastScore) throw new Error('Invalid ranked Hugging Face Chinese model')
    ids.add(id)
    lastScore = score
    return { id, title: id, url: `${huggingFace}/${id}`, summary: `Hugging Face 中文模型趋势 · #${index + 1} · ${score}` }
  })
}

function parseAliyunLabel(body: string, url: URL): readonly ParsedFeedItem[] {
  const nodes = [...htmlElements(parse(body))]
  const canonical = nodes.find(node => node.tagName === 'link' && htmlAttribute(node, 'rel') === 'canonical')
  if (!canonical || htmlAttribute(canonical, 'href') !== url.href) throw new Error('Unexpected Aliyun label')
  const list = nodes.find(node => hasClass(node, 'tab-content-box'))
  if (!list) throw new Error('Invalid Aliyun label list')
  const expected = url.pathname.startsWith('/label/ask_') ? 'ask' : url.pathname.startsWith('/label/article_') ? 'article' : undefined
  const items = new Map<string, ParsedFeedItem>()
  for (const row of htmlElements(list)) {
    if (row.tagName !== 'a' || !hasClass(row, 'list-item-title')) continue
    const path = selectionPath(htmlAttribute(row, 'href') ?? '', aliyunOrigin)
    const match = aliyunSearchItem.exec(path ?? '')
    if (!match || (expected && match[1] !== expected)) continue
    const title = htmlText(serialize(row))
    if (!title) throw new Error('Invalid Aliyun label item')
    const id = `${match[1]}:${match[2]}`
    if (!items.has(id)) items.set(id, { id, title, url: `${aliyunOrigin}/${match[1]}/${match[2]}` })
    if (items.size === 30) break
  }
  if (!items.size) throw new Error('Aliyun label has no visible articles or questions')
  return [...items.values()]
}

function steamDiscussionUrl(app: string): URL {
  return new URL(`/app/${app}/discussions/0/`, steamCommunityOrigin)
}

function retainedSteamApp(item: FeedSearchHit['item']): string | undefined {
  const url = retainedUrl(item)
  if (url?.origin !== steamStoreOrigin || !steamAppId.test(item.id)) return undefined
  return /^\/app\/([1-9]\d{0,9})(?:\/[^/]+)?\/?$/.exec(url.pathname)?.[1] === item.id ? item.id : undefined
}

function retainedSteamThread(item: FeedSearchHit['item']): { app: string; thread: string } | undefined {
  const url = retainedUrl(item)
  const match = url?.origin === steamCommunityOrigin ? steamThreadPath.exec(url.pathname) : undefined
  const app = match?.[1]
  const thread = match?.[2]
  return app && thread && item.id === `discussion:${app}:${thread}` ? { app, thread } : undefined
}

function steamThreadTitle(node: DefaultTreeAdapterTypes.Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  if (defaultTreeAdapter.isElementNode(node) && hasClass(node, 'forum_topic_label')) return ''
  return 'childNodes' in node ? node.childNodes.map(steamThreadTitle).join('') : ''
}

function parseSteamDiscussions(body: string, url: URL): readonly ParsedFeedItem[] {
  const app = steamDiscussionHub.exec(url.pathname)?.[1]
  if (!app) throw new Error('Invalid Steam discussion hub')
  const elements = [...htmlElements(parse(body))]
  const selected = elements.some(element => element.tagName === 'option' && htmlAttribute(element, 'selected') !== undefined
    && htmlAttribute(element, 'value') === steamDiscussionUrl(app).href)
  const list = elements.find(element => hasClass(element, 'forum_topics'))
  if (!selected || !list) throw new Error('Invalid Steam discussion list')
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of htmlElements(list)) {
    if (!hasClass(entry, 'forum_topic')) continue
    const thread = htmlAttribute(entry, 'data-gidforumtopic')
    const card = [...htmlElements(entry)]
    const link = card.find(element => element.tagName === 'a' && hasClass(element, 'forum_topic_overlay'))
    const heading = card.find(element => hasClass(element, 'forum_topic_name'))
    const title = heading && text(steamThreadTitle(heading).replace(/\s+/g, ' '))
    if (!thread || !/^[1-9]\d{0,19}$/.test(thread) || !link || !title) throw new Error('Invalid Steam discussion row')
    const threadUrl = `${steamDiscussionUrl(app).href}${thread}/`
    if (htmlAttribute(link, 'href') !== threadUrl) throw new Error('Mismatched Steam discussion link')
    const id = `discussion:${app}:${thread}`
    if (!items.has(id)) items.set(id, { id, title, url: threadUrl })
  }
  return [...items.values()]
}

function retainedPackagistPage(item: FeedSearchHit['item']): URL | undefined {
  const url = retainedUrl(item)
  const path = `/packages/${item.id}`
  if (url?.origin !== packagistOrigin || !packagistPackage.test(item.id) || url.pathname !== path || url.search
    || url.hash) return undefined
  return new URL(path, packagistOrigin)
}

function retainedDatawhaleDiscussion(item: FeedSearchHit['item']): string | undefined {
  const url = retainedUrl(item)
  const id = url?.origin === datawhaleContributorOrigin ? /^\/discussions\/([1-9]\d{0,11})\/?$/.exec(url.pathname)?.[1] : undefined
  return id && !url?.search && !url?.hash && item.id === `discussion:${id}` ? id : undefined
}

function parseDatawhaleDiscussionSearch(body: string): readonly ParsedFeedItem[] {
  const list = record(JSON.parse(body))?.items
  if (!Array.isArray(list)) throw new Error('Invalid Datawhale discussions response')
  const items = new Map<string, ParsedFeedItem>()
  for (const raw of list) {
    const row = record(raw)
    if (row?.status !== 'published') continue
    const id = String(row.id)
    const title = text(row.title)
    if (!numericArticleId.test(id) || !title) throw new Error('Invalid Datawhale discussion result')
    const publishedAt = isoDate(row.created_at)
    const itemId = `discussion:${id}`
    if (!items.has(itemId)) items.set(itemId, {
      id: itemId, title, url: `${datawhaleContributorOrigin}/discussions/${id}`, ...(publishedAt && { publishedAt }),
    })
  }
  return [...items.values()]
}

function parseBossHotCompanies(body: string): readonly ParsedFeedItem[] {
  const section = [...htmlElements(parse(body))].find(element => hasClass(element, 'city-enterprise'))
  if (!section) throw new Error('Missing BOSS hot companies')
  const elements = [...htmlElements(section)]
  if (!elements.some(element => element.tagName === 'h4' && htmlAttribute(element, 'title') === '热门招聘企业')) {
    throw new Error('Invalid BOSS hot companies heading')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of elements) {
    if (entry.tagName !== 'a' || !hasClass(entry, 'company-item')) continue
    const brand = htmlAttribute(entry, 'data-brandid')
    const title = text(htmlAttribute(entry, 'title'))
    const path = htmlAttribute(entry, 'data-url')
    if (!brand || !bossCompanyId.test(brand) || !title || path !== `/gongsi/${brand}.html`) {
      throw new Error('Invalid BOSS hot company')
    }
    const summaryNode = [...htmlElements(entry)].find(element => hasClass(element, 'text'))
    const summary = summaryNode && htmlText(serialize(summaryNode))
    if (!items.has(brand)) items.set(brand, {
      id: `company:${brand}`, title, url: `${bossOrigin}${path}`, ...(summary && { summary }),
    })
  }
  if (!items.size) throw new Error('Missing BOSS hot company rows')
  return [...items.values()]
}

function nextData(html: string): Record<string, unknown> | undefined {
  const script = [...htmlElements(parse(html))].find(element =>
    element.tagName === 'script' && htmlAttribute(element, 'id') === '__NEXT_DATA__' && htmlAttribute(element, 'type') === 'application/json')
  const data = script?.childNodes.find(node => defaultTreeAdapter.isTextNode(node))?.value
  return data ? record(JSON.parse(data)) : undefined
}

function parseModelSearch(body: string, ranked = false): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const models = record(payload?.data)?.models
  if (payload?.success !== true || !Array.isArray(models) || (ranked && models.length > 20)) {
    throw new Error('Invalid ModelScope search response')
  }
  let previousDownloads = Infinity
  const rankedIds = new Set<string>()
  return models.flatMap((value, index): ParsedFeedItem[] => {
    const model = record(value)
    const id = text(model?.id)
    if (!id || !modelId.test(id)) throw new Error('Invalid ModelScope model identity')
    if (model?.private === true || model?.gated === true) return []
    const url = `${modelscopeOrigin}/models/${id}`
    let summary = text(model?.description)
    if (ranked) {
      const downloads = model?.downloads
      if (typeof downloads !== 'number' || !Number.isSafeInteger(downloads) || downloads < 0
        || downloads > previousDownloads || rankedIds.has(id)) throw new Error('Invalid ModelScope download ranking')
      previousDownloads = downloads
      rankedIds.add(id)
      summary = `#${index + 1} · ${downloads} downloads${summary ? ` · ${summary}` : ''}`
    }
    return [{ id: url, title: text(model?.display_name) ?? id, url, ...(summary && { summary }) }]
  })
}

function parseTencentArticles(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!Array.isArray(payload?.list)) throw new Error('Invalid Tencent Cloud article response')
  return payload.list.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    const id = String(article?.articleId)
    const title = text(article?.title)
    if (!numericArticleId.test(id) || !title) throw new Error('Invalid Tencent Cloud article identity')
    if (article?.status !== 2) return []
    const publishedAt = tencentPublishedAt(article.createTime)
    const summary = text(article.summary)
    return [{ id, title, url: `${legacyTencentOrigin}/developer/article/${id}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function tencentPublishedAt(seconds: unknown): string | undefined {
  return typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8.64e12
    ? new Date(seconds * 1_000).toISOString() : undefined
}

function parseTencentColumnHotArticles(body: string): readonly ParsedFeedItem[] {
  const state = /<script(?:\s[^>]*)?>\s*window\.\$render\((\{[\s\S]*?\})\);\s*<\/script>/.exec(body)?.[1]
  const page = state && record(JSON.parse(state))
  const columns = page && record(page.columnData)?.list
  if (!page || record(page.route)?.pathname !== '/developer/columns' || !Array.isArray(columns)) {
    throw new Error('Invalid Tencent Cloud column hot articles')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const raw of columns) {
    const column = record(raw)
    if (!text(column?.name) || !Array.isArray(column?.hotArticles)) throw new Error('Invalid Tencent Cloud column ranking')
    for (const rawArticle of column.hotArticles) {
      const article = record(rawArticle)
      if (article?.status !== 2) continue
      const id = String(article.articleId)
      const articleTitle = text(article.title)
      if (!numericArticleId.test(id) || !articleTitle) throw new Error('Invalid Tencent Cloud hot article')
      const publishedAt = tencentPublishedAt(article.createTime)
      if (!items.has(id)) items.set(id, {
        id, title: articleTitle, url: `${tencentOrigin}/article/${id}`, ...(publishedAt && { publishedAt }),
      })
    }
  }
  if (!items.size) throw new Error('Missing Tencent Cloud column hot articles')
  return [...items.values()]
}

function parseBaiduSearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const result = record(payload?.page)?.result
  if (payload?.success !== true || !Array.isArray(result)) throw new Error('Invalid Baidu AI Cloud search response')
  return result.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    if (article?.status !== 'PUBLISHED') return []
    const id = String(article.id)
    const title = htmlText(text(article.title))
    if (!numericArticleId.test(id) || !title) throw new Error('Invalid Baidu AI Cloud article identity')
    const summary = htmlText(text(article.introduction))
    const publishedAt = isoDate(article.createdAt)
    return [{
      id, title, url: `${baiduDeveloperOrigin}/article/detail.html?id=${id}`,
      ...(publishedAt && { publishedAt }), ...(summary && { summary }),
    }]
  })
}

function parseAliyunSearch(body: string): readonly ParsedFeedItem[] {
  const response = record(JSON.parse(body))
  const data = record(response?.data)
  if (response?.success !== true || data?.success !== true || !Array.isArray(data.info)) throw new Error('Invalid Aliyun developer search response')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of data.info) {
    const row = record(value)
    if (row?.bizType !== 'community' || (row.subBizType !== '文章' && row.subBizType !== '问答')) continue
    const url = typeof row.url === 'string' ? URL.parse(row.url) : null
    const match = url?.origin === aliyunOrigin && !url.username && !url.password ? aliyunSearchItem.exec(url.pathname) : null
    const title = htmlText(text(row.title))
    if (!match || !title) throw new Error('Invalid Aliyun developer search item')
    const [, kind, resource] = match
    const id = `${kind}:${resource}`
    const summary = htmlText(text(row.description) ?? text(row.content))
    if (!items.has(id)) items.set(id, { id, title, url: `${aliyunOrigin}/${kind}/${resource}`, ...(summary && { summary }) })
  }
  return [...items.values()]
}

/** Keyword search for public models and developer articles. */
export const wave4D04SearchRoutes: readonly NativeFeedSearchRoute[] = [openXLabDatasetSearch, {
  sourceName: '魔搭ModelScope', flow: 'F5',
  resolve(query) {
    const url = new URL('/openapi/v1/models', modelscopeOrigin)
    url.search = new URLSearchParams({ search: query, page_size: '20' }).toString()
    return url
  },
  parse: body => parseModelSearch(body),
}, {
  sourceName: '魔搭ModelScope', flow: 'F4',
  resolve(query) {
    const url = new URL('/openapi/v1/models', modelscopeOrigin)
    url.search = new URLSearchParams({ sort: 'downloads', page_size: '20', search: query }).toString()
    return url
  },
  parse: body => parseModelSearch(body, true),
}, {
  sourceName: '腾讯云开发者社区', flow: 'F5',
  resolve: () => new URL('/api/search/entry', tencentOrigin),
  postJson: keyword => JSON.stringify({ type: 'article', format: 1, keyword, page: 1, pagesize: 20 }),
  parse: parseTencentArticles,
}, {
  sourceName: '百度智能云社区', flow: 'F5',
  resolve(keyword) {
    const url = new URL('/api/bce_developer/search/article', baiduDeveloperOrigin)
    url.search = new URLSearchParams({ keyword, pageNo: '1', pageSize: '20' }).toString()
    return url
  },
  parse: parseBaiduSearch,
}, {
  sourceName: '阿里云开发者社区', flow: 'F5',
  resolve(queryWord) {
    const url = new URL('/abs/search/doSearch', aliyunSearchOrigin)
    url.search = new URLSearchParams({ queryWord, limit: '10', pageNo: '1', from: 'pc', loc: '2024SPAllResult', bizType: 'community' }).toString()
    return url
  },
  parse: parseAliyunSearch,
}, {
  sourceName: 'Datawhale社区', flow: 'F3', accept: 'application/json',
  resolve(query) {
    const url = new URL('/api/v1/discussions', datawhaleContributorOrigin)
    url.search = new URLSearchParams({ page: '1', page_size: '20', search: query }).toString()
    return url
  },
  parse: parseDatawhaleDiscussionSearch,
}]

/** Full provider documents checked against the retained item identity. */
export const wave4D04DetailRoutes: readonly NativeFeedDetailRoute[] = [ctoBlogDetail, openXLabDatasetDetail, {
  sourceName: '魔搭ModelScope',
  resolve(item) {
    const id = retainedModel(item)
    return id ? new URL(`/openapi/v1/models/${id}`, modelscopeOrigin) : undefined
  },
  parse(body, item) {
    const payload = record(JSON.parse(body))
    const model = record(payload?.data)
    const id = retainedModel(item)
    if (!id || payload?.success !== true || model?.id !== id || model.private === true || model.gated === true) return undefined
    const readme = text(model.readme)
    return readme ? { text: readme, format: 'text' } : undefined
  },
}, {
  sourceName: '腾讯云开发者社区',
  resolve: item => retainedTencentArticle(item) ? new URL('/api/article/detail', tencentOrigin) : undefined,
  postJson(item) {
    const id = retainedTencentArticle(item)
    return id ? JSON.stringify({ articleId: Number(id) }) : undefined
  },
  parse(body, item) {
    const article = record(record(JSON.parse(body))?.articleInfo)
    const id = retainedTencentArticle(item)
    if (!id || String(article?.articleId) !== id || article?.status !== 2) return undefined
    const plain = text(article.plain)
    return plain ? { text: plain, format: 'text' } : undefined
  },
}, {
  sourceName: '华为云开发者联盟', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const id = retainedHuaweiBlog(item)
    return id ? new URL(`/blogs/${id}`, huaweiBlogOrigin) : undefined
  },
  parse(body, item) {
    const id = retainedHuaweiBlog(item)
    if (!id) return undefined
    const elements = [...htmlElements(parse(body))]
    if (!elements.some(element => element.tagName === 'link' && htmlAttribute(element, 'rel') === 'canonical'
      && htmlAttribute(element, 'href') === `${huaweiBlogOrigin}/blogs/${id}`)) return undefined
    const content = elements.find(element => element.tagName === 'div' && htmlAttribute(element, 'id') === 'blogContent')
    const html = content && text(serialize(content))
    return html ? { text: html, format: 'html' } : undefined
  },
}, {
  sourceName: '阿里云开发者社区', userAgent: DEFAULT_USER_AGENT,
  resolve: item => retainedAliyunItem(item)?.url,
  desktopFallbackOnMissingBody(body, item) {
    const target = retainedAliyunItem(item)
    return target?.kind === 'article' && aliyunDetailElements(body, target.url)?.some(node =>
      htmlAttribute(node, 'id') === 'lark-content' && hasClass(node, 'article-inner')) === true
  },
  parse(body, item) {
    const target = retainedAliyunItem(item)
    if (!target) return undefined
    const elements = aliyunDetailElements(body, target.url)
    if (!elements) return undefined
    const answer = target.answer && elements.find(node => hasClass(node, 'answer-item') && htmlAttribute(node, 'data-id') === target.answer)
    const content = target.answer
      ? answer && [...htmlElements(answer)].find(node => hasClass(node, 'respond-content'))
      : elements.find(node => hasClass(node, target.kind === 'article' ? 'article-inner' : 'question-description') && hasClass(node, 'markdown-body'))
    const html = content && text(serialize(content))
    return html ? { text: html, format: 'html' } : undefined
  },
}, {
  sourceName: '百度智能云社区', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const target = retainedBaiduItem(item)
    return target ? new URL(`/${target.kind}/detail.html?id=${target.id}`, baiduDeveloperOrigin) : undefined
  },
  parse(body, item) {
    const target = retainedBaiduItem(item)
    const data = nextData(body)
    if (!target || data?.page !== `/${target.kind}/detail` || record(data.query)?.id !== target.id) return undefined
    const props = record(record(data.props)?.pageProps)
    const detail = record(target.kind === 'article' ? props?.defaultArticleDetail : props?.detailOrigin)
    if (String(detail?.id) !== target.id || detail?.status !== 'PUBLISHED') return undefined
    const html = text(detail.htmlContent)
    const markdown = text(detail.mdContent)
    if (html) return { text: html, format: 'html' }
    return markdown ? { text: markdown, format: 'text' } : undefined
  },
}, {
  sourceName: '深度之眼', userAgent: DEFAULT_USER_AGENT,
  resolve: item => retainedDeepShare(item)?.url,
  parse(body, item) {
    const target = retainedDeepShare(item)
    if (!target) return undefined
    const elements = [...htmlElements(parse(body))]
    const canonical = elements.find(element => element.tagName === 'link' && htmlAttribute(element, 'rel') === 'canonical')
    const page = elements.find(element => element.tagName === 'body')
    if (!canonical || htmlAttribute(canonical, 'href') !== target.url.href || !page
      || htmlAttribute(page, 'data-page-type') !== target.kind || htmlAttribute(page, 'data-page-id') !== item.id) return undefined
    const main = elements.find(element => element.tagName === 'main' && htmlAttribute(element, 'id') === 'main')
    const article = main && [...htmlElements(main)].find(element => element.tagName === 'article' && hasClass(element, 'prose'))
    const content = article && text(serialize(article))
    return content ? { text: content, format: 'html' } : undefined
  },
}, {
  sourceName: 'Datawhale社区', accept: 'application/json',
  resolve(item) {
    const id = retainedDatawhaleDiscussion(item)
    return id ? new URL(`/api/v1/discussions/${id}`, datawhaleContributorOrigin) : undefined
  },
  parse(body, item) {
    const discussion = record(JSON.parse(body))
    if (discussion?.status !== 'published' || String(discussion.id) !== retainedDatawhaleDiscussion(item)) return undefined
    const content = text(discussion.content)
    return content ? { text: content, format: 'text' } : undefined
  },
}, {
  sourceName: 'Packagist', userAgent: DEFAULT_USER_AGENT, accept: 'text/html',
  resolve: retainedPackagistPage,
  parse(body, item) {
    const target = retainedPackagistPage(item)
    if (!target) return undefined
    const elements = [...htmlElements(parse(body))]
    const canonical = elements.find(element => element.tagName === 'link' && htmlAttribute(element, 'rel') === 'canonical')
    if (!canonical || htmlAttribute(canonical, 'href') !== target.href) return undefined
    const readme = elements.find(element => hasClass(element, 'readme') && hasClass(element, 'markdown-body'))
    const content = readme && text(serialize(readme))
    return content ? { text: content, format: 'html' } : undefined
  },
}, {
  sourceName: 'Steam', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const app = retainedSteamApp(item)
    if (app) return new URL(`/api/appdetails?appids=${app}&l=en&cc=us`, steamStoreOrigin)
    const discussion = retainedSteamThread(item)
    return discussion ? new URL(`${discussion.thread}/?l=english`, steamDiscussionUrl(discussion.app)) : undefined
  },
  parse(body, item) {
    const app = retainedSteamApp(item)
    if (app) {
      const entry = record(record(JSON.parse(body))?.[app])
      const game = record(entry?.data)
      if (entry?.success !== true || String(game?.steam_appid) !== app) return undefined
      const content = text(game?.detailed_description)
      return content ? { text: content, format: 'html' } : undefined
    }
    const discussion = retainedSteamThread(item)
    if (!discussion) return undefined
    const elements = [...htmlElements(parse(body))]
    const hub = elements.find(element => htmlAttribute(element, 'id') === 'AppHubContent')
    if (!hub || htmlAttribute(hub, 'data-miniprofile-appid') !== discussion.app) return undefined
    const original = [...htmlElements(hub)].find(element => hasClass(element, 'forum_op')
      && htmlAttribute(element, 'id') === `forum_op_${discussion.thread}`)
    const post = original && [...htmlElements(original)].find(element => hasClass(element, 'content')
      && htmlAttribute(element, 'id') === `forum_op_content_${discussion.thread}`)
    const content = post && text(serialize(post))
    return content ? { text: content, format: 'html' } : undefined
  },
}]

/** Public rankings and provider-curated popular entries in displayed order. */
export const wave4D04Routes: readonly FeedRoute[] = [
  {
    sourceName: '魔搭ModelScope', flow: 'F4', url: `${modelscopeOrigin}/openapi/v1/models?sort=downloads&page_size=20`,
    parse(body) {
      const items = parseModelSearch(body, true)
      if (items.length === 0) throw new Error('Empty ModelScope download ranking')
      return items
    },
  },
  { sourceName: '阿里云开发者社区', flow: 'F4', url: `${aliyunOrigin}/ask/`, userAgent: DEFAULT_USER_AGENT, parse: parseAliyunHot },
  { sourceName: 'Boss直聘', flow: 'F4', url: `${bossMobileOrigin}/`, userAgent: DEFAULT_USER_AGENT, parse: parseBossHotCompanies },
  { sourceName: '腾讯云开发者社区', flow: 'F4', url: `${tencentOrigin}/columns`, userAgent: DEFAULT_USER_AGENT, parse: parseTencentColumnHotArticles },
  { sourceName: '前程无忧51job', flow: 'F4', url: `${jobs51Mobile}/`, userAgent: DEFAULT_USER_AGENT, parse: parse51jobHotOpenings },
  { sourceName: '招聘职位变动', flow: 'F4', url: `${jobs51Mobile}/`, userAgent: DEFAULT_USER_AGENT, parse: parse51jobHotOpenings },
  { sourceName: 'HuggingFace中文社区', flow: 'F4', url: chineseTrendingModels, userAgent: DEFAULT_USER_AGENT, parse: parseChineseTrendingModels },
]

const giteeDiscussionInput: FeedInputAdapter = {
  input: 'repository', flows: ['F3'], format: 'json', fixedOrigin: giteeOrigin, maxRequests: 1,
  resolve(input, flow) {
    if (flow !== 'F3') return undefined
    const repository = repoPath.exec(selectionPath(input, giteeOrigin) ?? '')?.[1]
    // The API exposes a bounded recent event window. The page parameter repeats its first page.
    return repository ? new URL(`/api/v5/repos/${repository}/events?limit=100`, giteeOrigin) : undefined
  },
  readFixed: readGiteeDiscussions,
}

/** Flow-scoped input adapters. The other flows keep their existing adapters. */
export const wave4D04Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Maven Central', mavenReleaseInput],
  ['Gitee', giteeDiscussionInput],
  ['Gitee国际与中国', giteeDiscussionInput],
  ['CSDN博客', {
    input: 'channel', flows: ['F3'], format: 'xml', fixedOrigin: csdnOrigin, maxRequests: 1,
    resolve(input, flow) {
      if (flow !== 'F3') return undefined
      const path = selectionPath(input, csdnOrigin)
      const slug = path?.startsWith('/nav/') ? path.slice('/nav/'.length).replace(/\/$/, '') : path
      return slug && slug.length <= 48 && csdnChannel.test(slug) ? new URL(`/nav/${slug}`, csdnOrigin) : undefined
    },
    readFixed: async (url, fetcher) => parseCsdnChannel(await readHtml(url, fetcher, 'CSDN channel'), url),
  }],
  ['阿里云开发者社区', {
    input: 'account', inputByFlow: { F3: 'community' }, flows: ['F3', 'F5'], format: 'xml', fixedOrigin: aliyunOrigin, maxRequests: 2,
    resolve(input, flow) {
      const path = selectionPath(input, aliyunOrigin)
      if (flow === 'F3') {
        const label = aliyunLabelPath.exec(path ?? '')?.[1]
        return label ? new URL(`/label/${label}`, aliyunOrigin) : aliyunLegacyGroup?.resolve(input, flow)
      }
      if (flow !== 'F5') return undefined
      const id = path && aliyunProfile.test(path) ? path : aliyunProfilePath.exec(path ?? '')?.[1]
      return id ? new URL(`/profile/${id}`, aliyunOrigin) : undefined
    },
    async readFixed(url, fetcher) {
      if (aliyunProfilePath.test(url.pathname)) return readAliyunAuthor(url, fetcher)
      const body = await readHtml(url, fetcher, 'Aliyun community')
      if (aliyunLabelPath.test(url.pathname)) return parseAliyunLabel(body, url)
      if (!aliyunLegacyGroup?.parse) throw new Error('Missing Aliyun group reader')
      return aliyunLegacyGroup.parse(body)
    },
  }],
  ['Steam', {
    input: 'channel', flows: ['F3'], format: 'xml', fixedOrigin: steamCommunityOrigin, maxRequests: 1,
    resolve(input, flow) {
      if (flow !== 'F3') return undefined
      const path = selectionPath(input, steamCommunityOrigin)
      const app = path && steamAppId.test(path) ? path : steamDiscussionHub.exec(path ?? '')?.[1]
      if (!app) return undefined
      const url = steamDiscussionUrl(app)
      url.searchParams.set('l', 'english')
      return url
    },
    readFixed: async (url, fetcher) => parseSteamDiscussions(await readHtml(url, fetcher, 'Steam discussions'), url),
  }],
])

/** Separate Steam selector for public wishlist and profile activity. */
export const wave4D04WishlistInputs = new Map([['Steam', steamPublicWishlist]])
