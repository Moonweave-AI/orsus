import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { normalizeOpenCliRows, openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError, type FeedCommand } from '../src/feed-descriptor.ts'
import { wave4D06DianpingFeeds } from '../src/feed-sources/wave4/d06-dianping.ts'
import { dongchediContentFeeds } from '../src/feed-sources/wave4/d06-dongchedi.ts'
import { mafengwoTravelFeeds } from '../src/feed-sources/wave4/d06-mafengwo.ts'

const mfw = 'https://www.mafengwo.cn'
const mobile = 'https://m.mafengwo.cn'
const dcd = 'https://www.dongchedi.com'

interface DocumentState {
  html: string
  url?: string
  cookie?: string
  state?: object
  onClick?: { selector: string; html: string; state?: object }
}

function browser(documents: Readonly<Record<string, DocumentState>>, captures: unknown[][] = []) {
  let document: DocumentState
  let href = ''
  const methods = {
    goto: vi.fn(async (target: string) => {
      const next = documents[target]
      if (!next) throw new Error('Unexpected navigation: ' + target)
      document = next
      href = next.url ?? target
    }),
    evaluate: vi.fn(async (script: string): Promise<unknown> => {
      if (script === 'location.href') return href
      const dom = new JSDOM(document.html, { url: href })
      try {
        if (document.cookie) Object.defineProperty(dom.window.document, 'cookie', { value: document.cookie })
        const { onClick, ...beforeClick } = document
        if (onClick) dom.window.document.querySelector(onClick.selector)?.addEventListener('click', () => {
          document = { ...beforeClick, html: onClick.html, ...(onClick.state && { state: onClick.state }) }
        })
        Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
        return runInNewContext(script, { document: dom.window.document, location: dom.window.location,
          DOMParser: dom.window.DOMParser, URL, URLSearchParams, performance, window: { scrollTo() {}, ...document.state } })
      } finally {
        dom.window.close()
      }
    }),
    startNetworkCapture: vi.fn(async () => true),
    readNetworkCapture: vi.fn(async () => captures.shift() ?? []),
    wait: vi.fn(async () => {}),
  }
  return { page: new Proxy({} as IPage, {
    get(_target, name): unknown {
      if (!(name in methods)) throw new Error(`Unexpected browser method ${String(name)}`)
      return Reflect.get(methods, name)
    },
  }), ...methods }
}

function local(command: FeedCommand | undefined) {
  if (command?.driver !== 'local') throw new Error('Expected a local command')
  return command.read
}

