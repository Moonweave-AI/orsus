/**
 * Contacts (CardDAV) against a real local Radicale server. Runs only when `DAV_URL`, `DAV_USER`, and `DAV_PASSWORD` are
 * set (the account needs one address book named `People`).
 */

import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { contacts } from '../../src/apps/contacts.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function draftFields(draft: DraftView): readonly string[] {
  switch (draft.kind) {
    case 'message': return [...draft.to, draft.text]
    case 'mail': return [draft.to, draft.subject, draft.text]
    case 'entry': return [draft.title, ...present(draft.place), ...present(draft.text), ...(draft.details ?? [])]
    case 'event': return [draft.title, draft.start, ...present(draft.end), ...present(draft.place)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

interface AddressBookRow {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly ctag: string
}

interface CreatedContactRow {
  readonly contact: string
  readonly uid: string
  readonly fullName: string
  readonly etag?: string
}

interface ListedContactRow {
  readonly addressBook: string
  readonly contact: string
  readonly uid: string
  readonly fullName: string
  readonly givenName: string
  readonly familyName: string
  readonly emails: readonly string[]
  readonly phones: readonly string[]
  readonly organization: string
  readonly title: string
  readonly note: string
  readonly etag?: string
}

describe.skipIf(env('DAV_URL') === '' || env('DAV_USER') === '' || env('DAV_PASSWORD') === '')('a real CardDAV server', () => {
  const baseUrl = () => env('DAV_URL').replace(/\/+$/u, '')
  const context = (user = env('DAV_USER'), password = env('DAV_PASSWORD'), maxItems = 50, url = baseUrl()) =>
    appContext(contacts, { baseUrl: url, values: { user, password }, maxItems })

  it('checks sign-in, covers every read and write, filtering, slicing, not-found, and presentation', async () => {
    // Sign-in accepted (root discovery and direct home URL) and refused (wrong password, unknown user).
    const checked = await contacts.check(context())
    expect(checked.account).toBe(env('DAV_USER'))
    expect(checked.detail?.en).toMatch(/^\d+ address books$/u)
    expect(checked.detail?.zh).toMatch(/^\d+ 个通讯录$/u)

    const directHomeUrl = `${baseUrl()}/${encodeURIComponent(env('DAV_USER'))}`
    const checkedHome = await contacts.check(context(undefined, undefined, 50, directHomeUrl))
    expect(checkedHome).toEqual(checked)

    await expect(contacts.check(context(env('DAV_USER'), 'wrong-password-check'))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
    await expect(contacts.check(context('nonexistent-user-check', env('DAV_PASSWORD')))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })

    // addressbooks.list discovers People and excludes non-addressbook collections (such as the Team calendar).
    const listedBooks = await run(contacts, 'addressbooks.list', {}, context())
    const books = listedBooks.data as object[] as readonly AddressBookRow[]
    const people = books.find(item => item.name === 'People')
    expect(people, 'expected an address book named "People"').toBeDefined()
    if (people === undefined) return
    expect(people.id.endsWith('/')).toBe(true)
    expect(people.ctag).not.toBe('')
    expect(books.some(item => item.name === 'Team')).toBe(false)

    // Empty REPORT addressbook-query must return an empty list (Radicale sends self-closing <multistatus xmlns="DAV:" />).
    const emptyAll = await run(contacts, 'contacts.search', {}, context())
    expect(emptyAll).toEqual({ data: [], more: false })
    const emptyBook = await run(contacts, 'contacts.search', { addressBook: people.id.replace(/\/+$/u, '') }, context())
    expect(emptyBook).toEqual({ data: [], more: false })
    const emptyFiltered = await run(contacts, 'contacts.search', { addressBook: people.id, query: 'no-such-contact' }, context())
    expect(emptyFiltered).toEqual({ data: [], more: false })

    // CardDAV contacts intentionally defines no automation events (no polling or webhook).
    expect(contacts.events).toBeUndefined()

    const stamp = Date.now()
    const createdPaths = new Set<string>()
    const track = (path: string): string => {
      createdPaths.add(path)
      return path
    }

    try {
      // contacts.create: rich contact with quotes, apostrophes, backslashes, commas, semicolons, XML chars, CJK >75-octet folding,
      // multiple emails and phones.
      const richFullName = `Alice, Chen; "Jr." & <Lead> \\ ${stamp} ${'测'.repeat(20)}`
      const richGivenName = 'Alice, A; \\1'
      const richFamilyName = 'Chen, C; \\2'
      const richEmails = [`alice.${stamp}@example.com`, `alice.work.${stamp}@example.org`]
      const richPhones = ['+1-555-0101', '+44 20 7946 0958']
      const richOrg = `Acme; Labs, Inc. & Co \\ HQ ${stamp}`
      const richTitle = 'Lead, Staff; Engineer & "VP" <R&D>'
      const richNote = `Line 1\nLine 2 with "quotes", 'apos', \\slash\\, ;semi;, ,comma,, & <xml> and UTF-8 folding 联系人备注 ${'你'.repeat(35)}`

      const createdRich = await run(contacts, 'contacts.create', {
        addressBook: people.id,
        fullName: richFullName,
        givenName: richGivenName,
        familyName: richFamilyName,
        emails: richEmails,
        phones: richPhones,
        organization: richOrg,
        title: richTitle,
        note: richNote,
      }, context())
      expect(createdRich.preview).toBe([
        `Create contact in ${people.id}`,
        `Name: ${richFullName}`,
        `Emails: ${richEmails.join(', ')}`,
        `Phones: ${richPhones.join(', ')}`,
        `Organization: ${richOrg}`,
        `Title: ${richTitle}`,
        '',
        richNote,
      ].join('\n'))
      const richRow = createdRich.data as object as CreatedContactRow
      track(richRow.contact)
      expect(richRow.uid).not.toBe('')
      expect(richRow.fullName).toBe(richFullName)
      expect(richRow.etag).toBeTruthy()

      // Read back via contacts.read.
      const readRich = await run(contacts, 'contacts.read', { contact: richRow.contact }, context())
      expect(readRich.data).toMatchObject({
        addressBook: people.id,
        contact: richRow.contact,
        uid: richRow.uid,
        fullName: richFullName,
        givenName: richGivenName,
        familyName: richFamilyName,
        emails: richEmails,
        phones: richPhones,
        organization: richOrg,
        title: richTitle,
        note: richNote,
        etag: richRow.etag,
      })

      // contacts.create: minimal contact (addressBook without trailing slash) + read back.
      const minimalName = `Bob Lin ${stamp}`
      const createdMinimal = await run(contacts, 'contacts.create', {
        addressBook: people.id.replace(/\/+$/u, ''),
        fullName: minimalName,
      }, context())
      expect(createdMinimal.preview).toBe(`Create contact in ${people.id.replace(/\/+$/u, '')}\nName: ${minimalName}`)
      const minimalRow = createdMinimal.data as object as CreatedContactRow
      track(minimalRow.contact)

      const readMinimal = await run(contacts, 'contacts.read', { contact: minimalRow.contact }, context())
      expect(readMinimal.data).toMatchObject({
        addressBook: people.id,
        contact: minimalRow.contact,
        uid: minimalRow.uid,
        fullName: minimalName,
        givenName: '',
        familyName: '',
        emails: [],
        phones: [],
        organization: '',
        title: '',
        note: '',
        etag: minimalRow.etag,
      })

      // contacts.create: long note (>2,000 chars) is clipped to 2,000 chars on read.
      const longNoteName = `Clara LongNote ${stamp}`
      const longNote = `${'N'.repeat(2_100)}END`
      const createdLong = await run(contacts, 'contacts.create', {
        addressBook: people.id,
        fullName: longNoteName,
        emails: [`clara.${stamp}@beta.net`],
        phones: ['+1-555-867-5309'],
        organization: `Beta Studio ${stamp}`,
        note: longNote,
      }, context())
      const longRow = createdLong.data as object as CreatedContactRow
      track(longRow.contact)

      const readLong = await run(contacts, 'contacts.read', { contact: longRow.contact }, context())
      const readLongData = readLong.data as object as ListedContactRow
      expect(readLongData.note).toHaveLength(2_000)
      expect(readLongData.note.endsWith('…')).toBe(true)

      // contacts.search: unfiltered across all books, without trailing slash, whitespace-only query, sorting, and maxItems slicing.
      const searchedAll = await run(contacts, 'contacts.search', {}, context())
      const allRows = searchedAll.data as object[] as readonly ListedContactRow[]
      expect(allRows.map(row => row.contact)).toEqual(expect.arrayContaining([richRow.contact, minimalRow.contact, longRow.contact]))
      expect(allRows.every(row => row.addressBook === people.id)).toBe(true)
      expect(allRows.find(row => row.contact === richRow.contact)).toMatchObject({
        addressBook: people.id,
        contact: richRow.contact,
        uid: richRow.uid,
        fullName: richFullName,
        givenName: richGivenName,
        familyName: richFamilyName,
        emails: richEmails,
        phones: richPhones,
        organization: richOrg,
        title: richTitle,
        note: richNote,
        etag: richRow.etag,
      })

      const searchedNoSlash = await run(contacts, 'contacts.search', {
        addressBook: people.id.replace(/\/+$/u, ''),
        query: '   ',
      }, context())
      const noSlashContacts = (searchedNoSlash.data as object[] as readonly ListedContactRow[]).map(row => row.contact)
      expect(noSlashContacts).toEqual(allRows.map(row => row.contact))

      const searchedSliced = await run(contacts, 'contacts.search', { addressBook: people.id }, context(undefined, undefined, 1))
      expect(searchedSliced.more).toBe(true)
      expect(searchedSliced.data).toHaveLength(1)

      // contacts.search: server-side filtering across FN, EMAIL, TEL, ORG (case-insensitive, XML chars, CJK, punctuation) and miss.
      const byFn = await run(contacts, 'contacts.search', { addressBook: people.id, query: '& <lead>' }, context())
      expect((byFn.data as object[] as readonly ListedContactRow[]).map(row => row.contact)).toEqual([richRow.contact])

      const byCjk = await run(contacts, 'contacts.search', { addressBook: people.id, query: '测测' }, context())
      expect((byCjk.data as object[] as readonly ListedContactRow[]).map(row => row.contact)).toEqual([richRow.contact])

      const byEmail = await run(contacts, 'contacts.search', { addressBook: people.id, query: `alice.work.${stamp}@example.org` }, context())
      expect((byEmail.data as object[] as readonly ListedContactRow[]).map(row => row.contact)).toEqual([richRow.contact])

      const byPhone = await run(contacts, 'contacts.search', { addressBook: people.id, query: '7946 0958' }, context())
      expect((byPhone.data as object[] as readonly ListedContactRow[]).map(row => row.contact)).toEqual([richRow.contact])

      const byOrg = await run(contacts, 'contacts.search', { addressBook: people.id, query: `beta studio ${stamp}` }, context())
      expect((byOrg.data as object[] as readonly ListedContactRow[]).map(row => row.contact)).toEqual([longRow.contact])

      const byMiss = await run(contacts, 'contacts.search', { addressBook: people.id, query: `zzzz-no-match-${stamp}` }, context())
      expect(byMiss).toEqual({ data: [], more: false })

      // Presentation: all live views, result forms, drafts, and scope list against real server data.
      const { presentation } = contacts
      expect(presentation).toBeDefined()
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(contacts, view.operation, view.input, context())
          expect(Array.isArray(out.data) && out.data.length > 0, `view ${view.id} returned no rows`).toBe(true)
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          if (form !== undefined) {
            const row = (out.data as readonly unknown[])[0]
            for (const field of resultFields(form)) {
              expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
          }
        }

        const readResults: Readonly<Record<string, unknown>> = {
          'addressbooks.list': listedBooks.data,
          'contacts.search': searchedAll.data,
          'contacts.read': readRich.data,
        }
        for (const [opId, form] of Object.entries(presentation.results)) {
          const data = readResults[opId]
          const row: unknown = Array.isArray(data) ? (data as readonly unknown[])[0] : data
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }

        for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
          const op = contacts.operations.find(item => item.id === opId)
          expect(op, `missing operation ${opId}`).toBeDefined()
          if (op !== undefined) {
            const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
            for (const field of draftFields(draft)) {
              expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
            }
          }
        }

        const { scope } = presentation
        expect(scope).toBeDefined()
        if (scope !== undefined) {
          const choices = await run(contacts, scope.operation, scope.input, context())
          const rows = choices.data as readonly unknown[]
          expect(rows.length).toBeGreaterThan(0)
          for (const row of rows) {
            expect(readField(row, scope.value)).toBeDefined()
            if (scope.label !== undefined) expect(readField(row, scope.label)).toBeDefined()
          }
          expect(rows.map(row => readField(row, scope.value))).toContain(people.id)
        }
      }

      // contacts.update: stale ETag rejected (412), partial update preserves UID and unchanged fields,
      // and clearing update wipes optional fields.
      await expect(run(contacts, 'contacts.update', {
        contact: richRow.contact,
        title: 'Should fail',
        etag: '"stale-etag"',
      }, context())).rejects.toMatchObject({ problem: 'rejected', status: 412 })

      const updatedPartial = await run(contacts, 'contacts.update', {
        contact: richRow.contact,
        phones: ['+1-555-0999'],
        title: 'Principal Engineer',
      }, context())
      expect(updatedPartial.preview).toBe(
        `Update contact ${richRow.contact}\nPhones: +1-555-0999\nTitle: Principal Engineer`,
      )
      const partialRow = updatedPartial.data as object as CreatedContactRow
      expect(partialRow.uid).toBe(richRow.uid)
      expect(partialRow.etag).toBeTruthy()
      expect(partialRow.etag).not.toBe(richRow.etag)

      const readPartial = await run(contacts, 'contacts.read', { contact: richRow.contact }, context())
      expect(readPartial.data).toMatchObject({
        contact: richRow.contact,
        uid: richRow.uid,
        fullName: richFullName,
        givenName: richGivenName,
        familyName: richFamilyName,
        emails: richEmails,
        phones: ['+1-555-0999'],
        organization: richOrg,
        title: 'Principal Engineer',
        note: richNote,
        etag: partialRow.etag,
      })

      const clearedName = `Alice Cleared ${stamp}`
      const updatedCleared = await run(contacts, 'contacts.update', {
        contact: richRow.contact,
        fullName: clearedName,
        givenName: '',
        familyName: '',
        emails: [],
        phones: [],
        organization: '',
        title: '',
        note: '',
        etag: partialRow.etag,
      }, context())
      expect(updatedCleared.preview).toBe([
        `Update contact ${richRow.contact}`,
        `Name: ${clearedName}`,
        'Given name: ',
        'Family name: ',
        'Emails: ',
        'Phones: ',
        'Organization: ',
        'Title: ',
        '',
        '',
      ].join('\n'))
      const clearedRow = updatedCleared.data as object as CreatedContactRow
      expect(clearedRow.uid).toBe(richRow.uid)
      expect(clearedRow.etag).toBeTruthy()
      expect(clearedRow.etag).not.toBe(partialRow.etag)

      const readCleared = await run(contacts, 'contacts.read', { contact: richRow.contact }, context())
      expect(readCleared.data).toMatchObject({
        contact: richRow.contact,
        uid: richRow.uid,
        fullName: clearedName,
        givenName: '',
        familyName: '',
        emails: [],
        phones: [],
        organization: '',
        title: '',
        note: '',
        etag: clearedRow.etag,
      })

      // contacts.delete: stale ETag rejected (412), matching ETag deletes and subsequent read returns 404.
      await expect(run(contacts, 'contacts.delete', {
        contact: richRow.contact,
        etag: '"stale-etag"',
      }, context())).rejects.toMatchObject({ problem: 'rejected', status: 412 })

      const deletedRich = await run(contacts, 'contacts.delete', {
        contact: richRow.contact,
        etag: clearedRow.etag,
      }, context())
      expect(deletedRich.preview).toBe(`Delete contact ${richRow.contact}`)
      expect(deletedRich.data).toEqual({ contact: richRow.contact, deleted: true })
      createdPaths.delete(richRow.contact)

      await expect(run(contacts, 'contacts.read', { contact: richRow.contact }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })

      // Not-found paths across reads, updates, deletes, and missing address books.
      const missingContact = `${people.id}does-not-exist-${stamp}.vcf`
      const missingBook = `${env('DAV_USER')}/no-such-book-${stamp}/`
      await expect(run(contacts, 'contacts.read', { contact: missingContact }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(contacts, 'contacts.update', { contact: missingContact, fullName: 'Missing' }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(contacts, 'contacts.delete', { contact: missingContact }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(contacts, 'contacts.search', { addressBook: missingBook }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(contacts, 'contacts.create', {
        addressBook: missingBook,
        fullName: 'Should fail',
      }, context())).rejects.toMatchObject({ problem: 'rejected', status: 409 })

      // Large result set (>50 items) to verify sorting and maxItems slicing (more: true / more: false).
      const bulkPrefix = `Bulk ${stamp}-`
      const bulkCount = 52
      for (let index = 0; index < bulkCount; index++) {
        const res = await run(contacts, 'contacts.create', {
          addressBook: people.id,
          fullName: `${bulkPrefix}${String(index + 1).padStart(2, '0')}`,
          emails: [`bulk-${index + 1}@example.com`],
        }, context())
        track((res.data as object as CreatedContactRow).contact)
      }

      const pagedBulk = await run(contacts, 'contacts.search', { addressBook: people.id, query: bulkPrefix }, context(undefined, undefined, 50))
      const pagedRows = pagedBulk.data as object[] as readonly ListedContactRow[]
      expect(pagedBulk.more).toBe(true)
      expect(pagedRows).toHaveLength(50)
      expect(new Set(pagedRows.map(row => row.uid)).size).toBe(50)
      expect(pagedRows[0]?.fullName).toBe(`${bulkPrefix}01`)
      expect(pagedRows[49]?.fullName).toBe(`${bulkPrefix}50`)

      const allBulk = await run(contacts, 'contacts.search', { addressBook: people.id, query: bulkPrefix }, context(undefined, undefined, 100))
      const allBulkRows = allBulk.data as object[] as readonly ListedContactRow[]
      expect(allBulk.more).toBe(false)
      expect(allBulkRows).toHaveLength(bulkCount)
      expect(allBulkRows[51]?.fullName).toBe(`${bulkPrefix}52`)
    } finally {
      for (const path of [...createdPaths]) {
        try {
          await run(contacts, 'contacts.delete', { contact: path }, context())
        } catch (error: unknown) {
          // Best-effort cleanup of test contacts.
          void error
        }
      }
    }
  })
})
