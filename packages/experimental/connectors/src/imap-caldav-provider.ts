/**
 * Pure-JavaScript wire-protocol transports for `@moonweaveai/orsus-experimental-connectors/imap-caldav`,
 * provided as `ctx.imapCaldavTransports` over `imapflow`, `nodemailer`, and `tsdav`.
 * @module @moonweaveai/orsus-experimental-connectors/imap-caldav-provider
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import {
  ImapFlow,
  type AppendResponseObject,
  type ExistsEvent,
  type ExpungeEvent,
  type FetchMessageObject,
  type FetchOptions,
  type FetchQueryObject,
  type FlagsEvent,
  type IdleOptions,
  type ImapFlowOptions,
  type MailboxLockObject,
  type MailboxLockOptions,
  type MailboxObject,
  type MessageRange,
  type MessageRangeOptions,
  type SearchObject,
  type SequenceString,
  type StatusObject,
  type StatusQuery,
} from 'imapflow'
import {
  createTransport,
  type SendMailOptions,
  type SentMessageInfo,
  type SMTPTransportOptions,
} from 'nodemailer'
import {
  DAVClient,
  type DAVCalendar,
  type DAVCalendarObject,
  type DAVDepth,
  type DAVResponse,
} from 'tsdav'
import { integer } from './config.ts'
import { ConnectorError } from './errors.ts'
import type {
  CalDavChange,
  CalDavSync,
  CalDavTransport,
  ImapCaldavTransports,
  ImapFetch,
  ImapMessage,
  ImapStatus,
  ImapTransport,
  ServerEndpoint,
  SmtpTransport,
} from './imap-caldav.ts'
import { buildRfc822, requireAddress, stripHtml, truncate } from './mail.ts'
import type { CalendarEvent, EventInput, EventResponse, MailDraftInput } from './types.ts'

/** Cordis plugin name. */
export const name = 'connectors-imap-caldav-provider'

/** Services required before `ctx.imapCaldavTransports` mounts. */
export const inject: string[] = []

const SCOPE = 'connectors/imap-caldav-provider'

/** Settings of the pure-JS IMAP, SMTP, and CalDAV transport provider as written in `cordis.yml`. */
export interface ConfigInput {
  /** Connection handshake deadline in milliseconds for IMAP and SMTP. */
  connectTimeoutMs?: number | null
  /** Socket inactivity deadline in milliseconds for IMAP and SMTP. */
  socketTimeoutMs?: number | null
  /** Deadline in milliseconds for a single CalDAV HTTP request. */
  requestTimeoutMs?: number | null
  /** Maximum message bytes fetched per IMAP read or sync message. */
  maxMessageBytes?: number | null
  /** Require STARTTLS when `secure` is false on IMAP or SMTP. Defaults to true. */
  requireStartTls?: boolean | null
  /** Reject untrusted TLS certificates. Defaults to true. */
  rejectUnauthorized?: boolean | null
  /** Maximum characters kept in plain-text message snippets. */
  snippetChars?: number | null
}

/** Resolved transport provider settings with every field present. */
export interface ImapCaldavProviderSpec {
  readonly connectTimeoutMs: number
  readonly socketTimeoutMs: number
  readonly requestTimeoutMs: number
  readonly maxMessageBytes: number
  readonly requireStartTls: boolean
  readonly rejectUnauthorized: boolean
  readonly snippetChars: number
}

/** Loader schema of the transport provider settings. */
export const Config: z<ConfigInput> = z.object({
  connectTimeoutMs: z.number().step(1),
  socketTimeoutMs: z.number().step(1),
  requestTimeoutMs: z.number().step(1),
  maxMessageBytes: z.number().step(1),
  requireStartTls: z.boolean(),
  rejectUnauthorized: z.boolean(),
  snippetChars: z.number().step(1),
})

/**
 * Resolve and validate transport provider settings.
 * @param input - settings from `cordis.yml`.
 * @returns resolved settings with every default applied.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when a setting is out of range.
 */
export function resolveImapCaldavProviderConfig(input: ConfigInput = {}): ImapCaldavProviderSpec {
  return {
    connectTimeoutMs: integer(SCOPE, 'connectTimeoutMs', input.connectTimeoutMs, 30_000, 1_000, 300_000),
    socketTimeoutMs: integer(SCOPE, 'socketTimeoutMs', input.socketTimeoutMs, 60_000, 1_000, 600_000),
    requestTimeoutMs: integer(SCOPE, 'requestTimeoutMs', input.requestTimeoutMs, 30_000, 1_000, 300_000),
    maxMessageBytes: integer(SCOPE, 'maxMessageBytes', input.maxMessageBytes, 4_194_304, 1_024, 67_108_864),
    requireStartTls: input.requireStartTls ?? true,
    rejectUnauthorized: input.rejectUnauthorized ?? true,
    snippetChars: integer(SCOPE, 'snippetChars', input.snippetChars, 200, 16, 4_000),
  }
}

