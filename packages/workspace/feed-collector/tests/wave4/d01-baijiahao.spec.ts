/** Public Baijiahao article search. */
import { describe, expect, it } from 'vitest'
import { baijiahaoSearchRoutes } from '../../src/platform-batches/wave4/d01-baijiahao.ts'

describe('Baijiahao search', () => {
  it('submits a publisher-scoped query and returns canonical article matches', () => {
    const route = baijiahaoSearchRoutes[0]
    if (!route) throw new Error('Missing Baijiahao search')
    const url = route.resolve('科技 & 旅游')
    expect(url.origin).toBe('https://m.baidu.com')
    expect(url.searchParams.get('word')).toBe('site:baijiahao.baidu.com 科技 & 旅游')
    expect(url.searchParams.get('wd')).toBe('site:baijiahao.baidu.com 科技 & 旅游')
    const post = '<article rl-link-data-url="https://baijiahao.baidu.com/s?id=1852980273718653775&amp;tracking=1"><h3>今日<em>科技</em></h3><p data-module="abstract">文章摘要</p></article>'
    expect(route.parse('<div id="results">' + post.repeat(2)
      + '<article rl-link-data-url="https://baijiahao.baidu.com/s?id=123&amp;id=456"><h3>两个文章 ID</h3></article>'
      + '<article rl-link-data-url="https://unrelated.test/s?id=1852980273718653775"><h3>外部网站</h3></article></div>'))
      .toEqual([{ id: '1852980273718653775', title: '今日科技', url: 'https://baijiahao.baidu.com/s?id=1852980273718653775', summary: '文章摘要' }])
    expect(() => route.parse('<a href="https://wappass.baidu.com/static/captcha/tuxing_v2.html">Found</a>'))
      .toThrow('Baidu did not return a search results page')
  })
})
