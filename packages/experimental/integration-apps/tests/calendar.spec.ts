import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { calendar } from '../src/apps/calendar.ts'
import { buildIcsEvent, editIcsEvent, foldLine, parseIcsEvent, parseIcsOccurrences } from '../src/protocols/ical.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const USER = 'mia'
const PASS = 'cal-secret-1'
const AUTH = `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`

function authed(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === AUTH ? routes(request) : { status: 401, body: 'Unauthorized' }
}

const xml = (body: string): Answer => ({ status: 207, headers: { 'content-type': 'text/xml; charset=utf-8' }, body })

const EVENT_1 = buildIcsEvent({
  uid: 'ev-1',
  title: 'Planning, Q4; Sync',
  start: '2026-12-24T09:00:00Z',
  end: '2026-12-24T10:00:00Z',
  location: 'Room 4\\B',
  description: 'Line 1\nLine 2 with a very long sentence that exceeds seventy-five octets in UTF-8 encoding and folds cleanly 会议说明',
  organizer: 'boss@example.com',
  attendees: ['mia@example.com'],
}, '2026-12-24T08:00:00Z')

const EVENT_2 = buildIcsEvent({
  uid: 'ev-2',
  title: 'Lunch',
  start: '2026-12-24T12:00:00Z',
  end: '2026-12-24T13:00:00Z',
}, '2026-12-24T08:00:00Z')

function discoveryRoutes(request: Received): Answer | undefined {
  if (request.method === 'PROPFIND' && (request.path === '/dav' || request.path === '/dav/')) {
    return xml(`<?xml version="1.0"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/dav/</D:href>
          <D:propstat>
            <D:prop>
              <D:current-user-principal><D:href>/dav/principals/mia/</D:href></D:current-user-principal>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`)
  }
  if (request.method === 'PROPFIND' && request.path === '/dav/principals/mia/') {
    return xml(`<?xml version="1.0"?>
      <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:response>
          <D:href>/dav/principals/mia/</D:href>
          <D:propstat>
            <D:prop>
              <D:displayname>Mia Chen</D:displayname>
              <C:calendar-home-set><D:href>/dav/calendars/mia/</D:href></C:calendar-home-set>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`)
  }
  return undefined
}

