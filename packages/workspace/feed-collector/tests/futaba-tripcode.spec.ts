/** Futaba publishes optional tripcodes beside each post's display name. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'

const site = 'https://cgi.2chan.net/m/'
const board = site + 'futaba.htm'
const selection = site + '?trip=◆LabCode.2A'
const firstPost = site + 'res/104.htm'
const replyPost = firstPost + '#delcheck116'
const secondPost = site + 'res/98.htm'
const byline = (mark: string, time: string, id: number) => `
  <span id="delcheck${id}"></span><span class="cnm">Example ${mark}</span>
  <span class="cnw">26/11/06(金)${time} ID:temporary</span><span class="cno">No.${id}</span>`
const opening = (id: number, header: string, body: string) => `<div class="thre" data-res="${id}">${header}
  <a href="res/${id}.htm" class="hsbn">返信</a><blockquote>${body}</blockquote>`
const reply = (header: string, body: string) => `<table><tr><td class="rtd">${header}<blockquote>${body}</blockquote></td></tr></table>`
const page = (body: string, canonical = board) => `
  <link rel="canonical" href="${canonical}"><form action="/m/futaba.php?guid=on" id="searchfm"></form>
  <form action="/m/futaba.php?guid=on" id="fm"><input type="text" name="name"></form>${body}`
const response = (url: string, content: string) =>
  ({ url, statusCode: 200, truncated: false, body: { kind: 'html' as const, content } })

it('retains only the exact opted-in tripcode across board pages and keeps a reply independently readable', async () => {
  const first = page(opening(104, byline('◆LabCode.2A', '12:30:00', 104), 'Opening proof') +
    reply(byline('◆LabCode.2A', '14:31:12', 116), 'Distinct signed reply') +
    reply(byline('◇LabCode.2A', '15:31:12', 118), 'Spoofed display name') +
    reply(byline('◆LabCode.2w', '16:31:12', 124), 'Different author') +
    '</div><a href="1.htm" accesskey="1">1</a>')
  const second = page(opening(98, byline('◆LabCode.2A', '11:30:00', 98), 'Older signed post') +
    '</div><a href="/m/futaba.htm" accesskey="0">0</a>')
  const pinned = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
    if (url === board) return response(url, first)
    expect(url).toBe(site + '1.htm')
    return response(url, second)
  })
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'readInput', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === '2chan Futaba')!
    await expect(feeds.readInput(source.id, 'F5', selection)).resolves.toMatchObject({
      status: 'ok', items: [{ id: replyPost, url: replyPost }, { id: firstPost }, { id: secondPost }],
    })
    const result = await feeds.search({ mode: 'collected', source: source.id, flow: 'F5', query: 'Distinct signed reply' })
    expect(result).toMatchObject({ status: 'ok', items: [{ item: { id: replyPost } }] })
    if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing retained Futaba reply')
    await expect(feeds.readItem(result.items[0].ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'full', text: 'Distinct signed reply' },
    })
    await expect(feeds.readInput(source.id, 'F5', site + '?trip=temporary')).resolves.toMatchObject({ status: 'failed' })
    await expect(feeds.readInput(source.id, 'F5', selection.replace('2chan.net', '2chan.net.evil.test')))
      .resolves.toMatchObject({ status: 'failed' })
    expect(pinned).toHaveBeenCalledTimes(2)
    pinned.mockResolvedValueOnce(response(board, page(first, 'https://cgi.2chan.net/f/futaba.htm')))
    await expect(feeds.readInput(source.id, 'F5', selection)).resolves.toMatchObject({ status: 'failed' })
  } finally {
    pinned.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
