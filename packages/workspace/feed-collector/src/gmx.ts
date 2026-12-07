/** Read-only IMAP for fixed mailbox providers. App passwords stay in Host credentials. */
import { randomUUID } from 'node:crypto'
import { connect as connectTls } from 'node:tls'
import { credentialKey, type CredentialProvider } from '@moonweaveai/cantilune-credentials'
import PostalMime, { decodeWords } from 'postal-mime'
import { FeedAccountError } from './account-errors.ts'
import { readableAlertText } from './mail-text.ts'
import { mailboxProviders, type MailboxProvider } from './mailbox-providers.ts'
import type { FeedAccountResult, FeedFlow, MailboxConnection, ParsedFeedItem } from './types.ts'

function gmxProvider(): MailboxProvider {
  const provider = mailboxProviders.find(provider => provider.id === 'gmx')
  if (provider === undefined) throw new Error('GMX mailbox provider is missing')
  return provider
}
const GMX = gmxProvider()
const PORT = 993
const MAX_RESPONSE_BYTES = 1024 * 1024
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}$/

interface StoredMailbox {
  version: 1
  address: string
  password: string
  revision?: string
}

/** Line and literal reader used by the IMAP session. */
export interface ImapChannel {
  /** Write one protocol line without a trailing newline.
   * @param line - Command text.
   */
  send(line: string): Promise<void>
  /** Read the next protocol line without its newline.
   * @returns The line.
   */
  readLine(): Promise<string>
  /** Read an IMAP literal of the stated size.
   * @param size - Byte count announced by the server.
   * @returns The literal text.
   */
  readBytes(size: number): Promise<Buffer>
}

interface AlertText {
  maxBodyBytes: number
  subject?: RegExp
}

class MailboxLoginError extends FeedAccountError {
  constructor(code: 'denied' | 'reconnect-required', readonly credentialsRejected: boolean) {
    super(code, 'Mailbox login failed')
  }
}

/** One mailbox read. */
export interface MailboxRead {
  address: string
  password: string
  flow: 'F2' | 'F5' | 'F6'
  sender?: string
  query?: string
  alertText?: AlertText
  identify?: true
}

function mailboxOf(value: unknown): StoredMailbox | undefined {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1) return undefined
  if ('denied' in value && value.denied === true) return undefined
  if (!('address' in value) || typeof value.address !== 'string' || !EMAIL.test(value.address)) return undefined
  if (!('password' in value) || !appPassword(value.password)) return undefined
  return { version: 1, address: value.address, password: value.password, ...('revision' in value && typeof value.revision === 'string' && { revision: value.revision }) }
}

function appPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000\r\n]/.test(value)
}

function quote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

/** Build the LOGIN command. The password is a following literal, not part of the tag line.
 * @param tag - Command tag.
 * @param address - Mailbox address.
 * @param password - App password.
 * @returns The tag line and the literal that follows the server continuation.
 */
export function imapLogin(tag: string, address: string, password: string): { command: string; literal: string } {
  return { command: `${tag} LOGIN ${quote(address)} {${Buffer.byteLength(password)}}`, literal: password }
}

/** Build the UID search for one mailbox flow.
 * @param tag - Command tag.
 * @param flow - F2 and F5 select a sender. F6 selects flagged messages.
 * @param sender - Sender address for F2 or F5.
 * @returns The search command, or undefined when the sender is not an address.
 */
export function imapSearch(tag: string, flow: 'F2' | 'F5' | 'F6', sender?: string): string | undefined {
  if (flow === 'F6') return `${tag} UID SEARCH FLAGGED`
  if (!sender || !EMAIL.test(sender)) return undefined
  return `${tag} UID SEARCH FROM ${quote(sender)}`
}

function validSearchText(query: string): boolean {
  return query.length > 0 && Buffer.byteLength(query) <= 512 && !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(query)
}

