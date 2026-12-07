/** Native current-user verification and selected-seller membership gate publication collection. */
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { loadOpenCliCommand, openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageActorKey, FeedAuthRequiredError, FeedUnavailableError } from '../src/feed-descriptor.ts'
import { xianyuFollowActor, xianyuFollowedSellerPublications } from '../src/feed-sources/wave7/xianyu-followed-seller.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const seller = '2202457090693'
const item = { itemId: '795847015648', title: 'Native seller publication' }
const api = 'https://h5api.m.goofish.com/h5/mtop.idle.web.xyh.item.list/1.0/'

interface BrowserOptions {
  cookieActor?: string
  nativeActor?: string
  status?: number
  self?: boolean
  expired?: boolean
  requestSeller?: string
  switchAfterItems?: boolean
  empty?: boolean
}

function browser(options: BrowserOptions = {}) {
  let dom: JSDOM | undefined
  let activeActor = options.nativeActor ?? '42042'
  const requests: { api: string; data: Record<string, unknown> }[] = []
  const goto = vi.fn(async (url: string) => {
    dom?.window.close()
    dom = new JSDOM('', { url, runScripts: 'outside-only' })
    dom.window.document.cookie = `unb=${options.cookieActor ?? activeActor}; Path=/`
    Reflect.set(dom.window, 'lib', { mtop: { request: async (request: { api: string; data: Record<string, unknown> }) => {
      requests.push(request)
      if (options.expired) throw { ret: ['FAIL_SYS_SESSION_EXPIRED::session expired'] }
      if (request.api === 'mtop.idle.user.simple') return { ret: ['SUCCESS'], data: { userNumId: activeActor, nick: 'Current account' } }
      expect(request).toMatchObject({ api: 'mtop.idle.web.user.page.head', data: { self: false, userId: seller } })
      return { ret: ['SUCCESS'], data: { baseInfo: { self: options.self ?? false }, module: { social: { followStatus: options.status ?? 2 } } } }
    } } })
  })
  const page = feedPageFixture({ goto, wait: async () => {},
    evaluate: async (script: string | ((...args: never[]) => unknown), ...args: unknown[]) =>
      dom?.window.eval(buildEvaluateExpression(script, args)),
    startNetworkCapture: async () => true,
    readNetworkCapture: async () => {
      if (options.switchAfterItems) {
        activeActor = '999'
        if (dom) dom.window.document.cookie = 'unb=999; Path=/'
      }
      return [{ url: api, captureComplete: true, responseStatus: 200,
        requestBodyPreview: new URLSearchParams({
          data: JSON.stringify({ userId: options.requestSeller ?? seller, pageNumber: 1, pageSize: 20 }),
        }).toString(),
        responsePreview: JSON.stringify({ ret: ['SUCCESS'], data: { nextPage: false, cardList: options.empty ? [] : [{ cardData: item }] } }) }]
    },
  })
  return { page, goto, requests, close: () => dom?.window.close() }
}

it('uses the native server userNumId and rejects a stale or different cookie account', async () => {
  const current = browser()
  const stale = browser({ cookieActor: '999' })
  const expired = browser({ expired: true })
  try {
    for (const entry of [current, stale, expired]) await entry.goto(xianyuFollowActor.url)
    await expect(xianyuFollowActor.verifyActor(current.page)).resolves.toBe('42042')
    await expect(xianyuFollowActor.verifyActor(stale.page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(xianyuFollowActor.verifyActor(expired.page)).resolves.toBeNull()
  } finally { current.close(); stale.close(); expired.close() }
})

it('runs the registered command, then searches and reads the same retained native publication', async () => {
  const current = browser()
  const source = openCliFeedDescriptors.find(value => value.sourceName === '闲鱼')!
  const command = xianyuFollowedSellerPublications
  try {
    expect(source.commands.F2).toBe(command)
    await expect(loadOpenCliCommand(command)).resolves.toMatchObject({ access: 'read', browser: true })
    await current.goto(command.authPage.url)
    const key = await feedPageActorKey(source.id, command.authPage, current.page)
    if (!key) throw new Error('Expected native account identity')
    const items = await runFeedCommand(source, command, current.page, 20, 4096, seller,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: key })
    expect(items).toEqual([{ id: item.itemId, title: item.title, url: `https://www.goofish.com/item?id=${item.itemId}`,
      summary: `闲鱼 · 已关注卖家 ${seller} · 在售商品` }])
    const collection = new FeedCollection(4096)
    const retained = collection.retain(source.id, 'F2', seller, { status: 'ok', fetchedAt: '2026-11-07T00:00:00.000Z', items: [...items] }, key)
    const ref = retained.items[0]!.ref!
    const visible = collection.snapshots()
    const search = collection.search({ mode: 'collected', source: source.id, query: 'Native seller' }, visible)
    const detail = collection.readItem(ref, visible)
    expect(search).toMatchObject({ status: 'ok', items: [{ ref, item: { id: item.itemId } }] })
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: item.itemId } } })
    expect({ items: items.map(value => ({ id: value.id, title: value.title, summary: value.summary })),
      search: search.status, read: detail.status, content: detail.status === 'ok' ? detail.content : undefined }).toMatchSnapshot()
  } finally { current.close() }
})

