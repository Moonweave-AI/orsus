/** Site-specific article, account collection and search readers for group d02. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { browserFetch, numericId, publicOperation, responseJson, text, type D02Item } from './d02-remote.ts'

const SF = 'https://segmentfault.com'
const CNBLOGS = 'https://www.cnblogs.com'
const CNBLOGS_ACCOUNT = 'https://account.cnblogs.com'
const CNBLOGS_PROFILE = 'https://home.cnblogs.com'
const CNBLOGS_SEARCH = 'https://zzkx.cnblogs.com'
const GUOKR = 'https://www.guokr.com'
const GUOKR_APP = 'https://guokrapp.guokr.com'
const GUOKR_SEARCH = 'https://search.guokr.com'
const GUOKR_INDEX = 'guokr-app-articles-news'
const GUOKR_SEARCH_PAGES = 2
const GUOKR_SEARCH_PAGE_SIZE = 10
const GUOKR_GROUP_ID = /^[1-9]\d{0,9}$/
const SMZDM = 'https://post.smzdm.com'
const SMZDM_USER = 'https://zhiyou.smzdm.com'
const SF_CONTENT = /^\/(a|q)\/([1-9]\d{14,18})\/?$/
const SF_PROFILE = /^\/u\/([a-z\d_-]{1,100})\/?$/i
const BLOG_ARTICLE = /^\/[a-z\d][a-z\d_-]{0,63}\/(?:p|articles)\/([1-9]\d{0,14})(?:\.html|\/[a-z\d_-]{1,128})?\/?$/i
const SMZDM_POST = /^\/(?:talk\/)?p\/([a-z0-9]{8})\/$/

interface Row {
  id: string
  title: string
  url: string
  summary?: string
  content?: string
  publishedAt?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function plain(value: unknown): string {
  return typeof value === 'string' ? value.replace(/<[^>]+>/g, '').replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&nbsp;', ' ').replace(/\s+/g, ' ').trim() : ''
}

function urlAt(raw: unknown, origin: string): URL | undefined {
  const url = typeof raw === 'string' && raw.length <= 2048 ? URL.parse(raw, origin) : undefined
  return url?.origin === origin && !url.username && !url.password ? url : undefined
}

async function html(fetcher: typeof fetch, url: URL): Promise<string> {
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`Forum returned HTTP ${response.status}`)
  return response.text()
}

function nextData(body: string, path: string, account = false): Record<string, unknown> {
  const source = /<script\b[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(body)?.[1]
  const data = source ? record(JSON.parse(source)) : undefined
  if (account && data?.page === '/Sign/Login') throw new FeedAuthRequiredError()
  if (data?.page !== path) throw new Error('Invalid SegmentFault page')
  return data
}

function state(data: Record<string, unknown>): Record<string, unknown> | undefined {
  return record(record(record(data.props)?.pageProps)?.initialState)
}

function timestamp(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 9_999_999_999
    ? new Date(value * 1000).toISOString() : undefined
}

function segmentFaultEntry(value: unknown, kind: 'a' | 'q'): Row {
  const entry = record(value)
  const url = urlAt(entry?.url, SF)
  const match = url && SF_CONTENT.exec(url.pathname)
  const title = plain(entry?.title)
  if (!url || !match?.[2] || match[1] !== kind || !title
    || (entry?.id !== undefined && numericId(entry.id) !== match[2])) throw new Error('Invalid SegmentFault entry')
  const publishedAt = timestamp(entry?.created)
  const summary = plain(entry?.excerpt)
  return { id: match[2], title, url: `${SF}/${kind}/${match[2]}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

async function segmentFaultPage(fetcher: typeof fetch, target: URL, page: string): Promise<Record<string, unknown>> {
  const response = await fetcher(target, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`SegmentFault returned HTTP ${response.status}`)
  return nextData(await response.text(), page, true)
}

function segmentFaultAccount(initial: Record<string, unknown> | undefined): string {
  const account = record(record(initial?.global)?.sessionUser)
  const id = numericId(record(account?.user)?.id)
  if (!id) throw new FeedAuthRequiredError()
  return id
}

async function verifySegmentFaultActor(fetcher: typeof fetch): Promise<string> {
  const data = await segmentFaultPage(fetcher, new URL('/blogs/subscribed', SF), '/Blogs')
  return segmentFaultAccount(state(data))
}

const SF_AUTH = { url: SF, names: ['PHPSESSID'], verifyActor: verifySegmentFaultActor }

async function readSegmentFaultFollowing(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const data = await segmentFaultPage(browserFetch(context), new URL('/blogs/subscribed', SF), '/Blogs')
  const initial = state(data)
  segmentFaultAccount(initial)
  const query = record(data.query)
  const blogs = record(initial?.blogs)
  const articles = record(blogs?.articles)
  if (query?.section !== 'blogs' || query.type !== 'subscribed' || blogs?.currentTab !== 'subscribed'
    || !Array.isArray(articles?.rows) || articles.page !== 1 || articles.error !== false || articles.loading !== false) {
    throw new Error('SegmentFault subscribed article list unavailable')
  }
  const items = new Map<string, Row>()
  for (const entry of articles.rows) {
    const item = segmentFaultEntry(entry, 'a')
    if (!items.has(item.id)) items.set(item.id, item)
  }
  return [...items.values()]
}

async function readSegmentFaultAuthor(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const resource = typeof context.args.resource === 'string' ? context.args.resource.trim() : ''
  const profile = resource.startsWith('https://') ? urlAt(resource, SF) : urlAt(`/u/${resource.replace(/^@/, '')}`, SF)
  const slug = profile && !profile.search && !profile.hash ? SF_PROFILE.exec(profile.pathname)?.[1] : undefined
  if (!slug) throw new Error('Invalid SegmentFault author')
  const fetcher = browserFetch(context)
  const items = new Map<string, Row>()
  let account: string | undefined
  let publisher: string | undefined
  for (const [tab, kind] of [['articles', 'a'], ['questions', 'q']] as const) {
    const data = await segmentFaultPage(fetcher, new URL(`/u/${slug}/${tab}`, SF), '/Personal')
    const initial = state(data)
    const currentAccount = segmentFaultAccount(initial)
    if (account !== undefined && account !== currentAccount) throw new Error('SegmentFault account changed while reading')
    account = currentAccount
    const query = record(data.query)
    const personal = record(initial?.personal)
    const author = record(personal?.personalInfo)
    const authorId = numericId(author?.id)
    const list = record(record(personal?.listInfo)?.[tab])
    if (query?.slug !== slug || query.tabName !== tab || personal?.realTabName !== tab
      || !authorId || !Array.isArray(list?.rows)) throw new Error('SegmentFault authored list unavailable')
    if (publisher !== undefined && publisher !== authorId) throw new Error('SegmentFault author changed while reading')
    publisher = authorId
    for (const entry of list.rows) {
      const row = record(entry)
      if (typeof row?.status_string !== 'string') throw new Error('Invalid SegmentFault authored entry')
      if (row.status_string !== 'available') continue
      const owner = record(row.user)
      if (owner && numericId(owner.id) !== authorId) throw new Error('SegmentFault entry author mismatch')
      const item = segmentFaultEntry(entry, kind)
      if (!items.has(item.id)) items.set(item.id, item)
    }
  }
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

async function readSegmentFaultSearch(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const query = typeof context.args.resource === 'string' ? context.args.resource.trim() : ''
  if (!query || query.length > 200) throw new Error('Invalid SegmentFault search query')
  const url = new URL('/search', SF)
  url.searchParams.set('q', query)
  const data = nextData(await html(context.fetch, url), '/Search')
  const result = record(record(state(data)?.search)?.result)
  if (result?.q !== query || result.page !== 1 || !Array.isArray(result.rows)) {
    throw new Error('Invalid SegmentFault search result')
  }
  const items = new Map<string, Row>()
  for (const value of result.rows) {
    const row = record(value)
    if (row?.type !== 'article' && row?.type !== 'question') continue
    const article = record(row.contents)
    const link = urlAt(article?.url, SF)
    const target = link && SF_CONTENT.exec(link.pathname)
    const title = plain(article?.title)
    const key = target?.[2]
    if (!link || !key || !title || (row.type === 'article' ? target[1] !== 'a' : target[1] !== 'q')) continue
    const publishedAt = timestamp(article?.created)
    const summary = plain(article?.excerpt)
    if (!items.has(key)) items.set(key, {
      id: key, title, url: `${SF}${link.pathname}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }),
    })
  }
  return [...items.values()]
}

async function readSegmentFaultDetail(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const selection = urlAt(context.args.resource, SF)
  const target = selection && SF_CONTENT.exec(selection.pathname)
  if (!target?.[2]) throw new Error('SegmentFault item URL is unavailable')
  const key = target[2]
  const question = target[1] === 'q'
  const url = new URL(`/${question ? 'q' : 'a'}/${key}`, SF)
  const body = await html(question ? browserFetch(context) : context.fetch, url)
  const initial = state(nextData(body, question ? '/Questions/Detail' : '/Blogs/Detail'))
  const entries = question ? record(record(initial?.question)?.questionDetail) : record(record(initial?.articleDetail)?.artDetail)
  const entry = record(record(entries?.[key])?.[question ? 'question' : 'article'])
  const title = plain(entry?.title)
  const article = /<article\b([^>]*)>([\s\S]*?)<\/article>/g
  let content: string | undefined
  for (const match of body.matchAll(article)) {
    const attributes = match[1] ?? ''
    if (!/\bclass="[^"]*\barticle-content\b[^"]*"/.test(attributes)) continue
    if (question && /\bid="([^"]+)"/.exec(attributes)?.[1] !== key) continue
    content = match[2]?.trim()
    break
  }
  if (String(entry?.id) !== key || entry?.status_key !== 'available' || !title || !content) {
    throw new Error('SegmentFault item body is unavailable')
  }
  const publishedAt = timestamp(entry.created)
  return [{ id: key, title, url: url.href, content, ...(publishedAt && { publishedAt }) }]
}

async function readCnblogsDetail(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const url = urlAt(context.args.resource, CNBLOGS)
  const key = url && BLOG_ARTICLE.exec(url.pathname)?.[1]
  if (!url || !key) throw new Error('Invalid CNBlogs article URL')
  url.search = ''
  url.hash = ''
  const body = await html(context.fetch, url)
  const returned = /\bvar cb_entryId\s*=\s*(\d+)\b/.exec(body)?.[1]
  const title = plain(/<a\b[^>]*id="cb_post_title_url"[^>]*>([\s\S]*?)<\/a>/.exec(body)?.[1])
  const content = /<div\b[^>]*id="cnblogs_post_body"[^>]*>([\s\S]*?)<\/div>\s*<div class="clear"><\/div>\s*<div id="blog_post_info_block"/
    .exec(body)?.[1]?.trim()
  if (returned !== key || !title || !content) throw new Error('CNBlogs article body is unavailable')
  return [{ id: key, title, url: url.href, content }]
}

async function readCnblogsSearch(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const query = text(context.args.resource)
  if (!query || query.length > 200 || !context.page) throw new Error('CNBlogs search input or browser is unavailable')
  const target = new URL('/s/blogpost', CNBLOGS_SEARCH)
  target.searchParams.set('Keywords', query)
  const page = context.page
  await page.goto(target.href)
  const result = await page.evaluate(() => {
    const container = document.querySelector('#searchResult')
    const value = container?.textContent ?? ''
    return {
      url: location.href,
      blocked: Boolean(container?.querySelector('#captcha-button')) || /请完成人机验证|拖动滑块完成拼图/.test(value),
      empty: /没有找到相关|找不到和您查询的|没有搜索到/.test(value),
      hits: Array.from(container?.querySelectorAll('.searchItem') ?? []).map((item) => {
        const link = item.querySelector<HTMLAnchorElement>('.searchItemTitle a')
        return {
          url: link?.href, title: link?.textContent.trim(),
          summary: item.querySelector('.searchCon')?.textContent.trim(),
        }
      }),
    }
  })
  const current = urlAt(result.url, CNBLOGS_SEARCH)
  if (current?.pathname !== target.pathname || current.searchParams.get('Keywords') !== query || result.blocked) {
    throw new Error('CNBlogs native search verification required or results unavailable')
  }
  const items = new Map<string, Row>()
  for (const hit of result.hits) {
    const url = urlAt(hit.url, CNBLOGS)
    const id = url && BLOG_ARTICLE.exec(url.pathname)?.[1]
    if (!url || !id || !hit.title || items.has(id)) continue
    items.set(id, { id, title: hit.title, url: `${CNBLOGS}${url.pathname}`, ...(hit.summary && { summary: hit.summary }) })
  }
  if (items.size === 0 && !result.empty) throw new Error('CNBlogs native search results are unavailable')
  return [...items.values()]
}

async function cnblogsActor(fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(new URL('/user/userinfo', CNBLOGS_ACCOUNT), { headers: { accept: 'application/json' } })
  if (response.status === 204 || response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`CNBlogs account service returned HTTP ${response.status}`)
  const data = record(await response.json())
  const link = urlAt(data?.homeLink, CNBLOGS_PROFILE)
  const id = link && /^\/u\/([a-z\d][a-z\d_-]{0,63})\/?$/i.exec(link.pathname)?.[1]
  if (!id) throw new Error('CNBlogs account identity is unavailable')
  return id
}

async function readCnblogsFollowing(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const page = context.page
  if (!page) throw new Error('CNBlogs browser session is unavailable')
  const fetcher = browserFetch(context)
  const actor = await cnblogsActor(fetcher)
  let selected = new URL('/following', CNBLOGS)
  const items = new Map<string, Row>()
  for (let index = 1; index <= 3; index++) {
    await page.goto(selected.href)
    const data = await page.evaluate(() => {
      const list = document.querySelector('#post_list')
      const nav = document.querySelector('#sidenav_following')
      const heading = document.querySelector('#post_list_title, h1')?.textContent.trim() ?? ''
      const following = Boolean(nav?.matches('.active, .current, .selected') || nav?.querySelector('a[aria-current="page"]'))
        || /我关注的(?:博客|博主|随笔)|关注的博文|关注动态/.test(heading)
      const rows = Array.from(list?.querySelectorAll('article.post-item[data-post-id]') ?? []).flatMap((article) => {
        const link = article.querySelector<HTMLAnchorElement>('a.post-item-title')
        const title = link?.textContent.trim()
        const id = article.getAttribute('data-post-id')
        return link && title && id ? [{ id, url: link.href, title }] : []
      })
      return {
        url: location.href, following, rows,
        empty: /还没有关注|暂无关注博文|没有找到博文|暂无随笔/.test(list?.textContent ?? ''),
        next: Array.from(document.querySelectorAll<HTMLAnchorElement>('#pager_bottom a[href]'))
          .find(link => /^(>|下一页)$/.test(link.textContent.trim()))?.href,
      }
    })
    const login = urlAt(data.url, CNBLOGS_ACCOUNT)
    if (login?.pathname === '/signin') throw new FeedAuthRequiredError()
    const landed = urlAt(data.url, CNBLOGS)
    if (!landed || landed.pathname !== selected.pathname || landed.search !== selected.search || !data.following) {
      throw new Error('CNBlogs followed post list unavailable')
    }
    if (!data.rows.length && !data.empty) throw new Error('Unrecognized empty CNBlogs followed list')
    for (const row of data.rows) {
      const link = urlAt(row.url, CNBLOGS)
      if (!link || BLOG_ARTICLE.exec(link.pathname)?.[1] !== row.id) throw new Error('Invalid CNBlogs followed post')
      if (!items.has(row.id)) items.set(row.id, { id: row.id, title: row.title, url: `${CNBLOGS}${link.pathname}` })
    }
    if (!data.next || index === 3) break
    const next = urlAt(data.next, CNBLOGS)
    if (!next || next.hash
      || !(next.pathname === `/following/page/${index + 1}` && !next.search
        || next.pathname === '/following' && next.search === `?page=${index + 1}`)) {
      throw new Error('Invalid CNBlogs followed page')
    }
    selected = next
  }
  if (await cnblogsActor(fetcher) !== actor) throw new Error('CNBlogs account changed while reading')
  return [...items.values()]
}

async function readGuokrArticle(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const url = urlAt(context.args.resource, GUOKR)
  const key = url && /^\/article\/([1-9]\d{0,14})\/?$/.exec(url.pathname)?.[1]
  if (!key) throw new Error('Invalid Guokr article URL')
  const target = new URL(`/article/${key}/`, GUOKR)
  const body = await html(context.fetch, target)
  const source = /window\.INITIAL_STORE\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/.exec(body)?.[1]
  const initial = source ? record(JSON.parse(source)) : undefined
  const article = record(record(initial?.articleStore)?.article)
  const title = plain(article?.title)
  const content = typeof article?.content === 'string' ? article.content.trim() : ''
  if (String(article?.id) !== key || !title || !content) throw new Error('Guokr article body is unavailable')
  const publishedAt = typeof article?.date_published === 'string' ? article.date_published : undefined
  return [{ id: key, title, url: target.href, content, ...(publishedAt && { publishedAt }) }]
}

function guokrActivityPath(id: string, type: unknown): string | undefined {
  if (type === 'topic') return `/activity/topic/${id}`
  if (type === 'voting') return `/activity/${id}`
  return undefined
}

async function readGuokrGroupHot({ args, fetch }: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const group = args.group
  if (typeof group !== 'string' || !GUOKR_GROUP_ID.test(group)) throw new Error('Select a Guokr app group ID')
  const groups = await responseJson(fetch, new URL('/apis/groups', GUOKR_APP))
  if (!Array.isArray(groups)) throw new Error('Invalid Guokr app group list')
  const selected = groups.map(value => record(value)).find(value => numericId(value?.id) === group && value?.status === 'show')
  const name = text(selected?.name)
  if (!name) throw new Error('Guokr app group is unavailable')
  const hot = await responseJson(fetch, new URL(`/apis/hot_activities?group_id=${group}`, GUOKR_APP))
  if (!Array.isArray(hot)) throw new Error('Invalid Guokr hot activities')
  const seen = new Set<string>()
  return hot.map((value, index) => {
    const activity = record(value)
    const id = numericId(activity?.id)
    const path = id && guokrActivityPath(id, activity?.activity_type)
    const title = text(activity?.name)
    const participants = activity?.participant_count
    if (!id || !path || !title || seen.has(id) || typeof participants !== 'number'
      || !Number.isSafeInteger(participants) || participants < 0) throw new Error('Invalid Guokr hot activity')
    seen.add(id)
    return { id: `activity:${id}`, title, url: `${GUOKR_APP}${path}`,
      summary: `${name} · 热门活动第 ${index + 1} 位 · ${participants} 人参与` }
  })
}

function guokrPublisher(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  for (const entry of value) {
    const source = record(entry)
    if (source?.is_third_party === false && numericId(source.id)) {
      const name = text(source.name)
      if (name) return name
    }
  }
  return undefined
}

async function readGuokrSearch(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const query = text(context.args.resource)
  if (!query || query.length > 200) throw new Error('Invalid Guokr article query')
  const url = new URL('/idun/search/unified/default', GUOKR_SEARCH)
  const items = new Map<string, D02Item>()
  let sid: string | undefined
  for (let page = 1; page <= GUOKR_SEARCH_PAGES; page++) {
    const response = await context.fetch(url, {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ wd: query, size: GUOKR_SEARCH_PAGE_SIZE, page, index: [GUOKR_INDEX], ...(sid && { sid }) }),
    })
    if (!response.ok) throw new Error(`Guokr search returned HTTP ${response.status}`)
    const data = record(await response.json())
    const result = record(record(data?.results)?.[GUOKR_INDEX])
    const returnedSid = text(data?.sid)
    if (data?.ok !== true || result?.ok !== true || !Array.isArray(result.results) || typeof result.total !== 'number'
      || !Number.isSafeInteger(result.total) || result.total < 0 || !returnedSid || returnedSid.length > 256) {
      throw new Error('Invalid Guokr article search result')
    }
    for (const entry of result.results) {
      const row = record(entry)
      const id = numericId(row?.app_article_id)
      const publisher = guokrPublisher(row?.sources)
      const title = text(row?.title)
      if (row?.alive !== true || row.can_search !== true || !id || !publisher || !title || items.has(id)) continue
      items.set(id, { id: `app:${id}`, title, url: `${GUOKR_APP}/article/${id}`, summary: publisher })
    }
    if (result.total <= page * GUOKR_SEARCH_PAGE_SIZE || result.results.length === 0) break
    sid = returnedSid
  }
  return [...items.values()]
}

function guokrText(node: unknown, depth = 0): string {
  const block = record(node)
  if (!block || depth > 12) return ''
  if (typeof block.text === 'string') return block.text
  return Array.isArray(block.children) ? block.children.map(child => guokrText(child, depth + 1)).join('') : ''
}

async function readGuokrDetail(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const app = urlAt(context.args.resource, GUOKR_APP)
  if (!app) {
    return (await readGuokrArticle(context)).map(({ content, ...article }) => ({
      ...article, ...(content && { content: { text: content, format: 'html' } }),
    }))
  }
  const activityId = /^\/activity\/(?:topic\/)?([1-9]\d{0,14})\/?$/.exec(app.pathname)?.[1]
  if (activityId) {
    const activity = record(await responseJson(context.fetch, new URL(`/apis/activity/${activityId}`, GUOKR_APP)))
    const path = guokrActivityPath(activityId, activity?.activity_type)
    const title = text(activity?.name)
    const body = text(activity?.introduction)
    if (numericId(activity?.id) !== activityId || !path || !title || !body) throw new Error('Guokr activity body is unavailable')
    return [{ id: `activity:${activityId}`, title, url: `${GUOKR_APP}${path}`, content: { text: body, format: 'text' } }]
  }
  const id = /^\/article\/([1-9]\d{0,14})\/?$/.exec(app.pathname)?.[1]
  if (!id) throw new Error('Invalid Guokr app article URL')
  const article = record(await responseJson(context.fetch, new URL(`/apis/article/${id}`, GUOKR_APP)))
  const title = text(article?.title)
  const publisher = guokrPublisher(article?.sources)
  const blocks = article?.content_json_v2
  if (numericId(article?.id) !== id || !title || !publisher || !Array.isArray(blocks)) throw new Error('Guokr app article is unavailable')
  const body = blocks.map(node => guokrText(node).trim()).filter(Boolean).join('\n\n')
  if (!body) throw new Error('Guokr app article text is unavailable')
  const publishedAt = text(article?.published_at) ?? text(article?.online_at)
  return [{ id: `app:${id}`, title, url: `${GUOKR_APP}/article/${id}`, summary: publisher,
    content: { text: body, format: 'text' }, ...(publishedAt && { publishedAt }) }]
}

async function readSmzdmArticle(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const url = urlAt(context.args.resource, SMZDM)
  const key = url && SMZDM_POST.exec(url.pathname)?.[1]
  if (!url || !key) throw new Error('Invalid SMZDM community article URL')
  url.search = ''
  url.hash = ''
  const body = await html(context.fetch, url)
  const article = /<article\b[^>]*id="articleId"[^>]*>([\s\S]*?)<\/article>/.exec(body)?.[1]
  const returned = article && /<input\b[^>]*id="articleHashid"[^>]*value="([a-z0-9]{8})"/.exec(article)?.[1]
  const title = plain(article && /<h1\b[^>]*class="item-name"[^>]*>([\s\S]*?)<\/h1>/.exec(article)?.[1])
  if (!article || returned !== key || !title || !/<(?:p|section)\b/.test(article)) {
    throw new Error('SMZDM article body is unavailable')
  }
  return [{ id: key, title, url: url.href, content: article.replace(/<input\b[^>]*>/g, '').trim() }]
}

async function smzdmActor(fetcher: typeof fetch): Promise<string> {
  const result = record(await responseJson(fetcher, new URL('/user/info/jsonp_get_current', SMZDM_USER)))
  if (result?.smzdm_id === 0 || result?.smzdm_id === '0') throw new FeedAuthRequiredError()
  const id = numericId(result?.smzdm_id)
  if (!id) throw new Error('SMZDM account identity is unavailable')
  return id
}

async function readSmzdmSaved(context: Parameters<LocalFeedReader>[0]): Promise<Row[]> {
  const page = context.page
  if (!page) throw new Error('SMZDM browser session is unavailable')
  const fetcher = browserFetch(context)
  const actor = await smzdmActor(fetcher)
  const start = new URL('/user/favorites/youhui/', SMZDM_USER)
  await page.goto(start.href)
  const tab = await page.evaluate(() => ({
    url: location.href,
    article: Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/user/favorites/"]'))
      .find(anchor => /^(社区文章|文章|原创)$/.test(anchor.textContent.trim()))?.href,
  }))
  const landed = urlAt(tab.url, SMZDM_USER)
  if (landed?.pathname.startsWith('/user/login')) throw new FeedAuthRequiredError()
  const article = urlAt(tab.article, SMZDM_USER)
  if (!landed?.pathname.startsWith('/user/favorites/') || !article || !/^\/user\/favorites\/[a-z0-9_-]+\/$/.test(article.pathname)
    || article.pathname === start.pathname || article.search || article.hash) {
    throw new Error('SMZDM account article favorites tab unavailable')
  }
  const items = new Map<string, Row>()
  let target = article
  const visited = new Set<string>()
  for (let index = 0; index < 4; index++) {
    await page.goto(target.href)
    const result = await page.evaluate(() => {
      const selected = Array.from(document.querySelectorAll('li.active, li.current, a.active, a.current, [aria-current="page"]'))
        .some(element => /^(社区文章|文章|原创)$/.test(element.textContent.trim()))
      const list = document.querySelector('.favorite-list, .favorites-list, .feed-list, #favorites, #favorite_list, .collect-list')
      return {
        url: location.href, selected,
        empty: /暂无收藏|还没有收藏|没有收藏/.test(list?.textContent ?? ''),
        entries: Array.from(list?.querySelectorAll<HTMLAnchorElement>('a[href*="post.smzdm.com"]') ?? [])
          .map(anchor => ({ url: anchor.href, title: anchor.getAttribute('title') || anchor.textContent.trim() || '' })),
        next: document.querySelector<HTMLAnchorElement>('a[rel="next"], .pagination a.next, .pagination .next > a')?.href,
      }
    })
    const current = urlAt(result.url, SMZDM_USER)
    if (current?.pathname.startsWith('/user/login')) throw new FeedAuthRequiredError()
    if (!current || current.pathname !== article.pathname || !result.selected) throw new Error('SMZDM saved articles unavailable')
    let recognized = false
    for (const entry of result.entries) {
      const url = urlAt(entry.url, SMZDM)
      const key = url && SMZDM_POST.exec(url.pathname)?.[1]
      if (!url || !key || !entry.title) continue
      recognized = true
      if (!items.has(key)) items.set(key, { id: key, title: entry.title, url: `${SMZDM}${url.pathname}` })
    }
    if (!recognized && !result.empty) throw new Error('SMZDM saved articles list unavailable')
    if (!result.next) break
    const next = urlAt(result.next, SMZDM_USER)
    if (!next || next.pathname !== article.pathname || next.hash || visited.has(next.href) || next.href === current.href) {
      throw new Error('Invalid SMZDM favorites pagination')
    }
    visited.add(current.href)
    target = next
  }
  if (await smzdmActor(fetcher) !== actor) throw new Error('SMZDM account changed while reading')
  return [...items.values()]
}

function command(origin: string, maxRequests: number, read: LocalFeedReader, browser = false): Extract<FeedCommand, { driver: 'local' }> {
  return { driver: 'local', browser, args: {}, networkOrigins: [origin], maxRequests, read }
}

function operation(origin: string, kind: 'url' | 'query', read: LocalFeedReader): Extract<FeedCommand, { driver: 'local' }> {
  return {
    ...command(origin, 1, read),
    input: { kind, argument: 'resource', pattern: kind === 'url' ? 'https://[^\\s]{1,2000}' : '[^\\r\\n]{1,200}' },
    parameters: [{ name: 'resource', required: true }],
    ...(kind === 'url' && { fields: { content: 'content', contentFormat: 'html' as const } }),
  }
}

const CNBLOGS_AUTH = { url: CNBLOGS_ACCOUNT, names: [['.Cnblogs.AspNetCore.Cookies', '.CNBlogsCookie']], verifyActor: cnblogsActor }

/** Fixed site article and search commands, including native SMZDM article favorites. */
export const d02SiteFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('SegmentFault思否', SF, {
    F2: {
      ...command(SF, 1, readSegmentFaultFollowing, true), authentication: 'required', origin: `${SF}/blogs/subscribed`,
      authCookies: SF_AUTH,
    },
    F5: {
      ...command(SF, 2, readSegmentFaultAuthor, true), authentication: 'required', origin: `${SF}/blogs`,
      authCookies: SF_AUTH,
      input: { kind: 'account', argument: 'resource', pattern: '(?:https://segmentfault\\.com/u/[a-zA-Z0-9_-]{1,100}/?|@?[a-zA-Z0-9_-]{1,100})' },
      parameters: [{ name: 'resource', required: true }],
    },
  }, {
    loginUrl: `${SF}/user/login`,
    search: { flow: 'F3', command: operation(SF, 'query', readSegmentFaultSearch) },
    detail: { input: 'url', command: { ...operation(SF, 'url', readSegmentFaultDetail), browser: true, origin: SF, authentication: 'anonymous' } },
  }),
  defineFeedSource('博客园', CNBLOGS, {
    F2: {
      ...command(CNBLOGS, 2, readCnblogsFollowing, true), origin: CNBLOGS, authentication: 'required',
      networkOrigins: [CNBLOGS_ACCOUNT],
      authCookies: CNBLOGS_AUTH,
    },
  }, {
    loginUrl: `${CNBLOGS_ACCOUNT}/signin?ReturnUrl=https%3A%2F%2Fwww.cnblogs.com%2Ffollowing`,
    search: {
      flow: 'F3',
      command: {
        ...publicOperation(CNBLOGS_SEARCH, 'query', readCnblogsSearch),
        browser: true, authentication: 'required', authCookies: CNBLOGS_AUTH,
      },
    },
    detail: { input: 'url', command: operation(CNBLOGS, 'url', readCnblogsDetail) },
  }),
  defineFeedSource('果壳', GUOKR, {
    F4: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: [GUOKR_APP], maxRequests: 2,
      input: { kind: 'community', argument: 'group', pattern: '[1-9]\\d{0,9}' },
      parameters: [{ name: 'group', required: true }], read: readGuokrGroupHot,
    },
  }, {
    search: { flow: 'F3', command: publicOperation(GUOKR_SEARCH, 'query', readGuokrSearch, GUOKR_SEARCH_PAGES) },
    detail: { input: 'url', command: { ...publicOperation(GUOKR, 'url', readGuokrDetail), networkOrigins: [GUOKR, GUOKR_APP] } },
  }),
  defineFeedSource('什么值得买社区', SMZDM, {
    F6: {
      ...command(SMZDM_USER, 2, readSmzdmSaved, true), origin: SMZDM_USER, authentication: 'required',
      authCookies: { url: SMZDM_USER, names: ['sess'], verifyActor: smzdmActor },
    },
  }, {
    loginUrl: `${SMZDM_USER}/user/login`,
    detail: { input: 'url', command: operation(SMZDM, 'url', readSmzdmArticle) },
  }),
]
