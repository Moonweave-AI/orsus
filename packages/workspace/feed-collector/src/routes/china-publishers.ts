/** Anonymous article search and detail on Chinese publishers' public web endpoints. */
import { createHash, randomBytes } from 'node:crypto'
import { DEFAULT_USER_AGENT } from '@moonweaveai/orsus-web-fetch-http'
import { htmlParser } from '../html-parser.ts'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../public-api.ts'
import { publicArticleUrl } from '../public-article-reader.ts'
import type { ParsedFeedItem } from '../types.ts'
import { optionalRecord as record } from '../value-readers.ts'

const json = 'application/json'
const html = 'text/html'
const huxiu = '虎嗅'
const tmtpost = '钛媒体'
const paper = '澎湃新闻'
const csdn = 'CSDN资讯'
const jiemian = '界面新闻'
const leiphone = '雷峰网'
const leiphoneOrigin = 'https://www.leiphone.com'
const sspai = '少数派'
const sspaiOrigin = 'https://sspai.com'
const jiQi = '机器之心'
const guancha = '观察者网'

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return htmlParser().JSDOM.fragment(value).textContent.replace(/\s+/g, ' ').trim() || undefined
}

function digits(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof id === 'string' && /^[1-9]\d{3,11}$/.test(id) ? id : undefined
}

function timestamp(value: unknown, multiplier: number): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  const date = new Date(value * multiplier)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function chinaDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/.exec(value)
  if (!match) return undefined
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5] ?? '00'}+08:00`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function withQuery(base: string, params: Record<string, string>): URL {
  const url = new URL(base)
  url.search = new URLSearchParams(params).toString()
  return url
}

function article(source: string, id: string | undefined, title: string | undefined, link: unknown, summary?: string,
  publishedAt?: string): ParsedFeedItem[] {
  const url = typeof link === 'string' ? publicArticleUrl(source, link) : undefined
  return id && title && url ? [{ id, title, url: url.href, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }] : []
}

const huxiuSearch: NativeFeedSearchRoute = {
  sourceName: huxiu, flow: 'F5', accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const trimmed = Array.from(query).slice(0, 10).join('')
    // The publisher's anonymous web search client signs its timestamp and nonce with a public application constant.
    // https://github.com/DIYgod/RSSHub/blob/master/lib/routes/huxiu/util.ts
    const nonce = randomBytes(8).toString('hex')
    const timestamp = String(Math.round(Date.now() / 1000))
    const signature = createHash('sha1').update(['hUzaABtNfDE-6UiyaYhfsmjW-8dnoyVc', timestamp, nonce].sort().join('')).digest('hex')
    return withQuery('https://search-api.huxiu.com/api/article',
      { platform: 'www', s: trimmed, sort: '', page: '1', pagesize: '10', appid: 'hx_search_202303', nonce, timestamp, signature })
  },
  postJson: () => '{}',
  parse(body, query) {
    const envelope = record(JSON.parse(body))
    const data = record(envelope?.data)
    const expectedQuery = query ? Array.from(query).slice(0, 10).join('') : undefined
    if (envelope?.success !== true || !expectedQuery || data?.s !== expectedQuery || !Array.isArray(data.datalist)) {
      throw new Error('Invalid Huxiu article search response')
    }
    return data.datalist.flatMap((value) => {
      const row = record(value)
      const id = digits(row?.aid)
      if (!id || digits(row?.object_id) !== id || row?.object_type !== 1
        || row.url !== `https://www.huxiu.com/article/${id}`) return []
      return article(huxiu, id, text(row.title), `https://www.huxiu.com/article/${id}.html`,
        text(row.content), timestamp(row.dateline, 1000))
    })
  },
}

const tmtSearch: NativeFeedSearchRoute = {
  sourceName: tmtpost, flow: 'F5', accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve: keyword => withQuery('https://www.tmtpost.com/nictationSearchDev/search/queryByScore',
    { keyword, subtype: 'post', limit: '10', offset: '0', if_keyword_highlight: 'true' }),
  parse(body) {
    const payload = record(JSON.parse(body))
    if (payload?.result !== 'ok' || !Array.isArray(payload.data)) throw new Error('Invalid TMTPost article search response')
    return payload.data.flatMap((value) => {
      const row = record(value)
      const id = digits(row?.guid)
      if (!id || row?.item_type !== 'post' || row.link !== `https://www.tmtpost.com/${id}.html`) return []
      return article(tmtpost, id, text(row.title), row.link, text(row.summary), timestamp(row.time_published, 1000))
    })
  },
}

