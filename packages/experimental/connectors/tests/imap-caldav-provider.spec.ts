import { EventEmitter } from 'node:events'
import { createServer } from 'node:net'
import { Context } from '@moonweaveai/cordis'
import type {
  AppendResponseObject,
  FetchMessageObject,
  ImapFlowOptions,
  MailboxLockObject,
  MailboxObject,
  SearchObject,
  StatusObject,
} from 'imapflow'
import type { SendMailOptions, SentMessageInfo, SMTPTransportOptions } from 'nodemailer'
import type { DAVCalendarObject, DAVResponse } from 'tsdav'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  apply as applyProvider,
  buildIcsEvent,
  createImapCaldavTransports,
  createImapCaldavTransportsPlugin,
  ImapFlowTransport,
  name as providerPluginName,
  NodemailerSmtpTransport,
  parseIcsEvent,
  redactSecrets,
  resolveImapCaldavProviderConfig,
  TsdavCalDavTransport,
  updateAttendeePartstat,
  type ImapFlowClient,
  type NodemailerClient,
  type TsdavClient,
  type TsdavClientOptions,
} from '../src/imap-caldav-provider.ts'
import type { ServerEndpoint } from '../src/imap-caldav.ts'
import type { EventInput, MailDraftInput } from '../src/types.ts'

// ---- Typed fake wire clients ----

class MockImapClient extends EventEmitter implements ImapFlowClient {
  mailbox: MailboxObject | false = false
  connected = false
  closed = 0
  loggedOut = 0
  noopCalls = 0
  lockReleases = 0
  connectError: unknown
  logoutError: unknown
  statusResult: StatusObject | false = { path: 'INBOX', uidValidity: 42n, uidNext: 15 }
  nextMailbox: MailboxObject | false = {
    path: 'INBOX',
    delimiter: '/',
    flags: new Set(['\\Seen']),
    uidValidity: 42n,
    uidNext: 15,
    exists: 3,
  }
  searchResult: number[] | false | undefined = [11, 12]
  searchCalls: Array<{ query: SearchObject; uid?: boolean }> = []
  fetchAllResult: FetchMessageObject[] = []
  fetchAllCalls: Array<{ range: unknown; uid?: boolean }> = []
  fetchOneResult: FetchMessageObject | false = false
  appendResult: AppendResponseObject | false = { destination: 'Drafts', uid: 99 }
  appendCalls: Array<{ path: string | string[]; content: string; flags?: string[] }> = []
  deleteResult = true
  deleteCalls: Array<{ range: unknown; uid?: boolean }> = []
  idleResult: boolean | undefined = undefined
  idleError: Error | undefined
  idleStarted = false
  private idleResolve: ((value: boolean | undefined) => void) | undefined
  private idleReject: ((reason: unknown) => void) | undefined
  holdIdle = false

  async connect(): Promise<void> {
    if (this.connectError !== undefined) throw this.connectError
    this.connected = true
  }

  async logout(): Promise<void> {
    this.loggedOut += 1
    if (this.logoutError !== undefined) throw this.logoutError
    this.connected = false
  }

  close(): void {
    this.closed += 1
    this.connected = false
  }

  async noop(): Promise<void> {
    this.noopCalls += 1
    this.finishIdle(undefined)
  }

  async status(): Promise<StatusObject | false> {
    return this.statusResult
  }

  async getMailboxLock(path: string | string[]): Promise<MailboxLockObject> {
    const resolved = Array.isArray(path) ? path.join('/') : path
    this.mailbox = this.nextMailbox === false ? false : { ...this.nextMailbox, path: resolved }
    return {
      path: resolved,
      release: () => { this.lockReleases += 1 },
    }
  }

  idle(): Promise<boolean | undefined> {
    this.idleStarted = true
    if (this.idleError !== undefined) return Promise.reject(this.idleError)
    if (!this.holdIdle) return Promise.resolve(this.idleResult)
    return new Promise<boolean | undefined>((resolve, reject) => {
      this.idleResolve = resolve
      this.idleReject = reject
    })
  }

  finishIdle(value: boolean | undefined): void {
    const resolve = this.idleResolve
    this.idleResolve = undefined
    this.idleReject = undefined
    resolve?.(value)
  }

  failIdle(error: unknown): void {
    const reject = this.idleReject
    this.idleResolve = undefined
    this.idleReject = undefined
    reject?.(error)
  }

  async search(query: SearchObject, options?: { uid?: boolean }): Promise<number[] | false | undefined> {
    this.searchCalls.push({ query, ...options?.uid === undefined ? {} : { uid: options.uid } })
    return this.searchResult
  }

  async fetchAll(range: unknown, _query: unknown, options?: { uid?: boolean }): Promise<FetchMessageObject[]> {
    this.fetchAllCalls.push({ range, ...options?.uid === undefined ? {} : { uid: options.uid } })
    return this.fetchAllResult
  }

  async fetchOne(): Promise<FetchMessageObject | false> {
    return this.fetchOneResult
  }

  async append(path: string | string[], content: string | Buffer | Uint8Array, flags?: string[]): Promise<AppendResponseObject | false> {
    this.appendCalls.push({ path, content: typeof content === 'string' ? content : Buffer.from(content).toString('utf8'), ...flags === undefined ? {} : { flags } })
    return this.appendResult
  }

  async messageDelete(range: unknown, options?: { uid?: boolean }): Promise<boolean> {
    this.deleteCalls.push({ range, ...options?.uid === undefined ? {} : { uid: options.uid } })
    return this.deleteResult
  }
}

class MockSmtpClient implements NodemailerClient {
  sent: SendMailOptions[] = []
  closed = 0
  result: SentMessageInfo = {
    envelope: { from: 'owner@example.com', to: ['ann@example.com'] },
    messageId: '<msg-1@example.com>',
    accepted: ['ann@example.com'],
    rejected: [],
  }
  sendError: unknown
  sendDelay: Promise<void> | undefined

