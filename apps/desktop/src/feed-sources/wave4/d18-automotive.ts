/** Public article bodies and search results on the automotive providers' consumer websites. */
import { randomUUID } from 'node:crypto'
import { defineFeedSource, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { autohomeCreator } from './d18-autohome-creator.ts'
import { yicheFollowing, yicheFollowingPage } from './d18-yiche-following.ts'

const autohome = 'https://www.autohome.com.cn'
const autohomeClub = 'https://club.autohome.com.cn'
const autohomeChejiahao = 'https://chejiahao.autohome.com.cn'
const autohomeSearch = 'https://sou.api.autohome.com.cn'
const yicheSearch = 'https://so.yiche.com'
const yicheNews = 'https://news.yiche.com'
const yicheAuthor = 'https://hao.yiche.com'
const autohomeArticle = /\/(news|advice)\/(\d{4}(?:0[1-9]|1[0-2]))\/([1-9]\d{0,11})\.html/
const autohomeThread = /\/bbs\/thread\/[0-9a-f]{16}\/([1-9]\d{0,15})-1\.html/
const autohomeWork = /\/info\/([1-9]\d{0,15})/
const yicheArticle = /\/wenzhang\/([1-9]\d{0,11})\//
const trackedSuffix = '(?:[?#][^\\r\\n]*)?'
const bodyLimit = 32_000

function valueRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function boundedArticle(id: string, url: string, value: unknown) {
  const article = valueRecord(value)
  const title = typeof article?.title === 'string' ? article.title.trim() : ''
  const body = typeof article?.body === 'string' ? article.body.trim() : ''
  if (!title || !body) throw new Error('Matching article content was not available')
  const publishedAt = typeof article?.time === 'string' ? article.time.trim() : ''
  return [{
    id, title, url,
    ...(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(publishedAt) && { publishedAt }),
    content: { text: body.slice(0, bodyLimit), format: 'text', ...(body.length > bodyLimit && { truncated: true }) },
  }]
}

function articleUrl(input: unknown, pattern: string): URL {
  if (typeof input !== 'string' || !new RegExp(`^(?:${pattern})$`).test(input)) throw new Error('Invalid article URL')
  return new URL(input)
}

const autohomeInput = `https://(?:www\\.autohome\\.com\\.cn${autohomeArticle.source}|club\\.autohome\\.com\\.cn${autohomeThread.source}|chejiahao\\.autohome\\.com\\.cn${autohomeWork.source})${trackedSuffix}`
const readAutohome: LocalFeedReader = async ({ page, args }) => {
  const requested = articleUrl(args.url, autohomeInput)
  if (!page) throw new Error('Autohome details require the platform browser')
  if (requested.origin === autohomeChejiahao) {
    const id = autohomeWork.exec(requested.pathname)?.[1]
    if (!id) throw new Error('Invalid Autohome Chejiahao item')
    const url = autohomeChejiahao + requested.pathname
    await page.goto(url)
    const value = valueRecord(await page.evaluate<unknown>(`(() => {
      const { id, url } = ${JSON.stringify({ id, url })};
      if (location.origin + location.pathname !== url) return null;
      const state = JSON.parse(document.getElementById('__NEXT_DATA__')?.textContent || 'null');
      const props = state?.props?.pageProps;
      if (state?.page !== '/chejiahao' || String(state.query?.articleid) !== id) return null;
      const entry = props?.article ?? props?.video;
      const article = entry?.articleContent;
      const video = entry?.videoContent;
      const item = article ?? video;
      if (entry?.idString !== id || String(item?.bizId) !== id || item.recycled === true || item.publish === false
        || typeof item.title !== 'string' || typeof item.content !== 'string') return null;
      const doc = new DOMParser().parseFromString(item.content, 'text/html');
      doc.querySelectorAll('script,style,iframe,template').forEach(node => node.remove());
      const body = [...doc.body.childNodes].map(node => node.textContent.trim()).filter(Boolean).join('\\n\\n');
      if (video && body === item.title.trim()) return null;
      return { title: item.title, time: item.publishDate, body: body.slice(0, ${bodyLimit + 1}), video: Boolean(video) };
    })()`))
    return boundedArticle(id, url, value).map(row => ({
      ...row, ...(row.publishedAt && { publishedAt: row.publishedAt.replace(' ', 'T') + (row.publishedAt.length === 16 ? ':00' : '') + '+08:00' }),
      content: { ...row.content, ...(value?.video === true && { truncated: true }) },
    }))
  }
  if (requested.origin === autohomeClub) {
    const id = autohomeThread.exec(requested.pathname)?.[1]
    if (!id) throw new Error('Invalid Autohome forum post')
    const url = autohomeClub + requested.pathname
    await page.goto(url)
    const post = await page.evaluate<unknown>(`(() => {
      if (location.origin + location.pathname !== ${JSON.stringify(url)}) return null;
      const post = document.querySelector('.post-wrap .post');
      if (post?.querySelector('.js-topic-ip')?.getAttribute('data-topic-id') !== ${JSON.stringify(id)}) return null;
      return {
        title: post.querySelector('.post-title')?.textContent,
        time: post.querySelector('.post-handle-publish strong')?.textContent,
        body: post.querySelector('.post-container')?.innerText?.slice(0, ${bodyLimit + 1}),
      };
    })()`)
    return boundedArticle(id, url, post)
  }
  const identity = autohomeArticle.exec(requested.pathname)
  const kind = identity?.[1]
  const month = identity?.[2]
  const id = identity?.[3]
  if (!kind || !month || !id) throw new Error('Invalid Autohome article request')
  const url = autohome + requested.pathname
  await page.goto(url)
  const article = await page.evaluate<unknown>(`(() => {
    const expected = ${JSON.stringify({ url, kind, month, id })};
    if (location.origin + location.pathname !== expected.url) return null;
    const node = document.getElementById('__NEXT_DATA__');
    if (!node?.textContent) return null;
    const data = JSON.parse(node.textContent).props?.pageProps;
    if (data?.typeString !== expected.kind || data.yearString !== expected.month || data.idString !== expected.id) return null;
    const item = data.articleContent;
    if (typeof item?.content !== 'string') return null;
    const article = new DOMParser().parseFromString(item.content, 'text/html');
    article.querySelectorAll('script,style,iframe,template').forEach(node => node.remove());
    const body = Array.from(article.body.childNodes, node => node.textContent.trim()).filter(Boolean).join('\\n\\n');
    return { title: item.title, time: item.publishDate, body: body.slice(0, ${bodyLimit + 1}) };
  })()`)
  return boundedArticle(id, url, article)
}

const searchAutohome: LocalFeedReader = async ({ args, fetch }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!/^[^\r\n]{1,100}$/.test(query)) throw new Error('Autohome search requires a keyword')
  const limit = typeof args.limit === 'number' ? args.limit : 10
  const url = new URL('/v1/search', autohomeSearch)
  const ext = {
    chl: '', plat: 'pc', pf: 'pc', bbsId: '', q: query, offset: 0, size: 10,
    modify: '0', cityid: 110100, version: '1.0.1', box_count: 0,
  }
  url.search = new URLSearchParams({
    uuid: randomUUID(), source: 'pc', is_base_exp: '0', modify: '0',
    q: query, pid: '90300025', offset: '0', size: '10', page: '1', ext: JSON.stringify(ext),
  }).toString()
  const response = await fetch(url, { headers: { accept: 'application/json', origin: 'https://sou.autohome.com.cn' } })
  if (!response.ok) throw new Error('Autohome article search failed')
  const envelope = valueRecord(await response.json())
  const result = valueRecord(envelope?.result)
  const match = valueRecord(result?.matchinfo)
  const count = valueRecord(result?.other)?.rowcount
  if (envelope?.returncode !== 0 || typeof match?.q !== 'string' || match.q.toUpperCase() !== query.toUpperCase()
    || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('Autohome did not return matching article search results')
  }
  if (count === 0 && (result?.itemlist === null || Array.isArray(result?.itemlist) && result.itemlist.length === 0)) return []
  if (!Array.isArray(result?.itemlist)) throw new Error('Autohome article search is missing results')
  const seen = new Set<string>()
  const rows = []
  const target = new RegExp(`^https?://www\\.autohome\\.com\\.cn${autohomeArticle.source}$`)
  for (const entry of result.itemlist) {
    const card = valueRecord(entry)
    const article = valueRecord(card?.iteminfo)
    const display = valueRecord(valueRecord(article?.data)?.show)
    const href = typeof display?.jump_url === 'string' ? display.jump_url : ''
    const id = target.exec(href)?.[3]
    const title = typeof display?.title === 'string' ? display.title.trim() : ''
    if (card?.type !== 'card' || article?.biz_type !== 1 || !id || String(article.biz_id) !== id || !title || seen.has(id)) continue
    seen.add(id)
    rows.push({ id, title, url: autohome + new URL(href).pathname,
      ...(typeof display?.publish_time === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(display.publish_time)
        && { publishedAt: display.publish_time }),
      ...(typeof display?.index_detail === 'string' && display.index_detail.trim() && { summary: display.index_detail.trim() }),
    })
    if (rows.length >= limit) break
  }
  if (rows.length === 0) throw new Error('Autohome search returned no recognizable articles')
  return rows
}

