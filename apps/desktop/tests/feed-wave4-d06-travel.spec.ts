import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError, type FeedCommand } from '../src/feed-descriptor.ts'
import { wave4D06AutohomeFeeds } from '../src/feed-sources/wave4/d06-autohome-following.ts'
import { readCtripArticle } from '../src/feed-sources/wave4/d06-ctrip-detail.ts'
import { wave4D06DianpingFeeds } from '../src/feed-sources/wave4/d06-dianping.ts'
import { wave4D06MeituanFeeds } from '../src/feed-sources/wave4/d06-meituan.ts'
import { wave4D06TravelFeeds } from '../src/feed-sources/wave4/d06-travel.ts'
import { automotiveFeedDetails } from '../src/feed-sources/wave4/d18-automotive.ts'
import { fliggyFeed } from '../src/feed-sources/wave4/d18-fliggy.ts'

const mobile = 'https://m.ctrip.com'
const profile = mobile + '/webapp/you/community/user'
const articleEndpoint = mobile + '/restapi/soa2/20725/json/searchMyMixList'
const rosterEndpoint = mobile + '/restapi/soa2/10356/getUserFriendList'
const discoveryEndpoint = 'https://mapi.dianping.com/mapi/mgw/growthlistfeeds'
const actor = 'A'.repeat(32)
const author = 'B'.repeat(32)

function browser(responses: unknown[][], evaluate?: (script: string, href: string) => unknown) {
  let href = ''
  const goto = vi.fn(async (target: string) => { href = target })
  const methods = {
    goto,
    evaluate: vi.fn(async (script: string) => script === 'location.href' ? href : evaluate?.(script, href)),
    wait: vi.fn(async () => {}),
    startNetworkCapture: vi.fn(async () => true),
    readNetworkCapture: vi.fn(async () => responses.shift() ?? []),
  }
  const page = new Proxy({} as IPage, {
    get(_target, name): unknown {
      if (!(name in methods)) throw new Error(`Unexpected browser method: ${String(name)}`)
      return Reflect.get(methods, name)
    },
  })
  return { page, goto }
}

function reader(command: FeedCommand | undefined) {
  if (command?.driver !== 'local') throw new Error('Expected a native reader')
  return command.read
}

function capture(url: string, input: unknown, response: unknown) {
  return { url, captureComplete: true, requestBodyPreview: JSON.stringify(input),
    responseStatus: 200, responseBodyTruncated: false, responsePreview: JSON.stringify(response) }
}

function note(id: number, writer: string) {
  return { type: '1', article: {
    articleId: id, articleTitle: '旅行笔记', author: { clientAuth: writer, nickName: '旅行者' },
    urls: [{ h5Url: `${mobile}/webapp/you/community/detail?articleId=${id}&seo=0` }],
    publishStatus: 2, articleStatus: 2, publishTime: '2026-11-04 14:19:26',
  } }
}

function notes(writer: string, items: unknown[], type = -1, cursor = '', next?: string) {
  return capture(articleEndpoint, { clientAuth: writer, source: 'mylist', pageKey: cursor, type,
    pagePara: { pageSize: type === -1 ? 10 : 20 },
  }, {
    ResponseStatus: { Ack: 'Success' }, result: { result: true }, currentTab: { type: 16 },
    resultList: items, totalCount: items.length, hasMore: next !== undefined, pageKey: next,
  })
}

function roster(currentUser: boolean, authors = [author], paging = { startNum: 1, startId: 0, count: 1, next: 0 }) {
  return capture(rosterEndpoint, { clientAuth: actor, startNum: paging.startNum, startId: paging.startId, count: 20, sourceType: 1 }, {
    ResponseStatus: { Ack: 'Success' }, result: { result: true }, isCurrentUser: currentUser,
    friendCount: paging.count, isFinish: paging.next === 0, nextStartId: paging.next, userList: authors.map(id => ({ userBase: {
      clientAuth: id, nickName: '旅行者', userHomePageUrl: `${profile}?clientAuth=${id}`,
    } })),
  })
}

function ownProfile(script: string, href: string): unknown {
  if (href !== profile) return 'active'
  return runInNewContext(script, {
    location: { href },
    document: { querySelector: () => ({
      __reactFiber$fixture: { memoizedProps: { userBaseInfo: { isCurrentUser: true, userBase: { clientAuth: actor } } } },
    }) },
    performance,
  })
}

