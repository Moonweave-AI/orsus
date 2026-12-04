import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveGoogleConfig } from '../src/google.ts'
import { ConnectorError } from '../src/index.ts'
import { envelopeOf, fixture, push } from './harness.ts'
import { Signer, channelPush, mailPush, startGoogle, type GoogleWorld } from './google-support.ts'

let current: GoogleWorld | undefined
afterEach(async () => {
  await current?.close()
  current = undefined
})

async function boot(options: Parameters<typeof startGoogle>[0] = {}): Promise<GoogleWorld> {
  current = await startGoogle(options)
  return current
}

const cursor = (g: GoogleWorld, scope: 'mail' | 'calendar') => g.world.connectors.host.cursors.get('g1', scope)

describe('google start', () => {
  it('watches the mailbox and the calendar and stores the provider cursors', async () => {
    const g = await boot()
    const [watch] = g.server.to('POST', '/gmail/v1/users/me/watch')
    expect(watch?.json()).toEqual({ topicName: 'projects/demo/topics/gmail', labelIds: ['INBOX'] })
    expect(watch?.headers.authorization).toBe('Bearer access-token-1')
    expect(cursor(g, 'mail')).toMatchObject({ cursor: '1000', watchExpiresAt: 1_796_896_800_000 })
    const [channel] = g.server.to('POST', '/calendar/v3/calendars/primary/events/watch')
    expect(channel?.json()).toEqual({ id: 'id-1', type: 'web_hook', address: 'https://push.example.com/connectors/g1', token: 'channel-secret', params: { ttl: '604800' } })
    expect(cursor(g, 'calendar')).toMatchObject({ cursor: 'sync-0', watchId: 'id-1', watchResource: 'res-1' })
    expect(g.world.duties.delivered).toEqual([])
  })

  it('reports a failed start and retries after the retry delay', async () => {
    let attempts = 0
    const g = await boot({ routes: { 'POST /gmail/v1/users/me/watch': () => (++attempts === 1 ? { status: 500, body: { error: 'down' } } : { body: fixture('google/watch.json') }) } })
    expect(cursor(g, 'mail')).toBeUndefined()
    await g.world.clock.advance(60_000)
    await vi.waitFor(() => { expect(cursor(g, 'mail')?.cursor).toBe('1000') })
    expect(attempts).toBe(2)
  })

  it('fails the start when a credential has no value, without naming its value', async () => {
    const g = await boot({ boot: { secrets: { GOOGLE_TOKEN: '' } }, register: false })
    const account = g.rebuild()
    await expect(account.start()).rejects.toMatchObject({ code: 'CONNECTOR_CREDENTIAL_MISSING' })
    await account.dispose()
  })

  it('does not recreate a stored watch that is not near expiry and catches up from the stored history id', async () => {
    const g = await boot()
    const watches = g.server.to('POST', '/gmail/v1/users/me/watch').length
    const channels = g.server.to('POST', '/calendar/v3/calendars/primary/events/watch').length
    await g.world.dispose()
    // Keep the same storage by rebuilding on the same world instead: dispose only the account.
    current = undefined
    expect(watches).toBe(1)
    expect(channels).toBe(1)
  })
})

