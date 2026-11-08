/** Fliggy recommendations, domestic ticket rankings, supplier updates, and product details. */
import { defineFeedSource, FeedAuthRequiredError, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from './d06.ts'

const fliggy = 'https://www.fliggy.com'
const domesticTickets = `${fliggy}/piao/`
const fliggyItems = 'https://traveldetail.fliggy.com'
const mobileDetail = 'https://outfliggys.m.taobao.com'
const mobileDetailPath = '/app/trip/rx-travel-detail/pages/index'
const shopMobile = 'https://market.m.taobao.com'
const shopUpdatesPath = '/app/fliggy-shop/rax-pi/pages/weex'
const contentPath = '/apps/market/content/index.html'
const productIdPattern = '[1-9][0-9]{0,19}'
const productId = new RegExp(`^${productIdPattern}$`)
const productUrlPattern = `https://(?:traveldetail\\.fliggy\\.com/item\\.htm|outfliggys\\.m\\.taobao\\.com${mobileDetailPath})\\?[^#\\r\\n]{1,1600}`
const sellerPattern = `(?:${productIdPattern}|https://market\\.m\\.taobao\\.com${shopUpdatesPath}\\?[^#\\r\\n]{1,1500})`
const accountSession = {
  authentication: 'required',
  authCookies: { url: fliggy, names: [['_nk_', 'tracknick'], ['_l_g_', 'lgc']] },
} as const

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readProductId(url: URL): string | undefined {
  const route = url.origin + url.pathname
  const id = url.searchParams.get('id')
  if (url.username || url.password || url.hash || (route !== mobileDetail + mobileDetailPath && route !== fliggyItems + '/item.htm')
    || !id || !productId.test(id) || url.searchParams.getAll('id').length !== 1) return undefined
  return id
}

function numericId(value: unknown): string | undefined {
  const input = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return input && productId.test(input) ? input : undefined
}

function selectedSeller(value: unknown): string | undefined {
  const input = text(value)
  if (input && productId.test(input)) return input
  const url = input && URL.parse(input)
  if (!url || url.origin !== shopMobile || url.pathname !== shopUpdatesPath || url.username || url.password || url.hash
    || url.searchParams.get('pagePath') !== 'weitao' || url.searchParams.getAll('pagePath').length !== 1
    || url.searchParams.get('bizCode') !== 'hotel' || url.searchParams.getAll('bizCode').length !== 1
    || url.searchParams.getAll('bizId').length !== 1) return undefined
  return numericId(url.searchParams.get('bizId'))
}

const readSupplierUpdates: LocalFeedReader = async ({ page, args }) => {
  const seller = selectedSeller(args.seller)
  if (!seller) throw new Error('Invalid Fliggy supplier updates URL or seller ID')
  if (!page) throw new Error('Fliggy supplier updates require the signed-in platform browser')
  const target = new URL(shopUpdatesPath, shopMobile)
  target.search = new URLSearchParams({ wh_weex: 'true', bizId: seller, bizCode: 'hotel', pagePath: 'weitao' }).toString()
  let lastTime = 0
  let tab = 0
  const cursors = new Set<number>()
  return capturePage(page, {
    pageUrl: target.href, apiOrigin: 'https://h5api.m.taobao.com', apiPath: '/h5/mtop.taobao.maserati.fansupgrade.gettabfeeds/1.0',
    label: 'Fliggy supplier updates', auth: true, authOrigin: 'https://login.taobao.com', jsonp: true,
    matches(url) {
      const body = url.searchParams.get('data')
      const request = body && record(JSON.parse(body))
      return !!request && numericId(request.userId) === seller && request.lastTime === lastTime && request.tab === tab
    },
    parse(value) {
      const response = record(value)
      const ret = Array.isArray(response?.ret) ? text(response.ret[0])?.split('::')[0] : undefined
      if (ret === 'FAIL_SYS_TOKEN_EMPTY' || ret === 'FAIL_SYS_TOKEN_EXOIRED') return undefined
      if (ret === 'FAIL_SYS_SESSION_EXPIRED' || ret === 'FAIL_SYS_USER_NOT_LOGIN') throw new FeedAuthRequiredError()
      const envelope = record(response?.data)
      if (ret?.startsWith('RGV')) {
        const redirect = text(envelope?.url)
        const login = redirect && URL.parse(redirect)
        if (login && !login.username && !login.password && login.origin === 'https://login.taobao.com'
          && login.pathname === '/member/login.jhtml') throw new FeedAuthRequiredError()
        throw new FeedPublicVerificationRequiredError()
      }
      const data = record(record(envelope?.result)?.data)
      const entries = data?.feedsWithDate
      if (ret !== 'SUCCESS' || (envelope?.ok !== true && envelope?.ok !== 'true') || !Array.isArray(entries)) {
        throw new Error('Fliggy did not return the selected supplier’s updates')
      }
      const posts = entries.filter(value => !record(value)?.time)
      const rows = posts.flatMap((value) => {
        const entry = record(value)
        const card = record(entry?.weitaoContent)
        const features = record(card?.features)
        const id = numericId(entry?.feedId) ?? numericId(card?.bizId)
        const title = text(features?.introduction) ?? text(card?.subTitle) ?? text(card?.title)
        const href = text(card?.detailUrl)
        const url = href && URL.parse(href, shopMobile)
        if (!id || !title || numericId(card?.accountId) !== seller || !url || url.username || url.password) return []
        const canonical = url.origin === shopMobile && url.pathname === contentPath
          && url.searchParams.getAll('contentId').length === 1 && url.searchParams.get('contentId') === id
        const older = url.origin === 'https://h5.m.taobao.com' && url.pathname === '/we/detail3.html'
        if (!canonical && !older) return []
        return [{ id, title: title.slice(0, 512), url: `${shopMobile}${contentPath}?contentId=${id}` }]
      })
      const more = data?.isLast !== true && data?.isLast !== 'true'
      if (!rows.length && (posts.length || more)) {
        throw new Error('Fliggy did not confirm the selected supplier’s published updates')
      }
      if (more) {
        const cursor = Number(numericId(data?.lastTime))
        const tabs = data?.tabs
        const firstTab = Array.isArray(tabs) && tabs.length ? record(tabs[0])?.value : 0
        const selected = typeof firstTab === 'string' && /^[0-9]+$/.test(firstTab) ? Number(firstTab) : firstTab
        if (!Number.isSafeInteger(cursor) || cursors.has(cursor) || (lastTime === 0
          && (typeof selected !== 'number' || !Number.isSafeInteger(selected) || selected < 0))) {
          throw new Error('Fliggy did not confirm the next supplier updates page')
        }
        if (lastTime === 0 && typeof selected === 'number') tab = selected
        cursors.add(cursor)
        lastTime = cursor
      }
      return { rows, more }
    },
  }, typeof args.limit === 'number' ? args.limit : 20)
}

const readProduct: LocalFeedReader = async ({ page, args }) => {
  const target = text(args.url)
  const input = target && URL.parse(target)
  const id = input && readProductId(input)
  if (!id) throw new Error('Invalid Fliggy product URL')
  if (!page) throw new Error('Fliggy product detail requires the platform browser')
  const url = `${mobileDetail}${mobileDetailPath}?id=${id}`
  await page.goto(url)
  const view = `(() => {
    const origin = ${JSON.stringify(mobileDetail)};
    if (location.origin === 'https://login.m.taobao.com' || location.origin === 'https://login.taobao.com') return { signedOut: true };
    if (location.origin === origin && location.pathname.includes('/_____tmd_____/')) return { challenged: true };
    const current = new URL(location.href);
    const selectedId = ${JSON.stringify(id)};
    if (location.origin !== origin || location.pathname !== ${JSON.stringify(mobileDetailPath)}
      || current.searchParams.get('id') !== selectedId || current.searchParams.getAll('id').length !== 1
      || document.querySelector('meta[name="alitrip-project-name"]')?.content !== 'rx-travel-detail'
      || String(window._er_featrue?.itemId) !== selectedId) return null;
    const title = document.querySelector('#root .td-normal-title__title')?.innerText?.trim();
    const seller = document.querySelector('#root .td-shop25__name-txt')?.innerText?.trim();
    const blocks = [...document.querySelectorAll('#root .__td-book-rule__rule, #root .__tdintro__box, #root .td-fy26point__dinfo')]
      .slice(0, 30).map(block => block.innerText?.trim().slice(0, 1500)).filter(Boolean);
    return title && seller && blocks.length ? { title: title.slice(0, 512), seller: seller.slice(0, 256), blocks } : null;
  })()`
  let result: Record<string, unknown> | undefined
  for (let attempt = 0; attempt < 8; attempt++) {
    result = record(await page.evaluate<unknown>(view))
    if (result) break
    await page.wait(0.25)
  }
  if (result?.signedOut === true) throw new FeedAuthRequiredError()
  if (result?.challenged === true) throw new FeedPublicVerificationRequiredError()
  const title = text(result?.title)
  const seller = text(result?.seller)
  if (!title || !seller || !Array.isArray(result?.blocks)) {
    throw new Error('Fliggy did not return the selected product details')
  }
  const fields = new Set(result.blocks.map(text).filter(Boolean))
  if (!fields.size) throw new Error('Fliggy did not show readable product details')
  const content = [`商家 · ${seller}`, ...fields].join('\n\n')
  return [{ id, title, url, content: { text: content.slice(0, 16000), format: 'text', truncated: true } }]
}

const readHome: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Fliggy recommendations require the signed-in platform browser')
  return capturePage(page, {
    pageUrl: `${fliggy}/`, apiOrigin: 'https://fcecore.fliggy.com', apiPath: '/mget',
    auth: true, authOrigin: 'https://login.taobao.com', label: 'Fliggy homepage recommendations', jsonp: true,
    async initialize(browser) {
      const script = `(() => {
        const login = document.querySelector('.flg-site-login');
        if (login?.querySelector('.login-info-bar .nickname')?.textContent.trim()) return 'signed-in';
        if (login?.querySelector('a[href*="login.taobao.com"]')) return 'signed-out';
        return 'unknown';
      })()`
      let state: unknown
      for (let attempt = 0; attempt < 4; attempt++) {
        state = await browser.evaluate(script)
        if (state === 'signed-in') return
        if (attempt < 3) await browser.wait(0.5)
      }
      if (state === 'signed-out') throw new FeedAuthRequiredError()
      throw new Error('Cannot verify the Fliggy homepage account')
    },
    matches(url) {
      const raw = url.searchParams.get('extParams')
      if (url.searchParams.get('rids') !== '850162' || !raw) return false
      const input = record(JSON.parse(raw))
      return input?.tabType === 'PCGUL' && input.appId === '16051' && input.sceneId === '307667' && input.pageNo === 1
    },
    parse(value) {
      const response = record(value)
      const module = record(record(response?.data)?.['850162'])
      const list = Array.isArray(module?.data) ? record(module.data[0])?.dataList : undefined
      if (response?.success !== true || module?.rid !== '850162' || !Array.isArray(list)) {
        throw new Error('Fliggy did not return the homepage recommendation list')
      }
      const rows = list.flatMap((value) => {
        const item = record(value)
        const id = typeof item?.id === 'number' && Number.isSafeInteger(item.id) ? String(item.id) : item?.id
        const title = typeof item?.title === 'string' ? item.title.trim() : ''
        const url = typeof item?.clickUrl === 'string' ? URL.parse(item.clickUrl) : null
        if (item?.templateType !== 'ITEM' || typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) || !title
          || !url || url.origin !== fliggyItems || url.username || url.password || url.pathname !== '/item.htm'
          || url.searchParams.get('id') !== id) return []
        return [{ id, title, url: `${fliggyItems}/item.htm?id=${id}` }]
      })
      if (list.length && !rows.length) throw new Error('Fliggy did not return recognizable homepage offers')
      return { rows, more: false }
    },
  }, typeof args.limit === 'number' ? args.limit : 20)
}

