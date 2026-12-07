import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c20.ts'

const publishedAt = '2023-11-14T22:13:20.000Z'
const moment = 1_700_000_000_000
function parse(sourceName: string, flow: string): (body: string) => readonly { id: string }[] {
  const route = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)
  return route!.parse!
}

function response(body: string, status = 200): Response {
  return new Response(body, { status })
}

describe('c20 public parsers', () => {
  it('reads the Kuaishou recommendation channel and drops malformed videos', () => {
    const recommend = parse('快手', 'F1')
    const route = publicRoutes.find(item => item.sourceName === '快手' && item.flow === 'F1')!
    expect(route.url).toBe('https://www.kuaishou.com/graphql')
    expect(route.userAgent).toBe(DEFAULT_USER_AGENT)
    expect(route.postJson).toContain('"hotChannelId":"00"')
    expect(route.postJson).not.toContain('rsshub.app')
    expect(recommend(JSON.stringify({ data: { brilliantTypeData: { result: 1, feeds: [
      { author: { name: ' 娱小猫 ' }, photo: { id: '3xrv8a4xgrtbr5i', caption: ' 陈奕恒 ', timestamp: moment } },
      { author: { name: '同名' }, photo: { id: '3xiabk2t2y3c8ww', caption: '同名', timestamp: '1700000000000' } },
      { author: { name: '坏时间' }, photo: { id: '3xkt2w8f94qgiju', caption: '历史', timestamp: 1_700_000_000 } },
      { author: { name: ' ' }, photo: { id: '3x9kd95fjefs3nu', caption: '无作者', timestamp: 1.5 } },
      { photo: { id: '3xrv8a4xgrtbr5i', caption: '重复' } },
      { photo: { id: 'not-a-photo', caption: '坏编号' } },
      { photo: { id: '3xn228hpw2ad62u', caption: ' ' } },
      null,
    ] } } }))).toEqual([
      { id: '3xrv8a4xgrtbr5i', title: '陈奕恒', url: 'https://www.kuaishou.com/short-video/3xrv8a4xgrtbr5i', publishedAt, summary: '娱小猫' },
      { id: '3xiabk2t2y3c8ww', title: '同名', url: 'https://www.kuaishou.com/short-video/3xiabk2t2y3c8ww' },
      { id: '3xkt2w8f94qgiju', title: '历史', url: 'https://www.kuaishou.com/short-video/3xkt2w8f94qgiju', summary: '坏时间' },
      { id: '3x9kd95fjefs3nu', title: '无作者', url: 'https://www.kuaishou.com/short-video/3x9kd95fjefs3nu' },
    ])
    expect(recommend(JSON.stringify({ data: { brilliantTypeData: { result: 1, feeds: Array.from({ length: 31 }, (_, index) => ({ photo: { id: `3x${String(index).padStart(10, 'a')}`, caption: `视频${index}` } })) } } }))).toHaveLength(30)
    expect(() => recommend('{"data":{}}')).toThrow('Invalid Kuaishou recommendations')
    expect(() => recommend(JSON.stringify({ data: { brilliantTypeData: { result: 2, feeds: [] } } }))).toThrow('Invalid Kuaishou recommendations')
    expect(() => recommend(JSON.stringify({ data: { brilliantTypeData: { result: 1, feeds: [{ photo: { id: 'short', caption: '无' } }] } } }))).toThrow('Invalid Kuaishou recommendations')
    expect(() => recommend('{')).toThrow('Invalid Kuaishou recommendations')
  })

  it('reads Indie Hackers all-time top posts in page order', () => {
    const top = parse('Indie Hackers', 'F4')
    const page = (stories: string) => `<h1>Top Posts of All Time</h1>${stories}`
    const story = (slug: string, title: string) => `<a class="story__text-link story__link-element" href="/post/${slug}"> <h3 class="story__title">${title}</h3></a>`
    expect(top(page(`${story('how-to-brainstorm-ab51c3d51c', 'How to brainstorm &amp; ship')} ${story('how-to-brainstorm-ab51c3d51c', '重复')} ${story('blank-title-abcdefgh', ' ')} ${story('short', '太短')}`))).toEqual([
      { id: 'how-to-brainstorm-ab51c3d51c', title: 'How to brainstorm & ship', url: 'https://www.indiehackers.com/post/how-to-brainstorm-ab51c3d51c' },
    ])
    expect(() => top('<h1>Newest</h1>')).toThrow('Invalid Indie Hackers ranking')
    expect(() => top(page(''))).toThrow('Invalid Indie Hackers ranking')
    expect(publicRoutes.find(route => route.sourceName === 'Indie Hackers' && route.flow === 'F4')?.url).toBe('https://www.indiehackers.com/top/all-time')
  })

  it('reads the named Dune trending catalog and drops other datasets', () => {
    const trending = parse('Dune', 'F4')
    const script = (value: unknown) => `<script type="application/ld+json">${typeof value === 'string' ? value : JSON.stringify(value)}</script>`
    const dataset = (name: string, url: string, extra?: Record<string, unknown>) => ({ '@type': 'Dataset', name, url, ...extra })
    expect(trending(`${script('')}${script({ '@type': 'WebSite' })}${script({
      '@type': 'DataCatalog', name: 'Other', dataset: [],
    })}${script({
      '@type': 'DataCatalog',
      name: 'Trending Dune Analytics Content',
      dataset: [
        dataset(' Megapot v2 ', 'https://dune.com/megapot/megapot-v2/', { dateModified: '2026-08-26T03:57:18.037Z', creator: { name: ' megapot ' } }),
        dataset('同名', 'https://dune.com/same/name', { dateModified: 'tomorrow', creator: { name: '同名' } }),
        dataset('查询', 'https://dune.com/owner/query?ref=1'),
        dataset('外站', 'https://example.com/owner/slug'),
        dataset('账号', 'https://user@dune.com/owner/slug'),
        { '@type': 'Article', name: '文章', url: 'https://dune.com/a/b' },
        dataset(' ', 'https://dune.com/blank/title'),
        { '@type': 'Dataset', name: '无链接' },
        dataset('坏地址', 'not a url'),
      ],
    })}`)).toEqual([
      { id: 'megapot/megapot-v2', title: 'Megapot v2', url: 'https://dune.com/megapot/megapot-v2', publishedAt: '2026-08-26T03:57:18.037Z', summary: 'megapot' },
      { id: 'same/name', title: '同名', url: 'https://dune.com/same/name' },
    ])
    expect(() => trending(script({ '@type': 'DataCatalog', name: 'Trending Dune Analytics Content', dataset: {} }))).toThrow('Invalid Dune trending')
    expect(() => trending(script({ '@type': 'DataCatalog', name: 'Trending Dune Analytics Content', dataset: [dataset('空', 'https://dune.com/only/one?x=1')] }))).toThrow('Invalid Dune trending')
    expect(() => trending(script('{'))).toThrow('Invalid Dune trending')
    expect(() => trending('')).toThrow('Invalid Dune trending')
    expect(publicRoutes.find(route => route.sourceName === 'Dune' && route.flow === 'F4')?.userAgent).toBe(DEFAULT_USER_AGENT)
  })
})

