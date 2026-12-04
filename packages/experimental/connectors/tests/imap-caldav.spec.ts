import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveImapCaldavConfig } from '../src/imap-caldav.ts'
import { envelopeOf } from './harness.ts'
import { change, FakeImap, FakeTransports, imapMessage, startImap, type ImapWorld } from './imap-caldav-support.ts'

let current: ImapWorld | undefined
afterEach(async () => {
  await current?.close()
  current = undefined
})

async function boot(options: Parameters<typeof startImap>[0] = {}): Promise<ImapWorld> {
  current = await startImap(options)
  return current
}

const cursor = (i: ImapWorld, scope: 'mail' | 'calendar') => i.world.connectors.host.cursors.get('i1', scope)
const signal = new AbortController().signal

describe('imap start and idle', () => {
  it('records the mailbox position without emitting history, using the app password only for the connection', async () => {
    const i = await boot({ config: { calendar: false } })
    expect(cursor(i, 'mail')?.cursor).toBe('v1:10')
    expect(i.world.duties.delivered).toEqual([])
    expect(i.transports.endpoints[0]).toEqual({ host: 'imap.example.com', port: 993, secure: true, username: 'owner@example.com', password: 'app-secret-1' })
    expect(JSON.stringify(cursor(i, 'mail'))).not.toContain('app-secret-1')
  })

  it('emits new messages after an IDLE notification and advances the UID cursor', async () => {
    const i = await boot({ config: { calendar: false } })
    const imap = i.transports.imaps[0]!
    imap.fetches.push({ status: 'ok', messages: [imapMessage(11), imapMessage(12)] })
    await vi.waitFor(() => { expect(imap.idleCalls).toBe(1) })
    imap.notify()
    imap.notify()
    await vi.waitFor(() => { expect(i.world.duties.delivered).toHaveLength(2) })
    expect(imap.fetchCalls[0]).toEqual({ mailbox: 'INBOX', uidValidity: 'v1', afterUid: 10, limit: 100 })
    expect(envelopeOf(i.world.duties.delivered[0]!)).toMatchObject({
      type: 'ai.moonweave.cantilune.connector.mail.received',
      data: { id: '11', from: 'ann@example.com', subject: 'Subject 11', messageId: '<11@example.com>' },
    })
    await vi.waitFor(() => { expect(cursor(i, 'mail')?.cursor).toBe('v1:12') })
  })

  it('reads further pages while a fetch fills the limit and stops at the page bound', async () => {
    const i = await boot({ config: { calendar: false, fetchLimit: 1, maxPagesPerSync: 2 } })
    const imap = i.transports.imaps[0]!
    imap.fetches.push({ status: 'ok', messages: [imapMessage(11)] }, { status: 'ok', messages: [imapMessage(12)] }, { status: 'ok', messages: [imapMessage(13)] })
    await vi.waitFor(() => { expect(imap.idleCalls).toBe(1) })
    imap.notify()
    await vi.waitFor(() => { expect(cursor(i, 'mail')?.cursor).toBe('v1:12') })
    expect(i.world.duties.delivered).toHaveLength(2)
  })

  it('catches up from the stored cursor when it starts again', async () => {
    const i = await boot({ config: { calendar: false } })
    await i.account.dispose()
    const again = i.rebuild()
    const imap = new FakeImap()
    imap.fetches.push({ status: 'ok', messages: [imapMessage(11)] })
    i.transports.imaps.push(imap)
    await again.start()
    expect(i.world.duties.delivered).toHaveLength(1)
    await again.dispose()
  })

  it('runs a bounded resync and records it when UIDVALIDITY changed', async () => {
    const i = await boot({ config: { calendar: false } })
    const imap = i.transports.imaps[0]!
    imap.fetches.push({ status: 'uidvalidity-changed', uidValidity: 'v2', uidNext: 40 })
    imap.recent = [imapMessage(38), imapMessage(39)]
    await vi.waitFor(() => { expect(imap.idleCalls).toBe(1) })
    imap.notify()
    await vi.waitFor(() => { expect(i.world.duties.delivered).toHaveLength(3) })
    expect(i.world.duties.types().at(-1)).toBe('ai.moonweave.cantilune.connector.mail.resync')
    expect(envelopeOf(i.world.duties.delivered[2]!).data).toEqual({ reason: 'uidvalidity-changed', listed: 2 })
    await vi.waitFor(() => { expect(cursor(i, 'mail')).toMatchObject({ cursor: 'v2:39', resyncs: 1, lastResyncReason: 'uidvalidity-changed' }) })
  })

  it('restarts IDLE before the server drops it', async () => {
    const i = await boot({ config: { calendar: false, idleRestartSeconds: 60 } })
    const imap = i.transports.imaps[0]!
    await vi.waitFor(() => { expect(imap.idleCalls).toBe(1) })
    await i.world.clock.advance(60_000)
    await vi.waitFor(() => { expect(imap.idleCalls).toBe(2) })
  })

  it('drops the connection on an IDLE error and opens a new one after the retry delay', async () => {
    const transports = new FakeTransports()
    const first = new FakeImap()
    first.idleFailure = new Error('connection reset')
    const second = new FakeImap()
    transports.imaps = [first, second]
    const i = await boot({ config: { calendar: false }, transports })
    await vi.waitFor(() => { expect(first.closed).toBe(1) })
    await vi.waitFor(async () => {
      await i.world.clock.advance(60_000)
      expect(second.idleCalls).toBe(1)
    })
  })

  it('fails the start and reports when the server cannot be reached, then recovers', async () => {
    const transports = new FakeTransports()
    transports.failures.imap = 1
    const i = await boot({ config: { calendar: false }, transports })
    expect(cursor(i, 'mail')).toBeUndefined()
    await vi.waitFor(async () => {
      await i.world.clock.advance(60_000)
      expect(transports.imaps[0]?.idleCalls).toBeGreaterThan(0)
    })
  })

  it('fails the start for a missing credential without leaking it', async () => {
    const i = await boot({ boot: { secrets: { APP_PASSWORD: '' } }, register: false, config: { calendar: false } })
    await expect(i.account.start()).rejects.toMatchObject({ code: 'CONNECTOR_CREDENTIAL_MISSING' })
    await i.account.dispose()
  })

  it('answers a push request with 404 because the account polls', async () => {
    const i = await boot({ config: { calendar: false } })
    expect(await i.account.handlePush({ method: 'POST', query: {}, headers: {}, body: '' })).toEqual({ status: 404 })
  })
})

