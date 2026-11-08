/** Consumer commerce, travel, and community feeds backed by the provider's web client. */
import { createHash } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { aliRankBoardPattern, readAliRankBoard } from './d06-ali-rank.ts'
import { capturePage, type PageRows, type Row } from './d06-capture.ts'
import { ctripArticlePattern, readCtripArticle } from './d06-ctrip-detail.ts'
import { ctripQuestionPattern, readCtripQuestion, searchCtripCommunity } from './d06-ctrip-search.ts'
import { jdAccountSession, jdFollowedStores } from './d06-jd.ts'
import { d06PddFeed } from './d06-pdd.ts'

export { capturePage } from './d06-capture.ts'

const goofish = 'https://www.goofish.com'
const goofishApi = 'https://h5api.m.goofish.com'
const dewu = 'https://www.dewu.com'
const dewuMobile = 'https://m.dewu.com'
const dewuTopicPath = '/h5-sociality/h5community/topic'
const dewuAuthorPath = '/h5-sociality/community/user-home-page/hybird/h5other/shareMiddle'
const dewuAuthorInput = '[A-Za-z0-9]{3,32}'
const tmall = 'https://www.tmall.com'
const ali1688 = 'https://www.1688.com'
const ali1688Api = 'https://h5api.m.1688.com'
const ali1688Rank = 'https://air.1688.com/kapp/1688-global/sales/ranking'
const vip = 'https://m.vip.com'
const vipHome = `${vip}/v3/index.html?f=MK02`
const vipFollowedBrands = `${vip}/v3/index.html#/pages/tabbar/favouriteList/favouriteList?type=1`
const vipRankingOrigin = 'https://mst.vip.com'
const vipRankingPath = '/JRgoE3iHuZV9-FaY6xjaGw.php'
const vipRankingBoard = 'https://mst\\.vip\\.com/JRgoE3iHuZV9-FaY6xjaGw\\.php\\?[A-Za-z0-9_.%=&,:+-]{1,320}'
const vipStorePath = '#/vipshop/list/pages/brandStore/brandStore'
const vipStoreId = '[A-Za-z0-9_-]{1,64}'
const vipProductPage = `${vip}/v3/index.html#/vipshop/productDetail/pages/productDetail/productDetail?goodsId=`
const dianping = 'https://m.dianping.com'
const aliFavorites = 'https://air.1688.com/kapp/1688-pc/favorites/shop?tab=attention&version=new'
const supplierInput = 'https://[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?\\.1688\\.com(?:/|/page/newofferlist\\.html?)?'
const supplierArrivalsPath = '/page/newofferlist.htm'
const heybox = 'https://www.xiaoheihe.cn'
const heyboxApi = 'https://api.xiaoheihe.cn'
const heyboxIdentityCookies = ['heybox_id', 'user_heybox_id'] as const
const heyboxSession = {
  authentication: 'required', authCookies: { url: heybox, names: [heyboxIdentityCookies, ['pkey', 'user_pkey']] },
} as const
/** Browser credentials shared by the same provider's search, account feeds, and details. */
export const commerceCookieSessions = {
  taobao: { authentication: 'required', authCookies: { url: 'https://shoucang.taobao.com', names: [['dnk', '_nk_', 'tracknick'], ['_l_g_', 'lgc']] } },
  jd: { authentication: 'required', authCookies: { url: 'https://t.jd.com', names: ['pin', 'thor'] } },
  dianping: { authentication: 'required', authCookies: { url: 'https://www.dianping.com', names: ['dper'] } },
  xianyu: { authentication: 'required', authCookies: { url: goofish, names: ['unb'] } },
  '1688': { authentication: 'required', authCookies: {
    url: 'https://gobuy.1688.com', names: ['__cn_logon_id__'],
    async verifyActor(fetcher: typeof fetch, origin: string) {
      const response = await fetcher(new URL('/pc/base/account?callback=cantiluneFeedActor', origin))
      if (!response.ok) throw new Error('1688 did not verify the current account')
      const body = (await response.text()).trim()
      const json = /^cantiluneFeedActor\(([\s\S]*)\);?$/.exec(body)?.[1]
      const account = json ? record(JSON.parse(json)) : undefined
      const actor = id(record(account?.model)?.userId)
      if (account?.success !== true || !actor) throw new Error('1688 did not verify the current account')
      return actor
    },
  } },
} as const
const numericId = '[1-9][0-9]{0,19}'
const idPattern = new RegExp(`^${numericId}$`)
const queryPattern = '[^\\r\\n]{1,100}'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function id(value: unknown): string | undefined {
  const candidate = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : string(value)
  return candidate && idPattern.test(candidate) ? candidate : undefined
}

function pageLimit(args: Readonly<Record<string, unknown>>): number {
  return typeof args.limit === 'number' ? args.limit : 20
}

function requiredPage(page: IPage | null): IPage {
  if (!page) throw new Error('Feed requires the platform browser')
  return page
}

function checkedRows(rows: unknown, parse: (value: unknown) => Row | undefined, label: string): Row[] {
  if (!Array.isArray(rows)) throw new Error(`Unexpected ${label} list response`)
  const result: Row[] = rows.flatMap((value) => {
    const row = parse(value)
    return row ? [row] : []
  })
  if (rows.length && !result.length) throw new Error(`Unexpected ${label} item fields`)
  return result
}

function mtop(payload: unknown, label = 'Goofish'): Record<string, unknown> {
  const envelope = record(payload)
  const code = Array.isArray(envelope?.ret) ? string(envelope.ret[0])?.split('::')[0] : undefined
  if (code === 'FAIL_SYS_SESSION_EXPIRED' || code === 'FAIL_SYS_USER_NOT_LOGIN' || code === 'FAIL_SYS_NEED_LOGIN') {
    throw new FeedAuthRequiredError()
  }
  if (code !== 'SUCCESS') throw new Error(`${label} rejected the read request`)
  const data = record(envelope?.data)
  if (!data) throw new Error(`Unexpected ${label} response data`)
  return data
}

function goofishItem(value: unknown): Row | undefined {
  const item = record(value)
  const itemId = id(item?.id ?? item?.itemId)
  const title = string(item?.title)
  if (!itemId || !title) return undefined
  return { id: itemId, title, url: `${goofish}/item?id=${itemId}` }
}

function goofishRows(payload: unknown, mode: 'home' | 'seller' | 'favorites'): PageRows {
  const data = mtop(payload)
  if (typeof data.nextPage !== 'boolean') throw new Error('Unexpected Goofish pagination')
  const rows = mode === 'favorites'
    ? checkedRows(data.items, goofishItem, 'Goofish favorites')
    : checkedRows(data.cardList, (value) => {
      const card = record(record(value)?.cardData)
      return mode === 'home'
        ? goofishItem({ itemId: card?.itemId, title: record(card?.titleSummary)?.text })
        : goofishItem(card)
    }, 'Goofish listings')
  return { rows, more: data.nextPage }
}

function heyboxResult(payload: unknown): Record<string, unknown> {
  const envelope = record(payload)
  if (envelope?.status === 'login') throw new FeedAuthRequiredError()
  if (envelope?.status === 'show_captcha') throw new Error('Heybox requires verification in its browser window')
  const result = record(envelope?.result)
  if (envelope?.status !== 'ok' || !result) throw new Error('Heybox rejected the community request')
  return result
}

function heyboxItem(value: unknown): Row | undefined {
  const post = record(value)
  const postId = id(post?.linkid ?? post?.link_id ?? post?.id)
  const title = string(post?.title) ?? string(post?.description)
  if (!postId || !title) return undefined
  const seconds = post?.create_at
  const time = typeof seconds === 'number' && seconds > 0 && seconds < 10_000_000_000
    ? new Date(seconds * 1000).toISOString() : undefined
  return { id: postId, title, url: `${heybox}/app/bbs/link/${postId}`, ...(time && { time }) }
}

