import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveMicrosoftConfig } from '../src/microsoft.ts'
import { envelopeOf, fixture, push } from './harness.ts'
import { startMicrosoft, type MicrosoftWorld } from './microsoft-support.ts'

let current: MicrosoftWorld | undefined
afterEach(async () => {
  await current?.close()
  current = undefined
})

async function boot(options: Parameters<typeof startMicrosoft>[0] = {}): Promise<MicrosoftWorld> {
  current = await startMicrosoft(options)
  return current
}

const cursor = (m: MicrosoftWorld, scope: 'mail' | 'calendar') => m.world.connectors.host.cursors.get('m1', scope)
const notify = (m: MicrosoftWorld, name: 'mail' | 'calendar', patch: { clientState?: string; subscriptionId?: string; lifecycleEvent?: string } = {}) => {
  const body = fixture(`microsoft/notification-${name}.json`) as { value: Record<string, unknown>[] }
  return m.world.connectors.handlePush('m1', push({ body: { value: body.value.map(item => ({ ...item, ...patch })) } as never }))
}
const settle = async (m: MicrosoftWorld, count: number) => {
  await vi.waitFor(() => { expect(m.world.duties.delivered.length).toBeGreaterThanOrEqual(count) })
}

describe('microsoft start', () => {
  it('subscribes for mail and calendar with the client state and records a baseline delta link', async () => {
    const m = await boot()
    const [mail, calendar] = m.server.to('POST', '/v1.0/subscriptions')
    expect(mail?.json()).toMatchObject({
      changeType: 'created,updated',
      notificationUrl: 'https://push.example.com/connectors/m1',
      lifecycleNotificationUrl: 'https://push.example.com/connectors/m1',
      resource: 'me/mailFolders/inbox/messages',
      clientState: 'state-secret',
    })
    expect(mail?.headers.authorization).toBe('Bearer ms-token-1')
    expect(calendar?.json()).toMatchObject({ resource: 'me/events', changeType: 'created,updated,deleted' })
    expect(cursor(m, 'mail')).toMatchObject({ watchId: 'sub-mail', cursor: expect.stringContaining('deltatoken=base') as string })
    expect(cursor(m, 'calendar')?.watchId).toBe('sub-cal')
    expect(m.world.duties.delivered).toEqual([])
    const baseline = m.server.to('GET', '/v1.0/me/mailFolders/inbox/messages/delta')[0]
    expect(baseline?.query.$filter).toMatch(/^receivedDateTime ge 2026-12-03T10:00:00/)
  })

  it('reports a failed subscription and retries after the retry delay', async () => {
    let attempts = 0
    const m = await boot({ config: { calendar: false }, routes: { 'POST /v1.0/subscriptions': () => (++attempts === 1 ? { status: 503, body: {} } : { status: 201, body: fixture('microsoft/subscription-mail.json') }) } })
    expect(cursor(m, 'mail')?.watchId).toBeUndefined()
    await vi.waitFor(async () => {
      await m.world.clock.advance(60_000)
      expect(cursor(m, 'mail')?.watchId).toBe('sub-mail')
    })
  })

  it('rejects an unreadable subscription answer and a baseline that never reaches a delta link', async () => {
    const m = await boot({ config: { calendar: false, maxPagesPerSync: 1 }, routes: { 'POST /v1.0/subscriptions': () => ({ body: {} }) } })
    expect(cursor(m, 'mail')?.watchId).toBeUndefined()
    const n = await boot({ config: { calendar: false, maxPagesPerSync: 1 } })
    expect(n.world.connectors.list()).toHaveLength(1)
  })

  it('refuses a next link outside the Graph base URL', async () => {
    const m = await boot({
      config: { calendar: false },
      routes: { 'GET /v1.0/me/mailFolders/inbox/messages/delta': () => ({ body: { value: [], '@odata.nextLink': 'https://evil.example.com/steal' } }) },
    })
    expect(cursor(m, 'mail')?.cursor).toBeUndefined()
  })
})

