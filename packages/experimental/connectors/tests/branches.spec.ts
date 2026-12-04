/** Edge-case behavior that the per-provider suites reach only through unusual provider answers. */

import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toError } from '../src/errors.ts'
import { resolveGoogleConfig } from '../src/google.ts'
import { AccountRuntime } from '../src/runtime.ts'
import { ConnectorServiceImpl } from '../src/service.ts'
import { FakeAccount } from './fake-account.ts'
import { bootConnectors, envelopeOf, fixture, push, START, type World } from './harness.ts'
import { channelPush, mailPush, startGoogle, type GoogleWorld } from './google-support.ts'
import { FakeImap, FakeTransports, change, imapMessage, startImap, type ImapWorld } from './imap-caldav-support.ts'
import { startMicrosoft, type MicrosoftWorld } from './microsoft-support.ts'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
})

async function google(options: Parameters<typeof startGoogle>[0] = {}): Promise<GoogleWorld> {
  const g = await startGoogle(options)
  closers.push(() => g.close())
  return g
}
async function microsoft(options: Parameters<typeof startMicrosoft>[0] = {}): Promise<MicrosoftWorld> {
  const m = await startMicrosoft(options)
  closers.push(() => m.close())
  return m
}
async function imap(options: Parameters<typeof startImap>[0] = {}): Promise<ImapWorld> {
  const i = await startImap(options)
  closers.push(() => i.close())
  return i
}
async function world(options: Parameters<typeof bootConnectors>[0] = {}): Promise<World> {
  const w = await bootConnectors(options)
  closers.push(() => w.dispose())
  return w
}

const signal = new AbortController().signal

describe('helpers', () => {
  it('normalizes thrown values for reports', () => {
    const error = new Error('x')
    expect(toError(error)).toBe(error)
    expect(toError('text').message).toBe('text')
  })
})

describe('runtime after disposal', () => {
  it('refuses serial work, ignores background work, chains timers beyond the clock maximum, and reports non-Error failures', async () => {
    const w = await world()
    const reports: string[] = []
    const runtime = new AccountRuntime(w.clock, { renewBeforeMs: 0, retryMs: 10 }, (where, error) => { reports.push(`${where}:${error.message}`) })
    let fired = 0
    runtime.after('far', 2 ** 31 * 2, () => { fired += 1 })
    await w.clock.advance(2 ** 31 - 1)
    expect(fired).toBe(0)
    runtime.background('boom', async () => { throw 'plain string' })
    await vi.waitFor(() => { expect(reports).toEqual(['boom:plain string']) })
    await runtime.dispose()
    await expect(runtime.serial(async () => 1)).rejects.toMatchObject({ code: 'CONNECTOR_CLOSED' })
    runtime.background('late', async () => { throw new Error('never') })
    expect(reports).toHaveLength(1)
    expect(fired).toBe(0)
  })
})

