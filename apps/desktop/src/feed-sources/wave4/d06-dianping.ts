/** First-party Dianping local discovery, selected note topics, and merchant ranking pages. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage, commerceCookieSessions } from './d06.ts'

const mobile = 'https://m.dianping.com'
const rankPath = '/rankinglist/index'
const rankingPattern = `https://m\\.dianping\\.com${rankPath}\\?[^#\\r\\n]{1,1000}`
const shopId = /^[A-Za-z0-9]{1,32}$/
const topicPath = '/webtopic/home'
const topicId = '[1-9][0-9]{0,17}'
const topicPattern = `(?:${topicId}|https://m\\.dianping\\.com${topicPath}\\?topicid=${topicId})`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

const readDiscover: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Dianping discoveries require the platform browser')
  return capturePage(page, {
    pageUrl: `${mobile}/`, apiOrigin: 'https://mapi.dianping.com', apiPath: '/mapi/mgw/growthlistfeeds',
    label: 'Dianping homepage discoveries',
    matches(_url, body) {
      const input = body && record(JSON.parse(body))
      return !!input && input.sourceId === 1 && input.pageStart === 0
        && typeof input.cityId === 'number' && Number.isSafeInteger(input.cityId) && input.cityId > 0
    },
    parse(payload) {
      const response = record(payload)
      const list = record(response?.result)?.feedsRecordDTOS
      if (response?.code !== 200 || !Array.isArray(list)) throw new Error('Dianping did not return its homepage discovery cards')
      const rows = list.flatMap((value) => {
        const card = record(value)
        const id = text(card?.bizId)
        const title = text(card?.title)
        const author = text(card?.userNickName)
        const href = text(card?.schema)
        const url = href && URL.parse(href)
        const type = url && url.searchParams.get('bizType')
        if (!id || !/^[1-9]\d{0,19}$/.test(id) || !title || !url || url.origin !== mobile || url.username || url.password
          || url.pathname !== `/ugcdetail/${id}` || !type || !/^[1-9]\d{0,3}$/.test(type)
          || url.searchParams.getAll('bizType').length !== 1) return []
        return [{ id: `ugc-${type}-${id}`, title, url: `${mobile}${url.pathname}?bizType=${type}`, ...(author && { summary: author }) }]
      })
      if (!rows.length) throw new Error('Dianping did not show recognizable homepage discovery cards')
      return { rows, more: false }
    },
  }, typeof args.limit === 'number' ? args.limit : 10)
}

const readTopic: LocalFeedReader = async ({ page, args }) => {
  const selection = text(args.topic)
  const id = selection && new RegExp(`^(?:https://m\\.dianping\\.com${topicPath}\\?topicid=)?(${topicId})$`).exec(selection)?.[1]
  if (!page || !id) throw new Error('Dianping topic posts require a valid topic and the platform browser')
  const limit = typeof args.limit === 'number' ? args.limit : 20
  let nextPage = 1
  return capturePage(page, {
    pageUrl: `${mobile}${topicPath}?topicid=${id}`, apiOrigin: mobile, apiPath: '/webtopic/api/topiccomment.bin',
    label: 'Dianping topic posts', authOrigin: 'https://account.dianping.com',
    matches(url) {
      const query = url.searchParams
      return query.getAll('topicId').length === 1 && query.get('topicId') === id && query.get('sortType') === '0'
        && query.get('page') === String(nextPage) && query.get('limit') === '20' && !query.has('mainId')
        && !query.has('shopId') && !query.has('feedType')
    },
    parse(payload) {
      const envelope = record(payload)
      const data = record(envelope?.data)
      const list = data?.topicContentList
      if (envelope?.code !== 200 || !Array.isArray(list) || typeof data?.isEnd !== 'boolean') {
        throw new Error('Dianping did not return the selected topic’s review cards')
      }
      const rows = list.flatMap((value) => {
        const row = record(value)
        const key = typeof row?.mainId === 'number' && Number.isSafeInteger(row.mainId) ? String(row.mainId) : text(row?.mainId)
        const type = typeof row?.feedType === 'number' && Number.isSafeInteger(row.feedType) ? String(row.feedType) : undefined
        const href = text(row?.jumpUrl)
        const url = href && URL.parse(href)
        const excerpt = text(row?.summary)
        const author = text(row?.authorName)
        if (!key || !new RegExp(`^${topicId}$`).test(key) || !type || !/^[1-9]\d{0,3}$/.test(type) || !excerpt
          || !url || url.origin !== mobile || url.username || url.password || url.pathname !== `/ugcdetail/${key}`
          || url.searchParams.getAll('bizType').length !== 1 || url.searchParams.get('bizType') !== type) return []
        return [{ id: `ugc-${type}-${key}`, title: excerpt.slice(0, 180), url: `${mobile}${url.pathname}?bizType=${type}`,
          summary: [author, excerpt].filter(Boolean).join(' · ') }]
      })
      if (list.length && !rows.length) throw new Error('Dianping topic posts could not be identified')
      if (!data.isEnd && data.nextPage !== nextPage + 1) throw new Error('Dianping returned an unexpected topic page')
      nextPage++
      return { rows, more: !data.isEnd }
    },
  }, limit)
}

const readRanking: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.board === 'string' && URL.parse(args.board)
  const key = input && input.searchParams.get('rankKey')
  if (!input || input.origin !== mobile || input.pathname !== rankPath || input.username || input.password || input.hash
    || !key || !/^[a-f0-9]{64}$/.test(key) || input.searchParams.getAll('rankKey').length !== 1) {
    throw new Error('Invalid Dianping ranking URL')
  }
  if (!page) throw new Error('Dianping rankings require the platform browser')
  const target = `${mobile}${rankPath}?rankKey=${key}`
  const limit = typeof args.limit === 'number' ? args.limit : 18
  await page.goto(target)
  const script = `(() => {
    if (location.origin === 'https://account.dianping.com' || location.origin === ${JSON.stringify(mobile)} && location.pathname.startsWith('/mlogin/')) {
      return { signedOut: true };
    }
    if (location.origin === 'https://verify.meituan.com') return { challenged: true };
    if (location.href !== ${JSON.stringify(target)}) return null;
    const state = document.querySelector('#app')?.__vue__?.$store?.state;
    const board = state?.baseInfo;
    const shops = state?.shopList;
    const ranks = [...document.querySelectorAll('.rankNum')];
    if (state?.rankKey !== ${JSON.stringify(key)} || !board || !Array.isArray(shops) || !ranks.length) return null;
    const rows = shops.slice(0, ${limit}).map((shop, index) => ({
      id: shop.shopUuid || shop.shopId,
      title: shop.shopName,
      branch: shop.shopBranchName,
      rank: ranks[index]?.textContent?.trim(),
    }));
    return { city: board.cityId, category: board.categoryName, region: board.regionName,
      name: board.rankName, sort: board.sortName, date: board.updateTime, rows };
  })()`
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = record(await page.evaluate<unknown>(script))
    if (result?.signedOut === true) throw new FeedAuthRequiredError()
    if (result?.challenged === true) throw new Error('Dianping requires verification in its browser window')
    const category = text(result?.category)
    const region = text(result?.region)
    const sort = text(result?.sort)
    const date = text(result?.date)
    const name = text(result?.name) ?? (category && sort ? `${category}${sort}榜` : undefined)
    if (typeof result?.city === 'number' && Number.isSafeInteger(result.city) && result.city > 0
      && name && category && region && Array.isArray(result.rows) && result.rows.length) {
      const seen = new Set<string>()
      return result.rows.map((value, index) => {
        const row = record(value)
        const id = typeof row?.id === 'number' && Number.isSafeInteger(row.id) ? String(row.id) : text(row?.id)
        const title = text(row?.title)
        const branch = text(row?.branch)
        const rank = index + 1
        if (!id || !shopId.test(id) || seen.has(id) || !title || row?.rank !== String(rank).padStart(2, '0')) {
          throw new Error('Dianping did not show matching shops and rank positions')
        }
        seen.add(id)
        return {
          id, title: branch ? `${title} (${branch})` : title, url: `${mobile}/shop/${id}`,
          summary: [region, category, name, date, `第 ${rank} 名`].filter(Boolean).join(' · '),
        }
      })
    }
    await page.wait(0.25)
  }
  throw new Error('Dianping did not return an identifiable selected ranking')
}

const discover: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous',
  args: { limit: 10 }, parameters: [{ name: 'limit' }], read: readDiscover,
}

const ranking: FeedCommand = {
  driver: 'local', browser: true, ...commerceCookieSessions.dianping,
  args: { limit: 18 }, parameters: [{ name: 'board', required: true }, { name: 'limit' }],
  input: { kind: 'url', argument: 'board', pattern: rankingPattern }, read: readRanking,
}
const topic: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous',
  args: { limit: 40 }, parameters: [{ name: 'topic', required: true }, { name: 'limit' }],
  input: { kind: 'community', argument: 'topic', pattern: topicPattern }, read: readTopic,
}

/** Dianping public discovery and selected topic posts, plus account-backed merchant ranking. */
export const wave4D06DianpingFeeds = [defineFeedSource('大众点评', 'https://www.dianping.com', { F1: discover, F3: topic, F4: ranking })]
