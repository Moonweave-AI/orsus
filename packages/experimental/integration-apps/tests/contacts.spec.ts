import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { contacts } from '../src/apps/contacts.ts'
import { buildVCard, editVCard, parseVCard } from '../src/protocols/ical.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const USER = 'mia'
const PASS = 'card-secret-1'
const AUTH = `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`

function authed(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === AUTH ? routes(request) : { status: 401, body: 'Unauthorized' }
}

const xml = (body: string): Answer => ({ status: 207, headers: { 'content-type': 'text/xml; charset=utf-8' }, body })

const CARD_1 = buildVCard({
  uid: 'c-1',
  fullName: 'Alice, Chen; Jr.',
  givenName: 'Alice',
  familyName: 'Chen',
  emails: ['alice@example.com'],
  phones: ['+1-555-0101'],
  organization: 'Acme Corp',
  title: 'Lead Engineer',
  note: 'Line 1\nLine 2 with a long description that exceeds seventy-five octets and tests UTF-8 folding 联系人备注信息',
})

const CARD_2 = buildVCard({
  uid: 'c-2',
  fullName: 'Bob Lin',
  givenName: 'Bob',
  familyName: 'Lin',
  emails: ['bob@example.com'],
  phones: ['+1-555-0102'],
})

function discoveryRoutes(request: Received): Answer | undefined {
  if (request.method === 'PROPFIND' && (request.path === '/dav' || request.path === '/dav/')) {
    return xml(`<?xml version="1.0"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/dav/</D:href>
          <D:propstat>
            <D:prop><D:current-user-principal><D:href>/dav/principals/mia/</D:href></D:current-user-principal></D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`)
  }
  if (request.method === 'PROPFIND' && request.path === '/dav/principals/mia/') {
    return xml(`<?xml version="1.0"?>
      <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
        <D:response>
          <D:href>/dav/principals/mia/</D:href>
          <D:propstat>
            <D:prop>
              <D:displayname>Mia Chen</D:displayname>
              <C:addressbook-home-set><D:href>/dav/addressbooks/mia/</D:href></C:addressbook-home-set>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>
      </D:multistatus>`)
  }
  return undefined
}