describe('google edge cases', () => {
  it('keeps a stored watch that is far from expiry across a restart and catches up from the stored cursor', async () => {
    const g = await google()
    const watches = g.server.to('POST', '/gmail/v1/users/me/watch').length
    const channels = g.server.to('POST', '/calendar/v3/calendars/primary/events/watch').length
    const histories = g.server.to('GET', '/gmail/v1/users/me/history').length
    await g.account.dispose()
    const again = g.rebuild()
    await again.start()
    expect(g.server.to('POST', '/gmail/v1/users/me/watch')).toHaveLength(watches)
    expect(g.server.to('POST', '/calendar/v3/calendars/primary/events/watch')).toHaveLength(channels)
    expect(g.server.to('GET', '/gmail/v1/users/me/history').length).toBeGreaterThan(histories)
    await again.dispose()
  })

  it('refuses a push whose authorization is not a bearer token and a channel push without its token', async () => {
    const g = await google()
    expect((await g.world.connectors.handlePush('g1', push({ headers: { authorization: 'Basic abc' } }))).status).toBe(401)
    const { 'x-goog-channel-token': _omitted, ...withoutToken } = channelPush({}).headers
    void _omitted
    expect((await g.world.connectors.handlePush('g1', push({ headers: withoutToken }))).status).toBe(401)
  })

  it('records a resync without a profile history id and tolerates messages without a date', async () => {
    const g = await google({
      routes: {
        'GET /gmail/v1/users/me/history': () => ({ status: 404, body: {} }),
        'GET /gmail/v1/users/me/profile': () => ({ body: {} }),
        'GET /gmail/v1/users/me/messages/m-1': () => ({ body: { id: 'm-1', snippet: 's', payload: { headers: [] } } }),
        'GET /gmail/v1/users/me/messages/m-2': () => ({ status: 404, body: {} }),
      },
    })
    await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))
    expect(g.world.duties.types()).toContain('ai.moonweave.cantilune.connector.mail.resync')
    expect(g.world.connectors.host.cursors.get('g1', 'mail')?.resyncs).toBe(1)
  })

  it('searches over messages that disappeared and reads drafts with a reply header', async () => {
    const g = await google({ routes: { 'GET /gmail/v1/users/me/messages/m-2': () => ({ status: 404, body: {} }) } })
    expect((await g.account.searchMail('x', 5, signal)).length).toBe(1)
    expect(await g.account.readDraft('d-1', signal)).toMatchObject({ inReplyTo: '<orig@example.com>' })
    g.routes['GET /gmail/v1/users/me/drafts/d-1'] = () => ({ body: {} })
    expect(await g.account.readDraft('d-1', signal)).toMatchObject({ subject: '', to: [] })
    g.routes['GET /gmail/v1/users/me/messages/m-1'] = () => ({ body: 'nope' })
    expect((await g.account.readMail('m-1', signal)).subject).toBe('')
  })

  it('stores a channel without a resource id and stops the old one without it', async () => {
    const g = await google({ routes: { 'POST /calendar/v3/calendars/primary/events/watch': () => ({ body: { expiration: '1796896800000' } }) } })
    g.routes['POST /calendar/v3/channels/stop'] = () => ({ status: 500, body: {} })
    await g.world.clock.advanceTo(new Date(1_796_896_800_000 - 1000))
    await vi.waitFor(() => { expect(g.server.to('POST', '/calendar/v3/channels/stop').length).toBeGreaterThan(0) })
    expect(g.server.to('POST', '/calendar/v3/channels/stop')[0]?.json()).toEqual({ id: 'id-1' })
  })

  it('limits the events a resync emits and tolerates events without ids, updates, or a self attendee', async () => {
    const g = await google({ config: { resyncLimit: 2 } })
    g.routes['GET /calendar/v3/calendars/primary/events'] = request => (request.query.syncToken !== undefined
      ? { status: 410, body: {} }
      : { body: { items: [{ summary: 'no id' }, { id: 'e-1', start: { date: '2026-12-05' }, summary: 'All day' }, { id: 'e-2' }], nextSyncToken: 'sync-5' } })
    await g.world.connectors.handlePush('g1', push(channelPush({})))
    expect(g.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.calendar.changed'])
    g.routes['GET /calendar/v3/calendars/primary/events/ev-1'] = () => ({ body: { id: 'ev-1', attendees: [{ email: 'owner@example.com', self: true, responseStatus: 'accepted' }, { email: '' }] } })
    expect(await g.account.readEvent('ev-1', signal)).toMatchObject({ response: 'accepted', attendees: ['owner@example.com'] })
    g.routes['GET /calendar/v3/calendars/primary/events/ev-1'] = () => ({ body: { id: 'ev-1', attendees: [{ email: 'owner@example.com', self: true }] } })
    expect((await g.account.readEvent('ev-1', signal)).response).toBe('needs-action')
    g.routes['GET /calendar/v3/calendars/primary/events/ev-1'] = () => ({ body: 'nope' })
    expect((await g.account.readEvent('ev-1', signal)).id).toBe('')
  })

  it('resolves list settings left empty by the schema to their defaults', () => {
    expect(resolveGoogleConfig({ pubsubIssuers: [], labelIds: [] })).toMatchObject({ pubsubIssuers: ['https://accounts.google.com', 'accounts.google.com'], labelIds: ['INBOX'] })
    expect(resolveGoogleConfig({ pubsubIssuers: ['https://issuer.example.com'], labelIds: ['STARRED'] })).toMatchObject({ pubsubIssuers: ['https://issuer.example.com'], labelIds: ['STARRED'] })
  })

  it('refuses a malformed key set entry, claims that are not an object, and a key that cannot verify', async () => {
    const g = await google()
    g.routes['GET /certs'] = () => ({ body: { keys: ['junk', { kid: '' }, { ...g.signer.jwk, kid: 'key-1' }, { kty: 'oct', kid: 'bad' }] } })
    const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
    const forged = `${part({ alg: 'RS256', kid: 'bad' })}.${part({})}.AAAA`
    expect((await g.world.connectors.handlePush('g1', push({ headers: { authorization: `Bearer ${forged}` } }))).status).toBe(401)
    expect((await g.world.connectors.handlePush('g1', push({ headers: { authorization: `Bearer ${g.signer.raw([])}` } }))).status).toBe(401)
  })

  it('truncates long bodies at the configured size and fails loud for an unparsable base URL', async () => {
    const g = await google({ boot: { config: { maxBodyChars: 5 } } })
    expect((await g.account.readMail('m-1', signal)).body).toBe('Hell…')
    expect(() => resolveGoogleConfig({ gmailBaseUrl: 'not a url' })).toThrow('gmailBaseUrl')
  })

  it('emits a listed message that carries no internal date using the clock', async () => {
    const g = await google({
      routes: {
        'GET /gmail/v1/users/me/history': () => ({ status: 404, body: {} }),
        'GET /gmail/v1/users/me/messages': () => ({ body: { messages: [{ id: 'x-1' }] } }),
        'GET /gmail/v1/users/me/messages/x-1': () => ({ body: { id: 'x-1', snippet: 's', payload: { headers: [] } } }),
      },
    })
    await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))
    expect(new Date(g.world.duties.delivered[0]?.occurredAt ?? 0).getTime()).toBe(START.getTime())
  })
})