// RFC 3501 §6.4.4: non-ASCII criteria use a synchronizing literal with an explicit charset.
async function sendSearch(channel: ImapChannel, command: string, query: string | undefined): Promise<void> {
  if (query === undefined) return channel.send(command)
  if (/^[\x20-\x7e]+$/.test(query)) return channel.send(`${command} TEXT ${quote(query)}`)
  await channel.send(`${command.replace(' UID SEARCH ', ' UID SEARCH CHARSET UTF-8 ')} TEXT {${Buffer.byteLength(query)}}`)
  const response = await channel.readLine()
  if (!response.startsWith('+')) throw new FeedAccountError('protocol', 'Mailbox search refused the text encoding')
  await channel.send(query)
}

/** Parse a UID FETCH response into feed items.
 * @param body - Untagged fetch text, including header literals.
 * @param sender - When present, retain only messages from this address.
 * @returns Items in server order, at most 30.
 */
export function parseImapFetch(body: string, sender?: string): readonly ParsedFeedItem[] {
  return imapRows(body, sender).map(row => row.item)
}

type ImapRow = { uid: string; item: ParsedFeedItem }

function imapRows(body: string, sender?: string): ImapRow[] {
  const items: ImapRow[] = []
  const pattern = /UID (\d+) BODY\[HEADER\.FIELDS \(SUBJECT DATE MESSAGE-ID(?: FROM)?\)\] \{(\d+)\}/g
  for (const match of body.matchAll(pattern)) {
    if (items.length >= 30) break
    const uid = match[1]
    const size = Number(match[2])
    const delimiter = match.index + match[0].length
    const start = delimiter + (body.startsWith('\r\n', delimiter) ? 2 : body.startsWith('\n', delimiter) ? 1 : 0)
    if (!uid || !Number.isSafeInteger(size) || size > MAX_RESPONSE_BYTES) continue
    const row = imapHeader(uid, Buffer.from(body.slice(start)).subarray(0, size), sender)
    if (row) items.push(row)
  }
  return items
}

function imapHeader(uid: string, bytes: Buffer, sender?: string): ImapRow | undefined {
  const header = bytes.toString('utf8').replace(/\r\n[ \t]/g, ' ')
  if (sender) {
    if ([...header.matchAll(/^From:/gim)].length !== 1) return undefined
    const from = headerField(header, 'From')
    const address = from === undefined ? undefined : (/^[^<>]*<([^<>]+)>$/.exec(from)?.[1] ?? from).trim()
    if (!address || address.toLowerCase() !== sender.toLowerCase()) return undefined
  }
  const subject = headerField(header, 'Subject')
  const messageId = headerField(header, 'Message-ID')
  const date = headerField(header, 'Date')
  const title = subject || '(no subject)'
  const published = date ? new Date(date) : undefined
  const publishedAt = published && !Number.isNaN(published.getTime()) ? published.toISOString() : undefined
  return { uid, item: {
    id: messageId?.replace(/[<>]/g, '') || uid,
    title: title.slice(0, 512),
    ...(publishedAt && { publishedAt }),
  } }
}

function headerField(header: string, name: string): string | undefined {
  const match = new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(header)
  const value = match?.[1]?.replace(/\s+/g, ' ').trim()
  return value || undefined
}

