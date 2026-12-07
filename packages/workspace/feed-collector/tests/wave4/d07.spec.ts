import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { wave4D07DetailRoutes, wave4D07Inputs, wave4D07Routes, wave4D07SearchRoutes } from '../../src/platform-batches/wave4/d07.ts'

function routes() {
  const search = wave4D07SearchRoutes[0]
  const detail = wave4D07DetailRoutes[0]
  if (!search || !detail) throw new Error('Missing Moegirlpedia routes')
  return { search, detail }
}

describe('Moegirlpedia public article operations', () => {
  it('returns article links from a MediaWiki search page in provider order', () => {
    const { search } = routes()
    const page = '<template id="MOE_SKIN_TEMPLATE_BODYCONTENT"><div class="searchresults"><ul>' +
      '<li class="mw-search-result mw-search-result-ns-0"><div class="mw-search-result-heading">' +
      '<a href="/Article" title="A &amp; B" data-serp-pos="0">A &amp; <span class="searchmatch">B</span></a></div></li>' +
      '<li class="mw-search-result mw-search-result-ns-2"><div class="mw-search-result-heading">' +
      '<a href="/User:Somebody" title="Somebody" data-serp-pos="1">Somebody</a></div></li></ul></div></template>'
    expect(search.resolve('A & B').searchParams.get('search')).toBe('A & B')
    expect(search.parse(page)).toEqual([{ id: 'https://zh.moegirl.org.cn/Article', title: 'A & B', url: 'https://zh.moegirl.org.cn/Article' }])
  })

  it('distinguishes explicit empty search from a challenge or unexpected redirect', () => {
    const { search } = routes()
    expect(search.parse('<div class="searchresults"><p class="mw-search-nonefound">找不到和查询相匹配的结果。</p></div>')).toEqual([])
    expect(() => search.parse('<div>需要认证</div>')).toThrow('invalid search page')
  })

  it('reads the article body only when the canonical page matches the selected result', () => {
    const { detail } = routes()
    const url = 'https://zh.moegirl.org.cn/Article'
    const item = { id: url, url, title: 'Article' }
    const body = `<link rel="canonical" href="${url}"><aside>Navigation</aside><template id="MOE_SKIN_TEMPLATE_BODYCONTENT"><div id="mw-content-text"><div class="mw-parser-output"><p>Article body</p></div></div></template>`
    expect(detail.resolve(item, 'F3')?.href).toBe(url)
    expect(detail.parse(body, item)).toEqual({ text: '<p>Article body</p>', format: 'html' })
    expect(detail.parse(body.replace(url, `${url}2`), item)).toBeUndefined()
    expect(detail.resolve({ ...item, url: 'https://outside.example/Article' }, 'F3')).toBeUndefined()
  })
})

describe('Gamersky community post detail', () => {
  it('reads the selected forum post body and verifies both post and forum identities', () => {
    const route = wave4D07DetailRoutes.find(item => item.sourceName === '游民星空')
    if (!route) throw new Error('Missing Gamersky item route')
    const item = { id: '1042', title: '圈子帖子', url: 'https://club.gamersky.com/activity/1042?club=116' }
    const page = '<hidden class="clubId" data-clubid="116"></hidden>' +
      '<div class="qzcmt-cont" cmtid="1042"><div class="qzcmt-content-txt GSContent"><p>帖子正文</p></div></div>'
    expect(route.resolve(item, 'F3')?.href).toBe(item.url)
    expect(route.resolve({ ...item, id: '1001' }, 'F3')).toBeUndefined()
    expect(route.resolve(item, 'F5')).toBeUndefined()
    expect(route.parse(page, item)).toEqual({ text: '<p>帖子正文</p>', format: 'html' })
    expect(route.parse(page.replace('data-clubid="116"', 'data-clubid="999"'), item)).toBeUndefined()
  })
})