/** Minimal `imapflow` client surface driven by {@link ImapFlowTransport}. */
export interface ImapFlowClient {
  /** Currently selected mailbox, or `false` when none is selected. */
  readonly mailbox: MailboxObject | false
  /** Open and authenticate the IMAP connection. */
  connect(): Promise<void>
  /** Gracefully log out and close the connection. */
  logout(): Promise<void>
  /** Close the TCP connection immediately without waiting for LOGOUT. */
  close(): void
  /** Send NOOP; breaks an active IDLE command cleanly. */
  noop(): Promise<void>
  /** Query mailbox status items. */
  status(path: string | string[], query: StatusQuery): Promise<StatusObject | false>
  /** Acquire an exclusive mailbox lock, selecting the mailbox if needed. */
  getMailboxLock(path: string | string[], options?: MailboxLockOptions): Promise<MailboxLockObject>
  /** Hold IMAP IDLE until the server or another command ends it. */
  idle(options?: IdleOptions): Promise<boolean | undefined>
  /** Search messages in the selected mailbox. */
  search(query: SearchObject, options?: { uid?: boolean }): Promise<number[] | false | undefined>
  /** Fetch all messages in a range. */
  fetchAll(range: MessageRange, query: FetchQueryObject, options?: FetchOptions): Promise<FetchMessageObject[]>
  /** Fetch one message by sequence number or UID. */
  fetchOne(seq: SequenceString, query: FetchQueryObject, options?: FetchOptions): Promise<FetchMessageObject | false>
  /** Append an RFC 5322 message to a mailbox. */
  append(path: string | string[], content: string | Buffer | Uint8Array, flags?: string[]): Promise<AppendResponseObject | false>
  /** Delete and expunge messages in the selected mailbox. */
  messageDelete(range: MessageRange, options?: MessageRangeOptions): Promise<boolean>
  /** Register an event listener on the client. */
  on(event: 'exists', listener: (data: ExistsEvent) => void): this
  on(event: 'expunge', listener: (data: ExpungeEvent) => void): this
  on(event: 'flags', listener: (data: FlagsEvent) => void): this
  on(event: 'error', listener: (error: Error) => void): this
  /** Remove an event listener from the client. */
  off(event: 'exists', listener: (data: ExistsEvent) => void): this
  off(event: 'expunge', listener: (data: ExpungeEvent) => void): this
  off(event: 'flags', listener: (data: FlagsEvent) => void): this
  off(event: 'error', listener: (error: Error) => void): this
}

/** Minimal `nodemailer` transporter surface driven by {@link NodemailerSmtpTransport}. */
export interface NodemailerClient {
  /** Submit one message over SMTP. */
  sendMail(options: SendMailOptions): Promise<SentMessageInfo>
  /** Close any pooled SMTP resources. */
  close(): void
}

/** Minimal `tsdav` client surface driven by {@link TsdavCalDavTransport}. */
export interface TsdavClient {
  /** Run a WebDAV RFC 6578 `sync-collection` report. */
  syncCollection(params: {
    url: string
    props: Record<string, Record<string, never>>
    syncLevel?: number
    syncToken?: string
    fetchOptions?: RequestInit
  }): Promise<DAVResponse[]>
  /** Fetch multiple calendar objects by URL in one REPORT call. */
  calendarMultiGet(params: {
    url: string
    props: Record<string, Record<string, never>>
    objectUrls?: string[]
    depth: DAVDepth
    fetchOptions?: RequestInit
  }): Promise<DAVResponse[]>
  /** List or read calendar objects in a calendar collection. */
  fetchCalendarObjects(params: {
    calendar: DAVCalendar
    objectUrls?: string[]
    fetchOptions?: RequestInit
  }): Promise<DAVCalendarObject[]>
  /** Create a new calendar object with PUT. */
  createCalendarObject(params: {
    calendar: DAVCalendar
    iCalString: string
    filename: string
    fetchOptions?: RequestInit
  }): Promise<Response>
  /** Update an existing calendar object with PUT. */
  updateCalendarObject(params: {
    calendarObject: DAVCalendarObject
    fetchOptions?: RequestInit
  }): Promise<Response>
}

/** Constructor inputs passed to a `DAVClient` factory. */
export interface TsdavClientOptions {
  /** Calendar collection URL. */
  readonly serverUrl: string
  /** Basic-auth credentials. */
  readonly credentials: { readonly username: string; readonly password: string }
  /** Auth method. */
  readonly authMethod: 'Basic'
  /** Account type. */
  readonly defaultAccountType: 'caldav'
}

/** Injectable client factories for deterministic tests without live external servers. */
export interface ImapCaldavTransportFactories {
  /** Build an IMAP client from resolved `imapflow` options. */
  readonly createImap?: ((options: ImapFlowOptions) => ImapFlowClient) | undefined
  /** Build an SMTP client from resolved `nodemailer` options. */
  readonly createSmtp?: ((options: SMTPTransportOptions) => NodemailerClient) | undefined
  /** Build a CalDAV client from resolved `tsdav` options. */
  readonly createCalDav?: ((options: TsdavClientOptions) => TsdavClient) | undefined
  /** Mint a unique event UID for `CalDavTransport.put`; defaults to `crypto.randomUUID`. */
  readonly newId?: (() => string) | undefined
  /** Current timestamp supplier for iCalendar `DTSTAMP`; defaults to `() => new Date().toISOString()`. */
  readonly now?: (() => string) | undefined
}

/** Cordis plugin object providing `ctx.imapCaldavTransports`. */
export interface ImapCaldavTransportsPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Mount `ctx.imapCaldavTransports`.
   * @param ctx - Host Cordis context.
   * @param config - settings from `cordis.yml`.
   * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when a setting is out of range.
   */
  apply(ctx: Context, config?: ConfigInput): void
}

// ---- Redaction, abort, and error helpers ----

function secretVariants(endpoint: Pick<ServerEndpoint, 'username' | 'password'>): readonly string[] {
  const values: string[] = []
  if (endpoint.password !== '') {
    values.push(endpoint.password)
    const encoded = encodeURIComponent(endpoint.password)
    if (encoded !== endpoint.password) values.push(encoded)
    const basic = Buffer.from(`${endpoint.username}:${endpoint.password}`, 'utf8').toString('base64')
    values.push(basic)
  }
  return values
}