async function readTagged(
  channel: ImapChannel, tag: string, onLiteral?: (line: string, bytes: Buffer) => void,
): Promise<{ status: string; line: string; body: string }> {
  let body = ''
  let totalBytes = 0
  for (;;) {
    const line = await channel.readLine()
    totalBytes += Buffer.byteLength(line) + 2
    if (line.startsWith('* BYE') || totalBytes > MAX_RESPONSE_BYTES) throw new FeedAccountError('protocol')
    const literal = /\{(\d+)\}$/.exec(line)
    if (literal?.[1]) {
      const size = Number(literal[1])
      totalBytes += size
      if (!Number.isSafeInteger(size) || totalBytes > MAX_RESPONSE_BYTES) throw new FeedAccountError('protocol')
      const bytes = await channel.readBytes(size)
      if (bytes.length !== size) throw new FeedAccountError('protocol')
      if (onLiteral) {
        const trailer = await channel.readLine()
        totalBytes += Buffer.byteLength(trailer) + 2
        if (totalBytes > MAX_RESPONSE_BYTES || !/^ *(?:(?:UID|RFC822\.SIZE) \d+ *)*\)$/i.test(trailer)) {
          throw new FeedAccountError('protocol')
        }
        onLiteral(`${line} ${trailer}`, bytes)
      } else body += `${line}\n${bytes.toString('utf8')}`
      continue
    }
    body += `${line}\n`
    if (line.startsWith(`${tag} `)) return { status: line.split(' ', 3)[1]?.toUpperCase() ?? '', line, body }
  }
}

async function attachMailboxText(channel: ImapChannel, rows: readonly ImapRow[], sender: string | undefined,
  options: AlertText): Promise<ParsedFeedItem[]> {
  if (rows.length === 0) return []
  const cap = Math.min(MAX_RESPONSE_BYTES / 16, Math.floor((MAX_RESPONSE_BYTES - 32 * 1024) / rows.length))
  const selected = new Set(rows.map(row => row.uid))
  const messages = new Map<string, Buffer>()
  const seen = new Set<string>()
  await channel.send(`A5 UID FETCH ${[...selected].join(',')} (RFC822.SIZE BODY.PEEK[]<0.${cap}>)`)
  const fetched = await readTagged(channel, 'A5', (line, raw) => {
    if (!/^\* \d+ FETCH \(/i.test(line) || !/(?:\(| )BODY\[\](?:<0>)? \{\d+\}(?= )/i.test(line)) return
    const uid = /(?:\(| )UID ([1-9]\d*)(?=[ )])/i.exec(line)?.[1]
    if (!uid || !selected.has(uid)) return
    if (seen.has(uid)) { messages.delete(uid); return }
    seen.add(uid)
    const size = Number(/(?:\(| )RFC822\.SIZE (\d+)(?=[ )])/i.exec(line)?.[1])
    if (size === raw.length && raw.length <= cap) messages.set(uid, raw)
  })
  if (fetched.status !== 'OK') return rows.map(row => row.item)
  const items = await Promise.all(rows.map(async ({ uid, item }): Promise<ParsedFeedItem | undefined> => {
    const raw = messages.get(uid)
    if (!raw) return item
    let mail: Awaited<ReturnType<typeof PostalMime.parse>>
    try {
      mail = await PostalMime.parse(raw, { rfc822Attachments: true, maxNestingDepth: 12, maxPartCount: 64, maxHeadersSize: cap })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error)
        || !['EMAXNESTINGDEPTH', 'EMAXHEADERSIZE', 'EMAXPARTCOUNT', 'EMAXFORWARDEDADDRESSES'].includes(String(error.code))) throw error
      return item
    }
    if (sender && (mail.headers.filter(header => header.key === 'from').length !== 1
      || mail.from?.address?.toLowerCase() !== sender.toLowerCase())) return undefined
    const text = readableAlertText(mail.text, mail.html)
    if (!text) return item
    const bytes = Buffer.from(text)
    if (bytes.length <= options.maxBodyBytes) return { ...item, content: { format: 'text', text } }
    let end = options.maxBodyBytes
    while (((bytes[end] ?? 0) & 0xc0) === 0x80) end--
    return { ...item, content: { format: 'text', text: bytes.subarray(0, end).toString('utf8'), truncated: true } }
  }))
  return items.filter(item => item !== undefined)
}