function heyboxRows(payload: unknown, mode: 'home' | 'topic' | 'author' | 'favorites', request: URL): PageRows {
  const data = heyboxResult(payload)
  if (mode === 'favorites') {
    if (data.has_next !== '1' && data.has_next !== '0' && typeof data.has_next !== 'boolean') {
      throw new Error('Unexpected Heybox favorites pagination')
    }
    if (!Array.isArray(data.links)) throw new Error('Unexpected Heybox favorites list')
    const visible: unknown[] = data.links.filter((value) => {
      const deleted = record(value)?.is_deleted
      return deleted !== true && deleted !== 1 && deleted !== '1'
    })
    return {
      rows: checkedRows(visible, value => heyboxItem(record(value)?.link), 'Heybox favorites'),
      more: data.has_next === '1' || data.has_next === true,
    }
  }
  const list = mode === 'author' ? data.post_links : data.links
  const visible = mode === 'home' && Array.isArray(list) ? list.filter(value => record(value)?.content_type !== 18) : list
  const rows = checkedRows(visible, heyboxItem, 'Heybox posts')
  const total = typeof data.total_page === 'string' ? Number(data.total_page) : data.total_page
  const offset = Number(request.searchParams.get('offset'))
  return {
    rows, more: rows.length > 0 && (mode !== 'author' || (typeof total === 'number' && total > offset / 30)),
  }
}

function mtopRequest(url: URL, requestBody: string | undefined): Record<string, unknown> | undefined {
  const data = url.searchParams.get('data') ?? new URLSearchParams(requestBody).get('data')
  if (!data) return undefined
  const value: unknown = JSON.parse(data)
  return record(value)
}

const readGoofishHome: LocalFeedReader = async ({ page, args }) => capturePage(requiredPage(page), {
  pageUrl: `${goofish}/`, apiOrigin: goofishApi, apiPath: '/h5/mtop.taobao.idlehome.home.webpc.feed/1.0',
  label: 'Goofish recommendations',
  matches: (url, body) => {
    const request = mtopRequest(url, body)
    return request?.machId === '' && request.pageSize === 30
  },
  parse: payload => goofishRows(payload, 'home'),
}, pageLimit(args))

const readGoofishFavorites: LocalFeedReader = async ({ page, args }) => capturePage(requiredPage(page), {
  pageUrl: `${goofish}/collection`, apiOrigin: goofishApi, apiPath: '/h5/mtop.taobao.idle.web.favor.item.list/1.0',
  label: 'Goofish favorites', auth: true, authOrigin: 'https://login.goofish.com',
  matches: (url, body) => mtopRequest(url, body)?.type === 'DEFAULT',
  parse: payload => goofishRows(payload, 'favorites'),
}, pageLimit(args))

const readGoofishSeller: LocalFeedReader = async ({ page, args }) => {
  const seller = id(args.user)
  if (!seller) throw new Error('Invalid Goofish seller ID')
  return capturePage(requiredPage(page), {
    pageUrl: `${goofish}/personal?userId=${seller}`, apiOrigin: goofishApi, apiPath: '/h5/mtop.idle.web.xyh.item.list/1.0',
    label: 'Goofish seller',
    matches: (url, body) => id(mtopRequest(url, body)?.userId) === seller,
    parse: payload => goofishRows(payload, 'seller'),
  }, pageLimit(args))
}

const readGoofishItem: LocalFeedReader = async ({ page, args }) => {
  const itemId = id(args.item)
  if (!itemId) throw new Error('Invalid Goofish item ID')
  const pageUrl = `${goofish}/item?id=${itemId}`
  return capturePage(requiredPage(page), {
    pageUrl, apiOrigin: goofishApi, apiPath: '/h5/mtop.taobao.idle.pc.detail/1.0', label: 'Goofish item',
    parse: (payload) => {
      const item = record(mtop(payload).itemDO)
      const title = string(item?.title)
      const content = string(item?.desc)
      if (id(item?.itemId) !== itemId || !title || !content) throw new Error('Goofish item has no matching description')
      return { rows: [{ id: itemId, title, url: pageUrl, content }], more: false }
    },
  }, 1)
}

const read1688Follows: LocalFeedReader = async ({ page, args }) => {
  let seen = 0
  return capturePage(requiredPage(page), {
    pageUrl: aliFavorites,
    apiOrigin: 'https://h5api.m.1688.com',
    apiPath: '/h5/mtop.cbu.pc.favorite.api.supplier.queryfavoritesuppliers/1.0',
    label: '1688 followed suppliers', auth: true, authOrigin: 'https://login.taobao.com', jsonp: true,
    matches: (url, body) => mtopRequest(url, body)?.relation === 'attention',
    advance: `(() => {
      const button = document.querySelector('li[title="下一页"]:not([aria-disabled="true"]) button:not(:disabled)');
      if (button) button.click();
    })()`,
    parse: (payload) => {
      const data = mtop(payload, '1688')
      const list = data.supplierModelList
      const total = data.totalCount
      if (!Array.isArray(list) || typeof total !== 'number' || total < 0 || !Number.isSafeInteger(total)) {
        throw new Error('Unexpected 1688 supplier pagination')
      }
      const rows = checkedRows(list, (value) => {
        const supplier = record(value)
        const member = string(supplier?.memberId) ?? id(supplier?.memberId)
        const title = string(supplier?.companyName)
        const address = string(supplier?.companyUrl)
        if (!member || !title || !address || !URL.canParse(address, aliFavorites)) return undefined
        const url = new URL(address, aliFavorites)
        if (url.protocol === 'http:') url.protocol = 'https:'
        if (url.protocol !== 'https:' || !url.hostname.endsWith('.1688.com') || url.username || url.password || url.port) return undefined
        return { id: member, title, url: url.href }
      }, '1688 followed suppliers')
      seen += list.length
      return { rows, more: seen < total }
    },
  }, pageLimit(args))
}

const read1688Arrivals: LocalFeedReader = async ({ page, args }) => {
  const supplier = string(args.supplier)
  if (!supplier || !new RegExp(`^${supplierInput}$`).test(supplier)) throw new Error('Invalid 1688 supplier URL')
  const target = new URL(supplierArrivalsPath, supplier)
  let memberId: string | undefined
  return capturePage(requiredPage(page), {
    pageUrl: target.href, apiOrigin: 'https://h5api.m.1688.com',
    apiPath: '/h5/mtop.alibaba.alisite.cbu.server.moduleasyncservice/1.0',
    label: '1688 supplier new arrivals', jsonp: true, authOrigin: 'https://login.taobao.com',
    initialize: async (browser) => {
      const identity = await browser.evaluate<unknown>(`(() => {
        const data = window.pageData?.globalData;
        return document.title.trim() === '新品专区' && ['newofferlist.htm', 'newofferlist.html'].includes(data?.pagePath)
          && data?.domain === location.hostname ? data.memberId : null;
      })()`)
      memberId = string(identity)
      if (!memberId || !/^[A-Za-z0-9_-]{2,80}$/.test(memberId)) throw new Error('1688 did not identify the selected supplier')
    },
    matches: (url, body) => {
      const request = mtopRequest(url, body)
      const params = string(request?.params)
      if (request?.componentKey !== 'wp_pc_new_product_list' || !params) return false
      const data = record(JSON.parse(params))
      return data?.memberId === memberId && record(data?.appdata)?.sortType === 'gmt_create'
    },
    parse: (payload) => {
      const envelope = mtop(payload, '1688')
      const data = record(envelope.data)
      if ((envelope.success !== true && envelope.success !== 'true') || !data) throw new Error('1688 rejected the supplier arrivals request')
      const rows = checkedRows(data.offerModuleList, (value) => {
        const offer = record(value)
        const offerId = id(offer?.id)
        const title = string(offer?.subject)
        const href = string(offer?.offerDetailUrl)
        if (!offerId || !title || !href || !URL.canParse(href)) return undefined
        const url = new URL(href)
        if (!['https://m.1688.com', 'https://detail.1688.com'].includes(url.origin) || url.pathname !== `/offer/${offerId}.html`
          || url.username || url.password) return undefined
        const created = string(offer?.gmtCreate)
        const time = created && /^20\d\d-[01]\d-[0-3]\d [0-2]\d:[0-5]\d:[0-5]\d$/.test(created) ? created : undefined
        return { id: offerId, title, url: `https://detail.1688.com/offer/${offerId}.html`, ...(time && { time }) }
      }, '1688 supplier arrivals')
      const more = record(data.appdata)?.hasMore
      return { rows, more: more === true || more === 'true' }
    },
  }, pageLimit(args))
}

