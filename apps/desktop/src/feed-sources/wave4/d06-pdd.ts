/** Pinduoduo home recommendations, account lists, and selected-store feeds. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from './d06-capture.ts'

const ORIGIN = 'https://mobile.yangkeduo.com'
const HOME = ORIGIN + '/index.html'
const PERSONAL = ORIGIN + '/personal.html'
const FOLLOWING = ORIGIN + '/psnl_mall_collection.html?from_self_center=1'
const LOGIN_PATH = '/login.html'
const LIMIT = 20
const ID = /^[1-9]\d{0,19}$/
const SEARCH_INPUT = '[^\\r\\n]{1,100}'

type Row = { id: string; title: string; url: string; summary?: string; time?: string; content?: string }

const account: FeedPageActor = {
  url: PERSONAL,
  async verifyActor(page) {
    return page.evaluate(async ({ origin, login }) => {
      if (location.origin !== origin) throw new Error('Unexpected Pinduoduo account page')
      if (location.pathname === login) return null
      if (location.pathname !== '/personal.html') throw new Error('Unexpected Pinduoduo account page')
      const id = /(?:^|;\s*)pdd_user_id=([1-9]\d{0,19})(?:;|$)/.exec(document.cookie)?.[1]
      if (!id) return null
      for (let attempt = 0; attempt < 16; attempt++) {
        const nickname = document.querySelector('.personal-header .nickname, .nicknameBox .nickname')?.textContent.trim()
        if (nickname && nickname !== '游客') return id
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      return null
    }, { origin: ORIGIN, login: LOGIN_PATH })
  },
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function identifier(value: unknown): string | undefined {
  const id = typeof value === 'string' || typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
  return ID.test(id) ? id : undefined
}

function payload(value: unknown): Record<string, unknown> {
  const envelope = record(value)
  const code = envelope?.error_code ?? envelope?.errorCode
  if (code === 40001 || code === '40001') throw new FeedAuthRequiredError()
  if (!envelope || envelope.success === false || code !== undefined && code !== 0 && code !== '0') {
    throw new Error('Pinduoduo rejected the list request')
  }
  return record(envelope.result) ?? envelope
}

function list(value: unknown, project: (value: unknown, index: number) => Row | undefined): Row[] {
  if (!Array.isArray(value)) throw new Error('Pinduoduo did not return the expected list')
  const rows = value.map(project).filter(row => row !== undefined)
  if (value.length && !rows.length) throw new Error('Pinduoduo did not return readable list rows')
  return rows
}

function product(value: unknown, scope: 'recommended' | 'wishlist' | 'history' | 'latest' | 'search'): Row | undefined {
  const item = record(value)
  const id = identifier(item?.goods_id ?? item?.goodsId)
  const title = item?.goods_name ?? item?.goodsName
  if (!id || typeof title !== 'string' || !title.trim()) return
  const summary = { recommended: '首页推荐', wishlist: '商品收藏', history: '历史浏览', latest: '店铺上新', search: '商品搜索' }[scope]
  return { id: scope === 'wishlist' || scope === 'history' ? scope + ':' + id : id,
    title: title.trim(), url: ORIGIN + '/goods.html?goods_id=' + id, summary }
}

function merchant(value: unknown): Row | undefined {
  const item = record(value)
  const id = identifier(item?.publisherId ?? item?.publisher_id)
  const title = item?.publisherName ?? item?.publisher_name
  const href = item?.publisherLink ?? item?.publisher_link
  const url = typeof href === 'string' ? URL.parse(href, ORIGIN) : null
  if (!id || typeof title !== 'string' || !title.trim() || !url || url.origin !== ORIGIN
    || url.username || url.password || url.pathname !== '/mall_page.html'
    || url.searchParams.has('mall_id') && url.searchParams.get('mall_id') !== id) return
  return { id, title: title.trim(), url: ORIGIN + '/mall_page.html?mall_id=' + id }
}

function followedUpdate(value: unknown): Row | undefined {
  const card = record(value)
  const feedId = identifier(card?.feeds_id ?? card?.feedsId)
  const publisher = identifier(card?.publisher_id ?? card?.publisherId)
  const publisherName = card?.publisher_name ?? card?.publisherName
  const name = typeof publisherName === 'string' ? publisherName.trim() : ''
  if (!feedId || !publisher || !name || (card?.from_rec ?? card?.fromRec) === true
    || (card?.did_favorite ?? card?.didFavorite) === false) return
  const data = record(card?.data)
  const footer = record(data?.footer)
  const details = [data?.red_packet_title ?? data?.redPacketTitle, footer?.footer_content ?? footer?.footerContent,
    card?.pub_feeds_time_desc ?? card?.pubFeedsTimeDesc]
    .filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
    .map(entry => entry.trim())
  const goods = data?.goods_list ?? data?.goodsList
  const item = Array.isArray(goods) ? goods.map(value => product(value, 'latest')).find(value => value !== undefined) : undefined
  const title = item?.title ?? details[0]
  if (!title) return
  const ms = card?.date_pt ?? card?.datePt
  const time = typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 1e12 && ms < 1e13 ? new Date(ms).toISOString() : undefined
  return {
    id: 'update:' + feedId, title: name + ' · ' + title,
    url: item?.url ?? ORIGIN + '/mall_page.html?mall_id=' + publisher,
    summary: ['关注动态', ...details].join(' · '), ...(time && { time }),
  }
}

const readFollowed: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Pinduoduo followed stores require a browser')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const updates = await capturePage(page, {
    pageUrl: FOLLOWING, apiOrigin: ORIGIN, apiPath: '/api/light/feeds/integration/render',
    auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo followed-store updates',
    async initialRows(current) {
      const state: unknown = await current.evaluate(() => {
        const prop = (value: unknown, key: string): unknown => value && typeof value === 'object' ? Reflect.get(value, key) : undefined
        const store = prop(prop(prop(window, 'rawData'), 'stores'), 'store')
        if (prop(store, 'isFromSelfCenter') !== true || prop(store, 'activedTabType') !== 0 || prop(store, 'hasError') === true) return null
        const tabs = prop(store, 'tabList')
        if (!Array.isArray(tabs) || !tabs.some(tab => prop(tab, 'type') === 0 && prop(tab, 'title') === '关注动态')) return null
        const rows = prop(store, 'mallNewsList')
        const status = prop(store, 'mallNewsStatus')
        return Array.isArray(rows) && ((status === 2 && rows.length > 0) || (status === 1 && rows.length === 0))
          ? rows.slice(0, 5) : null
      })
      if (!Array.isArray(state)) return undefined
      const rows = list(state, followedUpdate)
      return rows.filter((row, index) => rows.findIndex(other => other.id === row.id) === index)
    },
    matches: (_url, body) => {
      const request = body ? record(JSON.parse(body)) : undefined
      return request?.offset === 0 && request.count === 5 && request.page_version === 27
        && request.source_type === 2 && request.refresh_type === 0
        && request.refresh_stage === undefined && identifier(request.list_id) !== undefined
    },
    parse: (value) => {
      const data = payload(value)
      const feeds = record(data.feeds)
      if (feeds === undefined && record(data.global)?.is_all_empty === true) return { rows: [], more: false }
      return { rows: list(feeds?.list, followedUpdate), more: false }
    },
  }, LIMIT)
  const roster = await capturePage(page, {
    pageUrl: ORIGIN + '/shop_collection_list.html', apiOrigin: ORIGIN, apiPath: '/api/light/mall/fav/integration/render',
    auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo followed stores',
    matches: (_url, body) => {
      const request = body ? record(JSON.parse(body)) : undefined
      return request?.page_no === 1 && request.source_type === 1 && request.cate_id === -1
    },
    parse: (value) => {
      const data = payload(value)
      const roster = record(data.favMallList ?? data.fav_mall_list)
      return { rows: list(roster?.list, merchant), more: false }
    },
  }, LIMIT)
  await page.goto(PERSONAL)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return [...updates, ...roster]
}

const readHomeRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Pinduoduo home recommendations require a browser')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  await page.goto(HOME)
  const snapshot: unknown = await page.evaluate(({ home, login, limit }) => {
    const current = new URL(location.href)
    if (current.origin !== new URL(home).origin) return { status: 'invalid' }
    if (current.pathname === login) return { status: 'login' }
    if (current.href !== home) return { status: 'invalid' }
    const fields = {
      get(value: unknown, name: string): unknown {
        return value && typeof value === 'object' ? Reflect.get(value, name) : undefined
      },
    }
    const store = fields.get(fields.get(fields.get(window, 'rawData'), 'stores'), 'store')
    const tabs = fields.get(store, 'operations')
    const main = fields.get(store, 'mainListProps')
    const goods = fields.get(main, 'goodsList')
    if (fields.get(store, 'currentTabItemID') !== 0 || !Array.isArray(tabs)
      || !tabs.some(tab => fields.get(tab, 'optID') === 0 && fields.get(tab, 'tabName') === '推荐')
      || fields.get(main, 'cardBack') !== false || !Array.isArray(goods)) return { status: 'invalid' }
    return { status: 'ok', goods: goods.slice(0, limit).flatMap((card) => {
      if (fields.get(card, 'type') !== 0) return []
      const item = fields.get(card, 'data')
      return [{ goods_id: fields.get(item, 'goods_id'), goods_name: fields.get(item, 'goods_name') }]
    }) }
  }, { home: HOME, login: LOGIN_PATH, limit: LIMIT })
  const state = record(snapshot)
  if (state?.status === 'login') throw new FeedAuthRequiredError()
  if (state?.status !== 'ok') throw new Error('Pinduoduo did not render the initial home recommendation list')
  const rows = list(state.goods, value => product(value, 'recommended'))
  await page.goto(PERSONAL)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const readStoreRanking: LocalFeedReader = async ({ page, args }) => {
  const mall = identifier(args.store)
  if (!page || !mall) throw new Error('A Pinduoduo store ID is required')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const rows = await capturePage(page, {
    pageUrl: ORIGIN + '/mall_page.html?mall_id=' + mall, apiOrigin: ORIGIN, apiPath: '/api/turing/mall/query_hot_sale_goods',
    auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo store bestselling ranking',
    matches: url => url.searchParams.get('mall_id') === mall && url.searchParams.get('page_from') === '39'
      && url.searchParams.get('query_scene') === '0' && url.searchParams.get('page_no') === '1',
    parse(value) {
      const ranking = record(payload(value).goods)
      const description = typeof ranking?.description === 'string' ? ranking.description.trim() : ''
      return { rows: list(ranking?.goods_list, (value, index) => {
        const item = product(value, 'latest')
        return item && { ...item, summary: `店铺热卖排行 · 第 ${index + 1} 位${description && description !== '热卖排行' ? ' · ' + description : ''}` }
      }), more: false }
    },
  }, LIMIT)
  await page.goto(PERSONAL)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

function storeMoment(value: unknown, mall: string): Row | undefined {
  const post = record(record(value)?.broadcast)
  if (!post || typeof post.type !== 'number' || ![503, 507, 508, 509].includes(post.type)) return
  const sn = post.broadcast_sn ?? post.broadcastSn
  const publisher = record(post.mall_info ?? post.mallInfo)
  const publisherId = publisher?.mall_id ?? publisher?.mallId ?? post.mall_id ?? post.mallId
  if (typeof sn !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sn)
    || publisherId !== undefined && identifier(publisherId) !== mall) return
  const fragments = record(post.main_text ?? post.mainText)?.content
  const body = Array.isArray(fragments) ? fragments.map((value) => {
    const fragment = record(value)
    if (fragment?.type === 'space') return ' '
    return fragment?.type === 'text' && typeof fragment.text === 'string' ? fragment.text : ''
  }).join('').trim() : ''
  const products = post.goods_list ?? post.goodsList
  const goods = Array.isArray(products) ? products.flatMap((value) => {
    const product = record(value)
    const name = product?.goods_name ?? product?.goodsName
    return typeof name === 'string' && name.trim() ? [name.trim()] : []
  }) : []
  const title = body.split(/\r?\n/, 1)[0] || goods[0]
  if (!title) return
  return {
    id: 'moment:' + sn, title: title.slice(0, 160),
    url: ORIGIN + '/mall_subject.html?' + new URLSearchParams({ mall_id: mall, broadcast_sn: sn }).toString(),
    content: [body, ...goods].filter(Boolean).join('\n').slice(0, 12_000),
    summary: post.type === 507 ? '店铺优惠' : '店铺动态',
  }
}

async function readStoreMoments(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, mall: string): Promise<Row[]> {
  let pageIndex = 0
  let listId: string | undefined
  const query = new URLSearchParams({ mall_id: mall, mall_tab_key: 'mall_moments' })
  return capturePage(page, {
    pageUrl: ORIGIN + '/mall_page.html?' + query.toString(), apiOrigin: ORIGIN, apiPath: '/api/social/mall/home/tab/rec/broadcast',
    auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo store moments',
    matches: (_url, body) => {
      const request = body ? record(JSON.parse(body)) : undefined
      if (!request || identifier(request.mall_id) !== mall || request.page_index !== pageIndex
        || request.page_size !== 20 || request.from_h5 !== true
        || typeof request.list_id !== 'string' || !/^mall_broadcast_[A-Za-z0-9]{6}$/.test(request.list_id)) return false
      listId ??= request.list_id
      return listId === request.list_id
    },
    parse: (value) => {
      const data = payload(value)
      const broadcasts = data.broadcast_list ?? data.broadcastList
      const more = data.has_more ?? data.hasMore
      if (!Array.isArray(broadcasts) || typeof more !== 'boolean') throw new Error('Invalid Pinduoduo store moments')
      const rows = broadcasts.flatMap((entry) => {
        const item = storeMoment(entry, mall)
        return item ? [item] : []
      })
      pageIndex++
      return { rows, more }
    },
  }, LIMIT)
}

const readStoreUpdates: LocalFeedReader = async ({ page, args }) => {
  const selection = typeof args.store === 'string' ? /^([1-9]\d{0,19})(\/moments)?$/.exec(args.store) : null
  const mall = selection?.[1]
  if (!page || !mall) throw new Error('A Pinduoduo store ID is required')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const query = new URLSearchParams({ mall_id: mall, mall_tab_key: 'mall_goods', sort_type: '2' })
  const rows = selection[2] ? await readStoreMoments(page, mall) : await capturePage(page, {
    pageUrl: ORIGIN + '/mall_page.html?' + query.toString(), apiOrigin: ORIGIN, apiPath: '/api/turing/mall/query_cat_goods',
    auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo store new arrivals',
    matches: url => url.searchParams.get('mall_id') === mall && url.searchParams.get('sort_type') === 'id',
    parse: value => ({ rows: list(payload(value).goods_list, row => product(row, 'latest')), more: false }),
  }, LIMIT)
  await page.goto(PERSONAL)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const readSavedAndViewed: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Pinduoduo saved and viewed goods require a browser')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const saved = await capturePage(page, {
    pageUrl: ORIGIN + '/transac_batch_list.html', apiOrigin: ORIGIN, apiPath: '/api/zenon/merge_pay_list/common',
    auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo product favorites',
    matches: (_url, body) => {
      const request = body ? record(JSON.parse(body)) : undefined
      return request?.scene_id === 'fav_list' && request.page === 1
    },
    parse: value => ({ rows: list(payload(value).goods_list, row => product(row, 'wishlist')), more: false }),
  }, LIMIT / 2)
  const history = await capturePage(page, {
    pageUrl: ORIGIN + '/footprint.html', apiOrigin: ORIGIN, apiPath: '/api/epiktetos/footprint/list_by_opt',
    auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo product browsing history',
    matches: (_url, body) => {
      const request = body ? record(JSON.parse(body)) : undefined
      return request?.is_h5 === true && !request.last_item_id && !request.keyword
    },
    parse: value => ({ rows: list(payload(value).goods_list, row => product(row, 'history')), more: false }),
  }, LIMIT / 2)
  await page.goto(PERSONAL)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return [...saved, ...history]
}

const searchProducts: LocalFeedReader = async ({ page, args }) => {
  const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : ''
  if (!page || !new RegExp(`^${SEARCH_INPUT}$`).test(keyword)) throw new Error('A Pinduoduo product search keyword is required')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const rows = await capturePage(page, {
    pageUrl: `${ORIGIN}/search_result.html?search_key=${encodeURIComponent(keyword)}`,
    apiOrigin: ORIGIN, apiPath: '/proxy/api/search', auth: true, authPath: LOGIN_PATH, label: 'Pinduoduo product search',
    matches(_url, body) {
      const request = body?.startsWith('{') ? record(JSON.parse(body)) : undefined
      return request?.q === keyword && request.page === 1 && request.is_new_query === 1 && request.sort === 'default'
    },
    parse(value) {
      const items = payload(value).items
      if (!Array.isArray(items)) throw new Error('Pinduoduo did not return the requested product search results')
      const goods = items.filter(item => record(item)?.item_type === 0)
      const rows = list(goods, item => product(record(record(item)?.item_data)?.goods_model, 'search'))
      return { rows, more: false }
    },
  }, LIMIT)
  await page.goto(PERSONAL)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const signedIn = { driver: 'local', browser: true, authentication: 'required', origin: PERSONAL, args: {}, authPage: account } as const

/** Read account recommendations, followed stores and their native updates, and selected-store lists. */
export const d06PddFeed = defineFeedSource('拼多多', ORIGIN, {
  F1: { ...signedIn, read: readHomeRecommendations },
  F2: { ...signedIn, read: readFollowed },
  F4: {
    ...signedIn, input: { kind: 'account', argument: 'store', pattern: '[1-9][0-9]{0,19}' },
    parameters: [{ name: 'store', required: true }], read: readStoreRanking,
  },
  F5: {
    ...signedIn, input: { kind: 'account', argument: 'store', pattern: '[1-9][0-9]{0,19}(?:/moments)?' },
    parameters: [{ name: 'store', required: true }], fields: { content: 'content' }, read: readStoreUpdates,
  },
  F6: { ...signedIn, read: readSavedAndViewed },
}, {
  loginUrl: ORIGIN + LOGIN_PATH,
  search: { flow: 'F1', command: {
    ...signedIn, input: { kind: 'query', argument: 'keyword', pattern: SEARCH_INPUT },
    parameters: [{ name: 'keyword', required: true }], read: searchProducts,
  } },
})