function loginRefusal(line: string, code: 'denied' | 'reconnect-required'): FeedAccountError {
  const reason = /^A1 NO +\[([A-Z-]+)\]/i.exec(line)?.[1]?.toUpperCase()
  if (reason === 'LIMIT') return new FeedAccountError('rate-limited')
  if (reason && ['UNAVAILABLE', 'SERVERBUG', 'INUSE', 'TEMPFAIL', 'TRYLATER'].includes(reason)) {
    return new FeedAccountError('unavailable')
  }
  return new MailboxLoginError(code, reason === 'AUTHENTICATIONFAILED' || reason === 'EXPIRED')
}

async function selectInbox(channel: ImapChannel, address: string, password: string, loginFailure: 'denied' | 'reconnect-required', identify?: true): Promise<void> {
  const greeting = await channel.readLine()
  if (!/^\* OK(?: |$)/i.test(greeting)) throw new FeedAccountError('protocol', 'Mailbox greeting failed')
  if (identify) {
    await channel.send('A0 ID ("name" "Cantilune" "vendor" "MoonweaveAI")')
    const identified = await readTagged(channel, 'A0')
    if (identified.status !== 'OK') throw new FeedAccountError('protocol', 'Mailbox identification failed')
  }
  const login = imapLogin('A1', address, password)
  await channel.send(login.command)
  const continued = await channel.readLine()
  if (!continued.startsWith('+')) {
    if (/^A1 NO(?: |$)/i.test(continued)) throw loginRefusal(continued, loginFailure)
    throw new FeedAccountError('protocol', 'Mailbox login failed')
  }
  await channel.send(login.literal)
  const logged = await readTagged(channel, 'A1')
  if (logged.status === 'NO') throw loginRefusal(logged.line, loginFailure)
  if (logged.status !== 'OK') throw new FeedAccountError('protocol', 'Mailbox login failed')
  await channel.send('A2 EXAMINE INBOX')
  const examined = await readTagged(channel, 'A2')
  if (examined.status !== 'OK') throw new FeedAccountError('denied', 'Mailbox selection failed')
}

/** Read flagged messages or one sender's messages from an open IMAP session.
 * @param channel - Connected IMAP channel that has already sent its greeting.
 * @param request - Address, app password, and flow.
 * @returns Parsed messages. The password is never copied into an error.
 */
