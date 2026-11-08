import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c15.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)

describe('c15 public parsers', () => {
  it('keeps ResetEra trending threads in rank order and drops a mismatched link', () => {
    const parse = route('ResetEra', 'F4')?.parse
    if (!parse) throw new Error('Missing ResetEra parser')
    const page = `<h1 class="p-title-value">Trending threads</h1>
      <div data-trending-id="1"></div>
      <div data-thtrending-thread-id="1678709" data-thtrending-pos="2" class="structItem">
        <div class="structItem-title"><a href="/threads/drink-deep.1678709/"> Drink &amp; Deep </a></div>
        <li class="structItem-startDate"><time datetime="2026-11-04T09:57:44-0500"></time></li>
      </div>
      <div data-thtrending-thread-id="1677308" data-thtrending-pos="1" class="structItem">
        <div class="structItem-title"><a href="/threads/elections.1677308/"> Elections </a></div>
        <li class="structItem-startDate"><time datetime="2026-11-03T00:15:35-0500"></time></li>
      </div>
      <div data-thtrending-thread-id="9" data-thtrending-pos="3" class="structItem">
        <div class="structItem-title"><a href="/threads/moved.8/">Moved</a></div>
      </div>`
    expect(parse(page)).toEqual([
      { id: '1677308', title: 'Elections', url: 'https://www.resetera.com/threads/elections.1677308/', publishedAt: '2026-11-03T05:15:35.000Z' },
      { id: '1678709', title: 'Drink & Deep', url: 'https://www.resetera.com/threads/drink-deep.1678709/', publishedAt: '2026-11-04T14:57:44.000Z' },
    ])
    const entities = 'A &#38; B &#0; &#x26; &#x0; &#1114112; &#x110000; &quot;&#39;&apos;&lt;&gt;&amp;'
    const longTitle = '长'.repeat(301)
    const extra = `${page}
      <div data-thtrending-thread-id="1677308" data-thtrending-pos="9" class="structItem">
        <div class="structItem-title"><a href="/threads/elections.1677308/">重复</a></div>
      </div>
      <div data-thtrending-thread-id="42" data-thtrending-pos="4" class="structItem">
        <div class="structItem-title"><a href="/threads/plain.42/">${entities}</a></div>
        <li class="structItem-startDate"><time datetime="yesterday"></time></li>
      </div>
      <div data-thtrending-thread-id="43" data-thtrending-pos="5" class="structItem">
        <div class="structItem-title"><a href="/threads/long.43/">${longTitle}</a></div>
        <li class="structItem-startDate"><time datetime="2026-13-01T00:00:00-0500"></time></li>
      </div>
      <div data-thtrending-thread-id="44" class="structItem">
        <div class="structItem-title"><a href="/threads/nopos.44/">无排名</a></div>
      </div>
      <div data-thtrending-thread-id="45" data-thtrending-pos="6" class="structItem"></div>`
    expect(parse(extra).slice(2)).toEqual([
      { id: '42', title: 'A & B &#0; & &#x0; &#1114112; &#x110000; "\'\'<>&', url: 'https://www.resetera.com/threads/plain.42/' },
      { id: '43', title: '长'.repeat(300), url: 'https://www.resetera.com/threads/long.43/' },
    ])
    const many = ['<h1>Trending threads</h1><div data-trending-id="1"></div>']
    for (let index = 0; index < 31; index += 1) {
      const id = String(1000 + index)
      many.push(`<div data-thtrending-thread-id="${id}" data-thtrending-pos="${31 - index}"><div class="structItem-title"><a href="/threads/item-${id}.${id}/">Item ${id}</a></div></div>`)
    }
    const ranked = parse(many.join(''))
    expect(ranked).toHaveLength(30)
    expect(ranked[0]?.id).toBe('1030')
    expect(ranked.some(item => item.id === '1000')).toBe(false)
    expect(() => parse('<h1>Trending threads</h1>')).toThrow('Invalid ResetEra trending')
    expect(() => parse('<div data-trending-id="1"></div>')).toThrow('Invalid ResetEra trending')
    expect(() => parse('<h1>Trending threads</h1><div data-trending-id="1"></div>')).toThrow('Invalid ResetEra trending')
    expect(route('ResetEra', 'F4')?.url).toBe('https://www.resetera.com/trending/threads.1/')
    expect(route('ResetEra', 'F2')).toBeUndefined()
  })

  it('keeps models under the Popular models heading and ignores a later section', () => {
    const parse = route('Replicate', 'F4')?.parse
    if (!parse) throw new Error('Missing Replicate parser')
    const page = `<span>Popular models</span>
      <a href="/lucataco/moondream2"><p class="text-r8-sm line-clamp-2 mt-2"> small vision model </p></a>
      <a href="/collections/official"><p class="line-clamp-2">Official</p></a>
      <a href="/851-labs/background-remover"><p class="line-clamp-2"> Remove backgrounds </p></a>
      <span>Featured models</span>
      <a href="/openai/gpt-image-2"><p class="line-clamp-2">Featured</p></a>`
    expect(parse(page)).toEqual([
      { id: 'lucataco/moondream2', title: 'lucataco/moondream2', url: 'https://replicate.com/lucataco/moondream2', summary: 'small vision model' },
      { id: '851-labs/background-remover', title: '851-labs/background-remover', url: 'https://replicate.com/851-labs/background-remover', summary: 'Remove backgrounds' },
    ])
    const longSummary = 's'.repeat(241)
    const cards = ['<span>Popular models</span>', '<a href="//"></a>', '<a href="/owner/"></a>', '<a href="/lucataco/moondream2"></a>', '<a href="/lucataco/moondream2"></a>', '<a href="/a-/skipped"></a>', '<a href="/owner/model."></a>']
    for (let index = 0; index < 31; index += 1) cards.push(`<a href="/user/m${index}"><p class="line-clamp-2">${index === 0 ? longSummary : 'ok'}</p></a>`)
    cards.push('<span>Featured models</span>')
    const popular = parse(cards.join(''))
    expect(popular).toHaveLength(30)
    expect(popular[0]).toEqual({ id: 'lucataco/moondream2', title: 'lucataco/moondream2', url: 'https://replicate.com/lucataco/moondream2' })
    expect(popular[1]?.summary).toBe('s'.repeat(240))
    expect(popular.some(item => item.id === 'user/m30')).toBe(false)
    expect(() => parse('<span>Popular models</span><a href="/collections/official"></a><span>Featured models</span>')).toThrow('Invalid Replicate popular models')
    expect(() => parse('<span>Popular models</span><a href="/openai/gpt-image-2"></a>')).toThrow('Invalid Replicate popular models')
    expect(() => parse('<span>Featured models</span>')).toThrow('Invalid Replicate popular models')
    expect(route('Replicate', 'F4')?.url).toBe('https://replicate.com/explore')
    expect(route('Replicate', 'F2')).toBeUndefined()
    for (const item of publicRoutes) expect(item.url).not.toContain('rsshub.app')
  })
})

