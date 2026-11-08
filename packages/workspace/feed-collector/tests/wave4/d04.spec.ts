import { describe, expect, it, vi } from 'vitest'
import { wave4D04DetailRoutes, wave4D04Inputs, wave4D04Routes, wave4D04SearchRoutes, wave4D04WishlistInputs } from '../../src/platform-batches/wave4/d04.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const profile = 'https://developer.aliyun.com/profile/example200'
const article = (id: number, title: string) => `<li class="news-item">
  <span>发表了文章</span><span class="article-time">2026-11-03 20:10:11</span>
  <h3 class="dynamic-title"><a target="_blank" href="/article/${id}">${title}</a></h3>
  <div class="dynamic-summary">Sample introduction</div>
</li>`

const profilePage = (url: string, articles: string, next = '') =>
  `<link rel="canonical" href="${url}" /><a class="tab-item tab-active news">最新动态</a>
   <div class="news-module">${articles}</div><div class="pagination-wrap">${next}</div>`

describe('Chinese developer community readers', () => {
  it('reads only the retained public Aliyun answer inside the exact question page', () => {
    const detail = wave4D04DetailRoutes.find(entry => entry.sourceName === '阿里云开发者社区')
    if (!detail) throw new Error('Missing Aliyun public details')
    const url = 'https://developer.aliyun.com/ask/697012'
    const question = { id: 'ask:697012', title: 'Question', url }
    const answer = { ...question, id: 'answer:697012:1166677' }
    const page = `<link rel="canonical" href="${url}"><div class="question-description markdown-body">Question body</div>
      <ul><li class="answer-item" data-id="1166677"><div class="respond-content markdown-body"><p>First answer.</p></div></li>
      <li class="answer-item" data-id="1166687"><div class="respond-content markdown-body"><p>Other answer.</p></div></li></ul>`
    expect(detail.resolve(answer, 'F2')?.href).toBe(url)
    expect(detail.desktopFallbackOnMissingBody?.(page, answer)).toBe(false)
    expect(detail.parse(page, answer)).toEqual({ text: '<p>First answer.</p>', format: 'html' })
    expect(detail.parse(page, question)).toEqual({ text: 'Question body', format: 'html' })
    expect(detail.parse(page, { ...answer, id: 'answer:697012:1166600' })).toBeUndefined()
    expect(detail.resolve({ ...answer, id: 'answer:697013:1166677' }, 'F2')).toBeUndefined()

    const articleUrl = 'https://developer.aliyun.com/article/1687818'
    const article = { id: 'article:1687818', title: 'Article', url: articleUrl }
    const lake = `<link rel="canonical" href="${articleUrl}"><div class="article-inner" id="lark-content"></div>`
    expect(detail.desktopFallbackOnMissingBody?.(lake, article)).toBe(true)
    expect(detail.desktopFallbackOnMissingBody?.(lake.replace('1687818', '1687819'), article)).toBe(false)
    expect(detail.desktopFallbackOnMissingBody?.(`<link rel="canonical" href="${articleUrl}">`, article)).toBe(false)
  })

  it('searches the OpenXLab dataset archive and reads only the matching public README', () => {
    const search = wave4D04SearchRoutes.find(entry => entry.sourceName === 'OpenXLab')
    const detail = wave4D04DetailRoutes.find(entry => entry.sourceName === 'OpenXLab')
    if (!search?.postJson || !detail) throw new Error('Missing OpenXLab public operations')
    expect(search.resolve('COCO 2017').href).toBe('https://openxlab.org.cn/datasets/api/v3/datasets/list')
    expect(JSON.parse(search.postJson('COCO 2017'))).toMatchObject({ keywords: 'COCO 2017', pageNo: 1, pageSize: 12 })
    const row = { id: 142, name: 'OpenDataLab/COCO_2017', displayName: 'COCO 2017', state: 'public' }
    const items = search.parse(JSON.stringify({ code: 0, data: { list: [row, { ...row, id: 143, state: 'private' }] } }))
    expect(items).toEqual([{ id: '142', title: 'COCO 2017', url: 'https://openxlab.org.cn/datasets/OpenDataLab/COCO_2017' }])
    const item = items[0]
    if (!item) throw new Error('Missing dataset result')
    expect(detail.resolve(item, 'F5')?.href).toBe('https://openxlab.org.cn/datasets/api/v3/datasets/OpenDataLab,COCO_2017')
    expect(detail.resolve({ ...item, url: 'https://other.example/datasets/OpenDataLab/COCO_2017' }, 'F5')).toBeUndefined()
    const response = (data: object) => JSON.stringify({ code: 0, data: { ...row, introduction: 'Excerpt', ...data } })
    expect(detail.parse(response({ readme: '# Dataset instructions' }), item)).toEqual({ text: '# Dataset instructions', format: 'text' })
    expect(detail.parse(response({ readme: '# Different dataset', id: 143 }), item)).toBeUndefined()
    expect(detail.parse(response({ readme: '# Restricted dataset', state: 'private' }), item)).toBeUndefined()
    expect(detail.parse(response({}), item)).toBeUndefined()
  })

  it('shares the selected repository issue event reader with the international Gitee catalog entry', () => {
    const alias = wave4D04Inputs.get('Gitee国际与中国')
    expect(alias).toBe(wave4D04Inputs.get('Gitee'))
    expect(alias?.resolve('https://gitee.com/owner/repo', 'F3')?.href).toBe('https://gitee.com/api/v5/repos/owner/repo/events?limit=100')
    expect(alias?.resolve('search terms', 'F3')).toBeUndefined()
  })

  it('collects only actual openings in the first-party 51job Hot Jobs module', () => {
    const route = wave4D04Routes.find(entry => entry.sourceName === '前程无忧51job' && entry.flow === 'F4')
    const alias = wave4D04Routes.find(entry => entry.sourceName === '招聘职位变动' && entry.flow === 'F4')
    const parse = route?.parse
    if (!parse) throw new Error('Missing 51job hot openings')
    expect(alias?.parse).toBe(parse)
    expect(route?.url).toBe('https://m.51job.com/')
    const link = (id: string, title: string, href = `https://msearch.51job.com/jobs/shanghai/${id}.html?rc=home%7Chotjob%7Cjobfxlist&amp;req=discard`) =>
      `<a class="item" href="${href}"><div class="top"><span class="name ellipsis">${title}</span>
       <span class="salary">1-2万</span></div><p class="tabs"><span>上海</span><span>本科</span></p><aside>Employer</aside></a>`
    const module = (heading: string, cards: string) =>
      `<div class="hbox hb_v0"><div class="ht"><div class="tbox"><span>${heading}</span></div></div><div class="list">${cards}</div></div>`
    expect(parse(module('推荐职位', link('174000001', 'Outside the hot list'))
      + module('热招职位', link('174000003', 'Hot role A') + link('174000002', 'Hot role B') + link('174000003', 'Duplicate')))).toEqual([
      { id: '174000003', title: 'Hot role A', url: 'https://msearch.51job.com/jobs/shanghai/174000003.html', summary: 'Employer · 上海 · 1-2万' },
      { id: '174000002', title: 'Hot role B', url: 'https://msearch.51job.com/jobs/shanghai/174000002.html', summary: 'Employer · 上海 · 1-2万' },
    ])
    expect(() => parse(module('热门职位', link('174000001', 'Different heading')))).toThrow('Missing 51job hot openings')
    expect(() => parse(module('热招职位', link('174000003', 'Foreign opening', 'https://unsafe.test/jobs/shanghai/174000003.html'))))
      .toThrow('Invalid 51job hot opening URL')
  })

  it('preserves the official Trending Score order for Chinese-tagged Hub models', () => {
    const route = wave4D04Routes.find(entry => entry.sourceName === 'HuggingFace中文社区' && entry.flow === 'F4')
    const parse = route?.parse
    if (!parse || !route) throw new Error('Missing Chinese model ranking')
    const endpoint = new URL(route.url)
    expect(endpoint.searchParams.get('filter')).toBe('chinese')
    expect(endpoint.searchParams.get('sort')).toBe('trendingScore')
    const row = (id: string, trendingScore: number) => ({ id, trendingScore, private: false, tags: ['chinese', 'zh'] })
    const rows = [row('team/a', 12.5), row('other/b', 5)]
    expect(parse(JSON.stringify(rows))).toEqual([
      { id: 'team/a', title: 'team/a', url: 'https://huggingface.co/team/a', summary: 'Hugging Face 中文模型趋势 · #1 · 12.5' },
      { id: 'other/b', title: 'other/b', url: 'https://huggingface.co/other/b', summary: 'Hugging Face 中文模型趋势 · #2 · 5' },
    ])
    expect(() => parse(JSON.stringify([...rows].reverse()))).toThrow('Invalid ranked Hugging Face Chinese model')
    expect(() => parse(JSON.stringify([{ ...rows[0], tags: ['zh'] }]))).toThrow('Invalid ranked Hugging Face Chinese model')
  })

  it('reads the selected Aliyun question label while preserving group and author selections', async () => {
    const adapter = wave4D04Inputs.get('阿里云开发者社区')
    const url = adapter?.resolve('/label/ask_de-product-3-ecs', 'F3')
    if (!adapter?.readFixed || !url) throw new Error('Missing Aliyun label reader')
    expect(adapter.inputByFlow?.F3).toBe('community')
    expect(adapter.resolve('https://developer.aliyun.com/group/aios/', 'F3')?.href).toBe('https://developer.aliyun.com/group/aios/')
    expect(adapter.resolve(profile, 'F5')?.href).toBe(profile)
    expect(adapter.resolve('https://unsafe.test/label/ask_de-product-3-ecs', 'F3')).toBeUndefined()
    const link = (href: string, title: string) => `<a class="list-item-title" href="${href}">${title}</a>`
    const list = (canonical: string) => `<link rel="canonical" href="${canonical}">
      ${link('/ask/10', 'Outside the list')}<div class="tab-content-box">
      ${link('/ask/11', 'Q&amp;A')}${link('/ask/11', 'Duplicate')}
      ${link('/article/12', 'Different item type')}${link('https://unsafe.test/ask/14', 'Different origin')}</div>`
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(list(url.href)))
    await expect(adapter.readFixed(url, fetcher)).resolves.toEqual([
      { id: 'ask:11', title: 'Q&A', url: 'https://developer.aliyun.com/ask/11' },
    ])
    expect(fetcher.mock.calls[0]?.[0]).toEqual(url)
    fetcher.mockResolvedValueOnce(new Response(list(url.href.replace('ecs', 'oss'))))
    await expect(adapter.readFixed(url, fetcher)).rejects.toThrow('Unexpected Aliyun label')
  })

  it('searches the Aliyun developer index using the real canonical article identity', () => {
    const search = wave4D04SearchRoutes.find(route => route.sourceName === '阿里云开发者社区')
    if (!search) throw new Error('Missing Aliyun developer search')
    const query = search.resolve('Serverless & API')
    expect(query.origin + query.pathname).toBe('https://t.aliyun.com/abs/search/doSearch')
    expect(query.searchParams.get('queryWord')).toBe('Serverless & API')
    expect(query.searchParams.get('bizType')).toBe('community')
    const article = {
      bizType: 'community', subBizType: '文章', id: 12704848, title: '<em>Serverless</em> architecture',
      url: 'https://developer.aliyun.com/article/766206?ref=search', content: 'Intro',
    }
    const response = (...info: unknown[]) => JSON.stringify({ success: true, data: { success: true, info } })
    expect(search.parse(response(article, article, { ...article, subBizType: '视频' }))).toEqual([
      { id: 'article:766206', title: 'Serverless architecture', url: 'https://developer.aliyun.com/article/766206', summary: 'Intro' },
    ])
    expect(search.parse(response())).toEqual([])
    expect(() => search.parse(response({ ...article, url: 'https://unsafe.test/article/766206' }))).toThrow('Invalid Aliyun developer search item')
  })

  it('preserves the official BOSS hot-company module order and validates company links', () => {
    const route = wave4D04Routes.find(entry => entry.sourceName === 'Boss直聘' && entry.flow === 'F4')
    const parse = route?.parse
    if (!parse) throw new Error('Missing BOSS hot companies')
    const row = (id: string, title: string, url = `/gongsi/${id}.html`) =>
      `<a class="company-item" data-brandid="${id}" data-url="${url}" title="${title}"><div class="text line-overflow">热招｜ 招聘</div></a>`
    const section = (rows: string) => `<div class="city-enterprise"><h4 title="热门招聘企业">热门企业</h4><div>${rows}</div></div>`
    expect(parse(row('outsidemodule', 'Other') + section(row('firstbrand~~', 'First') + row('otherbrand', 'Second') + row('firstbrand~~', 'Duplicate')))).toEqual([
      { id: 'company:firstbrand~~', title: 'First', url: 'https://www.zhipin.com/gongsi/firstbrand~~.html', summary: '热招｜ 招聘' },
      { id: 'company:otherbrand', title: 'Second', url: 'https://www.zhipin.com/gongsi/otherbrand.html', summary: '热招｜ 招聘' },
    ])
    expect(() => parse(section(row('firstbrand~~', 'First', '/gongsi/otherbrand.html')))).toThrow('Invalid BOSS hot company')
    expect(() => parse('<title>Security Verification</title>')).toThrow('Missing BOSS hot companies')
  })

  it('reads the selected Steam game discussions and resolves the original post', async () => {
    const adapter = wave4D04Inputs.get('Steam')
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === 'Steam')
    const url = adapter?.resolve('620', 'F3')
    if (!adapter?.readFixed || !detail || !url) throw new Error('Missing Steam discussions reader')
    const hub = 'https://steamcommunity.com/app/620/discussions/0/'
    const thread = '569302217694189742'
    const target = `${hub}${thread}/`
    expect(url.href).toBe(`${hub}?l=english`)
    expect(adapter.resolve('https://steamcommunity.com/app/620/discussions/', 'F3')?.href).toBe(url.href)
    expect(adapter.resolve('https://unsafe.test/app/620/discussions/', 'F3')).toBeUndefined()
    expect(adapter.resolve(target, 'F3')).toBeUndefined()
    expect(adapter.resolve('620', 'F2')).toBeUndefined()
    const row = (href: string) => `<div class="forum_topic" data-gidforumtopic="${thread}">
      <a class="forum_topic_overlay" href="${href}"></a>
      <div class="forum_topic_name"><span class="forum_topic_label">PINNED:</span>Tips &amp; tricks</div>
    </div>`
    const list = (rows: string) => `<select><option selected value="${hub}">General</option></select><div class="forum_topics">${rows}</div>`
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(row('unrelated') + list(row(target) + row(target))))
    const item = { id: `discussion:620:${thread}`, title: 'Tips & tricks', url: target }
    await expect(adapter.readFixed(url, fetcher)).resolves.toEqual([item])
    expect(fetcher).toHaveBeenCalledTimes(1)
    fetcher.mockResolvedValueOnce(new Response(list(row(target.replace('/620/', '/730/')))))
    await expect(adapter.readFixed(url, fetcher)).rejects.toThrow('Mismatched Steam discussion link')
    expect(detail.resolve(item, 'F3')?.href).toBe(`${target}?l=english`)
    expect(detail.resolve({ ...item, url: target.replace('/620/', '/730/') }, 'F3')).toBeUndefined()
    const post = (app: string) => `<div id="AppHubContent" data-miniprofile-appid="${app}">
      <div class="forum_op" id="forum_op_${thread}"><div class="content" id="forum_op_content_${thread}"><p>Original post</p></div></div>
      <div class="forum_reply">Unrelated reply</div>
    </div>`
    expect(detail.parse(post('620'), item)).toEqual({ text: '<p>Original post</p>', format: 'html' })
    expect(detail.parse(post('730'), item)).toBeUndefined()
  })

  it('reads Steam storefront descriptions only for the exact game result', () => {
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === 'Steam')
    if (!detail) throw new Error('Missing Steam storefront reader')
    const item = { id: '620', title: 'Portal 2', url: 'https://store.steampowered.com/app/620/Portal_2/' }
    expect(detail.resolve(item, 'F4')?.href).toBe('https://store.steampowered.com/api/appdetails?appids=620&l=en&cc=us')
    expect(detail.resolve({ ...item, url: 'https://store.steampowered.com/news/app/620/view/1' }, 'F5')).toBeUndefined()
    expect(detail.resolve({ ...item, url: item.url.replace('/620/', '/730/') }, 'F4')).toBeUndefined()
    const response = (appId: number, description?: string) => JSON.stringify({ 620: { success: true, data: {
      steam_appid: appId, short_description: 'Summary', detailed_description: description,
    } } })
    expect(detail.parse(response(620, '<p>Complete store description</p>'), item)).toEqual({ text: '<p>Complete store description</p>', format: 'html' })
    expect(detail.parse(response(620), item)).toBeUndefined()
    expect(detail.parse(response(730, 'Different game'), item)).toBeUndefined()
  })

  it('reads a selected public Steam wishlist and joins its exact app IDs to store titles', async () => {
    const wishlist = wave4D04WishlistInputs.get('Steam')
    const id = '76561198000000001'
    const url = wishlist?.resolve(id, 'F6')
    if (!wishlist?.read || !url) throw new Error('Missing Steam wishlist reader')
    expect(wishlist.resolve(`https://steamcommunity.com/profiles/${id}/`, 'F6')?.href).toBe(url.href)
    expect(wishlist.resolve(`https://store.steampowered.com/wishlist/profiles/${id}`, 'F6')?.href).toBe(url.href)
    expect(wishlist.resolve(`https://unsafe.test/profiles/${id}`, 'F6')).toBeUndefined()
    expect(wishlist.resolve(id, 'F3')).toBeUndefined()
    const item = (appid: number, name: string, visible = true) => ({ appid, name, visible, success: 1, item_type: 0 })
    const fetcher = vi.fn<(url: URL) => Promise<string>>().mockResolvedValueOnce(JSON.stringify({ response: { items: [
      { appid: 620, date_added: 1_600_000_000 }, { appid: 730, date_added: 1_700_000_000 }, { appid: 500, date_added: 1_650_000_000 },
    ] } })).mockResolvedValueOnce(JSON.stringify({ response: { store_items: [
      item(112233, 'Unrelated'), item(620, 'Portal 2'), item(730, 'Counter-Strike 2'), item(500, 'Hidden game', false),
    ] } }))
    await expect(wishlist.read(url, fetcher)).resolves.toEqual([
      { id: '730', title: 'Counter-Strike 2', url: 'https://store.steampowered.com/app/730', publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: '620', title: 'Portal 2', url: 'https://store.steampowered.com/app/620', publishedAt: '2020-09-13T12:26:40.000Z' },
    ])
    expect(fetcher.mock.calls[0]?.[0]).toEqual(url)
    const metadata = new URL(requestUrl(fetcher.mock.calls[1]?.[0]))
    expect(metadata.origin + metadata.pathname).toBe('https://api.steampowered.com/IStoreBrowseService/GetItems/v1/')
    const input: unknown = JSON.parse(metadata.searchParams.get('input_json') ?? '{}')
    if (!input || typeof input !== 'object' || !('ids' in input)) throw new Error('Missing requested app ids')
    expect(input.ids).toEqual([{ appid: 730 }, { appid: 500 }, { appid: 620 }])
    fetcher.mockResolvedValueOnce(JSON.stringify({ response: {} }))
    await expect(wishlist.read(url, fetcher)).rejects.toThrow('Steam wishlist is unavailable')
    fetcher.mockResolvedValueOnce(JSON.stringify({ response: { items: [] } }))
    await expect(wishlist.read(url, fetcher)).resolves.toEqual([])
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('reads only recent games on the selected public Steam profile', async () => {
    const adapter = wave4D04WishlistInputs.get('Steam')
    const id = '76561198000000001'
    const url = adapter?.resolve(`recent:${id}`, 'F6')
    if (!adapter?.read || !url) throw new Error('Missing Steam recent activity reader')
    expect(url.href).toBe(`https://steamcommunity.com/profiles/${id}/?l=english`)
    expect(adapter.resolve(`recent:${id}/games/`, 'F6')).toBeUndefined()
    const profile = `<script>\ng_rgProfileData = {"steamid":"${id}"};\n</script>`
    const body = `${profile}<div class="game_name"><a href="https://steamcommunity.com/app/440">Showcase</a></div>
      <div class="recent_games"><div class="recent_game">
      <div class="game_info_details">3 hrs on record<br>last played on Nov 5</div>
      <div class="game_name"><a href="https://steamcommunity.com/app/620">Portal &amp; Portal 2</a></div>
      </div></div>`
    const get = vi.fn<(url: URL) => Promise<string>>().mockResolvedValue(body)
    await expect(adapter.read(url, get)).resolves.toEqual([{
      id: '620', title: 'Portal & Portal 2', url: 'https://store.steampowered.com/app/620',
      summary: '3 hrs on record last played on Nov 5',
    }])
    expect(get).toHaveBeenCalledExactlyOnceWith(url)
    get.mockResolvedValueOnce(body.replace(id, '76561198000000002'))
    await expect(adapter.read(url, get)).rejects.toThrow('Unexpected Steam profile')
    get.mockResolvedValueOnce(profile)
    await expect(adapter.read(url, get)).rejects.toThrow('Steam profile activity is unavailable')
    get.mockResolvedValueOnce(body.replace('steamcommunity.com/app/620', 'unsafe.test/app/620'))
    await expect(adapter.read(url, get)).rejects.toThrow('Invalid Steam profile activity item')
  })

  it('reads the canonical Packagist README without package description or release fallback', () => {
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === 'Packagist')
    if (!detail) throw new Error('Missing Packagist reader')
    const item = { id: 'symfony/console', title: 'Symfony Console', url: 'https://packagist.org/packages/symfony/console' }
    expect(detail.resolve(item, 'F4')?.href).toBe(item.url)
    expect(detail.resolve({ ...item, url: `${item.url}#v8.0.0` }, 'F5')).toBeUndefined()
    expect(detail.resolve({ ...item, url: item.url.replace('packagist.org', 'unsafe.test') }, 'F5')).toBeUndefined()
    const page = (url: string, readme: string) => `<link rel="canonical" href="${url}"><p>Package summary</p>${readme}`
    const readme = '<div class="readme markdown-body"><h1>Console</h1><p>Full README</p></div>'
    expect(detail.parse(page(item.url, readme), item)).toEqual({ text: '<h1>Console</h1><p>Full README</p>', format: 'html' })
    expect(detail.parse(page(item.url, ''), item)).toBeUndefined()
    expect(detail.parse(page(`${item.url}-other`, readme), item)).toBeUndefined()
  })

  it('searches Datawhale contributor discussions and opens the exact published post', () => {
    const search = wave4D04SearchRoutes.find(route => route.sourceName === 'Datawhale社区')
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === 'Datawhale社区')
    if (!search || !detail) throw new Error('Missing Datawhale discussion operations')
    const url = search.resolve('Agent & tools')
    expect(url.origin + url.pathname).toBe('https://contributor.datawhale.cn/api/v1/discussions')
    expect(url.searchParams.get('search')).toBe('Agent & tools')
    const post = { id: 9, status: 'published', title: 'Agent tool discussion', content: 'Original discussion body', created_at: '2026-11-05T17:00:00Z' }
    const [item, second] = search.parse(JSON.stringify({ items: [post, post, { ...post, id: 8, status: 'draft' }] }))
    expect(second).toBeUndefined()
    if (!item) throw new Error('Missing Datawhale discussion result')
    expect(item).toEqual({
      id: 'discussion:9', title: post.title, url: 'https://contributor.datawhale.cn/discussions/9', publishedAt: '2026-11-05T17:00:00.000Z',
    })
    expect(search.parse(JSON.stringify({ items: [] }))).toEqual([])
    expect(detail.resolve(item, 'F3')?.href).toBe('https://contributor.datawhale.cn/api/v1/discussions/9')
    expect(detail.resolve({ ...item, id: 'discussion:8' }, 'F3')).toBeUndefined()
    expect(detail.parse(JSON.stringify(post), item)).toEqual({ text: post.content, format: 'text' })
    expect(detail.parse(JSON.stringify({ ...post, status: 'draft' }), item)).toBeUndefined()
  })

  it('searches ModelScope models and reads the matching public README', () => {
    const search = wave4D04SearchRoutes.find(route => route.sourceName === '魔搭ModelScope')
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === '魔搭ModelScope')
    if (!search || !detail) throw new Error('Missing ModelScope operations')
    const query = search.resolve('Qwen & math')
    expect(query.origin + query.pathname).toBe('https://modelscope.cn/openapi/v1/models')
    expect(query.searchParams.get('search')).toBe('Qwen & math')
    const model = { id: 'Qwen/Qwen3-0.6B', display_name: 'Qwen 3', description: 'Summary', private: false, gated: false }
    const modelUrl = 'https://modelscope.cn/models/Qwen/Qwen3-0.6B'
    const [item, gated] = search.parse(JSON.stringify({ success: true, data: { models: [model, { ...model, gated: true }] } }))
    expect(gated).toBeUndefined()
    if (!item) throw new Error('Missing ModelScope result')
    expect(item).toEqual({ id: modelUrl, title: 'Qwen 3', url: modelUrl, summary: 'Summary' })
    expect(detail.resolve(item, 'F5')?.href).toBe('https://modelscope.cn/openapi/v1/models/Qwen/Qwen3-0.6B')
    expect(detail.resolve({ ...item, url: 'https://evil.test/models/Qwen/Qwen3-0.6B' }, 'F5')).toBeUndefined()
    const readme = '# Qwen 3\n\nComplete documentation.'
    const response = (values: Record<string, unknown>) => JSON.stringify({ success: true, data: { ...model, ...values } })
    expect(detail.parse(response({ readme }), item)).toEqual({ text: readme, format: 'text' })
    expect(detail.parse(response({ readme, id: 'Qwen/Another' }), item)).toBeUndefined()
    expect(detail.parse(response({ readme, private: true }), item)).toBeUndefined()
    expect(detail.parse(response({}), item)).toBeUndefined()
  })

  it('searches Tencent Cloud articles and reads the exact published article body', () => {
    const search = wave4D04SearchRoutes.find(route => route.sourceName === '腾讯云开发者社区')
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === '腾讯云开发者社区')
    if (!search || !detail) throw new Error('Missing Tencent Cloud operations')
    expect(search.resolve('Serverless').href).toBe('https://developer.cloud.tencent.com/api/search/entry')
    expect(JSON.parse(search.postJson?.('Serverless') ?? '')).toEqual({ keyword: 'Serverless', type: 'article', format: 1, page: 1, pagesize: 20 })
    const articleInfo = { articleId: 2776053, status: 2, title: 'Serverless in practice', createTime: 1599548535, summary: 'Excerpt' }
    const [item] = search.parse(JSON.stringify({ list: [articleInfo] }))
    expect(search.parse(JSON.stringify({ total: 0, list: [] }))).toEqual([])
    if (!item) throw new Error('Missing Tencent Cloud result')
    expect(item).toEqual({
      id: '2776053', title: articleInfo.title, url: 'https://cloud.tencent.com/developer/article/2776053',
      publishedAt: '2020-09-08T07:02:15.000Z', summary: 'Excerpt',
    })
    expect(detail.resolve(item, 'F5')?.href).toBe('https://developer.cloud.tencent.com/api/article/detail')
    expect(detail.postJson?.(item)).toBe('{"articleId":2776053}')
    expect(detail.resolve({ ...item, id: '2776054' }, 'F5')).toBeUndefined()
    expect(detail.resolve({ ...item, url: 'https://developer.cloud.tencent.com@evil.test/article/2776053' }, 'F5')).toBeUndefined()
    const plain = 'Opening paragraph.\n\nThe rest of the article.'
    const response = (values: Record<string, unknown>) => JSON.stringify({ articleInfo: { ...articleInfo, ...values } })
    expect(detail.parse(response({ plain }), item)).toEqual({ text: plain, format: 'text' })
    expect(detail.parse(response({ plain, articleId: 2776054 }), item)).toBeUndefined()
    expect(detail.parse(response({ plain, status: 1 }), item)).toBeUndefined()
    expect(detail.parse(response({}), item)).toBeUndefined()
  })

  it('searches published Baidu AI Cloud articles and reads their complete body', () => {
    const search = wave4D04SearchRoutes.find(route => route.sourceName === '百度智能云社区')
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === '百度智能云社区')
    if (!search || !detail) throw new Error('Missing Baidu AI Cloud operations')
    expect(search.resolve('OCR & AI').href).toBe('https://developer.baidu.com/api/bce_developer/search/article?keyword=OCR+%26+AI&pageNo=1&pageSize=20')
    const article = { id: 9405217, status: 'PUBLISHED', title: 'New <em>OCR</em> features', introduction: 'Excerpt' }
    const [item, draft] = search.parse(JSON.stringify({ success: true, page: { result: [article, { ...article, status: 'DRAFT' }] } }))
    expect(draft).toBeUndefined()
    if (!item) throw new Error('Missing Baidu AI Cloud result')
    expect(item).toEqual({ id: '9405217', title: 'New OCR features', url: 'https://developer.baidu.com/article/detail.html?id=9405217', summary: 'Excerpt' })
    expect(detail.resolve(item, 'F5')?.href).toBe(item.url)
    expect(detail.resolve({ ...item, url: `${item.url}&id=123456` }, 'F5')).toBeUndefined()
    const htmlContent = '<p>Complete article.</p>'
    const response = (values: Record<string, unknown>) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      page: '/article/detail', query: { id: item.id }, props: { pageProps: { defaultArticleDetail: { ...article, ...values } } },
    })}</script>`
    expect(detail.parse(response({ htmlContent }), item)).toEqual({ text: htmlContent, format: 'html' })
    expect(detail.parse(response({ htmlContent, id: 123456 }), item)).toBeUndefined()
    expect(detail.parse(response({ htmlContent, status: 'DRAFT' }), item)).toBeUndefined()
    expect(detail.parse(response({}), item)).toBeUndefined()
    const question = { id: 'question:9657', title: 'Editor question', url: 'https://developer.baidu.com/question/detail.html?id=9657' }
    const questionPage = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      page: '/question/detail', query: { id: '9657' }, props: { pageProps: {
        detailOrigin: { id: 9657, status: 'PUBLISHED', htmlContent: '<p>Complete question.</p>' },
      } },
    })}</script>`
    expect(detail.resolve(question, 'F2')?.href).toBe(question.url)
    expect(detail.parse(questionPage, question)).toEqual({ text: '<p>Complete question.</p>', format: 'html' })
    expect(detail.resolve({ ...question, id: 'answer-notice:123', url: question.url + '&p=answer' }, 'F2')).toBeUndefined()
  })

  it('reads only the canonical Huawei Cloud blog body', () => {
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === '华为云开发者联盟')
    if (!detail) throw new Error('Missing Huawei Cloud detail')
    const item = { id: '506271', title: 'Cloud updates', url: 'https://bbs.huaweicloud.com/blogs/506271' }
    expect(detail.resolve(item, 'F5')?.href).toBe(item.url)
    expect(detail.resolve({ ...item, url: 'https://bbs.huaweicloud.com/forum/506271' }, 'F5')).toBeUndefined()
    const article = '<div id="blogContent"><div><p>Opening.</p></div><p>Closing.</p></div>'
    const page = (url: string, content: string) => `<link rel="canonical" href="${url}"><p>Summary.</p>${content}<aside>Other blogs</aside>`
    expect(detail.parse(page(item.url, article), item)).toEqual({ text: '<div><p>Opening.</p></div><p>Closing.</p>', format: 'html' })
    expect(detail.parse(page(item.url, ''), item)).toBeUndefined()
    expect(detail.parse(page('https://bbs.huaweicloud.com/blogs/506272', article), item)).toBeUndefined()
  })

  it('reads the exact public DeepShare mentor or topic profile body', () => {
    const detail = wave4D04DetailRoutes.find(route => route.sourceName === '深度之眼')
    if (!detail) throw new Error('Missing DeepShare detail')
    const item = { id: '1', title: 'A research direction', url: 'https://deepshare.net/research/small-group/topic-5e5b2662b759' }
    expect(detail.resolve(item, 'F5')?.href).toBe(item.url)
    expect(detail.resolve({ ...item, url: 'https://evil.test/research/small-group/topic-5e5b2662b759' }, 'F5')).toBeUndefined()
    const prose = '<h2>Research direction</h2><p>Complete public details.</p>'
    const page = (id: string, kind = 'topic') => `<link rel="canonical" href="${item.url}"><body data-page-type="${kind}" data-page-id="${id}">
      <main id="main"><article class="prose">${prose}</article><aside>Consultation</aside></main></body>`
    expect(detail.parse(page('1'), item)).toEqual({ text: prose, format: 'html' })
    expect(detail.parse(page('2'), item)).toBeUndefined()
    expect(detail.parse(page('1', 'mentor'), item)).toBeUndefined()
  })

  it('selects a Gitee repository and keeps issue and comment identities in the recent event window', async () => {
    const adapter = wave4D04Inputs.get('Gitee')
    const url = adapter?.resolve('https://gitee.com/example/library/', 'F3')
    if (!url || !adapter?.readFixed) throw new Error('Missing Gitee repository route')
    expect(url.href).toBe('https://gitee.com/api/v5/repos/example/library/events?limit=100')
    expect(adapter.resolve('example/library', 'F3')?.href).toBe(url.href)
    expect(adapter.resolve('example', 'F3')).toBeUndefined()
    expect(adapter.resolve('https://gitee.com@unsafe.test/example/library', 'F3')).toBeUndefined()
    expect(adapter.resolve('example/library', 'F5')).toBeUndefined()
    const date = '2026-11-03T13:18:20+08:00'
    const issue = { html_url: 'https://gitee.com/example/library/issues/ABC', title: 'Bug report', body: 'Steps to reproduce' }
    const opened = { id: '1567833875313086464', type: 'IssueEvent', created_at: date, payload: issue }
    const comment = {
      id: '1567833875313086465', type: 'IssueCommentEvent', created_at: date,
      payload: { issue, comment: { html_url: `${issue.html_url}#note_12`, body: 'Confirmed' } },
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([opened, { id: '3', type: 'PushEvent' }, comment, opened]))
    await expect(adapter.readFixed(url, fetcher)).resolves.toEqual([
      { id: opened.id, title: issue.title, url: issue.html_url, publishedAt: '2026-11-03T05:18:20.000Z', content: { text: issue.body, format: 'text' } },
      { id: comment.id, title: issue.title, url: `${issue.html_url}#note_12`, publishedAt: '2026-11-03T05:18:20.000Z', content: { text: 'Confirmed', format: 'text' } },
    ])
    fetcher.mockResolvedValueOnce(Response.json([{ ...opened, payload: { ...issue, html_url: 'https://gitee.com/example/other/issues/ABC' } }]))
    await expect(adapter.readFixed(url, fetcher)).rejects.toThrow('Invalid Gitee issue event')
    fetcher.mockResolvedValueOnce(Response.json([{ id: '3', type: 'ForkEvent' }]))
    await expect(adapter.readFixed(url, fetcher)).resolves.toEqual([])
    fetcher.mockResolvedValueOnce(new Response('', { status: 403 }))
    await expect(adapter.readFixed(url, fetcher)).rejects.toThrow('HTTP 403')
  })

  it('reads the selected CSDN channel and rejects unrelated routes or verification pages', async () => {
    const adapter = wave4D04Inputs.get('CSDN博客')
    const url = adapter?.resolve('https://blog.csdn.net/nav/back-end', 'F3')
    if (!url || !adapter?.readFixed) throw new Error('Missing CSDN channel route')
    expect(url.href).toBe('https://blog.csdn.net/nav/back-end')
    expect(adapter.resolve('web', 'F3')?.href).toBe('https://blog.csdn.net/nav/web')
    expect(adapter.resolve('https://blog.csdn.net/user/article/details/123456', 'F3')).toBeUndefined()
    expect(adapter.resolve('https://evil.test/nav/back-end', 'F3')).toBeUndefined()
    const row = '<div class="article-item"><a href="https://blog.csdn.net/author/article/details/123456?from=channel"><h3 class="article-title">A &amp; B</h3></a></div>'
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<link rel="canonical" href="http://blog.csdn.net/nav/back-end">' + row + row))
    await expect(adapter.readFixed(url, fetcher)).resolves.toEqual([{ id: '123456', title: 'A & B', url: 'https://blog.csdn.net/author/article/details/123456' }])
    fetcher.mockResolvedValueOnce(new Response('<title>Security Verification</title>'))
    await expect(adapter.readFixed(url, fetcher)).rejects.toThrow('Invalid CSDN channel articles')
  })

  it('keeps author articles across two declared Aliyun activity pages and rejects a partial read', async () => {
    const adapter = wave4D04Inputs.get('阿里云开发者社区')
    const url = adapter?.resolve(profile, 'F5')
    if (!url || !adapter?.readFixed) throw new Error('Missing Aliyun author route')
    expect(adapter.resolve('https://developer.aliyun.com/profile/expert/example200', 'F5')?.href).toBe(url.href)
    expect(adapter.resolve('https://developer.aliyun.com/article/123456', 'F5')).toBeUndefined()
    expect(adapter.resolve(profile, 'F3')).toBeUndefined()
    const item = article(123456, 'One')
    const first = profilePage(profile, item + '<li class="news-item"><span>提交了问题</span><a href="/ask/45678">Other activity</a></li>',
      '<a href="/profile/expert/example200/news_2">2</a>')
    const second = profilePage(`${profile}/news_2`, item + article(123455, 'Two'))
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(first)).mockResolvedValueOnce(new Response(second))
    const items = await adapter.readFixed(url, fetcher)
    expect(items.map(row => [row.id, row.title])).toEqual([['article:123456', 'One'], ['article:123455', 'Two']])
    expect(items[0]?.publishedAt).toBe('2026-11-03T12:10:11.000Z')
    expect(requestUrl(fetcher.mock.calls[1]?.[0])).toBe(`${profile}/news_2`)
    fetcher.mockResolvedValueOnce(new Response(first)).mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
    await expect(adapter.readFixed(url, fetcher)).rejects.toThrow('HTTP 403')
    fetcher.mockResolvedValueOnce(new Response(profilePage('https://developer.aliyun.com/profile/other200', item)))
    await expect(adapter.readFixed(url, fetcher)).rejects.toThrow('Invalid Aliyun profile activity')
  })

  it('keeps the Aliyun topic-discussion module order and excludes unrelated question lists', () => {
    const parse = wave4D04Routes.find(route => route.sourceName === '阿里云开发者社区' && route.flow === 'F4')?.parse
    if (!parse) throw new Error('Missing Aliyun hot list')
    const row = (id: number, rank: number, title: string) =>
      `<li><a class="aside-topic-item" href="/ask/${id}"><div class="aside-topic-item-left">${rank}</div><b class="aside-topic-title">${title}</b></a></li>`
    const rank = (body: string) => `<h2 class="right-item-top-title">话题讨论榜</h2>
      <div class="aside-topic-list aside-topic-list-hot active">${body}</div>`
    expect(parse(row(99999, 1, 'Outside') + rank(row(12345, 1, 'First') + row(12344, 2, 'Second')))).toEqual([
      { id: 'ask:12345', title: 'First', url: 'https://developer.aliyun.com/ask/12345' },
      { id: 'ask:12344', title: 'Second', url: 'https://developer.aliyun.com/ask/12344' },
    ])
    expect(() => parse(rank(row(12345, 2, 'First')))).toThrow('Invalid Aliyun topic discussion rank')
  })

  it('retains published Tencent Cloud column hot articles in provider order', () => {
    const parse = wave4D04Routes.find(route => route.sourceName === '腾讯云开发者社区' && route.flow === 'F4')?.parse
    if (!parse) throw new Error('Missing Tencent Cloud column hot article list')
    const article = (id: number, status = 2) => ({ articleId: id, title: `Article ${id}`, status, createTime: 1_600_000_000 })
    const page = (pathname: string, list: unknown[]) => `<script class="">\nwindow.$render(${JSON.stringify({
      route: { pathname }, columnData: { list }, list: [article(112233)],
    })});\n</script>`
    const columns = [
      { name: 'Cloud engineering', hotArticles: [article(654321), article(345678, 1)] },
      { name: 'Infrastructure', hotArticles: [article(654321), article(123456)] },
    ]
    expect(parse(page('/developer/columns', columns))).toEqual([
      { id: '654321', title: 'Article 654321', url: 'https://developer.cloud.tencent.com/article/654321', publishedAt: '2020-09-13T12:26:40.000Z' },
      { id: '123456', title: 'Article 123456', url: 'https://developer.cloud.tencent.com/article/123456', publishedAt: '2020-09-13T12:26:40.000Z' },
    ])
    expect(() => parse(page('/developer', columns))).toThrow('Invalid Tencent Cloud column hot articles')
    expect(() => parse(page('/developer/columns', [{ name: 'Other', articles: [article(654321)] }]))).toThrow('Invalid Tencent Cloud column ranking')
  })
})
