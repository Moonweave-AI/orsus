// @vitest-environment jsdom
/** InfoQ weekly browser list identity and publisher order. */
import { afterEach, expect, it, vi } from 'vitest'
import { infoqPopularFeed } from '../../src/feed-sources/wave4/d11-popular.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

afterEach(() => vi.unstubAllGlobals())

it('reads the native weekly Hot Articles page without taking surrounding content', async () => {
  const command = infoqPopularFeed.commands.F4
  if (command?.driver !== 'local' || !command.origin) throw new Error('Missing InfoQ 热点 reader')
  const origin = 'https://www.infoq.cn'
  const articles = [
    { id: 'ExampleArticle123456', url: `${origin}/article/ExampleArticle123456`, title: 'First weekly article' },
    { id: 'ExampleNews123456789', url: `${origin}/news/ExampleNews123456789`, title: 'Second weekly article' },
  ]
  const markup = `<div class="layout-section"><h3>最新</h3><a href="/article/otherlatestitem1234">Latest item</a></div>
    <div class="layout-section hot-section"><h3 class="layout-section-title">热点</h3>
    <div class="date-tab"><ul><li class="selected">7天</li><li>1个月</li></ul></div>
    <div class="article-list"><div class="list">${articles.map(article => `<div class="article-item">
      <h6><a class="com-article-title" href="${article.url}">${article.title}</a></h6></div>`).join('')}</div></div></div>`
  const page = feedPageFixture({ evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  const read = (html: string, url = command.origin!) => {
    vi.stubGlobal('document', new DOMParser().parseFromString(html, 'text/html'))
    vi.stubGlobal('location', new URL(url))
    return command.read({ page, args: {}, fetch: vi.fn() })
  }
  await expect(read(markup)).resolves.toEqual(articles.map((article, index) => ({
    ...article, summary: `热点 · 7 天 · #${index + 1}`,
  })))
  await expect(read(markup, `${origin}/hotlist?tag=month`)).rejects.toThrow('another list')
  await expect(read(markup.replace(articles[0]!.url, 'https://unrelated.example/article/ExampleArticle123456')))
    .rejects.toThrow('Invalid InfoQ 热点 article')
})