function dianpingRow(value: unknown): Row | undefined {
  const event = record(value)
  const main = id(event?.mainId)
  if (!event || !main) return undefined
  const place = string(record(event.poi)?.name)
  const content = string(event.content)
  let url: string
  let action: string
  switch (event.feedType) {
    case 101: url = `${dianping}/ugcdetail/${main}?sceneType=0&bizType=1`; action = '发布点评'; break
    case 131: url = `${dianping}/ugcdetail/${main}?sceneType=0&bizType=29`; action = '发布点评'; break
    case 1101: url = `${dianping}/ugcdetail/${main}?sceneType=0&bizType=3`; action = '签到'; break
    case 4208: url = `${dianping}/cityinsight/${main}`; action = '发布攻略'; break
    default: return undefined
  }
  return { id: `${String(event.feedType)}:${main}`, title: `${action} ${place ?? content?.slice(0, 120) ?? main}`, url, ...(content && { content }) }
}

const readDianpingCreator: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  const user = id(args.user)
  if (!user || !sessionFetch) throw new Error('Dianping creator updates require a user ID and the platform browser')
  const browser = requiredPage(page)
  const pageUrl = `${dianping}/userprofile/${user}`
  await browser.goto(pageUrl)
  const current = await browser.evaluate<unknown>('location.href')
  if (typeof current !== 'string' || !URL.canParse(current)) throw new Error('Cannot verify the Dianping profile')
  const url = new URL(current)
  if (url.origin === dianping && url.pathname.startsWith('/mlogin/')) throw new FeedAuthRequiredError()
  if (url.origin !== dianping || url.pathname !== `/userprofile/${user}`) throw new Error('Dianping opened a different page')
  const response = await sessionFetch(`${dianping}/member/ajax/NobleUserFeeds?userId=${user}`)
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Dianping creator updates returned HTTP ${response.status}`)
  const payload: unknown = await response.json()
  const envelope = record(payload)
  if (envelope?.code !== 0) throw new Error('Dianping rejected the creator activity request')
  return checkedRows(envelope.data, dianpingRow, 'Dianping creator activity')
}

function readHeybox(mode: 'home' | 'topic' | 'author' | 'favorites'): (context: Parameters<LocalFeedReader>[0]) => Promise<Row[]> {
  return async ({ page, args }) => {
    const selected = id(args.resource)
    if ((mode === 'topic' || mode === 'author') && !selected) throw new Error('Invalid Heybox topic or user ID')
    const routes = {
      home: ['/app/bbs/home', '/bbs/app/feeds'],
      topic: [`/app/topic/link/${selected}`, '/bbs/app/topic/feeds'],
      author: [`/app/user/profile/${selected}`, '/bbs/app/profile/user/link/list_v2'],
      favorites: ['/app/user/favour/content', '/bbs/app/profile/fav/folder/v2/links'],
    } as const
    const [path, apiPath] = routes[mode]
    const matches = mode === 'author' ? (url: URL) => url.searchParams.get('userid') === selected && url.searchParams.get('list_type') === 'article'
      : mode === 'topic' ? (url: URL) => url.searchParams.get('topic_id') === selected
        : undefined
    return capturePage(requiredPage(page), {
      pageUrl: `${heybox}${path}`, apiOrigin: heyboxApi, apiPath, label: `Heybox ${mode}`,
      auth: mode === 'favorites', ...(matches && { matches }),
      parse: (payload, request) => heyboxRows(payload, mode, request),
    }, pageLimit(args))
  }
}

function heyboxFollowingRows(payload: unknown): PageRows {
  const envelope = record(payload)
  if (envelope?.status === 'login') throw new FeedAuthRequiredError()
  const count = record(envelope?.follow_cnt)?.follow_num
  if (envelope?.status !== 'ok' || !Number.isSafeInteger(count) || !Array.isArray(envelope.follow_list)
    || count !== envelope.follow_list.length) throw new Error('Unexpected Heybox following roster')
  const rows = checkedRows(envelope.follow_list, (value) => {
    const account = record(value)
    const user = id(account?.userid)
    const title = string(account?.username)
    if (!user || !title) return undefined
    const seconds = account?.last_event_at
    const time = typeof seconds === 'number' && seconds > 0 && seconds < 10_000_000_000
      ? new Date(seconds * 1000).toISOString() : undefined
    return { id: user, title, url: `${heybox}/app/user/profile/${user}`, ...(time && { time }) }
  }, 'Heybox following')
  return { rows: rows.sort((left, right) => (right.time ?? '').localeCompare(left.time ?? '')), more: false }
}

const readHeyboxFollowing: LocalFeedReader = async (context) => {
  const page = requiredPage(context.page)
  await page.goto(`${heybox}/app/bbs/home`)
  const current = await page.evaluate<unknown>(`(() => {
    if (location.origin !== ${JSON.stringify(heybox)}) return null;
    const cookies = new Map(document.cookie.split('; ').map(value => {
      const index = value.indexOf('=');
      return [value.slice(0, index), value.slice(index + 1)];
    }));
    const keys = ${JSON.stringify(heyboxIdentityCookies)};
    return keys.map(key => cookies.get(key)).find(value => /^[1-9][0-9]{0,19}$/.test(value ?? '')) ?? '';
  })()`)
  if (current === '') throw new FeedAuthRequiredError()
  const owner = id(current)
  if (!owner) throw new Error('Heybox did not show the current account')
  const authors = await capturePage(page, {
    pageUrl: `${heybox}/app/user/follow/following/${owner}`,
    apiOrigin: heyboxApi, apiPath: '/bbs/app/profile/following/list',
    label: 'Heybox following roster', auth: true,
    matches: url => url.searchParams.get('userid') === owner,
    parse: heyboxFollowingRows,
  }, 4)
  const posts = new Map<string, Row>()
  const readAuthor = readHeybox('author')
  for (const author of authors) {
    for (const post of await readAuthor({ ...context, args: { resource: author.id, limit: 8 } })) {
      posts.set(post.id, { ...post, summary: author.title })
    }
  }
  return [...posts.values()].sort((left, right) => (right.time ?? '').localeCompare(left.time ?? '')).slice(0, pageLimit(context.args))
}

const readHeyboxHot: LocalFeedReader = async ({ page, args }) => capturePage(requiredPage(page), {
  pageUrl: `${heybox}/app/search`, apiOrigin: heyboxApi, apiPath: '/bbs/app/api/search/welcome_page/v2',
  label: 'Heybox hot search',
  parse: (payload) => {
    const lists = heyboxResult(payload).Lists
    if (!Array.isArray(lists)) throw new Error('Missing Heybox search rankings')
    const rank = lists.map(record).find(list => list?.tab_type === 'fusion' && list.is_hot === true)
    const rows = checkedRows(rank?.items, (value) => {
      const title = string(record(value)?.text)
      return title ? { id: title, title, url: `${heybox}/app/search/list?q=${encodeURIComponent(title)}` } : undefined
    }, 'Heybox hot search')
    return { rows, more: false }
  },
}, pageLimit(args))

const readHeyboxSearch: LocalFeedReader = async ({ page, args }) => {
  const query = string(args.query)
  if (!query) throw new Error('Heybox search requires a query')
  const queryString = new URLSearchParams({ q: query, search_type: 'link' })
  return capturePage(requiredPage(page), {
    pageUrl: `${heybox}/app/search/list?${queryString}`, apiOrigin: heyboxApi, apiPath: '/bbs/app/api/general/search/v1',
    label: 'Heybox post search',
    matches: url => url.searchParams.get('q') === query && url.searchParams.get('search_type') === 'link',
    parse: (payload) => {
      const hits = heyboxResult(payload).items
      if (!Array.isArray(hits)) throw new Error('Missing Heybox search results')
      const posts: unknown[] = hits.filter(hit => record(hit)?.type === 'link')
      const rows = checkedRows(posts, hit => heyboxItem(record(hit)?.info), 'Heybox post search')
      return { rows, more: posts.length > 0 }
    },
  }, pageLimit(args))
}

const readHeyboxPost: LocalFeedReader = async ({ page, args }) => {
  const postId = id(args.item)
  if (!postId) throw new Error('Invalid Heybox post ID')
  return capturePage(requiredPage(page), {
    pageUrl: `${heybox}/app/bbs/link/${postId}`, apiOrigin: heyboxApi, apiPath: '/bbs/app/link/tree',
    label: 'Heybox post',
    matches: url => url.searchParams.get('link_id') === postId,
    parse: (payload) => {
      const post = record(heyboxResult(payload).link)
      const row = heyboxItem(post)
      const raw = string(post?.text)
      if (row?.id !== postId || !raw) throw new Error('Missing matching Heybox post body')
      const blocks: unknown = JSON.parse(raw)
      if (!Array.isArray(blocks)) throw new Error('Unexpected Heybox post body')
      const content = blocks.flatMap((value) => {
        const block = record(value)
        const text = string(block?.text)
        return block?.type === 'text' && text ? [text] : []
      }).join('\n\n')
      if (!content) throw new Error('Heybox did not return a readable post body')
      return { rows: [{ ...row, content }], more: false }
    },
  }, 1)
}

const readDewuHot: LocalFeedReader = async ({ page, args }) => {
  const browser = requiredPage(page)
  const target = `${dewu}/community`
  const limit = Math.min(pageLimit(args), 32)
  await browser.goto(target)
  const snapshot = `(() => {
    if (location.origin + location.pathname !== ${JSON.stringify(target)}) return null;
    const section = [...document.querySelectorAll('article')].find(
      node => node.querySelector('p.title')?.textContent.trim() === '热门动态');
    if (!section) return null;
    const cards = [...section.querySelectorAll('wc-waterfall > .card')];
    return cards.slice(0, 32).flatMap(card => {
      // The site's card click handler uses the ID from its React component props.
      const key = Object.getOwnPropertyNames(card).find(name => name.startsWith('__reactInternalInstance$') || name.startsWith('__reactFiber$'));
      const props = key && card[key]?.return?.memoizedProps;
      const item = props?.item;
      const title = card.querySelector('.card-title')?.textContent.trim();
      const author = card.querySelector('.author-name')?.textContent.trim();
      if (!title || title !== item?.dynamicTitle || author !== item?.authorName) return [];
      return [{ id: item.contentId, index: props.index, title: title.slice(0, 512), author: author?.slice(0, 120) }];
    });
  })()`
  for (let attempt = 0; attempt < 4; attempt++) {
    const values: unknown = await browser.evaluate(snapshot)
    if (Array.isArray(values) && values.length) {
      const ordered = values.flatMap((value) => {
        const card = record(value)
        const contentId = id(card?.id)
        const title = string(card?.title)
        const author = string(card?.author)
        const index = card?.index
        if (!contentId || !title || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= 32) return []
        return [{ index, row: {
          id: contentId, title, url: `https://m.dewu.com/rn-activity/community-share?trendId=${contentId}`,
          ...(author && { summary: author }),
        } }]
      }).sort((left, right) => left.index - right.index)
      if (ordered.length) return [...new Map(ordered.map(item => [item.row.id, item.row])).values()].slice(0, limit)
    }
    if (attempt < 3) await browser.wait(1)
  }
  throw new Error('Dewu did not show recognizable community hot posts')
}