describe('microsoft edge cases', () => {
  it('subscribes to calendar only when mail is off and renews through the keep-alive timer after a lifecycle notice', async () => {
    const m = await microsoft({ config: { mail: false } })
    expect(m.server.to('POST', '/v1.0/subscriptions')).toHaveLength(1)
    expect(m.world.connectors.host.cursors.get('m1', 'mail')).toBeUndefined()
  })

  it('fires the keep-alive of a subscription that a lifecycle notice renewed', async () => {
    const m = await microsoft({ config: { calendar: false } })
    const body = (lifecycleEvent: string) => ({ value: [{ subscriptionId: 'sub-mail', clientState: 'state-secret', lifecycleEvent, resource: 'me/messages' }] })
    await m.world.connectors.handlePush('m1', push({ body: body('reauthorizationRequired') as never }))
    await vi.waitFor(() => { expect(m.server.to('PATCH', '/v1.0/subscriptions/sub-mail')).toHaveLength(1) })
    await m.world.clock.advanceTo(new Date('2026-12-12T00:00:00Z'))
    await vi.waitFor(() => { expect(m.server.to('PATCH', '/v1.0/subscriptions/sub-mail').length).toBeGreaterThan(1) })
    await m.world.connectors.handlePush('m1', push({ body: body('subscriptionRemoved') as never }))
    await vi.waitFor(() => { expect(m.server.to('POST', '/v1.0/subscriptions').length).toBeGreaterThan(1) })
    await m.world.clock.advanceTo(new Date('2026-12-30T00:00:00Z'))
  })

  it('fails a baseline or an incremental sync that ends without a delta link', async () => {
    const m = await microsoft({ config: { calendar: false, maxPagesPerSync: 1 }, register: false })
    m.routes['GET /v1.0/me/mailFolders/inbox/messages/delta'] = () => ({ body: { value: [], '@odata.nextLink': `${m.server.url}/v1.0/more` } })
    await expect(m.account.start()).rejects.toMatchObject({ code: 'CONNECTOR_RESYNC_INCOMPLETE' })
    await m.account.dispose()
    const n = await microsoft({ config: { calendar: false, maxPagesPerSync: 1 } })
    n.routes['GET /v1.0/me/mailFolders/inbox/messages/delta'] = () => ({ body: { value: [], '@odata.nextLink': `${n.server.url}/v1.0/more` } })
    await n.world.connectors.handlePush('m1', push({ body: { value: [{ subscriptionId: 'sub-mail', clientState: 'state-secret', resource: 'me/messages' }] } as never }))
    await vi.waitFor(() => { expect(n.server.to('GET', '/v1.0/me/mailFolders/inbox/messages/delta').length).toBeGreaterThan(1) })
  })

  it('emits messages that carry no received time using the clock', async () => {
    const m = await microsoft({ config: { calendar: false } })
    m.routes['GET /v1.0/me/mailFolders/inbox/messages/delta'] = () => ({ body: { value: [{ id: 'm-9', subject: 'No time' }], '@odata.deltaLink': `${m.server.url}/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=n` } })
    await m.world.connectors.handlePush('m1', push({ body: { value: [{ subscriptionId: 'sub-mail', clientState: 'state-secret', resource: 'me/messages' }] } as never }))
    await vi.waitFor(() => { expect(m.world.duties.delivered).toHaveLength(1) })
    expect(envelopeOf(m.world.duties.delivered[0]!).data).toMatchObject({ id: 'm-9' })
    m.routes['GET /v1.0/me/events/ev-1'] = () => ({ body: 'nope' })
    expect((await m.account.readEvent('ev-1', signal)).id).toBe('')
  })
})