/**
 * Strip secret values from text so error messages never disclose credentials.
 * @param text - candidate error text.
 * @param secrets - secret strings to scrub.
 * @returns sanitized text.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret !== '') out = out.replaceAll(secret, '[redacted]')
  }
  return out
}

function safeErrorReason(error: unknown, secrets: readonly string[]): string {
  if (error instanceof Error) {
    const code = 'code' in error && typeof error.code === 'string' && error.code !== '' ? error.code : undefined
    const message = redactSecrets(error.message, secrets)
    return code !== undefined && !message.includes(code) ? `${code}: ${message}` : message
  }
  return redactSecrets(String(error), secrets)
}

function providerError(
  protocol: 'imap' | 'smtp' | 'caldav',
  operation: string,
  error: unknown,
  secrets: readonly string[],
): ConnectorError {
  if (error instanceof ConnectorError) return error
  return new ConnectorError(`${protocol} ${operation} failed: ${safeErrorReason(error, secrets)}`, 'CONNECTOR_PROVIDER_FAILED')
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

function throwIfAborted(signal: AbortSignal, protocol: 'imap' | 'smtp' | 'caldav', operation: string): void {
  if (signal.aborted) throw new ConnectorError(`${protocol} ${operation} aborted`, 'CONNECTOR_PROVIDER_FAILED')
}

async function raceAbort<T>(
  signal: AbortSignal,
  protocol: 'imap' | 'smtp' | 'caldav',
  operation: string,
  secrets: readonly string[],
  work: () => Promise<T>,
): Promise<T> {
  throwIfAborted(signal, protocol, operation)
  const { promise: aborted, reject: rejectAbort } = Promise.withResolvers<never>()
  const onAbort = (): void => { rejectAbort(new ConnectorError(`${protocol} ${operation} aborted`, 'CONNECTOR_PROVIDER_FAILED')) }
  signal.addEventListener('abort', onAbort, { once: true })
  const task = work()
  // Prevent an unhandled rejection if `signal` aborts before `task` settles.
  task.catch(() => undefined)
  try {
    return await Promise.race([task, aborted])
  } catch (error: unknown) {
    throw providerError(protocol, operation, error, secrets)
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

// ---- RFC 5322 / MIME decoding helpers ----

/* jscpd:ignore-start -- connectors and integration-apps do not depend on each other in package.json, so each parses RFC 5322 mail. */
function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let i = 0; i < unfolded.length; i += 1) {
    if (unfolded[i] === '=' && i + 2 < unfolded.length && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      const encoded = Buffer.from(unfolded.charAt(i), 'utf8')
      for (const byte of encoded) bytes.push(byte)
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

function decodeTransfer(body: string, encoding: string): string {
  const normalized = encoding.trim().toLowerCase()
  if (normalized === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
  if (normalized === 'quoted-printable') return decodeQuotedPrintable(body)
  return body
}

function parseHeaders(headerBlock: string): Map<string, string> {
  const headers = new Map<string, string>()
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ')
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (!headers.has(key)) headers.set(key, value)
  }
  return headers
}

function extractBodyFromEntity(raw: string): { plain?: string; html?: string } {
  const separator = /\r?\n\r?\n/.exec(raw)
  if (separator === null) return { plain: raw.trim() }
  const headers = parseHeaders(raw.slice(0, separator.index))
  const body = raw.slice(separator.index + separator[0].length)
  const contentType = headers.get('content-type') ?? 'text/plain'
  const lowerType = contentType.toLowerCase()
  if (lowerType.startsWith('multipart/')) {
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType)
    const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]
    if (boundary === undefined) return {}
    const parts = body.split(`--${boundary}`).slice(1)
    let htmlFallback: string | undefined
    for (const part of parts) {
      if (part.startsWith('--')) break
      const trimmed = part.replace(/^\r?\n/, '').replace(/\r?\n$/, '')
      const extracted = extractBodyFromEntity(trimmed)
      if (extracted.plain !== undefined) return { plain: extracted.plain }
      if (htmlFallback === undefined && extracted.html !== undefined) htmlFallback = extracted.html
    }
    return htmlFallback === undefined ? {} : { html: htmlFallback }
  }
  const encoding = headers.get('content-transfer-encoding') ?? '7bit'
  const decoded = decodeTransfer(body, encoding).trim()
  if (lowerType.startsWith('text/html')) return { html: stripHtml(decoded) }
  if (lowerType.startsWith('text/plain')) return { plain: decoded }
  return {}
}

function extractPlainBody(source: Buffer | undefined): string {
  if (source === undefined || source.length === 0) return ''
  const extracted = extractBodyFromEntity(source.toString('utf8'))
  return extracted.plain ?? extracted.html ?? ''
}

function formatDate(value: Date | string | undefined): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString()
  }
  return ''
}

function parseImapMessage(fetched: FetchMessageObject, snippetChars: number): ImapMessage {
  const envelope = fetched.envelope
  const firstFrom = envelope?.from?.[0]
  const from = firstFrom?.address ?? firstFrom?.name ?? ''
  const to = (envelope?.to ?? []).flatMap(entry => entry.address !== undefined && entry.address !== '' ? [entry.address] : [])
  const cc = (envelope?.cc ?? []).flatMap(entry => entry.address !== undefined && entry.address !== '' ? [entry.address] : [])
  /* jscpd:ignore-end */
  const body = extractPlainBody(fetched.source)
  const snippet = truncate(body.replace(/\s+/g, ' ').trim(), snippetChars)
  return {
    uid: fetched.uid,
    id: String(fetched.uid),
    messageId: envelope?.messageId ?? '',
    from,
    to,
    cc,
    subject: envelope?.subject ?? '',
    snippet,
    body,
    date: formatDate(envelope?.date ?? fetched.internalDate),
  }
}

// ---- IMAP transport ----

/** Pure-JS `ImapTransport` over `imapflow` (`ImapFlow`) with disabled logging and secret-redacted errors. */
export class ImapFlowTransport implements ImapTransport {
  private closed = false
  private readonly secrets: readonly string[]
  private readonly fetchQuery: FetchQueryObject
  private readonly onSocketError = (): void => {
    // Socket errors surface through the active command promise; this listener prevents unhandled EventEmitter crashes.
  }

  /**
   * @param client - connected `imapflow` client.
   * @param spec - resolved provider bounds.
   * @param secrets - credential variants scrubbed from errors.
   */
  constructor(
    private readonly client: ImapFlowClient,
    private readonly spec: ImapCaldavProviderSpec,
    secrets: readonly string[],
  ) {
    this.secrets = secrets
    this.fetchQuery = {
      uid: true,
      envelope: true,
      internalDate: true,
      source: { maxLength: spec.maxMessageBytes },
    }
    this.client.on('error', this.onSocketError)
  }