it('reads the Ctrip note tab for the selected author and discards another author’s rows', async () => {
  const { page, goto } = browser([[notes(actor, [note(31, actor)]), notes(author, [note(42, author), note(45, actor)])]], () => 'active')
  const read = reader(wave4D06TravelFeeds[0]?.commands.F5)
  await expect(read({ page, fetch, args: { author: `${profile}?seo=0&clientAuth=${author}` } })).resolves.toEqual([
    { id: 'note-42', title: '旅行笔记', url: `${mobile}/webapp/you/community/detail?articleId=42`,
      summary: '旅行者', time: '2026-11-04T14:19:26+08:00' },
  ])
  expect(goto).toHaveBeenCalledWith(`${profile}?clientAuth=${author}&seo=0&isHideHeader=true&isHideNavBar=YES`)
  await expect(read({ page, fetch, args: { author: `${profile}?clientAuth=${author}&clientAuth=${actor}` } }))
    .rejects.toThrow('Invalid Ctrip community author')
})

it('selects Notes when the Ctrip profile starts on the mixed tab', async () => {
  const selectTab = vi.fn()
  const { page } = browser([[notes(author, [note(12, author)]), notes(author, [note(42, author)], 16)]], (script,
    href) => runInNewContext(script, {
    location: new URL(href), URL,
    document: { querySelector: () => ({
      querySelector: (selector: string) => selector === '.subtab-name' ? { textContent: '笔记' } : null, click: selectTab,
    }) },
  }))
  const read = reader(wave4D06TravelFeeds[0]?.commands.F5)
  await expect(read({ page, fetch, args: { author } })).resolves.toMatchObject([{ id: 'note-42' }])
  expect(selectTab).toHaveBeenCalledOnce()
})

it('reads a 64-character Ctrip author and accepts only the next notes cursor', async () => {
  const longAuthor = 'C'.repeat(64)
  const cursor = '1#0#2026-11-04 14:19:26'
  const scrollTo = vi.fn()
  const olderVideo = note(42, longAuthor)
  olderVideo.article.urls = [{ h5Url: `${mobile}/webapp/you/lvpai-taro/detail?articleId=42&seo=0` }]
  const { page } = browser([
    [notes(longAuthor, [olderVideo], -1, '', cursor)],
    [notes(longAuthor, [note(43, longAuthor)], 16, 'different'), notes(longAuthor, [note(44, longAuthor)], 16, cursor)],
  ], script => script.includes('scrollTo')
    ? runInNewContext(script, { document: { querySelector: () => ({ scrollTo, scrollHeight: 1800 }) } })
    : 'active')
  const read = reader(wave4D06TravelFeeds[0]?.commands.F5)
  await expect(read({ page, fetch, args: { author: longAuthor, limit: 2 } })).resolves.toMatchObject([
    { id: 'note-42' }, { id: 'note-44' },
  ])
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 1800)
})

it('fails when Ctrip promises more notes without a new cursor', async () => {
  const { page } = browser([[notes(author, [note(42, author)], -1, '', '')]], () => 'active')
  await expect(reader(wave4D06TravelFeeds[0]?.commands.F5)({ page, fetch, args: { author } }))
    .rejects.toThrow('Ctrip did not advance the author’s note cursor')
})

it('reads a note only when the canonical page and embedded article ID match', async () => {
  const canonical = `${mobile}/webapp/you/community/detail?articleId=42`
  let displayedId = 42
  const { page, goto } = browser([], (script, href) => runInNewContext(script, {
    location: { href },
    document: { querySelector: () => ({ textContent: JSON.stringify({ props: { pageProps: {
      query: { articleId: '42' }, initialState: { article: {
        id: displayedId, content: '正文', summary: { title: '标题', publishDisplayTime: '2026-11-04' },
      } },
    } } }) }) },
  }))
  const args = { url: `${mobile}/webapp/you/tripshoot/paipai/detail/detail?articleId=42&seo=0` }
  await expect(readCtripArticle({ page, fetch, args })).resolves.toEqual([
    { id: 'note-42', title: '标题', content: '正文', url: canonical, publishedAt: '2026-11-04' },
  ])
  expect(goto).toHaveBeenCalledWith(canonical)
  displayedId = 43
  await expect(readCtripArticle({ page, fetch, args })).rejects.toThrow('Matching Ctrip community note body')
})