describe('Haoyou selected game forum', () => {
  it('keeps player topics and publisher posts in their respective flows', async () => {
    const page = `<link rel="alternate" href="https://m.3839.com/a/143964.htm">
      <a href="https://bbs.3839.com/thread-99.htm">Banner</a><div id="hot_topic_list">
      <ul class="sideTab"><li>官方资讯</li><li>爆友热聊</li><li>精华帖</li></ul><div class="side-post">
        <ul><li><a href="https://bbs.3839.com/thread-10.htm"><em class="title"><span class="sp-type">置顶</span>版本活动</em></a></li></ul>
        <ul><li><a href="https://bbs.3839.com/thread-11.htm"><p class="p1">游戏攻略</p><p class="p2">正文摘录</p></a></li></ul>
        <ul><li><a href="https://bbs.3839.com/thread-12.htm"><em class="title">玩家创作</em></a></li></ul>
      </div></div>`
    for (const [flow, ids] of [['F3', ['11', '12']], ['F5', ['10']]] as const) {
      const adapter = wave4D07Inputs.find(([source, reader]) => source === '好游快爆' && reader.flows.includes(flow))?.[1]
      const url = adapter?.resolve('143964', flow)
      if (!adapter?.readFixed || !url) throw new Error('Missing Haoyou forum reader')
      expect(url.href).toBe('https://www.3839.com/a/143964.htm')
      expect(adapter.resolve('https://elsewhere.example/a/143964.htm', flow)).toBeUndefined()
      const items = await adapter.readFixed(url, async () => new Response(page))
      expect(items.map(item => item.id)).toEqual(ids)
      expect(items[0]?.title).toBe(flow === 'F3' ? '游戏攻略' : '版本活动')
      if (flow === 'F3') expect(items[0]?.summary).toBe('正文摘录')
      await expect(adapter.readFixed(url, async () => new Response(page.replace('a/143964.htm', 'a/143965.htm'))))
        .rejects.toThrow('selected game forum')
    }
  })

  it('keeps only posts tied to the selected author profile', async () => {
    const adapter = wave4D07Inputs.find(([source, reader]) => source === '好游快爆' && reader.flows.includes('F5'))?.[1]
    const url = adapter?.resolve('https://www.3839.com/zone/user/10125', 'F5')
    if (!adapter?.readFixed || !url) throw new Error('Missing Haoyou author reader')
    const row = { dynamic_type: 'topic', link: 'https://bbs.3839.com/thread-10.htm', user: { uid: '10125' },
      topic_info: { id: '10', title: '作者帖', original_content: '有限摘录' } }
    const items = await adapter.readFixed(url, async (request, init) => {
      expect(typeof request === 'string' ? request : request instanceof URL ? request.href : request.url).toBe('https://www.3839.com/app/hykb_web/api/api_user.php')
      expect(init?.body instanceof URLSearchParams ? init.body.toString() : init?.body).toBe('ac=dynamic_topic&last_id=&cursor=&vuid=10125')
      return Response.json({ code: 100, result: { data: [row] } })
    })
    expect(items).toEqual([{ id: '10', url: row.link, title: '作者帖', summary: '有限摘录' }])
    await expect(adapter.readFixed(url, async () => Response.json({ code: 100, result: { data: [{ ...row, user: { uid: '12' } }] } })))
      .rejects.toThrow('outside the selected creator')
  })
})