export async function readImapSession(channel: ImapChannel, request: MailboxRead): Promise<readonly ParsedFeedItem[]> {
  const search = imapSearch('A3', request.flow, request.sender)
  if (!search || (request.query !== undefined && !validSearchText(request.query))) throw new FeedAccountError('invalid-input')
  await selectInbox(channel, request.address, request.password, 'reconnect-required', request.identify)
  await sendSearch(channel, search, request.query)
  const found = await readTagged(channel, 'A3')
  if (found.status !== 'OK') throw new FeedAccountError('protocol', 'Mailbox search failed')
  const searchRows = [...found.body.matchAll(/^\* SEARCH(?: (.*))?$/gim)]
  if (request.query !== undefined && searchRows.length === 0) throw new FeedAccountError('protocol', 'Mailbox search response missing')
  const ids = searchRows.flatMap(match => (match[1] ?? '').trim().split(/ +/)
    .filter(id => /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 0xffff_ffff))
  const selected = request.query === undefined ? ids.slice(-30)
    : [...new Set(ids)].sort((left, right) => Number(right) - Number(left)).slice(0, 30)
  if (selected.length === 0) {
    await channel.send('A5 LOGOUT')
    return []
  }
  const sender = request.flow === 'F6' ? undefined : request.sender
  await channel.send(`A4 UID FETCH ${selected.join(',')} (BODY.PEEK[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID${sender ? ' FROM' : ''})])`)
  const selectedUids = new Set(selected)
  const rows = new Map<string, ImapRow>()
  const fetched = await readTagged(channel, 'A4', (line, bytes) => {
    if (!/^\* \d+ FETCH \(/i.test(line)
      || !/(?:\(| )BODY\[HEADER\.FIELDS \(SUBJECT DATE MESSAGE-ID(?: FROM)?\)\] \{\d+\}(?= )/i.test(line)) return
    const uid = /(?:\(| )UID ([1-9]\d*)(?=[ )])/i.exec(line)?.[1]
    if (!uid || !selectedUids.has(uid) || rows.has(uid)) return
    const row = imapHeader(uid, bytes, sender)
    if (row) rows.set(uid, row)
  })
  if (fetched.status !== 'OK') throw new FeedAccountError('protocol', 'Mailbox header read failed')
  const headers = request.query === undefined ? [...rows.values()] : selected.flatMap(uid => rows.get(uid) ?? [])
  if (request.alertText) {
    const matches = headers.flatMap((row) => {
      const title = decodeWords(row.item.title).slice(0, 512)
      if (request.alertText?.subject && !request.alertText.subject.test(title)) return []
      return [{ ...row, item: { ...row.item, title } }]
    })
    const alerts = await attachMailboxText(channel, matches, sender, request.alertText)
    await channel.send('A6 LOGOUT')
    return alerts
  }
  await channel.send('A5 LOGOUT')
  return headers.map(row => row.item)
}

type ConnectedChannel = ImapChannel & { close(): void }
type MailboxTarget = { host: string; login: string; alternateLogin?: string }

function tlsChannel(signal: AbortSignal, host: string): Promise<ConnectedChannel> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const socket = connectTls({ host, port: PORT, servername: host, minVersion: 'TLSv1.2' })
    let buffer = Buffer.alloc(0)
    let failure: FeedAccountError | undefined
    let waiter: { size: number | 'line'; resolve: (bytes: Buffer) => void; reject: (reason: FeedAccountError) => void } | undefined
    const abort = () => { socket.destroy() }
    signal.addEventListener('abort', abort, { once: true })
    const stop = (code: 'unavailable' | 'protocol') => {
      failure ??= new FeedAccountError(code)
      reject(failure)
      waiter?.reject(failure)
      waiter = undefined
      socket.destroy()
    }
    socket.on('error', () => { stop('unavailable') })
    socket.once('close', () => {
      signal.removeEventListener('abort', abort)
      stop('unavailable')
    })
    const pump = () => {
      if (!waiter) return
      const newline = waiter.size === 'line' ? buffer.indexOf(0x0a) : -1
      const length = waiter.size === 'line' ? newline + 1 : waiter.size
      if (waiter.size === 'line' && newline < 0 || buffer.length < length) return
      const raw = buffer.subarray(0, length)
      buffer = buffer.subarray(length)
      const current = waiter
      waiter = undefined
      current.resolve(raw)
    }
    socket.on('data', (chunk: Buffer) => {
      if (buffer.length + chunk.length > MAX_RESPONSE_BYTES) {
        stop('protocol')
        return
      }
      buffer = Buffer.concat([buffer, chunk])
      pump()
    })
    const wait = (size: number | 'line') => new Promise<Buffer>((resume, deny) => {
      if (failure) {
        deny(failure)
        return
      }
      waiter = { size, resolve: resume, reject: deny }
      pump()
    })
    socket.once('secureConnect', () => { resolve({
      close: abort,
      send: line => new Promise((sent, deny) => {
        socket.write(`${line}\r\n`, (error) => { if (error) deny(new FeedAccountError('unavailable')); else sent() })
      }),
      readLine: async () => (await wait('line')).toString('utf8').replace(/\r?\n$/, ''),
      readBytes: size => wait(size),
    }) })
  })
}

/** One mailbox connection with provider-scoped credentials for the Host owner. */
export class GmxMailbox {
  private busy = false
  private isBusy(): boolean { return this.busy }
  private readonly deniedRevisions = new Set<string>()
  private preferredLogin?: { key: string; login: string }
  private readonly key: ReturnType<typeof credentialKey>

