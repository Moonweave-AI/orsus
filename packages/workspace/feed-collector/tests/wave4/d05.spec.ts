import { describe, expect, it, vi } from 'vitest'
import { wave4D05Inputs, wave4D05NativeDetails, wave4D05NativeSearch, wave4D05Routes, wave4D05TopicInputs } from '../../src/platform-batches/wave4/d05.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function requestBody(value: unknown): string {
  if (!(value instanceof URLSearchParams)) throw new Error('Expected a form request body')
  return value.toString()
}

describe('Chinese finance public reads', () => {
  it('reads Eastmoney Discover recommendations in publisher order', () => {
    const { url, parse } = wave4D05Routes.find(route => route.sourceName === '东方财富' && route.flow === 'F1')!
    expect(new URL(url).pathname).toBe('/v1/recommend')
    const row = (code: string, label = '全局推荐') => ({
      infoType: 2404, infoCode: `CF${code}`,
      itemData: { code, infoCode: `CF${code}`, title: '财富号文章', createTime: 1793949281000, showElements: [label] },
    })
    const payload = (items: readonly ReturnType<typeof row>[]) => JSON.stringify({ re: true, result: { items } })
    const first = row('20261106151441352222220')
    const second = row('20261106150236959216780')
    const sidebar = row('20261106144652659546550', '热点')
    const result = parse!(payload([first, sidebar, second, first]))
    expect(result.map(item => item.id)).toEqual([first.itemData.code, second.itemData.code])
    expect(result[0]).toEqual({
      id: first.itemData.code, title: '财富号文章', publishedAt: new Date(1793949281000).toISOString(),
      url: `https://caifuhao.eastmoney.com/news/${first.itemData.code}`,
    })
    expect(parse!(payload([]))).toEqual([])
    expect(() => parse!(payload([sidebar]))).toThrow('No recognized Caifuhao recommendation entries')
  })

  it('reads the selected Eastmoney topic before its latest native posts', async () => {
    const adapter = new Map(wave4D05TopicInputs).get('东方财富')!
    const url = adapter.resolve('https://gubatopic.eastmoney.com/topic_v3.html?htid=12265&from=pc', 'F3')!
    expect(url.href).toBe('https://gubatopic.eastmoney.com/topic_v3.html?htid=12265')
    expect(adapter.resolve('https://gubatopic.eastmoney.com/topic_v3.html?htid=12265&htid=12266', 'F3')).toBeUndefined()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ rc: 1, error_code: 0, re: { htid: 12265 } }))
      .mockResolvedValueOnce(Response.json({ rc: 1, error_code: 0, re: [
        { postid: '1793249866', stockcode: '002384', title: '话题讨论', PostState: 0, create_time: '2026-11-06 15:23:14' },
        { postid: '1793245705', stockcode: '300308', title: '不可见', PostState: 1 },
      ] }))
    await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([{
      id: '1793249866', title: '话题讨论', url: 'https://guba.eastmoney.com/news,002384,1793249866.html', publishedAt: '2026-11-06T07:23:14.000Z',
    }])
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('POST')
    expect(requestBody(fetcher.mock.calls[1]?.[1]?.body)).toContain(encodeURIComponent('htid=12265&p=1&sort=1&type=0&ps=20'))
    const wrong = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ rc: 1, error_code: 0, re: { htid: 12266 } }))
    await expect(adapter.readFixed!(url, wrong)).rejects.toThrow('Unexpected Eastmoney topic')
    expect(wrong).toHaveBeenCalledTimes(1)
  })

  it('uses the selected Eastmoney author and distinguishes Caifuhao articles from Guba posts', async () => {
    const uid = '9041097592101198'
    const articleId = '20261106151441352222220'
    const author = { user_id: uid }
    const shared = { post_user: author, post_state: 0, post_status: 0, post_checkState: 0, post_publish_time: '2026-11-06 15:14:41' }
    const rows = [
      { ...shared, post_type: 20, post_source_id: articleId, extend: { ArtCode: articleId }, post_title: '财富号文章' },
      { ...shared, post_type: 0, post_id: 1793249866, post_guba: { stockbar_code: '002384' }, post_title: '股吧帖子' },
      { ...shared, post_type: 20, post_source_id: '20261106150236959216780', extend: { ArtCode: '20261106150236959216780' },
        post_user: { user_id: '9448395707127806' }, post_title: '其他作者' },
    ]
    for (const [source, item] of [
      ['东方财富', { id: articleId, title: '财富号文章', url: `https://caifuhao.eastmoney.com/news/${articleId}` }],
      ['东方财富股吧', { id: '1793249866', title: '股吧帖子', url: 'https://guba.eastmoney.com/news,002384,1793249866.html' }],
    ] as const) {
      const adapter = wave4D05Inputs.get(source)!
      const url = adapter.resolve(`https://i.eastmoney.com/${uid}`, 'F5')!
      expect(url.searchParams.get('uid')).toBe(uid)
      expect(adapter.resolve('https://evil.example/' + uid, 'F5')).toBeUndefined()
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ re: true, result: rows }))
      await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([{ ...item, publishedAt: '2026-11-06T07:14:41.000Z' }])
    }
  })

  it('reads a Gelonghui theme discussion and skips unrelated or restricted posts', async () => {
    const adapter = new Map(wave4D05TopicInputs).get('格隆汇')!
    const url = adapter.resolve('https://www.gelonghui.com/theme/16', 'F3')!
    expect(url.pathname).toBe('/api/theme/16/discussion/list')
    const row = { id: 1234567, type: 1, title: '原生主题讨论', themeInfo: { id: 16 }, reviewStatus: 'approved', status: 1,
      createTimestamp: 1793923035, route: 'https://m.gelonghui.com/community/post/1234567' }
    const wrongTheme = { ...row, id: 1234568, route: 'https://www.gelonghui.com/community/post/1234568', themeInfo: { id: 17 } }
    const restricted = { ...row, id: 1234569, route: 'https://www.gelonghui.com/community/post/1234569', statistic: { isPay: true } }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ statusCode: 200, result: { list: [row,
      wrongTheme, restricted] } }))
    await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([{
      id: '1234567', title: '原生主题讨论', url: 'https://www.gelonghui.com/community/post/1234567',
      publishedAt: new Date(1793923035 * 1000).toISOString(),
    }])
  })

  it('reads actual announcements for the selected Tencent issuer', async () => {
    const adapter = wave4D05Inputs.get('腾讯自选股')!
    const url = adapter.resolve('https://gu.qq.com/hk00700', 'F5')!
    expect(url.searchParams.get('symbol')).toBe('hk00700')
    expect(url.searchParams.get('type')).toBe('0')
    expect(adapter.resolve('https://other.example/hk00700', 'F5')).toBeUndefined()
    const notice = { id: 'nokHKEX-EPS-20261105-12401981', symbol: 'hk00700', type: '0', title: '证券变动月报表', time: '2026-11-05 16:55:15' }
    const makeFetch = (symbol: string) => vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 0, data: {
      symbolsName: [{ symbol }], data: [notice, { ...notice, type: 2 }, { ...notice, symbol: 'sh600519' }],
    } }))
    await expect(adapter.readFixed!(url, makeFetch('hk00700'))).resolves.toEqual([{
      id: notice.id, title: notice.title, url: `https://gu.qq.com/hk00700/gp/notice/${notice.id}`,
      publishedAt: '2026-11-05T08:55:15.000Z',
    }])
    await expect(adapter.readFixed!(url, makeFetch('sh600519'))).rejects.toThrow('Invalid Tencent issuer response')
  })

  it('reads the public Tiger post text without comments or repost text', () => {
    const adapter = wave4D05NativeDetails.find(route => route.sourceName === '老虎社区')!
    const id = '934879903'
    const item = { id, title: '老虎社区创作指引', url: `https://laohu8.com/post/${id}` }
    expect(adapter.resolve(item, 'F5')?.href).toBe(`https://www.laohu8.com/post/${id}`)
    expect(adapter.resolve({ ...item, url: item.url + '#comments' }, 'F5')).toBeUndefined()
    const markup = (readableState: number) => `<textarea id="__APP_DATA__">${JSON.stringify({
      data: { tweetId: id, readableState, text: '帖子正文', repost: { text: '转发内容' } },
      commentList: [{ text: '评论内容' }],
    }).replaceAll('"', '&quot;')}</textarea>`
    expect(adapter.parse(markup(1), item)).toEqual({ text: '帖子正文', format: 'text' })
    expect(adapter.parse(markup(0), item)).toBeUndefined()
  })

  it('keeps a public Guba post scoped to its exact board and post identity', () => {
    const adapter = wave4D05NativeDetails.find(route => route.sourceName === '东方财富股吧')!
    const item = { id: '1793083840', title: '浦发银行讨论', url: 'https://guba.eastmoney.com/news,600000,1793083840.html' }
    expect(adapter.resolve(item, 'F3')?.href).toBe(item.url)
    expect(adapter.resolve({ ...item, id: '1234' }, 'F3')).toBeUndefined()
    const body = (stockbar_code: string, payauth: object | null = null) => `<script>var post_article=${JSON.stringify({
      post_id: 1793083840, post_state: 0, post_status: 0, payauth, post_guba: { stockbar_code }, post_content: '<p>主帖正文</p>',
    })}</script>`
    expect(adapter.parse(body('600000'), item)).toEqual({ text: '<p>主帖正文</p>', format: 'html' })
    expect(adapter.parse(body('mnzh'), item)).toBeUndefined()
    expect(adapter.parse(body('600000', { entitled: false }), item)).toBeUndefined()
  })

  it('projects full Futu rich text instead of the flattened preview', () => {
    const adapter = wave4D05NativeDetails.find(route => route.sourceName === '富途牛牛社区')!
    const id = '115626388488196'
    const item = { id, title: '牛牛圈帖子', url: `https://q.futunn.com/feed/${id}` }
    expect(adapter.resolve(item, 'F3')?.href).toBe(item.url)
    expect(adapter.resolve({ ...item, url: 'https://news.futunn.com/feed/' + id }, 'F3')).toBeUndefined()
    const body = (permissionType: number) => `<script>window.__INITIAL_STATE__ = ${JSON.stringify({ detail: {
      code: 0, feedCommon: { feedId: id, feedStatus: 3, viewPermission: { permissionType } }, feedFlattenText: '截断…',
      moduleData: [
        { type: 0, data: [{ type: 20, children: [{ type: 0, text: '正文' }, { type: 0, text: '第一段' }] }] },
        { type: 1, link: 'https://image.example' },
        { type: 0, data: [{ type: 21, children: [{ type: 0, text: '第二段' }] }] },
      ],
    } })};</script>`
    expect(adapter.parse(body(0), item)).toEqual({ text: '正文第一段\n\n第二段', format: 'text' })
    expect(adapter.parse(body(1), item)).toBeUndefined()
  })

  it('keeps the column sidebar order and ignores the separate hot articles list', () => {
    const hot = wave4D05Routes[0]!.parse!
    const body = `<section id="hot-column" data-fetch-key="getHotColumns:0"><h3>热门专栏</h3>
    <a href="/column/columnist">查看更多</a><ul>
    <li><section class="user-info"><a href="/user/5273" class="avatar"></a></section>
    <section class="user-info__right"><p class="user-nick"><a href="/user/5273">格隆</a></p></section></li>
    <li><section class="user-info__right"><p class="user-nick"><a href="/user/528447">万连山</a></p></section></li>
    </ul></section><section id="hot-article"><ul><li><a href="/p/7308825">热文</a></li></ul></section>`
    expect(hot(body)).toEqual([
      { id: '5273', title: '格隆', url: 'https://www.gelonghui.com/user/5273' },
      { id: '528447', title: '万连山', url: 'https://www.gelonghui.com/user/528447' },
    ])
    expect(() => hot(body.replace('id="hot-column"', 'id="columns"'))).toThrow('Invalid Gelonghui hot columns')
  })

  it('resolves bounded native searches separately and parses article identifiers', () => {
    const adapter = wave4D05NativeSearch[0]!
    expect(adapter.resolve(' 早报 ').searchParams.get('keyword')).toBe('早报')
    expect(adapter.resolve(' 早报 ').searchParams.get('isVipArticle')).toBe('false')
    expect(() => adapter.resolve('')).toThrow('Invalid Gelonghui query')
    const body = JSON.stringify({
      statusCode: 200, totalCount: 3662, result: [
        { title: '<hl>早</hl><hl>报</hl>（11.06）', summary: '隔夜行情', link: 'https://www.gelonghui.com/p/7313013', timestamp: 1793923035, isPay: false },
        { title: 'paid', link: 'https://www.gelonghui.com/p/7313014', isPay: true },
        { title: 'external', link: 'https://other.example/p/7313013' },
      ],
    })
    expect(adapter.parse(body)).toEqual([{
      id: '7313013', title: '早报（11.06）', summary: '隔夜行情', url: 'https://www.gelonghui.com/p/7313013',
      publishedAt: new Date(1793923035 * 1000).toISOString(),
    }])
    expect(adapter.parse('{"statusCode":200,"totalCount":0,"result":[]}')).toEqual([])
    expect(() => adapter.parse('{"statusCode":403,"result":[]}')).toThrow('Invalid Gelonghui search')
  })

  it('returns the article body only on a permitted detail page', () => {
    const adapter = wave4D05NativeDetails[0]!
    const item = { id: '7313013', title: '早报', url: 'https://www.gelonghui.com/p/7313013' }
    expect(adapter.resolve(item, 'F5')?.href).toBe(item.url)
    expect(adapter.resolve({ ...item, url: 'https://www.gelonghui.com.evil.test/p/7313013' }, 'F5')).toBeUndefined()
    const markup = '<h1 class="article-title">早报</h1><p class="article-summary">摘要</p><article class="article-with-html" data-v-7364255b><p>正文</p></article>'
    expect(adapter.parse(markup, item)).toEqual({ text: '<p>正文</p>', format: 'html' })
    expect(adapter.parse(markup + '<div class="memberTip"></div>', item)).toBeUndefined()
  })

  it('requests a selected Jisilu topic rather than the convertible-bond default', async () => {
    const adapter = wave4D05Inputs.get('集思录')!
    const url = adapter.resolve('https://www.jisilu.cn/topic/%E5%9F%BA%E9%87%91', 'F3')!
    expect(url.pathname).toBe('/topic/%E5%9F%BA%E9%87%91')
    expect(adapter.resolve('https://other.example/topic/基金', 'F3')).toBeUndefined()
    expect(adapter.resolve('https://www.jisilu.cn/topic/%e0', 'F3')).toBeUndefined()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      '<div class="aw-question-list" id="c_question_list"><a href="https://www.jisilu.cn/question/526349">基金问题</a></div><div class="aw-footer"></div>',
    ))
    await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([
      { id: '526349', title: '基金问题', url: 'https://www.jisilu.cn/question/526349' },
    ])
    expect(fetcher.mock.calls[0]?.[0]).toEqual(url)
  })

  it('binds Jiuyan category identity to the actual requested route', async () => {
    const adapter = wave4D05Inputs.get('韭研公社')!
    const url = adapter.resolve('https://www.jiuyangongshe.com/study_hot/0_97', 'F3')!
    expect(adapter.resolve('https://www.jiuyangongshe.com/study_hot/1_97', 'F3')).toBeUndefined()
    const body = (category: string) => `<script>window.__NUXT__=(function(a){return {data:[{searchData:{category_id:a},list:[{article_id:"11e7t064qv0",title:"产业讨论",categoryIdSet:[a]}]}],routePath:"/study_hot/0_${category}"}}("${category}"));</script>`
    await expect(adapter.readFixed!(url, vi.fn<typeof fetch>().mockResolvedValue(new Response(body('97'))))).resolves.toEqual([
      { id: '11e7t064qv0', title: '产业讨论', url: 'https://www.jiuyangongshe.com/a/11e7t064qv0' },
    ])
    await expect(adapter.readFixed!(url, vi.fn<typeof fetch>().mockResolvedValue(new Response(body('102'))))).rejects.toThrow('Invalid Jiuyan topic')
  })

  it('reads the Jiuyan keyword result list without treating the search snippet as a body', () => {
    const adapter = wave4D05NativeSearch.find(route => route.sourceName === '韭研公社')!
    expect(adapter.resolve(' 寒武纪 ').searchParams.get('k')).toBe('寒武纪')
    const page = (list: string) => `<script>window.__NUXT__=(function(z){return {data:[{list:[${list}],paginate:{totalCount:z}}],routePath:"/search/new"}}(15));</script>`
    expect(adapter.parse(page('{article_id:"4ereqdcxwaz",title:"算力与AI应用",content:"搜索摘要"},{code:"sh688256",name:"寒武纪"}')))
      .toEqual([{ id: '4ereqdcxwaz', title: '算力与AI应用', url: 'https://www.jiuyangongshe.com/a/4ereqdcxwaz' }])
    expect(() => adapter.parse(page('{code:"sh688256"}'))).toThrow('Invalid Jiuyan article search')
  })

  it('reads the latest official Jiuyan editorial digest and the articles its editors link', async () => {
    const route = wave4D05Routes.find(item => item.sourceName === '韭研公社' && item.flow === 'F1')!
    const profile = `<script>window.__NUXT__=(function(a){return {data:[{user_id:a,list:[
      {article_id:"1hxjvv9ny5g",title:"11月6日公社内容精选",type:1,user:{user_id:"42"}},
      {article_id:"20dhvgz9vv8",title:"11月5日公社内容精选",type:1,user:{user_id:a},create_time:"2026-11-05 18:48:16"},
      {article_id:"2zbehv2e270",title:"11月4日公社内容精选",type:1,user:{user_id:a}},
      {article_id:"jzks28s48t",title:"公社内容精选公告",type:1,user:{user_id:a}}
    ]}],routePath:"/u/1"}}("1"));</script>`
    const body = `<a target="_blank" href="https://www.jiuyangongshe.com/a/2zbfr3aqem0"><strong>午间点评</strong></a>
      <a href="/a/jzj8m5gv2b">盘面复盘</a><a href="/a/jzj8m5gv2b">重复链接</a>
      <a href="https://outside.example/a/11fjr1p7yvh">外链</a><a href="/a/11fjr1p7yvh?preview=hidden">预览链接</a>`
    const detail = (restriction: number) => `<script>window.__NUXT__=(function(a){return {data:[{data:{
      article_id:"20dhvgz9vv8",read_limit:0,read_pay_limit:${restriction},user_read_limit:0,content:a
    }}],routePath:"/a/20dhvgz9vv8"}}(${JSON.stringify(body)}));</script>`
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(profile)).mockResolvedValueOnce(new Response(detail(0)))
    await expect(route.read!.collect(fetcher)).resolves.toEqual([
      { id: '20dhvgz9vv8', title: '11月5日公社内容精选', url: 'https://www.jiuyangongshe.com/a/20dhvgz9vv8', publishedAt: '2026-11-05 18:48:16' },
      { id: '2zbfr3aqem0', title: '午间点评', url: 'https://www.jiuyangongshe.com/a/2zbfr3aqem0' },
      { id: 'jzj8m5gv2b', title: '盘面复盘', url: 'https://www.jiuyangongshe.com/a/jzj8m5gv2b' },
    ])
    expect(fetcher.mock.calls.map(([url]) => requestUrl(url))).toEqual([route.url, 'https://www.jiuyangongshe.com/a/20dhvgz9vv8'])
    fetcher.mockResolvedValueOnce(new Response(profile)).mockResolvedValueOnce(new Response(detail(1)))
    await expect(route.read!.collect(fetcher)).rejects.toThrow('Jiuyan editorial digest unavailable')
  })

  it('reads the public Jiuyan body for the exact ID and refuses a restricted article', () => {
    const adapter = wave4D05NativeDetails.find(route => route.sourceName === '韭研公社')!
    const item = { id: '1hxjvv9ny5g', title: '资讯', url: 'https://www.jiuyangongshe.com/a/1hxjvv9ny5g' }
    expect(adapter.resolve(item, 'F5')?.href).toBe(item.url)
    const markup = (pay: number) => `<script>window.__NUXT__=(function(a,b){return {data:[{data:{article_id:"1hxjvv9ny5g",read_limit:a,read_pay_limit:${pay},user_read_limit:a,content:"<p>正文</p>"},comments:b}],routePath:"/a/1hxjvv9ny5g"}}(0,Array(0)));</script>`
    expect(adapter.parse(markup(0), item)).toEqual({ text: '<p>正文</p>', format: 'html' })
    expect(adapter.parse(markup(1), item)).toBeUndefined()
    expect(adapter.parse(markup(0), { ...item, id: '4ereqdcxwaz' })).toBeUndefined()
  })

  it('reads only the requested Jisilu main post, excluding the discussion', () => {
    const adapter = wave4D05NativeDetails.find(route => route.sourceName === '集思录')!
    const item = { id: '522307', title: '讨论', url: 'https://www.jisilu.cn/question/522307' }
    expect(adapter.resolve(item, 'F5')?.href).toBe(item.url)
    expect(adapter.resolve({ ...item, url: item.url + '#answer_123' }, 'F6')).toBeUndefined()
    const markup = '<script>QUESTION_ID = 522307;</script><div class="aw-question-detail-txt markitup-box"><p>主帖正文</p></div><div class="aw-question-detail-meta"></div><div class="markitup-box">回答正文</div>'
    expect(adapter.parse(markup, item)).toEqual({ text: '<p>主帖正文</p>', format: 'html' })
    expect(adapter.parse(markup.replace('522307', '522308'), item)).toBeUndefined()
  })

  it('reads Eastmoney native news search without executing the JSONP callback', () => {
    const adapter = wave4D05NativeSearch.find(route => route.sourceName === '东方财富')!
    const url = adapter.resolve(' 寒武纪 ')
    const callback = url.searchParams.get('cb')
    expect(url.origin).toBe('https://search-api-web.eastmoney.com')
    expect(JSON.parse(url.searchParams.get('param')!)).toMatchObject({ keyword: '寒武纪', type: ['cmsArticleWebOld'] })
    const item = {
      title: '<em>寒武纪</em>成交额更新', content: '结果摘要', date: '2026-11-03 14:29:00',
      url: 'http://finance.eastmoney.com/a/202611033920171432.html',
    }
    const payload = JSON.stringify({ code: 0, result: { cmsArticleWebOld: [item, { ...item, url: 'https://outside.test/a/202611033920171432.html' }] } })
    expect(adapter.parse(`${callback}(${payload});`)).toEqual([{
      id: '202611033920171432', title: '寒武纪成交额更新', url: item.url.replace('http:', 'https:'),
      summary: '结果摘要', publishedAt: '2026-11-03T06:29:00.000Z',
    }])
    expect(() => adapter.parse(`otherCallback(${payload});`)).toThrow('Invalid Eastmoney news search')
  })

  it('uses Tencent SmartBox for securities and excludes news and duplicate fund suggestions', () => {
    const route = wave4D05NativeSearch.find(item => item.sourceName === '腾讯自选股')!
    const url = route.resolve(' 腾讯 ')
    expect(url.origin).toBe('https://proxy.finance.qq.com')
    expect(url.searchParams.get('query')).toBe('腾讯')
    expect(url.searchParams.get('format')).toBe('json')
    const result = route.parse(JSON.stringify({
      stock: [{ code: 'hk00700', name: '腾讯控股' }, { code: 'usTCEHY.PS', name: '腾讯控股(ADR)' }],
      fund: [{ code: 'hk00700', name: '重复' }, { code: 'jj159001', name: '基金' }], news: { news_list: [{ id: 'abc', title: '资讯' }] },
    }))
    expect(result).toEqual([
      { id: 'hk00700', title: '腾讯控股', url: 'https://gu.qq.com/hk00700' },
      { id: 'usTCEHY.PS', title: '腾讯控股(ADR)', url: 'https://gu.qq.com/usTCEHY.PS' },
      { id: 'jj159001', title: '基金', url: 'https://gu.qq.com/jj159001' },
    ])
    expect(route.parse('{"stock":[],"fund":[]}')).toEqual([])
    expect(() => route.parse('{"stock":[{"code":"https://outside.example","name":"假证券"}],"fund":[]}')).toThrow('Invalid Tencent security results')
  })

  it('limits Eastmoney detail to the requested public article and its body section', () => {
    const adapter = wave4D05NativeDetails.find(route => route.sourceName === '东方财富')!
    const news = { id: '202611033920029758', title: '财经资讯', url: 'https://finance.eastmoney.com/a/202611033920029758.html' }
    expect(adapter.resolve(news, 'F5')?.href).toBe(news.url)
    expect(adapter.resolve({ ...news, url: 'https://finance.eastmoney.com.evil.test/a/202611033920029758.html' }, 'F5')).toBeUndefined()
    const article = '<script>var _NewsId = "202611033920029758";</script><div id="ContentBody"><p>资讯正文</p><div id="ad_context3"></div><p>广告</p></div>'
    expect(adapter.parse(article, news)).toEqual({ text: '<p>资讯正文</p>', format: 'html' })
    expect(adapter.parse(article.replace(news.id, '202611033920029759'), news)).toBeUndefined()
    const saved = { id: '20200622095703030716270', title: '文章收藏', url: 'https://caifuhao.eastmoney.com/news/20200622095703030716270' }
    const caifuhao = '<script>var extenddata={"ArtCode":"20200622095703030716270","TipState":0};</script><div class="article-body"><p>文章正文</p><!-- 额外图片 --></div>'
    expect(adapter.parse(caifuhao, saved)).toEqual({ text: '<p>文章正文</p>', format: 'html' })
    expect(adapter.parse(caifuhao.replace('"TipState":0', '"TipState":1'), saved)).toBeUndefined()
  })
})

it('reads articles published by the selected Gelonghui author, independently of keyword search', async () => {
  const adapter = wave4D05Inputs.get('格隆汇')!
  const url = adapter.resolve('https://www.gelonghui.com/user/528447', 'F5')!
  expect(url.href).toBe('https://www.gelonghui.com/api/community/dynamic/my-dynamics/v2?article=true&userId=528447&count=20')
  expect(adapter.resolve('早报', 'F5')).toBeUndefined()
  const row = {
    type: 2, id: 7274689, user: { id: 528447, nick: '万连山' }, title: '全美49个州爆发抗议',
    content: '各自的利益', createTimestamp: 1793707147, route: 'https://www.gelonghui.com/p/7274689',
    statistic: { isPay: false },
  }
  const wrongUser = { ...row, user: { id: 5273 } }
  const payload = (result: unknown[]) => vi.fn<typeof fetch>().mockResolvedValue(Response.json({ statusCode: 200, result }))
  await expect(adapter.readFixed!(url, payload([row, wrongUser]))).resolves.toMatchObject([
    { id: '7274689', title: row.title, summary: row.content, url: row.route },
  ])
  await expect(adapter.readFixed!(url, payload([wrongUser]))).rejects.toThrow('Invalid Gelonghui author articles')
})
