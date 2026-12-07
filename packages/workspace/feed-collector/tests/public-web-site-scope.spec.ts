import { brandString } from '@moonweaveai/cantilune-brand'
import type { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import type { WebRuntime } from '@moonweaveai/cantilune-web'
import { expect, it, vi } from 'vitest'
import { feedCatalog } from '../src/catalog.ts'
import { PublicWebSearch } from '../src/public-web-search.ts'
import { publicWebScope, publicWebSite } from '../src/public-web-sites.ts'
import type { FeedSourceId } from '../src/types.ts'

it.each([
  ['Tistory', 'notice.tistory.com', 'notice.tistory.com.example.com'],
  ['Hatena Blog', 'staff.hatenablog.com', 'blog.hatena.ne.jp'],
  ['5ch', 'asahi.5ch.io', '5ch.io'],
  ['Notion公开主页', 'notionhq.notion.site', 'www.notion.so'],
])('accepts only the selected public site for %s', (name, allowed, unrelated) => {
  expect(feedCatalog.some(source => source.name === name)).toBe(true)
  expect(publicWebScope(name)).toBe('site')
  expect(publicWebSite(name, undefined)).toBeUndefined()
  expect(publicWebSite(name, `https://${allowed}`)?.url.origin).toBe(`https://${allowed}`)
  for (const resource of [
    `https://${unrelated}`, `https://${allowed}/private`, `https://${allowed}/?invite=secret`,
    `https://${allowed}/#secret`, `https://person:secret@${allowed}`, `http://${allowed}`,
  ]) expect(publicWebSite(name, resource)).toBeUndefined()
})

it('checks the indexed subsection and the fetched page before returning article text', async () => {
  const section = '澎湃湃客'
  const row = feedCatalog.find(source => source.name === section)!
  const source = brandString<FeedSourceId>(row.id)
  const url = 'https://www.thepaper.cn/newsDetail_forward_29934221'
  const correctTitle = '校园数据_澎湃号·湃客_澎湃新闻-The Paper'
  let fetchedTitle = '校园数据_澎湃号·媒体_澎湃新闻-The Paper'
  const text = '校园数据展示了不同学生组织如何合作改善学习环境。'.repeat(25)
  const fetch = vi.fn<HttpFetchProvider['fetch']>(async () => ({
    url, statusCode: 200, truncated: false,
    body: { kind: 'html', content: `<head><title>${fetchedTitle}</title><link rel="canonical" href="${url}"></head><body><article><p>${text}</p></article></body>` },
  }))
  const search = vi.fn<WebRuntime['search']>(async () => ({
    sources: [
      { url: 'https://www.thepaper.cn/newsDetail_forward_99999999', title: fetchedTitle, snippet: '普通新闻数据。' },
      { url: 'https://www.thepaper.cn/channel_36079', title: correctTitle, snippet: '栏目数据。' },
      { url: 'https://m.thepaper.cn/newsDetail_forward_29934221', title: correctTitle, snippet: '手机站数据。' },
      { url, title: correctTitle, snippet: '公开索引数据。' },
    ], truncated: false,
  }))
  const web = new PublicWebSearch({ fetch }, { maxBytes: 16_384, maxItems: 10, timeoutMs: 2_000 }, ['yahoo'])
  const signal = new AbortController().signal
  const result = await web.search({ search }, section, { source, query: '数据', mode: 'web' }, signal)
  expect(search).toHaveBeenCalledWith({
    query: 'site:www.thepaper.cn "澎湃号·湃客" 数据', queryOnly: true, maxResults: 10, engines: ['yahoo'],
  }, expect.any(AbortSignal), { provider: 'searxng' })
  expect(result).toMatchObject({ status: 'ok', mode: 'web', items: [{ origin: 'web', item: { url } }] })
  if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing subsection hit')
  const { ref } = result.items[0]
  await expect(web.read(ref, signal, source, true, body => body)).resolves.toMatchObject({
    status: 'ok', content: { origin: 'web-index', text: '公开索引数据。' },
  })
  fetchedTitle = correctTitle
  await expect(web.read(ref, signal, source, true, body => body)).resolves.toMatchObject({
    status: 'ok', content: { origin: 'public-article', text },
  })
})