const paperSearch: NativeFeedSearchRoute = {
  sourceName: paper, flow: 'F5', accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve: () => new URL('https://api.thepaper.cn/search/web/news'),
  postJson: word => JSON.stringify({ word, orderType: 1, pageNum: 1, pageSize: 10, searchType: 1 }),
  parse(body) {
    const payload = record(JSON.parse(body))
    const data = record(payload?.data)
    if (payload?.code !== 200 || !Array.isArray(data?.list)) throw new Error('Invalid The Paper article search response')
    return data.list.flatMap((value) => {
      const row = record(value)
      if (row?.contType !== 0 || row.isOutForward !== '0' || row.link !== '') return []
      const id = digits(row.contId)
      return article(paper, id, text(row.name), `https://www.thepaper.cn/newsDetail_forward_${id}`, undefined, timestamp(row.pubTimeLong, 1))
    })
  },
}

const csdnSearch: NativeFeedSearchRoute = {
  sourceName: csdn, flow: 'F5', accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve: q => withQuery('https://so.csdn.net/api/v3/search', { q, t: 'blog', p: '1', s: '0', tm: '0' }),
  parse(body, query) {
    const payload = record(JSON.parse(body))
    if (!query || !Array.isArray(payload?.result_vos) || typeof payload.total !== 'number' || payload.sensitive_code !== false) {
      throw new Error('Invalid CSDN blog search response')
    }
    return payload.result_vos.flatMap((value) => {
      const row = record(value)
      const id = digits(row?.articleid)
      if (!id || row?.type !== 'blog' || digits(row.id) !== id || typeof row.url !== 'string') return []
      const url = URL.parse(row.url)
      if (!url || !url.pathname.replace(/\/$/, '').endsWith(`/${id}`) || url.searchParams.get('utm_term') !== query) return []
      return article(csdn, id, text(row.title), row.url, text(row.description), chinaDate(row.created_at))
    })
  },
}

const jiemianSearch: NativeFeedSearchRoute = {
  sourceName: jiemian, flow: 'F5', accept: html, userAgent: DEFAULT_USER_AGENT,
  resolve: msg => withQuery('https://a.jiemian.com/index.php', { m: 'search', a: 'index', msg, type: 'news', opt: 'old' }),
  parse(body, query) {
    const { window } = new (htmlParser().JSDOM)(body)
    try {
      const document = window.document
      if (!query || document.querySelector('.search-content input.search-text')?.getAttribute('value') !== query
        || !document.querySelector('.search-content .tab-search')) throw new Error('Invalid Jiemian article search response')
      return [...document.querySelectorAll('.search-content .list-search-news .news-view')].flatMap((row) => {
        const link = row.querySelector('.news-header h3 a')
        const url = publicArticleUrl(jiemian, link?.getAttribute('href') ?? undefined)
        const id = url && /^\/article\/(\d+)\.html$/.exec(url.pathname)?.[1]
        const title = link?.textContent.trim()
        const summary = row.querySelector('.news-main p')?.textContent.trim()
        return article(jiemian, id, title, url?.href, summary, chinaDate(row.querySelector('.news-footer .date')?.textContent.trim()))
      })
    } finally {
      window.close()
    }
  },
}

const leiphoneSearch: NativeFeedSearchRoute = {
  sourceName: leiphone, flow: 'F5', accept: html, userAgent: DEFAULT_USER_AGENT, alternateAddressOnReset: true,
  resolve: s => withQuery(`${leiphoneOrigin}/search`, { s, site: 'article' }),
  parse(body, query) {
    const { window } = new (htmlParser().JSDOM)(body)
    try {
      const document = window.document
      const form = document.querySelector('form[name="searchActionFrom"]')
      if (!query || form?.querySelector('input[name="s"]')?.getAttribute('value') !== query
        || form.querySelector('input[name="site"]')?.getAttribute('value') !== 'article') {
        throw new Error('Invalid Leiphone article search response')
      }
      return [...document.querySelectorAll('ul.articleList > li')].flatMap((row) => {
        const link = row.querySelector('a.headTit')
        const url = publicArticleUrl(leiphone, link?.getAttribute('href') ?? undefined)
        const id = url && /\/([A-Za-z0-9]{16})\.html$/.exec(url.pathname)?.[1]
        return article(leiphone, id, link?.textContent.trim(), url?.href, row.querySelector('.des')?.textContent.trim())
      })
    } finally {
      window.close()
    }
  },
}