describe('calendar', () => {
  it('satisfies the app definition contract and folds/escapes iCalendar lines within 75 octets', () => {
    expect(calendar.id).toBe('calendar')
    expect(calendar.operations.length).toBeGreaterThanOrEqual(5)
    for (const op of calendar.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
    for (const physical of EVENT_1.split('\r\n')) {
      expect(Buffer.byteLength(physical, 'utf8')).toBeLessThanOrEqual(75)
    }
    const parsed = parseIcsEvent(EVENT_1)
    expect(parsed).toMatchObject({
      uid: 'ev-1',
      title: 'Planning, Q4; Sync',
      location: 'Room 4\\B',
      description: 'Line 1\nLine 2 with a very long sentence that exceeds seventy-five octets in UTF-8 encoding and folds cleanly 会议说明',
      organizer: 'boss@example.com',
      attendees: ['mia@example.com'],
    })
    const folded = foldLine(`SUMMARY:${'你'.repeat(30)}`)
    for (const line of folded.split('\r\n')) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75)
  })

  it('checks sign-in via discovery, falls back to user name when principal displayname is 404, and refuses 401', async () => {
    const server = await appServer(authed((request) => {
      if (request.method === 'PROPFIND' && request.path === '/') {
        return xml(`<?xml version='1.0' encoding='utf-8'?>
          <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
            <response>
              <href>/</href>
              <propstat>
                <prop>
                  <current-user-principal><href>/${USER}/</href></current-user-principal>
                  <resourcetype><collection /></resourcetype>
                </prop>
                <status>HTTP/1.1 200 OK</status>
              </propstat>
              <propstat>
                <prop><displayname /><C:calendar-home-set /></prop>
                <status>HTTP/1.1 404 Not Found</status>
              </propstat>
            </response>
          </multistatus>`)
      }
      if (request.method === 'PROPFIND' && request.path === `/${USER}/` && request.headers['depth'] === '0') {
        return xml(`<?xml version='1.0' encoding='utf-8'?>
          <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
            <response>
              <href>/${USER}/</href>
              <propstat><prop><displayname /></prop><status>HTTP/1.1 404 Not Found</status></propstat>
              <propstat><prop><C:calendar-home-set><href>/${USER}/</href></C:calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat>
            </response>
          </multistatus>`)
      }
      if (request.method === 'PROPFIND' && request.path === `/${USER}/` && request.headers['depth'] === '1') {
        return xml(`<?xml version='1.0' encoding='utf-8'?>
          <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CR="urn:ietf:params:xml:ns:carddav" xmlns:CS="http://calendarserver.org/ns/">
            <response>
              <href>/${USER}/</href>
              <propstat><prop><resourcetype><principal /><collection /></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat>
            </response>
            <response>
              <href>/${USER}/people/</href>
              <propstat>
                <prop><displayname>People</displayname><resourcetype><CR:addressbook /><collection /></resourcetype></prop>
                <status>HTTP/1.1 200 OK</status>
              </propstat>
            </response>
            <response>
              <href>/${USER}/team/</href>
              <propstat>
                <prop>
                  <displayname>Team</displayname>
                  <resourcetype><C:calendar /><collection /></resourcetype>
                  <CS:getctag>http://radicale.org/ns/sync/tok-1</CS:getctag>
                  <sync-token>http://radicale.org/ns/sync/tok-1</sync-token>
                </prop>
                <status>HTTP/1.1 200 OK</status>
              </propstat>
              <propstat><prop><C:calendar-description /></prop><status>HTTP/1.1 404 Not Found</status></propstat>
            </response>
          </multistatus>`)
      }
      return undefined
    }))
    await expect(calendar.check(appContext(calendar, { baseUrl: server.url, values: { user: USER, password: PASS } }))).resolves.toEqual({
      account: USER,
      detail: { en: '1 calendars', zh: '1 个日历' },
    })
    await expect(calendar.check(appContext(calendar, { baseUrl: server.url, values: { user: USER, password: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('lists calendars, handles empty self-closing multistatus, lists events in a range with more, reads an event, and handles 404 and bad answers', async () => {
    const server = await appServer(authed((request) => {
      const base = discoveryRoutes(request)
      if (base !== undefined) return base
      if (request.method === 'PROPFIND' && request.path === '/dav/calendars/mia/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
            <D:response>
              <D:href>/dav/calendars/mia/</D:href>
              <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/calendars/mia/work/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>Work</D:displayname>
                  <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
                  <C:calendar-description>Team schedule</C:calendar-description>
                  <CS:getctag>ctag-1</CS:getctag>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/calendars/mia/personal/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>Personal</D:displayname>
                  <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'REPORT' && request.path === '/dav/calendars/mia/work/') {
        if (request.body.toString('utf8').includes('start="20310101T000000Z"')) {
          return xml('<?xml version=\'1.0\' encoding=\'utf-8\'?>\n<multistatus xmlns="DAV:" />')
        }
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
            <D:response>
              <D:href>/dav/calendars/mia/work/ev-2.ics</D:href>
              <D:propstat><D:prop><D:getetag>"e2"</D:getetag><C:calendar-data>${EVENT_2}</C:calendar-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/calendars/mia/work/ev-1.ics</D:href>
              <D:propstat>
                <D:prop><D:getetag>"e1"</D:getetag><C:calendar-data>${EVENT_1}</C:calendar-data></D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'GET' && request.path === '/dav/calendars/mia/work/ev-1.ics') {
        return { status: 200, headers: { 'content-type': 'text/calendar', etag: '"e1"' }, body: EVENT_1 }
      }
      if (request.method === 'GET' && request.path === '/dav/calendars/mia/work/bad.ics') {
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'not an ics file' }
      }
      return undefined
    }))

    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS }, maxItems: 1 })
    const cals = await run(calendar, 'calendars.list', {}, ctx)
    expect(cals.more).toBe(true)
    expect(cals.data).toEqual([{ id: 'calendars/mia/work/', name: 'Work', description: 'Team schedule', ctag: 'ctag-1', syncToken: '' }])

    const emptyRange = await run(calendar, 'events.list', {
      calendar: 'calendars/mia/work',
      from: '2031-01-01T00:00:00Z',
      to: '2031-01-02T00:00:00Z',
    }, ctx)
    expect(emptyRange).toEqual({ data: [], more: false })
    expect(server.received.find(req => req.method === 'REPORT')?.path).toBe('/dav/calendars/mia/work/')

    const range = await run(calendar, 'events.list', {
      calendar: 'calendars/mia/work/',
      from: '2026-12-24T00:00:00Z',
      to: '2026-12-25T00:00:00Z',
    }, ctx)
    expect(range.more).toBe(true)
    expect(range.data).toMatchObject([{ event: 'calendars/mia/work/ev-1.ics', uid: 'ev-1', title: 'Planning, Q4; Sync', etag: '"e1"' }])
    const reportReq = server.received.filter(req => req.method === 'REPORT').at(-1)
    expect(reportReq?.body.toString('utf8')).toContain('start="20261224T000000Z" end="20261225T000000Z"')

    const one = await run(calendar, 'events.read', { event: 'calendars/mia/work/ev-1.ics' }, ctx)
    expect(one.data).toMatchObject({ event: 'calendars/mia/work/ev-1.ics', uid: 'ev-1', location: 'Room 4\\B', etag: '"e1"' })

    await expect(run(calendar, 'events.read', { event: 'calendars/mia/work/missing.ics' }, ctx)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(calendar, 'events.read', { event: 'calendars/mia/work/bad.ics' }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('creates, updates, and deletes events with exact previews, conditional headers, and Radicale status codes', async () => {
    const store = new Map<string, { body: string; etag: string }>([
      ['/dav/calendars/mia/work/ev-1.ics', { body: EVENT_1, etag: '"e1"' }],
    ])
    const server = await appServer(authed((request) => {
      if (request.method === 'PUT') {
        const existing = store.get(request.path)
        if (request.headers['if-none-match'] === '*' && existing !== undefined) {
          return { status: 412, body: 'Precondition failed.' }
        }
        if (request.headers['if-match'] !== undefined && existing?.etag !== request.headers['if-match']) {
          return { status: 412, body: 'Precondition failed.' }
        }
        const nextEtag = '"e-next"'
        store.set(request.path, { body: request.body.toString('utf8'), etag: nextEtag })
        return { status: existing === undefined ? 201 : 204, headers: { etag: nextEtag }, body: '' }
      }
      if (request.method === 'GET') {
        const entry = store.get(request.path)
        return entry === undefined ? undefined : { status: 200, headers: { 'content-type': 'text/calendar; charset=utf-8', etag: entry.etag }, body: entry.body }
      }
      if (request.method === 'DELETE') {
        const existing = store.get(request.path)
        if (existing === undefined) return undefined
        if (request.headers['if-match'] !== undefined && existing.etag !== request.headers['if-match']) {
          return { status: 412, body: 'Precondition failed.' }
        }
        store.delete(request.path)
        return {
          status: 200,
          headers: { 'content-type': 'text/xml; charset=utf-8' },
          body: `<?xml version='1.0' encoding='utf-8'?>\n<multistatus xmlns="DAV:"><response><href>${request.path}</href><status>HTTP/1.1 200 OK</status></response></multistatus>`,
        }
      }
      return undefined
    }))

    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const created = await run(calendar, 'events.create', {
      calendar: 'calendars/mia/work/',
      title: 'Design Review',
      start: '2026-12-26T14:00:00Z',
      end: '2026-12-26T15:00:00Z',
      location: 'Studio',
      attendees: ['leo@example.com'],
      description: 'Review mockups',
    }, ctx)
    expect(created.preview).toBe(
      'Create calendar event in calendars/mia/work/\nTitle: Design Review\nStart: 2026-12-26T14:00:00Z\nEnd: 2026-12-26T15:00:00Z\nLocation: Studio\nAttendees: leo@example.com\n\nReview mockups',
    )
    const createReq = server.received[0]
    expect(createReq?.method).toBe('PUT')
    expect(createReq?.headers['if-none-match']).toBe('*')
    expect(parseIcsEvent(createReq?.body.toString('utf8') ?? '')).toMatchObject({
      title: 'Design Review',
      location: 'Studio',
      attendees: ['leo@example.com'],
    })

    await expect(run(calendar, 'events.update', {
      event: 'calendars/mia/work/ev-1.ics',
      title: 'Stale',
      etag: '"wrong"',
    }, ctx)).rejects.toMatchObject({ problem: 'rejected', status: 412 })

    const updated = await run(calendar, 'events.update', {
      event: 'calendars/mia/work/ev-1.ics',
      title: 'Planning Updated',
      location: 'Room 5',
    }, ctx)
    expect(updated.preview).toBe('Update calendar event calendars/mia/work/ev-1.ics\nTitle: Planning Updated\nLocation: Room 5')
    const updatePut = server.received.filter(req => req.method === 'PUT').at(-1)
    expect(updatePut?.headers['if-match']).toBe('"e1"')
    expect(parseIcsEvent(updatePut?.body.toString('utf8') ?? '')).toMatchObject({
      uid: 'ev-1',
      title: 'Planning Updated',
      location: 'Room 5',
      start: '2026-12-24T09:00:00Z',
    })

    await expect(run(calendar, 'events.delete', { event: 'calendars/mia/work/ev-1.ics', etag: '"wrong"' }, ctx)).rejects.toMatchObject({
      problem: 'rejected',
      status: 412,
    })

    const removed = await run(calendar, 'events.delete', { event: 'calendars/mia/work/ev-1.ics', etag: '"e-next"' }, ctx)
    expect(removed.preview).toBe('Delete calendar event calendars/mia/work/ev-1.ics')
    expect(removed.data).toEqual({ event: 'calendars/mia/work/ev-1.ics', deleted: true })
    expect(server.received.at(-1)?.method).toBe('DELETE')
    expect(server.received.at(-1)?.headers['if-match']).toBe('"e-next"')
  })

  it('polls changes via sync-token and via ctag without reporting old items on first call', async () => {
    let phase = 1
    const server = await appServer(authed((request) => {
      const base = discoveryRoutes(request)
      if (base !== undefined) return base
      if (request.method === 'PROPFIND' && request.path === '/dav/calendars/mia/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
            <D:response>
              <D:href>/dav/calendars/mia/work/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>Work</D:displayname>
                  <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
                  <D:sync-token>${phase === 1 ? 'tok-1' : 'tok-2'}</D:sync-token>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/calendars/mia/ctagonly/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>CTagOnly</D:displayname>
                  <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
                  <CS:getctag>${phase === 1 ? 'c1' : 'c2'}</CS:getctag>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'PROPFIND' && request.path === '/dav/calendars/mia/ctagonly/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:">
            <D:response>
              <D:href>/dav/calendars/mia/ctagonly/</D:href>
              <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
            ${phase === 1
              ? '<D:response><D:href>/dav/calendars/mia/ctagonly/old.ics</D:href><D:propstat><D:prop><D:getetag>"old1"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>'
              : '<D:response><D:href>/dav/calendars/mia/ctagonly/old.ics</D:href><D:propstat><D:prop><D:getetag>"old1"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response><D:response><D:href>/dav/calendars/mia/ctagonly/ev-2.ics</D:href><D:propstat><D:prop><D:getetag>"n2"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>'}
          </D:multistatus>`)
      }
      if (request.method === 'PROPFIND' && request.path === '/dav/calendars/mia/work/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:">
            <D:response>
              <D:href>/dav/calendars/mia/work/</D:href>
              <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/calendars/mia/work/ev-1.ics</D:href>
              <D:propstat><D:prop><D:getetag>"e1"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'REPORT' && request.path === '/dav/calendars/mia/work/') {
        const body = request.body.toString('utf8')
        if (body.includes('<D:sync-token>tok-expired</D:sync-token>')) {
          return {
            status: 403,
            headers: { 'content-type': 'text/xml; charset=utf-8' },
            body: '<?xml version=\'1.0\' encoding=\'utf-8\'?>\n<error xmlns="DAV:"><valid-sync-token /></error>',
          }
        }
        if (body.includes('<C:calendar-multiget')) {
          return xml(`<?xml version="1.0"?>
            <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
              <D:response>
                <D:href>/dav/calendars/mia/work/ev-1.ics</D:href>
                <D:propstat>
                  <D:prop><D:getetag>"e1"</D:getetag><C:calendar-data>${EVENT_1}</C:calendar-data></D:prop>
                  <D:status>HTTP/1.1 200 OK</D:status>
                </D:propstat>
              </D:response>
            </D:multistatus>`)
        }
        if (body.includes('<D:sync-token>tok-2</D:sync-token>')) {
          return xml('<?xml version=\'1.0\' encoding=\'utf-8\'?>\n<multistatus xmlns="DAV:"><sync-token>tok-2</sync-token></multistatus>')
        }
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
            <D:sync-token>tok-2</D:sync-token>
            <D:response>
              <D:href>/dav/calendars/mia/work/ev-1.ics</D:href>
              <D:propstat>
                <D:prop><D:getetag>"e1"</D:getetag><C:calendar-data>${EVENT_1}</C:calendar-data></D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/calendars/mia/work/gone.ics</D:href>
              <D:status>HTTP/1.1 404 Not Found</D:status>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'REPORT' && request.path === '/dav/calendars/mia/ctagonly/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
            <D:response>
              <D:href>/dav/calendars/mia/ctagonly/ev-2.ics</D:href>
              <D:propstat><D:prop><D:getetag>"n2"</D:getetag><C:calendar-data>${EVENT_2}</C:calendar-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      return undefined
    }))

    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const first = await calendar.events?.poll?.(ctx, undefined)
    expect(first?.events).toEqual([])

    phase = 2
    const second = await calendar.events?.poll?.(ctx, first?.cursor)
    expect(second?.events.map(ev => [ev.trigger, ev.subject, ev.title])).toEqual([
      ['event.changed', 'calendars/mia/work/ev-1.ics', 'Planning, Q4; Sync'],
      ['event.removed', 'calendars/mia/work/gone.ics', 'Removed calendars/mia/work/gone.ics'],
      ['event.changed', 'calendars/mia/ctagonly/ev-2.ics', 'Lunch'],
    ])
    const third = await calendar.events?.poll?.(ctx, second?.cursor)
    expect(third?.events).toEqual([])

    const expiredCursor = JSON.stringify({
      calendars: { 'calendars/mia/work/': { syncToken: 'tok-expired' } },
    })
    const recovered = await calendar.events?.poll?.(ctx, expiredCursor)
    expect(recovered?.events.map(ev => [ev.trigger, ev.subject])).toEqual([
      ['event.changed', 'calendars/mia/work/ev-1.ics'],
    ])
    const afterRecovery = await calendar.events?.poll?.(ctx, recovered?.cursor)
    expect(afterRecovery?.events).toEqual([])
  })

  it('rejects malformed XML multistatus responses with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(authed(() => ({ status: 207, body: '<html>broken' })))
    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    await expect(run(calendar, 'calendars.list', {}, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views, agenda results, event draft, and calendar scope against real CalDAV answers', async () => {
    const server = await appServer(authed((request) => {
      const base = discoveryRoutes(request)
      if (base !== undefined) return base
      if (request.method === 'PROPFIND' && request.path === '/dav/calendars/mia/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
            <D:response>
              <D:href>/dav/calendars/mia/work/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>Work</D:displayname>
                  <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
                  <C:calendar-description>Team schedule</C:calendar-description>
                  <CS:getctag>ctag-1</CS:getctag>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'REPORT' && request.path === '/dav/calendars/mia/work/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
            <D:response>
              <D:href>/dav/calendars/mia/work/ev-1.ics</D:href>
              <D:propstat>
                <D:prop><D:getetag>"e1"</D:getetag><C:calendar-data>${EVENT_1}</C:calendar-data></D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'GET' && request.path === '/dav/calendars/mia/work/ev-1.ics') {
        return { status: 200, headers: { 'content-type': 'text/calendar', etag: '"e1"' }, body: EVENT_1 }
      }
      return undefined
    }))

    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const presentation = calendar.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#4285f4')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [view.title, ...(view.details ?? [])]
        case 'agenda':
          return [view.title, view.start, ...(view.end === undefined ? [] : [view.end]), ...(view.place === undefined ? [] : [view.place])]
        case 'document':
          return [view.text, ...(view.title === undefined ? [] : [view.title])]
        default:
          return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'event': return [draft.title, draft.start, ...(draft.end === undefined ? [] : [draft.end]), ...(draft.place === undefined ? [] : [draft.place])]
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(calendar, view.operation, view.input, ctx)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'calendars.list': {},
      'events.upcoming': { days: 7 },
      'events.list': { calendar: 'calendars/mia/work/', from: '2026-12-24T00:00:00Z', to: '2026-12-25T00:00:00Z' },
      'events.read': { event: 'calendars/mia/work/ev-1.ics' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(calendar, opId, sampleInputs[opId], ctx)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {})).toEqual(['events.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = calendar.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'calendars.list', value: 'id', label: 'name', parameter: 'calendar' })
    const upcoming = await run(calendar, 'events.upcoming', { days: 7 }, ctx)
    expect((upcoming.data as Array<Record<string, unknown>>)[0]?.['calendar']).toBe('calendars/mia/work/')
  })
})

const ics = (...events: readonly (readonly string[])[]): string => [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  ...events.flatMap(event => event[0] === 'BEGIN:VTIMEZONE' ? event : ['BEGIN:VEVENT', ...event, 'END:VEVENT']),
  'END:VCALENDAR',
  '',
].join('\r\n')

const RICH = ics(
  ['BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'END:STANDARD', 'END:VTIMEZONE'],
  [
    'UID:rich-1',
    'DTSTART;TZID="Europe/Berlin":20261005T090000',
    'DTEND;TZID=Europe/Berlin:20261005T100000',
    'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261231T080000Z',
    'SUMMARY;LANGUAGE=en:Stand-up',
    'ATTENDEE;CN="Leo";PARTSTAT=ACCEPTED:mailto:leo@example.com',
    'ATTENDEE;CN=Ana;PARTSTAT=DECLINED:mailto:ana@example.com',
    'X-CUSTOM;X-P=1:keep me',
    'SEQUENCE:3',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:Reminder',
    'TRIGGER:-PT10M',
    'END:VALARM',
  ],
  ['UID:rich-1', 'RECURRENCE-ID;TZID=Europe/Berlin:20261012T090000', 'DTSTART;TZID=Europe/Berlin:20261012T110000', 'DTEND;TZID=Europe/Berlin:20261012T120000', 'SUMMARY:Stand-up (late)'],
)

const range = (from: string, to: string, text: string) => parseIcsOccurrences(text, Date.parse(from), Date.parse(to))

describe('calendar data safety', () => {
  it('rewrites only the changed properties and keeps every other line as it was', () => {
    const edited = editIcsEvent(RICH, { title: 'Daily, short', attendees: ['LEO@example.com', 'kim@example.com'] }, '2026-12-25T00:00:00Z')
    const before = RICH.split('\r\n')
    const after = edited.split('\r\n')
    const removed = before.filter(line => !after.includes(line))
    expect(removed).toEqual(['SUMMARY;LANGUAGE=en:Stand-up', 'ATTENDEE;CN=Ana;PARTSTAT=DECLINED:mailto:ana@example.com', 'SEQUENCE:3'])
    expect(after.filter(line => !before.includes(line))).toEqual([
      'SUMMARY;LANGUAGE=en:Daily\\, short',
      'SEQUENCE:4',
      'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:kim@example.com',
      'DTSTAMP:20261225T000000Z',
      'LAST-MODIFIED:20261225T000000Z',
    ])
    expect(after.indexOf('LAST-MODIFIED:20261225T000000Z')).toBeLessThan(after.indexOf('BEGIN:VALARM'))
    const long = editIcsEvent(RICH, { description: '说明'.repeat(60) })
    for (const line of long.split('\r\n')) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75)
    expect(parseIcsEvent(long)?.description).toBe('说明'.repeat(60))
  })

  it('reads zone times as instants across daylight saving and reports unknown zones as floating', () => {
    const at = (tzid: string, value: string, extra: readonly string[] = []) =>
      parseIcsEvent(ics(...extra.length > 0 ? [extra] : [], ['UID:z', `DTSTART;TZID=${tzid}:${value}`]))?.start
    expect(at('Europe/Berlin', '20260701T090000')).toBe('2026-07-01T09:00:00+02:00')
    expect(at('"Europe/Berlin"', '20261201T090000')).toBe('2026-12-01T09:00:00+01:00')
    expect(at('W. Europe Standard Time', '20261201T090000')).toBe('2026-12-01T09:00:00+01:00')
    expect(at('/mozilla.org/x/America/New_York', '20261201T090000')).toBe('2026-12-01T09:00:00-05:00')
    const custom = [
      'BEGIN:VTIMEZONE', 'TZID:Custom Zone',
      'BEGIN:STANDARD', 'DTSTART:16011104T030000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'TZOFFSETFROM:+0430', 'TZOFFSETTO:+0330', 'END:STANDARD',
      'BEGIN:DAYLIGHT', 'DTSTART:16010311T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'TZOFFSETFROM:+0330', 'TZOFFSETTO:+0430', 'END:DAYLIGHT',
      'END:VTIMEZONE',
    ]
    expect(at('Custom Zone', '20260701T090000', custom)).toBe('2026-07-01T09:00:00+04:30')
    expect(at('Custom Zone', '20261201T090000', custom)).toBe('2026-12-01T09:00:00+03:30')
    expect(at('Nowhere/Unknown', '20261201T090000')).toBe('2026-12-01T09:00:00')
  })

  it('keeps the form of a changed time and the lines of an unchanged one', () => {
    const single = ics(['UID:s', 'DTSTART;TZID=Europe/Berlin:20260701T090000', 'DURATION:PT1H', 'SUMMARY:One'])
    expect(editIcsEvent(single, { title: 'Two' })).toContain('DTSTART;TZID=Europe/Berlin:20260701T090000\r\nDURATION:PT1H')
    expect(editIcsEvent(single, { start: '2026-07-01T09:00:00+02:00' })).toContain('DTSTART;TZID=Europe/Berlin:20260701T090000')
    const moved = editIcsEvent(single, { start: '2026-07-02T08:00:00Z' })
    expect(moved).toContain('DTSTART;TZID=Europe/Berlin:20260702T100000\r\nDURATION:PT1H')
    const ended = editIcsEvent(single, { end: '2026-07-01T11:30:00' })
    expect(ended).toContain('DTEND;TZID=Europe/Berlin:20260701T113000')
    expect(ended).not.toContain('DURATION')
    const day = ics(['UID:d', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261225'])
    expect(editIcsEvent(day, { end: '2026-12-27' })).toContain('DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227')
    expect(() => editIcsEvent(single, { start: '2026-07-03T09:00:00' , end: '2026-07-01T10:00:00' })).toThrow('end cannot be before')
    const floating = ics(['UID:f', 'DTSTART:20261224T090000', 'DTEND:20261224T100000'])
    expect(() => editIcsEvent(floating, { start: '2026-12-24T09:30:00Z' })).toThrow('no known time zone')
    expect(editIcsEvent(floating, { start: '2026-12-24T09:30:00' })).toContain('DTSTART:20261224T093000\r\n')
  })

  it('moves a whole series only when no occurrence would be lost or moved apart', () => {
    expect(() => editIcsEvent(RICH, { start: '2026-10-05T10:00:00', end: '2026-10-05T11:00:00' })).toThrow('separately changed')
    const weekly = ics(['UID:w', 'DTSTART:20261005T090000Z', 'DTEND:20261005T100000Z', 'RRULE:FREQ=WEEKLY;UNTIL=20261019T090000Z'])
    const later = editIcsEvent(weekly, { start: '2026-10-05T11:00:00Z', end: '2026-10-05T12:00:00Z' })
    expect(later).toContain('RRULE:FREQ=WEEKLY;UNTIL=20261019T110000Z')
    expect(range('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z', later)).toHaveLength(3)
    // A later occurrence's date would drop the earlier ones or stretch the event over weeks.
    expect(() => editIcsEvent(weekly, { start: '2026-10-12T09:00:00Z', end: '2026-10-12T10:00:00Z' })).toThrow('first occurrence')
    expect(() => editIcsEvent(weekly, { end: '2026-10-12T10:00:00Z' })).toThrow('first occurrence')
    const byDay = ics(['UID:b', 'DTSTART:20261005T090000Z', 'DTEND:20261005T100000Z', 'RRULE:FREQ=WEEKLY;BYDAY=MO'])
    expect(() => editIcsEvent(byDay, { start: '2026-10-06T09:00:00Z', end: '2026-10-06T10:00:00Z' })).toThrow('repeat rule')
    expect(() => editIcsEvent(byDay, { allDay: true })).toThrow('all-day')
  })

  it('computes the occurrences of an unexpanded series and marks rules it cannot compute', () => {
    expect(range('2026-10-11T00:00:00Z', '2026-11-03T00:00:00Z', RICH).map(row => [row.start, row.title]).sort()).toEqual([
      ['2026-10-12T11:00:00+02:00', 'Stand-up (late)'],
      ['2026-10-19T09:00:00+02:00', 'Stand-up'],
      ['2026-10-26T09:00:00+01:00', 'Stand-up'],
      ['2026-11-02T09:00:00+01:00', 'Stand-up'],
    ])
    const starts = (rule: string, extra: readonly string[] = []) =>
      range('2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z', ics(['UID:r', 'DTSTART:20260130T090000Z', `RRULE:${rule}`, ...extra]))
        .map(row => row.start.slice(5, 10))
    expect(starts('FREQ=DAILY;INTERVAL=2;COUNT=3', ['EXDATE:20260201T090000Z'])).toEqual(['01-30', '02-03'])
    expect(starts('FREQ=MONTHLY;COUNT=3')).toEqual(['01-30', '03-30', '04-30'])
    expect(starts('FREQ=MONTHLY;BYDAY=-1FR;COUNT=3')).toEqual(['01-30', '02-27', '03-27'])
    expect(starts('FREQ=YEARLY;BYMONTH=1,6;BYMONTHDAY=30')).toEqual(['01-30', '06-30'])
    const unknown = range('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z', ics(['UID:u', 'DTSTART:20260105T090000Z', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1']))
    expect(unknown).toMatchObject([{ start: '', end: '', recurrence: 'not-computed', seriesStart: '2026-01-05T09:00:00Z' }])
  })

  it('asks the server to expand series and returns one row per occurrence', async () => {
    const expanded = ics(
      ['UID:e', 'RECURRENCE-ID:20261207T090000Z', 'DTSTART:20261207T090000Z', 'DTEND:20261207T100000Z', 'SUMMARY:Weekly'],
      ['UID:e', 'RECURRENCE-ID:20261214T090000Z', 'DTSTART:20261214T090000Z', 'DTEND:20261214T100000Z', 'SUMMARY:Weekly', 'STATUS:CANCELLED'],
    )
    const server = await appServer(authed(request => request.method !== 'REPORT' ? undefined : xml(
      '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response>'
      + `<D:href>/dav/work/e.ics</D:href><D:propstat><D:prop><D:getetag>"x"</D:getetag><C:calendar-data>${expanded}</C:calendar-data></D:prop>`
      + '<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>',
    )))
    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const out = await run(calendar, 'events.list', { calendar: 'work/', from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z' }, ctx)
    expect(server.received[0]?.body.toString('utf8')).toContain('<C:expand start="20261201T000000Z" end="20261231T000000Z"/>')
    expect(out.data).toMatchObject([
      { event: 'work/e.ics', start: '2026-12-07T09:00:00Z', recurring: true, editScope: 'whole-series' },
      { event: 'work/e.ics', start: '2026-12-14T09:00:00Z', recurring: true, editScope: 'whole-series', status: 'cancelled' },
    ])
    expect(out.data).not.toHaveProperty('0.status')
  })

  it('computes the occurrences itself when the server refuses to expand, and reports a refusal of the plain query', async () => {
    const stored = ics(['UID:e', 'DTSTART:20261207T090000Z', 'DTEND:20261207T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'SUMMARY:Weekly'])
    const answer = xml(
      '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response>'
      + `<D:href>/dav/work/e.ics</D:href><D:propstat><D:prop><D:getetag>"x"</D:getetag><C:calendar-data>${stored}</C:calendar-data></D:prop>`
      + '<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>',
    )
    let refuseAll = false
    const server = await appServer(authed((request) => {
      if (request.method !== 'REPORT') return undefined
      return refuseAll || request.body.toString('utf8').includes('C:expand') ? { status: 403, body: '' } : answer
    }))
    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const list = () => run(calendar, 'events.list', { calendar: 'work/', from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z' }, ctx)
    expect((await list()).data).toMatchObject([{ start: '2026-12-07T09:00:00Z' }, { start: '2026-12-14T09:00:00Z' }])
    refuseAll = true
    await expect(list()).rejects.toMatchObject({ problem: 'forbidden' })
  })

  it('updates an event on the server without dropping its recurrence and alarms', async () => {
    const server = await appServer(authed(request => request.method === 'PUT'
      ? { status: 204 }
      : { status: 200, headers: { etag: '"r1"' }, body: RICH }))
    const ctx = appContext(calendar, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const out = await run(calendar, 'events.update', { event: 'work/rich.ics', location: 'Room 9' }, ctx)
    const put = server.received.at(-1)
    expect(put?.headers['if-match']).toBe('"r1"')
    for (const kept of ['RRULE:FREQ=WEEKLY', 'BEGIN:VTIMEZONE', 'BEGIN:VALARM', 'RECURRENCE-ID', 'X-CUSTOM', 'LOCATION:Room 9']) {
      expect(put?.body.toString('utf8')).toContain(kept)
    }
    expect(out.data).toMatchObject({ start: '2026-10-05T09:00:00+02:00', recurring: true, editScope: 'whole-series' })
  })
})