it('retains Chejiahao works by the selected author and reads only the matching published item', async () => {
  const origin = 'https://chejiahao.autohome.com.cn'
  const author = origin + '/Authors/53?infotype=1'
  const item = origin + '/info/81'
  const card = (id: number, byline: number) => `<div pageId="1793357502000,${id}" data-infoid="${id}" class="identclass">
    <a href="/info/${id}#pvareaid=1"><div class="title">车评</div></a>
    <div class="userInfo"><div class="cover"><a href="/Authors/${byline}"><span>车评人</span></a></div>
    <div class="info"><span>2026-10-30 10:51</span></div></div>
    </div>`
  const profile = `<div class="author-header"><div class="author-message"><div class="topA"><div class="name">车评人</div>
    <div class="author-fol" data-uid="53"></div></div></div></div>
    <div id="divAuthorInfo"><div class="all-author">${card(82, 75)}${card(81, 53)}</div></div>`
  const state = (id: number) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    page: '/chejiahao', query: { articleid: 81 }, props: { pageProps: { article: {
      idString: '81', articleContent: { bizId: id, publish: true, title: '车评', content: '<p>原始车评正文。</p>', publishDate: '2026-10-30 10:51:42' },
    } } },
  })}</script>`
  const routes = { [author]: { html: profile, state: { Config: { UserId: '53', InfoType: '1' } } }, [item]: { html: state(81) } }
  const source = openCliFeedDescriptors.find(source => source.sourceName === '汽车之家')
  if (!source?.commands.F5 || !source.detail) throw new Error('Expected the registered Autohome creator and detail commands')
  const active = browser(routes)
  await expect(runFeedCommand(source, source.commands.F5, active.page, 20, 65_536, author + '#pvareaid=7'))
    .resolves.toMatchObject([{ id: '81', url: item, title: '车评', publishedAt: '2026-10-30T10:51:00+08:00' }])
  await expect(runFeedCommand(source, source.detail.command, active.page, 1, 65_536, item))
    .resolves.toMatchObject([{ id: '81', content: { text: '原始车评正文。', format: 'text' }, publishedAt: '2026-10-30T10:51:42+08:00' }])
  const wrong = browser({ ...routes, [item]: { html: state(82) } })
  await expect(runFeedCommand(source, source.detail.command, wrong.page, 1, 65_536, item))
    .rejects.toThrow('Matching article content')
})

it('defaults to the verified owner’s Chejiahao followed works and refuses a different account', async () => {
  const own = 'https://i.autohome.com.cn/'
  const following = 'https://chejiahao.m.autohome.com.cn/authors?ismySelf=1'
  const source = openCliFeedDescriptors.find(source => source.sourceName === '汽车之家')
  if (!source?.commands.F2 || !source.detail) throw new Error('Missing the registered Autohome followed works')
  const card = (id: string, title: string) => `<section class="module-card" data-info-id="${id}" data-info-type="1">
    <div data-infoid="${id}" data-infotype="1" data-listview-go-info="true"><p>${title}</p></div>
    <div class="bottomInfo"><div class="user"><strong>受关注作者</strong></div><b class="publishDate">今天</b></div></section>`
  const postUrl = 'https://chejiahao.autohome.com.cn/info/811'
  const routes = {
    [own]: { html: '', state: { currentId: '42' } },
    [following]: {
      html: `<div class="athm-19nav-channel__title">我的关注</div>
        <section class="pgc-myfocus"><section data-action="listview" data-show-type="1">${card('811', '关注车评')}</section></section>
        <section data-action="listview">${card('812', '其他推荐')}</section>`,
      cookie: 'autouserid=42; clubUserShow=42%7Cexample',
      state: { UserHelper: { Islogin: () => true }, config: { page: { start: 1, pagesize: 20, totalcount: 1 } } },
    },
    [postUrl]: { html: nextData('/chejiahao', { article: {
      idString: '811', articleContent: { bizId: '811', title: '关注车评', publish: true, content: '<p>关注作者的完整车评。</p>' },
    } }, { articleid: '811' }) },
  }
  const active = browser(routes)
  const items = await runFeedCommand(source, source.commands.F2, active.page, 20, 65_536)
  expect(items).toMatchObject([{ id: '811', url: postUrl, title: '关注车评', summary: '受关注作者 · 今天' }])
  const retention = new FeedCollection(65_536)
  const saved = retention.retain(source.id, 'F2', undefined, {
    status: 'ok', items: [...items], fetchedAt: '2026-11-06T12:00:00Z',
  }, 'actor-42')
  const snapshot = { source: source.id, flow: 'F2' as const, accountKey: 'actor-42', snapshot: saved }
  const hits = retention.search({ mode: 'collected', source: source.id, flow: 'F2', query: '关注车评' }, [snapshot])
  const selected = hits.status === 'ok' ? hits.items[0] : undefined
  if (!selected?.ref || !selected.item.url) throw new Error('Autohome did not retain the followed work')
  expect(selected.item.id).toBe('811')
  await expect(runFeedCommand(source, source.detail.command, active.page, 1, 65_536, selected.item.url))
    .resolves.toMatchObject([{ id: '811', content: { text: '关注作者的完整车评。', format: 'text' } }])
  const other = browser({ ...routes, [following]: { ...routes[following], cookie: 'autouserid=9; clubUserShow=9%7Cexample' } })
  await expect(runFeedCommand(source, source.commands.F2, other.page, 20, 65_536))
    .rejects.toBeInstanceOf(FeedAuthRequiredError)
  const pageHtml = (cards: string) => `<div class="athm-19nav-channel__title">我的关注</div><section class="pgc-myfocus">
    <section data-action="listview" data-show-type="1">${cards}</section><section data-action="loadmore">加载更多</section></section>`
  const pageState = (start: number) => ({
    ...routes[following].state, config: { page: { start, pagesize: 20, totalcount: 2 } },
  })
  const next = browser({ ...routes, [following]: { ...routes[following], html: pageHtml(card('811', '关注车评')),
    state: pageState(1), onClick: { selector: '[data-action="loadmore"]',
      html: pageHtml(card('811', '关注车评') + card('813', '第二页车评')), state: pageState(21) },
  } })
  await expect(runFeedCommand(source, source.commands.F2, next.page, 20, 65_536))
    .resolves.toMatchObject([{ id: '811' }, { id: '813' }])
})

function profile(user: number, name: string, note: number, roster = ''): string {
  return `<a class="tags_link" href="/u/${user}/note.html">TA的游记</a>
    <div class="MAvatar"><div class="MAvaName">${name}</div>${roster}</div>
    <div class="my_notes"><div class="notes_list"><ul><li data-order="1">
      <div class="note_title"><a data-japp="articleding" data-iid="${note}"></a></div>
      <div class="note_info"><h3><a href="/i/${note}.html">旅行笔记</a></h3><span class="time">2026-09-20 11:11:28</span></div>
      <div class="note_word">第一天出发</div>
    </li></ul></div></div>`
}

it('reads Mafengwo’s selected author through its canonical profile alias', async () => {
  const { page } = browser({ [mfw + '/u/77062683.html']: {
    url: mfw + '/u/maplecoco.html', state: { Env: { target_uid: 77062683, UID: 0 } },
    html: profile(77062683, '枫行旅世界', 24920015),
  }, [mfw + '/group/']: { html: '' } })
  const read = local(mafengwoTravelFeeds.commands.F5)
  await expect(read({ page, fetch, args: { author: '77062683' } })).resolves.toEqual([{
    id: '24920015', title: '旅行笔记', url: mobile + '/i/24920015.html',
    publishedAt: '2026-09-20T11:11:28+08:00', summary: '枫行旅世界 · 第一天出发',
  }])
  const wrong = browser({ [mfw + '/u/77062683.html']: {
    url: mfw + '/u/maplecoco.html', state: { Env: { target_uid: 166011, UID: 0 } },
    html: profile(166011, '另一位作者', 24920015),
  } })
  await expect(read({ page: wrong.page, fetch, args: { author: '77062683' } })).rejects.toThrow('selected author profile')
})

it('reads Mafengwo following from the current account’s own roster', async () => {
  const roster = `<a href="/friend/index/follow?uid=32">1</a>
    <div id="_j_followcnt"><ul class="_j_followlist"><li><p><a href="/u/41.html">蜂友</a></p></li></ul></div>`
  const { page, goto } = browser({
    [mfw + '/group/']: { html: '', state: { Env: { UID: 32 } } },
    [mfw + '/u/32.html']: { html: profile(32, '本人', 44, roster), state: { Env: { target_uid: 32, UID: 32 } } },
    [mfw + '/u/41.html']: { html: profile(41, '蜂友', 42), state: { Env: { target_uid: 41, UID: 32 } } },
  })
  const read = local(mafengwoTravelFeeds.commands.F2)
  await expect(read({ page, fetch, args: {} })).resolves.toMatchObject([{ id: '42', summary: '蜂友 · 第一天出发' }])
  expect(goto.mock.calls.map(([target]) => target)).toEqual([
    mfw + '/group/', mfw + '/u/32.html', mfw + '/u/41.html', mfw + '/u/32.html', mfw + '/group/',
  ])
  const guest = browser({ [mfw + '/group/']: { html: '', state: { Env: { UID: 0 } } } })
  await expect(read({ page: guest.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads Mafengwo notes from authors on the final carousel page and rejects a stale page', async () => {
  const selector = '._j_follow_page_action ._j_next'
  const memberList = (ids: number[], last = false) => `<a href="/friend/index/follow?uid=32">5</a>
    <div id="_j_followcnt"><ul class="_j_followlist">${ids.map(id => `<li><p><a href="/u/${id}.html">蜂友</a></p></li>`).join('')}</ul>
    <div class="_j_follow_page_action" data-total="5"><span class="_j_next${last ? ' disabled' : ''}"></span></div></div>`
  const first = profile(32, '本人', 44, memberList([41, 42, 43, 44]))
  const final = profile(32, '本人', 44, memberList([45], true))
  const ownProfile = { html: first, state: { Env: { target_uid: 32, UID: 32 } } }
  const routes = {
    [mfw + '/group/']: { html: '', state: { Env: { UID: 32 } } },
    [mfw + '/u/32.html']: { ...ownProfile, onClick: { selector, html: final } },
    ...Object.fromEntries([41, 42, 43, 44, 45].map(id => [`${mfw}/u/${id}.html`, {
      html: profile(id, `蜂友 ${id}`, id + 300).replace('2026-09-20', id === 45 ? '2026-10-20' : '2026-09-20'),
      state: { Env: { target_uid: id, UID: 32 } },
    }])),
  }
  const read = local(mafengwoTravelFeeds.commands.F2)
  const active = browser(routes)
  await expect(read({ page: active.page, fetch, args: { limit: 1 } })).resolves.toMatchObject([{ id: '345' }])
  const stale = browser({ ...routes, [mfw + '/u/32.html']: { ...ownProfile, onClick: { selector, html: first } } })
  await expect(read({ page: stale.page, fetch, args: { limit: 1 } })).rejects.toThrow('selected author profile')
  expect(stale.goto).toHaveBeenCalledTimes(2)
})

it('keeps only recent directory topics carrying the selected Mafengwo group link', async () => {
  const row = (group: string, post: string) => `<tr><td class="topic_tit"><h3><a href="/g/i/${post}.html">活动帖</a></h3></td>
    <td class="group_tit"><a href="/g/${group}.html">小组</a></td><td class="author"><a href="/u/42.html"><span>蜂友</span></a></td></tr>`
  const { page } = browser({ [mfw + '/group/']: { html: `<table><tbody class="topic_new" id="new_article">
    ${row('12', '141')}${row('13', '142')}</tbody></table>` } })
  const read = local(mafengwoTravelFeeds.commands.F3)
  await expect(read({ page, fetch, args: { group: mfw + '/g/13.html' } })).resolves.toEqual([
    { id: '142', title: '活动帖', url: mfw + '/g/i/142.html', summary: '蜂友' },
  ])
  await expect(read({ page, fetch, args: { group: '14' } })).rejects.toThrow('public directory')
})

it('reads the native latest posts only for the selected Mafengwo regional community', async () => {
  const home = mfw + '/rudder/'
  const panel = (id: number, label: string) => `<div class="duo-mark"><div class="dm-pop"><dl><dt>
    <a href="/g/${id}0.html"><span class="d-name">${label}</span></a>
    <a class="_j_set_default" data-rid="${id}">设为常驻舵</a>
    <a class="_j_set_follow" data-rid="${id}" data-name="${label}">关注</a></dt></dl></div></div>`
  const { page } = browser({ 'about:blank': { html: '' } })
  await page.goto('about:blank')
  const read = local(mafengwoTravelFeeds.commands.F3)
  const request = vi.fn<typeof fetch>().mockImplementation(async url => url === home
    ? new Response(panel(34, '川舵') + panel(14, '冀舵') + '<a class="_j_get_topic" data-type="1" data-rid="14">最新帖子</a>')
    : Response.json({ payload: { ret: 1, html: '<li><a href="/i/18090634.html">川舵八周年</a></li>' } }))
  const items = await read({ page, fetch: request, args: { group: 'rudder/34' } })
  expect(items).toMatchObject([{ id: '18090634', title: '川舵八周年', url: mobile + '/i/18090634.html', summary: '川舵' }])
  expect(request).toHaveBeenNthCalledWith(2,
    new URL(mfw + '/rudder/ajax.php?action=change_topic&rid=34&type=1'), { headers: { accept: 'application/json' } },
  )
  await expect(read({ page, fetch: request, args: { group: 'rudder/70' } })).rejects.toThrow('selected regional community')
  expect(request).toHaveBeenCalledTimes(3)
})

it('matches the Mafengwo notes search query and distinguishes an empty rendered list', async () => {
  const search = `${mfw}/search/q.php?q=%E5%8C%97%E4%BA%AC&t=notes`
  const html = `<div id="_j_search_result_left"><div class="_j_search_section" data-category="info">
    <div class="att-list"><ul><li><div class="ct-text"><h3><a href="/i/24826406.html">国博里的中华文明史</a></h3>
    <p class="seg-desc">国博游记</p></div></li></ul></div></div></div>`
  const state = { Env: { search_keyword: '北京', search_type: 'notes', search_page: 1 } }
  const { page } = browser({ [search]: { html, state } })
  const read = local(mafengwoTravelFeeds.search?.command)
  await expect(read({ page, fetch, args: { query: '北京' } })).resolves.toEqual([
    { id: '24826406', title: '国博里的中华文明史', url: mobile + '/i/24826406.html', summary: '国博游记' },
  ])
  const empty = browser({ [search]: { html: html.replace(/<li>[\s\S]*<\/li>/, ''), state } })
  await expect(read({ page: empty.page, fetch, args: { query: '北京' } })).resolves.toEqual([])
  const unrelated = browser({ [search]: { html, state: { Env: { ...state.Env, search_keyword: '日本' } } } })
  await expect(read({ page: unrelated.page, fetch, args: { query: '北京' } })).rejects.toThrow('requested travel-note search')
})

it('returns the exact mobile note text and upstream excerpt indicator', async () => {
  const url = mobile + '/i/24920015.html'
  const html = `<div class="note-detail-page"><div class="note-title">南意</div><section class="note-content">
    <div class="note-chapter"><div class="chapter-title">开篇</div><div class="chapter-desc">十年前的旅行</div></div></section></div>`
  const state = { __NUXT__: { fetch: { 'data-v-3b1e4261:0': {
    noteId: 24920015, detail: { id: 24920015, is_hidden: 0, title: '南意', ctimestamp: 1789873888, is_part: true },
  } } } }
  const { page } = browser({ [url]: { html, state } })
  const read = local(mafengwoTravelFeeds.detail?.command)
  await expect(read({ page, fetch, args: { url: mfw + '/i/24920015.html' } })).resolves.toMatchObject([{
    id: '24920015', url, content: { text: '开篇\n\n十年前的旅行', format: 'text', truncated: true },
  }])
  const challenge = browser({ [url]: { html: '<script src="https://captcha.gtimg.com/TCaptcha.js"></script>' } })
  await expect(read({ page: challenge.page, fetch, args: { url } })).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
})

function nextData(page: string, props: object, query = {}) {
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ page, query, props: { pageProps: props } })}</script>`
}