  constructor(
    private readonly store: Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>,
    private readonly lifetime: AbortSignal,
    private readonly timeoutMs = 20_000,
    private readonly openChannel: (signal: AbortSignal, host: string) => Promise<ConnectedChannel> = tlsChannel,
    private readonly provider: MailboxProvider = GMX,
  ) {
    this.key = credentialKey('feed-collector', provider.id)
  }

  /** Saved mailbox address.
   * @returns The address, or null when no app password is stored.
   */
  async connection(): Promise<MailboxConnection | null> {
    const stored = await this.stored()
    return stored ? { account: stored.address } : null
  }

  /** Partition retained messages by credential generation.
   * @returns A revision for the current grant, or null during disconnect or sign-in.
   */
  async accountKey(): Promise<string | null> {
    if (this.isBusy()) return null
    const stored = await this.stored()
    if (!stored || this.isBusy()) return null
    if (stored.revision) return stored.revision
    const saved = await this.store.modifyRecord(this.key, current => new Promise((resolve) => {
      const mailbox = mailboxOf(current?.kind === 'grant' ? current.payload : undefined)
      if (!mailbox || mailbox.revision) { resolve(undefined); return }
      resolve({ kind: 'grant', payload: { ...mailbox, revision: randomUUID() } })
    }))
    return this.isBusy() ? null : mailboxOf(saved?.kind === 'grant' ? saved.payload : undefined)?.revision ?? null
  }

  /** Verify and store a provider app password.
   * @param address - Mailbox address.
   * @param password - App password.
   * @returns The stored address, or null when the connection cannot be verified.
   */
  async connect(address: string, password: string): Promise<MailboxConnection | null> {
    const result = await this.connectResult(address, password)
    return result.ok ? result.value : null
  }

  /** Replace the current grant after authenticating and opening the INBOX read-only.
   * @param address - Mailbox address.
   * @param password - App password kept in the credentials provider.
   * @returns Verified address or an actionable failure reason.
   */
  async connectResult(address: string, password: string): Promise<FeedAccountResult<MailboxConnection>> {
    const account = address.trim()
    const target = this.target(account)
    if (!target || !appPassword(password)) return { ok: false, code: 'invalid-input' }
    if (this.isBusy()) return { ok: false, code: 'busy' }
    this.busy = true
    try {
      await this.withChannel(target, this.signal(), async (channel, login) => {
        await selectInbox(channel, login, password, 'denied', this.provider.identify)
        await channel.send('A5 LOGOUT')
      })
      try {
        await this.store.modifyRecord(this.key, () => new Promise((resolve) => {
          this.lifetime.throwIfAborted()
          resolve({ kind: 'grant', payload: { version: 1, address: account, password, revision: randomUUID() } })
        }))
      } catch {
        return { ok: false, code: 'storage' }
      }
      return { ok: true, value: { account } }
    } catch (error) {
      return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' }
    } finally {
      this.busy = false
    }
  }

  /** Clear the saved app password. The owner controls revocation at the mailbox provider.
   * @returns Whether the credential is gone.
   */
  async disconnect(): Promise<boolean> {
    if (this.isBusy()) return false
    this.busy = true
    try {
      await this.store.modifyRecord(this.key, current => Promise.resolve(current ? { kind: 'grant', payload: { version: 1, disconnected: true } } : undefined))
      return true
    } catch {
      return false
    } finally {
      this.busy = false
    }
  }