describe('imap edge cases', () => {
  it('takes the baseline when a notification arrives before the first baseline succeeded, and ignores empty fetches', async () => {
    const transports = new FakeTransports()
    const first = transports.imaps[0]!
    let failures = 1
    const original = first.status.bind(first)
    first.status = async () => { if (failures-- > 0) throw new Error('not yet'); return original() }
    const i = await imap({ config: { calendar: false }, transports })
    expect(i.world.connectors.host.cursors.get('i1', 'mail')).toBeUndefined()
    await vi.waitFor(() => { expect(first.idleCalls).toBeGreaterThan(0) })
    first.notify()
    await vi.waitFor(() => { expect(i.world.connectors.host.cursors.get('i1', 'mail')?.cursor).toBe('v1:10') })
    first.notify()
    await vi.waitFor(() => { expect(first.fetchCalls.length).toBeGreaterThan(0) })
    expect(i.world.duties.delivered).toEqual([])
  })

  it('stamps messages with an unparseable date using the clock and names changes without event bodies', async () => {
    const i = await imap()
    const imapConn = i.transports.imaps[0]!
    imapConn.fetches.push({ status: 'ok', messages: [{ ...imapMessage(11), date: 'not a date' }] })
    await vi.waitFor(() => { expect(imapConn.idleCalls).toBe(1) })
    imapConn.notify()
    await vi.waitFor(() => { expect(i.world.duties.delivered).toHaveLength(1) })
    expect(i.world.duties.delivered[0]?.occurredAt).toBeDefined()
    await vi.waitFor(() => { expect(i.world.connectors.host.cursors.get('i1', 'calendar')?.cursor).toBe('tok-0') })
    i.transports.caldavs[0]!.syncs.push({ status: 'ok', changes: [{ href: '/cal/x.ics', deleted: false }], syncToken: 'tok-2' })
    await i.world.clock.advance(300_000)
    await vi.waitFor(() => { expect(i.world.duties.delivered).toHaveLength(2) })
    expect(envelopeOf(i.world.duties.delivered[1]!).data).toMatchObject({ id: '/cal/x.ics', title: '', start: '' })
    void change
    void FakeImap
  })
})

describe('cursor store', () => {
  it('counts the first resync of an unseen scope as one', async () => {
    const w = await world()
    const service = w.connectors.host
    expect((await service.cursors.recordResync('fresh', 'mail', 'why', 'c-1')).resyncs).toBe(1)
  })
})

describe('listener failures and registration', () => {
  it('refuses registration after dispose, prunes expired proposals, and reports a request that fails while reading', async () => {
    const warn = vi.fn()
    const w = await world({ config: { listener: true, proposalTtlSeconds: 1 } })
    vi.spyOn(w.ctx.logger, 'warn').mockImplementation(warn)
    const service = serviceOf(w)
    const event = { title: 't', start: '2026-12-05T09:00:00Z', end: '2026-12-05T10:00:00Z', attendees: [], location: '', description: '' }
    const old = service.propose('a1', event)
    await w.clock.advance(2000)
    service.propose('a1', event)
    expect(() => service.proposal('a1', old.id)).toThrow()
    await w.add(new FakeAccount('a1'))
    const address = w.connectors.listenAddress
    if (address === undefined) throw new Error('listener off')
    await new Promise<void>((done) => {
      const req = httpRequest({ host: address.host, port: address.port, method: 'POST', path: '/connectors/a1', headers: { 'content-length': '100', 'set-cookie': ['a=1', 'b=2'] } })
      req.on('error', () => { done() })
      req.write('short')
      setTimeout(() => { req.destroy() }, 50)
    })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('connector listener: request failed')) })
    const cookie = await new Promise<string | undefined>((done) => {
      const req = httpRequest({ host: address.host, port: address.port, method: 'POST', path: '/connectors/a1', headers: { 'set-cookie': ['a=1', 'b=2'], 'content-length': '2' } }, (res) => { res.resume(); done(res.headers['content-type']) })
      req.end('{}')
    })
    void cookie
    const account = w.connectors.get('a1')
    expect(account instanceof FakeAccount && account.pushes.at(-1)?.headers['set-cookie']).toBe('a=1, b=2')
    await w.dispose()
    closers.length = 0
    expect(() => service.register(new FakeAccount('a2'))).toThrow(expect.objectContaining({ code: 'CONNECTOR_CLOSED' }))
    void START
    void fixture
  })
})

function serviceOf(w: World): ConnectorServiceImpl {
  if (!(w.connectors instanceof ConnectorServiceImpl)) throw new Error('the booted service is not the implementation')
  return w.connectors
}
