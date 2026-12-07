/** Actual NetEase feed fields and public article identity preserve readable same-story output. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { publicRoutes } from '../../src/platform-batches/wave2/b02.ts'
import { round8NeteaseDetailRoutes } from '../../src/platform-batches/wave7/round8-netease.ts'

const id = 'LB06PJCA05345ARG'
const url = `https://www.163.com/dy/article/${id}.html`
const item = { id, url, title: 'Public story' }
const detail = round8NeteaseDetailRoutes[0]!
// The Nov7 public page identifies free content on data-docid/data-ispay and places paragraphs in post_body.
const document = `<link rel="canonical" href="${url}"><div data-docid="${id}" data-ispay="false">
  <h1>Public story</h1><div class="post_body"><p>First native paragraph.</p><h2>Article section</h2><p>Final native paragraph.</p></div>
  <aside><p>Unrelated recommendation.</p></aside></div>`

it('retains native recommendation excerpts rather than losing the readable provider text', () => {
  const parse = publicRoutes.find(route => route.sourceName === '网易新闻' && route.flow === 'F1')?.parse
  if (!parse) throw new Error('Missing native NetEase recommendation parser')
  const row = { docid: id, title: 'Public story', aheadBody: 'Longer public excerpt.', digest: 'Short excerpt.' }
  expect(parse(JSON.stringify({ code: 0, data: { items: [row] } }))).toMatchObject([{ id, summary: 'Longer public excerpt.' }])
  expect(parse(JSON.stringify({ code: 0, data: { items: [{ ...row, aheadBody: '' }] } }))).toMatchObject([{ id, summary: 'Short excerpt.' }])
  const newsId = 'LB5OH9A90001899O'
  const news = { ...row, docid: newsId, url: `https://m.163.com/news/article/${newsId}.html` }
  expect(parse(JSON.stringify({ code: 0, data: { items: [news] } }))).toMatchObject([
    { id: newsId, url: `https://www.163.com/news/article/${newsId}.html` },
  ])
})

it('reads every paragraph only for the selected, explicitly free article', () => {
  expect(detail.resolve(item, 'F4')?.href).toBe(url)
  expect(detail.parse(document, item)).toEqual({ text: 'First native paragraph.\n\nArticle section\n\nFinal native paragraph.', format: 'text' })
  expect(detail.parse(document.replaceAll(id, 'LB5OH9A90001899O'), item)).toBeUndefined()
  expect(detail.parse(document.replace('data-ispay="false"', 'data-ispay="true"'), item)).toBeUndefined()
  expect(detail.parse(document.replace('data-ispay="false"', ''), item)).toBeUndefined()
  expect(detail.parse(document.replace('class="post_body"', 'class="related_stories"'), item)).toBeUndefined()
  expect(detail.resolve({ ...item, url: `https://outside.example/dy/article/${id}.html` }, 'F4')).toBeUndefined()
  expect(detail.resolve({ ...item, url: url + '?other=1' }, 'F4')).toBeUndefined()
})

it('retains the native hot-list story through the registered full-text consumer and collected search', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const requested = input instanceof Request ? input.url : String(input)
    if (requested === url) return new Response(document)
    if (requested.startsWith('https://gw.m.163.com/nc-main/api/v1/hqc/no-repeat-hot-list?')) {
      return Response.json({ code: 0, data: { items: [{ contentId: id, title: item.title }] } })
    }
    throw new Error('Unexpected native NetEase request')
  })
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(value => value.name === '网易新闻')!
    const result = await feeds.read(source.id, 'F4')
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Missing retained story')
    const first = result.items[0]
    const ref = first.ref
    if (!ref) throw new Error('Missing retained story reference')
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: item.title })
    if (search.status !== 'ok' || !search.items[0]) throw new Error('Missing retained search hit')
    expect(search.items[0].ref).toBe(first.ref)
    const opened = await feeds.readItem(ref)
    if (opened.status !== 'ok') throw new Error('Missing retained detail')
    expect(opened.hit).toEqual(search.items[0])
    expect(opened.content.kind).toBe('full')
    await expect(JSON.stringify({ source: '网易新闻', flow: 'F4', item: opened.hit.item, content: opened.content }, null, 2) + '\n')
      .toMatchFileSnapshot('../expected/round8-netease-retained.json')
    expect(fetcher).toHaveBeenCalledTimes(2)
  } finally {
    fetcher.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