  private async withMailboxLock<T>(
    mailbox: string,
    readOnly: boolean,
    operation: string,
    signal: AbortSignal,
    work: (selected: MailboxObject) => Promise<T>,
  ): Promise<T> {
    return raceAbort(signal, 'imap', operation, this.secrets, async () => {
      const lock = await this.client.getMailboxLock(mailbox, { readOnly })
      try {
        const selected = this.client.mailbox
        if (selected === false) throw new ConnectorError(`imap ${operation} failed: mailbox did not select`, 'CONNECTOR_PROVIDER_FAILED')
        return await work(selected)
      } finally {
        lock.release()
      }
    })
  }

  async status(mailbox: string, signal: AbortSignal): Promise<ImapStatus> {
    return raceAbort(signal, 'imap', 'status', this.secrets, async () => {
      const res = await this.client.status(mailbox, { uidValidity: true, uidNext: true })
      if (res === false || res.uidValidity === undefined || res.uidNext === undefined) {
        throw new ConnectorError('imap status failed: mailbox status unavailable', 'CONNECTOR_PROVIDER_FAILED')
      }
      return { uidValidity: String(res.uidValidity), uidNext: res.uidNext }
    })
  }

  async fetchSince(mailbox: string, uidValidity: string, afterUid: number, limit: number, signal: AbortSignal): Promise<ImapFetch> {
    return this.withMailboxLock(mailbox, true, 'fetchSince', signal, async (selected) => {
      const currentValidity = String(selected.uidValidity)
      if (currentValidity !== uidValidity) {
        return { status: 'uidvalidity-changed', uidValidity: currentValidity, uidNext: selected.uidNext }
      }
      if (limit <= 0 || selected.exists === 0 || afterUid + 1 >= selected.uidNext) {
        return { status: 'ok', messages: [] }
      }
      const matched = await this.client.search({ uid: `${afterUid + 1}:*` }, { uid: true })
      if (matched === false || matched === undefined || matched.length === 0) {
        return { status: 'ok', messages: [] }
      }
      const uids = matched.filter(uid => uid > afterUid).sort((a, b) => a - b).slice(0, limit)
      if (uids.length === 0) return { status: 'ok', messages: [] }
      const fetched = await this.client.fetchAll(uids, this.fetchQuery, { uid: true })
      const messages = fetched
        .map(item => parseImapMessage(item, this.spec.snippetChars))
        .sort((a, b) => a.uid - b.uid)
      return { status: 'ok', messages }
    })
  }

  async fetchRecent(mailbox: string, limit: number, signal: AbortSignal): Promise<readonly ImapMessage[]> {
    throwIfAborted(signal, 'imap', 'fetchRecent')
    if (limit <= 0) return []
    return this.withMailboxLock(mailbox, true, 'fetchRecent', signal, async (selected) => {
      if (selected.exists === 0) return []
      const start = Math.max(1, selected.exists - limit + 1)
      const fetched = await this.client.fetchAll(`${start}:${selected.exists}`, this.fetchQuery)
      return fetched
        .map(item => parseImapMessage(item, this.spec.snippetChars))
        .sort((a, b) => a.uid - b.uid)
    })
  }

  async idle(mailbox: string, onChange: () => void, signal: AbortSignal): Promise<void> {
    if (isAborted(signal)) return
    if (this.client.mailbox === false || this.client.mailbox.path !== mailbox) {
      try {
        await this.withMailboxLock(mailbox, true, 'idle-select', signal, () => Promise.resolve(undefined))
      } catch (error: unknown) {
        if (isAborted(signal)) return
        throw error
      }
    }
    const onExists = (event: ExistsEvent): void => { if (event.path === mailbox) onChange() }
    const onExpunge = (event: ExpungeEvent): void => { if (event.path === mailbox) onChange() }
    const onFlags = (event: FlagsEvent): void => { if (event.path === mailbox) onChange() }
    const onAbort = (): void => { void this.client.noop().catch(() => undefined) }
    this.client.on('exists', onExists)
    this.client.on('expunge', onExpunge)
    this.client.on('flags', onFlags)
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const outcome = await this.client.idle({ whenFree: true })
      if (outcome === false && !isAborted(signal)) {
        throw new ConnectorError('imap idle was refused by server', 'CONNECTOR_PROVIDER_FAILED')
      }
    } catch (error: unknown) {
      if (isAborted(signal)) return
      throw providerError('imap', 'idle', error, this.secrets)
    } finally {
      this.client.off('exists', onExists)
      this.client.off('expunge', onExpunge)
      this.client.off('flags', onFlags)
      signal.removeEventListener('abort', onAbort)
    }
  }

  async search(mailbox: string, query: string, limit: number, signal: AbortSignal): Promise<readonly ImapMessage[]> {
    throwIfAborted(signal, 'imap', 'search')
    if (limit <= 0) return []
    return this.withMailboxLock(mailbox, true, 'search', signal, async () => {
      const criteria: SearchObject = query.trim() === '' ? { all: true } : { text: query }
      const matched = await this.client.search(criteria, { uid: true })
      if (matched === false || matched === undefined || matched.length === 0) return []
      const uids = [...matched].sort((a, b) => b - a).slice(0, limit)
      const fetched = await this.client.fetchAll(uids, this.fetchQuery, { uid: true })
      return fetched
        .map(item => parseImapMessage(item, this.spec.snippetChars))
        .sort((a, b) => b.uid - a.uid)
    })
  }

  async read(mailbox: string, uid: number, signal: AbortSignal): Promise<ImapMessage> {
    return this.withMailboxLock(mailbox, true, 'read', signal, async () => {
      const fetched = await this.client.fetchOne(String(uid), this.fetchQuery, { uid: true })
      if (fetched === false) throw new ConnectorError(`imap read failed: message ${uid} not found`, 'CONNECTOR_PROVIDER_FAILED')
      return parseImapMessage(fetched, this.spec.snippetChars)
    })
  }

  async appendDraft(mailbox: string, draft: MailDraftInput, signal: AbortSignal): Promise<number> {
    throwIfAborted(signal, 'imap', 'appendDraft')
    const raw = buildRfc822(draft)
    return raceAbort(signal, 'imap', 'appendDraft', this.secrets, async () => {
      const result = await this.client.append(mailbox, raw, ['\\Draft'])
      if (result === false || result.uid === undefined) {
        throw new ConnectorError('imap appendDraft failed: server did not return a UID', 'CONNECTOR_PROVIDER_FAILED')
      }
      return result.uid
    })
  }

  async remove(mailbox: string, uid: number, signal: AbortSignal): Promise<void> {
    await this.withMailboxLock(mailbox, false, 'remove', signal, async () => {
      const deleted = await this.client.messageDelete(String(uid), { uid: true })
      if (!deleted) throw new ConnectorError(`imap remove failed: message ${uid} was not deleted`, 'CONNECTOR_PROVIDER_FAILED')
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      await this.client.logout()
    } catch (error: unknown) {
      // Logout fails when the socket already closed; force-close ensures no descriptor leaks.
      void error
      this.client.close()
    }
  }
}

