/**
 * Mail (IMAP / SMTP) against a real local GreenMail server. Runs only when `MAIL_IMAP`, `MAIL_SMTP`, `MAIL_USER`, and
 * `MAIL_PASSWORD` are set.
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { AuthValues } from '@moonweaveai/orsus-experimental-integrations/types'
import { ImapFlow } from 'imapflow'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { mail } from '../../src/apps/mail.ts'
import { appContext, dataOf, run } from '../support/app-server.ts'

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

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function splitHostPort(raw: string): { readonly host: string; readonly port: string } {
  const trimmed = raw.trim()
  const colon = trimmed.lastIndexOf(':')
  if (colon <= 0) return { host: trimmed, port: '' }
  return { host: trimmed.slice(0, colon), port: trimmed.slice(colon + 1) }
}

interface MailboxRow {
  readonly path: string
  readonly name: string
  readonly specialUse: string
}

interface MessageSummaryRow {
  readonly uid: number
  readonly mailbox: string
  readonly messageId: string
  readonly from: string
  readonly to: readonly string[]
  readonly cc: readonly string[]
  readonly subject: string
  readonly date: string
  readonly seen: boolean
}

interface MessageBodyRow extends MessageSummaryRow {
  readonly body: string
}

const configured = env('MAIL_IMAP') !== '' && env('MAIL_SMTP') !== '' && env('MAIL_USER') !== '' && env('MAIL_PASSWORD') !== ''

describe.skipIf(!configured)('a real Mail server (GreenMail)', () => {
  const imapEndpoint = splitHostPort(env('MAIL_IMAP'))
  const smtpEndpoint = splitHostPort(env('MAIL_SMTP'))
  const user = env('MAIL_USER')
  const password = env('MAIL_PASSWORD')

  const context = (overrides: Partial<AuthValues> = {}, maxItems = 50) =>
    appContext(mail, {
      baseUrl: `http://${imapEndpoint.host}`,
      values: {
        imapHost: imapEndpoint.host,
        imapPort: imapEndpoint.port,
        smtpHost: smtpEndpoint.host,
        smtpPort: smtpEndpoint.port,
        user,
        password,
        tls: 'false',
        ...overrides,
      },
      maxItems,
    })

  async function withAdminImap<T>(work: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = new ImapFlow({
      host: imapEndpoint.host,
      port: Number(imapEndpoint.port),
      secure: false,
      doSTARTTLS: false,
      auth: { user, pass: password },
      logger: false,
      disableAutoIdle: true,
    })
    client.on('error', () => {
      // Surface connection errors through active commands instead of unhandled events.
    })
    await client.connect()
    try {
      return await work(client)
    } finally {
      try {
        await client.logout()
      } catch (_logoutError: unknown) {
        // Force-close if the test server dropped during teardown.
        client.close()
      }
    }
  }

  it('checks sign-in, covers every read and write, slicing, not-found, presentation, and polling', async () => {
    const stamp = Date.now()
    const createdInboxUids: number[] = []
    let createdDraftsFolder = false
    const createdDraftUids: number[] = []

    // 1. Sign-in accepted and refused (wrong password, unknown user, empty password, SMTP auth rejection).
    const checked = await mail.check(context())
    expect(checked.account).toBe(user)
    expect(checked.detail?.en).toMatch(/^\d+ messages in INBOX$/u)
    expect(checked.detail?.zh).toMatch(/^收件箱共 \d+ 封邮件$/u)

    const wrongPassword = `wrong-mail-password-${stamp}`
    await expect(mail.check(context({ password: wrongPassword }))).rejects.toSatisfy((error: unknown) => {
      const err = error as { readonly problem?: string; readonly status?: number; readonly message?: string }
      return err.problem === 'signed-out' && err.status === 401 && !(err.message ?? '').includes(wrongPassword)
    })
    await expect(mail.check(context({ user: `unknown-${stamp}@example.test` }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
    await expect(mail.check(context({ password: '' }))).rejects.toMatchObject({
      code: 'INTEGRATION_INVALID_INPUT',
    })
    await expect(run(mail, 'mailboxes.list', {}, context({ password: wrongPassword }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
    await expect(run(mail, 'messages.send', {
      to: [user],
      subject: `Auth reject ${stamp}`,
      body: 'Should not send',
    }, context({ password: wrongPassword }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })

    try {
      // 2. Initial mailboxes.list and not-found checks before creating content.
      const initialBoxes = await run(mail, 'mailboxes.list', {}, context())
      expect(initialBoxes.more).toBe(false)
      const initialBoxRows = initialBoxes.data as object[] as readonly MailboxRow[]
      expect(initialBoxRows).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'INBOX', name: 'INBOX' })]))
      const hadDraftsInitially = initialBoxRows.some(box => box.path === 'Drafts')

      await expect(run(mail, 'messages.read', { mailbox: 'INBOX', uid: 999_999 }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })

      // 3. Send emails via SMTP (`messages.send`) and read back via `messages.search` and `messages.read`.
      const asciiSubject = `Orsus ASCII ${stamp}`
      const asciiBody = `First line for ${stamp}\nSecond line plain`
      const sentAscii = await run(mail, 'messages.send', {
        to: [user],
        subject: asciiSubject,
        body: asciiBody,
      }, context())
      expect(sentAscii.preview).toBe(`Send email\nTo: ${user}\nSubject: ${asciiSubject}\n\n${asciiBody}`)
      const sentAsciiData = dataOf<{ readonly messageId: string; readonly to: readonly string[]; readonly subject: string }>(sentAscii)
      expect(sentAsciiData.messageId).not.toBe('')
      expect(sentAsciiData.to).toEqual([user])
      expect(sentAsciiData.subject).toBe(asciiSubject)

      const utf8Subject = `Orsus UTF-8 测试 Café ${stamp}`
      const utf8Body = `Line 1 = 100% (${stamp})\nEmoji 🚀 & 中文\nLine 3`
      const ccAddress = `cc-${stamp}@example.test`
      const sentUtf8 = await run(mail, 'messages.send', {
        to: [user],
        cc: [ccAddress],
        subject: utf8Subject,
        body: utf8Body,
        inReplyTo: sentAsciiData.messageId,
      }, context())
      expect(sentUtf8.preview).toBe(
        `Send email\nTo: ${user}\nCc: ${ccAddress}\nSubject: ${utf8Subject}\nIn-Reply-To: ${sentAsciiData.messageId}\n\n${utf8Body}`,
      )
      const sentUtf8Data = sentUtf8.data as { readonly messageId: string }
      expect(sentUtf8Data.messageId).not.toBe('')

      const emptySubject = `Orsus EmptyBody ${stamp}`
      await run(mail, 'messages.send', { to: [user], subject: emptySubject, body: '' }, context())

      const largeSubject = `Orsus LargeBody ${stamp}`
      const largeBody = 'L'.repeat(20_100)
      await run(mail, 'messages.send', { to: [user], subject: largeSubject, body: largeBody }, context())

      // Search INBOX by stamp, subject, UTF-8 subject, text query, sender substrings, unseen, and since.
      const byStamp = await run(mail, 'messages.search', { mailbox: 'INBOX', query: String(stamp) }, context())
      expect(byStamp.more).toBe(false)
      const inboxRows = byStamp.data as object[] as readonly MessageSummaryRow[]
      expect(inboxRows).toHaveLength(4)
      for (const row of inboxRows) createdInboxUids.push(row.uid)
      // Verify descending UID order.
      expect(inboxRows.map(row => row.uid)).toEqual([...inboxRows.map(row => row.uid)].sort((left, right) => right - left))

      const asciiSummary = inboxRows.find(row => row.subject === asciiSubject)
      const utf8Summary = inboxRows.find(row => row.subject === utf8Subject)
      const emptySummary = inboxRows.find(row => row.subject === emptySubject)
      const largeSummary = inboxRows.find(row => row.subject === largeSubject)
      expect(asciiSummary).toBeDefined()
      expect(utf8Summary).toBeDefined()
      expect(emptySummary).toBeDefined()
      expect(largeSummary).toBeDefined()
      if (asciiSummary === undefined || utf8Summary === undefined || emptySummary === undefined || largeSummary === undefined) return

      // Read back each delivered email and verify fields, CRLF->LF normalization, UTF-8 QP decoding, and 20,000-char clipping.
      const readAscii = await run(mail, 'messages.read', { mailbox: 'INBOX', uid: asciiSummary.uid }, context())
      expect(readAscii.data).toMatchObject({
        uid: asciiSummary.uid,
        mailbox: 'INBOX',
        messageId: sentAsciiData.messageId,
        from: user,
        to: [user],
        cc: [],
        subject: asciiSubject,
        seen: false,
        body: asciiBody,
      })
      expect(dataOf<MessageBodyRow>(readAscii).date).toMatch(/^\d{4}-\d{2}-\d{2}T/u)

      // Confirm messages.read uses read-only EXAMINE and does not mark the message \Seen.
      await expect(run(mail, 'messages.read', { mailbox: 'INBOX', uid: asciiSummary.uid }, context())).resolves.toMatchObject({
        data: { uid: asciiSummary.uid, seen: false },
      })

      const readUtf8 = await run(mail, 'messages.read', { mailbox: 'INBOX', uid: utf8Summary.uid }, context())
      expect(readUtf8.data).toMatchObject({
        uid: utf8Summary.uid,
        mailbox: 'INBOX',
        messageId: sentUtf8Data.messageId,
        from: user,
        to: [user],
        cc: [ccAddress],
        subject: utf8Subject,
        seen: false,
        body: utf8Body,
      })

      const readEmpty = await run(mail, 'messages.read', { mailbox: 'INBOX', uid: emptySummary.uid }, context())
      expect(readEmpty.data).toMatchObject({ uid: emptySummary.uid, subject: emptySubject, body: '' })

      const readLarge = await run(mail, 'messages.read', { mailbox: 'INBOX', uid: largeSummary.uid }, context())
      const largeData = dataOf<MessageBodyRow>(readLarge)
      expect(largeData.body.length).toBe(20_000)
      expect(largeData.body.endsWith('…')).toBe(true)

      // Search filters: subject (ASCII + UTF-8), from (full, local substring, domain substring, uppercase), since, and unseen.
      const byUtf8Subject = await run(mail, 'messages.search', { mailbox: 'INBOX', subject: `测试 Café ${stamp}` }, context())
      expect((byUtf8Subject.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)).toEqual([utf8Summary.uid])

      const [userLocal = '', userDomain = ''] = user.split('@')
      for (const fromNeedle of [user, userLocal, userDomain, userLocal.toUpperCase()]) {
        const byFrom = await run(mail, 'messages.search', {
          mailbox: 'INBOX',
          from: fromNeedle,
          subject: asciiSubject,
        }, context())
        expect((byFrom.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid), `from=${fromNeedle}`).toEqual([asciiSummary.uid])
      }

      const byBodyQuery = await run(mail, 'messages.search', { mailbox: 'INBOX', query: 'Second line plain' }, context())
      expect((byBodyQuery.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)).toContain(asciiSummary.uid)

      const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
      const bySinceHit = await run(mail, 'messages.search', {
        mailbox: 'INBOX',
        subject: asciiSubject,
        since: yesterdayIso,
      }, context())
      expect((bySinceHit.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)).toEqual([asciiSummary.uid])

      const futureIso = new Date(Date.now() + 86_400_000 * 3).toISOString().slice(0, 10)
      await expect(run(mail, 'messages.search', { mailbox: 'INBOX', since: futureIso }, context())).resolves.toEqual({
        more: false,
        data: [],
      })
      await expect(run(mail, 'messages.search', { mailbox: 'INBOX', since: 'not-a-date' }, context())).rejects.toMatchObject({
        code: 'INTEGRATION_INVALID_INPUT',
      })

      // Mark one message \Seen so unseen: true proves it excludes read messages.
      await withAdminImap(async (client) => {
        const lock = await client.getMailboxLock('INBOX', { readOnly: false })
        try {
          await client.messageFlagsAdd(String(asciiSummary.uid), ['\\Seen'], { uid: true })
        } finally {
          lock.release()
        }
      })
      const unseenOnly = await run(mail, 'messages.search', { mailbox: 'INBOX', query: String(stamp), unseen: true }, context())
      const unseenUids = (unseenOnly.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)
      expect(unseenUids).not.toContain(asciiSummary.uid)
      expect(unseenUids).toContain(utf8Summary.uid)

      // No-match search returns empty list.
      await expect(run(mail, 'messages.search', { mailbox: 'INBOX', subject: `NoMatch-${stamp}-xyz` }, context())).resolves.toEqual({
        more: false,
        data: [],
      })

      // 4. Save drafts (`drafts.create`), including auto-creation of Drafts on fresh GreenMail, and read back.
      const draftSubject = `Orsus Draft 测试 ${stamp}`
      const draftBody = `Draft body for ${stamp}\nSecond draft line 中文 🚀`
      const draftCreated = await run(mail, 'drafts.create', {
        to: [user],
        cc: [ccAddress],
        subject: draftSubject,
        body: draftBody,
        inReplyTo: sentAsciiData.messageId,
      }, context())
      if (!hadDraftsInitially) createdDraftsFolder = true
      expect(draftCreated.preview).toBe(
        `Save draft in Drafts\nTo: ${user}\nCc: ${ccAddress}\nSubject: ${draftSubject}\nIn-Reply-To: ${sentAsciiData.messageId}\n\n${draftBody}`,
      )
      const draftData = draftCreated.data as { readonly mailbox: string; readonly uid: number; readonly subject: string }
      expect(draftData.mailbox).toBe('Drafts')
      expect(draftData.uid).toBeGreaterThan(0)
      expect(draftData.subject).toBe(draftSubject)
      createdDraftUids.push(draftData.uid)

      // Read back Drafts via mailboxes.list (also testing maxItems: 1 slicing across INBOX + Drafts), search, and read.
      const boxesAfterDraft = await run(mail, 'mailboxes.list', {}, context())
      expect(boxesAfterDraft.more).toBe(false)
      expect(boxesAfterDraft.data).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'INBOX', name: 'INBOX' }),
        expect.objectContaining({ path: 'Drafts', name: 'Drafts' }),
      ]))
      const oneBox = await run(mail, 'mailboxes.list', {}, context({}, 1))
      expect(oneBox.more).toBe(true)
      expect(oneBox.data).toHaveLength(1)

      const draftSearch = await run(mail, 'messages.search', { mailbox: 'Drafts', query: `Draft body for ${stamp}` }, context())
      expect(draftSearch.data).toEqual([expect.objectContaining({ uid: draftData.uid, mailbox: 'Drafts', subject: draftSubject })])

      const draftRead = await run(mail, 'messages.read', { mailbox: 'Drafts', uid: draftData.uid }, context())
      expect(draftRead.data).toMatchObject({
        uid: draftData.uid,
        mailbox: 'Drafts',
        from: user,
        to: [user],
        cc: [ccAddress],
        subject: draftSubject,
        body: draftBody,
      })
      expect(dataOf<MessageBodyRow>(draftRead).date).toMatch(/^\d{4}-\d{2}-\d{2}T/u)

      // Empty-body draft round-trip (Drafts already exists).
      const emptyDraft = await run(mail, 'drafts.create', {
        to: [user],
        subject: `Orsus EmptyDraft ${stamp}`,
        body: '',
      }, context())
      const emptyDraftUid = (emptyDraft.data as { readonly uid: number }).uid
      createdDraftUids.push(emptyDraftUid)
      await expect(run(mail, 'messages.read', { mailbox: 'Drafts', uid: emptyDraftUid }, context())).resolves.toMatchObject({
        data: { mailbox: 'Drafts', uid: emptyDraftUid, body: '' },
      })

      // 5. Not-found paths (missing UID in non-empty mailbox, missing mailbox on search/read/drafts.create).
      const missingFolder = `NoSuchMailbox-${stamp}`
      await expect(run(mail, 'messages.read', { mailbox: 'INBOX', uid: 999_999 }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(mail, 'messages.search', { mailbox: missingFolder }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(mail, 'messages.read', { mailbox: missingFolder, uid: 1 }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(mail, 'drafts.create', {
        mailbox: missingFolder,
        to: [user],
        subject: 'Missing box',
        body: 'Should reject',
      }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      const boxesAfterMissing = await run(mail, 'mailboxes.list', {}, context())
      expect((boxesAfterMissing.data as object[] as readonly MailboxRow[]).map(box => box.path)).not.toContain(missingFolder)

      // 6. Slicing across >50 items (52 drafts in Drafts): maxItems=2, default maxItems=50, exact 52, and 100.
      const bulkToken = `OrsusBulk-${stamp}`
      const bulkUids: number[] = []
      const batchSize = 4
      for (let start = 1; start <= 52; start += batchSize) {
        const batch = Array.from({ length: Math.min(batchSize, 53 - start) }, (_, offset) => start + offset)
        const results = await Promise.all(batch.map(async (index) => {
          const out = await run(mail, 'drafts.create', {
            to: [user],
            subject: `${bulkToken} #${String(index).padStart(2, '0')}`,
            body: `Bulk draft ${index}`,
          }, context())
          return (out.data as { readonly uid: number }).uid
        }))
        bulkUids.push(...results)
      }
      createdDraftUids.push(...bulkUids)
      const sortedBulkDesc = [...bulkUids].sort((left, right) => right - left)

      const twoPage = await run(mail, 'messages.search', { mailbox: 'Drafts', subject: bulkToken }, context({}, 2))
      expect(twoPage.more).toBe(true)
      expect((twoPage.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)).toEqual(sortedBulkDesc.slice(0, 2))

      const fiftyPage = await run(mail, 'messages.search', { mailbox: 'Drafts', subject: bulkToken }, context({}, 50))
      expect(fiftyPage.more).toBe(true)
      expect((fiftyPage.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)).toEqual(sortedBulkDesc.slice(0, 50))

      const exactPage = await run(mail, 'messages.search', { mailbox: 'Drafts', subject: bulkToken }, context({}, 52))
      expect(exactPage.more).toBe(false)
      expect((exactPage.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)).toEqual(sortedBulkDesc)

      const allPage = await run(mail, 'messages.search', { mailbox: 'Drafts', subject: bulkToken }, context({}, 100))
      expect(allPage.more).toBe(false)
      expect((allPage.data as object[] as readonly MessageSummaryRow[]).map(row => row.uid)).toEqual(sortedBulkDesc)

      // 7. Presentation: live views, every read result form, draft schemas, and scope list against live GreenMail.
      const { presentation } = mail
      expect(presentation).toBeDefined()
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(mail, view.operation, view.input, context())
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          const rows = Array.isArray(out.data) ? out.data : [out.data]
          expect(rows.length, `live view ${view.id} returned no rows`).toBeGreaterThan(0)
          if (form !== undefined) {
            for (const field of resultFields(form)) {
              expect(readField(rows[0], field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
            if (form.kind === 'items' && form.state !== undefined) {
              const stateVal = String(readField(rows[0], form.state.field))
              expect(form.state.values[stateVal], `view ${view.id} unknown state ${stateVal}`).toBeDefined()
            }
          }
        }

        const sampleInputs: Readonly<Record<string, unknown>> = {
          'mailboxes.list': {},
          'messages.search': { mailbox: 'INBOX' },
          'messages.read': { mailbox: 'INBOX', uid: utf8Summary.uid },
        }
        expect(Object.keys(presentation.results).toSorted()).toEqual(Object.keys(sampleInputs).toSorted())
        for (const [opId, form] of Object.entries(presentation.results)) {
          const out = await run(mail, opId, sampleInputs[opId], context())
          const row: unknown = Array.isArray(out.data) ? (out.data as readonly unknown[])[0] : out.data
          expect(row, `${opId} returned no row`).toBeDefined()
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }

        for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
          const op = mail.operations.find(item => item.id === opId)
          expect(op, `missing draft operation ${opId}`).toBeDefined()
          if (op !== undefined && draft.kind === 'mail') {
            const schema = z.toJSONSchema(op.input, { io: 'input' }) as { readonly properties?: Record<string, unknown> }
            for (const field of [draft.to, draft.subject, draft.text]) {
              expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
            }
          }
        }

        expect(presentation.scope).toBeDefined()
        if (presentation.scope !== undefined) {
          const choices = await run(mail, presentation.scope.operation, presentation.scope.input, context())
          expect(Array.isArray(choices.data)).toBe(true)
          const rows = choices.data as readonly unknown[]
          expect(rows.length).toBeGreaterThanOrEqual(2)
          const values = rows.map(row => readField(row, presentation.scope?.value ?? ''))
          expect(values).toEqual(expect.arrayContaining(['INBOX', 'Drafts']))
          if (presentation.scope.label !== undefined) {
            for (const row of rows) expect(readField(row, presentation.scope.label)).toBeDefined()
          }
          // Passing a scope value into a scoped operation succeeds.
          const scopedSearch = await run(mail, 'messages.search', { [presentation.scope.parameter]: 'Drafts' }, context())
          expect(Array.isArray(scopedSearch.data) && scopedSearch.data.length > 0).toBe(true)
        }
      }

      // 8. Changes for automations (`events.poll`): first poll empty, then only new items, then nothing.
      const poll = mail.events?.poll
      expect(poll).toBeTypeOf('function')
      if (poll !== undefined) {
        const first = await poll(context(), undefined)
        expect(first.events).toEqual([])
        expect(first.cursor).toMatch(/^\d+:\d+$/u)
        const [uidValidity = ''] = first.cursor.split(':')

        const pollSubject1 = `Orsus Poll One ${stamp}`
        const pollBody1 = `Fresh arrival body ${stamp}`
        await run(mail, 'messages.send', { to: [user], subject: pollSubject1, body: pollBody1 }, context())

        const second = await poll(context(), first.cursor)
        expect(second.events).toHaveLength(1)
        const event1 = second.events[0]
        expect(event1).toBeDefined()
        if (event1 !== undefined) {
          const uid1 = event1.data['uid'] as number
          createdInboxUids.push(uid1)
          expect(event1).toMatchObject({
            id: `message.received/INBOX/${uidValidity}/${uid1}`,
            trigger: 'message.received',
            title: pollSubject1,
            subject: user,
            actor: user,
            data: {
              mailbox: 'INBOX',
              uid: uid1,
              from: user,
              subject: pollSubject1,
              snippet: pollBody1,
            },
          })
          expect(event1.at).toBeGreaterThan(0)
          expect(event1.data['date']).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
          expect(second.cursor).toBe(`${uidValidity}:${uid1}`)
        }

        const third = await poll(context(), second.cursor)
        expect(third).toEqual({ events: [], cursor: second.cursor })

        // Two consecutive arrivals return in ascending UID order with long snippet clipped to 200 chars.
        const pollSubject2 = `Orsus Poll Two ${stamp}`
        const pollSubject3 = `Orsus Poll Three ${stamp}`
        await run(mail, 'messages.send', { to: [user], subject: pollSubject2, body: 'Second arrival' }, context())
        await run(mail, 'messages.send', { to: [user], subject: pollSubject3, body: 'S'.repeat(250) }, context())

        const fourth = await poll(context(), third.cursor)
        expect(fourth.events).toHaveLength(2)
        const [ev2, ev3] = fourth.events
        expect(ev2?.title).toBe(pollSubject2)
        expect(ev3?.title).toBe(pollSubject3)
        const uid2 = ev2?.data['uid'] as number
        const uid3 = ev3?.data['uid'] as number
        expect(uid3).toBeGreaterThan(uid2)
        createdInboxUids.push(uid2, uid3)
        const snippet3 = ev3?.data['snippet'] as string
        expect(snippet3.length).toBe(200)
        expect(snippet3.endsWith('…')).toBe(true)
        expect(fourth.cursor).toBe(`${uidValidity}:${uid3}`)

        const fifth = await poll(context(), fourth.cursor)
        expect(fifth).toEqual({ events: [], cursor: fourth.cursor })

        // Mismatched UIDVALIDITY resets cursor cleanly without replaying old mail.
        const reset = await poll(context(), '1:0')
        expect(reset).toEqual({ events: [], cursor: `${uidValidity}:${uid3}` })
      }
    } finally {
      await withAdminImap(async (client) => {
        if (createdInboxUids.length > 0) {
          try {
            const lock = await client.getMailboxLock('INBOX', { readOnly: false })
            try {
              await client.messageDelete(createdInboxUids, { uid: true })
            } finally {
              lock.release()
            }
          } catch (_cleanupError: unknown) {
            // Best-effort cleanup so a prior assertion failure is not masked.
          }
        }
        if (createdDraftsFolder) {
          try {
            await client.mailboxDelete('Drafts')
          } catch (_cleanupError: unknown) {
            // Best-effort cleanup so a prior assertion failure is not masked.
          }
        } else if (createdDraftUids.length > 0) {
          try {
            const lock = await client.getMailboxLock('Drafts', { readOnly: false })
            try {
              await client.messageDelete(createdDraftUids, { uid: true })
            } finally {
              lock.release()
            }
          } catch (_cleanupError: unknown) {
            // Best-effort cleanup so a prior assertion failure is not masked.
          }
        }
      })
    }
  })
})