const readDewuAuthor: LocalFeedReader = async ({ page, args }) => {
  const user = string(args.author)
  if (!user || !new RegExp(`^${dewuAuthorInput}$`).test(user)) throw new Error('Invalid Dewu author ID')
  const target = new URL(dewuAuthorPath, dewuMobile)
  target.search = new URLSearchParams({ shareId: user, source: 'homePage', userId: user }).toString()
  return capturePage(requiredPage(page), {
    pageUrl: target.href, apiOrigin: 'https://app.dewu.com', apiPath: '/sns-rec/v1/common/h5/uhomepage/contents',
    label: 'Dewu creator posts',
    async initialize(browser) {
      const identity: unknown = await browser.evaluate(`(() => {
        const page = document.querySelector('script#__NEXT_DATA__');
        const data = page?.textContent ? JSON.parse(page.textContent) : null;
        const props = data?.props?.pageProps;
        if (data?.query?.userId !== ${JSON.stringify(user)} || data.query.shareId !== ${JSON.stringify(user)}
          || props?.userHashIdData?.code !== 200 || props.userHashIdData.data !== props.userHashId) return null;
        return props.userHashId;
      })()`)
      if (!id(identity)) throw new Error('Dewu did not identify the selected creator')
    },
    parse(payload) {
      const response = record(payload)
      const data = record(response?.data)
      const author = string(record(data?.userInfo)?.userName)
      if ((response?.code !== 200 && response?.status !== 200) || !author || !Array.isArray(data?.list)) {
        throw new Error('Dewu did not return creator posts')
      }
      const rows = checkedRows(data.list, (value) => {
        const row = record(value)
        const contentId = id(record(row?.content)?.contentId)
        const title = string(row?.title)
        const postAuthor = string(record(row?.userInfo)?.userName)
        if (!contentId || !title || postAuthor !== author) return
        return { id: contentId, title, summary: author, url: `${dewuMobile}/rn-activity/community-share?trendId=${contentId}` }
      }, 'Dewu creator posts')
      return { rows, more: false }
    },
  }, Math.min(pageLimit(args), 20))
}