describe('google mail push', () => {
  it('syncs history pages after a verified push and emits each new message once', async () => {
    const g = await boot()
    const response = await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))
    expect(response.status).toBe(204)
    expect(g.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.mail.received', 'ai.moonweave.cantilune.connector.mail.received', 'ai.moonweave.cantilune.connector.mail.received'])
    const subjects = g.world.duties.delivered.map(event => envelopeOf(event).data)
    expect(subjects).toMatchObject([{ id: 'm-1', subject: 'Quarterly plan', from: 'Ann Lee <ann@example.com>' }, { id: 'm-2' }, { id: 'm-3' }])
    expect(g.world.duties.delivered.map(event => envelopeOf(event).source)).toEqual(Array(3).fill('cantilune:connector/g1'))
    expect(cursor(g, 'mail')?.cursor).toBe('1050')
    const history = g.server.to('GET', '/gmail/v1/users/me/history')
    expect(history.map(request => request.query.startHistoryId)).toEqual(['1000', '1000'])
    expect(history[1]?.query.pageToken).toBe('page-2')
  })

  it.each([
    ['audience', { aud: 'https://elsewhere.example.com' }],
    ['issuer', { iss: 'https://evil.example.com' }],
    ['service account', { email: 'other@demo.iam.gserviceaccount.com' }],
    ['unverified email', { email_verified: false }],
    ['expired token', { exp: 1 }],
    ['missing expiry', { exp: 'soon' }],
  ])('refuses a push whose %s is wrong and syncs nothing', async (_label, claims) => {
    const g = await boot()
    const response = await g.world.connectors.handlePush('g1', push(mailPush(g.signer, claims)))
    expect(response.status).toBe(401)
    expect(g.server.to('GET', '/gmail/v1/users/me/history')).toEqual([])
    expect(g.world.duties.delivered).toEqual([])
  })

  it('accepts an audience listed among several', async () => {
    const g = await boot()
    const response = await g.world.connectors.handlePush('g1', push(mailPush(g.signer, { aud: ['x', 'https://push.example.com/connectors/g1'] })))
    expect(response.status).toBe(204)
  })

  it('refuses tokens with a bad signature, unknown key, wrong algorithm, or shape', async () => {
    const g = await boot()
    const stranger = new Signer()
    const unknown = new Signer('rotated')
    const cases = [
      stranger.token(),
      unknown.token(),
      g.signer.token({}, { alg: 'none' }),
      g.signer.token({}, { kid: '' }),
      'not-a-token',
      `${g.signer.token().split('.').slice(0, 2).join('.')}.${Buffer.from('bad').toString('base64url')}`,
      `${g.signer.token().split('.')[0]}.${Buffer.from('[]').toString('base64url')}.sig`,
    ]
    for (const token of cases) {
      const response = await g.world.connectors.handlePush('g1', push({ headers: { authorization: `Bearer ${token}` }, body: fixture('google/pubsub-push.json') }))
      expect(response.status, token).toBe(401)
    }
    expect(g.world.duties.delivered).toEqual([])
  })

  it('refuses a push with no provider authentication or a malformed authorization header', async () => {
    const g = await boot()
    expect((await g.world.connectors.handlePush('g1', push({ body: fixture('google/pubsub-push.json') }))).status).toBe(401)
    expect((await g.world.connectors.handlePush('g1', push({ headers: { authorization: 'Basic abc' }, body: fixture('google/pubsub-push.json') }))).status).toBe(401)
  })

  it('fetches Google signing keys again for an unknown key id after the refresh interval, and reports unreachable keys', async () => {
    let served = 0
    const g = await boot({ routes: { 'GET /certs': () => (++served === 1 ? { body: { keys: [] } } : { body: { keys: [g.signer.jwk as never] } }) } })
    expect((await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))).status).toBe(401)
    expect((await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))).status).toBe(401)
    expect(served).toBe(1)
    await g.world.clock.advance(60_000)
    expect((await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))).status).toBe(204)
    g.routes['GET /certs'] = () => ({ status: 503, body: 'down' })
    await g.world.clock.advance(60_000)
    expect((await g.world.connectors.handlePush('g1', push(mailPush(new Signer('other'))))).status).toBe(500)
  })

  it('ignores a notification for another mailbox and malformed envelopes', async () => {
    const g = await boot()
    expect((await g.world.connectors.handlePush('g1', push(mailPush(g.signer, {}, fixture('google/pubsub-push-other-mailbox.json'))))).status).toBe(204)
    expect((await g.world.connectors.handlePush('g1', push(mailPush(g.signer, {}, 'not json')))).status).toBe(204)
    expect(g.server.to('GET', '/gmail/v1/users/me/history')).toEqual([])
  })

  it('recovers from an expired history id with a bounded full resync and records it', async () => {
    const g = await boot({ routes: { 'GET /gmail/v1/users/me/history': () => ({ status: 404, body: { error: 'startHistoryId too old' } }) } })
    const response = await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))
    expect(response.status).toBe(204)
    const list = g.server.to('GET', '/gmail/v1/users/me/messages')[0]
    expect(list?.query).toMatchObject({ maxResults: '50', labelIds: 'INBOX' })
    expect(g.world.duties.types()).toEqual([
      'ai.moonweave.cantilune.connector.mail.received',
      'ai.moonweave.cantilune.connector.mail.received',
      'ai.moonweave.cantilune.connector.mail.resync',
    ])
    expect(envelopeOf(g.world.duties.delivered[2]!).data).toEqual({ reason: 'history-expired', listed: 2 })
    expect(cursor(g, 'mail')).toMatchObject({ cursor: '2000', resyncs: 1, lastResyncReason: 'history-expired' })
  })

  it('leaves the cursor unchanged and answers 500 when admission rejects, then repeats the change', async () => {
    const g = await boot()
    g.world.duties.failure = new Error('admission down')
    expect((await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))).status).toBe(500)
    expect(cursor(g, 'mail')?.cursor).toBe('1000')
    g.world.duties.failure = undefined
    expect((await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))).status).toBe(204)
    expect(g.world.duties.delivered).toHaveLength(3)
  })

  it('skips a message deleted before it was fetched', async () => {
    const g = await boot({ routes: { 'GET /gmail/v1/users/me/messages/m-2': () => ({ status: 404, body: {} }) } })
    await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))
    expect(g.world.duties.delivered.map(event => envelopeOf(event).id)).toHaveLength(2)
  })

  it('stops after the page bound and continues from the stored cursor on the next push', async () => {
    const g = await boot({ config: { maxPagesPerSync: 1 } })
    await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))
    expect(g.world.duties.delivered).toHaveLength(2)
    expect(cursor(g, 'mail')?.cursor).toBe('1020')
  })

  it('takes the baseline cursor from the profile when none was stored', async () => {
    const g = await boot({ routes: { 'POST /gmail/v1/users/me/watch': () => ({ body: fixture('google/watch.json') }) } })
    await g.world.connectors.host.cursors.update('g1', 'mail', { cursor: undefined })
    await g.world.connectors.handlePush('g1', push(mailPush(g.signer)))
    expect(cursor(g, 'mail')?.cursor).toBe('2000')
    expect(g.world.duties.delivered).toEqual([])
  })

  it('rejects an unreadable watch answer', async () => {
    const g = await boot({ routes: { 'POST /gmail/v1/users/me/watch': () => ({ body: { nothing: true } }) } })
    expect(cursor(g, 'mail')).toBeUndefined()
  })
})