  async sendMail(options: SendMailOptions): Promise<SentMessageInfo> {
    this.sent.push(options)
    if (this.sendDelay !== undefined) await this.sendDelay
    if (this.sendError !== undefined) throw this.sendError
    return this.result
  }

  close(): void {
    this.closed += 1
  }
}

class MockCalDavClient implements TsdavClient {
  syncResponses: DAVResponse[] = []
  syncCalls: Array<{ url: string; syncToken?: string }> = []
  multiGetResponses: DAVResponse[] = []
  multiGetCalls: Array<{ objectUrls?: string[] }> = []
  fetchedObjects: DAVCalendarObject[] = []
  createResponse: Response = new Response('', { status: 201, headers: { location: '/dav/owner/ev-1.ics' } })
  created: Array<{ filename: string; iCalString: string }> = []
  updateResponse: Response = new Response(null, { status: 204 })
  updated: DAVCalendarObject[] = []
  error: unknown

  async syncCollection(params: { url: string; syncToken?: string }): Promise<DAVResponse[]> {
    this.syncCalls.push({ url: params.url, ...params.syncToken === undefined ? {} : { syncToken: params.syncToken } })
    if (this.error !== undefined) throw this.error
    return this.syncResponses
  }

  async calendarMultiGet(params: { objectUrls?: string[] }): Promise<DAVResponse[]> {
    this.multiGetCalls.push({ ...params.objectUrls === undefined ? {} : { objectUrls: params.objectUrls } })
    return this.multiGetResponses
  }

  async fetchCalendarObjects(): Promise<DAVCalendarObject[]> {
    if (this.error !== undefined) throw this.error
    return this.fetchedObjects
  }

  async createCalendarObject(params: { iCalString: string; filename: string }): Promise<Response> {
    this.created.push({ filename: params.filename, iCalString: params.iCalString })
    if (this.error !== undefined) throw this.error
    return this.createResponse
  }

  async updateCalendarObject(params: { calendarObject: DAVCalendarObject }): Promise<Response> {
    this.updated.push(params.calendarObject)
    if (this.error !== undefined) throw this.error
    return this.updateResponse
  }
}

function fetchedMsg(uid: number, source: string, overrides: Partial<FetchMessageObject> = {}): FetchMessageObject {
  return {
    seq: uid,
    uid,
    envelope: {
      from: [{ address: 'ann@example.com' }],
      to: [{ address: 'owner@example.com' }],
      cc: [{ address: 'cc@example.com' }],
      subject: `Subject ${uid}`,
      messageId: `<${uid}@example.com>`,
      date: new Date('2026-12-03T10:05:00.000Z'),
    },
    source: Buffer.from(source, 'utf8'),
    ...overrides,
  }
}

const SAMPLE_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:ev-1',
  'SUMMARY:Weekly\\, Planning\\; Sync',
  'LOCATION:Room 4\\\\B',
  'DESCRIPTION:Line 1\\nLine 2',
  'DTSTART:20261205T090000Z',
  'DTEND:20261205T100000Z',
  'ORGANIZER:mailto:boss@example.com',
  'ATTENDEE;CN=Owner;PARTSTAT=TENTATIVE:mailto:owner@example.com',
  'ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@example.com',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

const signal = new AbortController().signal
const defaultSpec = resolveImapCaldavProviderConfig()

let activeCtx: Context | undefined
afterEach(async () => {
  await activeCtx?.fiber.dispose()
  activeCtx = undefined
})

// ---- Configuration & redaction ----

describe('provider config and secret redaction', () => {
  it('resolves defaults and accepts explicit overrides', () => {
    expect(resolveImapCaldavProviderConfig()).toEqual({
      connectTimeoutMs: 30_000,
      socketTimeoutMs: 60_000,
      requestTimeoutMs: 30_000,
      maxMessageBytes: 4_194_304,
      requireStartTls: true,
      rejectUnauthorized: true,
      snippetChars: 200,
    })
    expect(resolveImapCaldavProviderConfig({
      connectTimeoutMs: 5_000,
      socketTimeoutMs: 10_000,
      requestTimeoutMs: 8_000,
      maxMessageBytes: 65_536,
      requireStartTls: false,
      rejectUnauthorized: false,
      snippetChars: 80,
    })).toEqual({
      connectTimeoutMs: 5_000,
      socketTimeoutMs: 10_000,
      requestTimeoutMs: 8_000,
      maxMessageBytes: 65_536,
      requireStartTls: false,
      rejectUnauthorized: false,
      snippetChars: 80,
    })
  })

  it('rejects out-of-range settings with CONNECTOR_CONFIG_INVALID', () => {
    expect(() => resolveImapCaldavProviderConfig({ connectTimeoutMs: 100 })).toThrow('connectTimeoutMs')
    expect(() => resolveImapCaldavProviderConfig({ maxMessageBytes: 100 })).toThrow('maxMessageBytes')
    expect(() => resolveImapCaldavProviderConfig({ snippetChars: 4 })).toThrow('snippetChars')
  })

  it('scrubs secret values from error text', () => {
    expect(redactSecrets('auth failed for s3cr3t/pw!', ['s3cr3t/pw!', ''])).toBe('auth failed for [redacted]')
  })
})

// ---- ImapFlowTransport ----