const leiphoneHot: FeedInputAdapter = {
  input: 'channel', flows: ['F4'], format: 'xml', fixedOrigin: leiphoneOrigin, maxRequests: 2, alternateAddressOnReset: true,
  resolve(input) {
    if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(input)) return new URL(`/category/${input}`, leiphoneOrigin)
    const category = URL.parse(input)
    if (!category || category.origin !== leiphoneOrigin || category.username || category.password
      || !/^\/category\/[a-z0-9][a-z0-9-]{0,39}\/?$/.test(category.pathname)) return undefined
    return new URL(category.pathname.replace(/\/$/, ''), leiphoneOrigin)
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: html, 'user-agent': DEFAULT_USER_AGENT } })
    const { window } = new (htmlParser().JSDOM)(await response.text())
    try {
      const document = window.document
      const canonical = document.querySelector('link[rel="canonical"], link[rel="cannoical"]')?.getAttribute('href')
      const sections = [...document.querySelectorAll('.weekly-choice.hotNew-article')]
        .filter(section => section.querySelector(':scope > .rComTitle')?.textContent.trim() === '热门文章')
      const entries = sections.length === 1 ? sections[0]?.querySelectorAll(':scope > .list > ul.justTxt > li') : undefined
      if (canonical !== url.href || !entries?.length || entries.length > 20) throw new Error('Leiphone category has no public hot list')
      const seen = new Set<string>()
      return [...entries].map((entry) => {
        const link = entry.querySelector(':scope > a')
        const article = publicArticleUrl(leiphone, link?.getAttribute('href') ?? undefined)
        const id = article && /\/([A-Za-z0-9]{16})\.html$/.exec(article.pathname)?.[1]
        const title = link?.textContent.trim()
        if (!id || !title || !article.pathname.startsWith(`${url.pathname}/`) || seen.has(id)) {
          throw new Error('Invalid Leiphone category hot article')
        }
        seen.add(id)
        return { id, title, url: article.href }
      })
    } finally {
      window.close()
    }
  },
}