describe('c20 selected resources', () => {
  const indie = inputSources.get('Indie Hackers')!
  const smzdm = inputSources.get('什么值得买社区')!

  it('reads updates from one Indie Hackers product', async () => {
    const product = indie.parse!
    const page = (body: string, slug = 'launchon-it') => `<section class="product-index__timeline" data-product-id="${slug}">${body}</section>`
    const update = (slug: string, title: string, date?: string) => `<a class="product-update__title" href="/post/${slug}">${title}</a>${date === undefined ? '' : `<a class="product-update__date" href="/post/${slug}">${date}</a>`}`
    expect(product(page(`${update('waitlist-BgNiR86WIeIwjX0AE60L', 'The waitlist &quot;trap&quot;', 'November 5, 2026')}${update('waitlist-BgNiR86WIeIwjX0AE60L', '重复', 'November 5, 2026')}${update('bare-OLYN98GEXDDHI3dgSdxb', '无日期')}${update('empty-title-abcdefghij', ' ')}${update('plain-date-abcdefghijk', '纯文本', 'soon')}${update('bad-date-MhTaONDmQmOnygf9kekP', '坏日期', 'Notember 5, 2026')}${update('open-date-ntFWY1SzvwGS3l8DpIF8', '未闭合')}<a class="product-update__date" href="/post/open-date-ntFWY1SzvwGS3l8DpIF8">November 5, 2026`))).toEqual([
      { id: 'waitlist-BgNiR86WIeIwjX0AE60L', title: 'The waitlist "trap"', url: 'https://www.indiehackers.com/post/waitlist-BgNiR86WIeIwjX0AE60L', publishedAt: '2026-11-05T00:00:00.000Z' },
      { id: 'bare-OLYN98GEXDDHI3dgSdxb', title: '无日期', url: 'https://www.indiehackers.com/post/bare-OLYN98GEXDDHI3dgSdxb' },
      { id: 'plain-date-abcdefghijk', title: '纯文本', url: 'https://www.indiehackers.com/post/plain-date-abcdefghijk' },
      { id: 'bad-date-MhTaONDmQmOnygf9kekP', title: '坏日期', url: 'https://www.indiehackers.com/post/bad-date-MhTaONDmQmOnygf9kekP' },
      { id: 'open-date-ntFWY1SzvwGS3l8DpIF8', title: '未闭合', url: 'https://www.indiehackers.com/post/open-date-ntFWY1SzvwGS3l8DpIF8' },
    ])
    expect(product(page(''))).toEqual([])
    expect(() => product('product-index__timeline')).toThrow('Invalid Indie Hackers product')
    expect(() => product(page('更新', 'Bad_Slug'))).toThrow('Invalid Indie Hackers product')
    expect(() => product('<section data-product-id="launchon-it"></section>')).toThrow('Invalid Indie Hackers product')
    expect(indie.resolve('launchon-it', 'F5')?.href).toBe('https://www.indiehackers.com/product/launchon-it')
    expect(indie.resolve('Launch', 'F5')).toBeUndefined()
    expect(indie.resolve('launchon-it', 'F4')).toBeUndefined()
    const fetcher = vi.fn(async () => response(page(update('kept-BgNiR86WIeIwjX0AE60L', '保留', 'March 9, 2025'))))
    await expect(indie.readFixed!(indie.resolve('launchon-it', 'F5')!, fetcher)).resolves.toEqual([
      { id: 'kept-BgNiR86WIeIwjX0AE60L', title: '保留', url: 'https://www.indiehackers.com/post/kept-BgNiR86WIeIwjX0AE60L', publishedAt: '2025-03-09T00:00:00.000Z' },
    ])
    expect(fetcher).toHaveBeenCalledWith(expect.any(URL), { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    await expect(indie.readFixed!(new URL('https://www.indiehackers.com/product/launchon-it?x=1'), fetcher)).rejects.toThrow('Invalid Indie Hackers product')
    await expect(indie.readFixed!(new URL('https://user@www.indiehackers.com/product/launchon-it'), fetcher)).rejects.toThrow('Invalid Indie Hackers product')
    await expect(indie.readFixed!(new URL('https://www.indiehackers.com/product/Bad'), fetcher)).rejects.toThrow('Invalid Indie Hackers product')
    await expect(indie.readFixed!(indie.resolve('indie-hackers', 'F5')!, async () => response('no', 502))).rejects.toThrow('Indie Hackers product returned HTTP 502')
  })

  it('reads posts, deals, and notes from one SMZDM author', async () => {
    const author = smzdm.parse!
    const page = (body: string) => `<a class="info-stuff-nickname" href="https://zhiyou.smzdm.com/member/7896028858/">岁月稠</a>${body}`
    const html = page(`
      <a href="https://post.smzdm.com/talk/p/ae654oxk/" target="_blank"><span style="vertical-align: middle;"> 桌面插排 </span></a>
      <span class="pandect-content-time">11-04 17:08</span>
      <a href="https://post.smzdm.com/p/a03xlm8z/" target="_blank"> 塔式魔方 </a>
      <span class="pandect-content-time">10-30 00:14</span>
      <a href="https://post.smzdm.com/p/aeqnml94/">对比</a>
      <span class="pandect-content-time">2024-09-18</span>
      <a href="https://www.smzdm.com/p/185493505/" target="_blank"> vivo Pad </a>
      <a href="https://www.smzdm.com/p/185493505/" class="price">3924.01元</a>
      <span class="pandect-content-time">3小时前</span>
      <a href="https://post.smzdm.com/talk/p/ae654oxk/">重复笔记</a>
      <a href="https://post.smzdm.com/p/bbbbbbbb/"> </a>
      <a href="https://post.smzdm.com/talk/p/cccccccc/"><span> </span></a>
      <a href="https://post.smzdm.com/p/short/" >短</a>
      <a href="https://www.smzdm.com/p/185493505/#comments">评论</a>
    `)
    expect(author(html)).toEqual([
      { id: 'ae654oxk', title: '桌面插排', url: 'https://post.smzdm.com/talk/p/ae654oxk/', publishedAt: '11-04 17:08' },
      { id: 'a03xlm8z', title: '塔式魔方', url: 'https://post.smzdm.com/p/a03xlm8z/', publishedAt: '10-30 00:14' },
      { id: 'aeqnml94', title: '对比', url: 'https://post.smzdm.com/p/aeqnml94/', publishedAt: '2024-09-18' },
      { id: '185493505', title: 'vivo Pad', url: 'https://www.smzdm.com/p/185493505/' },
    ])
    expect(author(page(''))).toEqual([])
    expect(() => author('<a class="info-stuff-nickname">无名</a>')).toThrow('Invalid SMZDM author')
    expect(() => author('https://zhiyou.smzdm.com/member/7896028858/')).toThrow('Invalid SMZDM author')
    expect(smzdm.resolve('7896028858', 'F5')?.href).toBe('https://zhiyou.smzdm.com/member/7896028858/')
    expect(smzdm.resolve('0123456', 'F5')).toBeUndefined()
    expect(smzdm.resolve('7896028858', 'F6')).toBeUndefined()
    const fetcher = vi.fn(async () => response(page('<a href="https://post.smzdm.com/p/anvmk5w7/">耳机</a>')))
    await expect(smzdm.readFixed!(smzdm.resolve('7896028858', 'F5')!, fetcher)).resolves.toEqual([
      { id: 'anvmk5w7', title: '耳机', url: 'https://post.smzdm.com/p/anvmk5w7/' },
    ])
    await expect(smzdm.readFixed!(new URL('https://zhiyou.smzdm.com/member/7896028858/?p=1'), fetcher)).rejects.toThrow('Invalid SMZDM author')
    await expect(smzdm.readFixed!(new URL('https://user@zhiyou.smzdm.com/member/7896028858/'), fetcher)).rejects.toThrow('Invalid SMZDM author')
    await expect(smzdm.readFixed!(new URL('https://zhiyou.smzdm.com/member/12/'), fetcher)).rejects.toThrow('Invalid SMZDM author')
    await expect(smzdm.readFixed!(smzdm.resolve('7896028858', 'F5')!, async () => response('no', 404))).rejects.toThrow('SMZDM author returned HTTP 404')
  })
})