describe('Keylol weekly ranking and public posts', () => {
  it('retains the weekly heat order and rejects a different forum or period', () => {
    const route = wave4D07Routes.find(item => item.sourceName === 'SteamCN社区')
    if (!route?.parse) throw new Error('Missing Keylol ranking')
    const parse = route.parse
    const filter = '/forum.php?mod=forumdisplay&amp;fid=129&amp;'
    const page = `<div class="active"><a href="${filter}filter=heat&amp;orderby=heats">最火人气</a></div>
      <div class="active"><a href="${filter}filter=dateline&amp;dateline=604800">本周</a></div>
      <table summary="forum_129" id="threadlisttableid">
        <tbody id="normalthread_90"><tr><th><a class="s xst">热门评测</a></th></tr></tbody>
        <tbody id="normalthread_93"><tr><th><a class="s xst">另一篇评测</a></th></tr></tbody>
      </table>`
    expect(route.flow).toBe('F4')
    expect(parse(page).map(item => item.id)).toEqual(['90', '93'])
    expect(() => parse(page.replace('forum_129', 'forum_31'))).toThrow('invalid weekly ranking')
    expect(() => parse(page.replace('dateline=604800', 'dateline=2592000'))).toThrow('invalid weekly ranking')
  })

  it('reads only the original post and requires the exact thread identity', () => {
    const route = wave4D07DetailRoutes.find(item => item.sourceName === 'SteamCN社区')
    if (!route) throw new Error('Missing Keylol detail')
    const url = 'https://keylol.com/t90-1-1'
    const item = { id: '90', title: '热门评测', url }
    const page = `<link rel="canonical" href="${url}"><div id="postlist">
      <div id="post_123"><div class="t_f" id="postmessage_123"><div class="rnd_ai_pr">广告</div><p>首帖正文</p></div></div>
      <div id="post_124"><div class="t_f" id="postmessage_124"><p>回复</p></div></div>
      </div>`
    expect(route.resolve(item, 'F3')?.href).toBe(url)
    expect(route.resolve(item, 'F4')?.href).toBe(url)
    expect(route.resolve({ ...item, id: '91' }, 'F4')).toBeUndefined()
    expect(route.parse(page, item)).toEqual({ text: '<p>首帖正文</p>', format: 'html' })
    expect(route.parse(page.replace(url, 'https://keylol.com/t91-1-1'), item)).toBeUndefined()
    expect(route.parse(page.replace('postmessage_123', 'postmessage_125'), item)).toBeUndefined()
  })
})

describe('Qingting daily popular audio albums', () => {
  it('retains the provider chart order with canonical album links and period', () => {
    const route = wave4D07Routes.find(item => item.sourceName === '蜻蜓FM' && item.flow === 'F4')
    if (!route?.parse) throw new Error('Missing Qingting daily chart')
    const parse = route.parse
    const rows = [{ title: '专辑 A', desc: '简介', type: 'channel', urlScheme: '/vchannels/4' },
      { title: '专辑 B', type: 'channel', urlScheme: '/vchannels/2' }]
    const page = `<h1 class="tool-bar">排行榜</h1><script>
window.ssrURL="%2Frank%2F"
window.__initStores=${JSON.stringify({ RankStore: { rankList: rows } })}
window.ssr = true;
</script>`
    expect(parse(page)).toEqual([
      { id: '4', title: '专辑 A', url: 'https://www.qtfm.cn/channels/4/', summary: '蜻蜓 FM 每日热门音频专辑 · 第 1 名\n简介' },
      { id: '2', title: '专辑 B', url: 'https://www.qtfm.cn/channels/2/', summary: '蜻蜓 FM 每日热门音频专辑 · 第 2 名' },
    ])
    expect(() => parse(page.replace('排行榜', '搜索热词'))).toThrow('invalid ranking page')
  })
})

describe('Kugou curated playlists', () => {
  it('selects the curated section and keeps the canonical playlist links', () => {
    const route = wave4D07Routes.find(item => item.sourceName === '酷狗音乐' && item.flow === 'F1')
    if (!route?.parse) throw new Error('Missing Kugou curated playlists')
    const parse = route.parse
    const page = `<div id="secoundContent"><h3 class="homep_cm_title_h31">精选歌单</h3>
      <a class="homep_cm_item_st1_a1" href="https://www.kugou.com/songlist/gcid_abcdef/">封面</a>
      <a class="homep_cm_item_st1_a2" href="https://www.kugou.com/songlist/gcid_abcdef/">精选歌单标题</a></div>
      <a class="homep_cm_item_st1_a2" href="https://www.kugou.com/songlist/gcid_other1/">新歌首发</a>`
    expect(parse(page)).toEqual([{ id: 'gcid_abcdef', title: '精选歌单标题', url: 'https://www.kugou.com/songlist/gcid_abcdef/', summary: '酷狗音乐 · 精选歌单' }])
    expect(() => parse(page.replace('www.kugou.com/songlist/gcid_abcdef/">精选', 'external.example/songlist/gcid_abcdef/">精选')))
      .toThrow('invalid curated playlist')
  })
})