describe('ImapFlowTransport', () => {
  it('reads mailbox status and reports missing status', async () => {
    const client = new MockImapClient()
    const imap = new ImapFlowTransport(client, defaultSpec, ['pw!'])
    expect(await imap.status('INBOX', signal)).toEqual({ uidValidity: '42', uidNext: 15 })

    client.statusResult = false
    await expect(imap.status('INBOX', signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
  })

  it('fetches messages since a UID, honors UIDVALIDITY changes, and handles empty results', async () => {
    const client = new MockImapClient()
    const imap = new ImapFlowTransport(client, defaultSpec, ['pw!'])

    // UIDVALIDITY changed
    expect(await imap.fetchSince('INBOX', '99', 10, 10, signal)).toEqual({
      status: 'uidvalidity-changed',
      uidValidity: '42',
      uidNext: 15,
    })

    // Limit <= 0 or caught up
    expect(await imap.fetchSince('INBOX', '42', 10, 0, signal)).toEqual({ status: 'ok', messages: [] })
    expect(await imap.fetchSince('INBOX', '42', 14, 10, signal)).toEqual({ status: 'ok', messages: [] })

    // Search returns empty or only UIDs <= afterUid
    client.searchResult = false
    expect(await imap.fetchSince('INBOX', '42', 10, 10, signal)).toEqual({ status: 'ok', messages: [] })
    client.searchResult = [9, 10]
    expect(await imap.fetchSince('INBOX', '42', 10, 10, signal)).toEqual({ status: 'ok', messages: [] })

    // Normal fetch returns oldest first, capped at limit
    client.searchResult = [13, 11, 12]
    client.fetchAllResult = [
      fetchedMsg(12, 'Content-Type: text/plain\r\n\r\nSecond message'),
      fetchedMsg(11, 'Content-Type: text/plain\r\n\r\nFirst message'),
    ]
    const fetched = await imap.fetchSince('INBOX', '42', 10, 2, signal)
    expect(fetched.status).toBe('ok')
    if (fetched.status === 'ok') {
      expect(fetched.messages.map(m => m.uid)).toEqual([11, 12])
      expect(fetched.messages[0]?.body).toBe('First message')
    }
    expect(client.fetchAllCalls.at(-1)?.range).toEqual([11, 12])
  })

  it('fetches recent messages oldest first and handles empty mailboxes', async () => {
    const client = new MockImapClient()
    const imap = new ImapFlowTransport(client, defaultSpec, [])
    expect(await imap.fetchRecent('INBOX', 0, signal)).toEqual([])

    client.nextMailbox = { path: 'INBOX', delimiter: '/', flags: new Set(), uidValidity: 42n, uidNext: 1, exists: 0 }
    expect(await imap.fetchRecent('INBOX', 5, signal)).toEqual([])

    client.nextMailbox = { path: 'INBOX', delimiter: '/', flags: new Set(), uidValidity: 42n, uidNext: 20, exists: 10 }
    client.fetchAllResult = [
      fetchedMsg(19, 'Subject: B\r\n\r\nBody B'),
      fetchedMsg(18, 'Subject: A\r\n\r\nBody A'),
    ]
    const recent = await imap.fetchRecent('INBOX', 2, signal)
    expect(client.fetchAllCalls.at(-1)?.range).toBe('9:10')
    expect(recent.map(m => m.uid)).toEqual([18, 19])
  })

  it('decodes base64, quoted-printable, HTML, multipart, folded headers, and edge envelopes', async () => {
    const client = new MockImapClient()
    const imap = new ImapFlowTransport(client, resolveImapCaldavProviderConfig({ snippetChars: 30 }), [])

    // Base64 plain text
    client.fetchOneResult = fetchedMsg(
      1,
      'Content-Type: text/plain;\r\n charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\nIgnoredLineNoColon\r\nContent-Type: duplicate\r\n\r\n'
        + Buffer.from('Hello from base64 body', 'utf8').toString('base64'),
    )
    expect((await imap.read('INBOX', 1, signal)).body).toBe('Hello from base64 body')

    // Quoted-printable UTF-8 with soft line break
    client.fetchOneResult = fetchedMsg(
      2,
      'Content-Type: text/plain\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 =\r\nready',
    )
    expect((await imap.read('INBOX', 2, signal)).body).toBe('Café ready')

    // Multipart preferring plain text over HTML
    client.fetchOneResult = fetchedMsg(
      3,
      [
        'Content-Type: multipart/alternative; boundary="b1"',
        '',
        '--b1',
        'Content-Type: text/html',
        '',
        '<p>HTML version</p>',
        '--b1',
        'Content-Type: text/plain',
        '',
        'Plain version',
        '--b1--',
      ].join('\r\n'),
    )
    expect((await imap.read('INBOX', 3, signal)).body).toBe('Plain version')

    // Multipart HTML-only fallback with unquoted boundary + binary attachment
    client.fetchOneResult = fetchedMsg(
      4,
      [
        'Content-Type: multipart/mixed; boundary=b2',
        '',
        '--b2',
        'Content-Type: application/pdf',
        '',
        '%PDF-1.7',
        '--b2',
        'Content-Type: text/html',
        '',
        '<div>Hello <b>world</b></div>',
        '--b2--',
      ].join('\r\n'),
    )
    expect((await imap.read('INBOX', 4, signal)).body).toBe('Hello world')

    // Multipart missing boundary & multipart with only non-text part & headerless body & missing source
    client.fetchOneResult = fetchedMsg(5, 'Content-Type: multipart/mixed\r\n\r\nno boundary')
    expect((await imap.read('INBOX', 5, signal)).body).toBe('')

    client.fetchOneResult = fetchedMsg(6, 'Content-Type: multipart/mixed; boundary=b3\r\n\r\n--b3\r\nContent-Type: image/png\r\n\r\nPNG\r\n--b3--')
    expect((await imap.read('INBOX', 6, signal)).body).toBe('')

    client.fetchOneResult = fetchedMsg(7, 'plain body without headers', {
      envelope: {
        from: [{ name: 'Display Only' }],
        to: [{ address: '' }, { address: 'a@example.com' }],
        cc: [{ address: '' }],
        date: '2026-12-03T12:00:00Z',
      },
    })
    const m7 = await imap.read('INBOX', 7, signal)
    expect(m7).toMatchObject({ from: 'Display Only', to: ['a@example.com'], cc: [], subject: '', messageId: '', body: 'plain body without headers', date: '2026-12-03T12:00:00.000Z' })

    // Missing source, invalid dates, and missing envelope
    client.fetchOneResult = { seq: 8, uid: 8, internalDate: new Date('invalid') }
    const m8 = await imap.read('INBOX', 8, signal)
    expect(m8).toMatchObject({ from: '', body: '', date: '' })

    client.fetchOneResult = { seq: 9, uid: 9, internalDate: 'not-a-date' }
    expect((await imap.read('INBOX', 9, signal)).date).toBe('')

    client.fetchOneResult = { seq: 10, uid: 10 }
    expect((await imap.read('INBOX', 10, signal)).date).toBe('')

    // Message not found & mailbox failed to select
    client.fetchOneResult = false
    await expect(imap.read('INBOX', 99, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
    client.nextMailbox = false
    await expect(imap.read('INBOX', 99, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
  })

  it('holds IDLE, delivers mailbox change events, aborts cleanly via NOOP, and handles refusals/errors', async () => {
    const client = new MockImapClient()
    const imap = new ImapFlowTransport(client, defaultSpec, ['topsecret'])

    // Pre-aborted signal returns immediately
    const preAborted = new AbortController()
    preAborted.abort()
    await imap.idle('INBOX', vi.fn(), preAborted.signal)
    expect(client.idleStarted).toBe(false)

    // Hold IDLE, emit events for INBOX and another mailbox, then abort
    client.holdIdle = true
    const changes = vi.fn()
    const controller = new AbortController()
    const idling = imap.idle('INBOX', changes, controller.signal)
    await vi.waitFor(() => { expect(client.idleStarted).toBe(true) })
    client.emit('exists', { path: 'INBOX', count: 4, prevCount: 3 })
    client.emit('expunge', { path: 'INBOX', seq: 1, vanished: false })
    client.emit('flags', { path: 'INBOX', seq: 2, flags: new Set() })
    client.emit('exists', { path: 'Other', count: 1, prevCount: 0 })
    client.emit('expunge', { path: 'Other', seq: 1, vanished: false })
    client.emit('flags', { path: 'Other', seq: 1, flags: new Set() })
    expect(changes).toHaveBeenCalledTimes(3)

    controller.abort()
    await idling
    expect(client.noopCalls).toBe(1)

    // Reusing already-selected mailbox when server refuses IDLE (returns false)
    client.holdIdle = false
    client.idleResult = false
    await expect(imap.idle('INBOX', vi.fn(), signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    // Server error during IDLE redacts password
    client.idleError = new Error('auth failed with topsecret')
    await expect(imap.idle('INBOX', vi.fn(), signal)).rejects.toSatisfy((error: Error) => {
      return error.message.includes('[redacted]') && !error.message.includes('topsecret')
    })

    // Rejection after abort resolves cleanly even when noop() itself rejects
    client.idleError = undefined
    client.holdIdle = true
    const c2 = new AbortController()
    const p2 = imap.idle('INBOX', vi.fn(), c2.signal)
    client.noop = async () => {
      client.failIdle(new Error('closed on abort'))
      throw new Error('noop failed on closed socket')
    }
    c2.abort()
    await p2

    // Abort right during mailbox select inside idle
    const c3 = new AbortController()
    client.mailbox = false
    const origLock = client.getMailboxLock.bind(client)
    client.getMailboxLock = async (path) => {
      const lock = await origLock(path)
      c3.abort()
      return lock
    }
    await expect(imap.idle('INBOX', vi.fn(), c3.signal)).resolves.toBeUndefined()

    // Non-abort error during mailbox select propagates
    client.mailbox = false
    client.getMailboxLock = () => Promise.reject(new Error('select failed with topsecret'))
    await expect(imap.idle('INBOX', vi.fn(), signal)).rejects.toSatisfy((error: Error) => {
      return error.message.includes('[redacted]') && !error.message.includes('topsecret')
    })
  })

  it('searches, appends drafts, removes messages, handles aborts, and closes idempotently', async () => {
    const client = new MockImapClient()
    const imap = new ImapFlowTransport(client, defaultSpec, ['pw123'])

    // Search newest first, blank query -> { all: true }, limit <= 0, empty search
    expect(await imap.search('INBOX', 'hello', 0, signal)).toEqual([])
    client.searchResult = []
    expect(await imap.search('INBOX', '   ', 5, signal)).toEqual([])
    expect(client.searchCalls.at(-1)?.query).toEqual({ all: true })

    client.searchResult = [20, 25, 22]
    client.fetchAllResult = [
      fetchedMsg(22, 'Subject: 22\r\n\r\nBody 22'),
      fetchedMsg(25, 'Subject: 25\r\n\r\nBody 25'),
    ]
    const results = await imap.search('INBOX', 'plan', 2, signal)
    expect(client.searchCalls.at(-1)?.query).toEqual({ text: 'plan' })
    expect(results.map(m => m.uid)).toEqual([25, 22])

    // Append draft
    const draft: MailDraftInput = { to: ['ann@example.com'], cc: [], subject: 'Hi', body: 'Body' }
    expect(await imap.appendDraft('Drafts', draft, signal)).toBe(99)
    expect(client.appendCalls[0]?.flags).toEqual(['\\Draft'])

    client.appendResult = false
    await expect(imap.appendDraft('Drafts', draft, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    // Remove message
    await imap.remove('Drafts', 99, signal)
    expect(client.deleteCalls[0]).toEqual({ range: '99', uid: true })
    client.deleteResult = false
    await expect(imap.remove('Drafts', 99, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    // Socket error listener prevents crash
    expect(() => client.emit('error', new Error('socket reset'))).not.toThrow()

    // Mid-flight abort on status
    const c = new AbortController()
    client.status = () => new Promise(() => undefined)
    const pending = imap.status('INBOX', c.signal)
    c.abort()
    await expect(pending).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED', message: 'imap status aborted' })

    // Graceful close + idempotency
    await imap.close()
    await imap.close()
    expect(client.loggedOut).toBe(1)

    // Fallback force-close when logout throws
    const client2 = new MockImapClient()
    client2.logoutError = new Error('already closed')
    const imap2 = new ImapFlowTransport(client2, defaultSpec, [])
    await imap2.close()
    expect(client2.closed).toBe(1)
  })
})

// ---- NodemailerSmtpTransport ----

describe('NodemailerSmtpTransport', () => {
  it('submits drafts with threading headers, validates addresses, redacts errors, and closes idempotently', async () => {
    const client = new MockSmtpClient()
    const smtp = new NodemailerSmtpTransport(client, ['s3cr3t'])

    await smtp.send('owner@example.com', {
      to: ['ann@example.com'],
      cc: ['bob@example.com'],
      subject: 'Hello',
      body: 'World',
      inReplyTo: '<prev@example.com>',
    }, signal)
    expect(client.sent[0]).toMatchObject({
      from: 'owner@example.com',
      to: ['ann@example.com'],
      cc: ['bob@example.com'],
      subject: 'Hello',
      text: 'World',
      inReplyTo: '<prev@example.com>',
      references: '<prev@example.com>',
      signal,
    })

    // Without cc / inReplyTo
    await smtp.send('owner@example.com', { to: ['ann@example.com'], cc: [], subject: 'Hi', body: 'Plain' }, signal)
    expect(client.sent[1]).not.toHaveProperty('cc')
    expect(client.sent[1]).not.toHaveProperty('inReplyTo')

    // Validation errors
    await expect(smtp.send('owner@example.com', { to: [], cc: [], subject: 'Hi', body: 'Plain' }, signal))
      .rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
    await expect(smtp.send('not-an-email', { to: ['ann@example.com'], cc: [], subject: 'Hi', body: 'Plain' }, signal))
      .rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })

    // Rejected recipients
    client.result = { ...client.result, rejected: ['bad@example.com'] }
    await expect(smtp.send('owner@example.com', { to: ['bad@example.com'], cc: [], subject: 'Hi', body: 'Plain' }, signal))
      .rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
    client.result = { ...client.result, rejected: [] }

    // Error with code + secret redaction + non-Error throw
    const errWithCode = Object.assign(new Error('535 rejected s3cr3t'), { code: 'EAUTH' })
    client.sendError = errWithCode
    await expect(smtp.send('owner@example.com', { to: ['ann@example.com'], cc: [], subject: 'Hi', body: 'Plain' }, signal))
      .rejects.toSatisfy((error: Error) => {
        return error.message.includes('EAUTH') && error.message.includes('[redacted]') && !error.message.includes('s3cr3t')
      })

    client.sendError = 'raw string s3cr3t failure'
    await expect(smtp.send('owner@example.com', { to: ['ann@example.com'], cc: [], subject: 'Hi', body: 'Plain' }, signal))
      .rejects.toSatisfy((error: Error) => error.message.includes('[redacted]') && !error.message.includes('s3cr3t'))

    // Abort signal
    const aborted = new AbortController()
    aborted.abort()
    await expect(smtp.send('owner@example.com', { to: ['ann@example.com'], cc: [], subject: 'Hi', body: 'Plain' }, aborted.signal))
      .rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    // Close idempotency
    await smtp.close()
    await smtp.close()
    expect(client.closed).toBe(1)
  })
})

// ---- iCalendar helpers & TsdavCalDavTransport ----

describe('iCalendar helpers', () => {
  it('parses, builds, and updates VEVENT payloads across formats and participation states', () => {
    const parsed = parseIcsEvent('/dav/owner/ev-1.ics', SAMPLE_ICS, 'owner@example.com')
    expect(parsed).toEqual({
      id: '/dav/owner/ev-1.ics',
      title: 'Weekly, Planning; Sync',
      start: '2026-12-05T09:00:00Z',
      end: '2026-12-05T10:00:00Z',
      location: 'Room 4\\B',
      description: 'Line 1\nLine 2',
      organizer: 'boss@example.com',
      attendees: ['owner@example.com', 'bob@example.com'],
      response: 'tentative',
    })

    // Date-only, missing DTEND, folded lines, ACCEPTED/DECLINED/unknown PARTSTAT, missing PARTSTAT, ignored lines
    const edgeIcs = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'LineWithoutColon',
      'SUMMARY:All',
      ' Day Event',
      'DTSTART;VALUE=DATE:20261206',
      'ATTENDEE;PARTSTAT=ACCEPTED:mailto:a@example.com',
      'ATTENDEE;PARTSTAT=DECLINED:mailto:b@example.com',
      'ATTENDEE;PARTSTAT=DELEGATED:mailto:c@example.com',
      'ATTENDEE:mailto:d@example.com',
      'X-CUSTOM:ignored',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')
    expect(parseIcsEvent('/e', edgeIcs, 'a@example.com')).toMatchObject({
      title: 'AllDay Event',
      start: '2026-12-06T00:00:00Z',
      end: '2026-12-06T00:00:00Z',
      response: 'accepted',
    })
    expect(parseIcsEvent('/e', edgeIcs, 'b@example.com').response).toBe('declined')
    expect(parseIcsEvent('/e', edgeIcs, 'c@example.com').response).toBe('needs-action')
    expect(parseIcsEvent('/e', edgeIcs, 'd@example.com').response).toBe('needs-action')

    // Unrecognized time passthrough
    expect(parseIcsEvent('/e', 'BEGIN:VEVENT\r\nDTSTART:custom-time\r\nEND:VEVENT', 'x@example.com').start).toBe('custom-time')

    // Missing VEVENT
    expect(() => parseIcsEvent('/e', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', 'x@example.com'))
      .toThrow('VEVENT')

    // Build ICS with optional fields present and omitted
    const built = buildIcsEvent('uid-1', {
      title: 'Sync, Q4; Plan',
      start: '2026-12-05T09:00:00Z',
      end: '2026-12-05T10:00:00Z',
      attendees: ['ann@example.com'],
      location: 'Room 1',
      description: 'Line A\nLine B',
    }, 'owner@example.com', '2026-12-05T08:00:00Z')
    expect(parseIcsEvent('/built', built, 'ann@example.com')).toMatchObject({
      title: 'Sync, Q4; Plan',
      location: 'Room 1',
      description: 'Line A\nLine B',
      organizer: 'owner@example.com',
      attendees: ['ann@example.com'],
    })

    const minimal = buildIcsEvent('uid-2', {
      title: 'Minimal',
      start: '2026-12-05T09:00:00Z',
      end: '2026-12-05T10:00:00Z',
      attendees: [],
      location: '',
      description: '',
    }, '', '2026-12-05T08:00:00Z')
    expect(minimal).not.toContain('LOCATION:')
    expect(minimal).not.toContain('DESCRIPTION:')
    expect(minimal).not.toContain('ORGANIZER:')

    // Invalid timestamp
    expect(() => buildIcsEvent('uid-3', {
      title: 'Bad',
      start: 'not-a-date',
      end: '2026-12-05T10:00:00Z',
      attendees: [],
      location: '',
      description: '',
    }, 'owner@example.com', '2026-12-05T08:00:00Z')).toThrow('RFC 3339')

    // Update attendee PARTSTAT: replace existing, add missing PARTSTAT, append missing attendee
    const accepted = updateAttendeePartstat(SAMPLE_ICS, 'owner@example.com', 'accepted')
    expect(parseIcsEvent('/a', accepted, 'owner@example.com').response).toBe('accepted')

    const declined = updateAttendeePartstat(edgeIcs, 'd@example.com', 'declined')
    expect(parseIcsEvent('/d', declined, 'd@example.com').response).toBe('declined')

    const appended = updateAttendeePartstat(SAMPLE_ICS, 'new@example.com', 'tentative')
    expect(parseIcsEvent('/n', appended, 'new@example.com')).toMatchObject({ response: 'tentative' })

    expect(() => updateAttendeePartstat('BEGIN:VCALENDAR\r\nEND:VCALENDAR', 'a@example.com', 'accepted')).toThrow('VEVENT')
  })
})

describe('TsdavCalDavTransport', () => {
  const baseUrl = 'https://cal.example.com/dav/owner'

  it('syncs collection changes, handles deletions, token-invalid signals, and error responses', async () => {
    const client = new MockCalDavClient()
    const caldav = new TsdavCalDavTransport(client, baseUrl, 'owner@example.com', defaultSpec, ['pw!'], () => 'fixed-id', () => '2026-12-05T08:00:00Z')

    // Normal sync with collection entry, changed object, deleted object, and token in _text
    client.syncResponses = [
      {
        href: '/dav/owner/',
        status: 200,
        statusText: 'OK',
        ok: true,
        props: { resourcetype: { collection: {} } },
        raw: { multistatus: { syncToken: { _text: 'tok-1' } } },
      },
      {
        href: '/dav/owner/sub/',
        status: 200,
        statusText: 'OK',
        ok: true,
        props: { resourcetype: { collection: {} } },
      },
      { href: '/dav/owner/ev-1.ics', status: 200, statusText: 'OK', ok: true, props: {} },
      { href: '/dav/owner/ev-deleted.ics', status: 404, statusText: 'Not Found', ok: false },
    ]
    client.multiGetResponses = [
      { href: '/dav/owner/ev-1.ics', status: 200, statusText: 'OK', ok: true, props: { calendarData: { _cdata: SAMPLE_ICS } } },
      { href: '/dav/owner/ev-missing.ics', status: 404, statusText: 'Not Found', ok: false },
      { href: '/dav/owner/ev-empty.ics', status: 200, statusText: 'OK', ok: true, props: { calendarData: { unknown: 1 } } },
      { href: '/dav/owner/ev-noprops.ics', status: 200, statusText: 'OK', ok: true },
    ]
    const synced = await caldav.sync(undefined, signal)
    expect(synced).toEqual({
      status: 'ok',
      syncToken: 'tok-1',
      changes: [
        { href: '/dav/owner/ev-1.ics', deleted: false, event: parseIcsEvent('/dav/owner/ev-1.ics', SAMPLE_ICS, 'owner@example.com') },
        { href: '/dav/owner/ev-deleted.ics', deleted: true },
      ],
    })

    // Sync token as direct string + empty changes fallback
    client.syncResponses = [
      { status: 200, statusText: 'OK', ok: true, raw: { multistatus: { syncToken: 'tok-2' } } },
    ]
    expect(await caldav.sync('tok-1', signal)).toEqual({ status: 'ok', changes: [], syncToken: 'tok-2' })

    // No syncToken in response falls back to prior token or empty string
    client.syncResponses = [
      { status: 200, statusText: 'OK', ok: true, raw: {} },
      { status: 200, statusText: 'OK', ok: true, raw: { multistatus: {} } },
    ]
    expect(await caldav.sync('tok-2', signal)).toEqual({ status: 'ok', changes: [], syncToken: 'tok-2' })
    expect(await caldav.sync(undefined, signal)).toEqual({ status: 'ok', changes: [], syncToken: '' })

    // Token-invalid via raw XML string, error object, and propStats error
    client.syncResponses = [{ status: 403, statusText: 'Forbidden', ok: false, raw: '<d:valid-sync-token/>' }]
    expect(await caldav.sync('stale', signal)).toEqual({ status: 'token-invalid' })

    client.syncResponses = [{ status: 410, statusText: 'Gone', ok: false, error: { validSyncToken: {} } }]
    expect(await caldav.sync('stale', signal)).toEqual({ status: 'token-invalid' })

    client.syncResponses = [{
      status: 400,
      statusText: 'Bad Request',
      ok: false,
      propStats: [{ props: {}, status: 403, statusText: 'Forbidden', ok: false, error: { validSyncToken: {} } }],
    }]
    expect(await caldav.sync('stale', signal)).toEqual({ status: 'token-invalid' })

    // Non-token error status rejects
    client.syncResponses = [{ href: '/dav/owner/ev-1.ics', status: 500, statusText: 'Error', ok: false }]
    await expect(caldav.sync('tok-2', signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
  })

  it('searches, reads, creates, and answers events while blocking cross-origin hrefs', async () => {
    const client = new MockCalDavClient()
    const caldav = new TsdavCalDavTransport(client, `${baseUrl}/`, 'owner@example.com', defaultSpec, ['pw!'], () => 'ev-new', () => '2026-12-05T08:00:00Z')

    const secondIcs = buildIcsEvent('ev-2', {
      title: 'Design Review',
      start: '2026-12-04T08:00:00Z',
      end: '2026-12-04T09:00:00Z',
      attendees: [],
      location: 'Studio',
      description: 'Mockups',
    }, 'owner@example.com', '2026-12-04T07:00:00Z')

    client.fetchedObjects = [
      { url: `${baseUrl}/ev-1.ics`, data: SAMPLE_ICS, etag: '"e1"' },
      { url: `${baseUrl}/ev-2.ics`, data: secondIcs },
      { url: `${baseUrl}/not-event.ics`, data: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' },
    ]

    expect(await caldav.search('planning', 0, signal)).toEqual([])
    expect((await caldav.search('', 10, signal)).map(e => e.title)).toEqual(['Design Review', 'Weekly, Planning; Sync'])
    expect((await caldav.search('studio', 10, signal)).map(e => e.title)).toEqual(['Design Review'])
    expect((await caldav.search('line 2', 10, signal)).map(e => e.title)).toEqual(['Weekly, Planning; Sync'])
    expect((await caldav.search('planning', 1, signal)).map(e => e.title)).toEqual(['Weekly, Planning; Sync'])

    // Get event and missing event
    expect((await caldav.get('/dav/owner/ev-1.ics', signal)).title).toBe('Weekly, Planning; Sync')
    client.fetchedObjects = []
    await expect(caldav.get('/dav/owner/ev-1.ics', signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    // Cross-origin href rejected
    await expect(caldav.get('https://evil.example.com/x.ics', signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })

    // Put event with and without Location header + non-ok failure
    const input: EventInput = {
      title: 'Kickoff',
      start: '2026-12-05T11:00:00Z',
      end: '2026-12-05T12:00:00Z',
      attendees: ['ann@example.com'],
      location: 'HQ',
      description: 'Agenda',
    }
    expect(await caldav.put(input, signal)).toBe('https://cal.example.com/dav/owner/ev-1.ics')
    client.createResponse = new Response('', { status: 201 })
    expect(await caldav.put(input, signal)).toBe('https://cal.example.com/dav/owner/ev-new.ics')
    client.createResponse = new Response('', { status: 500 })
    await expect(caldav.put(input, signal)).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    // Respond with etag, without etag, missing event, and non-ok update
    client.fetchedObjects = [{ url: `${baseUrl}/ev-1.ics`, data: SAMPLE_ICS, etag: '"e1"' }]
    await caldav.respond('/dav/owner/ev-1.ics', 'owner@example.com', 'accepted', signal)
    expect(client.updated[0]?.etag).toBe('"e1"')
    expect(String(client.updated[0]?.data)).toContain('PARTSTAT=ACCEPTED')

    client.fetchedObjects = [{ url: `${baseUrl}/ev-2.ics`, data: secondIcs }]
    await caldav.respond('/dav/owner/ev-2.ics', 'owner@example.com', 'declined', signal)
    expect(client.updated[1]).not.toHaveProperty('etag')

    client.updateResponse = new Response('', { status: 412 })
    await expect(caldav.respond('/dav/owner/ev-2.ics', 'owner@example.com', 'declined', signal))
      .rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    client.fetchedObjects = []
    await expect(caldav.respond('/dav/owner/ev-2.ics', 'owner@example.com', 'declined', signal))
      .rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })

    await caldav.close()
  })
})

// ---- Service factory, Cordis plugin, and real ESM module smoke tests ----

describe('createImapCaldavTransports and Cordis plugin', () => {
  it('validates endpoints, configures TLS and disabled loggers, and redacts connect failures', async () => {
    const imapOptions: ImapFlowOptions[] = []
    const smtpOptions: SMTPTransportOptions[] = []
    const caldavOptions: TsdavClientOptions[] = []
    const mockImap = new MockImapClient()
    const mockSmtp = new MockSmtpClient()
    const mockCalDav = new MockCalDavClient()

    const transports = createImapCaldavTransports(defaultSpec, {
      createImap: (opts) => { imapOptions.push(opts); return mockImap },
      createSmtp: (opts) => { smtpOptions.push(opts); return mockSmtp },
      createCalDav: (opts) => { caldavOptions.push(opts); return mockCalDav },
    })

    // Missing host/url rejected
    await expect(transports.imap({ username: 'u', password: 'p' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
    await expect(transports.smtp({ username: 'u', password: 'p' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })
    await expect(transports.caldav({ username: 'u', password: 'p' }, signal)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_INPUT' })

    // Default TLS (secure: true) and STARTTLS (secure: false) options
    const imap1 = await transports.imap({ host: 'imap.example.com', username: 'u@example.com', password: 'p/1' }, signal)
    expect(imapOptions[0]).toMatchObject({ host: 'imap.example.com', port: 993, secure: true, logger: false, logRaw: false, emitLogs: false, disableAutoIdle: true })
    await imap1.close()

    const imap2 = await transports.imap({ host: 'imap.example.com', secure: false, username: 'u@example.com', password: '' }, signal)
    expect(imapOptions[1]).toMatchObject({ port: 143, secure: false, doSTARTTLS: true })
    await imap2.close()

    // Connect failure closes client and scrubs password + URL-encoded + Basic auth forms
    const basicToken = Buffer.from('u@example.com:p/1', 'utf8').toString('base64')
    mockImap.connectError = new Error(`denied for p/1 and ${encodeURIComponent('p/1')} and ${basicToken}`)
    await expect(transports.imap({ host: 'imap.example.com', username: 'u@example.com', password: 'p/1' }, signal))
      .rejects.toSatisfy((error: Error) => {
        return !error.message.includes('p/1')
          && !error.message.includes(encodeURIComponent('p/1'))
          && !error.message.includes(basicToken)
      })
    expect(mockImap.closed).toBeGreaterThan(0)
    mockImap.connectError = undefined

    const smtp1 = await transports.smtp({ host: 'smtp.example.com', username: 'u@example.com', password: 'p/1' }, signal)
    expect(smtpOptions[0]).toMatchObject({ host: 'smtp.example.com', port: 465, secure: true, logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true })
    await smtp1.close()

    const smtp2 = await transports.smtp({ host: 'smtp.example.com', secure: false, username: 'u@example.com', password: 'p/1' }, signal)
    expect(smtpOptions[1]).toMatchObject({ port: 587, secure: false, requireTLS: true })
    await smtp2.close()

    const cal = await transports.caldav({ url: 'https://cal.example.com/dav/u/', username: 'u@example.com', password: 'p/1' }, signal)
    expect(caldavOptions[0]).toMatchObject({ serverUrl: 'https://cal.example.com/dav/u/', authMethod: 'Basic', defaultAccountType: 'caldav' })
    // Exercise default newId and now callbacks on TsdavCalDavTransport.put
    const createdHref = await cal.put({
      title: 'Default ID',
      start: '2026-12-05T11:00:00Z',
      end: '2026-12-05T12:00:00Z',
      attendees: [],
      location: '',
      description: '',
    }, signal)
    expect(createdHref).toBe('https://cal.example.com/dav/owner/ev-1.ics')
    await cal.close()
  })

  it('mounts and withdraws ctx.imapCaldavTransports via Cordis plugin apply and factory', async () => {
    const ctx = new Context()
    activeCtx = ctx
    const plugin = createImapCaldavTransportsPlugin({
      createImap: () => new MockImapClient(),
      createSmtp: () => new MockSmtpClient(),
      createCalDav: () => new MockCalDavClient(),
    })
    expect(plugin.name).toBe(providerPluginName)
    await ctx.plugin(plugin, { connectTimeoutMs: 5_000 })
    expect(ctx.imapCaldavTransports).toBeDefined()
    const smtp = await ctx.imapCaldavTransports.smtp({ host: 'smtp.example.com', username: 'u@example.com', password: 'p' }, signal)
    await smtp.close()

    await ctx.fiber.dispose()
    activeCtx = undefined

    const ctx2 = new Context()
    activeCtx = ctx2
    await ctx2.plugin({ name: providerPluginName, inject: [], apply: applyProvider }, {})
    expect(ctx2.imapCaldavTransports).toBeDefined()
  })

  it('imports and instantiates real imapflow, nodemailer, and tsdav clients cleanly under ESM', async () => {
    // Obtain a guaranteed-closed loopback TCP port so real ImapFlow connect fails fast without hitting external hosts.
    const closedPort = await new Promise<number>((resolve, reject) => {
      const probe = createServer()
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address()
        const port = typeof address === 'object' && address !== null ? address.port : 0
        probe.close(() => { resolve(port) })
      })
    })

    const transports = createImapCaldavTransports(resolveImapCaldavProviderConfig({ connectTimeoutMs: 2_000, requireStartTls: false }))

    // Real nodemailer.createTransport
    const smtp = await transports.smtp({ host: '127.0.0.1', port: closedPort, secure: false, username: 'u@example.com', password: 'real-secret-password' }, signal)
    await smtp.close()

    // Real tsdav.DAVClient (constructor + default newId/now)
    const caldav = await transports.caldav({ url: `http://127.0.0.1:${closedPort}/dav/u/`, username: 'u@example.com', password: 'real-secret-password' }, signal)
    await caldav.close()

    // Real imapflow.ImapFlow (hits ECONNREFUSED on loopback and redacts secret)
    const endpoint: ServerEndpoint = {
      host: '127.0.0.1',
      port: closedPort,
      secure: false,
      username: 'u@example.com',
      password: 'real-secret-password',
    }
    await expect(transports.imap(endpoint, signal)).rejects.toSatisfy((error: Error) => {
      return !error.message.includes('real-secret-password')
    })
  })
})