// ---- SMTP transport ----

/** Pure-JS `SmtpTransport` over `nodemailer` with disabled logging and secret-redacted errors. */
export class NodemailerSmtpTransport implements SmtpTransport {
  private closed = false

  /**
   * @param client - `nodemailer` transporter instance.
   * @param secrets - credential variants scrubbed from errors.
   */
  constructor(
    private readonly client: NodemailerClient,
    private readonly secrets: readonly string[],
  ) {}

  async send(from: string, draft: MailDraftInput, signal: AbortSignal): Promise<void> {
    throwIfAborted(signal, 'smtp', 'send')
    const sender = requireAddress(from)
    const to = draft.to.map(requireAddress)
    if (to.length === 0) throw new ConnectorError('smtp send requires at least one recipient', 'CONNECTOR_INVALID_INPUT')
    const cc = draft.cc.map(requireAddress)
    const mail: SendMailOptions = {
      from: sender,
      to,
      ...cc.length === 0 ? {} : { cc },
      subject: draft.subject,
      text: draft.body,
      ...draft.inReplyTo === undefined ? {} : { inReplyTo: draft.inReplyTo, references: draft.inReplyTo },
      signal,
    }
    await raceAbort(signal, 'smtp', 'send', this.secrets, async () => {
      const info = await this.client.sendMail(mail)
      if (Array.isArray(info.rejected) && info.rejected.length > 0) {
        throw new ConnectorError('smtp send rejected recipients', 'CONNECTOR_PROVIDER_FAILED')
      }
    })
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.closed = true
    this.client.close()
    return Promise.resolve()
  }
}

// ---- iCalendar (RFC 5545) helpers ----

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function formatIcsUtc(rfc3339: string): string {
  const ms = Date.parse(rfc3339)
  if (Number.isNaN(ms)) throw new ConnectorError('event time must be a valid RFC 3339 timestamp', 'CONNECTOR_INVALID_INPUT')
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

function parseIcsTime(value: string): string {
  const trimmed = value.trim()
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(trimmed)
  if (dateTime !== null) {
    return `${dateTime[1]}-${dateTime[2]}-${dateTime[3]}T${dateTime[4]}:${dateTime[5]}:${dateTime[6]}Z`
  }
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed)
  if (dateOnly !== null) {
    return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00Z`
  }
  return trimmed
}

function stripMailto(value: string): string {
  return value.trim().replace(/^mailto:/i, '')
}

function partstatToResponse(partstat: string): string {
  switch (partstat.toUpperCase()) {
    case 'ACCEPTED': return 'accepted'
    case 'DECLINED': return 'declined'
    case 'TENTATIVE': return 'tentative'
    default: return 'needs-action'
  }
}

function responseToPartstat(response: EventResponse): string {
  switch (response) {
    case 'accepted': return 'ACCEPTED'
    case 'declined': return 'DECLINED'
    case 'tentative': return 'TENTATIVE'
  }
}

/**
 * Parse the first `VEVENT` inside an iCalendar payload into a {@link CalendarEvent}.
 * @param id - resource href used as the event id.
 * @param ics - iCalendar text.
 * @param ownerAddress - account owner email address for reading participation status.
 * @returns parsed calendar event.
 * @throws ConnectorError `CONNECTOR_PROVIDER_FAILED` when no `VEVENT` component is present.
 */
export function parseIcsEvent(id: string, ics: string, ownerAddress: string): CalendarEvent {
  const unfolded = ics.replace(/\r?\n[ \t]/g, '')
  const lines = unfolded.split(/\r?\n/)
  let inEvent = false
  let foundEvent = false
  let title = ''
  let start = ''
  let end = ''
  let location = ''
  let description = ''
  let organizer = ''
  let response = 'needs-action'
  const attendees: string[] = []
  const ownerLower = ownerAddress.toLowerCase()

  for (const line of lines) {
    const upper = line.trim().toUpperCase()
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true
      foundEvent = true
      continue
    }
    if (upper === 'END:VEVENT') break
    if (!inEvent) continue
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const left = line.slice(0, colon)
    const value = line.slice(colon + 1)
    const semi = left.indexOf(';')
    const prop = (semi < 0 ? left : left.slice(0, semi)).trim().toUpperCase()
    const params = semi < 0 ? [] : left.slice(semi + 1).split(';')
    switch (prop) {
      case 'SUMMARY': title = unescapeIcsText(value); break
      case 'LOCATION': location = unescapeIcsText(value); break
      case 'DESCRIPTION': description = unescapeIcsText(value); break
      case 'DTSTART': start = parseIcsTime(value); break
      case 'DTEND': end = parseIcsTime(value); break
      case 'ORGANIZER': organizer = stripMailto(value); break
      case 'ATTENDEE': {
        const address = stripMailto(value)
        attendees.push(address)
        if (address.toLowerCase() === ownerLower) {
          const partstat = params.find(p => p.toUpperCase().startsWith('PARTSTAT='))?.slice('PARTSTAT='.length)
          if (partstat !== undefined) response = partstatToResponse(partstat)
        }
        break
      }
      default: break
    }
  }
  if (!foundEvent) throw new ConnectorError('caldav event payload did not contain a VEVENT', 'CONNECTOR_PROVIDER_FAILED')
  return { id, title, start, end: end || start, attendees, location, description, organizer, response }
}

/**
 * Serialize a calendar event into an RFC 5545 iCalendar string.
 * @param uid - unique event identifier.
 * @param event - event fields.
 * @param organizer - organizer email address.
 * @param nowIso - current RFC 3339 timestamp for `DTSTAMP`.
 * @returns iCalendar text with CRLF line endings.
 */
export function buildIcsEvent(uid: string, event: EventInput, organizer: string, nowIso: string): string {
  const attendees = event.attendees.map(requireAddress)
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Moonweave//Orsus Connectors//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatIcsUtc(nowIso)}`,
    `DTSTART:${formatIcsUtc(event.start)}`,
    `DTEND:${formatIcsUtc(event.end)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
    ...event.location === '' ? [] : [`LOCATION:${escapeIcsText(event.location)}`],
    ...event.description === '' ? [] : [`DESCRIPTION:${escapeIcsText(event.description)}`],
    ...organizer === '' ? [] : [`ORGANIZER:mailto:${organizer}`],
    ...attendees.map(address => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${address}`),
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return `${lines.join('\r\n')}\r\n`
}