const yicheInput = `https://(?:news\\.yiche\\.com/hao|hao\\.yiche\\.com)${yicheArticle.source}${trackedSuffix}`
const readYiche: LocalFeedReader = async ({ page, args }) => {
  const requested = articleUrl(args.url, yicheInput)
  const id = yicheArticle.exec(requested.pathname)?.[1]
  if (!page || !id) throw new Error('Invalid Yiche article request')
  const url = `${yicheNews}/hao/wenzhang/${id}/`
  const readerUrl = `${yicheAuthor}/wenzhang/${id}/`
  await page.goto(readerUrl)
  const article = await page.evaluate<unknown>(`(() => {
    const expected = ${JSON.stringify({ url, readerUrl })};
    if (location.origin + location.pathname !== expected.readerUrl
      || document.querySelector('link[rel="canonical"]')?.href !== expected.url) return null;
    const body = document.querySelector('.news-detail-main');
    return {
      title: document.querySelector('h1.news-detail-header')?.textContent,
      time: document.querySelector('.news-detail-profile li:nth-child(2)')?.textContent,
      body: (body?.innerText || body?.textContent)?.slice(0, ${bodyLimit + 1}),
    };
  })()`)
  return boundedArticle(id, url, article)
}

const searchYiche: LocalFeedReader = async ({ page, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!page || !query || query === '.' || query === '..' || !/^[^\r\n]{1,100}$/.test(query)) {
    throw new Error('Yiche search requires a keyword')
  }
  const limit = typeof args.limit === 'number' ? args.limit : 20
  const path = `/qiche/${encodeURIComponent(query)}/`
  await page.goto(yicheSearch + path)
  const result = valueRecord(await page.evaluate<unknown>(`(() => {
    const expected = ${JSON.stringify({ origin: yicheSearch, path, query, limit })};
    if (location.origin !== expected.origin || location.pathname !== expected.path
      || document.querySelector('meta[name="Keywords"]')?.content !== expected.query) return null;
    const rows = [];
    const seen = new Set();
    for (const link of document.querySelectorAll('h3.link-set a[href]')) {
      const url = new URL(link.href);
      if (url.username || url.password) continue;
      const id = url.origin === 'https://news.yiche.com'
        ? /^\\/hao\\/wenzhang\\/([1-9][0-9]{0,11})\\/$/.exec(url.pathname)?.[1]
        : url.origin === 'https://vc.yiche.com' ? /^\\/vplay\\/([1-9][0-9]{0,11})\\.html$/.exec(url.pathname)?.[1] : null;
      const title = (link.title || link.textContent)?.trim();
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);
      rows.push({ id, title, url: url.origin + url.pathname });
      if (rows.length >= expected.limit) break;
    }
    const empty = document.querySelector('.no-result-box .p-tit em')?.textContent === expected.query;
    return { rows, empty };
  })()`))
  if (!Array.isArray(result?.rows) || !result.rows.length && result.empty !== true) {
    throw new Error('Yiche did not show recognizable article or video search results')
  }
  const rows: readonly unknown[] = result.rows
  return rows
}

function articleCommand(pattern: string, read: LocalFeedReader): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, parameters: [{ name: 'url', required: true }],
    input: { kind: 'url', argument: 'url', pattern }, read,
  }
}

/** Native article and Autohome forum details with keyword results from the public automotive websites. */
export const automotiveFeedDetails = [
  defineFeedSource('汽车之家', autohome, { F5: autohomeCreator }, {
    detail: { input: 'url', command: articleCommand(autohomeInput, readAutohome) },
    search: { flow: 'F5', command: {
      driver: 'local', browser: false, networkOrigins: [autohomeSearch], maxRequests: 1,
      args: { limit: 10 }, parameters: [{ name: 'limit' }, { name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,100}' }, read: searchAutohome,
    } },
  }),
  defineFeedSource('易车', 'https://hao.yiche.com', { F2: yicheFollowing }, {
    loginUrl: yicheFollowingPage,
    detail: { input: 'url', command: articleCommand(yicheInput, readYiche) },
    search: { flow: 'F5', command: {
      driver: 'local', browser: true, authentication: 'anonymous',
      args: { limit: 20 }, parameters: [{ name: 'limit' }, { name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,100}' }, read: searchYiche,
    } },
  }),
]