describe('caldav polling', () => {
  it('stores a baseline token without emitting, then emits later changes', async () => {
    const i = await boot({ config: { mail: false } })
    const caldav = i.transports.caldavs[0]!
    await vi.waitFor(() => { expect(cursor(i, 'calendar')?.cursor).toBe('tok-0') })
    expect(i.world.duties.delivered).toEqual([])
    caldav.syncs.push({ status: 'ok', changes: [change('/cal/a.ics'), change('/cal/b.ics', true)], syncToken: 'tok-1' })
    await i.world.clock.advance(300_000)
    await vi.waitFor(() => { expect(i.world.duties.delivered).toHaveLength(2) })
    expect(i.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.calendar.changed', 'ai.moonweave.cantilune.connector.calendar.cancelled'])
    expect(envelopeOf(i.world.duties.delivered[0]!).data).toMatchObject({ id: '/cal/a.ics', title: 'Planning' })
    expect(envelopeOf(i.world.duties.delivered[1]!).data).toMatchObject({ id: '/cal/b.ics', title: '' })
    await vi.waitFor(() => { expect(cursor(i, 'calendar')?.cursor).toBe('tok-1') })
    expect(caldav.syncTokens.slice(0, 2)).toEqual([undefined, 'tok-0'])
  })

  it('recovers from an invalid sync token with a bounded listing and records it', async () => {
    const i = await boot({ config: { mail: false, resyncLimit: 1 } })
    const caldav = i.transports.caldavs[0]!
    await vi.waitFor(() => { expect(cursor(i, 'calendar')?.cursor).toBe('tok-0') })
    caldav.syncs.push({ status: 'token-invalid' }, { status: 'ok', changes: [change('/cal/a.ics'), change('/cal/b.ics')], syncToken: 'tok-9' })
    await i.world.clock.advance(300_000)
    await vi.waitFor(() => { expect(cursor(i, 'calendar')).toMatchObject({ cursor: 'tok-9', resyncs: 1, lastResyncReason: 'sync-token-invalid' }) })
    expect(i.world.duties.delivered).toHaveLength(1)
  })

  it('reports a server that refuses the initial listing', async () => {
    const i = await boot({ config: { mail: false } })
    await vi.waitFor(() => { expect(cursor(i, 'calendar')?.cursor).toBe('tok-0') })
    i.transports.caldavs[0]!.syncs.push({ status: 'token-invalid' }, { status: 'token-invalid' })
    await i.world.clock.advance(300_000)
    await vi.waitFor(() => { expect(i.transports.caldavs[0]!.syncTokens.length).toBeGreaterThanOrEqual(3) })
    expect(cursor(i, 'calendar')?.resyncs).toBe(0)
  })
})

describe('imap and caldav backend', () => {
  it('searches, reads, and creates drafts', async () => {
    const i = await boot()
    const imap = i.transports.imaps[0]!
    expect((await i.account.searchMail('plan', 1, signal)).map(item => item.id)).toEqual(['21'])
    imap.stored.set('INBOX/21', imapMessage(21))
    expect(await i.account.readMail('21', signal)).toMatchObject({ id: '21', to: ['owner@example.com'], body: 'body 21' })
    expect(await i.account.createDraft({ to: ['ann@example.com'], cc: [], subject: 's', body: 'b' }, signal)).toBe('77')
    imap.stored.set('Drafts/77', imapMessage(77, 'Re'))
    expect(await i.account.readDraft('77', signal)).toMatchObject({ id: '77', subject: 'Re' })
    await expect(i.account.readMail('abc', signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
    await expect(i.account.readMail('0', signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
  })

  it('sends a draft over SMTP as the account and removes it afterwards', async () => {
    const i = await boot()
    i.transports.imaps[0]!.stored.set('Drafts/77', imapMessage(77, 'Re'))
    await i.account.sendDraft('77', signal)
    expect(i.transports.smtps[0]!.sent).toEqual([{ from: 'owner@example.com', draft: { to: ['owner@example.com'], cc: [], subject: 'Re', body: 'body 77' } }])
    expect(i.transports.imaps[0]!.removed).toEqual(['Drafts/77'])
  })

  it('reports a draft that cannot be removed after the message left', async () => {
    const warn = vi.fn()
    const i = await boot()
    vi.spyOn(i.world.ctx.logger, 'warn').mockImplementation(warn)
    const imap = i.transports.imaps[0]!
    imap.stored.set('Drafts/77', imapMessage(77))
    imap.removeFailure = new Error('locked')
    await i.account.sendDraft('77', signal)
    expect(i.transports.smtps[0]!.sent).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('remove-draft failed'))
  })

  it('searches, reads, creates, and answers events as the account address', async () => {
    const i = await boot()
    const caldav = i.transports.caldavs[0]!
    expect(await i.account.searchEvents('plan', 5, signal)).toHaveLength(1)
    expect((await i.account.readEvent('/cal/a.ics', signal)).id).toBe('/cal/a.ics')
    const input = { title: 'Sync', start: '2026-12-05T09:00:00Z', end: '2026-12-05T10:00:00Z', attendees: [], location: '', description: '' }
    expect(await i.account.createEvent(input, signal)).toBe('/cal/new.ics')
    expect(caldav.puts).toEqual([input])
    await i.account.respondToEvent('/cal/a.ics', 'accepted', signal)
    expect(caldav.responses).toEqual([{ href: '/cal/a.ics', attendee: 'owner@example.com', response: 'accepted' }])
  })

  it('reconnects after a failed connection attempt', async () => {
    const transports = new FakeTransports()
    const i = await boot({ config: { mail: false }, transports, register: false })
    transports.failures.smtp = 1
    i.transports.imaps[0]!.stored.set('Drafts/77', imapMessage(77))
    await expect(i.account.sendDraft('77', signal)).rejects.toThrow('smtp connect failed')
    await i.account.sendDraft('77', signal)
    expect(transports.smtps[0]!.sent).toHaveLength(1)
    transports.failures.caldav = 1
    await expect(i.account.searchEvents('x', 1, signal)).rejects.toThrow('caldav connect failed')
    expect(await i.account.searchEvents('x', 1, signal)).toHaveLength(1)
    await i.account.dispose()
  })
})

describe('imap and caldav teardown and config', () => {
  it('closes every connection and leaves no timer armed on dispose', async () => {
    const i = await boot()
    const imap = i.transports.imaps[0]!
    imap.stored.set('Drafts/77', imapMessage(77))
    await i.account.sendDraft('77', signal)
    await vi.waitFor(() => { expect(imap.idleCalls).toBe(1) })
    await i.account.dispose()
    expect(imap.closed).toBe(1)
    expect(i.transports.smtps[0]!.closed).toBe(1)
    expect(i.transports.caldavs[0]!.closed).toBe(1)
    expect(i.world.clock.pendingTimers).toBe(0)
  })

  it('is disabled and unvalidated by default and resolves defaults for an enabled account', () => {
    expect(resolveImapCaldavConfig({}).enabled).toBe(false)
    expect(resolveImapCaldavConfig({ enabled: true, instance: 'i', username: 'u', passwordCredential: 'P', imapHost: 'h', smtpHost: 's', caldavUrl: 'https://c.example.com/' })).toMatchObject({
      imapPort: 993, smtpPort: 465, mailbox: 'INBOX', draftsMailbox: 'Drafts', idleRestartMs: 1_500_000, pollMs: 300_000, fetchLimit: 100,
    })
  })

  it.each([
    [{ imapHost: null }, 'imapHost'],
    [{ smtpHost: null }, 'smtpHost'],
    [{ caldavUrl: null }, 'caldavUrl'],
    [{ username: null }, 'username'],
    [{ passwordCredential: null }, 'passwordCredential'],
    [{ mail: false, calendar: false }, 'enable'],
    [{ idleRestartSeconds: 3000 }, 'idleRestartSeconds'],
    [{ pollSeconds: 1 }, 'pollSeconds'],
    [{ imapPort: 70000 }, 'imapPort'],
  ])('fails loud at load for %j', (patch, field) => {
    const base = { enabled: true, instance: 'i', username: 'u', passwordCredential: 'P', imapHost: 'h', smtpHost: 's', caldavUrl: 'https://c.example.com/' }
    expect(() => resolveImapCaldavConfig({ ...base, ...patch })).toThrow(field)
  })
})
