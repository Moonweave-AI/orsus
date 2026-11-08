/** First-party saved product lists and item pages for desktop commerce sources. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { commerceCookieSessions } from './d06.ts'
import { automotiveFeedDetails } from './d18-automotive.ts'
import { jdNewArrivals, jdProductRanking, qyerForumSearch } from './d18-commerce-public.ts'
import { localFollowFliggyFeed } from '../wave7/local-follow.ts'

const taobaoCollections = 'https://shoucang.taobao.com'
const jdCollections = 'https://t.jd.com'
const itemIdPattern = '[1-9][0-9]{0,19}'
const numericId = new RegExp(`^${itemIdPattern}$`)
const sourceOrigins = {
  taobao: 'https://www.taobao.com',
  tmall: 'https://www.tmall.com',
  jd: 'https://www.jd.com',
  dianping: 'https://www.dianping.com',
  alibaba: 'https://www.1688.com',
} as const

interface Collection {
  entry: string
  loginOrigin: string
  paths: readonly string[]
  kind: 'taobao-item' | 'tmall-item' | 'taobao-shop' | 'tmall-shop' | 'jd-item' | 'taobao-new' | 'tmall-new'
}

interface CollectionRow {
  id: string
  title: string
  url: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function browserPage(page: IPage | null): IPage {
  if (!page) throw new Error('A platform browser is required')
  return page
}

function parseCollectionPage(url: unknown, spec: Collection): URL {
  if (typeof url !== 'string' || !URL.canParse(url)) throw new Error('Collection browser did not return a page URL')
  const parsed = new URL(url)
  if (parsed.origin === spec.loginOrigin) throw new FeedAuthRequiredError()
  if (parsed.origin !== new URL(spec.entry).origin || !spec.paths.includes(parsed.pathname.replace(/\/$/, ''))
    || parsed.username || parsed.password) throw new Error('Platform opened a different collection page')
  return parsed
}

function readCollection(spec: Collection): LocalFeedReader {
  return async ({ page, args }) => {
    const browser = browserPage(page)
    const limit = typeof args.limit === 'number' ? args.limit : 30
    const seen = new Map<string, CollectionRow>()
    const visited = new Set<string>()
    const needsShop = spec.kind.endsWith('-new')
    const shopId = needsShop ? text(args.shop) : undefined
    if (needsShop && (!shopId || !numericId.test(shopId))) throw new Error('Invalid followed shop ID')
    let shopFound = false
    let target = spec.entry
    for (let index = 0; index < 4; index++) {
      if (visited.has(target)) break
      visited.add(target)
      await browser.goto(target)
      const script = collectionScript(spec.kind, limit, shopId)
      let result: Record<string, unknown> | undefined
      let current: URL | undefined
      for (let attempt = 0; attempt < 8; attempt++) {
        result = record(await browser.evaluate<unknown>(script))
        current = parseCollectionPage(result?.current, spec)
        if ((Array.isArray(result?.rows) && result.rows.length) || result?.empty === true || result?.filtered === true) break
        await browser.wait(0.25)
      }
      if (!current || !result || !Array.isArray(result.rows)) throw new Error('Platform did not return recognizable collection data')
      shopFound ||= result.shopFound === true
      if (!result.rows.length && result.empty !== true && result.filtered !== true) throw new Error('Platform did not show an identifiable collection')
      const count = seen.size
      for (const value of result.rows) {
        const row = record(value)
        const id = text(row?.id)
        const title = text(row?.title)
        const url = text(row?.url)
        if (!id || !title || !url || !URL.canParse(url) || new URL(url).protocol !== 'https:') {
          throw new Error('Collection item has no valid identity')
        }
        if (!seen.has(id) && seen.size < limit) seen.set(id, { id, title, url })
      }
      const next = text(result.next)
      if (!next || next === current.href || seen.size >= limit || (seen.size === count && result.filtered !== true)) break
      target = parseCollectionPage(next, spec).href
    }
    if (shopId && !shopFound) throw new Error('Platform did not show this shop in the scanned followed stores')
    return [...seen.values()]
  }
}

function collectionScript(kind: Collection['kind'], limit: number, shopId?: string): string {
  return `(() => {
    const kind = ${JSON.stringify(kind)};
    const tmall = kind.startsWith('tmall');
    const shop = kind.endsWith('-shop');
    const jd = kind === 'jd-item';
    const selected = ${JSON.stringify(shopId ?? null)};
    const followedShop = selected ? Array.from(document.querySelectorAll('.fav-shop[data-id]'))
      .find(node => node.dataset.id === selected && (!tmall || node.classList.contains('fav-shop-tmall'))) : undefined;
    const arrivals = followedShop?.querySelector('.J_ItemListBox.latestUp-select');
    const arrivalsTab = followedShop?.querySelector('.J_ItemListBox .J_SideTab.latestUp[data-item-count]');
    const visibleArrivals = Boolean(arrivalsTab && /^本周上新/.test(arrivalsTab.textContent.trim()));
    const selectors = {
      'jd-item': '.item-inner',
      'taobao-shop': '.shop-card',
      'tmall-shop': '.shop-card',
      'taobao-item': '.J_FavListItem',
      'tmall-item': '.J_FavListItem',
    };
    const cards = selected ? (visibleArrivals && arrivals ? arrivals.querySelectorAll('.item-list-latestUp-ul .item-box') : [])
      : document.querySelectorAll(selectors[kind]);
    const rows = [];
    let filtered = 0;
    for (const card of cards) {
      if (rows.length >= ${limit}) break;
      const links = card.querySelectorAll(jd
        ? 'a[href*="item.jd.com/"]'
        : shop ? 'a.shop-name-link[href]' : selected ? '.item a[href]' : 'a.img-item-title-link[href], a.img-controller-img-link[href]');
      for (const link of links) {
        const url = new URL(link.href);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
        if (url.username || url.password || url.port) continue;
        const tmallHost = /(?:^|\\.)tmall\\.com$/.test(url.hostname);
        const title = link.getAttribute('title')?.trim() || link.textContent?.trim() || link.querySelector('img')?.alt?.trim();
        let id;
        if (jd) {
          if (url.hostname !== 'item.jd.com') continue;
          id = /^\\/([1-9][0-9]{0,19})\\.html$/.exec(url.pathname)?.[1];
          url.search = '';
        } else if (shop) {
          if (url.hostname !== 'store.taobao.com' && !/^shop[1-9][0-9]*\\.taobao\\.com$/.test(url.hostname) && !tmallHost) continue;
          id = url.searchParams.get('shop_id') || /^shop([1-9][0-9]*)\\.taobao\\.com$/.exec(url.hostname)?.[1] || url.hostname;
          url.search = url.searchParams.has('shop_id') ? '?' + new URLSearchParams({ shop_id: url.searchParams.get('shop_id') }).toString() : '';
        } else {
          if (url.hostname !== 'item.taobao.com' && url.hostname !== 'detail.tmall.com') continue;
          if (url.pathname !== '/item.htm') continue;
          id = url.searchParams.get('id');
          if (!/^[1-9][0-9]{0,19}$/.test(id || '') || (card.dataset.id && card.dataset.id !== id)) continue;
          url.search = '?' + new URLSearchParams({ id }).toString();
        }
        if (!id || !title) continue;
        if (tmall && !selected && !tmallHost && !card.classList.contains('istmall') && !card.closest('.fav-shop-tmall')) {
          filtered++;
          break;
        }
        url.hash = '';
        url.protocol = 'https:';
        rows.push({ id, title: title.slice(0, 512), url: url.href });
        break;
      }
    }
    const labels = Array.from(document.querySelectorAll('h1, h2, p, .empty, .empty-text, .empty-tip, .no-record'))
      .slice(0, 500)
      .map(node => (node.innerText || node.textContent || '').trim());
    const empty = selected ? visibleArrivals && arrivalsTab.dataset.itemCount === '0' : labels.some(label => shop
      ? /^(?:您还没有收藏店铺|您还没有收藏任何店铺|暂无收藏的店铺)[。！!]?$/.test(label)
      : /^(?:您还没有收藏宝贝|您还没有收藏任何宝贝|暂无收藏商品|暂无关注的商品|您还没有关注商品|您还没有关注的商品)[。！!]?$/.test(label));
    const next = Array.from(document.querySelectorAll('a[rel="next"][href], a.J_NextPage[href], a.next[href], a.pn-next[href]'))
      .find(anchor => {
        const destination = new URL(anchor.href);
        return !anchor.closest('[aria-disabled="true"], .disabled') && destination.origin === location.origin
          && destination.pathname === location.pathname;
      });
    return { current: location.href, rows, empty, shopFound: Boolean(followedShop),
      filtered: filtered > 0 || Boolean(selected && !followedShop && document.querySelector('.fav-shop')), next: followedShop ? undefined : next?.href };
  })()`
}

function taobaoSpec(kind: 'taobao-item' | 'tmall-item' | 'taobao-shop' | 'tmall-shop'): Collection {
  const path = kind.endsWith('-shop') ? '/shop_collect_list_n.htm' : '/item_collect_n.htm'
  return { entry: taobaoCollections + path, loginOrigin: 'https://login.taobao.com', paths: [path], kind }
}

const jdItems: Collection = {
  entry: jdCollections + '/follow/product',
  loginOrigin: 'https://passport.jd.com',
  paths: ['/home/follow', '/follow/product'],
  kind: 'jd-item',
}

function savedList(spec: Collection): FeedCommand {
  return {
    driver: 'local', browser: true, ...(spec.kind === 'jd-item' ? commerceCookieSessions.jd : commerceCookieSessions.taobao),
    args: { limit: 30 }, parameters: [{ name: 'limit' }], read: readCollection(spec),
  }
}

function savedShopArrivals(tmall: boolean): FeedCommand {
  return {
    driver: 'local', browser: true, ...commerceCookieSessions.taobao,
    args: { limit: 30 }, parameters: [{ name: 'limit' }, { name: 'shop', required: true }],
    input: { kind: 'account', argument: 'shop', pattern: itemIdPattern },
    read: readCollection({ ...taobaoSpec(tmall ? 'tmall-shop' : 'taobao-shop'), kind: tmall ? 'tmall-new' : 'taobao-new' }),
  }
}

interface DetailPage {
  url: (id: string) => string
  pattern?: string
  loginOrigin: string
  title: string
  content: string
}

function detailCommand(spec: DetailPage): Extract<FeedCommand, { driver: 'local' }> {
  const pattern = spec.pattern ?? itemIdPattern
  const read: LocalFeedReader = async ({ page, args }) => {
    const id = text(args.item)
    if (!id || !new RegExp(`^${pattern}$`).test(id)) throw new Error('Invalid product ID')
    const url = spec.url(id)
    const browser = browserPage(page)
    await browser.goto(url)
    const result = record(await browser.evaluate<unknown>(`(() => {
      const title = document.querySelector(${JSON.stringify(spec.title)})?.textContent?.trim();
      const body = Array.from(document.querySelectorAll(${JSON.stringify(spec.content)})).slice(0, 5)
        .map(node => (node.innerText || node.textContent || '').trim().slice(0, 6400)).filter(Boolean).join('\\n\\n');
      return { current: location.href, title, body };
    })()`))
    const current = text(result?.current)
    const title = text(result?.title)
    const content = text(result?.body)
    if (!current || !URL.canParse(current)) throw new Error('Platform did not return a product page')
    const actual = new URL(current)
    const expected = new URL(url)
    if (actual.origin === spec.loginOrigin) throw new FeedAuthRequiredError()
    if (actual.origin !== expected.origin || actual.pathname !== expected.pathname
      || [...expected.searchParams].some(([key, value]) => actual.searchParams.get(key) !== value)
      || !title || !content) throw new Error('Matching product content was not available')
    return [{ id, title, url, content }]
  }
  return {
    driver: 'local', browser: true, args: {}, parameters: [{ name: 'item', required: true }],
    input: { kind: 'account', argument: 'item', pattern }, fields: { content: 'content' }, read,
  }
}

function taobaoItemDetail(tmall: boolean): Extract<FeedCommand, { driver: 'local' }> {
  const hosts = tmall ? ['detail.tmall.com', 'item.taobao.com'] : ['item.taobao.com']
  const itemAt = (host: string) => detailCommand({
    url: id => `https://${host}/item.htm?id=${id}`,
    loginOrigin: 'https://login.taobao.com',
    title: '[class*="mainTitle--"]',
    content: '#imageTextInfo-content, [class*="skuWrapper--"], [class*="skuProperty--"]',
  })
  return {
    driver: 'local', browser: true, ...commerceCookieSessions.taobao, args: {}, fields: { content: 'content' },
    parameters: [{ name: 'url', required: true }],
    input: { kind: 'url', argument: 'url', pattern: `https://(?:${hosts.map(host => host.replaceAll('.', '\\.')).join('|')})/item\\.htm\\?[^#\\r\\n]{1,1500}` },
    async read(context) {
      const url = typeof context.args.url === 'string' && URL.parse(context.args.url)
      const id = url && url.searchParams.get('id')
      if (!url || !hosts.some(host => url.origin === `https://${host}`) || url.pathname !== '/item.htm' || url.username || url.password
        || url.hash || url.searchParams.getAll('id').length !== 1 || !id || !numericId.test(id)) throw new Error('Invalid marketplace product URL')
      return itemAt(url.hostname).read({ ...context, args: { item: id } })
    },
  }
}

const searchTmall: LocalFeedReader = async ({ page, args }) => {
  const query = text(args.query)
  if (!query || query.length > 100 || /[\r\n]/.test(query)) throw new Error('Tmall search requires a keyword')
  const browser = browserPage(page)
  const limit = typeof args.limit === 'number' ? args.limit : 20
  await browser.goto(`https://s.taobao.com/search?${new URLSearchParams({ fromTmallRedirect: 'true', tab: 'mall', q: query })}`)
  for (let attempt = 0; attempt < 8; attempt++) {
    const result = record(await browser.evaluate<unknown>(`(() => {
      const rows = [];
      for (const card of document.querySelectorAll('[class*="doubleCard--"]')) {
        const title = card.querySelector('[class*="title--"]')?.textContent?.trim();
        if (!title) continue;
        const link = Array.from(card.querySelectorAll('a[href]')).find(anchor => {
          const url = new URL(anchor.href);
          return url.origin === 'https://detail.tmall.com' && url.pathname === '/item.htm';
        });
        const url = link ? new URL(link.href) : null;
        let id = url?.searchParams.get('id');
        for (let parent = card.parentElement, level = 0; parent && !id && level < 3; parent = parent.parentElement, level++) {
          id = parent.getAttribute('data-spm-act-id');
        }
        if (!/^[1-9][0-9]{0,19}$/.test(id || '')) continue;
        rows.push({ id, title: title.slice(0, 512), url: 'https://detail.tmall.com/item.htm?id=' + id });
        if (rows.length >= ${limit}) break;
      }
      const empty = Array.from(document.querySelectorAll('[class*="empty"], [class*="Empty"]')).slice(0, 80)
        .some(node => /^(?:没有找到相关商品|未找到相关商品|暂无相关商品)[！!。]?$/.test(node.textContent.trim()));
      const login = Boolean(document.querySelector('input[name="fm-login-id"], iframe[src*="login.taobao.com"]'));
      return { current: location.href, rows, empty, login };
    })()`))
    const current = text(result?.current)
    if (!current || !URL.canParse(current)) throw new Error('Tmall did not return a search page')
    const url = new URL(current)
    if (url.origin === 'https://login.taobao.com' || result?.login === true) throw new FeedAuthRequiredError()
    if (url.origin !== 'https://s.taobao.com' || url.pathname !== '/search'
      || url.searchParams.get('q') !== query || url.searchParams.get('tab') !== 'mall') throw new Error('Tmall search opened a different category')
    if (Array.isArray(result?.rows) && result.rows.length > 0) {
      const rows: readonly unknown[] = result.rows
      return rows
    }
    if (result?.empty === true) return []
    await browser.wait(0.25)
  }
  throw new Error('Tmall did not show recognizable search results')
}

const read1688Item: LocalFeedReader = async ({ page, args }) => {
  const id = text(args.item)
  if (!id || !numericId.test(id)) throw new Error('Invalid 1688 offer ID')
  const url = `https://detail.1688.com/offer/${id}.html`
  const browser = browserPage(page)
  await browser.goto(url)
  const result = record(await browser.evaluate<unknown>(`(() => {
    const model = window.context?.result?.global?.globalData?.model;
    const offer = model?.offerDetail;
    const fields = model?.tradeModel?.skuModel?.skuProps;
    const lines = Array.isArray(fields) ? fields.slice(0, 100).flatMap(prop => {
      const values = Array.isArray(prop.value) ? prop.value.slice(0, 100).map(entry => entry.name).filter(name => typeof name === 'string') : [];
      return typeof prop.prop === 'string' && values.length ? [prop.prop + '：' + values.join('、')] : [];
    }) : [];
    if (Array.isArray(offer?.featureAttributes)) {
      for (const field of offer.featureAttributes.slice(0, 100)) {
        if (typeof field?.name === 'string' && (typeof field.value === 'string' || typeof field.value === 'number')) {
          lines.push(field.name + '：' + field.value);
        }
      }
    }
    const attributes = model?.tradeModel?.offerIDatacenterSellInfo;
    if (attributes && typeof attributes === 'object' && !Array.isArray(attributes)) {
      for (const [name, value] of Object.entries(attributes).slice(0, 100)) {
        if (name !== 'sellPointModel' && (typeof value === 'string' || typeof value === 'number')) lines.push(name + '：' + value);
      }
    }
    return { current: location.href, id: String(offer?.offerId ?? model?.tradeModel?.offerId ?? ''),
      tradeId: String(model?.tradeModel?.offerId ?? ''), title: offer?.subject ?? model?.offerTitleModel?.subject,
      body: [...new Set(lines)].join('\\n').slice(0, 32000) };
  })()`))
  const current = text(result?.current)
  if (!current || !URL.canParse(current)) throw new Error('1688 did not return an offer page')
  const actual = new URL(current)
  if (actual.origin === 'https://login.taobao.com' || actual.origin === 'https://login.1688.com') throw new FeedAuthRequiredError()
  const title = text(result?.title)
  const content = text(result?.body)
  if (actual.origin + actual.pathname !== url || result?.id !== id || (result.tradeId && result.tradeId !== id) || !title || !content) {
    throw new Error('Matching 1688 offer attributes were not available')
  }
  return [{ id, title, url, content }]
}

/** Saved-item and first-party detail reads for the corresponding commerce catalog sources. */
export const wave4D18Feeds = [
  defineFeedSource('淘宝', sourceOrigins.taobao, {
    F2: savedList(taobaoSpec('taobao-shop')),
    F5: savedShopArrivals(false),
    F6: savedList(taobaoSpec('taobao-item')),
  }, {
    loginUrl: taobaoSpec('taobao-item').entry,
    detail: { input: 'url', command: taobaoItemDetail(false) },
  }),
  defineFeedSource('天猫', sourceOrigins.tmall, {
    F2: savedList(taobaoSpec('tmall-shop')),
    F5: savedShopArrivals(true),
    F6: savedList(taobaoSpec('tmall-item')),
  }, {
    loginUrl: taobaoSpec('tmall-item').entry,
    search: { flow: 'F1', command: {
      driver: 'local', browser: true, ...commerceCookieSessions.taobao,
      args: { limit: 20 }, parameters: [{ name: 'limit' }, { name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,100}' }, read: searchTmall,
    } },
    detail: { input: 'url', command: taobaoItemDetail(true) },
  }),
  defineFeedSource('京东', sourceOrigins.jd, {
    F4: jdProductRanking,
    F5: jdNewArrivals,
    F6: savedList(jdItems),
  }, {
    loginUrl: jdItems.entry,
    detail: { input: 'id', command: { ...detailCommand({
      url: id => `https://item.jd.com/${id}.html`,
      loginOrigin: 'https://passport.jd.com',
      title: '.product-title, .sku-title, .sku-name',
      content: '#spec-list, #J-detail, #parameter2',
    }), ...commerceCookieSessions.jd } },
  }),
  defineFeedSource('大众点评', sourceOrigins.dianping, {}, {
    detail: { input: 'id', command: { ...detailCommand({
      url: id => `https://www.dianping.com/shop/${id}`, pattern: '[A-Za-z0-9]{1,32}',
      loginOrigin: 'https://account.dianping.com',
      title: '.shop-head .shop-name, .shop-head h1, .shop-head h2',
      content: '.shop-head, .shop-feature, .desc-info',
    }), ...commerceCookieSessions.dianping } },
  }),
  defineFeedSource('1688', sourceOrigins.alibaba, {}, {
    detail: { input: 'id', command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {}, parameters: [{ name: 'item', required: true }],
      input: { kind: 'account', argument: 'item', pattern: itemIdPattern }, fields: { content: 'content' }, read: read1688Item,
    } },
  }),
  defineFeedSource('穷游', 'https://bbs.qyer.com', {}, { search: { flow: 'F3', command: qyerForumSearch } }),
  localFollowFliggyFeed,
  ...automotiveFeedDetails,
]