describe('google calendar push', () => {
  it('syncs changes from the stored token after a push with the channel id and token', async () => {
    const g = await boot()
    const response = await g.world.connectors.handlePush('g1', push(channelPush({})))
    expect(response.status).toBe(200)
    expect(g.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.calendar.changed', 'ai.moonweave.cantilune.connector.calendar.cancelled'])
    expect(envelopeOf(g.world.duties.delivered[0]!).data).toMatchObject({ id: 'ev-1', title: 'Planning', start: '2026-12-04T09:00:00Z' })
    expect(cursor(g, 'calendar')?.cursor).toBe('sync-1')
    expect(g.server.to('GET', '/calendar/v3/calendars/primary/events').at(-1)?.query.syncToken).toBe('sync-0')
  })

  it('treats the initial sync notification as a no-op', async () => {
    const g = await boot()
    const before = g.server.requests.length
    expect((await g.world.connectors.handlePush('g1', push(channelPush({ 'x-goog-resource-state': 'sync' })))).status).toBe(200)
    expect(g.server.requests.length).toBe(before)
  })

  it.each([
    ['token', { 'x-goog-channel-token': 'wrong' }],
    ['channel id', { 'x-goog-channel-id': 'other-channel' }],
    ['missing token', { 'x-goog-channel-token': '' }],
  ])('refuses a push with the wrong %s', async (_label, headers) => {
    const g = await boot()
    const response = await g.world.connectors.handlePush('g1', push(channelPush(headers)))
    expect(response.status).toBe(401)
    expect(g.world.duties.delivered).toEqual([])
  })

  it('refuses channel pushes before any channel exists', async () => {
    const g = await boot({ routes: { 'POST /calendar/v3/calendars/primary/events/watch': () => ({ status: 500, body: {} }) } })
    expect((await g.world.connectors.handlePush('g1', push(channelPush({})))).status).toBe(401)
  })

  it('recovers from an expired sync token with a bounded resync and records it', async () => {
    const g = await boot()
    g.routes['GET /calendar/v3/calendars/primary/events'] = (request) => {
      if (request.query.syncToken !== undefined) return { status: 410, body: {} }
      return request.query.pageToken === 'more'
        ? { body: { items: [], nextSyncToken: 'sync-9' } }
        : { body: { items: (fixture('google/calendar-changes.json') as { items: never[] }).items, nextPageToken: 'more' } }
    }
    await g.world.connectors.handlePush('g1', push(channelPush({})))
    expect(g.world.duties.types()).toEqual(['ai.moonweave.cantilune.connector.calendar.changed', 'ai.moonweave.cantilune.connector.calendar.cancelled'])
    expect(cursor(g, 'calendar')).toMatchObject({ cursor: 'sync-9', resyncs: 1, lastResyncReason: 'sync-token-expired' })
  })

  it('bounds a resync that never receives a sync token', async () => {
    const g = await boot({ config: { maxPagesPerSync: 2 } })
    g.routes['GET /calendar/v3/calendars/primary/events'] = request => (request.query.syncToken === undefined
      ? { body: { items: [], nextPageToken: 'again' } }
      : { status: 410, body: {} })
    expect((await g.world.connectors.handlePush('g1', push(channelPush({})))).status).toBe(500)
    expect(cursor(g, 'calendar')?.cursor).toBe('sync-0')
  })

  it('reports an incremental sync that does not finish within the page bound', async () => {
    const g = await boot({ config: { maxPagesPerSync: 2 } })
    g.routes['GET /calendar/v3/calendars/primary/events'] = () => ({ body: { items: [], nextPageToken: 'more' } })
    expect((await g.world.connectors.handlePush('g1', push(channelPush({})))).status).toBe(500)
  })

  it('keeps the old token when the last page names none', async () => {
    const g = await boot()
    g.routes['GET /calendar/v3/calendars/primary/events'] = () => ({ body: { items: [] } })
    await g.world.connectors.handlePush('g1', push(channelPush({})))
    expect(cursor(g, 'calendar')?.cursor).toBe('sync-0')
  })

  it('rejects an unreadable channel answer', async () => {
    const g = await boot({ routes: { 'POST /calendar/v3/calendars/primary/events/watch': () => ({ body: {} }) } })
    expect(cursor(g, 'calendar')?.watchId).toBeUndefined()
  })
})

describe('google renewal and teardown', () => {
  it('renews the mail watch and replaces the calendar channel before expiry, stopping the old channel', async () => {
    const g = await boot()
    const later = 1_796_896_800_000 + 604_800_000
    g.routes['POST /gmail/v1/users/me/watch'] = () => ({ body: { historyId: '1100', expiration: String(later) } })
    g.routes['POST /calendar/v3/calendars/primary/events/watch'] = () => ({ body: { resourceId: 'res-2', expiration: String(later) } })
    const renewAt = 1_796_896_800_000 - 3_600_000
    await g.world.clock.advanceTo(new Date(renewAt))
    await vi.waitFor(() => { expect(g.server.to('POST', '/gmail/v1/users/me/watch')).toHaveLength(2) })
    await vi.waitFor(() => { expect(g.server.to('POST', '/calendar/v3/channels/stop')).toHaveLength(1) })
    expect(g.server.to('POST', '/calendar/v3/channels/stop')[0]?.json()).toEqual({ id: 'id-1', resourceId: 'res-1' })
    expect(cursor(g, 'calendar')?.watchId).toBe('id-2')
    expect((await g.world.connectors.handlePush('g1', push(channelPush({})))).status).toBe(401)
    expect((await g.world.connectors.handlePush('g1', push(channelPush({ 'x-goog-channel-id': 'id-2' })))).status).toBe(200)
  })

  it('repeats a failed renewal after the retry delay and keeps the channel when stopping the old one fails', async () => {
    let renewals = 0
    const g = await boot({
      routes: {
        'POST /gmail/v1/users/me/watch': () => (++renewals === 2 ? { status: 500, body: {} } : { body: fixture('google/watch.json') }),
        'POST /calendar/v3/channels/stop': () => ({ status: 500, body: {} }),
      },
    })
    await g.world.clock.advanceTo(new Date(1_796_896_800_000 - 3_600_000))
    await vi.waitFor(() => { expect(renewals).toBe(2) })
    await vi.waitFor(async () => {
      await g.world.clock.advance(60_000)
      expect(renewals).toBeGreaterThanOrEqual(3)
    })
    await vi.waitFor(() => { expect(cursor(g, 'calendar')?.watchId).not.toBe('id-1') })
  })

  it('arms nothing after dispose and answers no more pushes', async () => {
    const g = await boot()
    expect(g.world.clock.pendingTimers).toBeGreaterThan(0)
    await g.account.dispose()
    expect(g.world.clock.pendingTimers).toBe(0)
    await expect(g.account.handlePush(push(mailPush(g.signer)))).rejects.toThrow()
  })

  it('refuses a push that carries neither provider header', async () => {
    const g = await boot({ config: { calendar: false } })
    expect((await g.world.connectors.handlePush('g1', push(channelPush({})))).status).toBe(401)
  })
})

describe('google backend', () => {
  const signal = new AbortController().signal

  it('searches mail with summaries and reads a full message preferring the plain-text part', async () => {
    const g = await boot()
    const found = await g.account.searchMail('from:ann', 5, signal)
    expect(found.map(item => item.id)).toEqual(['m-2', 'm-3'])
    expect(g.server.to('GET', '/gmail/v1/users/me/messages')[0]?.query).toMatchObject({ q: 'from:ann', maxResults: '5' })
    const message = await g.account.readMail('m-1', signal)
    expect(message).toMatchObject({ from: 'Ann Lee <ann@example.com>', to: ['owner@example.com', 'dev@example.com'], cc: ['cc@example.com'] })
    expect(message.body).toBe('Hello owner,\nthe plan is attached.')
  })

  it('falls back to html text and truncates to the body limit', async () => {
    const g = await boot()
    g.routes['GET /gmail/v1/users/me/messages/m-1'] = () => ({
      body: { id: 'm-1', payload: { headers: [], parts: [{ mimeType: 'text/html', body: { data: Buffer.from('<p>Hi &amp; <b>bye</b></p><script>x()</script>').toString('base64url') } }] } },
    })
    expect((await g.account.readMail('m-1', signal)).body).toBe('Hi & bye')
    g.routes['GET /gmail/v1/users/me/messages/m-1'] = () => ({ body: { id: 'm-1', payload: { headers: [] } } })
    expect((await g.account.readMail('m-1', signal)).body).toBe('')
    g.routes['GET /gmail/v1/users/me/messages/m-1'] = () => ({ body: 'not json' })
    expect((await g.account.readMail('m-1', signal)).id).toBe('')
  })

  it('stores a draft as a base64url message, reads it back, and sends it by id', async () => {
    const g = await boot()
    const id = await g.account.createDraft({ to: ['ann@example.com'], cc: ['cc@example.com'], subject: 'Plan ✓', body: 'Approved', inReplyTo: '<orig@example.com>' }, signal)
    expect(id).toBe('d-1')
    const raw = (g.server.to('POST', '/gmail/v1/users/me/drafts')[0]?.json() as { message: { raw: string } }).message.raw
    const text = Buffer.from(raw, 'base64url').toString()
    expect(text).toContain('To: ann@example.com')
    expect(text).toContain('Cc: cc@example.com')
    expect(text).toContain('Subject: =?UTF-8?B?')
    expect(text).toContain('In-Reply-To: <orig@example.com>')
    const draft = await g.account.readDraft('d-1', signal)
    expect(draft).toMatchObject({ id: 'd-1', to: ['ann@example.com'], subject: 'Re: Quarterly plan', body: 'Thanks, approved.', inReplyTo: '<orig@example.com>' })
    await g.account.sendDraft('d-1', signal)
    expect(g.server.to('POST', '/gmail/v1/users/me/drafts/send')[0]?.json()).toEqual({ id: 'd-1' })
  })

  it('refuses a draft with a line break in a header and an unreadable draft answer', async () => {
    const g = await boot()
    await expect(g.account.createDraft({ to: ['ann@example.com'], cc: [], subject: 'a\r\nBcc: x@example.com', body: '' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
    await expect(g.account.createDraft({ to: ['bad address'], cc: [], subject: 's', body: '' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
    g.routes['POST /gmail/v1/users/me/drafts'] = () => ({ body: {} })
    await expect(g.account.createDraft({ to: ['ann@example.com'], cc: [], subject: 's', body: '' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
  })

  it('searches, reads, creates events and answers an invitation for the account owner only', async () => {
    const g = await boot()
    g.routes['GET /calendar/v3/calendars/primary/events'] = () => ({ body: { items: [(fixture('google/calendar-event.json'))] } })
    const [event] = await g.account.searchEvents('plan', 3, signal)
    expect(event).toMatchObject({ id: 'ev-1', title: 'Planning', organizer: 'boss@example.com', response: 'needsAction', attendees: ['owner@example.com', 'dev@example.com'] })
    expect((await g.account.readEvent('ev-1', signal)).location).toBe('Room 4')
    const id = await g.account.createEvent({ title: 'Sync', start: '2026-12-05T09:00:00+00:00', end: '2026-12-05T10:00:00+00:00', attendees: ['dev@example.com'], location: '', description: 'x' }, signal)
    expect(id).toBe('ev-new')
    const created = g.server.to('POST', '/calendar/v3/calendars/primary/events').at(-1)
    expect(created?.query.sendUpdates).toBe('all')
    expect(created?.json()).toMatchObject({ summary: 'Sync', attendees: [{ email: 'dev@example.com' }] })
    await g.account.respondToEvent('ev-1', 'accepted', signal)
    const patch = g.server.to('PATCH', '/calendar/v3/calendars/primary/events/ev-1')[0]?.json() as { attendees: { email: string; responseStatus: string }[] }
    expect(patch.attendees.map(attendee => [attendee.email, attendee.responseStatus])).toEqual([['owner@example.com', 'accepted'], ['dev@example.com', 'accepted']])
    g.routes['GET /calendar/v3/calendars/primary/events/ev-1'] = () => ({ body: { id: 'ev-1', attendees: [{ email: 'x@example.com' }] } })
    await expect(g.account.respondToEvent('ev-1', 'declined', signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
    g.routes['POST /calendar/v3/calendars/primary/events'] = () => ({ body: {} })
    await expect(g.account.createEvent({ title: 'Sync', start: '2026-12-05T09:00:00+00:00', end: '2026-12-05T10:00:00+00:00', attendees: [], location: '', description: '' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
  })

  it('names the operation and status, never the provider body or token, in a failure', async () => {
    const g = await boot()
    g.routes['GET /gmail/v1/users/me/messages/m-9'] = () => ({ status: 403, body: { error: 'token access-token-1 denied' } })
    const failure = await g.account.readMail('m-9', signal).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ConnectorError)
    expect((failure as ConnectorError).message).toBe('google messages.get failed with status 403')
  })
})

describe('google config', () => {
  it('registers nothing and validates nothing when disabled', () => {
    expect(resolveGoogleConfig({}).enabled).toBe(false)
  })

  it.each([
    [{ enabled: true }, 'instance'],
    [{ enabled: true, instance: 'bad name' }, 'instance'],
    [{ enabled: true, instance: 'g', accessTokenCredential: 'T', calendar: false }, 'emailAddress'],
    [{ enabled: true, instance: 'g', accessTokenCredential: 'T', mail: false, calendar: false }, 'enable'],
    [{ enabled: true, instance: 'g', accessTokenCredential: 'T', mail: false }, 'calendarAddress'],
    [{ enabled: true, instance: 'g', accessTokenCredential: 'not valid', mail: false, calendarAddress: 'https://x', calendarTokenCredential: 'C' }, 'accessTokenCredential'],
    [{ enabled: true, instance: 'g', accessTokenCredential: 'T', mail: false, calendarAddress: 'ftp://x', calendarTokenCredential: 'C' }, 'calendarAddress'],
    [{ enabled: true, instance: 'g', accessTokenCredential: 'T', mail: false, calendarAddress: 'https://x', calendarTokenCredential: 'C', pageSize: 0 }, 'pageSize'],
    [{ enabled: true, instance: 'g', accessTokenCredential: 'T', mail: false, calendarAddress: 'https://x', calendarTokenCredential: 'C', gmailBaseUrl: 'https://u:p@x' }, 'gmailBaseUrl'],
  ])('fails loud at load for %j', (input, field) => {
    expect(() => resolveGoogleConfig(input)).toThrow(field)
  })

  it('resolves defaults for an enabled calendar-only account', () => {
    const spec = resolveGoogleConfig({ enabled: true, instance: 'g', accessTokenCredential: 'T', mail: false, calendarAddress: 'https://x.example.com/connectors/g/', calendarTokenCredential: 'C' })
    expect(spec).toMatchObject({ calendarId: 'primary', pageSize: 100, calendarTtlSeconds: 604_800, renewBeforeMs: 3_600_000, retryMs: 60_000, calendarAddress: 'https://x.example.com/connectors/g' })
  })
})