const readDewuTopic: LocalFeedReader = async ({ fetch, args }) => {
  const topic = id(args.topic)
  if (!topic) throw new Error('Invalid Dewu topic ID')
  const target = `${dewuMobile}${dewuTopicPath}?tagId=${topic}`
  const html = await fetch(target, { headers: { accept: 'text/html' } })
  if (!html.ok) throw new Error(`Dewu topic returned HTTP ${html.status}`)
  const raw = /<script\b[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(await html.text())?.[1]
  if (!raw) throw new Error('Dewu topic data unavailable')
  const state = record(JSON.parse(raw))
  const props = record(record(state?.props)?.pageProps)
  const response = record(props?.getData)
  const data = record(response?.data)
  const topicName = string(record(data?.detail)?.tagName)
  if (state?.page !== '/h5community/topic' || id(record(state.query)?.tagId) !== topic
    || id(record(data?.detail)?.tagId) !== topic || response?.code !== 200 || !topicName) {
    throw new Error('Dewu did not return the selected topic')
  }
  return checkedRows(data?.hotList, (value) => {
    const feed = record(record(value)?.feed)
    const item = record(feed?.content)
    const contentId = id(item?.contentId)
    const title = string(item?.title) ?? string(item?.feedTitle) ?? string(item?.recTitle)
    if (!contentId || !title || item?.showStatus !== 3 || item.isSupportShare !== true) return
    const content = string(item.content)
    const seconds = item.createAt
    const time = typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 && seconds < 1e11
      ? new Date(seconds * 1000).toISOString() : undefined
    return { id: contentId, title, url: `${dewuMobile}/rn-activity/community-share?trendId=${contentId}`,
      summary: topicName, ...(time && { time }), ...(content && { content }) }
  }, 'Dewu topic posts').slice(0, Math.min(pageLimit(args), 20))
}

const readJdHome: LocalFeedReader = async ({ page, args }) => capturePage(requiredPage(page), {
  pageUrl: 'https://www.jd.com/', apiOrigin: 'https://api.m.jd.com', apiPath: '/',
  auth: true, authOrigin: 'https://passport.jd.com', label: 'JD homepage recommendations',
  matches(url) {
    if (url.searchParams.get('functionId') !== 'pc_home_feed') return false
    const body = url.searchParams.get('body')
    const params = body ? record(JSON.parse(body)) : undefined
    return params?.source === 'pc-home' && params.page === 1 && params.kuangjia === 1 && params.notJsonp === true
  },
  parse(payload) {
    const data = record(payload)
    if (data?.success !== true || data.__$$backupCall || data.code || !Array.isArray(data.feedList)) {
      throw new Error('JD did not return its native recommendation list')
    }
    const items = data.feedList.filter((value) => {
      const item = record(value)
      return item?.type === null || item?.type === 0
    })
    const rows = checkedRows(items, (value) => {
      const item = record(value)
      const sku = id(item?.sku)
      const title = string(item?.t)
      return sku && title ? { id: sku, title, url: `https://item.jd.com/${sku}.html` } : undefined
    }, 'JD recommendations')
    if (!rows.length) throw new Error('JD did not show recommendation products')
    return { rows, more: false }
  },
}, Math.min(pageLimit(args), 25))

const readTmallHome: LocalFeedReader = async ({ page, args }) => {
  const browser = requiredPage(page)
  return capturePage(browser, {
    pageUrl: `${tmall}/`, apiOrigin: 'https://h5api.m.tmall.com', apiPath: '/h5/mtop.relationrecommend.wirelessrecommend.recommend/2.0/',
    auth: true, authOrigin: 'https://login.taobao.com', label: 'Tmall homepage recommendations', jsonp: true,
    async initialize(page) {
      const stateScript = `(() => {
        if (location.origin !== ${JSON.stringify(tmall)}) return 'unknown';
        const nav = document.querySelector('.site-nav .site-nav-login');
        if (nav?.querySelector('.site-nav-login-info-nick')?.textContent.trim()) return 'signed-in';
        if (nav?.querySelector('.site-nav-sign a[href*="login.taobao.com"]')) return 'signed-out';
        return 'unknown';
      })()`
      let signedOut = false
      for (let attempt = 0; attempt < 4; attempt++) {
        const state: unknown = await page.evaluate(stateScript)
        if (state === 'signed-in') return
        signedOut = state === 'signed-out'
        if (attempt < 3) await page.wait(0.5)
      }
      if (signedOut) throw new FeedAuthRequiredError()
      throw new Error('Cannot verify the Tmall homepage account')
    },
    matches: (url, body) => {
      const request = mtopRequest(url, body)
      if (request?.appId !== '30986' || typeof request.params !== 'string') return false
      const params = record(JSON.parse(request.params))
      return params?.pageNum === 0 && params.isFirstPage === true
    },
    parse(payload) {
      const rows = checkedRows(mtop(payload, 'Tmall homepage recommendations').result, (value) => {
        const product = record(value)
        const itemId = id(product?.nid)
        const title = string(product?.title)
        const raw = string(product?.click_url)
        const link = raw && URL.parse(raw, tmall)
        if (!itemId || !title || product?.pcCardType !== 'item' || !link || link.username || link.password
          || !['https://item.taobao.com', 'https://detail.tmall.com'].includes(link.origin)
          || link.pathname !== '/item.htm' || link.searchParams.get('id') !== itemId) return undefined
        return { id: itemId, title, url: `${link.origin}/item.htm?id=${itemId}` }
      }, 'Tmall homepage recommendations')
      return { rows, more: false }
    },
  }, pageLimit(args))
}

const read1688Home: LocalFeedReader = async ({ page, args }) => capturePage(requiredPage(page), {
  pageUrl: `${ali1688}/`, apiOrigin: ali1688Api, apiPath: '/h5/mtop.relationrecommend.wirelessrecommend.recommend/2.0/',
  label: '1688 homepage recommendations', jsonp: true,
  matches: (url, body) => {
    const request = mtopRequest(url, body)
    const params = record(request?.params)
    return request?.appId === '42435' && params?.serviceName === 'iRecommendService'
      && params.tab === 'index_smartui_v2' && params.scene === 'index_pc' && params.pageIndex === '1'
  },
  parse(payload) {
    const rows = checkedRows(mtop(payload, '1688 homepage recommendations').result, (value) => {
      const offer = record(value)
      const offerId = id(offer?.offerId)
      const raw = string(offer?.detailUrl)
      const link = raw && URL.parse(raw)
      if (!offerId || offer?.isOffer !== true || offer.cardType !== 'smartui_home_guess_offer_new_v2'
        || !link || link.origin !== 'https://detail.1688.com' || link.username || link.password
        || link.pathname !== `/offer/${offerId}.html` || !Array.isArray(offer.uiList)) return undefined
      const block = offer.uiList.map(record).find(item => item?.type === 'iconTitleCard')
      const part = Array.isArray(block?.valueList) && block.valueList.map(record).find(item => item?.componentType === 'iconTitleCard')
      const title = part && string(record(part.value)?.title)
      return title ? { id: offerId, title, url: link.origin + link.pathname } : undefined
    }, '1688 homepage recommendations')
    return { rows, more: false }
  },
}, pageLimit(args))

function rank1688Name(value: string | null): string | undefined {
  if (value === 'Most_Popular') return '全网销量榜'
  if (value === 'New_Arrivals') return '发现新品'
  if (value === 'TRENDING') return '飙升趋势榜'
  return undefined
}

const read1688Rank: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.board === 'string' && URL.parse(args.board)
  if (!input || input.origin + input.pathname !== ali1688Rank || input.username || input.password || input.hash) {
    throw new Error('Invalid 1688 product ranking URL')
  }
  const rankingName = input.searchParams.get('rankingName')
  const title = rank1688Name(rankingName)
  const category = id(input.searchParams.get('cateId'))
  const level = input.searchParams.get('cateLevel')
  if (!title || !rankingName || !category || !/^[123]$/.test(level ?? '') || input.searchParams.get('platform') !== 'cbu'
    || input.searchParams.get('countryCode') !== 'CN') throw new Error('Invalid 1688 China product ranking selection')
  const selected = new URL(ali1688Rank)
  selected.search = new URLSearchParams({ rankingName, countryCode: 'CN', platform: 'cbu', cateId: category, cateLevel: String(level) }).toString()
  return capturePage(requiredPage(page), {
    pageUrl: selected.href, apiOrigin: ali1688Api, apiPath: '/h5/mtop.cbu.global.marketing.ranking.offer.list/1.0/',
    label: '1688 China product ranking',
    matches: (url, body) => {
      const request = mtopRequest(url, body)
      return request?.rankingName === rankingName && request.countryCode === 'CN' && request.platform === 'cbu'
        && request.cateId === category && String(request.cateLevel) === level && request.pageNo === 1
    },
    parse(payload) {
      const data = mtop(payload, '1688 China product ranking')
      if (data.failure !== 'false' || !Array.isArray(data.data)) throw new Error('Unexpected 1688 ranking results')
      const rows: Row[] = []
      for (const [index, value] of data.data.entries()) {
        const product = record(value)
        const offerId = id(product?.offerId)
        const offerTitle = string(product?.title)
        if (!offerId || !offerTitle) continue
        rows.push({ id: offerId, title: offerTitle, url: `https://detail.1688.com/offer/${offerId}.html`,
          summary: `${title} · 中国 · 第 ${index + 1} 位` })
      }
      if (data.data.length && !rows.length) throw new Error('Unexpected 1688 ranking product fields')
      return { rows, more: false }
    },
  }, pageLimit(args))
}

