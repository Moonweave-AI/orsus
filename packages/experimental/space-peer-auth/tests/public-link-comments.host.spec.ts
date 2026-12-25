/** Anonymous comments on a public document link: what a visitor sees, what the Host refuses, and who removes them. */
import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import SpaceRegistry, { spacePublicDocuments } from '@moonweaveai/orsus-space'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { resolveConfig } from '../src/local-owner.ts'
import {
  HourlyLimiter, proxyList, publicDocumentPath, servePublicDocument, visitorOf, type PublicCommentLimits,
} from '../src/public-link-route.ts'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const defaults: PublicCommentLimits = {
  maxTextLength: 40, maxNameLength: 10, perLinkPerHour: 30, perAddressPerHour: 100, maxPerPage: 3, trustedProxies: [],
}

async function boot(limits: Partial<PublicCommentLimits> = {}, arrive: (incoming: IncomingMessage) => void = () => undefined) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Public')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const created = await registry.createPage({ spaceId: space.id, title: 'Plan <1>', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Body', actorId: owner })
  const links = registry[spacePublicDocuments]()
  const member = { spaceId: space.id, principalId: owner }
  const publish = (comments?: boolean) => links.publish(created.page.id, created.revision.id, undefined, member, () => undefined,
    undefined, comments)
  const merged = { ...defaults, ...limits }
  const route = { limits: merged, proxies: proxyList(merged.trustedProxies), addresses: new HourlyLimiter(), links: new HourlyLimiter() }
  const server: Server = createServer((req, res) => {
    arrive(req)
    void servePublicDocument(ctx, req, res, route)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise(resolve => server.close(resolve)))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const url = (token: string): string => `${origin}${publicDocumentPath}/${token}`
  const post = (token: string, fields: Record<string, string>, headers: Record<string, string> = {}) => fetch(url(token), {
    method: 'POST', redirect: 'manual', body: new URLSearchParams(fields).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
  })
  return { registry, links, member, pageId: created.page.id, publish, url, post, origin }
}

it('keeps a link without comments as a read-only page and refuses a post to it', async () => {
  const host = await boot()
  const { token } = await host.publish()
  const response = await fetch(host.url(token))
  expect(response.headers.get('content-security-policy')).toContain('form-action \'none\'')
  const page = await response.text()
  expect(page).not.toContain('<form')
  expect(page).toContain('<h1>Plan &lt;1&gt;</h1><p>Body</p></main>')
  expect((await host.post(token, { text: 'hi' })).status).toBe(405)
  expect((await fetch(host.url(token), { method: 'PUT' })).status).toBe(405)
})

it('takes a plain comment, shows it escaped and marked as a public visitor, and names no member', async () => {
  const host = await boot()
  const { token } = await host.publish(true)
  const sent = await host.post(token, { name: ' Eve\n<b> ', text: '<a href=x>@Ada</a>\u202E\r\nsecond' })
  expect([sent.status, sent.headers.get('location')]).toEqual([303, `${token}?sent`])
  const response = await fetch(`${host.url(token)}?sent`, { headers: { 'accept-language': 'en' } })
  expect(response.headers.get('content-security-policy')).toContain('sandbox allow-forms allow-same-origin')
  expect(response.headers.get('content-security-policy')).not.toContain('allow-scripts')
  const page = await response.text()
  expect(page).toContain('&lt;a href=x&gt;@Ada&lt;/a&gt;\nsecond')
  expect(page).toContain('<strong>Eve &lt;b&gt;</strong> (public visitor)')
  expect(page).toContain('Your comment was added.')
  expect(page).not.toContain('<a ')
  expect(page).not.toContain('<script')
  expect(page).not.toContain(host.member.principalId)
  expect(host.registry.publicComments(host.pageId)).toHaveLength(1)
})

