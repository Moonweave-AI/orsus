/** CCTV-13 popular programmes preserve the exact channel, card order and programme page. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { cctv13PopularProgramDetails, cctv13PopularPrograms } from '../../src/platform-batches/wave4/d11-cctv.ts'

const origin = 'https://tv.cctv.com'
const first = origin + '/lm/jdft/index.shtml'
const second = origin + '/lm/xwzbj/index.shtml'
const card = (url: string, title: string) => `<li class="swiper-slide"><div class="img"><a href="${url}"></a></div>
  <div class="txt"><a href="${url}">${title}</a></div></li>`
const channel = `<meta property="og:title" content="CCTV-13新闻频道节目官网_CCTV节目官网_央视网">
  <div class="pindao19777_ind08"><div class="title"><span class="tit_l">热门栏目</span></div>
  <div class="swiper-container"><ul class="swiper-wrapper">
    ${card(first, '焦点访谈')}${card(second, '新闻直播间')}
    <li class="swiper-slide morelm"><div class="txt"><a href="/lm/index.shtml">更多</a></div></li>
  </ul></div></div><div><a href="/lm/fzzx/index.shtml">频道导航</a></div>`

it('reads only the official 热门栏目 programme cards in their published order', () => {
  const parse = cctv13PopularPrograms.parse
  if (!parse) throw new Error('Missing CCTV-13 programme reader')
  expect(parse(channel)).toEqual([
    { id: 'jdft', title: '焦点访谈', url: first },
    { id: 'xwzbj', title: '新闻直播间', url: second },
  ])
  expect(() => parse(channel.replace('热门栏目', '最新栏目'))).toThrow('央视新闻热门栏目不可用')
  expect(() => parse(channel.replace('CCTV-13', 'CCTV-1'))).toThrow('央视新闻热门栏目不可用')
  expect(() => parse(channel.replace(first, second))).toThrow('央视新闻热门栏目条目无效')
  expect(() => parse(channel.replaceAll(first, 'https://example.test/lm/jdft/index.shtml'))).toThrow('央视新闻热门栏目条目无效')
})

const programmePage = `<title>焦点访谈_CCTV节目官网</title><meta property="og:title" content="焦点访谈_CCTV节目官网">
  <meta name="pagetype" content="2"><meta name="catalogs" content="PAGEfixtureabc123">
  <meta property="og:description" content="节目介绍"><meta name="description" content="节目介绍">`

it('opens the selected programme synopsis and refuses different programmes', () => {
  const item = { id: 'jdft', title: '焦点访谈', url: first }
  expect(cctv13PopularProgramDetails.resolve(item, 'F4')?.href).toBe(first)
  expect(cctv13PopularProgramDetails.resolve(item, 'F5')).toBeUndefined()
  expect(cctv13PopularProgramDetails.resolve({ ...item, id: 'xwzbj' }, 'F4')).toBeUndefined()
  expect(cctv13PopularProgramDetails.parse(programmePage, item)).toEqual({ text: '节目介绍', format: 'text' })
  expect(cctv13PopularProgramDetails.parse(programmePage.replaceAll('焦点访谈', '新闻直播间'), item)).toBeUndefined()
})


it('exposes the exact retained publisher item and native synopsis', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(channel)).mockResolvedValueOnce(new Response(programmePage))
  vi.stubGlobal('fetch', fetcher)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === '央视新闻')
    if (!source) throw new Error('Missing publisher catalog source')
    const result = await feeds.read(source.id, 'F4')
    if (result.status !== 'ok') throw new Error('Publisher board did not collect')
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: '焦点访谈' })
    const hit = search.status === 'ok' && search.items[0]
    if (!hit || !result.items.some(item => item.ref === hit.ref && item.id === hit.item.id)) throw new Error('Publisher item was not retained')
    const detail = await feeds.readItem(hit.ref)
    if (detail.status !== 'ok') throw new Error('Native synopsis unavailable')
    expect(detail.hit).toEqual(hit)
    await expect(JSON.stringify({ source: hit.source, flow: hit.flow, item: hit.item, content: detail.content }, null, 2) + '\n')
      .toMatchFileSnapshot('../expected/cctv-programme-retained.json')
    expect(fetcher.mock.calls.map(([input]) => typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))
      .toEqual(['https://tv.cctv.com/cctv13/', first])
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