const readVipFollowedBrands: LocalFeedReader = async ({ page, args }) => capturePage(requiredPage(page), {
  pageUrl: vipFollowedBrands, apiOrigin: 'https://mapi.vip.com', apiPath: '/vips-mobile/rest/fav/wx/brand/subscribe/rank',
  label: 'Vipshop followed brands', auth: true, authOrigin: 'https://mlogin.vip.com',
  async initialize(browser) {
    const signedOut = await browser.evaluate<unknown>('document.body.innerText.includes(\'登录查看品牌订阅\')')
    if (signedOut === true) throw new FeedAuthRequiredError()
  },
  matches(url, body) {
    const raw = new URLSearchParams(body)
    const scene = url.searchParams.get('scene') ?? raw.get('scene')
    return scene === 'mySubscriber'
  },
  parse(value) {
    const response = record(value)
    const data = record(response?.data)
    if (response?.code !== 1 || !data) throw new Error('Vipshop did not return a signed-in brand list')
    if (data.haveNoFav === true && data.brandFavInfoList === undefined) return { rows: [], more: false }
    const rows = checkedRows(data.brandFavInfoList, (value) => {
      const brand = record(value)
      const serial = string(brand?.brandSn)
      const title = string(brand?.cnName) ?? string(brand?.enName)
      if (!serial || !/^[a-zA-Z0-9_-]{1,64}$/.test(serial) || !title || brand?.isFav === false) return undefined
      return { id: serial, title, url: `${vip}/v3/index.html#/vipshop/list/pages/brandStore/brandStore?brandStoreSn=${serial}` }
    }, 'Vipshop followed brands')
    return { rows, more: false }
  },
}, pageLimit(args))

