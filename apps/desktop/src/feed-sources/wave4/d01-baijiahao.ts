/** Read Baijiahao articles from Baidu recommendations and the current reader's followed creators. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capture, date, decimal, json, list, record, text } from './d01-transport.ts'

/** Baidu's mobile Web homepage hosts the reader's recommendation tab. */
export const baiduReaderHome = 'https://m.baidu.com/'
const articleHost = 'baijiahao.baidu.com'
const authors = 'https://author.baidu.com'
const reader = 'https://mbd.baidu.com'
const readerAccount = `${reader}/webpage?action=icard&type=subscribe&channel=wise_home`
const ownDrawer = `${reader}/webpage?action=personaljump&type=subscribe&jump=sub&from=pc_home_page`
const roster = `${reader}/webpage?type=subscribe&action=personaljumpsublist&uk=`
const rosterPageSize = 20
const unsignedDecimal = /^(?:0|[1-9]\d{0,14})$/
const userKey = /^[A-Za-z0-9_-]{10,60}$/
const authorHome = `${authors}/home`

/** Baidu's reader sign-in with a return to the account's own following drawer. */
export const baijiahaoLogin = `https://passport.baidu.com/v2/?login&tpl=mn&u=${encodeURIComponent(ownDrawer)}`

const actor: FeedPageActor = {
  url: readerAccount,
  async verifyActor(page) {
    const value: unknown = await page.evaluate((expected) => {
      if (location.href !== expected) return undefined
      const info: unknown = Reflect.get(globalThis, 'USERINFO')
      return info && typeof info === 'object' && 'userid' in info ? info.userid : undefined
    }, readerAccount)
    if (value === 0 || value === '0') return null
    const id = decimal(value)
    if (!id) throw new Error('Invalid Baidu reader identity')
    return id
  },
}

function cursorNumber(value: unknown): string {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  if (!unsignedDecimal.test(id)) throw new Error('Invalid Baidu following pagination')
  return id
}