it.each([{ status: 1 }, { status: 0 }, { self: true }])('does not read products unless native membership is followed: %j', async (options) => {
  const current = browser(options)
  try {
    await expect(xianyuFollowedSellerPublications.read({ page: current.page, args: { user: seller }, actor: '42042', fetch }))
      .rejects.toBeInstanceOf(FeedUnavailableError)
  } finally { current.close() }
})

it('accepts the provider mutual-follow status without inventing a local subscription', async () => {
  const current = browser({ status: 3 })
  try {
    await expect(xianyuFollowedSellerPublications.read({ page: current.page, args: { user: seller }, actor: '42042', fetch })).resolves.toHaveLength(1)
  } finally { current.close() }
})

it.each([{ requestSeller: '999' }, { empty: true }])('does not count foreign or empty seller publications as success: %j', async (options) => {
  const current = browser(options)
  try {
    await expect(xianyuFollowedSellerPublications.read({ page: current.page, args: { user: seller }, actor: '42042', fetch })).rejects.toThrow()
  } finally { current.close() }
})

it('rejects an account change before the worker can retain the publication', async () => {
  const current = browser({ switchAfterItems: true })
  const source = openCliFeedDescriptors.find(value => value.sourceName === '闲鱼')!
  const command = xianyuFollowedSellerPublications
  try {
    await current.goto(command.authPage.url)
    const key = await feedPageActorKey(source.id, command.authPage, current.page)
    if (!key) throw new Error('Expected native actor')
    await expect(runFeedCommand(source, command, current.page, 20, 4096, seller,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: key })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { current.close() }
})

it('keeps the normal browser actor and exact product through Host collection, retained search and summary read', async () => {
  const current = browser()
  const source = openCliFeedDescriptors.find(value => value.sourceName === '闲鱼')!
  const command = xianyuFollowedSellerPublications
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
    service: 'feedController', signal, uplink: async function* () {} }
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F2'], inputFlows: { F2: 'account' }, autoFlows: ['F2'], loginFlows: ['F2'],
      canConnect: true, nativeDetail: false, nativeSearch: false }],
    accountKey: async () => {
      await current.goto(command.authPage.url)
      return feedPageActorKey(source.id, command.authPage, current.page)
    },
    read: async (_source, flow, input, cancellation, key) => {
      expect(flow).toBe('F2')
      if (!key) throw new Error('Expected native browser actor')
      const items = await runFeedCommand(source, command, current.page, 20, 4096, input,
        { signal: cancellation ?? signal, timeoutMs: 5000, accountKey: key })
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
    },
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  } satisfies DesktopFeedProvider)
  try {
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await host.readInput(source.id, 'F2', seller)
    expect(result).toMatchObject({ status: 'ok', items: [{ id: item.itemId }] })
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained followed-seller item')
    const ref = result.items[0].ref
    const search = await host.search({ mode: 'collected', query: 'Native seller', source: source.id, flow: 'F2' })
    const detail = await host.readItem(ref)
    expect(search).toMatchObject({ status: 'ok', items: [{ ref, item: { id: item.itemId } }] })
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: item.itemId } }, content: { kind: 'summary' } })
    expect({ id: result.items[0].id, summary: result.items[0].summary, search: search.status, read: detail.status,
      content: detail.status === 'ok' ? detail.content : undefined }).toMatchSnapshot()
  } finally { current.close(); await peer.dispose(); await ctx.fiber.dispose() }
})
