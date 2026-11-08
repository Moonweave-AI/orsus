/** Native article identity and body completeness for the e06 public readers. */
import { describe, expect, it } from 'vitest'
import { wave5E06DetailRoutes, wave5E06SearchRoutes } from '../../src/platform-batches/wave5/e06.ts'

function detail(name: string) {
  const route = wave5E06DetailRoutes.find(route => route.sourceName === name)
  if (!route) throw new Error('Missing detail reader')
  return route
}

describe('e06 article identity', () => {
  it('requires the actual Naver publisher and article identity and preserves the whole body', () => {
    const item = { id: '052:0002429588', title: 'News' }
    const content = '<p>' + 'Body paragraph. '.repeat(400) + '</p>'
    const html = '<meta property="og:url" content="https://n.news.naver.com/article/052/0002429588"><article id="dic_area">' + content + '</article><aside>Unrelated news</aside>'
    expect(detail('Naver News').parse(html, item)).toEqual({ text: content, format: 'html' })
    expect(detail('Naver News').parse(html.replace('/052/', '/001/'), item)).toBeUndefined()
    expect(detail('Naver News').parse('<div id="dic_area">Unrelated article 0002429588</div>', item)).toBeUndefined()
  })

  it('reads LINE article content without browser notices or recommended paragraphs', () => {
    const item = { id: 'Ab12Cd', title: 'News' }
    const content = '<p>Actual article.</p><p>Second paragraph.</p>'
    const html = '<link rel="canonical" href="https://today.line.me/tw/v3/article/Ab12Cd"><p>Browser notice</p><article class="entityBodyModule">' + content + '</article><p>Related story</p>'
    expect(detail('LINE TODAY').parse(html, item)).toEqual({ text: content, format: 'html' })
    expect(detail('LINE TODAY').parse(html.replace('article/Ab12Cd', 'article/OtherID'), item)).toBeUndefined()
  })

  it('rejects Hatena summaries for another retained page and mismatched Mixcloud keys', () => {
    const item = { id: 'example.com/post', title: 'Bookmark', url: 'https://example.com/post' }
    const html = '<meta property="og:description" content="Other bookmark"><link rel="canonical" href="https://b.hatena.ne.jp/entry/s/example.com/other">example.com'
    expect(detail('Hatena Bookmark').parse(html, item)).toBeUndefined()
    const search = wave5E06SearchRoutes.find(route => route.sourceName === 'Mixcloud')!
    expect(() => search.parse(JSON.stringify({ data: [{ key: '/owner/mix/', name: 'Mix', url: 'https://www.mixcloud.com/other/mix/' }] }))).toThrow('Invalid Mixcloud search')
  })
})
