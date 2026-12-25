import { createServer, type AddressInfo, type Socket } from 'node:net'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { AuthValues } from '@moonweaveai/orsus-experimental-integrations/types'
import { describe, expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { createMailApp, mail } from '../src/apps/mail.ts'
import { appContext, run } from './support/app-server.ts'
import { mailServer, type MailServerFixture } from './support/mail-server.ts'

async function listenTcp(onSocket: (socket: Socket) => void): Promise<{ readonly port: number; readonly sockets: Set<Socket> }> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {
      // Ignore peer reset errors when the client closes abruptly on abort or deadline.
    })
    socket.on('close', () => { sockets.delete(socket) })
    onSocket(socket)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  return { port: (server.address() as AddressInfo).port, sockets }
}

const USER = 'mia@example.com'
const PASSWORD = 'app-password-secret-99'

function creds(server: MailServerFixture, overrides: Partial<AuthValues> = {}): AuthValues {
  return {
    imapHost: '127.0.0.1',
    imapPort: String(server.imapPort),
    smtpHost: '127.0.0.1',
    smtpPort: String(server.smtpPort),
    user: USER,
    password: PASSWORD,
    tls: 'false',
    ...overrides,
  }
}

describe('mail', () => {
  it('satisfies the app definition contract and omits secrets from its displayed address', () => {
    expect(mail.id).toBe('mail')
    expect(mail.server.kind).toBe('fields')
    if (mail.server.kind === 'fields') {
      const addr = mail.server.address({ imapHost: 'imap.example.com', imapPort: '993', user: USER, password: PASSWORD })
      expect(addr).toBe('imap.example.com:993')
      expect(addr).not.toContain(PASSWORD)
    }
    expect(mail.operations.length).toBeGreaterThanOrEqual(5)
    for (const op of mail.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in, rejects wrong credentials as signed-out without leaking the password, and blocks non-localhost plain TLS', async () => {
    const server = await mailServer({
      user: USER,
      password: PASSWORD,
      inbox: [{
        from: 'boss@example.com',
        to: [USER],
        subject: 'Welcome',
        date: new Date('2026-12-24T09:00:00Z'),
        flags: [],
        body: 'Hello Mia',
      }],
    })
    const okCtx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server) })
    await expect(mail.check(okCtx)).resolves.toEqual({
      account: USER,
      detail: { en: '1 messages in INBOX', zh: '收件箱共 1 封邮件' },
    })

    const badPassword = 'wrong-secret-password-xyz'
    const badCtx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server, { password: badPassword }) })
    await expect(mail.check(badCtx)).rejects.toSatisfy((error: unknown) => {
      const err = error as { readonly problem?: string; readonly status?: number; readonly message?: string }
      return err.problem === 'signed-out' && err.status === 401 && !(err.message ?? '').includes(badPassword)
    })

    const remotePlain = appContext(mail, {
      baseUrl: 'http://127.0.0.1',
      values: creds(server, { imapHost: 'imap.remote.example', smtpHost: 'smtp.remote.example', tls: 'false' }),
    })
    await expect(mail.check(remotePlain)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  })

  it('lists mailboxes, searches messages with maxItems and more, reads a message, and reports 404 for missing UIDs', async () => {
    const server = await mailServer({
      user: USER,
      password: PASSWORD,
      inbox: [
        {
          from: 'billing@vendor.example',
          to: [USER],
          subject: 'Invoice #101',
          date: new Date('2026-12-20T08:00:00Z'),
          flags: ['\\Seen'],
          body: 'Invoice 101 details',
        },
        {
          from: 'billing@vendor.example',
          to: [USER],
          subject: 'Invoice #102',
          date: new Date('2026-12-21T08:00:00Z'),
          flags: [],
          body: 'Invoice 102 details',
        },
        {
          from: 'alice@example.com',
          to: [USER],
          cc: ['bob@example.com'],
          subject: 'Invoice #103',
          date: new Date('2026-12-22T08:00:00Z'),
          flags: [],
          body: 'Plain body for 103',
        },
      ],
    })

    const ctx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server), maxItems: 2 })
    const boxes = await run(mail, 'mailboxes.list', {}, ctx)
    expect(boxes.more).toBe(true)
    expect(boxes.data).toHaveLength(2)

    const found = await run(mail, 'messages.search', { mailbox: 'INBOX', query: 'Invoice' }, ctx)
    expect(found.more).toBe(true)
    expect(found.data).toMatchObject([
      { uid: 3, subject: 'Invoice #103', from: 'alice@example.com', seen: false },
      { uid: 2, subject: 'Invoice #102', from: 'billing@vendor.example', seen: false },
    ])

    const unreadFromBilling = await run(mail, 'messages.search', { mailbox: 'INBOX', from: 'billing', unseen: true }, ctx)
    expect(unreadFromBilling.more).toBe(false)
    expect(unreadFromBilling.data).toMatchObject([{ uid: 2, subject: 'Invoice #102' }])

    const full = await run(mail, 'messages.read', { mailbox: 'INBOX', uid: 3 }, ctx)
    expect(full.data).toMatchObject({
      uid: 3,
      mailbox: 'INBOX',
      from: 'alice@example.com',
      to: [USER],
      cc: ['bob@example.com'],
      subject: 'Invoice #103',
      body: 'Plain body for 103',
    })

    await expect(run(mail, 'messages.read', { mailbox: 'INBOX', uid: 999 }, ctx)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
    await expect(run(mail, 'messages.search', { mailbox: 'NoSuchFolder' }, ctx)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
    await expect(run(mail, 'messages.read', { mailbox: 'NoSuchFolder', uid: 1 }, ctx)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
  })

  it('decodes each body part with its own charset and encoded-word headers', async () => {
    const source = (type: string, encoding: string, body: Buffer): Buffer =>
      Buffer.concat([Buffer.from(`Content-Type: ${type}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n`, 'latin1'), body])
    // 中文 in GB18030, Привет in windows-1251, 日本 in ISO-2022-JP, café in ISO-8859-1.
    const chinese = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])
    const cases: readonly (readonly [string, Buffer])[] = [
      ['中文', source('text/plain; charset=gb18030', 'base64', Buffer.from(chinese.toString('base64')))],
      ['中文', source('text/plain; charset="GBK"', '8bit', chinese)],
      ['Привет', source('text/plain; charset=windows-1251', 'quoted-printable', Buffer.from('=CF=F0=E8=E2=E5=F2'))],
      ['日本', source('text/plain; charset=ISO-2022-JP', '7bit', Buffer.from('\x1b$BF|K\\\x1b(B', 'latin1'))],
      ['café', source('text/plain; charset=iso-8859-1', '8bit', Buffer.from([0x63, 0x61, 0x66, 0xe9]))],
      ['café', source('text/plain; charset=x-nobody-knows', '8bit', Buffer.from('café'))],
      ['café', source('text/plain; charset=us-ascii', '8bit', Buffer.from('café'))],
    ]
    const server = await mailServer({
      user: USER,
      password: PASSWORD,
      inbox: cases.map(([, rawBytes]) => ({
        from: 'a@example.com', to: [USER], subject: '=?GB2312?B?1tDOxA==?=', date: new Date('2026-12-22T08:00:00Z'), flags: [], body: '', rawBytes,
      })),
    })
    const ctx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server) })
    for (const [index, [body]] of cases.entries()) {
      const out = await run(mail, 'messages.read', { mailbox: 'INBOX', uid: index + 1 }, ctx)
      expect(out.data).toMatchObject({ body, subject: '中文' })
    }
  })

  it('auto-creates Drafts on TRYCREATE for fresh accounts, rejects missing custom draft mailboxes as 404, and normalizes CRLF bodies', async () => {
    const server = await mailServer({
      user: USER,
      password: PASSWORD,
      omitDefaultFolders: true,
      inbox: [{
        from: 'Billing Team <billing@vendor.example>',
        to: [USER],
        subject: 'Multiline notice',
        date: new Date('2026-12-24T08:00:00Z'),
        flags: [],
        body: 'Line one\r\nLine two',
      }],
    })
    const ctx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server) })

    // Fresh account has only INBOX before saving a draft.
    const initialBoxes = await run(mail, 'mailboxes.list', {}, ctx)
    expect(initialBoxes.data).toMatchObject([{ path: 'INBOX', name: 'INBOX' }])

    // Sender substring and display-name search use HEADER FROM rather than exact-address FROM.
    const byName = await run(mail, 'messages.search', { mailbox: 'INBOX', from: 'Billing Team' }, ctx)
    expect(byName.data).toMatchObject([{ uid: 1, subject: 'Multiline notice' }])

    // CRLF line endings from SMTP/RFC 5322 bodies normalize to LF.
    const readMsg = await run(mail, 'messages.read', { mailbox: 'INBOX', uid: 1 }, ctx)
    expect(readMsg.data).toMatchObject({ uid: 1, body: 'Line one\nLine two' })

    // Default Drafts folder is created on TRYCREATE and receives the draft with an RFC 5322 Date header.
    const drafted = await run(mail, 'drafts.create', {
      to: ['ann@example.com'],
      subject: 'First draft',
      body: 'Draft line 1\nDraft line 2',
    }, ctx)
    expect(drafted.data).toEqual({ mailbox: 'Drafts', uid: 1, subject: 'First draft' })
    expect(server.mailboxes.get('Drafts')?.messages[0]?.raw).toMatch(/^Date: /mu)
    await expect(run(mail, 'messages.read', { mailbox: 'Drafts', uid: 1 }, ctx)).resolves.toMatchObject({
      data: { mailbox: 'Drafts', uid: 1, subject: 'First draft', body: 'Draft line 1\nDraft line 2' },
    })

    // Non-default missing mailbox is not silently created and reports 404 not-found.
    await expect(run(mail, 'drafts.create', {
      mailbox: 'MissingCustomBox',
      to: ['ann@example.com'],
      subject: 'Should fail',
      body: 'Body',
    }, ctx)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    expect(server.mailboxes.has('MissingCustomBox')).toBe(false)

    // SMTP authentication failure on messages.send maps to signed-out (401).
    const badSmtpCtx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server, { password: 'wrong-smtp-password' }) })
    await expect(run(mail, 'messages.send', {
      to: ['ann@example.com'],
      subject: 'Auth check',
      body: 'Body',
    }, badSmtpCtx)).rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('saves a draft with exact preview and sends an email via SMTP with exact preview', async () => {
    const server = await mailServer({ user: USER, password: PASSWORD })
    const ctx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server) })

    const drafted = await run(mail, 'drafts.create', {
      to: ['ann@example.com'],
      cc: ['leo@example.com'],
      subject: 'Project update',
      body: 'Draft body text.',
      inReplyTo: '<prev-1@example.com>',
    }, ctx)
    expect(drafted.preview).toBe(
      'Save draft in Drafts\nTo: ann@example.com\nCc: leo@example.com\nSubject: Project update\nIn-Reply-To: <prev-1@example.com>\n\nDraft body text.',
    )
    expect(drafted.data).toEqual({ mailbox: 'Drafts', uid: 1, subject: 'Project update' })
    const draftBox = server.mailboxes.get('Drafts')
    expect(draftBox?.messages).toHaveLength(1)
    expect(draftBox?.messages[0]?.flags).toEqual(['\\Draft'])
    expect(draftBox?.messages[0]?.raw).toContain('In-Reply-To: <prev-1@example.com>')

    const sent = await run(mail, 'messages.send', {
      to: ['ann@example.com'],
      cc: ['leo@example.com'],
      subject: 'Ship it',
      body: 'Ready to launch.',
    }, ctx)
    expect(sent.preview).toBe('Send email\nTo: ann@example.com\nCc: leo@example.com\nSubject: Ship it\n\nReady to launch.')
    expect(sent.data).toMatchObject({ to: ['ann@example.com'], subject: 'Ship it' })
    expect(server.sent).toHaveLength(1)
    expect(server.sent[0]?.from).toBe(USER)
    expect(server.sent[0]?.to).toEqual(['ann@example.com', 'leo@example.com'])
    expect(server.sent[0]?.raw).toContain('Subject: Ship it')
    expect(server.sent[0]?.raw).toContain('Ready to launch.')
  })

  it('reports INTEGRATION_BAD_ANSWER when IMAP omits UIDVALIDITY or APPENDUID', async () => {
    const server = await mailServer({ user: USER, password: PASSWORD })
    const ctx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server) })

    server.corruptStatus = true
    await expect(mail.check(ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    server.corruptStatus = false

    server.omitAppendUid = true
    await expect(run(mail, 'drafts.create', {
      to: ['ann@example.com'],
      subject: 'No UID',
      body: 'Body',
    }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls only new messages by UID and resets cursor cleanly when UIDVALIDITY changes', async () => {
    const server = await mailServer({
      user: USER,
      password: PASSWORD,
      uidValidity: 42,
      inbox: [{
        from: 'old@example.com',
        to: [USER],
        subject: 'Old message',
        date: new Date('2026-12-20T10:00:00Z'),
        flags: ['\\Seen'],
        body: 'Already here',
      }],
    })
    const ctx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server) })

    const first = await mail.events?.poll?.(ctx, undefined)
    expect(first).toEqual({ events: [], cursor: '42:1' })

    server.deliver('INBOX', {
      from: 'new@example.com',
      to: [USER],
      subject: 'Fresh arrival',
      date: new Date('2026-12-24T12:00:00Z'),
      flags: [],
      body: 'New message body',
    })
    const second = await mail.events?.poll?.(ctx, first?.cursor)
    expect(second?.cursor).toBe('42:2')
    expect(second?.events).toMatchObject([{
      id: 'message.received/INBOX/42/2',
      trigger: 'message.received',
      title: 'Fresh arrival',
      subject: 'new@example.com',
      actor: 'new@example.com',
      data: { mailbox: 'INBOX', uid: 2, from: 'new@example.com', subject: 'Fresh arrival', snippet: 'New message body' },
    }])

    const third = await mail.events?.poll?.(ctx, second?.cursor)
    expect(third).toEqual({ events: [], cursor: '42:2' })

    // Simulate mailbox rebuild with a new UIDVALIDITY.
    const inbox = server.mailboxes.get('INBOX')
    if (inbox !== undefined) inbox.uidValidity = 99
    const reset = await mail.events?.poll?.(ctx, second?.cursor)
    expect(reset).toEqual({ events: [], cursor: '99:2' })
  })

  it('matches presentation views, result fields, mail drafts, and folder scope against real IMAP answers', async () => {
    const server = await mailServer({
      user: USER,
      password: PASSWORD,
      inbox: [{
        from: 'billing@vendor.example',
        to: [USER],
        subject: 'Invoice #104',
        date: new Date('2026-12-24T08:00:00Z'),
        flags: [],
        body: 'Invoice 104 body',
      }],
    })
    const ctx = appContext(mail, { baseUrl: 'http://127.0.0.1', values: creds(server) })
    const presentation = mail.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#54bcab')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.state === undefined ? [] : [view.state.field]),
            ...(view.person === undefined ? [] : [view.person]),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.tags === undefined ? [] : [view.tags]),
            ...(view.url === undefined ? [] : [view.url]),
            ...(view.group === undefined ? [] : [view.group]),
          ]
        case 'document':
          return [view.text, ...(view.title === undefined ? [] : [view.title]), ...(view.url === undefined ? [] : [view.url])]
        default:
          return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'mail': return [draft.to, draft.subject, draft.text]
        case 'message': return [...draft.to, draft.text]
        case 'entry':
          return [
            draft.title, ...(draft.place === undefined ? [] : [draft.place]),
            ...(draft.text === undefined ? [] : [draft.text]), ...(draft.details ?? []),
          ]
        case 'event': return [draft.title, draft.start, ...(draft.end === undefined ? [] : [draft.end]), ...(draft.place === undefined ? [] : [draft.place])]
      }
    }

    for (const view of presentation.views) {
      const out = await run(mail, view.operation, view.input, ctx)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'mailboxes.list': {},
      'messages.search': { mailbox: 'INBOX' },
      'messages.read': { mailbox: 'INBOX', uid: 1 },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(mail, opId, sampleInputs[opId], ctx)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['drafts.create', 'messages.send'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = mail.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'mailboxes.list', value: 'path', label: 'name', parameter: 'mailbox' })
    if (presentation.scope !== undefined) {
      const choices = await run(mail, presentation.scope.operation, presentation.scope.input, ctx)
      const first = Array.isArray(choices.data) ? choices.data[0] as Record<string, unknown> : undefined
      expect(first?.[presentation.scope.value]).toBeDefined()
      if (presentation.scope.label !== undefined) expect(first?.[presentation.scope.label]).toBeDefined()
    }
  })

  it('closes an authenticated IMAP socket without waiting for LOGOUT when aborted mid-command', async () => {
    const { promise: statusEntered, resolve: markStatusEntered } = Promise.withResolvers<undefined>()
    const { promise: socketClosed, resolve: markSocketClosed } = Promise.withResolvers<undefined>()
    let logoutSeen = false
    const stalled = await listenTcp((socket) => {
      socket.on('close', () => { markSocketClosed(undefined) })
      socket.write('* OK IMAP4rev1 Service Ready\r\n')
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        let nl = buf.indexOf('\r\n')
        while (nl !== -1) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 2)
          const tag = line.split(' ')[0] ?? 'A1'
          const upper = line.toUpperCase()
          if (upper.includes('CAPABILITY')) {
            socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK CAPABILITY\r\n`)
          } else if (upper.includes('LOGIN')) {
            socket.write(`${tag} OK LOGIN\r\n`)
          } else if (upper.includes('STATUS')) {
            markStatusEntered(undefined)
          } else if (upper.includes('LOGOUT')) {
            logoutSeen = true
          } else {
            socket.write(`${tag} OK completed\r\n`)
          }
          nl = buf.indexOf('\r\n')
        }
      })
    })

    const abort = new AbortController()
    const ctx = appContext(mail, {
      baseUrl: `127.0.0.1:${stalled.port}`,
      signal: abort.signal,
      values: {
        imapHost: '127.0.0.1',
        imapPort: String(stalled.port),
        smtpHost: '127.0.0.1',
        smtpPort: String(stalled.port),
        user: USER,
        password: PASSWORD,
        tls: 'false',
      },
    })
    const checkPromise = mail.check(ctx)
    await statusEntered
    abort.abort()

    const outcome = await Promise.race([
      checkPromise.then(() => ({ kind: 'resolved' as const }), (error: unknown) => ({ kind: 'rejected' as const, error })),
      new Promise<{ readonly kind: 'hung' }>(resolve => setTimeout(() => { resolve({ kind: 'hung' }) }, 1_000)),
    ])
    expect(outcome.kind).toBe('rejected')
    if (outcome.kind === 'rejected') {
      expect(outcome.error).toMatchObject({ code: 'INTEGRATION_CANCELLED' })
    }
    expect(logoutSeen).toBe(false)
    await socketClosed
  })

  it('enforces the total operation deadline when an IMAP server trickles keepalive lines', async () => {
    const { promise: socketClosed, resolve: markSocketClosed } = Promise.withResolvers<undefined>()
    const intervals = new Set<ReturnType<typeof setInterval>>()
    onTestFinished(() => {
      for (const timer of intervals) clearInterval(timer)
    })
    const trickling = await listenTcp((socket) => {
      socket.on('close', () => { markSocketClosed(undefined) })
      socket.write('* OK IMAP4rev1 Service Ready\r\n')
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        let nl = buf.indexOf('\r\n')
        while (nl !== -1) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 2)
          const tag = line.split(' ')[0] ?? 'A1'
          const upper = line.toUpperCase()
          if (upper.includes('CAPABILITY')) {
            socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK CAPABILITY\r\n`)
          } else if (upper.includes('LOGIN')) {
            socket.write(`${tag} OK LOGIN\r\n`)
          } else if (upper.includes('STATUS')) {
            const timer = setInterval(() => {
              if (!socket.destroyed) socket.write('* OK still working\r\n')
            }, 25)
            intervals.add(timer)
            socket.once('close', () => {
              clearInterval(timer)
              intervals.delete(timer)
            })
          } else if (!upper.includes('LOGOUT')) {
            socket.write(`${tag} OK completed\r\n`)
          }
          nl = buf.indexOf('\r\n')
        }
      })
    })

    const boundedMail = createMailApp({ operationTimeoutMs: 120 })
    const ctx = appContext(boundedMail, {
      baseUrl: `127.0.0.1:${trickling.port}`,
      values: {
        imapHost: '127.0.0.1',
        imapPort: String(trickling.port),
        smtpHost: '127.0.0.1',
        smtpPort: String(trickling.port),
        user: USER,
        password: PASSWORD,
        tls: 'false',
      },
    })
    const checkPromise = boundedMail.check(ctx)
    const outcome = await Promise.race([
      checkPromise.then(() => ({ kind: 'resolved' as const }), (error: unknown) => ({ kind: 'rejected' as const, error })),
      new Promise<{ readonly kind: 'hung' }>(resolve => setTimeout(() => { resolve({ kind: 'hung' }) }, 2_000)),
    ])
    expect(outcome.kind).toBe('rejected')
    if (outcome.kind === 'rejected') {
      expect(outcome.error).toMatchObject({ code: 'INTEGRATION_FAILED', problem: 'unreachable' })
    }
    await socketClosed
  })

  it('blocks cloud metadata, link-local, and DNS-resolved metadata IMAP and SMTP hosts', async () => {
    const blockedHosts = [
      '169.254.169.254',
      '169.254.170.2',
      '[::ffff:169.254.169.254]',
      'fe80::1',
      '100.100.100.200',
      'fd00:ec2::254',
      'metadata.google.internal',
    ]
    for (const host of blockedHosts) {
      const imapCtx = appContext(mail, {
        baseUrl: `${host}:993`,
        values: { imapHost: host, smtpHost: '127.0.0.1', user: USER, password: PASSWORD, tls: 'true' },
      })
      await expect(mail.check(imapCtx), `expected IMAP ${host} to be rejected`).rejects.toMatchObject({
        code: 'INTEGRATION_INVALID_INPUT',
      })
      const smtpCtx = appContext(mail, {
        baseUrl: '127.0.0.1:993',
        values: { imapHost: '127.0.0.1', smtpHost: host, user: USER, password: PASSWORD, tls: 'true' },
      })
      await expect(mail.check(smtpCtx), `expected SMTP ${host} to be rejected`).rejects.toMatchObject({
        code: 'INTEGRATION_INVALID_INPUT',
      })
    }

    const reboundMail = createMailApp({ resolveHost: async () => ['169.254.169.254'] })
    const reboundImap = appContext(reboundMail, {
      baseUrl: 'imap.rebind.example:993',
      values: { imapHost: 'imap.rebind.example', smtpHost: '127.0.0.1', user: USER, password: PASSWORD, tls: 'true' },
    })
    await expect(reboundMail.check(reboundImap)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    const reboundSmtp = appContext(reboundMail, {
      baseUrl: '127.0.0.1:993',
      values: { imapHost: '127.0.0.1', smtpHost: 'smtp.rebind.example', user: USER, password: PASSWORD, tls: 'true' },
    })
    await expect(reboundMail.check(reboundSmtp)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  })
})