it('reads only Dongchedi’s native initial recommendation request', async () => {
  const route = dcd + '/news/dynamic_motor_car'
  const url = new URL('/motor/stream_entrance/get_feed_pc/v47/', dcd)
  url.search = new URLSearchParams({ category: 'motor_car', tt_from: 'enter_auto', source: 'pc',
    motor_feed_extra_params: JSON.stringify({ new_feed: true, feed_type: 0 }) }).toString()
  const capture = (source: string) => ({ url: source, captureComplete: true, responseStatus: 200,
    responsePreview: JSON.stringify({ data: [{ unique_id_str: '7619135035098284568', info: {
      title: '新车实测', publish_time: 1773968217, video_duration: 325, user_info: { name: '懂车帝实测' },
    } }] }) })
  const { page } = browser({ [route]: { html: '' } }, [[capture(url.href.replace('motor_car', 'motor_local')), capture(url.href)]])
  await expect(local(dongchediContentFeeds.commands.F1)({ page, fetch, args: {} })).resolves.toMatchObject([{
    id: '7619135035098284568', title: '新车实测', url: dcd + '/video/7619135035098284568',
  }])
  const guest = browser({ [route]: { url: dcd + '/login-required', html: '' } })
  await expect(local(dongchediContentFeeds.commands.F1)({ page: guest.page, fetch, args: {} })).rejects
    .toBeInstanceOf(FeedAuthRequiredError)
})