const readTicketRank: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Fliggy rankings require the platform browser')
  const limit = typeof args.limit === 'number' ? args.limit : 8
  await page.goto(domesticTickets)
  const script = `(() => {
    if (location.origin + location.pathname !== ${JSON.stringify(domesticTickets)}) return null;
    const area = document.querySelector('h2.domesticTickets')?.textContent?.trim();
    const board = document.querySelector('.J_hotWrap .hot-sall-wrap > dl');
    const name = board?.querySelector(':scope > dt')?.textContent?.trim();
    if (area !== '国内门票' || name !== '热卖排行榜') return null;
    const rows = [];
    const seen = new Set();
    for (const card of board.querySelectorAll(':scope > dd.hot-item > a[href]')) {
      const link = new URL(card.href);
      const id = link.origin === 'https://s.fliggy.com' && link.pathname === '/scenic/detail.htm'
        && !link.username && !link.password ? link.searchParams.get('sid') : null;
      const title = card.querySelector('.hot-title')?.textContent?.trim();
      const position = card.querySelector('.index-wrap')?.textContent?.trim();
      if (!/^[1-9][0-9]{0,15}$/.test(id ?? '') || !title || seen.has(id)
        || position !== String(rows.length + 1)) return null;
      seen.add(id);
      rows.push({ id, title, url: 'https://s.fliggy.com/scenic/detail.htm?sid=' + id,
        summary: area + ' · ' + name + ' · 第 ' + position + ' 名' });
      if (rows.length >= ${limit}) break;
    }
    return rows;
  })()`
  for (let attempt = 0; attempt < 12; attempt++) {
    const rows = await page.evaluate<unknown>(script)
    if (Array.isArray(rows) && rows.length) {
      const values: unknown[] = rows
      return values
    }
    await page.wait(0.25)
  }
  throw new Error('Fliggy did not show its domestic ticket ranking')
}

/** Browser-backed recommendations, domestic ticket ranking, selected supplier updates and product details. */
export const fliggyFeed = defineFeedSource('飞猪', fliggy, {
  F1: {
    driver: 'local', browser: true, ...accountSession, args: { limit: 20 },
    parameters: [{ name: 'limit' }], read: readHome,
  },
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 8 },
    parameters: [{ name: 'limit' }], read: readTicketRank,
  },
  F5: {
    driver: 'local', browser: true, ...accountSession, args: { limit: 20 },
    parameters: [{ name: 'seller', required: true }, { name: 'limit' }],
    input: { kind: 'account', argument: 'seller', pattern: sellerPattern }, read: readSupplierUpdates,
  },
}, {
  loginUrl: 'https://login.taobao.com/member/login.jhtml?f=top&redirectURL=https%3A%2F%2Fwww.fliggy.com%2F',
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, parameters: [{ name: 'url', required: true }],
    input: { kind: 'url', argument: 'url', pattern: productUrlPattern }, fields: { content: 'content' }, read: readProduct,
  } },
})