  /** Read one mailbox flow.
   * @param flow - F2 and F5 select a sender. F6 selects flagged messages.
   * @param sender - Sender address for F2 or F5.
   * @param signal - Cancellation for this read.
   * @param alertText - Bounds for retained plain text and optional publisher subject filter.
   * @param search - Native search text and the authorized credential generation. The IMAP query is skipped if the grant changes.
   * @returns Items, or null when the mailbox grant is absent or replaced.
   */
  async read(flow: FeedFlow, sender: string | undefined, signal: AbortSignal, alertText?: AlertText,
    search?: { query: string; accountKey: string }): Promise<readonly ParsedFeedItem[] | null> {
    if ((flow !== 'F2' && flow !== 'F5' && flow !== 'F6') || this.isBusy()) return null
    if (flow !== 'F6' && !EMAIL.test(sender ?? '')) return null
    if (search !== undefined && !validSearchText(search.query)) throw new FeedAccountError('invalid-input')
    const stored = await this.stored()
    if (!stored || this.isBusy() || (search !== undefined && stored.revision !== search.accountKey)) return null
    const target = this.target(stored.address)
    if (!target) return null
    const cancellation = this.signal(signal)
    try {
      const items = await this.withChannel(target, cancellation, (channel, login) =>
        readImapSession(channel, { address: login, password: stored.password, flow,
          ...(this.provider.identify && { identify: this.provider.identify }),
          ...(sender && { sender }), ...(alertText && { alertText }), ...(search && { query: search.query }),
        }))
      cancellation.throwIfAborted()
      const current = await this.stored()
      cancellation.throwIfAborted()
      return !this.isBusy() && current !== undefined && current.revision === stored.revision && current.password === stored.password
        && current.address === stored.address ? items : null
    } catch (error) {
      if (!cancellation.aborted && stored.revision && error instanceof MailboxLoginError && error.credentialsRejected) {
        const rejected = stored.revision
        this.deniedRevisions.add(rejected)
        try {
          await this.store.modifyRecord(this.key, current => new Promise((resolve) => {
            const grant = mailboxOf(current?.kind === 'grant' ? current.payload : undefined)
            resolve(grant?.revision === rejected ? { kind: 'grant', payload: { ...grant, denied: true } } : undefined)
          }))
          this.deniedRevisions.delete(rejected)
        } catch {
          throw new FeedAccountError('storage')
        }
      }
      throw error
    }
  }

  private async withChannel<T>(
    target: MailboxTarget, signal: AbortSignal, run: (channel: ImapChannel, login: string) => Promise<T>,
  ): Promise<T> {
    const key = target.alternateLogin ?? target.login
    const preferred = this.preferredLogin?.key === key ? this.preferredLogin.login : target.login
    const fallback = preferred === target.login ? target.alternateLogin : target.login
    const attempt = async (login: string) => {
      signal.throwIfAborted()
      const channel = await this.openChannel(signal, target.host)
      try {
        const value = await run(channel, login)
        if (target.alternateLogin) this.preferredLogin = { key, login }
        return value
      } finally {
        channel.close()
      }
    }
    try {
      return await attempt(preferred)
    } catch (error) {
      if (!(error instanceof MailboxLoginError) || !fallback) throw error
      return attempt(fallback)
    }
  }

  private target(address: string): MailboxTarget | undefined {
    if (!EMAIL.test(address)) return undefined
    const separator = address.lastIndexOf('@')
    const domain = address.slice(separator + 1).toLowerCase()
    if (this.provider.domains && !this.provider.domains.includes(domain)) return undefined
    const choices = this.provider.hostByDomain
    const host = choices && Object.hasOwn(choices, domain) ? choices[domain] : this.provider.host
    if (host === undefined) throw new FeedAccountError('protocol')
    return this.provider.login === 'local'
      ? { host, login: address.slice(0, separator), alternateLogin: address }
      : { host, login: address }
  }

  private signal(signal?: AbortSignal): AbortSignal {
    return AbortSignal.any([this.lifetime, AbortSignal.timeout(this.timeoutMs), ...(signal ? [signal] : [])])
  }

  private async stored(): Promise<StoredMailbox | undefined> {
    const record = await this.store.readRecord(this.key)
    const stored = mailboxOf(record?.kind === 'grant' ? record.payload : undefined)
    return stored?.revision && this.deniedRevisions.has(stored.revision) ? undefined : stored
  }
}