function lizhiPage(props: object, largeText = ''): string {
  const frame = largeText ? `a:T${Buffer.byteLength(largeText, 'utf8').toString(16)},${largeText}` : ''
  const row = `${frame}7:${JSON.stringify(['$', '$L12', null, props])}\n`
  return `<script>self.__next_f.push([1,${JSON.stringify(row)}])</script>`
}

describe('Lizhi creator episodes and show notes', () => {
  it('collects discovery recommendations and the popularity chart, then opens the same retained items', async () => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const creator = '2581927323185178156'
    const episode = '3243946560139873286'
    const home = { code: 0, data: { sections: [
      { sectionTypeId: 0, items: [{ itemId: 29, title: '首页横幅' }] },
      { sectionTypeId: 24, title: '新星播客推荐', items: [{ itemId: 45, userId: creator, targetId: creator, title: '推荐播客' }] },
      { sectionTypeId: 20, items: [
        { itemId: 41, rankId: '2', rankTitle: '新星榜', title: '另一榜单' },
        { itemId: 41, rankId: '1', rankTitle: '人气榜', voiceId: episode, targetId: episode, userId: creator, title: '人气节目' },
      ] },
    ] } }
    const profile = (userId: string) => '<div data-testid="userIntro">播客作者简介</div>' +
      lizhiPage({ list: [], total: 0, userId })
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin === 'https://m.lizhifm.com' && url.pathname === '/vodapi/topic/getH5Home') {
        expect(url.searchParams.get('channelClassId')).toBe('90013')
        expect(url.searchParams.get('deviceId')).toMatch(/^web-[a-f0-9-]{36}$/)
        return Response.json(home)
      }
      if (url.href === `https://www.lizhi.fm/user/${creator}`) return new Response(profile(creator))
      if (url.href === `https://m.lizhi.fm/vodapi/voice/info/${episode}`) return Response.json({ code: 0, data: { userVoice: {
        voiceInfo: { voiceId: episode }, userInfo: { userId: creator }, voiceDetailProperty: { text: '<p>人气节目说明</p>' },
      } } })
      throw new Error('Unexpected Lizhi endpoint')
    }))
    try {
      const source = feeds.catalog().find(item => item.name === '荔枝FM')
      if (!source) throw new Error('Missing Lizhi source')
      for (const [flow, id, title, summary, body] of [
        ['F1', creator, '推荐播客', '新星播客推荐', '播客作者简介'],
        ['F4', episode, '人气节目', '人气榜第1名', '<p>人气节目说明</p>'],
      ] as const) {
        const result = await feeds.read(source.id, flow)
        expect(result).toMatchObject({ status: 'ok', items: [{ id, title, summary }] })
        const ref = result.status === 'ok' && result.items[0]?.ref
        if (!ref) throw new Error('Missing retained Lizhi item')
        expect(await feeds.search({ mode: 'collected', source: source.id, flow, query: title }))
          .toMatchObject({ status: 'ok', items: [{ ref }] })
        expect(await feeds.readItem(ref)).toMatchObject({
          status: 'ok', hit: { ref, item: { id } }, content: { kind: 'full', origin: 'native', text: body },
        })
      }
      const detail = wave4D07DetailRoutes.find(item => item.sourceName === '荔枝FM')
      expect(detail?.parse(profile('332'), { id: creator, title: '推荐播客', url: `https://www.lizhi.fm/user/${creator}` })).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('searches the provider’s episodes and uses their exact creator links', () => {
    const route = wave4D07SearchRoutes.find(item => item.sourceName === '荔枝FM')
    if (!route) throw new Error('Missing Lizhi search')
    const url = route.resolve('一档节目')
    const episode = {
      voiceInfo: { voiceId: '3244191418678599686', name: '一档节目', createTime: 1700000000 },
      userInfo: { userId: '332', name: '主播' },
      voicePlayProperty: { trackUrl: 'https://outside.example/audio.mp3' },
    }
    expect(url.origin).toBe('https://m.lizhi.fm')
    expect(url.searchParams.get('keywords')).toBe('一档节目')
    expect(url.searchParams.get('deviceId')).toMatch(/^canti-[a-f0-9-]{36}$/)
    expect(route.parse(JSON.stringify({ code: 0, data: [episode, episode] }))).toEqual([{
      id: episode.voiceInfo.voiceId, title: '一档节目', url: `https://www.lizhi.fm/voice/${episode.voiceInfo.voiceId}?userId=332`,
      publishedAt: '2023-11-14T22:13:20.000Z', summary: '主播',
    }])
    expect(() => route.parse(JSON.stringify({ code: 1, data: [] }))).toThrow('invalid episode search')
  })

  it('reads the selected creator and verifies episode ownership', async () => {
    const route = wave4D07Inputs.find(([name]) => name === '荔枝FM')?.[1]
    if (!route?.readFixed) throw new Error('Missing Lizhi creator route')
    const url = route.resolve('https://www.lizhi.fm/user/332', 'F5')
    if (!url) throw new Error('Missing Lizhi creator URL')
    const episode = { voiceId: '3244191418678599686', name: '节目', createTime: 1700000000, userInfo: { userId: '332' },
      voiceTrack: 'https://invalid.example/audio.mp3' }
    const response = (userId: string) => lizhiPage({ list: [{ ...episode, userInfo: { userId } }], total: 1, userId: '332' }, '一段长文本\n第二行')
    expect(route.resolve('https://outside.example/user/332', 'F5')).toBeUndefined()
    await expect(route.readFixed(url, async () => new Response(response('332')))).resolves.toEqual([{
      id: episode.voiceId, title: '节目', url: `https://www.lizhi.fm/voice/${episode.voiceId}?userId=332`,
      publishedAt: '2023-11-14T22:13:20.000Z',
    }])
    await expect(route.readFixed(url, async () => new Response(response('333')))).rejects.toThrow('invalid creator episode')
  })

  it('uses the author’s actual show notes and rejects an owner mismatch', () => {
    const detail = wave4D07DetailRoutes.find(route => route.sourceName === '荔枝FM')
    if (!detail) throw new Error('Missing Lizhi detail')
    const item = { id: '3244191418678599686', title: '节目', url: 'https://www.lizhi.fm/voice/3244191418678599686?userId=332' }
    const body = (userId: string) => JSON.stringify({ code: 0, data: { userVoice: {
      voiceInfo: { voiceId: item.id }, userInfo: { userId }, voiceDetailProperty: { text: '<p>节目说明</p>' },
    } } })
    expect(detail.resolve(item, 'F5')?.href).toBe(`https://m.lizhi.fm/vodapi/voice/info/${item.id}`)
    expect(detail.parse(body('332'), item)).toEqual({ text: '<p>节目说明</p>', format: 'html' })
    expect(detail.parse(body('333'), item)).toBeUndefined()
  })
})