it('validates Dongchedi topic and creator IDs against the first-party renderer', async () => {
  const topic = dcd + '/topic/37843'
  const creator = dcd + '/user/6480145787'
  const published = { gid_str: '7619135035098284568', title: '实测报告', create_time: 1773968217 }
  const { page } = browser({
    [topic]: { html: nextData('/new_community/topic', { id: '37843', page: 1, topicHead: {},
      topicList: { topic_list: [{ ...published, article_sub_type: 7 }] } }) },
    [creator]: { html: nextData('/new_profile', { profileUserId: '6480145787', currentTab: 'all',
      headData: { info: { user_id_str: '6480145787' } }, contentData: { data: [
        { ...published, article_type: 2, user_info: { user_id: 6480145787, name: '懂车帝原创' } },
        { ...published, gid_str: '7619135035098284569', article_type: 2, user_info: { user_id: 6480145789 } },
      ] } }) },
  })
  await expect(local(dongchediContentFeeds.commands.F3)({ page, fetch, args: { topic } })).resolves.toMatchObject([
    { id: published.gid_str, url: dcd + '/ugc/article/' + published.gid_str },
  ])
  await expect(local(dongchediContentFeeds.commands.F5)({ page, fetch, args: { author: creator } })).resolves.toMatchObject([
    { id: published.gid_str, url: dcd + '/video/' + published.gid_str, summary: '懂车帝原创' },
  ])
  const other = browser({ [topic]: { html: nextData('/new_community/topic', {
    id: '10175', page: 1, topicHead: {}, topicList: { topic_list: [] },
  }) } })
  await expect(local(dongchediContentFeeds.commands.F3)({ page: other.page, fetch, args: { topic } })).rejects.toThrow('requested content')
})