it('refuses another site, other content types, empty and long input, and the cap of a page', async () => {
  const host = await boot()
  const { token } = await host.publish(true)
  expect((await host.post(token, { text: 'x' }, { origin: 'https://elsewhere.example' })).status).toBe(403)
  expect((await host.post(token, { text: 'x' }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
  expect((await host.post(token, { text: 'x' }, { origin: 'null' })).status).toBe(403)
  expect((await host.post(token, { text: 'x' }, { 'content-type': 'text/plain' })).status).toBe(400)
  expect((await host.post(token, { text: '   ' })).status).toBe(400)
  expect((await host.post(token, { text: 'y'.repeat(41) })).status).toBe(413)
  expect((await host.post(token, { text: 'y', name: 'n'.repeat(11) })).status).toBe(413)
  expect((await host.post(token, { text: 'y'.repeat(2000) })).status).toBe(413)
  expect((await host.post(token, { text: 'y'.repeat(4_000_000) })).status).toBe(413)
  expect((await host.post('nope', { text: 'x' })).status).toBe(404)
  for (const text of ['1', '2', '3']) expect((await host.post(token, { text }, { origin: host.origin })).status).toBe(303)
  expect((await host.post(token, { text: '4' })).status).toBe(409)
})

it('says that a page with open comments has none yet, and refuses a path outside the publication prefix', async () => {
  const host = await boot()
  const { token } = await host.publish(true)
  expect(await (await fetch(host.url(token))).text()).toContain('<p>No comments yet.</p>')
  expect((await fetch(`${host.origin}/elsewhere/${token}`)).status).toBe(404)
  const { port } = new URL(host.origin)
  const unreadable = await new Promise<number | undefined>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '//[' }, (response) => { response.resume(); resolve(response.statusCode) })
      .on('error', reject).end()
  })
  expect(unreadable).toBe(404)
  expect((await host.post(token, { name: 'Eve' })).status).toBe(400)
})

it('reads a forwarded header given as a list as one chain of addresses', async () => {
  const host = await boot({ trustedProxies: ['127.0.0.1'], perAddressPerHour: 1 }, (incoming) => {
    const sent = incoming.headers['x-forwarded-for']
    if (typeof sent === 'string' && sent.includes(';')) incoming.headers['x-forwarded-for'] = sent.split(';')
  })
  const { token } = await host.publish(true)
  const from = async (forwarded: string) => (await host.post(token, { text: 'hi' }, { 'x-forwarded-for': forwarded })).status
  expect(await from('198.51.100.1;198.51.100.2')).toBe(303)
  expect(await from('198.51.100.2')).toBe(429)
  expect(await from('198.51.100.1')).toBe(303)
})

it('refuses a long post that declares no length', async () => {
  const host = await boot()
  const { token } = await host.publish(true)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`text=${'y'.repeat(2000)}`))
      controller.close()
    },
  })
  const response = await fetch(host.url(token), {
    method: 'POST', body, duplex: 'half', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  } as RequestInit)
  expect(response.status).toBe(413)
})

it('ignores a forwarded address from a sender that is no trusted proxy', async () => {
  const host = await boot({ perAddressPerHour: 1, trustedProxies: ['10.0.0.0/8'] })
  const { token } = await host.publish(true)
  expect((await host.post(token, { text: 'one' }, { 'x-forwarded-for': '203.0.113.1' })).status).toBe(303)
  expect((await host.post(token, { text: 'two' }, { 'x-forwarded-for': '203.0.113.2' })).status).toBe(429)
})

it('limits each visitor behind a trusted proxy by their own address', async () => {
  const host = await boot({ perAddressPerHour: 1, trustedProxies: ['127.0.0.1'] })
  const { token } = await host.publish(true)
  const post = (text: string, forwarded: string) => host.post(token, { text }, { 'x-forwarded-for': forwarded })
  expect((await post('one', '203.0.113.1')).status).toBe(303)
  expect((await post('two', '203.0.113.2')).status).toBe(303)
  expect((await post('again', '198.51.100.9, 203.0.113.1')).status).toBe(429)
})