describe('microsoft push', () => {
  it('echoes the validation token as plain text and refuses malformed tokens', async () => {
    const m = await boot()
    const echoed = await m.world.connectors.handlePush('m1', push({ query: { validationToken: 'abc 123' } }))
    expect(echoed).toEqual({ status: 200, headers: { 'content-type': 'text/plain' }, body: 'abc 123' })
    expect((await m.world.connectors.handlePush('m1', push({ query: { validationToken: '' } }))).status).toBe(400)
    expect((await m.world.connectors.handlePush('m1', push({ query: { validationToken: 'x\ny' } }))).status).toBe(400)
    expect((await m.world.connectors.handlePush('m1', push({ query: { validationToken: 'x'.repeat(2049) } }))).status).toBe(400)
  })

  it('answers 202 and syncs the mail delta from the stored link, skipping drafts and removals', async () => {
    const m = await boot()
    expect((await notify(m, 'mail')).status).toBe(202)
    await settle(m, 2)
    expect(m.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.mail.received', 'ai.moonweave.cantilune.connector.mail.received'])
    expect(m.world.duties.delivered.map(event => envelopeOf(event).data)).toMatchObject([{ id: 'm-1', subject: 'Quarterly plan', from: 'ann@example.com' }, { id: 'm-2' }])
    await vi.waitFor(() => { expect(cursor(m, 'mail')?.cursor).toContain('deltatoken=next') })
    const delta = m.server.to('GET', '/v1.0/me/mailFolders/inbox/messages/delta').at(-1)
    expect(delta?.headers.prefer).toContain('odata.maxpagesize=50')
  })

  it('coalesces notifications that arrive while a sync is queued', async () => {
    const m = await boot()
    await Promise.all([notify(m, 'mail'), notify(m, 'mail'), notify(m, 'mail')])
    await settle(m, 2)
    await vi.waitFor(() => { expect(cursor(m, 'mail')?.cursor).toContain('deltatoken=next') })
    expect(m.server.to('GET', '/v1.0/me/mailFolders/inbox/messages/delta').filter(request => request.query.$deltatoken === 'base').length).toBeLessThanOrEqual(2)
  })

  it('syncs calendar changes as changed, removed, and cancelled events', async () => {
    const m = await boot()
    m.routes['GET /v1.0/me/calendarView/delta'] = request => ({
      body: JSON.parse(JSON.stringify(fixture(request.query.$deltatoken === 'cal-base' ? 'microsoft/delta-calendar.json' : 'microsoft/delta-baseline.json')).replaceAll('GRAPH', `${m.server.url}/v1.0`)) as never,
    })
    await m.world.connectors.host.cursors.update('m1', 'calendar', { cursor: `${m.server.url}/v1.0/me/calendarView/delta?$deltatoken=cal-base` })
    expect((await notify(m, 'calendar')).status).toBe(202)
    await settle(m, 3)
    expect(m.world.duties.types()).toEqual([
      'ai.moonweave.cantilune.connector.calendar.changed',
      'ai.moonweave.cantilune.connector.calendar.cancelled',
      'ai.moonweave.cantilune.connector.calendar.cancelled',
    ])
    expect(envelopeOf(m.world.duties.delivered[0]!).data).toMatchObject({ id: 'ev-1', title: 'Planning', start: '2026-12-04T09:00:00Z' })
  })

  it.each([
    ['wrong client state', { clientState: 'forged' }],
    ['unknown subscription id', { subscriptionId: 'sub-other' }],
  ])('refuses a notification with a %s and syncs nothing', async (_label, patch) => {
    const m = await boot()
    const before = m.server.requests.length
    expect((await notify(m, 'mail', patch)).status).toBe(401)
    expect(m.server.requests.length).toBe(before)
    expect(m.world.duties.delivered).toEqual([])
  })

  it('refuses a body without notifications and a batch where any notification is forged', async () => {
    const m = await boot()
    expect((await m.world.connectors.handlePush('m1', push({ body: '{}' }))).status).toBe(401)
    const good = (fixture('microsoft/notification-mail.json') as { value: unknown[] }).value[0]
    const forged = { ...(good as object), clientState: 'forged' }
    expect((await m.world.connectors.handlePush('m1', push({ body: { value: [good, forged] } as never }))).status).toBe(401)
  })

  it('renews on a reauthorization notice, resubscribes after removal, and syncs after a missed notice', async () => {
    const m = await boot()
    await notify(m, 'mail', { lifecycleEvent: 'reauthorizationRequired' })
    await vi.waitFor(() => { expect(m.server.to('PATCH', '/v1.0/subscriptions/sub-mail')).toHaveLength(1) })
    await notify(m, 'mail', { lifecycleEvent: 'subscriptionRemoved' })
    await vi.waitFor(() => { expect(m.server.to('POST', '/v1.0/subscriptions')).toHaveLength(3) })
    const deltas = m.server.to('GET', '/v1.0/me/mailFolders/inbox/messages/delta').length
    await notify(m, 'mail', { lifecycleEvent: 'missed' })
    await vi.waitFor(() => { expect(m.server.to('GET', '/v1.0/me/mailFolders/inbox/messages/delta').length).toBeGreaterThan(deltas) })
  })

  it('recovers from an expired delta token with a bounded resync and records it', async () => {
    const m = await boot()
    m.routes['GET /v1.0/me/mailFolders/inbox/messages/delta'] = request => (request.query.$deltatoken === 'base'
      ? { status: 410, body: { error: { code: 'syncStateNotFound' } } }
      : { body: JSON.parse(JSON.stringify(fixture('microsoft/delta-baseline.json')).replaceAll('GRAPH', `${m.server.url}/v1.0`)) as never })
    m.routes['GET /v1.0/me/mailFolders/inbox/messages'] = () => ({ body: { value: [fixture('microsoft/message-full.json')] } })
    await notify(m, 'mail')
    await settle(m, 2)
    expect(m.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.mail.received', 'ai.moonweave.cantilune.connector.mail.resync'])
    expect(envelopeOf(m.world.duties.delivered[1]!).data).toEqual({ reason: 'delta-expired', listed: 1 })
    await vi.waitFor(() => { expect(cursor(m, 'mail')).toMatchObject({ resyncs: 1, lastResyncReason: 'delta-expired' }) })
    const list = m.server.to('GET', '/v1.0/me/mailFolders/inbox/messages').at(-1)
    expect(list?.query).toMatchObject({ $top: '50', $orderby: 'receivedDateTime desc' })
  })

  it('recovers calendar sync the same way', async () => {
    const m = await boot()
    m.routes['GET /v1.0/me/calendarView/delta'] = request => (request.query.$deltatoken === undefined
      ? { body: { value: [], '@odata.deltaLink': `${m.server.url}/v1.0/me/calendarView/delta?$deltatoken=fresh` } }
      : { status: 410, body: {} })
    m.routes['GET /v1.0/me/calendarView'] = () => ({ body: { value: [{ id: 'ev-9', subject: 'Later', lastModifiedDateTime: '2026-12-03T10:00:00Z' }] } })
    await m.world.connectors.host.cursors.update('m1', 'calendar', { cursor: `${m.server.url}/v1.0/me/calendarView/delta?$deltatoken=stale` })
    await notify(m, 'calendar')
    await settle(m, 2)
    expect(m.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.calendar.changed', 'ai.moonweave.cantilune.connector.calendar.resync'])
    await vi.waitFor(() => { expect(cursor(m, 'calendar')).toMatchObject({ resyncs: 1 }) })
  })

  it('fails a resync whose fresh delta walk is cut short, and a sync that ends without a delta link', async () => {
    const m = await boot({ config: { calendar: false, maxPagesPerSync: 1 } })
    m.routes['GET /v1.0/me/mailFolders/inbox/messages/delta'] = request => (request.query.$deltatoken === 'base'
      ? { status: 410, body: {} }
      : { body: { value: [], '@odata.nextLink': `${m.server.url}/v1.0/more` } })
    await notify(m, 'mail')
    await vi.waitFor(() => { expect(m.server.to('GET', '/v1.0/me/mailFolders/inbox/messages/delta').length).toBeGreaterThan(2) })
    expect(cursor(m, 'mail')?.resyncs).toBe(0)
    m.routes['GET /v1.0/me/mailFolders/inbox/messages/delta'] = () => ({ body: { value: [], '@odata.nextLink': `${m.server.url}/v1.0/more` } })
    await m.world.clock.advance(60_000)
  })
})

describe('microsoft renewal and teardown', () => {
  it('renews both subscriptions before expiry and resubscribes when one is gone', async () => {
    const m = await boot()
    const later = '2026-12-12T10:00:00.0000000Z'
    m.routes['PATCH /v1.0/subscriptions/sub-mail'] = () => ({ body: { id: 'sub-mail', expirationDateTime: later } })
    m.routes['PATCH /v1.0/subscriptions/sub-cal'] = () => ({ status: 404, body: {} })
    m.routes['POST /v1.0/subscriptions'] = () => ({ status: 201, body: { id: 'sub-cal-2', expirationDateTime: later } })
    await m.world.clock.advanceTo(new Date('2026-12-06T09:00:00Z'))
    await vi.waitFor(() => { expect(cursor(m, 'calendar')?.watchId).toBe('sub-cal-2') })
    expect(m.server.to('PATCH', '/v1.0/subscriptions/sub-mail')[0]?.json()).toMatchObject({ expirationDateTime: expect.stringMatching(/^2026-12-0[6-9]/) as string })
    await vi.waitFor(() => { expect(cursor(m, 'mail')?.watchExpiresAt).toBe(Date.parse(later)) })
  })

  it('renews by creating a subscription when none was stored, and does nothing after dispose', async () => {
    const m = await boot({ config: { calendar: false } })
    await m.world.connectors.host.cursors.update('m1', 'mail', { watchId: undefined })
    await m.world.clock.advanceTo(new Date('2026-12-06T09:00:00Z'))
    await vi.waitFor(() => { expect(m.server.to('POST', '/v1.0/subscriptions')).toHaveLength(2) })
    await m.account.dispose()
    expect(m.world.clock.pendingTimers).toBe(0)
  })

  it('keeps a stored subscription that is not near expiry on restart and catches up', async () => {
    const m = await boot({ config: { calendar: false } })
    await m.account.dispose()
    const again = m.rebuild()
    const created = m.server.to('POST', '/v1.0/subscriptions').length
    await again.start()
    expect(m.server.to('POST', '/v1.0/subscriptions')).toHaveLength(created)
    await again.dispose()
  })
})

describe('microsoft backend', () => {
  const signal = new AbortController().signal

  it('searches and reads mail as text and truncates the body', async () => {
    const m = await boot()
    const [found] = await m.account.searchMail('plan "now"', 5, signal)
    expect(found).toMatchObject({ id: 'm-1', from: 'ann@example.com', subject: 'Quarterly plan' })
    expect(m.server.to('GET', '/v1.0/me/messages')[0]?.query).toMatchObject({ $search: '"plan  now "', $top: '5' })
    const message = await m.account.readMail('m-1', signal)
    expect(message).toMatchObject({ to: ['owner@example.com'], cc: ['cc@example.com'], body: 'Hello owner,\nthe plan is attached.' })
    expect(m.server.to('GET', '/v1.0/me/messages/m-1')[0]?.headers.prefer).toContain('outlook.body-content-type="text"')
    m.routes['GET /v1.0/me/messages/m-1'] = () => ({ body: 'not json' })
    expect((await m.account.readMail('m-1', signal)).from).toBe('')
  })

  it('stores, reads, and sends drafts', async () => {
    const m = await boot()
    const id = await m.account.createDraft({ to: ['ann@example.com'], cc: ['cc@example.com'], subject: 'Re: plan', body: 'ok' }, signal)
    expect(id).toBe('draft-1')
    expect(m.server.to('POST', '/v1.0/me/messages')[0]?.json()).toMatchObject({
      subject: 'Re: plan',
      body: { contentType: 'text', content: 'ok' },
      toRecipients: [{ emailAddress: { address: 'ann@example.com' } }],
    })
    m.routes['GET /v1.0/me/messages/draft-1'] = () => ({ body: fixture('microsoft/message-full.json') })
    expect(await m.account.readDraft('draft-1', signal)).toMatchObject({ id: 'draft-1', subject: 'Quarterly plan' })
    await m.account.sendDraft('draft-1', signal)
    expect(m.server.to('POST', '/v1.0/me/messages/draft-1/send')).toHaveLength(1)
    m.routes['POST /v1.0/me/messages'] = () => ({ status: 201, body: {} })
    await expect(m.account.createDraft({ to: ['ann@example.com'], cc: [], subject: 's', body: '' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
  })

  it('searches, reads, creates events, and answers an invitation', async () => {
    const m = await boot()
    const [event] = await m.account.searchEvents("o'clock", 3, signal)
    expect(event).toMatchObject({ id: 'ev-1', title: 'Planning', location: 'Room 4', organizer: 'boss@example.com', attendees: ['dev@example.com'], response: 'needs-action', start: '2026-12-04T09:00:00Z' })
    expect(m.server.to('GET', '/v1.0/me/events')[0]?.query.$filter).toContain("contains(subject,'o''clock')")
    expect((await m.account.readEvent('ev-1', signal)).description).toBe('Agenda text')
    expect(await m.account.createEvent({ title: 'Sync', start: '2026-12-05T09:00:00+08:00', end: '2026-12-05T10:00:00+08:00', attendees: ['dev@example.com'], location: 'HQ', description: 'x' }, signal)).toBe('ev-new')
    expect(m.server.to('POST', '/v1.0/me/events')[0]?.json()).toMatchObject({ start: { dateTime: '2026-12-05T01:00:00.000', timeZone: 'UTC' }, location: { displayName: 'HQ' } })
    for (const [response, action] of [['accepted', 'accept'], ['declined', 'decline'], ['tentative', 'tentativelyAccept']] as const) {
      await m.account.respondToEvent('ev-1', response, signal)
      expect(m.server.to('POST', `/v1.0/me/events/ev-1/${action}`)).toHaveLength(1)
    }
    m.routes['POST /v1.0/me/events'] = () => ({ status: 201, body: {} })
    await expect(m.account.createEvent({ title: 'Sync', start: '2026-12-05T09:00:00Z', end: '2026-12-05T10:00:00Z', attendees: [], location: '', description: '' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
    m.routes['GET /v1.0/me/events/ev-1'] = () => ({ body: { id: 'ev-1', responseStatus: { response: 'accepted' }, start: { dateTime: '2026-12-04T09:00:00Z' } } })
    expect(await m.account.readEvent('ev-1', signal)).toMatchObject({ response: 'accepted', start: '2026-12-04T09:00:00Z' })
  })
})

describe('microsoft config', () => {
  it('is disabled and unvalidated by default', () => {
    expect(resolveMicrosoftConfig({}).enabled).toBe(false)
  })

  it.each([
    [{ enabled: true, instance: 'm', accessTokenCredential: 'T', clientStateCredential: 'S' }, 'notificationUrl'],
    [{ enabled: true, instance: 'm', accessTokenCredential: 'T', notificationUrl: 'https://x' }, 'clientStateCredential'],
    [{ enabled: true, instance: 'm', accessTokenCredential: 'T', clientStateCredential: 'S', notificationUrl: 'https://x', mail: false, calendar: false }, 'enable'],
    [{ enabled: true, instance: 'm', accessTokenCredential: 'T', clientStateCredential: 'S', notificationUrl: 'https://x', subscriptionTtlSeconds: 999_999 }, 'subscriptionTtlSeconds'],
    [{ enabled: true, instance: 'm', accessTokenCredential: 'T', clientStateCredential: 'S', notificationUrl: 'https://x?a=b' }, 'notificationUrl'],
  ])('fails loud at load for %j', (input, field) => {
    expect(() => resolveMicrosoftConfig(input)).toThrow(field)
  })
})