async function verifyOwnDrawer(fetcher: typeof fetch): Promise<void> {
  const response = await fetcher(ownDrawer, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Baidu reader drawer request failed')
  const html = await response.text()
  const state = html.match(/window\.__DATA__\s*=\s*(\{[\s\S]+?\}),\s*window\.pageSource="fanslist"/)?.[1]
  if (!state || record(JSON.parse(state)).from !== 'self') throw new Error('Baidu did not open the reader’s own following drawer')
}

async function followedCreators(fetcher: typeof fetch): Promise<readonly string[]> {
  const seen = new Set<string>()
  const creators = new Set<string>()
  let index = '0'
  let cursor = '0'
  let count: string | undefined
  for (;;) {
    const payload = await json(fetcher, roster, 'Baidu following', {
      method: 'POST', headers: { 'x-requested-with': 'XMLHttpRequest' },
      body: new URLSearchParams({ 'data[limit]': String(rosterPageSize), 'data[pn]': index, 'data[last_query_time]': cursor }),
    })
    if (String(payload.errno) === '-1') throw new FeedAuthRequiredError()
    const data = record(payload.data)
    if (String(payload.errno) !== '0' || data.from !== 'self') throw new Error('Baidu did not return the current reader’s follows')
    const relation = record(data.follow_list)
    const entries = list(relation.modify, 'Baidu following')
    const total = cursorNumber(data.sub_num)
    const more = cursorNumber(data.has_more)
    if (cursorNumber(data.pn) !== index || cursorNumber(data.limit) !== String(rosterPageSize)
      || count !== undefined && total !== count || !['0', '1'].includes(more)
      || entries.length > rosterPageSize || list(relation.delete, 'Baidu follow removals').length) {
      throw new Error('Incomplete Baidu following roster')
    }
    count = total
    for (const entry of entries) {
      const item = record(entry)
      const relationId = text(item.id)
      if (!relationId || relationId.length > 160 || seen.has(relationId)) throw new Error('Invalid Baidu follow relationship')
      seen.add(relationId)
      if (item.type !== 'media') continue
      const author = decimal(item.third_id)
      if (!author || relationId !== `media_${author}`) throw new Error('Invalid Baijiahao followed creator')
      creators.add(author)
    }
    if (more === '0') {
      if (seen.size !== Number(total)) throw new Error('Incomplete Baidu following roster')
      return [...creators]
    }
    if (!entries.length || seen.size >= Number(total)) throw new Error('Baidu following did not advance')
    const next = cursorNumber(data.next_page || String(Number(index) + 1))
    if (Number(next) <= Number(index)) throw new Error('Baidu following did not advance')
    index = next
    cursor = cursorNumber(data.last_query_time)
  }
}

async function creatorArticleRequest(fetcher: typeof fetch, author: string) {
  const response = await fetcher(`${authorHome}/${author}`, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error('Baijiahao creator page request failed')
  const html = await response.text()
  const initialState = html.match(/window\.runtime\s*=\s*(\{[\s\S]+?\}),\s*window\.runtime\.pageType=/)?.[1]
  const version = html.match(/<div id=(?:app|"app") data-version="(\d{14})">/)?.[1]
  if (!initialState || !version) throw new Error('Baijiahao creator page state is unavailable')
  const runtime = record(JSON.parse(initialState))
  const user = record(runtime.user)
  const uk = text(user.uk)
  if (runtime.host !== reader || user.bjh_id !== author || !userKey.test(uk)) throw new Error('Baijiahao returned a different creator')
  if (record(runtime.foe).is_need_foe) throw new Error('Baijiahao requires creator page verification')
  const tab = list(user.tabs, 'Baijiahao creator tabs').some(value => record(value).id === 'article') ? 'article' : 'main'
  const callback = `__jsonp0${Date.now()}`
  const url = new URL('/webpage', reader)
  url.search = new URLSearchParams({
    tab, num: '10', uk, source: 'pc', type: 'newhome', action: 'dynamic', format: 'jsonp', otherext: `h5_${version}`,
    'Tenger-Mhor': cursorNumber(record(runtime.staticMap).timestamp), callback,
  }).toString()
  return { url, uk, callback }
}

async function recentArticles(page: IPage, fetcher: typeof fetch, author: string) {
  const request = await creatorArticleRequest(fetcher, author)
  const payload = await capture(page, {
    origin: reader, path: '/webpage', method: 'GET', jsonpCallback: /^__jsonp\d{1,32}$/,
    matches: url => url.href === request.url.href,
  }, async (active) => {
    await active.evaluate(({ href, callback }) => {
      if (location.origin !== 'https://author.baidu.com' || Reflect.has(globalThis, callback)) {
        throw new Error('Baijiahao author document changed')
      }
      const script = document.createElement('script')
      Reflect.set(globalThis, callback, () => {})
      for (const event of ['load', 'error']) {
        script.addEventListener(event, () => {
          script.remove()
          Reflect.deleteProperty(globalThis, callback)
        }, { once: true })
      }
      script.src = href
      document.head.append(script)
    }, { href: request.url.href, callback: request.callback })
  })
  const data = record(payload.data)
  if (record(data.foe).is_need_foe) throw new Error('Baijiahao requires creator article verification')
  if (String(payload.errno) !== '0' || data.author_uk !== request.uk) throw new Error('Baijiahao returned a different creator’s articles')
  return list(data.list, 'Baijiahao creator posts').flatMap((value) => {
    const post = record(value)
    const item = record(post.itemData)
    if (post.showstatus !== 'publish' || item.type !== 'news') return []
    const url = URL.parse(text(item.url))
    const id = url?.searchParams.get('id')
    const title = text(item.title)
    const publishedAt = date(item.publish_at, 1000)
    if (!url || url.origin !== `https://${articleHost}` || url.username || url.password || url.pathname !== '/s'
      || url.searchParams.getAll('id').length !== 1 || !id || decimal(item.shoubai_c_articleid) !== id || !title || !publishedAt) {
      throw new Error('Invalid Baijiahao published article')
    }
    return [{ id, title, url: `https://${articleHost}/s?id=${id}`, publishedAt }]
  })
}

/** Latest articles from every Baijiahao creator followed by the connected Baidu reader account. */
export const baijiahaoFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: readerAccount,
  authPage: actor, networkOrigins: [reader, authors], maxRequests: 256,
  async read({ page, sessionFetch }) {
    if (!page || !sessionFetch) throw new FeedAuthRequiredError()
    const current = await actor.verifyActor(page)
    if (!current) throw new FeedAuthRequiredError()
    await verifyOwnDrawer(sessionFetch)
    const roster = await followedCreators(sessionFetch)
    const items = new Map<string, Awaited<ReturnType<typeof recentArticles>>[number]>()
    if (roster.length) {
      await page.goto(authorHome)
      if (!await page.evaluate(origin => location.origin === origin, authors)) throw new Error('Baijiahao author document changed')
      for (const author of roster) {
        for (const article of await recentArticles(page, sessionFetch, author)) items.set(article.id, article)
      }
    }
    await page.goto(readerAccount)
    if (await actor.verifyActor(page) !== current) throw new FeedAuthRequiredError()
    return [...items.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
  },
}

/** Read the first rendered recommendation page in provider order, keeping links with one Baijiahao article ID. */
export const readBaijiahaoRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Baijiahao recommendations require a platform window')
  for (let visit = 0; visit < 2; visit++) {
    if (visit) await page.goto(baiduReaderHome)
    for (let attempt = 0; attempt < 8; attempt++) {
      const result = await page.evaluate(() => {
        if (location.origin !== 'https://m.baidu.com' || location.pathname !== '/') return { status: 'different-page' }
        const cards = document.querySelectorAll('#wise-index-feed #tab_news_1 .news-list-wrapper .rec-item a[data-orilink]')
        if (!cards.length) return { status: 'pending' }
        return { status: 'ready', cards: Array.from(cards).slice(0, 60).map(card => ({
          url: card.getAttribute('data-orilink'),
          title: card.querySelector('.rn-h1, .rn-h2')?.textContent,
        })) }
      })
      if (result.status === 'different-page') throw new Error('Baidu did not open the recommendation homepage')
      if (result.status === 'pending') {
        await page.sleep(0.25)
        continue
      }
      const items = new Map<string, { id: string; title: string; url: string }>()
      for (const entry of list(result.cards, 'Baidu recommendations')) {
        const card = record(entry)
        const url = URL.parse(text(card.url))
        if (!url || !['http:', 'https:'].includes(url.protocol) || url.host !== articleHost
          || url.username || url.password || url.pathname !== '/s') continue
        const ids = url.searchParams.getAll('id')
        const id = ids.length === 1 ? decimal(ids[0]) : undefined
        const title = text(card.title).replace(/\s+/g, ' ').slice(0, 200)
        if (id && title && !items.has(id)) items.set(id, { id, title, url: 'https://' + articleHost + '/s?id=' + id })
      }
      if (!items.size) throw new Error('Baidu recommendations contained no verified Baijiahao articles')
      return [...items.values()]
    }
  }
  throw new Error('Baidu did not render its recommendation tab')
}