describe('Apple Podcasts Chinese publisher RSS', () => {
  it('reads episodes from the selected publisher feed and rejects ordinary blog RSS', async () => {
    const route = wave4D07Inputs.find(([name]) => name === 'Apple Podcasts中文内容')?.[1]
    if (!route?.read) throw new Error('Missing publisher RSS reader')
    const input = 'https://publisher.example/podcast.xml'
    const url = route.resolve(input, 'F2')
    if (!url) throw new Error('Missing publisher RSS URL')
    const body = '<?xml version="1.0"?><rss version="2.0"><channel><title>节目</title><item><guid>episode-1</guid>' +
      '<title>单集</title><link>https://publisher.example/episode</link><enclosure url="https://publisher.example/file.mp3" ' +
      'type="audio/mpeg" length="100"/><description>节目说明</description></item></channel></rss>'
    await expect(route.read(url, async (target) => {
      expect(target.href).toBe(input)
      return body
    })).resolves.toMatchObject([{ id: 'episode-1', title: '单集', summary: '节目说明' }])
    await expect(route.read(url, async () => body.replace(/<enclosure[^>]+>/, ''))).rejects.toThrow('podcast RSS feed')
    expect(route.resolve('https://name:secret@publisher.example/podcast.xml', 'F2')).toBeUndefined()
  })
})

