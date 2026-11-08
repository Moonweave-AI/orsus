import { describe, expect, it } from 'vitest'
import { nativeFeedDetailRoutes, nativeFeedSearchRoutes, type NativeFeedDetailRoute, type NativeFeedSearchRoute } from '../../src/public-api.ts'
import {
  wave5E02DetailRoutes,
  wave5E02Inputs,
  wave5E02Routes,
  wave5E02SearchRoutes,
} from '../../src/platform-batches/wave5/e02.ts'
import { routes } from '../../src/routes.ts'

function searchRoute(sourceName: string): NativeFeedSearchRoute {
  const route = wave5E02SearchRoutes.find(candidate => candidate.sourceName === sourceName)
  if (!route || route.instance === true) throw new Error(`Missing ${sourceName} search`)
  return route
}

function detailRoute(sourceName: string): NativeFeedDetailRoute {
  const route = wave5E02DetailRoutes.find(candidate => candidate.sourceName === sourceName)
  if (!route || route.instance === true) throw new Error(`Missing ${sourceName} detail`)
  return route
}

describe('wave 5 batch e02', () => {
  it('registers one verified reader for each retained source and flow', () => {
    expect(wave5E02Inputs).toEqual([])
    expect(wave5E02Routes).toEqual([])
    expect(routes.find(route => route.sourceName === '华尔街见闻' && route.flow === 'F4')?.url)
      .toBe('https://api-one-wscn.awtmt.com/apiv1/content/articles/hot?period=all')
    expect(routes.find(route => route.sourceName === '财联社' && route.flow === 'F4')?.url)
      .toContain('https://www.cls.cn/v2/article/hot/list')
    expect(wave5E02SearchRoutes.map(route => [route.sourceName, route.flow])).toEqual([
      ['华尔街见闻', 'F4'],
      ['GitHub中国开发者关注', 'F4'],
    ])
    expect(wave5E02DetailRoutes.map(route => route.sourceName)).toEqual(['华尔街见闻', '财联社', 'GitHub中国开发者关注'])
    for (const route of wave5E02Routes) expect(routes).toContain(route)
    for (const route of wave5E02SearchRoutes) expect(nativeFeedSearchRoutes).toContain(route)
    for (const route of wave5E02DetailRoutes) expect(nativeFeedDetailRoutes).toContain(route)
  })

  it('resolves and parses Wall Street CN article search', () => {
    const route = searchRoute('华尔街见闻')
    const url = route.resolve(' 英伟达 ')
    expect(url.origin).toBe('https://api.wscn.net')
    expect(url.pathname).toBe('/apiv1/search/article')
    expect(url.searchParams.get('query')).toBe('英伟达')
    expect(url.searchParams.get('limit')).toBe('20')
    expect(() => route.resolve('  ')).toThrow('Invalid 华尔街见闻 search query')
    expect(route.parse(JSON.stringify({ code: 20000, data: { count: 0, items: null } }), '英伟达')).toEqual([])
    expect(route.parse(JSON.stringify({
      code: 20000,
      data: {
        count: 1,
        items: [{ id: 202, title: '<em>Nvidia</em> order', uri: 'https://www.wallstreetcn.com/articles/202?keyword=nvidia', content: 'Snippet', display_time: 1_710_000_100, is_paid: false }],
      },
    }), '英伟达')).toEqual([{
      id: '202',
      title: 'Nvidia order',
      url: 'https://wallstreetcn.com/articles/202',
      summary: 'Snippet',
      publishedAt: '2024-03-09T16:01:40.000Z',
    }])
  })

  it('reads a free Wall Street CN article and ignores a priced document', () => {
    const route = detailRoute('华尔街见闻')
    const item = { id: '303', title: 'Story', url: 'https://wallstreetcn.com/articles/303' }
    expect(route.resolve(item, 'F4')?.href).toBe('https://api.wscn.net/apiv1/content/articles/303?extract=1')
    expect(route.resolve({ id: '303', title: 'Story', url: 'https://wallstreetcn.com/livenews/303' }, 'F4')).toBeUndefined()
    expect(route.parse(JSON.stringify({ code: 20000, data: { id: 303, is_paid: false, is_priced: false, content: '<p>Full public article.</p>' } }), item)).toEqual({
      text: '<p>Full public article.</p>',
      format: 'html',
    })
    expect(route.parse(JSON.stringify({ code: 20000, data: { id: 303, is_need_pay: true, content: '<p>Locked</p>' } }), item)).toBeUndefined()
    expect(route.parse(JSON.stringify({ code: 20000, data: { id: 999, content: '<p>Other</p>' } }), item)).toBeUndefined()
  })

  it('reads a free Cailian Press article and leaves a locked article unread', () => {
    const route = detailRoute('财联社')
    const item = { id: '42', title: 'Market open', url: 'https://www.cls.cn/detail/42' }
    expect(route.resolve(item, 'F4')?.href).toBe('https://www.cls.cn/detail/42')
    expect(route.resolve({ id: '42', title: 'Market open', url: 'https://www.cls.cn/detail/42?from=share' }, 'F4')).toBeUndefined()
    const page = (detail: object) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { query: { id: '42' }, articleDetail: detail } },
    })}</script>`
    expect(route.parse(page({ id: 42, isFree: true, content: 'Line one\nLine two' }), item)).toEqual({
      text: 'Line one\nLine two',
      format: 'text',
    })
    expect(route.parse(page({ id: 42, isFree: true, content: '<p>Public article</p>' }), item)).toEqual({
      text: '<p>Public article</p>',
      format: 'html',
    })
    expect(route.parse(page({ id: 42, isFree: false, content: 'Paid body' }), item)).toBeUndefined()
    expect(route.parse(page({ id: 43, isFree: true, content: 'Other article' }), item)).toBeUndefined()
  })

  it('resolves ranked GitHub repository search and reads the matching README', () => {
    const route = searchRoute('GitHub中国开发者关注')
    const url = route.resolve('vue')
    expect(url.href).toBe('https://api.github.com/search/repositories?q=vue&sort=stars&order=desc&per_page=20')
    expect(() => route.resolve('bad\u0000query')).toThrow('Invalid GitHub中国开发者关注 search query')
    const readme = Buffer.from('Repository notes').toString('base64')
    expect(route.parse(JSON.stringify({
      total_count: 1,
      items: [{
        id: 1001,
        full_name: 'acme/demo',
        html_url: 'https://github.com/acme/demo',
        description: 'Public notes',
        updated_at: '2024-03-09T16:00:00Z',
        private: false,
      }, {
        id: 1002,
        full_name: 'acme/hidden',
        html_url: 'https://github.com/acme/hidden',
        private: true,
      }],
    }), 'vue')).toEqual([{
      id: '1001',
      title: 'acme/demo',
      url: 'https://github.com/acme/demo',
      summary: 'Public notes',
      publishedAt: '2024-03-09T16:00:00.000Z',
    }])

    const detail = detailRoute('GitHub中国开发者关注')
    const item = { id: '1001', title: 'acme/demo', url: 'https://github.com/acme/demo' }
    expect(detail.resolve(item, 'F4')?.href).toBe('https://api.github.com/repos/acme/demo/readme')
    expect(detail.resolve({ id: '1001', title: 'acme/demo', url: 'https://github.com/acme/demo/issues' }, 'F4')).toBeUndefined()
    expect(detail.parse(JSON.stringify({
      type: 'file',
      encoding: 'base64',
      path: 'README.md',
      html_url: 'https://github.com/acme/demo/blob/main/README.md',
      content: readme,
    }), item)).toEqual({ text: 'Repository notes', format: 'text' })
    expect(detail.parse(JSON.stringify({
      type: 'file',
      encoding: 'base64',
      path: 'README.md',
      html_url: 'https://github.com/other/demo/blob/main/README.md',
      content: readme,
    }), item)).toBeUndefined()
  })
})
