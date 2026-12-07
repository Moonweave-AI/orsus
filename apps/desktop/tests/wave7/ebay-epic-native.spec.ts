/** eBay native saved items require the signed-in Watchlist document and exact listing identities. */
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { ebayWatchlistFeed } from '../../src/feed-sources/wave7/ebay-epic-native.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.ebay.com'
const target = `${origin}/mye/myebay/watchlist?custom_list_id=WATCH_LIST&filter=listing_status:ACTIVE&page=1`
const profile = '<a class="m-top-nav__username" href="https://www.ebay.com/usr/buyer-name">Buyer name</a>'
const token = '<input type="hidden" name="MyEbayNode_AjaxHandler_watchlist_remove_and_get_entries_POSTToken" value="not-read">'
const card = (id: string, host = origin) => `<div class="m-item-3-col"><div class="m-item-3-col__column--details">
  <h3 data-testid="title"><a href="${host}/itm/${id}?tracking=unused">Saved camera<span class="clipped">Open in new tab</span></a></h3>
  </div><div data-testid="price"><span class="BOLD">US $25.00</span></div><div data-testid="logistics-cost">Free shipping</div></div>`

function local() {
  const command = ebayWatchlistFeed.commands.F6
  if (command?.driver !== 'local') throw new Error('Missing eBay Watchlist reader')
  return command
}

async function run<T>(html: string, task: (page: ReturnType<typeof feedPageFixture>) => Promise<T>, state = 'SIGNED-IN', url = target) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' })
  dom.window.eval(`globalThis.GH = {__private:{identity:{SIGNIN_ENUM:${JSON.stringify(state)},userId:'account-42'}}}`)
  const page = feedPageFixture({
    goto: async (destination: string) => { expect(destination).toBe(target) },
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
      dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  try { return await task(page) } finally { dom.window.close() }
}

it('reads only active native Watchlist rows using normal sign-in, preserving numeric item identity', async () => {
  const command = local()
  const html = `${profile}${token}<main>${card('123456789012')}<a href="/itm/999999999999">Unrelated recommendation</a></main>`
  await expect(run(html, page => command.read({ page, args: {}, fetch }))).resolves.toEqual([
    { id: '123456789012', title: 'Saved camera', url: origin + '/itm/123456789012',
      summary: 'eBay US · Active Watchlist · native first page · US $25.00 · Free shipping' },
  ])
  expect(command.authentication).toBe('required')
  expect(command.authCookies).toBeUndefined()
  expect(command.authPage?.url).toBe(target)
})

it('rejects recognized guests, account changes, substituted lists, rosters and challenge documents', async () => {
  const command = local()
  const html = `${profile}${token}<main>${card('123456789012')}</main>`
  await expect(run(html, page => command.read({ page, args: {}, fetch }), 'RECOGNIZED')).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(run(html, page => command.read({ page, args: {}, fetch, actor: 'another-actor' }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(run(html, page => command.read({ page, args: {}, fetch }), 'SIGNED-IN', target.replace('WATCH_LIST', 'OTHER_LIST')))
    .rejects.toThrow('another saved list')
  for (const body of [
    `${profile}${token}<main><a href="/usr/seller">Saved seller</a></main>`,
    `${profile}<main>${card('123456789012')}</main>`,
    `${profile}${token}<main>${card('123456789012', 'https://other.example')}</main>`,
    `${profile}${token}<main>${card('123456789012')}${card('123456789012')}</main>`,
  ]) await expect(run(body, page => command.read({ page, args: {}, fetch }))).rejects.toThrow()
  await expect(run('<title>Security Measure | eBay</title>', page => command.read({ page, args: {}, fetch }),
    'SIGNED-IN', origin + '/splashui/challenge')).rejects.toThrow('native Watchlist')
  await expect(run('', page => command.authPage!.verifyActor(page), 'SIGNED-OUT', 'https://signin.ebay.com/')).resolves.toBeNull()
})

it('collects through the ordinary Desktop account without an eBay developer application and retains the same item', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Ebay')!
  const command = source.commands.F6!
  expect(command).toBe(ebayWatchlistFeed.commands.F6)
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController', signal, uplink: async function* () {},
  }
  const html = `${profile}${token}<main>${card('123456789012')}</main>`
  try {
    await run(html, async (page) => {
      const read = vi.fn<DesktopFeedProvider['read']>(async (selected, flow, input, cancellation, key) => {
        expect([selected, flow, input]).toEqual([source.id, 'F6', undefined])
        if (!key) throw new Error('Expected the signed-in browser account fence')
        const items = await runFeedCommand(source, command, page, 40, 4096, input,
          { signal: cancellation ?? signal, timeoutMs: 5000, accountKey: key })
        return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
      })
      ctx.provide('desktopFeedProvider', {
        catalog: () => [{ id: source.id, flows: ['F6'], autoFlows: ['F6'], loginFlows: ['F6'],
          canConnect: true, nativeDetail: false, nativeSearch: false }],
        accountKey: async () => feedPageActorKey(source.id, command.authPage!, page),
        read, search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
      })
      const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
      const result = await host.read(source.id, 'F6')
      expect(result).toMatchObject({ status: 'ok', items: [{ id: '123456789012', title: 'Saved camera' }] })
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected a retained Watchlist reference')
      expect(read).toHaveBeenCalledTimes(1)
      expect(await host.search({ mode: 'collected', query: 'Saved camera', source: source.id }))
        .toMatchObject({ status: 'ok', items: [{ ref: result.items[0].ref, item: { id: '123456789012' } }] })
      expect(await host.readItem(result.items[0].ref)).toMatchObject({ status: 'ok', hit: { item: { id: '123456789012' } },
        content: { kind: 'summary', text: 'eBay US · Active Watchlist · native first page · US $25.00 · Free shipping' } })
    })
  } finally { await peer.dispose(); await ctx.fiber.dispose() }
})

it('reuses the merged native listing description reader for the exact Watchlist item ID', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Ebay')!
  const saved = await run(`${profile}${token}<main>${card('123456789012')}</main>`,
    page => local().read({ page, args: {}, fetch }))
  expect(saved).toMatchObject([{ id: '123456789012' }])
  const detail = source.detail?.command
  if (!detail) throw new Error('Missing native eBay listing detail')
  const frame = 'https://itm.ebaydesc.com/itmdesc/123456789012?domain=ebay.com'
  let dom: JSDOM | undefined
  const page = feedPageFixture({
    goto: async (url: string) => {
      dom?.window.close()
      expect([origin + '/itm/123456789012', frame]).toContain(url)
      dom = new JSDOM(url === frame ? '<div data-testid="x-item-description-child">Seller-written condition and dimensions.</div>'
        : `<h1>Saved camera</h1><iframe src="${frame}"></iframe>`, { url, runScripts: 'outside-only' })
    },
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
      dom?.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  try {
    await expect(runFeedCommand(source, detail, page, 40, 4096, '123456789012'))
      .resolves.toEqual([{ id: '123456789012', title: 'Saved camera', url: origin + '/itm/123456789012',
        content: { text: 'Seller-written condition and dimensions.', format: 'text' } }])
  } finally { dom?.window.close() }
})