/**
 * Update or append an attendee's `PARTSTAT` inside an iCalendar `VEVENT`.
 * @param ics - existing iCalendar payload.
 * @param attendee - attendee address.
 * @param response - participation response.
 * @returns updated iCalendar payload.
 * @throws ConnectorError `CONNECTOR_INVALID_INPUT` for an invalid address or `CONNECTOR_PROVIDER_FAILED` when no `VEVENT` is found.
 */
export function updateAttendeePartstat(ics: string, attendee: string, response: EventResponse): string {
  const address = requireAddress(attendee)
  const target = address.toLowerCase()
  const partstat = responseToPartstat(response)
  const unfolded = ics.replace(/\r?\n[ \t]/g, '')
  const lines = unfolded.split(/\r?\n/)
  let inEvent = false
  let foundEvent = false
  let updatedAttendee = false
  const out: string[] = []

  for (const line of lines) {
    const upper = line.trim().toUpperCase()
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true
      foundEvent = true
      out.push(line)
      continue
    }
    if (upper === 'END:VEVENT' && inEvent) {
      if (!updatedAttendee) out.push(`ATTENDEE;PARTSTAT=${partstat}:mailto:${address}`)
      inEvent = false
      out.push(line)
      continue
    }
    if (inEvent) {
      const colon = line.indexOf(':')
      if (colon > 0) {
        const left = line.slice(0, colon)
        const value = line.slice(colon + 1)
        const semi = left.indexOf(';')
        const prop = (semi < 0 ? left : left.slice(0, semi)).trim().toUpperCase()
        if (prop === 'ATTENDEE' && stripMailto(value).toLowerCase() === target) {
          updatedAttendee = true
          const nextLeft = /;PARTSTAT=[^;:]*/i.test(left)
            ? left.replace(/;PARTSTAT=[^;:]*/i, `;PARTSTAT=${partstat}`)
            : `${left};PARTSTAT=${partstat}`
          out.push(`${nextLeft}:${value}`)
          continue
        }
      }
    }
    out.push(line)
  }
  if (!foundEvent) throw new ConnectorError('caldav event payload did not contain a VEVENT', 'CONNECTOR_PROVIDER_FAILED')
  return out.join('\r\n')
}

// ---- CalDAV response parsing helpers ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readDavText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (isRecord(value)) {
    if (typeof value._text === 'string') return value._text
    if (typeof value._cdata === 'string') return value._cdata
  }
  return undefined
}

function hasInvalidSyncTokenError(response: DAVResponse): boolean {
  if (typeof response.raw === 'string' && response.raw.includes('valid-sync-token')) return true
  if (isRecord(response.error) && Object.hasOwn(response.error, 'validSyncToken')) return true
  if (Array.isArray(response.propStats)) {
    return response.propStats.some(stat => isRecord(stat.error) && Object.hasOwn(stat.error, 'validSyncToken'))
  }
  return false
}