const vipActor: FeedPageActor = {
  url: vipFollowedBrands,
  async verifyActor(page) {
    return page.evaluate(async (target) => {
      const origin = new URL(target).origin
      if (location.origin !== origin) throw new Error('Unexpected Vipshop account page')
      if (location.href !== target) return null
      for (let attempt = 0; attempt < 16; attempt++) {
        if (document.body.innerText.includes('登录查看品牌订阅')) return null
        const platform: unknown = Reflect.get(window, 'uni')
        const get: unknown = platform && typeof platform === 'object' ? Reflect.get(platform, 'getStorageSync') : undefined
        if (typeof get === 'function' && document.body.innerText.includes('已订阅品牌')) {
          const state: unknown = Reflect.apply(get, platform, ['WAP[isLogged]'])
          const value: unknown = state && typeof state === 'object' ? Reflect.get(state, 'value') : state
          if (typeof value === 'number' || typeof value === 'string') {
            const actor = String(value)
            if (/^[1-9]\d{0,19}$/.test(actor)) return actor
          }
        }
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      return null
    }, vipFollowedBrands)
  },
}

const readVipRecommendations: LocalFeedReader = async ({ page, args }) => {
  const browser = requiredPage(page)
  const actor = await vipActor.verifyActor(browser)
  if (!actor) throw new FeedAuthRequiredError()
  const rows = await capturePage(browser, {
    pageUrl: vipHome, apiOrigin: 'https://mapi.vip.com', apiPath: '/vips-mobile/rest/layout/wx/channel_b/data',
    auth: true, authOrigin: 'https://mlogin.vip.com', label: 'Vipshop home recommendations',
    matches(_url, body) {
      const fields = new URLSearchParams(body)
      if (fields.get('menu_code') !== 'bigbshouye' || fields.get('channel_name') !== '推荐' || !id(fields.get('tab_id'))) return false
      const token = fields.get('load_more_token')
      if (!token || token.length > 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(token)) return false
      try {
        const cursor = record(JSON.parse(Buffer.from(token, 'base64').toString('utf8')))
        return cursor?.offset === '0'
      } catch (error) {
        if (error instanceof SyntaxError) return false
        throw error
      }
    },
    parse(value) {
      const response = record(value)
      const data = record(record(response?.data)?.data)
      if (response?.code !== 1 || !Array.isArray(data?.floor_list)) throw new Error('Vipshop did not return the home recommendations')
      const rows = checkedRows(data.floor_list, (value) => {
        const floor = record(value)
        const contents = record(floor?.data)
        const isTopic = floor?.floor_type === 'la_b_topic'
        const entry = record(isTopic ? contents?.topic : floor?.floor_type === 'la_b_screen_brand' ? contents?.screenBrand : undefined)
        const brand = id(entry?.brandId)
        const title = string(isTopic ? entry?.mreTitle : entry?.title)
        const href = typeof entry?.href === 'string' ? URL.parse(entry.href) : null
        if (!brand || !title || href?.protocol !== 'viprouter:' || href.host !== 'productlist'
          || href.pathname !== '/brand' || href.searchParams.get('brand_id') !== brand) return undefined
        const query = new URLSearchParams({ brandId: brand })
        const landing = href.searchParams.get('landing_option')
        if (landing && /^product_id:[1-9][0-9]{0,19}$/.test(landing)) query.set('landing_option', landing)
        return { id: brand, title, url: `${vip}/v3/index.html#/pages/brand/brand?${query}`, summary: isTopic ? '推荐专题' : '推荐品牌' }
      }, 'Vipshop home recommendations')
      return { rows, more: false }
    },
  }, Math.min(pageLimit(args), 20))
  await browser.goto(vipFollowedBrands)
  if (await vipActor.verifyActor(browser) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const readVipRanking: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.board === 'string' ? URL.parse(args.board) : null
  const rule = id(input?.searchParams.get('extra_landing_rule_id'))
  const rankingType = input?.searchParams.get('pick_rank_type')
  if (!input || input.origin !== vipRankingOrigin || input.pathname !== vipRankingPath || input.username || input.password || input.hash
    || !rule || input.searchParams.getAll('extra_landing_rule_id').length !== 1 || input.searchParams.getAll('pick_rank_type').length > 1
    || rankingType && !/^[1-5]$/.test(rankingType)) throw new Error('Invalid Vipshop product ranking selection')
  const browser = requiredPage(page)
  const actor = await vipActor.verifyActor(browser)
  if (!actor) throw new FeedAuthRequiredError()
  const query = new URLSearchParams({ wapid: 'mst_100080368', _src: 'mst', extra_banner: '115080368', nova: '1',
    nova_platform: '1', mst_page_type: 'guide', extra_landing_rule_id: rule })
  if (rankingType) query.set('pick_rank_type', rankingType)
  const rows = await capturePage(browser, {
    pageUrl: vipRankingOrigin + vipRankingPath + '?' + query.toString(), apiOrigin: vipRankingOrigin, apiPath: '/dp/getGoods',
    auth: true, authOrigin: 'https://mlogin.vip.com', label: 'Vipshop product ranking',
    async initialize(current) {
      const login = await current.evaluate<unknown>('Boolean(document.querySelector(\'#J-login-win.models-wrapper\')?.getBoundingClientRect().width)')
      if (login === true) throw new FeedAuthRequiredError()
    },
    matches(_url, body) {
      const request = new URLSearchParams(body)
      const scene = request.get('dataSourceScene')
      return (scene === 'MST_RULE_PRODUCT_RANK' || scene === 'GOODS_MAPI_RANKING_LIST')
        && (request.get('ruleId') ?? request.get('salesIds')) === rule
        && (!rankingType || request.get('rankingType') === rankingType)
        && (!request.has('offset') || request.get('offset') === '0')
    },
    parse(value) {
      const response = record(value)
      if (response?.code === 11000) throw new Error('Vipshop requires verification before showing this board')
      if (response?.code !== 1) throw new Error('Vipshop did not return the selected product ranking')
      const data = record(response.data)
      const result = data?.code === 1 ? record(data.data) : data
      if (!Array.isArray(result?.items) || !result.items.length) throw new Error('Vipshop did not show the selected board’s ranked products')
      const name = string(record(result.dynamicObj)?.rankTypeName) ?? '唯品排行榜'
      const rows: Row[] = []
      for (const [index, value] of result.items.entries()) {
        const item = record(value)
        const goods = id(item?.goodsId)
        const title = string(item?.goodsName)
        if (goods && title) rows.push({ id: goods, title, summary: `${name} · 第 ${index + 1} 位`,
          url: `${vip}/v3/index.html#/vipshop/microProductdetail/pages/index?from=index&goodsId=${goods}` })
      }
      if (!rows.length) throw new Error('Vipshop ranked product cards did not match the expected fields')
      return { rows, more: false }
    },
  }, 20)
  await browser.goto(vipFollowedBrands)
  if (await vipActor.verifyActor(browser) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const searchVipProducts: LocalFeedReader = async ({ page, args }) => {
  const keyword = string(args.keyword)
  if (!keyword || !new RegExp(`^${queryPattern}$`).test(keyword)) throw new Error('Invalid Vipshop search keyword')
  const browser = requiredPage(page)
  const actor = await vipActor.verifyActor(browser)
  if (!actor) throw new FeedAuthRequiredError()
  const rows = await capturePage(browser, {
    pageUrl: `${vip}/v3/index.html#/vipshop/list/pages/searchList/searchList?keyword=${encodeURIComponent(keyword)}`,
    apiOrigin: 'https://mapi.vip.com', apiPath: '/vips-mobile/rest/shopping/wxapp/search/product/list/v1',
    auth: true, authOrigin: 'https://mlogin.vip.com', label: 'Vipshop product search',
    matches(_url, body) {
      const form = new URLSearchParams(body)
      return form.get('keyword') === keyword && !form.get('pageToken') && !form.get('researchParams')
    },
    parse(value) {
      const response = record(value)
      if (response?.code === 11000) throw new Error('Vipshop requires sign-in or verification before showing product search results')
      if (response?.code !== 1) throw new Error('Vipshop did not return the requested product search results')
      const products = checkedRows(record(response.data)?.products, (value) => {
        const product = record(value)
        const goods = id(product?.productId)
        const brand = id(product?.brandId)
        const title = string(product?.title)
        if (!goods || !title) return undefined
        const url = vipProductPage + goods
        return { id: goods, title, url: brand ? `${url}&brandId=${brand}` : url }
      }, 'Vipshop product search')
      return { rows: products, more: false }
    },
  }, Math.min(pageLimit(args), 20))
  await browser.goto(vipFollowedBrands)
  if (await vipActor.verifyActor(browser) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const readVipProduct: LocalFeedReader = async ({ page, args }) => {
  const goods = id(args.product)
  if (!goods) throw new Error('Invalid Vipshop product ID')
  const browser = requiredPage(page)
  const actor = await vipActor.verifyActor(browser)
  if (!actor) throw new FeedAuthRequiredError()
  const pageUrl = vipProductPage + goods
  const rows = await capturePage(browser, {
    pageUrl, apiOrigin: 'https://mapi.vip.com', apiPath: '/vips-mobile/rest/shopping/wx/detail/main/v6',
    auth: true, authOrigin: 'https://mlogin.vip.com', label: 'Vipshop product detail',
    matches(_url, body) {
      const form = new URLSearchParams(body)
      return form.get('scene') === 'detail' && form.get('productId') === goods
    },
    parse(value) {
      const response = record(value)
      if (response?.code === 11000) throw new Error('Vipshop requires sign-in or verification before showing this product')
      const data = record(response?.data)
      const product = record(record(data?.products)?.[goods])
      const title = string(product?.longTitle)
      if (response?.code !== 1 || id(data?.productId) !== goods || !title) throw new Error('Vipshop did not return the selected product')
      const brand = string(record(data?.brandStoreInfo)?.brandStoreName)
      const properties = Array.isArray(data?.props) ? data.props.flatMap((value) => {
        const property = record(value)
        const name = string(property?.name)
        const text = string(property?.value)
        return name && text ? [`${name} · ${text}`] : []
      }) : []
      const summary = [title, brand, ...properties].filter(Boolean).join('\n')
      return { rows: [{ id: goods, title, url: pageUrl, summary }], more: false }
    },
  }, 1)
  await browser.goto(vipFollowedBrands)
  if (await vipActor.verifyActor(browser) !== actor) throw new FeedAuthRequiredError()
  return rows
}

function vipBrandUpdateRows(update: Record<string, unknown>, brand: string, pageUrl: string): Row[] {
  const owner = record(update.brandInfo)
  if (!owner || String(owner.brandSn) !== brand) return []
  const headline = string(owner.title) ?? string(owner.newTips)
  const summary = [headline, string(owner.timeDesc)].filter(Boolean).join(' · ')
  const products = Array.isArray(update.productInfos) ? update.productInfos : []
  const rows = products.flatMap((value) => {
    const item = record(value)
    const goods = id(item?.productId)
    const title = string(item?.productName)
    return goods && title ? [{ id: goods, title,
      url: `${vip}/v3/index.html#/vipshop/microProductdetail/pages/index?from=index&goodsId=${goods}`,
      ...(summary && { summary }),
    }] : []
  })
  if (String(owner.typeStyle) !== '7') return rows
  const href = string(owner.couponHref)
  const terms = [string(owner.promotionTips), string(owner.couponFav), string(owner.couponTips), string(owner.couponTimeTips)]
    .filter(Boolean).join('\n')
  if (!href || !terms) return rows
  const key = createHash('sha256').update(JSON.stringify([brand, href])).digest('hex')
  // The coupon action can redeem an offer. Retained reads use the terms displayed in Brand Updates.
  return [{ id: `coupon:${key}`, title: headline ?? '品牌专属券', url: pageUrl, ...(summary && { summary }), content: terms }, ...rows]
}

const readVipStoreUpdates: LocalFeedReader = async ({ page, args }) => {
  const brand = string(args.brand)
  if (!brand || !new RegExp(`^${vipStoreId}$`).test(brand)) throw new Error('Invalid Vipshop brand store ID')
  const browser = requiredPage(page)
  const actor = await vipActor.verifyActor(browser)
  if (!actor) throw new FeedAuthRequiredError()
  const pageUrl = `${vip}/v3/index.html${vipStorePath}?brandStoreSn=${brand}`
  const updates = await capturePage(browser, {
    pageUrl, apiOrigin: 'https://mapi.vip.com', apiPath: '/vips-mobile/rest/fav/wx/brand/subscribe/list',
    auth: true, authOrigin: 'https://mlogin.vip.com', label: 'Vipshop brand updates',
    async initialize(current) {
      const selector = '.bottom-bar [data-type="dynamic"][data-track-id="c_onChangeBottomBar"]'
      await current.wait({ selector })
      await current.click(selector)
    },
    matches(url, body) {
      const form = new URLSearchParams(body)
      const json = body?.trim().startsWith('{') ? record(JSON.parse(body)) : undefined
      const ids = url.searchParams.get('idsObject') ?? form.get('idsObject') ?? string(json?.idsObject)
      if (!ids) return false
      const selected: unknown = JSON.parse(ids)
      return Array.isArray(selected) && selected.length > 0 && selected.length <= 6
    },
    parse(value) {
      const response = record(value)
      const data = record(response?.data)
      if (response?.code !== 1 || !Array.isArray(data?.brandSubList)) throw new Error('Vipshop did not return brand updates')
      const rows = data.brandSubList.flatMap((value) => {
        const update = record(value)
        return update ? vipBrandUpdateRows(update, brand, pageUrl) : []
      })
      if (data.brandSubList.length && !rows.length) throw new Error('Vipshop did not show readable updates from the selected brand')
      return { rows, more: false }
    },
  }, Math.min(pageLimit(args), 20))
  await browser.goto(vipFollowedBrands)
  if (await vipActor.verifyActor(browser) !== actor) throw new FeedAuthRequiredError()
  return updates
}

function browserReader(
  read: LocalFeedReader, kind?: 'community' | 'account', argument = 'resource',
): Extract<FeedCommand, { driver: 'local' }> {
  return {
    driver: 'local', browser: true, args: { limit: 40 }, parameters: [{ name: 'limit' }, ...(kind ? [{ name: argument, required: true }] : [])],
    ...(kind && { input: { kind, argument, pattern: numericId } }),
    read,
  }
}

function productSearch(site: 'taobao' | 'jd' | '1688' | 'xianyu', idField: string, urlField = 'url'): FeedCommand {
  return {
    ...commerceCookieSessions[site], site, name: 'search', args: { limit: 20 }, input: { kind: 'query', argument: 'query', pattern: queryPattern },
    fields: { id: idField, title: 'title', url: urlField },
  }
}

const aliRankBoard: FeedCommand = {
  ...commerceCookieSessions.taobao, driver: 'local', browser: true, args: {},
  parameters: [{ name: 'board', required: true }], input: { kind: 'url', argument: 'board', pattern: aliRankBoardPattern },
  read: readAliRankBoard,
}

/** Desktop readers for the selected seller, favorites, creator, and community surfaces. */
export const wave4D06Feeds = [
  d06PddFeed,
  defineFeedSource('唯品会', vip, {
    F1: {
      driver: 'local', browser: true, authentication: 'required', args: { limit: 20 }, origin: vipFollowedBrands, authPage: vipActor,
      parameters: [{ name: 'limit' }], read: readVipRecommendations,
    },
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: { limit: 20 },
      authCookies: { url: vip, names: [['saturn', 'VIP_TANK']] },
      parameters: [{ name: 'limit' }], read: readVipFollowedBrands,
    },
    F4: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: vipFollowedBrands, authPage: vipActor,
      input: { kind: 'url', argument: 'board', pattern: vipRankingBoard },
      parameters: [{ name: 'board', required: true }], read: readVipRanking,
    },
    F5: {
      driver: 'local', browser: true, authentication: 'required', args: { limit: 20 }, origin: vipFollowedBrands, authPage: vipActor,
      input: { kind: 'account', argument: 'brand', pattern: vipStoreId },
      parameters: [{ name: 'limit' }, { name: 'brand', required: true }], read: readVipStoreUpdates,
    },
  }, {
    loginUrl: vipFollowedBrands,
    search: { flow: 'F1', command: {
      driver: 'local', browser: true, authentication: 'required', args: { limit: 20 }, origin: vipFollowedBrands, authPage: vipActor,
      input: { kind: 'query', argument: 'keyword', pattern: queryPattern },
      parameters: [{ name: 'limit' }, { name: 'keyword', required: true }], read: searchVipProducts,
    } },
    detail: { input: 'id', command: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: vipFollowedBrands, authPage: vipActor,
      input: { kind: 'account', argument: 'product', pattern: numericId },
      parameters: [{ name: 'product', required: true }], read: readVipProduct,
    } },
  }),
  defineFeedSource('得物', dewu, {
    F3: {
      driver: 'local', browser: false, authentication: 'anonymous', args: { limit: 20 }, networkOrigins: [dewuMobile], maxRequests: 1,
      input: { kind: 'community', argument: 'topic', pattern: numericId },
      parameters: [{ name: 'limit' }, { name: 'topic', required: true }], read: readDewuTopic,
    },
    F4: {
      driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 20 },
      parameters: [{ name: 'limit' }], read: readDewuHot,
    },
    F5: {
      driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 20 },
      input: { kind: 'account', argument: 'author', pattern: dewuAuthorInput },
      parameters: [{ name: 'limit' }, { name: 'author', required: true }], read: readDewuAuthor,
    },
  }),
  defineFeedSource('天猫', tmall, {
    F1: {
      driver: 'local', browser: true, authentication: 'required', args: { limit: 20 },
      authCookies: { url: tmall, names: [['dnk', '_nk_', 'tracknick'], ['_l_g_', 'lgc']] },
      parameters: [{ name: 'limit' }], read: readTmallHome,
    },
    F4: aliRankBoard,
  }),
  defineFeedSource('淘宝', 'https://www.taobao.com', { F4: aliRankBoard }, {
    search: { flow: 'F1', command: productSearch('taobao', 'item_id') },
  }),
  defineFeedSource('京东', 'https://www.jd.com', {
    F1: { ...browserReader(readJdHome), ...jdAccountSession }, F2: jdFollowedStores,
  }, {
    search: { flow: 'F1', command: productSearch('jd', 'sku') },
  }),
  defineFeedSource('1688', ali1688, {
    F1: { ...browserReader(read1688Home), authentication: 'anonymous' },
    F2: { ...browserReader(read1688Follows), ...commerceCookieSessions['1688'] },
    F4: {
      driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 20 },
      parameters: [{ name: 'limit' }, { name: 'board', required: true }],
      input: { kind: 'url', argument: 'board', pattern: 'https://air\\.1688\\.com/kapp/1688-global/sales/ranking\\?[a-zA-Z0-9_=&]{1,160}' },
      read: read1688Rank,
    },
    F5: {
      ...browserReader(read1688Arrivals),
      authentication: 'anonymous',
      parameters: [{ name: 'limit' }, { name: 'supplier', required: true }],
      input: { kind: 'url', argument: 'supplier', pattern: supplierInput },
    },
  }, {
    loginUrl: aliFavorites,
    search: { flow: 'F1', command: productSearch('1688', 'offer_id', 'item_url') },
  }),
  defineFeedSource('闲鱼', goofish, {
    F1: { ...browserReader(readGoofishHome), authentication: 'anonymous' },
    F5: { ...browserReader(readGoofishSeller, 'account', 'user'), authentication: 'anonymous' },
    F6: { ...browserReader(readGoofishFavorites), ...commerceCookieSessions.xianyu },
  }, {
    loginUrl: `${goofish}/collection`,
    search: { flow: 'F1', command: productSearch('xianyu', 'item_id') },
    detail: { input: 'id', command: {
      driver: 'local', browser: true, args: {}, parameters: [{ name: 'item', required: true }],
      authentication: 'anonymous', input: { kind: 'account', argument: 'item', pattern: numericId },
      fields: { content: 'content' }, read: readGoofishItem,
    } },
  }),
  defineFeedSource('大众点评', 'https://www.dianping.com', {
    F5: {
      ...browserReader(readDianpingCreator, 'account', 'user'),
      ...commerceCookieSessions.dianping, networkOrigins: [dianping], fields: { content: 'content' },
    },
  }, { loginUrl: `${dianping}/mlogin/smslogin`, search: { flow: 'F1', command: {
    ...commerceCookieSessions.dianping, site: 'dianping', name: 'search', args: { limit: 15 }, input: { kind: 'query', argument: 'keyword', pattern: queryPattern },
    fields: { id: 'shop_id', title: 'name', url: 'url' },
  } } }),
  defineFeedSource('携程', 'https://www.ctrip.com', {}, {
    search: { flow: 'F1', command: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: ['https://m.ctrip.com'],
      input: { kind: 'query', argument: 'query', pattern: queryPattern },
      parameters: [{ name: 'query', required: true }], read: searchCtripCommunity,
    } },
    detail: { input: 'url', command: {
      driver: 'local', browser: true, args: {}, parameters: [{ name: 'url', required: true }],
      authentication: 'anonymous', input: { kind: 'url', argument: 'url', pattern: `${ctripArticlePattern}|${ctripQuestionPattern}` },
      fields: { content: 'content' },
      read: context => typeof context.args.url === 'string' && new RegExp(`^${ctripQuestionPattern}$`).test(context.args.url)
        ? readCtripQuestion(context) : readCtripArticle(context),
    } },
  }),
  defineFeedSource('小黑盒', heybox, {
    F1: { ...browserReader(readHeybox('home')), authentication: 'anonymous' },
    F2: { ...browserReader(readHeyboxFollowing), ...heyboxSession },
    F3: { ...browserReader(readHeybox('topic'), 'community'), authentication: 'anonymous' },
    F4: { ...browserReader(readHeyboxHot), authentication: 'anonymous' },
    F5: { ...browserReader(readHeybox('author'), 'account'), authentication: 'anonymous' },
    F6: { ...browserReader(readHeybox('favorites')), ...heyboxSession },
  }, {
    loginUrl: `${heybox}/app/bbs/home`,
    search: { flow: 'F1', command: {
      ...browserReader(readHeyboxSearch), authentication: 'anonymous', parameters: [{ name: 'limit' }, { name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: queryPattern },
    } },
    detail: { input: 'id', command: {
      driver: 'local', browser: true, args: {}, parameters: [{ name: 'item', required: true }],
      ...heyboxSession, input: { kind: 'account', argument: 'item', pattern: numericId },
      fields: { content: 'content' }, read: readHeyboxPost,
    } },
  }),
]