it('reads only the actor’s native Ctrip following roster and rechecks it after reading notes', async () => {
  const { page, goto } = browser([[roster(true)], [notes(author, [note(42, author)])], [roster(true)]], ownProfile)
  const selected = wave4D06TravelFeeds[0]?.commands.F2
  expect(selected?.authentication).toBe('required')
  await expect(reader(selected)({ page, fetch, args: {} })).resolves.toMatchObject([{ id: 'note-42' }])
  expect(goto).toHaveBeenLastCalledWith(profile)

  const wrongActor = browser([[roster(false)]], ownProfile)
  await expect(reader(selected)({ page: wrongActor.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('includes an author beyond the initial Ctrip roster page and rejects an incomplete next page', async () => {
  const authors = ['B', 'C', 'D', 'E', 'F'].map(prefix => prefix.repeat(32))
  const first = roster(true, authors.slice(0, 4), { startNum: 1, startId: 0, count: 5, next: 23 })
  const wrong = roster(true, authors.slice(4), { startNum: 5, startId: 21, count: 5, next: 0 })
  const next = roster(true, authors.slice(4), { startNum: 5, startId: 23, count: 5, next: 0 })
  const read = reader(wave4D06TravelFeeds[0]?.commands.F2)
  const works = authors.map((id, index) => [notes(id, index === 4 ? [note(95, id)] : [])])
  const active = browser([[first], [wrong, next], ...works, [first], [next]], ownProfile)
  await expect(read({ page: active.page, fetch, args: { limit: 1 } })).resolves.toMatchObject([{ id: 'note-95' }])
  const missing = browser([[first], [wrong]], ownProfile)
  await expect(read({ page: missing.page, fetch, args: { limit: 1 } })).rejects.toThrow('no recognizable platform response')
  expect(missing.goto).toHaveBeenCalledTimes(2)
})

it('retains only exact provider Dianping discovery links and drops their tracking query', async () => {
  const valid = { bizId: '42', title: '店铺体验', userNickName: '点评作者',
    schema: 'https://m.dianping.com/ugcdetail/42?bizType=29&utm_source=shouyefeed' }
  const response = { code: 200, result: { feedsRecordDTOS: [valid, { ...valid, bizId: '43' }] } }
  const { page } = browser([[
    capture(discoveryEndpoint, { sourceId: 3, cityId: 1, pageStart: 0 }, {}),
    capture(discoveryEndpoint, { sourceId: 1, cityId: 1, pageStart: 0 }, response),
  ]])
  await expect(reader(wave4D06DianpingFeeds[0]?.commands.F1)({ page, fetch, args: {} })).resolves.toEqual([
    { id: 'ugc-29-42', title: '店铺体验', url: 'https://m.dianping.com/ugcdetail/42?bizType=29', summary: '点评作者' },
  ])
})

it('reads Fliggy booking and itinerary excerpts only from the matching public mobile product', async () => {
  const url = 'https://outfliggys.m.taobao.com/app/trip/rx-travel-detail/pages/index?id=42'
  let productId = 42
  let challenge = false
  const { page, goto } = browser([], (script, href) => runInNewContext(script, {
    URL,
    location: new URL(challenge ? href.replace('/pages/index', '/pages/index/_____tmd_____/punish') : href + '&_projVer=2.21.35'),
    document: {
      querySelector: (selector: string) => {
        if (selector.includes('meta')) return { content: 'rx-travel-detail' }
        return { innerText: selector.includes('title') ? '旅行产品' : '旅行商家' }
      },
      querySelectorAll: () => [{ innerText: '预约：\n至少提前1天预约' }, { innerText: '游玩\n岛屿一日游' }],
    },
    window: { _er_featrue: { itemId: productId } },
  }))
  const read = reader(fliggyFeed.detail?.command)
  const args = { url: 'https://traveldetail.fliggy.com/item.htm?id=42&scm=tracking' }
  await expect(read({ page, fetch, args })).resolves.toEqual([{
    id: '42', title: '旅行产品', url,
    content: { text: '商家 · 旅行商家\n\n预约：\n至少提前1天预约\n\n游玩\n岛屿一日游', format: 'text', truncated: true },
  }])
  expect(goto).toHaveBeenCalledExactlyOnceWith(url)
  await expect(read({ page, fetch, args: { url: url + '&id=43' } })).rejects.toThrow('Invalid Fliggy product URL')
  productId = 43
  await expect(read({ page, fetch, args })).rejects.toThrow('selected product details')
  challenge = true
  await expect(read({ page, fetch, args })).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
})

it('reads the selected Fliggy supplier’s native updates and reports the provider challenge', async () => {
  const root = 'https://market.m.taobao.com'
  const url = `${root}/app/fliggy-shop/rax-pi/pages/weex?wh_weex=true&bizId=42&bizCode=hotel&pagePath=weitao`
  const endpoint = 'https://h5api.m.taobao.com/h5/mtop.taobao.maserati.fansupgrade.gettabfeeds/1.0/'
  const feed = (seller: string, lastTime: number, body: unknown) => capture(endpoint + '?' + new URLSearchParams({
    data: JSON.stringify({ userId: seller, lastTime, tab: 0 }),
  }).toString(), {}, body)
  const payload = { ret: ['SUCCESS::调用成功'], data: { ok: 'true', result: { data: { isLast: 'true', feedsWithDate: [
    { time: '11月6日' },
    { feedId: 73, weitaoContent: { accountId: '42', title: '新路线发布',
      detailUrl: `${root}/apps/market/content/index.html?contentId=73&source=weitao` } },
    { feedId: 74, weitaoContent: { accountId: '86', title: '别的商家',
      detailUrl: `${root}/apps/market/content/index.html?contentId=74` } },
    { feedId: 75, weitaoContent: { accountId: '42', title: '链接不符',
      detailUrl: `${root}/apps/market/content/index.html?contentId=76` } },
  ] } } } }
  const { page, goto } = browser([[
    feed('86', 0, {}), feed('42', 9, {}),
    feed('42', 0, { ret: ['FAIL_SYS_TOKEN_EMPTY::令牌为空'] }), feed('42', 0, payload),
  ]])
  const selected = fliggyFeed.commands.F5
  const read = reader(selected)
  expect(selected?.authentication).toBe('required')
  await expect(read({ page, fetch, args: { seller: url } })).resolves.toEqual([{
    id: '73', title: '新路线发布', url: `${root}/apps/market/content/index.html?contentId=73`,
  }])
  expect(goto).toHaveBeenCalledExactlyOnceWith(url)
  const challenged = browser([[feed('42', 0, { ret: ['RGV587_ERROR::SM::哎哟喂,被挤爆啦,请稍后重试!'] })]])
  await expect(read({ page: challenged.page, fetch, args: { seller: '42' } }))
    .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  const signedOut = browser([[feed('42', 0, { ret: ['RGV587_ERROR::SM'], data: { url: 'https://login.taobao.com/member/login.jhtml' } })]])
  await expect(read({ page: signedOut.page, fetch, args: { seller: '42' } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('continues Fliggy supplier updates only with the tab and cursor selected by the supplier page', async () => {
  const root = 'https://market.m.taobao.com'
  const endpoint = 'https://h5api.m.taobao.com/h5/mtop.taobao.maserati.fansupgrade.gettabfeeds/1.0/'
  const feed = (lastTime: number, tab: number, id: number, isLast: boolean, next?: string) => capture(
    endpoint + '?' + new URLSearchParams({ data: JSON.stringify({ userId: 42, lastTime, tab }) }).toString(),
    {},
    { ret: ['SUCCESS::调用成功'], data: { ok: true, result: { data: {
      isLast, lastTime: next, tabs: [{ value: '3' }],
      feedsWithDate: [{ feedId: id, weitaoContent: { accountId: '42', title: '旅行商家动态',
        detailUrl: `${root}/apps/market/content/index.html?contentId=${id}` } }],
    } } } },
  )
  const { page } = browser([[feed(0, 0, 73, false, '123')], [
    feed(123, 2, 74, true), feed(456, 3, 75, true), feed(123, 3, 76, true),
  ]])
  const read = reader(fliggyFeed.commands.F5)
  await expect(read({ page, fetch, args: { seller: '42' } })).resolves.toMatchObject([{ id: '73' }, { id: '76' }])
  const repeated = browser([[feed(0, 0, 73, false, '123')], [feed(123, 3, 76, false, '123')]])
  await expect(read({ page: repeated.page, fetch, args: { seller: '42' } })).rejects.toThrow('next supplier updates page')
})

it('reads only the selected Dianping board and requires the shop’s visible rank', async () => {
  const mobile = 'https://m.dianping.com'
  const rankKey = 'a'.repeat(64)
  const target = `${mobile}/rankinglist/index?rankKey=${rankKey}`
  let position = '01'
  const { page, goto } = browser([], (script, href) => runInNewContext(script, {
    location: new URL(href),
    document: {
      querySelector: () => ({ __vue__: { $store: { state: {
        rankKey, baseInfo: { cityId: 1, regionName: '上海', categoryName: '咖啡', sortName: '热门', updateTime: '11月6日' },
        shopList: [{ shopUuid: 'Example42', shopName: '咖啡店', shopBranchName: '分店' }],
      } } } }),
      querySelectorAll: () => [{ textContent: position }],
    },
  }))
  const read = reader(wave4D06DianpingFeeds[0]?.commands.F4)
  await expect(read({ page, fetch, args: { board: target + '&utm_source=ranking' } })).resolves.toEqual([
    { id: 'Example42', title: '咖啡店 (分店)', url: `${mobile}/shop/Example42`, summary: '上海 · 咖啡 · 咖啡热门榜 · 11月6日 · 第 1 名' },
  ])
  expect(goto).toHaveBeenCalledWith(target)
  position = '02'
  await expect(read({ page, fetch, args: { board: target } })).rejects.toThrow('matching shops and rank positions')
})

it('reads Meituan recommendations only for the verified signed-in user and selected delivery location', async () => {
  const origin = 'https://h5.waimai.meituan.com'
  const mine = origin + '/waimai/mindex/mine'
  const api = 'https://i.waimai.meituan.com/tsp/open/openh5/home/shopList'
  const payload = { code: '0', data: JSON.stringify({ module_list: [{
    module_list: [{ string_data: JSON.stringify({
      wm_poi_id: 42, poi_name: '餐厅', delivery_time_tip: '25分钟', poi_id_str: 'place_42',
      scheme: origin + '/waimai/mindex/menu?mtShopId=42',
    }) }],
    json_data: { page: { has_next_page: false } },
  }] }) }
  const request = new URLSearchParams({
    page_index: '0', offset: '0', content_personalized_switch: '1', wm_latitude: '1000000', wm_longitude: '2000000',
  }).toString()
  let locationSelected = true
  const { page, goto } = browser([[
    { ...capture(api, {}, {}), requestBodyPreview: request.replace('switch=1', 'switch=0') },
    { ...capture(api, {}, payload), requestBodyPreview: request },
  ]], (script, href) => runInNewContext(script, {
    location: { href },
    document: { querySelector: () => ({
      __reactFiber$fixture: { memoizedState: { loginState: true, userName: '会员' } },
    }), cookie: 'userId=42' },
    localStorage: { getItem: () => JSON.stringify(locationSelected ? { pickedPOI: { lat: 1, lng: 2, poi: '选定位置' } } : {}) },
    performance,
  }))
  const selected = wave4D06MeituanFeeds[0]?.commands.F1
  expect(selected?.authPage?.url).toBe(mine)
  await expect(reader(selected)({ page, fetch, args: {} })).resolves.toEqual([{
    id: '42', title: '餐厅', summary: '25分钟', url: origin + '/waimai/mindex/menu?mtShopId=42&poi_id_str=place_42',
  }])
  expect(goto).toHaveBeenLastCalledWith(mine)
  locationSelected = false
  await expect(reader(selected)({ page, fetch, args: {} })).rejects.toThrow('Choose a delivery location')
})

it('keeps only Meituan merchant matches from the requested keyword search', async () => {
  const api = 'https://i.waimai.meituan.com/openh5/search/globalpage'
  const payload = { code: 0, data: { module_list: [{
    module_id: 'poi_mode', mach_template_id: 'wm_search_category_template_v2',
    string_data: JSON.stringify({ wm_poi: { id: 42, name: '咖啡店' } }),
  }, {
    module_id: 'poi_mode', mach_template_id: 'wm_search_recommend_poi_template_v2',
    string_data: JSON.stringify({ wm_poi: { id: 43, name: '推荐店' } }),
  }] } }
  const captured = (keyword: string) => ({
    ...capture(api, {}, payload), requestBodyPreview: new URLSearchParams({ keyword, page_index: '0' }).toString(),
  })
  const { page } = browser([[captured('别的词'), captured('咖啡')]], () => '42')
  const selected = wave4D06MeituanFeeds[0]?.search?.command
  await expect(reader(selected)({ page, fetch, args: { query: '咖啡' } })).resolves.toEqual([{
    id: '42', title: '咖啡店', url: 'https://h5.waimai.meituan.com/waimai/mindex/menu?mtShopId=42',
  }])
})

it('checks both requested and returned Meituan merchant IDs before reading details', async () => {
  const api = 'https://i.waimai.meituan.com/openh5/poi/info'
  const url = 'https://h5.waimai.meituan.com/waimai/mindex/menu?mtShopId=42'
  const response = (id: number) => ({
    ...capture(api, {}, { code: 0, data: { poi_info: { id, name: '咖啡店', bulletin: '门店公告' } } }),
    requestBodyPreview: 'mtWmPoiId=42',
  })
  const read = reader(wave4D06MeituanFeeds[0]?.detail?.command)
  await expect(read({ page: browser([[response(43)]], () => '42').page, fetch, args: { url } }))
    .rejects.toThrow('selected merchant')
  await expect(read({ page: browser([[response(42)]], () => '42').page, fetch, args: { url } }))
    .resolves.toEqual([{ id: '42', title: '咖啡店', url, content: '门店公告' }])
})

it('collects Autohome posts from the current account’s own follow preview only', async () => {
  const origin = 'https://i.autohome.com.cn'
  const roster = [origin + '/87']
  let rosterOwner = '42'
  let account = '42'
  let rosterCount = '1'
  const { page, goto } = browser([], (script, href) => {
    const profileId = new URL(href).pathname.split('/')[1]
    const link = { href: 'https://club.autohome.com.cn/bbs/thread/77be38769850c9d6/51624899-1.html#pvareaid=104340',
      textContent: '主帖' }
    return runInNewContext(script, {
      location: new URL(href), window: { currentId: account },
      document: { title: '车友的首页_汽车之家', querySelector: (selector: string) => {
        if (selector === '#TuserId') return profileId ? { value: profileId === '42' ? rosterOwner : profileId } : null
        if (selector.includes('state-mes')) return { textContent: rosterCount }
        if (selector === '.attention-box .attention-people') return {
          querySelector: () => ({ textContent: '关注的人', querySelector: () => ({ getAttribute: () => '/42/following' }) }),
          querySelectorAll: () => roster.map(href => ({ href })),
        }
        if (selector === '#myTopicListData') return { querySelectorAll: () => [{
          querySelector: (selector: string) => selector === 'div'
            ? { firstChild: { textContent: '2016-4-18 23:16 发布在：' } } : link,
        }] }
        return null
      } },
    })
  })
  const selected = wave4D06AutohomeFeeds[0]?.commands.F2
  await expect(reader(selected)({ page, fetch, args: { view: 'forumPosts' } })).resolves.toEqual([{
    id: '51624899', title: '主帖', url: 'https://club.autohome.com.cn/bbs/thread/77be38769850c9d6/51624899-1.html',
    publishedAt: '2016-04-18T23:16:00+08:00', summary: '车友',
  }])
  expect(goto).toHaveBeenLastCalledWith(origin + '/')
  roster.push(...['88', '89', '90', '91'].map(id => `${origin}/${id}`))
  rosterCount = '14'
  await expect(reader(selected)({ page, fetch, args: { view: 'forumPosts' } })).resolves.toMatchObject([{ id: '51624899' }])
  expect(goto).toHaveBeenCalledWith(origin + '/91/')
  rosterOwner = '63'
  await expect(reader(selected)({ page, fetch, args: { view: 'forumPosts' } })).rejects.toThrow('account’s following preview')
  account = '0'
  await expect(reader(selected)({ page, fetch, args: { view: 'forumPosts' } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads the matching Autohome thread’s original post body', async () => {
  const url = 'https://club.autohome.com.cn/bbs/thread/77be38769850c9d6/51624899-1.html'
  let topicId = '51624899'
  const selectors = new Map([
    ['.post-title', { textContent: '主帖标题' }],
    ['.post-handle-publish strong', { textContent: '2016-04-18 23:16:10' }],
    ['.post-container', { innerText: '第一段\n\n第二段' }],
  ])
  const { page, goto } = browser([], (script, href) => runInNewContext(script, {
    location: new URL(href),
    document: { querySelector: () => ({ querySelector: (selector: string) => selector === '.js-topic-ip'
      ? { getAttribute: () => topicId } : selectors.get(selector) }) },
  }))
  const read = reader(automotiveFeedDetails.find(item => item.sourceName === '汽车之家')?.detail?.command)
  await expect(read({ page, fetch, args: { url: url + '#pvareaid=104340' } })).resolves.toEqual([{
    id: '51624899', url, title: '主帖标题', publishedAt: '2016-04-18 23:16:10',
    content: { text: '第一段\n\n第二段', format: 'text' },
  }])
  expect(goto).toHaveBeenCalledExactlyOnceWith(url)
  topicId = '51624900'
  await expect(read({ page, fetch, args: { url } })).rejects.toThrow('Matching article content')
})