describe('c15 input readers', () => {
  it('selects one Nowcoder author and drops another author, a private row, and a blank title', async () => {
    const adapter = inputSources.get('牛客')
    if (!adapter?.readFixed) throw new Error('Missing Nowcoder adapter')
    const selected = adapter.resolve('942524012', 'F5')
    expect(selected?.href).toBe('https://gw-c.nowcoder.com/api/sparta/user/content/my-content?pageNo=1&userId=942524012')
    expect(adapter.resolve(' 942524012 ', 'F5')?.searchParams.get('userId')).toBe('942524012')
    expect(adapter.resolve('https://www.nowcoder.com/users/942524012/', 'F5')?.searchParams.get('userId')).toBe('942524012')
    expect(adapter.resolve('12345', 'F5')?.searchParams.get('userId')).toBe('12345')
    expect(adapter.resolve('1234', 'F5')).toBeUndefined()
    expect(adapter.resolve('9'.repeat(19), 'F5')).toBeUndefined()
    expect(adapter.resolve('https://www.nowcoder.com/users/942524012?tab=1', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://www.nowcoder.com/users/942524012#tab', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://user@www.nowcoder.com/users/942524012', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://:pw@www.nowcoder.com/users/942524012', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://www.nowcoder.com:8443/users/942524012', 'F5')).toBeUndefined()
    expect(adapter.resolve('http://www.nowcoder.com/users/942524012', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://nowcoder.com/users/942524012', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://www.nowcoder.com/users/942524012/posts', 'F5')).toBeUndefined()
    expect(adapter.resolve('not a url', 'F5')).toBeUndefined()
    expect(adapter.resolve('../942524012', 'F5')).toBeUndefined()
    expect(adapter.resolve('942524012', 'F1')).toBeUndefined()
    const body = {
      success: true,
      code: 0,
      data: { records: [
        { contentType: 250, contentId: '947171892287336448', contentData: { id: '947171892287336448', authorId: '942524012', title: ' 双非和解 ', createTime: 1793695377000, beMyOnly: false } },
        { contentType: 250, contentId: '3', contentData: { id: '3', authorId: '8', title: '别人的帖子', createTime: 1793695377000 } },
        { contentType: 250, contentId: '4', contentData: { id: '4', authorId: '942524012', title: '仅自己', beMyOnly: true } },
        { contentType: 74, momentData: { uuid: 'D4F2B5592E084BE6B17784ECAE9F377F', userId: 942524012, title: ' ', content: ' 我妈妈因为担心我0 offer住院了 ', createdAt: 1782054155000 } },
        { contentType: 74, momentData: { uuid: 'not-a-uuid', userId: 942524012, title: '坏动态' } },
        { contentType: 250, contentData: { id: 12345, authorId: 942524012, title: 12 } },
        { contentType: 250, contentId: 56, contentData: { id: 55, authorId: '942524012', title: '错号', createTime: '1793695377000' } },
        { contentType: 250, contentId: 71, contentData: { id: 71, authorId: '942524012', title: '文本时间', createTime: '1793695377000' } },
        { contentType: 250, contentId: 66, contentData: { id: 66, authorId: '942524012', title: '小数', createTime: 1.5 } },
        { contentType: 250, contentId: 67, contentData: { id: 67, authorId: '942524012', title: '过小', createTime: 1 } },
        { contentType: 250, contentId: 68, contentData: { id: 68, authorId: '942524012', title: '过大', createTime: 20_000_000_000_000 } },
        { contentType: 250, contentId: 69, contentData: { id: 69, authorId: '942524012', title: '匿名', isAnonymousFlag: true } },
        { contentType: 250, contentData: { id: 0, authorId: '942524012', title: '零' } },
        { contentType: 250, contentData: { id: 1.5, authorId: '942524012', title: '浮点' } },
        { contentType: 250, contentId: 70, contentData: { id: 70, authorId: '942524012', title: '无时间' } },
        { contentType: 74, momentData: { uuid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', userId: '942524012', title: '', content: '动'.repeat(161), beMyOnly: false } },
        { contentType: 74, momentData: { uuid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', userId: 942524012, isAnonymousFlag: true, title: '匿名动态' } },
        { contentType: 74, momentData: { uuid: 'cccccccccccccccccccccccccccccccc', userId: 942524012, beMyOnly: true, title: '私密动态' } },
        { contentType: 74, momentData: { uuid: 'dddddddddddddddddddddddddddddddd', userId: 942524012 } },
        { contentType: 99, momentData: { uuid: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', userId: 942524012, title: '其他' } },
        { contentType: 250, contentId: '947171892287336448', contentData: { id: '947171892287336448', authorId: '942524012', title: '重复帖' } },
        null,
      ] },
    }
    const fetch = async () => Response.json(body)
    expect(await adapter.readFixed(selected!, fetch)).toEqual([
      { id: '947171892287336448', title: '双非和解', url: 'https://www.nowcoder.com/discuss/947171892287336448', publishedAt: '2026-11-03T08:42:57.000Z' },
      { id: 'd4f2b5592e084be6b17784ecae9f377f', title: '我妈妈因为担心我0 offer住院了', url: 'https://www.nowcoder.com/feed/main/detail/d4f2b5592e084be6b17784ecae9f377f', publishedAt: '2026-06-21T15:02:35.000Z' },
      { id: '71', title: '文本时间', url: 'https://www.nowcoder.com/discuss/71' },
      { id: '66', title: '小数', url: 'https://www.nowcoder.com/discuss/66' },
      { id: '67', title: '过小', url: 'https://www.nowcoder.com/discuss/67' },
      { id: '68', title: '过大', url: 'https://www.nowcoder.com/discuss/68' },
      { id: '70', title: '无时间', url: 'https://www.nowcoder.com/discuss/70' },
      { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: '动'.repeat(160), url: 'https://www.nowcoder.com/feed/main/detail/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    ])
    const many = Array.from({ length: 31 }, (_, index) => ({
      contentType: 250, contentId: String(2000 + index),
      contentData: { id: String(2000 + index), authorId: '942524012', title: `第${index}` },
    }))
    const limited = await adapter.readFixed(selected!, async () => Response.json({ success: true, code: 0, data: { records: many } }))
    expect(limited).toHaveLength(30)
    expect(limited.some(item => item.id === '2030')).toBe(false)
    await expect(adapter.readFixed(selected!, async () => Response.json({ success: false, code: 999, data: null }))).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(selected!, async () => Response.json({ success: true, code: 1, data: { records: [] } }))).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(selected!, async () => Response.json({ success: true, code: 0 }))).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(selected!, async () => Response.json({ success: true, code: 0, data: { records: {} } }))).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(selected!, async () => Response.json(null))).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(selected!, async () => Response.json([]))).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(selected!, async () => new Response('nope', { status: 200, headers: { 'content-type': 'application/json' } }))).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(selected!, async () => new Response('no', { status: 401 }))).rejects.toThrow('Invalid Nowcoder author returned HTTP 401')
    const refused = async () => { throw new Error('called') }
    await expect(adapter.readFixed(new URL('https://gw-c.nowcoder.com/api/other?pageNo=1&userId=942524012'), refused)).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(new URL('https://gw-c.nowcoder.com/api/sparta/user/content/my-content?pageNo=2&userId=942524012'), refused)).rejects.toThrow('Invalid Nowcoder author')
    await expect(adapter.readFixed(new URL('https://gw-c.nowcoder.com/api/sparta/user/content/my-content?pageNo=1'), refused)).rejects.toThrow('Invalid Nowcoder author')
    const original = JSON.parse
    JSON.parse = () => { throw new TypeError('boom') }
    try {
      await expect(adapter.readFixed(selected!, async () => new Response('{}', { status: 200 }))).rejects.toThrow(TypeError)
    } finally {
      JSON.parse = original
    }
  })
})