const sspaiSearch: NativeFeedSearchRoute = {
  sourceName: sspai, flow: 'F5', accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve: keyword => withQuery(`${sspaiOrigin}/api/v1/search`, { type: 'article', keyword, limit: '10', offset: '0' }),
  parse(body) {
    const payload = record(JSON.parse(body))
    if (typeof payload?.total !== 'number' || !Array.isArray(payload.list)) throw new Error('Invalid SSPAI article search response')
    return payload.list.flatMap((value) => {
      const row = record(value)
      const id = digits(row?.id)
      const title = text(row?.title)
      if (!id || !title) return []
      const summary = text(row?.summary)
      const publishedAt = timestamp(row?.released_at, 1000)
      return [{ id, title, url: `${sspaiOrigin}/post/${id}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }]
    })
  },
}

const guanchaSearch: NativeFeedSearchRoute = {
  sourceName: guancha, flow: 'F5', accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve(keyword) {
    const params = { keyword, order: '1', page: '1', type: 'search_news' }
    // The anonymous news search page signs the ordered request parameters.
    // https://static.guancha.cn/news/www/js/search.js?20250717v4
    const signedQuery = `keyword=${keyword}&order=1&page=1&type=search_news`
    const gczs = createHash('md5').update(encodeURIComponent(signedQuery) + 'e10adc3949ba59abbe52313057asd0f883e').digest('hex').toUpperCase()
    return withQuery('https://s.guancha.cn/main/search-v2', { ...params, gczs })
  },
  parse(body) {
    const payload = record(JSON.parse(body))
    const data = record(payload?.data)
    if (payload?.code !== 0 || !Array.isArray(data?.items)) throw new Error('Invalid Guancha article search response')
    return data.items.flatMap((value) => {
      const row = record(value)
      if (typeof row?.url !== 'string' || row.redirect_link !== '') return []
      const url = publicArticleUrl(guancha, row.url)
      // A search hit's ID can identify its index record. The URL identifies the published CMS article.
      const id = url && /_([1-9]\d+)\.shtml$/.exec(url.pathname)?.[1]
      return article(guancha, id, text(row.title), url?.href, text(row.summary), chinaDate(row.created_at))
    })
  },
}

function sspaiAuthorSlug(input: string): string | undefined {
  if (/^[A-Za-z0-9_-]{1,48}$/.test(input)) return input
  const profile = URL.parse(input)
  if (!profile || profile.origin !== sspaiOrigin || profile.username || profile.password) return undefined
  return /^\/u\/([A-Za-z0-9_-]{1,48})(?:\/posts)?\/?$/.exec(profile.pathname)?.[1]
}

function sspaiAuthorArticles(authorId: string): URL {
  return withQuery(`${sspaiOrigin}/api/v1/articles`, { offset: '0', limit: '20', author_ids: authorId, include_total: 'false' })
}

const sspaiAuthor: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: sspaiOrigin, maxRequests: 2,
  resolve(input) {
    if (/^[1-9]\d{0,11}$/.test(input)) return sspaiAuthorArticles(input)
    const slug = sspaiAuthorSlug(input)
    return slug ? withQuery(`${sspaiOrigin}/api/v1/user/slug/info/get`, { slug }) : undefined
  },
  async readFixed(url, fetcher) {
    const get = async (target: URL): Promise<Record<string, unknown> | undefined> => {
      const response = await fetcher(target, { headers: { accept: json, 'user-agent': DEFAULT_USER_AGENT } })
      return record(await response.json())
    }
    const slug = url.searchParams.get('slug')
    let authorId = url.searchParams.get('author_ids')
    if (slug) {
      const profile = await get(url)
      const author = record(profile?.data)
      if (profile?.error !== 0 || author?.slug !== slug || typeof author.id !== 'number'
        || !Number.isSafeInteger(author.id) || author.id <= 0) throw new Error('SSPAI author is unavailable')
      authorId = String(author.id)
    }
    if (!authorId) throw new Error('Missing SSPAI author')
    const payload = await get(sspaiAuthorArticles(authorId))
    if (!Array.isArray(payload?.list) || payload.list.length > 20) throw new Error('Invalid SSPAI author posts')
    return payload.list.map((value) => {
      const row = record(value)
      const author = record(row?.author)
      const id = digits(row?.id)
      const title = text(row?.title)
      const publishedAt = timestamp(row?.released_at, 1000)
      if (!id || !title || !publishedAt || String(author?.id) !== authorId || (slug && author?.slug !== slug)) {
        throw new Error('SSPAI returned an article outside the selected author')
      }
      const summary = text(row?.summary)
      return { id, title, url: `${sspaiOrigin}/post/${id}`, publishedAt, ...(summary && { summary }) }
    })
  },
}

/** Public streams that depend on an exact publisher selection. */
export const chinesePublisherInputs: readonly (readonly [string, FeedInputAdapter])[] = [[sspai, sspaiAuthor], [leiphone, leiphoneHot]]

/** Search each publisher's article index independently of its collected streams. */
export const chinesePublisherSearch: readonly NativeFeedSearchRoute[] = [
  huxiuSearch, tmtSearch, paperSearch, csdnSearch, jiemianSearch, leiphoneSearch, sspaiSearch, guanchaSearch,
]

function sspaiPostId(value: string | undefined): string | undefined {
  const url = value && URL.parse(value)
  return url && url.origin === sspaiOrigin && !url.username && !url.password
    ? /^\/post\/([1-9]\d{3,8})\/?$/.exec(url.pathname)?.[1] : undefined
}

const sspaiDetail: NativeFeedDetailRoute = {
  sourceName: sspai, accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const id = sspaiPostId(item.url)
    return id ? withQuery(`${sspaiOrigin}/api/v1/article/info/get`, { id, view: 'second', support_webp: 'true' }) : undefined
  },
  parse(body, item) {
    const payload = record(JSON.parse(body))
    const data = record(payload?.data)
    const id = sspaiPostId(item.url)
    if (!id || payload?.error !== 0 || !data || digits(data.id) !== id || data.is_free !== true
      || data.is_pay !== false || data.is_preview !== false || typeof data.body !== 'string' || !data.body.trim()
      || !Array.isArray(data.body_extends) || data.body_extends.length !== 0) return undefined
    return { format: 'html', text: data.body }
  },
}

const jiQiDetail: NativeFeedDetailRoute = {
  sourceName: jiQi, accept: json, userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const url = item.url && URL.parse(item.url)
    if (!url || url.origin !== 'https://www.jiqizhixin.com' || url.username || url.password
      || !/^\/articles\/[A-Za-z0-9-]{1,80}$/.test(url.pathname)
      || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id)) return undefined
    return new URL(`/api/article_library${url.pathname}`, url.origin)
  },
  parse(body, item) {
    const data = record(JSON.parse(body))
    const image = typeof data?.cover_image_url === 'string' && URL.parse(data.cover_image_url)
    // The article API omits the slug and UUID. The cover path includes the same article UUID as the listing.
    if (!image || image.origin !== 'https://image.jiqizhixin.com' || image.username || image.password
      || !image.pathname.startsWith(`/uploads/article/cover_image/${item.id}/`) || text(data.title) !== text(item.title)
      || typeof data.content !== 'string' || !data.content.trim()) return undefined
    return { format: 'html', text: data.content }
  },
}

/** Read exact publisher records when the anonymous response includes the identified public body. */
export const chinesePublisherDetail: readonly NativeFeedDetailRoute[] = [sspaiDetail, jiQiDetail]