function extractSyncToken(responses: readonly DAVResponse[]): string | undefined {
  for (const response of responses) {
    if (!isRecord(response.raw)) continue
    const multistatus = response.raw.multistatus
    if (!isRecord(multistatus)) continue
    const token = readDavText(multistatus.syncToken)
    if (token !== undefined) return token
  }
  return undefined
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`
}

function normalizedPathname(href: string, base: string): string {
  return new URL(href, base).pathname.replace(/\/+$/, '')
}

// ---- CalDAV transport ----

/** Pure-JS `CalDavTransport` over `tsdav` (`DAVClient`) with RFC 6578 sync-token catch-up and iCalendar parsing. */
export class TsdavCalDavTransport implements CalDavTransport {
  private readonly collectionUrl: string
  private readonly origin: string
  private readonly calendar: DAVCalendar

  /**
   * @param client - `tsdav` client configured for the calendar collection.
   * @param collectionUrl - absolute CalDAV calendar collection URL.
   * @param ownerAddress - account owner email address.
   * @param spec - resolved provider bounds.
   * @param secrets - credential variants scrubbed from errors.
   * @param newId - unique id generator for new event UIDs.
   * @param now - RFC 3339 current time supplier.
   */
  constructor(
    private readonly client: TsdavClient,
    collectionUrl: string,
    private readonly ownerAddress: string,
    private readonly spec: ImapCaldavProviderSpec,
    private readonly secrets: readonly string[],
    private readonly newId: () => string = randomUUID,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    const parsed = new URL(collectionUrl)
    this.collectionUrl = ensureTrailingSlash(parsed.href)
    this.origin = parsed.origin
    this.calendar = { url: this.collectionUrl }
  }

  private requestOptions(signal: AbortSignal, operation: string): RequestInit {
    throwIfAborted(signal, 'caldav', operation)
    return { signal: AbortSignal.any([signal, AbortSignal.timeout(this.spec.requestTimeoutMs)]) }
  }

  private resolveHref(href: string): string {
    const resolved = new URL(href, this.collectionUrl)
    if (resolved.origin !== this.origin) {
      throw new ConnectorError('caldav resource href must stay on the configured calendar origin', 'CONNECTOR_INVALID_INPUT')
    }
    return resolved.href
  }

  async sync(syncToken: string | undefined, signal: AbortSignal): Promise<CalDavSync> {
    const fetchOptions = this.requestOptions(signal, 'sync')
    return raceAbort(signal, 'caldav', 'sync', this.secrets, async () => {
      const responses = await this.client.syncCollection({
        url: this.collectionUrl,
        props: { 'd:getetag': {} },
        syncLevel: 1,
        ...syncToken === undefined ? {} : { syncToken },
        fetchOptions,
      })
      if (responses.some(res => res.status >= 400 && res.status < 500 && hasInvalidSyncTokenError(res))) {
        return { status: 'token-invalid' }
      }
      const nextToken = extractSyncToken(responses) ?? syncToken ?? ''
      const collectionPath = normalizedPathname(this.collectionUrl, this.collectionUrl)
      const deletedChanges: CalDavChange[] = []
      const changedHrefs: string[] = []
      for (const res of responses) {
        const isCollection = res.href === undefined
          || normalizedPathname(res.href, this.collectionUrl) === collectionPath
          || isRecord(res.props) && isRecord(res.props.resourcetype) && Object.hasOwn(res.props.resourcetype, 'collection')
        if (res.status === 404 && !isCollection && res.href !== undefined) {
          deletedChanges.push({ href: res.href, deleted: true })
          continue
        }
        if (!res.ok || res.status >= 400) {
          throw new ConnectorError(`caldav sync failed with status ${res.status}`, 'CONNECTOR_PROVIDER_FAILED')
        }
        if (!isCollection && res.href !== undefined) changedHrefs.push(res.href)
      }
      const updatedChanges: CalDavChange[] = []
      if (changedHrefs.length > 0) {
        const objectUrls = changedHrefs.map(href => this.resolveHref(href))
        const objects = await this.client.calendarMultiGet({
          url: this.collectionUrl,
          props: { 'd:getetag': {}, 'c:calendar-data': {} },
          objectUrls,
          depth: '1',
          fetchOptions,
        })
        for (const obj of objects) {
          if (!obj.ok || obj.status >= 400 || obj.href === undefined) continue
          const data = isRecord(obj.props) ? readDavText(obj.props.calendarData) : undefined
          if (data === undefined) continue
          updatedChanges.push({
            href: obj.href,
            deleted: false,
            event: parseIcsEvent(obj.href, data, this.ownerAddress),
          })
        }
      }
      return { status: 'ok', changes: [...updatedChanges, ...deletedChanges], syncToken: nextToken }
    })
  }

  async search(query: string, limit: number, signal: AbortSignal): Promise<readonly CalendarEvent[]> {
    const fetchOptions = this.requestOptions(signal, 'search')
    if (limit <= 0) return []
    return raceAbort(signal, 'caldav', 'search', this.secrets, async () => {
      const objects = await this.client.fetchCalendarObjects({ calendar: this.calendar, fetchOptions })
      const needle = query.trim().toLowerCase()
      const events: CalendarEvent[] = []
      for (const obj of objects) {
        if (typeof obj.data !== 'string' || !obj.data.includes('BEGIN:VEVENT')) continue
        const event = parseIcsEvent(obj.url, obj.data, this.ownerAddress)
        if (needle === ''
          || event.title.toLowerCase().includes(needle)
          || event.location.toLowerCase().includes(needle)
          || event.description.toLowerCase().includes(needle)) {
          events.push(event)
        }
      }
      return events.sort((a, b) => a.start.localeCompare(b.start)).slice(0, limit)
    })
  }

  async get(href: string, signal: AbortSignal): Promise<CalendarEvent> {
    const fetchOptions = this.requestOptions(signal, 'get')
    const url = this.resolveHref(href)
    return raceAbort(signal, 'caldav', 'get', this.secrets, async () => {
      const objects = await this.client.fetchCalendarObjects({ calendar: this.calendar, objectUrls: [url], fetchOptions })
      const found = objects.find(obj => typeof obj.data === 'string')
      if (found === undefined || typeof found.data !== 'string') {
        throw new ConnectorError('caldav get failed: event not found', 'CONNECTOR_PROVIDER_FAILED')
      }
      return parseIcsEvent(href, found.data, this.ownerAddress)
    })
  }

  async put(event: EventInput, signal: AbortSignal): Promise<string> {
    const fetchOptions = this.requestOptions(signal, 'put')
    const uid = this.newId()
    const filename = `${uid}.ics`
    const iCalString = buildIcsEvent(uid, event, this.ownerAddress, this.now())
    return raceAbort(signal, 'caldav', 'put', this.secrets, async () => {
      const response = await this.client.createCalendarObject({
        calendar: this.calendar,
        iCalString,
        filename,
        fetchOptions,
      })
      if (!response.ok) {
        throw new ConnectorError(`caldav put failed with status ${response.status}`, 'CONNECTOR_PROVIDER_FAILED')
      }
      const location = response.headers.get('location')
      return new URL(location ?? filename, this.collectionUrl).href
    })
  }

  async respond(href: string, attendee: string, response: EventResponse, signal: AbortSignal): Promise<void> {
    const fetchOptions = this.requestOptions(signal, 'respond')
    const url = this.resolveHref(href)
    await raceAbort(signal, 'caldav', 'respond', this.secrets, async () => {
      const objects = await this.client.fetchCalendarObjects({ calendar: this.calendar, objectUrls: [url], fetchOptions })
      const found = objects.find(obj => typeof obj.data === 'string')
      if (found === undefined || typeof found.data !== 'string') {
        throw new ConnectorError('caldav respond failed: event not found', 'CONNECTOR_PROVIDER_FAILED')
      }
      const updated = updateAttendeePartstat(found.data, attendee, response)
      const res = await this.client.updateCalendarObject({
        calendarObject: {
          url: found.url,
          ...found.etag === undefined ? {} : { etag: found.etag },
          data: updated,
        },
        fetchOptions,
      })
      if (!res.ok) {
        throw new ConnectorError(`caldav respond failed with status ${res.status}`, 'CONNECTOR_PROVIDER_FAILED')
      }
    })
  }

  close(): Promise<void> {
    // DAVClient uses stateless HTTP requests; closing requires no persistent teardown.
    return Promise.resolve()
  }
}

// ---- Service factory & Cordis plugin ----

/**
 * Build the `ImapCaldavTransports` service over pure-JS `imapflow`, `nodemailer`, and `tsdav` clients.
 * @param spec - resolved timeout, size, and TLS settings.
 * @param factories - optional client factories for deterministic testing.
 * @returns transport service ready to provide as `ctx.imapCaldavTransports`.
 */
export function createImapCaldavTransports(
  spec: ImapCaldavProviderSpec = resolveImapCaldavProviderConfig(),
  factories: ImapCaldavTransportFactories = {},
): ImapCaldavTransports {
  const createImap = factories.createImap ?? ((options: ImapFlowOptions): ImapFlowClient => new ImapFlow(options))
  const createSmtp = factories.createSmtp ?? ((options: SMTPTransportOptions): NodemailerClient => createTransport(options))
  const createCalDav = factories.createCalDav ?? ((options: TsdavClientOptions): TsdavClient => new DAVClient(options))

  return {
    async imap(endpoint: ServerEndpoint, signal: AbortSignal): Promise<ImapTransport> {
      throwIfAborted(signal, 'imap', 'connect')
      if (endpoint.host === undefined || endpoint.host.trim() === '') {
        throw new ConnectorError('imap endpoint requires a host', 'CONNECTOR_INVALID_INPUT')
      }
      const secure = endpoint.secure ?? true
      const port = endpoint.port ?? (secure ? 993 : 143)
      const secrets = secretVariants(endpoint)
      const client = createImap({
        host: endpoint.host,
        port,
        secure,
        auth: { user: endpoint.username, pass: endpoint.password },
        logger: false,
        logRaw: false,
        emitLogs: false,
        disableAutoIdle: true,
        connectionTimeout: spec.connectTimeoutMs,
        socketTimeout: spec.socketTimeoutMs,
        maxResponseSize: Math.max(spec.maxMessageBytes * 2, 1_048_576),
        ...secure ? {} : { doSTARTTLS: spec.requireStartTls },
        tls: { rejectUnauthorized: spec.rejectUnauthorized },
      })
      const transport = new ImapFlowTransport(client, spec, secrets)
      try {
        await raceAbort(signal, 'imap', 'connect', secrets, () => client.connect())
        return transport
      } catch (error: unknown) {
        client.close()
        throw providerError('imap', 'connect', error, secrets)
      }
    },

    smtp(endpoint: ServerEndpoint, signal: AbortSignal): Promise<SmtpTransport> {
      try {
        throwIfAborted(signal, 'smtp', 'connect')
        if (endpoint.host === undefined || endpoint.host.trim() === '') {
          throw new ConnectorError('smtp endpoint requires a host', 'CONNECTOR_INVALID_INPUT')
        }
        const secure = endpoint.secure ?? true
        const port = endpoint.port ?? (secure ? 465 : 587)
        const secrets = secretVariants(endpoint)
        const client = createSmtp({
          host: endpoint.host,
          port,
          secure,
          ...secure ? {} : { requireTLS: spec.requireStartTls },
          auth: { user: endpoint.username, pass: endpoint.password },
          connectionTimeout: spec.connectTimeoutMs,
          greetingTimeout: spec.connectTimeoutMs,
          socketTimeout: spec.socketTimeoutMs,
          tls: { rejectUnauthorized: spec.rejectUnauthorized },
          logger: false,
          debug: false,
          disableFileAccess: true,
          disableUrlAccess: true,
        })
        return Promise.resolve(new NodemailerSmtpTransport(client, secrets))
      } catch (error: unknown) {
        return Promise.reject(providerError('smtp', 'connect', error, secretVariants(endpoint)))
      }
    },

    caldav(endpoint: ServerEndpoint, signal: AbortSignal): Promise<CalDavTransport> {
      try {
        throwIfAborted(signal, 'caldav', 'connect')
        if (endpoint.url === undefined || endpoint.url.trim() === '') {
          throw new ConnectorError('caldav endpoint requires a collection url', 'CONNECTOR_INVALID_INPUT')
        }
        const secrets = secretVariants(endpoint)
        const client = createCalDav({
          serverUrl: endpoint.url,
          credentials: { username: endpoint.username, password: endpoint.password },
          authMethod: 'Basic',
          defaultAccountType: 'caldav',
        })
        return Promise.resolve(new TsdavCalDavTransport(
          client,
          endpoint.url,
          endpoint.username,
          spec,
          secrets,
          factories.newId,
          factories.now,
        ))
      } catch (error: unknown) {
        return Promise.reject(providerError('caldav', 'connect', error, secretVariants(endpoint)))
      }
    },
  }
}

/**
 * Build the Cordis plugin over explicit transport factories; the module itself is the plugin over the defaults.
 * @param factories - optional client factories for deterministic testing.
 * @returns Cordis plugin object providing `ctx.imapCaldavTransports`.
 */
export function createImapCaldavTransportsPlugin(factories: ImapCaldavTransportFactories = {}): ImapCaldavTransportsPlugin {
  return {
    name,
    inject,
    Config,
    apply(ctx: Context, config: ConfigInput = {}): void {
      const spec = resolveImapCaldavProviderConfig(config)
      const service = createImapCaldavTransports(spec, factories)
      ctx.effect(() => ctx.provide('imapCaldavTransports', service), name)
    },
  }
}

/**
 * Mount `ctx.imapCaldavTransports` over the default pure-JS `imapflow`, `nodemailer`, and `tsdav` clients.
 * @param ctx - Host Cordis context.
 * @param config - settings from `cordis.yml`.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when a setting is out of range.
 */
export function apply(ctx: Context, config: ConfigInput = {}): void {
  const spec = resolveImapCaldavProviderConfig(config)
  const service = createImapCaldavTransports(spec)
  ctx.effect(() => ctx.provide('imapCaldavTransports', service), name)
}