describe('contacts', () => {
  it('satisfies the app definition contract and folds/escapes vCard lines within 75 octets', () => {
    expect(contacts.id).toBe('contacts')
    expect(contacts.operations.length).toBeGreaterThanOrEqual(5)
    for (const op of contacts.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
    for (const physical of CARD_1.split('\r\n')) {
      expect(Buffer.byteLength(physical, 'utf8')).toBeLessThanOrEqual(75)
    }
    expect(parseVCard(CARD_1)).toEqual({
      uid: 'c-1',
      fullName: 'Alice, Chen; Jr.',
      givenName: 'Alice',
      familyName: 'Chen',
      emails: ['alice@example.com'],
      phones: ['+1-555-0101'],
      organization: 'Acme Corp',
      title: 'Lead Engineer',
      note: 'Line 1\nLine 2 with a long description that exceeds seventy-five octets and tests UTF-8 folding 联系人备注信息',
    })
  })

  it('checks sign-in via CardDAV discovery, falls back to user name when principal displayname is 404, and refuses 401', async () => {
    const server = await appServer(authed((request) => {
      if (request.method === 'PROPFIND' && request.path === '/') {
        return xml(`<?xml version='1.0' encoding='utf-8'?>
          <multistatus xmlns="DAV:" xmlns:CR="urn:ietf:params:xml:ns:carddav">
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
                <prop><displayname /><CR:addressbook-home-set /></prop>
                <status>HTTP/1.1 404 Not Found</status>
              </propstat>
            </response>
          </multistatus>`)
      }
      if (request.method === 'PROPFIND' && request.path === `/${USER}/` && request.headers['depth'] === '0') {
        return xml(`<?xml version='1.0' encoding='utf-8'?>
          <multistatus xmlns="DAV:" xmlns:CR="urn:ietf:params:xml:ns:carddav">
            <response>
              <href>/${USER}/</href>
              <propstat><prop><displayname /></prop><status>HTTP/1.1 404 Not Found</status></propstat>
              <propstat>
                <prop><CR:addressbook-home-set><href>/${USER}/</href></CR:addressbook-home-set></prop>
                <status>HTTP/1.1 200 OK</status>
              </propstat>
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
              <href>/${USER}/team/</href>
              <propstat>
                <prop><displayname>Team</displayname><resourcetype><C:calendar /><collection /></resourcetype></prop>
                <status>HTTP/1.1 200 OK</status>
              </propstat>
            </response>
            <response>
              <href>/${USER}/people/</href>
              <propstat>
                <prop>
                  <displayname>People</displayname>
                  <resourcetype><CR:addressbook /><collection /></resourcetype>
                  <CS:getctag>http://radicale.org/ns/sync/ab-1</CS:getctag>
                </prop>
                <status>HTTP/1.1 200 OK</status>
              </propstat>
              <propstat><prop><CR:addressbook-description /></prop><status>HTTP/1.1 404 Not Found</status></propstat>
            </response>
          </multistatus>`)
      }
      return undefined
    }))
    await expect(contacts.check(appContext(contacts, { baseUrl: server.url, values: { user: USER, password: PASS } }))).resolves.toEqual({
      account: USER,
      detail: { en: '1 address books', zh: '1 个通讯录' },
    })
    await expect(contacts.check(appContext(contacts, { baseUrl: server.url, values: { user: USER, password: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('lists address books, handles empty self-closing multistatus, searches contacts with more, reads one contact, and handles 404 and bad answers', async () => {
    const server = await appServer(authed((request) => {
      const base = discoveryRoutes(request)
      if (base !== undefined) return base
      if (request.method === 'PROPFIND' && request.path === '/dav/addressbooks/mia/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav" xmlns:CS="http://calendarserver.org/ns/">
            <D:response>
              <D:href>/dav/addressbooks/mia/team/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>Team</D:displayname>
                  <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
                  <C:addressbook-description>Workmates</C:addressbook-description>
                  <CS:getctag>t1</CS:getctag>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/addressbooks/mia/personal/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>Personal</D:displayname>
                  <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'REPORT' && request.path === '/dav/addressbooks/mia/team/') {
        if (request.body.toString('utf8').includes('>nobody</C:text-match>')) {
          return xml('<?xml version=\'1.0\' encoding=\'utf-8\'?>\n<multistatus xmlns="DAV:" />')
        }
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
            <D:response>
              <D:href>/dav/addressbooks/mia/team/c-2.vcf</D:href>
              <D:propstat><D:prop><D:getetag>"v2"</D:getetag><C:address-data>${CARD_2}</C:address-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
            <D:response>
              <D:href>/dav/addressbooks/mia/team/c-1.vcf</D:href>
              <D:propstat>
                <D:prop><D:getetag>"v1"</D:getetag><C:address-data>${CARD_1}</C:address-data></D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'GET' && request.path === '/dav/addressbooks/mia/team/c-1.vcf') {
        return { status: 200, headers: { 'content-type': 'text/vcard; charset=utf-8', etag: '"v1"' }, body: CARD_1 }
      }
      if (request.method === 'GET' && request.path === '/dav/addressbooks/mia/team/bad.vcf') {
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'not a vcard' }
      }
      return undefined
    }))

    const ctx = appContext(contacts, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS }, maxItems: 1 })
    const books = await run(contacts, 'addressbooks.list', {}, ctx)
    expect(books.more).toBe(true)
    expect(books.data).toEqual([{ id: 'addressbooks/mia/team/', name: 'Team', description: 'Workmates', ctag: 't1' }])

    const empty = await run(contacts, 'contacts.search', { addressBook: 'addressbooks/mia/team', query: 'nobody' }, ctx)
    expect(empty).toEqual({ data: [], more: false })
    expect(server.received.find(req => req.method === 'REPORT')?.path).toBe('/dav/addressbooks/mia/team/')

    const found = await run(contacts, 'contacts.search', { addressBook: 'addressbooks/mia/team/', query: 'Alice' }, ctx)
    expect(found.more).toBe(true)
    expect(found.data).toMatchObject([{ contact: 'addressbooks/mia/team/c-1.vcf', uid: 'c-1', fullName: 'Alice, Chen; Jr.', etag: '"v1"' }])
    const reportReq = server.received.filter(req => req.method === 'REPORT').at(-1)
    expect(reportReq?.body.toString('utf8')).toContain('<C:addressbook-query')
    expect(reportReq?.body.toString('utf8')).toContain('match-type="contains">Alice</C:text-match>')

    const card = await run(contacts, 'contacts.read', { contact: 'addressbooks/mia/team/c-1.vcf' }, ctx)
    expect(card.data).toMatchObject({ contact: 'addressbooks/mia/team/c-1.vcf', emails: ['alice@example.com'], organization: 'Acme Corp' })

    await expect(run(contacts, 'contacts.read', { contact: 'addressbooks/mia/team/missing.vcf' }, ctx)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(contacts, 'contacts.read', { contact: 'addressbooks/mia/team/bad.vcf' }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('creates, updates, and deletes contacts with exact previews, conditional headers, and Radicale status codes', async () => {
    const store = new Map<string, { body: string; etag: string }>([
      ['/dav/addressbooks/mia/team/c-1.vcf', { body: CARD_1, etag: '"v1"' }],
    ])
    const server = await appServer(authed((request) => {
      if (request.method === 'PUT') {
        if (!request.path.startsWith('/dav/addressbooks/mia/team/')) {
          return { status: 409, body: 'Conflict in the request.' }
        }
        const existing = store.get(request.path)
        if (request.headers['if-none-match'] === '*' && existing !== undefined) {
          return { status: 412, body: 'Precondition failed.' }
        }
        if (request.headers['if-match'] !== undefined && existing?.etag !== request.headers['if-match']) {
          return { status: 412, body: 'Precondition failed.' }
        }
        const nextEtag = '"v-next"'
        store.set(request.path, { body: request.body.toString('utf8'), etag: nextEtag })
        return { status: existing === undefined ? 201 : 204, headers: { etag: nextEtag }, body: '' }
      }
      if (request.method === 'GET') {
        const entry = store.get(request.path)
        return entry === undefined ? undefined : { status: 200, headers: { 'content-type': 'text/vcard; charset=utf-8', etag: entry.etag }, body: entry.body }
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

    const ctx = appContext(contacts, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const created = await run(contacts, 'contacts.create', {
      addressBook: 'addressbooks/mia/team/',
      fullName: 'Clara Park',
      givenName: 'Clara',
      familyName: 'Park',
      emails: ['clara@example.com'],
      phones: ['+1-555-0199'],
      organization: 'Orbit Labs',
      title: 'Designer',
      note: 'Met at summit',
    }, ctx)
    expect(created.preview).toBe(
      'Create contact in addressbooks/mia/team/\nName: Clara Park\nEmails: clara@example.com\nPhones: +1-555-0199\nOrganization: Orbit Labs\nTitle: Designer\n\nMet at summit',
    )
    const createReq = server.received[0]
    expect(createReq?.method).toBe('PUT')
    expect(createReq?.headers['if-none-match']).toBe('*')
    expect(parseVCard(createReq?.body.toString('utf8') ?? '')).toMatchObject({
      fullName: 'Clara Park',
      emails: ['clara@example.com'],
      phones: ['+1-555-0199'],
      organization: 'Orbit Labs',
    })

    await expect(run(contacts, 'contacts.create', {
      addressBook: 'addressbooks/mia/missing/',
      fullName: 'Missing Book',
    }, ctx)).rejects.toMatchObject({ problem: 'rejected', status: 409 })

    await expect(run(contacts, 'contacts.update', {
      contact: 'addressbooks/mia/team/c-1.vcf',
      title: 'Stale',
      etag: '"wrong"',
    }, ctx)).rejects.toMatchObject({ problem: 'rejected', status: 412 })

    const updated = await run(contacts, 'contacts.update', {
      contact: 'addressbooks/mia/team/c-1.vcf',
      phones: ['+1-555-0999'],
      title: 'Staff Engineer',
    }, ctx)
    expect(updated.preview).toBe('Update contact addressbooks/mia/team/c-1.vcf\nPhones: +1-555-0999\nTitle: Staff Engineer')
    const updatePut = server.received.filter(req => req.method === 'PUT').at(-1)
    expect(updatePut?.headers['if-match']).toBe('"v1"')
    expect(parseVCard(updatePut?.body.toString('utf8') ?? '')).toMatchObject({
      uid: 'c-1',
      fullName: 'Alice, Chen; Jr.',
      phones: ['+1-555-0999'],
      title: 'Staff Engineer',
    })

    await expect(run(contacts, 'contacts.delete', { contact: 'addressbooks/mia/team/c-1.vcf', etag: '"wrong"' }, ctx)).rejects.toMatchObject({
      problem: 'rejected',
      status: 412,
    })

    const removed = await run(contacts, 'contacts.delete', { contact: 'addressbooks/mia/team/c-1.vcf', etag: '"v-next"' }, ctx)
    expect(removed.preview).toBe('Delete contact addressbooks/mia/team/c-1.vcf')
    expect(removed.data).toEqual({ contact: 'addressbooks/mia/team/c-1.vcf', deleted: true })
    expect(server.received.at(-1)?.method).toBe('DELETE')
    expect(server.received.at(-1)?.headers['if-match']).toBe('"v-next"')
  })

  it('rejects malformed XML multistatus responses with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(authed(() => ({ status: 207, body: '<html>broken' })))
    const ctx = appContext(contacts, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    await expect(run(contacts, 'addressbooks.list', {}, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views, result fields, contact draft, and address book scope against real CardDAV answers', async () => {
    const server = await appServer(authed((request) => {
      const base = discoveryRoutes(request)
      if (base !== undefined) return base
      if (request.method === 'PROPFIND' && request.path === '/dav/addressbooks/mia/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav" xmlns:CS="http://calendarserver.org/ns/">
            <D:response>
              <D:href>/dav/addressbooks/mia/team/</D:href>
              <D:propstat>
                <D:prop>
                  <D:displayname>Team</D:displayname>
                  <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
                  <C:addressbook-description>Workmates</C:addressbook-description>
                  <CS:getctag>t1</CS:getctag>
                </D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'REPORT' && request.path === '/dav/addressbooks/mia/team/') {
        return xml(`<?xml version="1.0"?>
          <D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
            <D:response>
              <D:href>/dav/addressbooks/mia/team/c-1.vcf</D:href>
              <D:propstat>
                <D:prop><D:getetag>"v1"</D:getetag><C:address-data>${CARD_1}</C:address-data></D:prop>
                <D:status>HTTP/1.1 200 OK</D:status>
              </D:propstat>
            </D:response>
          </D:multistatus>`)
      }
      if (request.method === 'GET' && request.path === '/dav/addressbooks/mia/team/c-1.vcf') {
        return { status: 200, headers: { 'content-type': 'text/vcard', etag: '"v1"' }, body: CARD_1 }
      }
      return undefined
    }))

    const ctx = appContext(contacts, { baseUrl: `${server.url}/dav`, values: { user: USER, password: PASS } })
    const presentation = contacts.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#0082c9')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items': return [view.title, ...(view.details ?? [])]
        case 'document': return [view.text, ...(view.title === undefined ? [] : [view.title])]
        default: return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry':
          return [
            draft.title,
            ...(draft.place === undefined ? [] : [draft.place]),
            ...(draft.text === undefined ? [] : [draft.text]),
            ...(draft.details ?? []),
          ]
        default:
          return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(contacts, view.operation, view.input, ctx)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'addressbooks.list': {},
      'contacts.search': {},
      'contacts.read': { contact: 'addressbooks/mia/team/c-1.vcf' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(contacts, opId, sampleInputs[opId], ctx)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {})).toEqual(['contacts.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = contacts.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'addressbooks.list', value: 'id', label: 'name', parameter: 'addressBook' })
    const allContacts = await run(contacts, 'contacts.search', {}, ctx)
    expect((allContacts.data as Array<Record<string, unknown>>)[0]?.['addressBook']).toBe('addressbooks/mia/team/')
  })
})

const RICH_CARD = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'UID:rich',
  'FN:Dr. Ana Maria Lopez',
  'N:Lopez;Ana;Maria\\;Luz;Dr.;PhD',
  'item1.EMAIL;TYPE=WORK,PREF:ana@work.example',
  'item1.X-ABLABEL:Office',
  'item2.TEL;TYPE=CELL:+1 (555) 010-0000',
  'item2.X-ABLABEL:Mobile',
  'TEL;TYPE=HOME:+1 555 010 1111',
  'ADR;TYPE=HOME:;;1 Main St;Springfield;;12345;US',
  'BDAY:1990-04-01',
  'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U',
  ' HRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL',
  'NOTE:Old note',
  'END:VCARD',
  '',
].join('\r\n')

describe('contact data safety', () => {
  it('rewrites only the changed vCard properties', () => {
    const edited = editVCard(RICH_CARD, { givenName: 'Anna', note: 'New note' })
    const changed = (from: string, to: string) => from.split('\r\n').filter(line => !to.split('\r\n').includes(line))
    expect(changed(RICH_CARD, edited)).toEqual(['N:Lopez;Ana;Maria\\;Luz;Dr.;PhD', 'NOTE:Old note'])
    expect(changed(edited, RICH_CARD)).toEqual(['N:Lopez;Anna;Maria\\;Luz;Dr.;PhD', 'NOTE:New note'])
  })

  it('keeps the parameters of list entries that stay and drops the label of a removed one', () => {
    const edited = editVCard(RICH_CARD, {
      emails: ['ana@work.example', 'ana@home.example'],
      phones: ['+1 555 010 1111'],
    })
    expect(edited).toContain('item1.EMAIL;TYPE=WORK,PREF:ana@work.example\r\nitem1.X-ABLABEL:Office')
    expect(edited).toContain('TEL;TYPE=HOME:+1 555 010 1111')
    expect(edited).toContain('EMAIL;TYPE=INTERNET:ana@home.example')
    expect(edited).not.toContain('item2.')
    const version4 = 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:v4\r\nFN:Bo\r\nTEL;VALUE=uri;TYPE=cell:tel:+15550100\r\nEND:VCARD\r\n'
    expect(editVCard(version4, { phones: ['+1-555-0100', '+15550199'] }))
      .toContain('TEL;VALUE=uri;TYPE=cell:tel:+1-555-0100\r\nTEL:+15550199\r\n')
    expect(editVCard(version4, { fullName: 'Bo Li' })).toContain('TEL;VALUE=uri;TYPE=cell:tel:+15550100')
  })

  it('updates a contact on the server without erasing its photo, address, and birthday', async () => {
    const server = await appServer(request => request.method === 'PUT'
      ? { status: 204 }
      : { status: 200, headers: { etag: '"c1"' }, body: RICH_CARD })
    const ctx = appContext(contacts, { baseUrl: server.url, values: { user: 'ana', password: 'x' } })
    await run(contacts, 'contacts.update', { contact: 'book/rich.vcf', title: 'Lead' }, ctx)
    const put = server.received.at(-1)
    expect(put?.headers['if-match']).toBe('"c1"')
    const body = put?.body.toString('utf8') ?? ''
    for (const line of RICH_CARD.split('\r\n')) expect(body).toContain(line)
    expect(body).toContain('TITLE:Lead')
  })
})