it('uses Dongchedi’s native session check before trusting an account identity', async () => {
  const verifier = dongchediContentFeeds.commands.F1?.authCookies?.verifyActor
  if (!verifier) throw new Error('Dongchedi account verifier is unavailable')
  const sessionFetch = vi.fn(async () => Response.json({ message: 'success', data: { user_id_str: '3984247783162174' } }))
  await expect(verifier(sessionFetch, dcd)).resolves.toBe('3984247783162174')
  expect(sessionFetch).toHaveBeenCalledWith(dcd + '/passport/account/info/v2/')
  await expect(verifier(async () => Response.json({ message: 'error', data: { error_code: 13, user_id: 0 } }), dcd))
    .rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads Dongchedi works from the verified current actor’s actual followed-author roster', async () => {
  const own = dcd + '/user/gzyh/42'
  const followed = dcd + '/user/43'
  const roster = (userId: string) => nextData('/new_profile', { currentTab: 'gzyh', profileUserId: '42', userId,
    headData: { info: { user_id_str: '42' } }, hasMore: false,
    contentData: { user_list: [{ user_id: 43, is_following: true }] },
  })
  const creator = nextData('/new_profile', { currentTab: 'all', profileUserId: '43',
    headData: { info: { user_id_str: '43' } }, contentData: { data: [{ gid_str: '7619135035098284568',
      title: '汽车创作者更新', article_type: 2, create_time: 1773968217, user_info: { user_id: 43 },
    }] },
  })
  const active = browser({ [own]: { html: roster('42') }, [followed]: { html: creator } })
  const sessionFetch = vi.fn(async () => Response.json({ message: 'success', data: { user_id: 42 } }))
  const read = local(dongchediContentFeeds.commands.F2)
  await expect(read({ page: active.page, fetch, sessionFetch, args: {} })).resolves.toMatchObject([
    { id: '7619135035098284568', title: '汽车创作者更新' },
  ])
  expect(active.goto.mock.calls.map(([target]) => target)).toEqual([own, followed, own])
  expect(sessionFetch).toHaveBeenCalledTimes(2)

  const wrong = browser({ [own]: { html: roster('99') } })
  await expect(read({ page: wrong.page, fetch, sessionFetch, args: {} })).rejects.toThrow('requested content')
  expect(wrong.goto).toHaveBeenCalledTimes(1)
  const switched = vi.fn().mockResolvedValueOnce(Response.json({ message: 'success', data: { user_id: 42 } }))
    .mockResolvedValueOnce(Response.json({ message: 'success', data: { user_id: 99 } }))
  await expect(read({ page: active.page, fetch, sessionFetch: switched, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads Dongchedi followed authors beyond the first page and rejects an incomplete roster', async () => {
  const own = dcd + '/user/gzyh/42'
  const roster = nextData('/new_profile', { currentTab: 'gzyh', profileUserId: '42', userId: '42',
    headData: { info: { user_id_str: '42' } }, maxCursor: '512', hasMore: true,
    contentData: { user_list: [43, 44, 45, 46].map(user_id => ({ user_id, is_following: true })) },
  })
  const documents = {
    [own]: { html: roster },
    ...Object.fromEntries([43, 44, 45, 46, 47].map(author => [`${dcd}/user/${author}`, {
      html: nextData('/new_profile', { currentTab: 'all', profileUserId: String(author),
        headData: { info: { user_id_str: String(author) } }, contentData: { data: author === 47 ? [{
          gid_str: '7619135035098284568', title: '第二页作者发布', article_type: 2, create_time: 1773968217,
          user_info: { user_id: author },
        }] : [] },
      }),
    }])),
  }
  const second = (cursor: string, more = false) => ({
    url: `${dcd}/motor/pc/user/focus/user/list?user_id=42&profile_user_id=42&count=40&cursor=${cursor}`,
    captureComplete: true, responseStatus: 200, responsePreview: JSON.stringify({ status: 0, data: {
      return_count: 1, user_list: [{ user_id: 47, is_following: true }], has_more: more, max_cursor: '512',
    } }),
  })
  const sessionFetch = async () => Response.json({ message: 'success', data: { user_id: 42 } })
  const read = local(dongchediContentFeeds.commands.F2)
  const active = browser(documents, [[second('123'), second('512')], [second('512')]])
  await expect(read({ page: active.page, fetch, sessionFetch, args: { limit: 1 } })).resolves.toMatchObject([
    { id: '7619135035098284568', title: '第二页作者发布' },
  ])
  const incomplete = browser(documents, [[second('123')]])
  await expect(read({ page: incomplete.page, fetch, sessionFetch, args: { limit: 1 } })).rejects.toThrow('no recognizable platform response')
  expect(incomplete.goto).toHaveBeenCalledExactlyOnceWith(own)
  const repeated = browser(documents, [[second('512', true)]])
  await expect(read({ page: repeated.page, fetch, sessionFetch, args: { limit: 1 } })).rejects.toThrow('did not advance the following roster cursor')
})

it('retains Dongchedi content found by native keyword and reads its exact canonical item', async () => {
  const searchPage = dcd + '/search?keyword=%E6%B1%BD%E8%BD%A6&currTab=1'
  const item = '7619135035098284568'
  const itemUrl = `${dcd}/article/${item}`
  const canonical = `${dcd}/video/${item}`
  const capture = (keyword: string) => ({
    url: dcd + '/motor/searchapi/search_content_pc/?offset=0&count=10&cur_tab=1&motor_source=pc&format=json&keyword=' + encodeURIComponent(keyword),
    captureComplete: true, responseStatus: 200, responsePreview: JSON.stringify({ has_more: 0, data: [
      { cell_type: 200, group_id: item, group_cell: { title: '汽车试驾', source: '原作者' } },
      { cell_type: 155, series_id: 42, title: '车型目录' },
    ] }),
  })
  const { page } = browser({ [searchPage]: { html: '' }, [itemUrl]: { url: canonical, html:
    nextData('/video/detail', {}, { gid: item }) + '<script type="application/ld+json">{"@type":"VideoObject","name":"汽车试驾","description":"道路试驾的详细解说"}</script>',
  } }, [[capture('无关关键词'), capture('汽车')]])
  const search = local(dongchediContentFeeds.search?.command)
  const items = normalizeOpenCliRows(await search({ page, fetch, args: { query: '汽车' } }), 20, 10000)
  const retained = new FeedCollection(10000).retain(dongchediContentFeeds.id, 'F5', undefined,
    { status: 'ok', fetchedAt: '2026-11-06T11:00:00Z', items: [...items] }, 'actor', '汽车')
  expect(retained.items).toHaveLength(1)
  expect(retained.items[0]?.id).toBe(item)
  const detail = local(dongchediContentFeeds.detail?.command)
  await expect(detail({ page, fetch, args: { url: retained.items[0]?.url } })).resolves.toMatchObject([{
    id: item, url: canonical, content: { text: '道路试驾的详细解说', format: 'text', truncated: true },
  }])
})

it('reads Dianping reviews across matching pages for the selected topic', async () => {
  const origin = 'https://m.dianping.com'
  const target = origin + '/webtopic/home?topicid=917734'
  const response = (topic: string, page: number, item: number, end: boolean) => ({
    url: `${origin}/webtopic/api/topiccomment.bin?topicId=${topic}&sortType=0&limit=20&page=${page}`,
    captureComplete: true, responseStatus: 200, responsePreview: JSON.stringify({ code: 200, data: {
      nextPage: page + 1, isEnd: end, topicContentList: [{ mainId: item, feedType: 1,
        jumpUrl: `${origin}/ugcdetail/${item}?bizType=1&from=app.topic.aggregation`, summary: '到店体验', authorName: '点评作者',
      }],
    } }),
  })
  const { page } = browser({ [target]: { html: '' } }, [
    [response('917735', 1, 42, false), response('917734', 1, 43, false)], [response('917734', 2, 44, true)],
  ])
  const read = local(wave4D06DianpingFeeds[0]?.commands.F3)
  await expect(read({ page, fetch, args: { topic: target } })).resolves.toEqual([43, 44].map(item => ({
    id: `ugc-1-${item}`, url: `${origin}/ugcdetail/${item}?bizType=1`, title: '到店体验', summary: '点评作者 · 到店体验',
  })))
})
