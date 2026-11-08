import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError } from '../src/feed-descriptor.ts'
import { fliggyFeed } from '../src/feed-sources/wave4/d18-fliggy.ts'
import { wave6ChinaTravelFeeds } from '../src/feed-sources/wave6/china-travel.ts'

const searchUrl = 'https://market.m.taobao.com/app/trip/rx-search-all/pages/list?disableNav=YES&keyword=%E5%8C%97%E4%BA%AC'
const productUrl = 'https://outfliggys.m.taobao.com/app/trip/rx-travel-detail/pages/index?id=1076629486212'

function browser(responses: unknown[], redirect?: string) {
  let dom: JSDOM | undefined
  const methods = {
    goto: vi.fn(async (target: string) => {
      dom?.window.close()
      dom = new JSDOM(target === productUrl ? `<meta name="alitrip-project-name" content="rx-travel-detail"><div id="root">
        <h1 class="td-normal-title__title">北京故宫门票</h1><span class="td-shop25__name-txt">旅行商家</span>
        <div class="__td-book-rule__rule">提前预约参观</div></div>` : '', { url: redirect ?? target, runScripts: 'outside-only' })
      Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
      Object.assign(dom.window, { _er_featrue: { itemId: '1076629486212' } })
    }),
    evaluate: vi.fn(async (script: string): Promise<unknown> => dom?.window.eval(script)),
    wait: vi.fn(async () => {}),
    startNetworkCapture: vi.fn(async () => true),
    readNetworkCapture: vi.fn(async () => responses),
  }
  const page = new Proxy({} as IPage, {
    get(_target, name): unknown {
      if (!(name in methods)) throw new Error(`Unexpected browser method: ${String(name)}`)
      return Reflect.get(methods, name)
    },
  })
  return { page, goto: methods.goto, close: () => dom?.window.close() }
}

function searchReader() {
  const command = wave6ChinaTravelFeeds[0]?.search?.command
  if (command?.driver !== 'local') throw new Error('Expected the Fliggy native search reader')
  return command.read
}

function card(itemId = '1076629486212', linkId = itemId) {
  return { trip_main_busness_type: 'sku_dx', fields: {
    extendData: { itemId }, titleStruct: { text: '北京故宫门票' },
    jumpInfo: { url: `https://traveldetail.fliggy.com/item.htm?id=${linkId}&spm=tracking` },
  } }
}

function capture(cards: unknown[], input = { keyword: '北京', pageNum: 1, nav: 'AUCTION', conditions: '', subagg: '' }, post = false) {
  const data = JSON.stringify({ args: JSON.stringify(input), platform: 'h5' })
  return {
    url: 'https://h5api.m.taobao.com/h5/mtop.trip.search.srp.pattern.render/1.0/' + (post ? '' : '?' + new URLSearchParams({ data }).toString()),
    ...(post && { requestBodyPreview: new URLSearchParams({ data }).toString() }),
    captureComplete: true, responseStatus: 200,
    responsePreview: '/**/mtopjsonp1(' + JSON.stringify({ ret: ['SUCCESS::调用成功'], data: { hasMore: true, srps: [{ auctions: cards }] } }) + ');',
  }
}

it('keeps the native first-page keyword products and opens the same item in the existing detail reader', async () => {
  const active = browser([
    capture([card()], { keyword: '上海', pageNum: 1, nav: 'AUCTION', conditions: '', subagg: '' }),
    capture([card(), card(), { trip_main_busness_type: 'general_shop_card', fields: {} }]),
  ])
  try {
    const rows = await searchReader()({ page: active.page, fetch, args: { query: '北京' } })
    expect(rows).toEqual([{ id: '1076629486212', title: '北京故宫门票', url: productUrl }])
    expect(active.goto).toHaveBeenCalledExactlyOnceWith(searchUrl)
    const detail = fliggyFeed.detail?.command
    if (detail?.driver !== 'local' || !Array.isArray(rows)) throw new Error('Expected product rows and the native detail reader')
    const row: unknown = rows[0]
    if (row === null || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string'
      || !('url' in row) || typeof row.url !== 'string') throw new Error('Expected the retained product identity')
    await expect(detail.read({ page: active.page, fetch, args: { url: row.url } })).resolves.toMatchObject([{
      id: row.id, url: row.url, content: { text: '商家 · 旅行商家\n\n提前预约参观', truncated: true },
    }])
  } finally { active.close() }
})

it('matches the native POST request without manufacturing a signed MTop call', async () => {
  const active = browser([capture([card()], undefined, true)])
  try {
    await expect(searchReader()({ page: active.page, fetch, args: { query: '北京' } })).resolves.toMatchObject([{ id: '1076629486212' }])
  } finally { active.close() }
})

it('rejects mismatched item identities, unrelated cards and empty pages', async () => {
  for (const cards of [[card('1076629486212', '547139082864')], [{ trip_main_busness_type: 'hotelMini_dx', fields: {} }], []]) {
    const active = browser([capture(cards)])
    try {
      await expect(searchReader()({ page: active.page, fetch, args: { query: '北京' } })).rejects.toThrow('identifiable matching products')
    } finally { active.close() }
  }
})

it('rejects later pages and provider results constrained by another filter', async () => {
  for (const input of [
    { keyword: '北京', pageNum: 2, nav: 'AUCTION', conditions: '', subagg: '' },
    { keyword: '北京', pageNum: 1, nav: 'SHOP', conditions: '', subagg: '' },
    { keyword: '北京', pageNum: 1, nav: 'AUCTION', conditions: 'category:酒店', subagg: '' },
  ]) {
    const active = browser([capture([card()], input)])
    try {
      await expect(searchReader()({ page: active.page, fetch, args: { query: '北京' } })).rejects.toThrow('no recognizable platform response')
    } finally { active.close() }
  }
})

it('reports the current official mobile sign-in redirect as authentication required', async () => {
  const active = browser([], 'https://login.m.taobao.com/havanaone/login/login.htm?bizName=taobao')
  try {
    await expect(searchReader()({ page: active.page, fetch, args: { query: '北京' } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { active.close() }
})

it('preserves MTop sign-in and human verification failures', async () => {
  for (const [ret, url, failure] of [
    ['FAIL_SYS_USER_NOT_LOGIN', undefined, FeedAuthRequiredError],
    ['RGV587_ERROR', 'https://login.taobao.com/member/login.jhtml', FeedAuthRequiredError],
    ['RGV587_ERROR', 'https://market.m.taobao.com/_____tmd_____/punish', FeedPublicVerificationRequiredError],
  ] as const) {
    const entry = capture([card()])
    entry.responsePreview = JSON.stringify({ ret: [ret + '::failed'], data: { url } })
    const active = browser([entry])
    try {
      await expect(searchReader()({ page: active.page, fetch, args: { query: '北京' } })).rejects.toBeInstanceOf(failure)
    } finally { active.close() }
  }
})