it('reads the visitor from the right, past trusted proxies only', () => {
  const proxies = proxyList(['10.0.0.0/8', 'fd00::/8', '192.0.2.7'])
  const visitor = (peer: string | undefined, forwarded?: string) => visitorOf(peer, forwarded, proxies)
  expect(visitor('10.0.0.1', '1.1.1.1, 203.0.113.5, 192.0.2.7')).toBe('203.0.113.5')
  expect(visitor('::ffff:10.0.0.1', '::ffff:203.0.113.5')).toBe('203.0.113.5')
  expect(visitor('fd00::1', '2001:DB8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64')
  expect(visitor('198.51.100.1', '203.0.113.5')).toBe('198.51.100.1')
  expect(visitor('10.0.0.1', '10.0.0.3, 10.0.0.2')).toBe('10.0.0.3')
  expect(visitor('10.0.0.1')).toBe('10.0.0.1')
  for (const forwarded of ['', 'unknown', '203.0.113.5:4000', '203.0.113.5, nonsense']) {
    expect(visitor('10.0.0.1', forwarded)).toBe('10.0.0.1')
  }
  expect(visitor('2001:db8::1')).toBe('2001:db8:0:0::/64')
  expect(visitor('2001:db8::ffff:ffff:1')).toBe('2001:db8:0:0::/64')
  expect(visitor('fe80::1%en0')).toBe('fe80:0:0:0::/64')
  expect(visitor('::1')).toBe('0:0:0:0::/64')
  expect(visitor(undefined, '203.0.113.5')).toBe('')
})

it('refuses a configuration whose trusted proxy is not an address or range', () => {
  expect(resolveConfig().publicComments.trustedProxies).toEqual([])
  expect(resolveConfig({ publicComments: { trustedProxies: ['::1', '10.0.0.0/8'] } }).publicComments.trustedProxies).toHaveLength(2)
  for (const entry of ['proxy.example', '10.0.0.0/33', '::/129', '10.0.0.0/', '10.0.0.0/8/8', 'fe80::1%en0']) {
    expect(() => resolveConfig({ publicComments: { trustedProxies: [entry] } })).toThrow('trustedProxies')
  }
})

it('counts clients without a network address against one shared limit', async () => {
  const host = await boot({ perAddressPerHour: 1 }, (incoming) => {
    Object.defineProperty(incoming.socket, 'remoteAddress', { value: undefined, configurable: true })
  })
  const { token } = await host.publish(true)
  expect((await host.post(token, { text: 'one' })).status).toBe(303)
  expect((await host.post(token, { text: 'two' })).status).toBe(429)
})

it('forgets the oldest address once it remembers too many, so memory stays bounded', () => {
  const limiter = new HourlyLimiter()
  for (let index = 0; index <= 10_000; index += 1) expect(limiter.take(`key-${index}`, 1)).toBe(true)
  expect(limiter.take('key-10000', 1)).toBe(false)
  expect(limiter.take('key-0', 1)).toBe(true)
})

it.each([
  ['address', { perAddressPerHour: 1 }], ['link', { perLinkPerHour: 1 }],
])('limits comments per %s', async (_name, limits) => {
  const host = await boot(limits)
  const { token } = await host.publish(true)
  expect((await host.post(token, { text: 'one' })).status).toBe(303)
  expect((await host.post(token, { text: 'two' })).status).toBe(429)
})

it('refuses once the switch is off, the link expired, or the link is withdrawn, and lets a member delete', async () => {
  const host = await boot()
  const { token } = await host.publish(true)
  await host.post(token, { text: 'keep' })
  expect(await host.links.setComments(host.pageId, false, host.member, () => undefined)).toBe(true)
  expect(host.links.status(host.pageId, host.member).comments).toBe(false)
  expect((await host.post(token, { text: 'no' })).status).toBe(405)
  expect(await (await fetch(host.url(token))).text()).not.toContain('keep')
  await host.links.setComments(host.pageId, true, host.member, () => undefined)
  expect(await (await fetch(host.url(token))).text()).toContain('keep')
  await host.links.revoke(host.pageId, host.member, () => undefined)
  expect((await host.post(token, { text: 'no' })).status).toBe(404)
  expect(await host.links.setComments(host.pageId, true, host.member, () => undefined)).toBe(false)
  const [comment] = host.registry.publicComments(host.pageId)
  await host.registry.deletePublicComment(comment!.id, host.member.principalId)
  expect(host.registry.publicComments(host.pageId)).toEqual([])
  const expired = await host.links.publish(host.pageId, host.registry.getPage(host.pageId)!.headRevisionId, undefined,
    host.member, () => undefined, Date.now() - 1, true)
  expect((await host.post(expired.token, { text: 'late' })).status).toBe(404)
})