describe('TapTap forum native operations', () => {
  it('searches actual forum moments and omits sponsored cards', () => {
    const search = wave4D07SearchRoutes.find(route => route.sourceName === 'TapTap')
    if (!search) throw new Error('Missing TapTap search')
    const id = '864816604557348825'
    const url = `https://www.taptap.cn/moment/${id}`
    const row = { type: 'moment', identification: 'moment:54782979',
      moment: { id_str: id, sharing: { title: '讨论主题', url, description: '讨论摘要' } } }
    const payload = { success: true, data: { list: [row, { ...row, is_ad_moment: true }, row] } }
    expect(search.resolve('原神').searchParams.get('kw')).toBe('原神')
    expect(search.flow).toBe('F3')
    expect(search.parse(JSON.stringify(payload))).toEqual([{ id, title: '讨论主题', summary: '讨论摘要', url }])
  })

  it('returns the matching original post text in paragraph order', () => {
    const detail = wave4D07DetailRoutes.find(route => route.sourceName === 'TapTap')
    if (!detail) throw new Error('Missing TapTap detail')
    const id = '864816604557348825'
    const item = { id, title: '讨论主题', url: `https://www.taptap.cn/moment/${id}` }
    const payload = (selected: string) => JSON.stringify({ success: true, data: { moment: { id_str: selected },
      first_post: { is_topic: true, contents: { json: [
        { type: 'paragraph', children: [{ text: '第一段' }, { type: 'tap_emoji', text: '', children: [{ text: '[表情]' }] }] },
        { type: 'paragraph', children: [{ text: '第二段' }] },
      ] } } } })
    expect(detail.resolve(item, 'F3')?.searchParams.get('id')).toBe(id)
    expect(detail.parse(payload(id), item)).toEqual({ text: '第一段[表情]\n\n第二段', format: 'text' })
    expect(detail.parse(payload('1'), item)).toBeUndefined()
    const saved = { ...item, id: `saved:moment:${id}` }
    const viewed = { ...item, id: `view:moment:${id}:1700000000` }
    expect(detail.resolve(saved, 'F6')?.searchParams.get('id')).toBe(id)
    expect(detail.parse(payload(id), viewed)).toEqual({ text: '第一段[表情]\n\n第二段', format: 'text' })
    expect(detail.resolve({ ...viewed, url: 'https://www.taptap.cn/moment/1' }, 'F6')).toBeUndefined()
  })
})

describe('TapTap PC editor recommendations', () => {
  it('keeps editor-selected games in order without including the adjacent chart', () => {
    const route = wave4D07Routes.find(item => item.sourceName === 'TapTap' && item.flow === 'F1')
    const parse = route?.parse
    if (!parse) throw new Error('Missing TapTap editor feed')
    const card = (id: string, title: string) => `<div class="pc-game-card home-app-card"><a href="/app/${id}">` +
      `<p class="home-app-card__title"><span>${title}</span></p></a></div>`
    const page = '<div class="pc-game-module-item pc-game-recommendations"><div>编辑推荐</div>' +
      `<div class="pc-game-cards">${card('358885', '影之刃零')}${card('243110', '王者万象棋')}</div></div>` +
      `<div class="pc-game-charts">${card('789', '榜单游戏')}</div>`
    expect(parse(page).map(item => item.id)).toEqual(['358885', '243110'])
    expect(() => parse(page.replace('编辑推荐', '热门下载榜'))).toThrow('no PC editor recommendations')
  })
})
