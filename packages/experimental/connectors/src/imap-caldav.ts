/**
 * IMAP, SMTP, and CalDAV connector: IMAP IDLE with UID-based catch-up for mail, CalDAV polling with sync tokens
 * for the calendar, and the search, read, draft, and event calls the model tools drive. The wire protocols sit
 * behind the typed transport interfaces of this module; a provider of `ctx.imapCaldavTransports` implements them.
 * @module @moonweaveai/cantilune-experimental-connectors/imap-caldav
 */

import type { Context } from '@moonweaveai/cordis'
import type { CredentialRef } from '@moonweaveai/cantilune-credentials'
import z from '@moonweaveai/schemastery'
import {
  accountConfigFields, baseUrl, configFail, credential, integer, resolveAccountSpec, text,
  type AccountConfigInput, type AccountSpec,
} from './config.ts'
import { credentialReader } from './credential.ts'
import { ConnectorError, toError } from './errors.ts'
import { AccountRuntime } from './runtime.ts'
import { truncate } from './mail.ts'
import type {
  AccountHost, CalendarEvent, ConnectorAccount, EventInput, EventResponse, MailDraft, MailDraftInput, MailMessage,
  MailSummary, PushResponse, SecretReader,
} from './types.ts'

/** Cordis plugin name. */
export const name = 'connectors-imap-caldav'

/** Services required before the account registers. */
export const inject = ['connectors', 'credentials', 'imapCaldavTransports']

/** Address and login of one server. Transports connect with these values and never log them. */
export interface ServerEndpoint {
  /** Host name; absent for a CalDAV endpoint, which uses `url`. */
  readonly host?: string | undefined
  /** TCP port. */
  readonly port?: number | undefined
  /** Whether the connection is TLS from the first byte. */
  readonly secure?: boolean | undefined
  /** Collection URL of a CalDAV endpoint. */
  readonly url?: string | undefined
  /** Login name. */
  readonly username: string
  /** App password, read from `ctx.credentials` for this connection only. */
  readonly password: string
}

/** One message as an IMAP transport reports it. Content is untrusted. */
export interface ImapMessage extends MailMessage {
  /** Message UID inside the mailbox. */
  readonly uid: number
  /** `Message-ID` header, empty when absent. */
  readonly messageId: string
}

/** Mailbox identity from `STATUS`. */
export interface ImapStatus {
  /** `UIDVALIDITY`; a different value invalidates every stored UID. */
  readonly uidValidity: string
  /** `UIDNEXT`. */
  readonly uidNext: number
}

/** Result of fetching messages after a stored UID. */
export type ImapFetch =
  | { readonly status: 'ok'; readonly messages: readonly ImapMessage[] }
  | { readonly status: 'uidvalidity-changed'; readonly uidValidity: string; readonly uidNext: number }

/** One IMAP connection. Every method rejects when `signal` aborts. */
export interface ImapTransport {
  /**
   * Read mailbox identity.
   * @param mailbox - mailbox name.
   * @param signal - cancels the call.
   * @returns identity.
   */
  status(mailbox: string, signal: AbortSignal): Promise<ImapStatus>
  /**
   * Fetch up to `limit` messages with a UID above `afterUid`, oldest first.
   * @param mailbox - mailbox name.
   * @param uidValidity - validity value the stored UID belongs to.
   * @param afterUid - last processed UID.
   * @param limit - most messages.
   * @param signal - cancels the call.
   * @returns the messages, or `uidvalidity-changed` when the server's value differs.
   */
  fetchSince(mailbox: string, uidValidity: string, afterUid: number, limit: number, signal: AbortSignal): Promise<ImapFetch>
  /**
   * Fetch the newest messages.
   * @param mailbox - mailbox name.
   * @param limit - most messages.
   * @param signal - cancels the call.
   * @returns messages, oldest first.
   */
  fetchRecent(mailbox: string, limit: number, signal: AbortSignal): Promise<readonly ImapMessage[]>
  /**
   * Hold `IDLE` until the server reports a change, the server ends the command, or `signal` aborts.
   * @param mailbox - mailbox name.
   * @param onChange - called for every server notification of new or changed messages.
   * @param signal - ends the IDLE command.
   * @returns resolution when IDLE ended; it must not resolve while IDLE is still active.
   */
  idle(mailbox: string, onChange: () => void, signal: AbortSignal): Promise<void>
  /**
   * Search messages.
   * @param mailbox - mailbox name.
   * @param query - text matched against headers and body.
   * @param limit - most results.
   * @param signal - cancels the call.
   * @returns messages, newest first.
   */
  search(mailbox: string, query: string, limit: number, signal: AbortSignal): Promise<readonly ImapMessage[]>
  /**
   * Read one message.
   * @param mailbox - mailbox name.
   * @param uid - message UID.
   * @param signal - cancels the call.
   * @returns the message.
   */
  read(mailbox: string, uid: number, signal: AbortSignal): Promise<ImapMessage>
  /**
   * Append a draft to a mailbox with the `\Draft` flag.
   * @param mailbox - drafts mailbox name.
   * @param draft - content.
   * @param signal - cancels the call.
   * @returns the stored message's UID.
   */
  appendDraft(mailbox: string, draft: MailDraftInput, signal: AbortSignal): Promise<number>
  /**
   * Delete a message.
   * @param mailbox - mailbox name.
   * @param uid - message UID.
   * @param signal - cancels the call.
   * @returns resolution once the message is expunged.
   */
  remove(mailbox: string, uid: number, signal: AbortSignal): Promise<void>
  /**
   * Close the connection. Idempotent.
   * @returns resolution once closed.
   */
  close(): Promise<void>
}

/** One SMTP submission connection. */
export interface SmtpTransport {
  /**
   * Submit a message.
   * @param from - envelope sender and `From` header address.
   * @param draft - message content.
   * @param signal - cancels the call.
   * @returns resolution once the server accepted the message.
   */
  send(from: string, draft: MailDraftInput, signal: AbortSignal): Promise<void>
  /**
   * Close the connection. Idempotent.
   * @returns resolution once closed.
   */
  close(): Promise<void>
}

/** One change a CalDAV `sync-collection` report names. */
export interface CalDavChange {
  /** Resource URL; the event id. */
  readonly href: string
  /** Whether the resource was removed. */
  readonly deleted: boolean
  /** The event as stored, absent for a removed resource. */
  readonly event?: CalendarEvent | undefined
}

/** Result of a `sync-collection` report. */
export type CalDavSync =
  | { readonly status: 'ok'; readonly changes: readonly CalDavChange[]; readonly syncToken: string }
  | { readonly status: 'token-invalid' }

/** One CalDAV client. Every method rejects when `signal` aborts. */
export interface CalDavTransport {
  /**
   * Run a `sync-collection` report.
   * @param syncToken - stored token, or `undefined` for the initial listing.
   * @param signal - cancels the call.
   * @returns the changes and next token, or `token-invalid` when the server no longer honors the token.
   */
  sync(syncToken: string | undefined, signal: AbortSignal): Promise<CalDavSync>
  /**
   * Search upcoming events.
   * @param query - text matched against summary, location, and description.
   * @param limit - most results.
   * @param signal - cancels the call.
   * @returns events.
   */
  search(query: string, limit: number, signal: AbortSignal): Promise<readonly CalendarEvent[]>
  /**
   * Read one event.
   * @param href - resource URL.
   * @param signal - cancels the call.
   * @returns the event.
   */
  get(href: string, signal: AbortSignal): Promise<CalendarEvent>
  /**
   * Store a new event.
   * @param event - content.
   * @param signal - cancels the call.
   * @returns the new resource URL.
   */
  put(event: EventInput, signal: AbortSignal): Promise<string>
  /**
   * Set the attendee's participation status on an event.
   * @param href - resource URL.
   * @param attendee - attendee address.
   * @param response - the answer.
   * @param signal - cancels the call.
   * @returns resolution once stored.
   */
  respond(href: string, attendee: string, response: EventResponse, signal: AbortSignal): Promise<void>
  /**
   * Close the client. Idempotent.
   * @returns resolution once closed.
   */
  close(): Promise<void>
}

/** The `ctx.imapCaldavTransports` service: opens connections for the account. A provider package implements it. */
export interface ImapCaldavTransports {
  /**
   * Open an IMAP connection.
   * @param endpoint - server and login.
   * @param signal - cancels the connection attempt.
   * @returns the connection.
   */
  imap(endpoint: ServerEndpoint, signal: AbortSignal): Promise<ImapTransport>
  /**
   * Open an SMTP submission connection.
   * @param endpoint - server and login.
   * @param signal - cancels the connection attempt.
   * @returns the connection.
   */
  smtp(endpoint: ServerEndpoint, signal: AbortSignal): Promise<SmtpTransport>
  /**
   * Open a CalDAV client for one calendar collection.
   * @param endpoint - collection URL and login.
   * @param signal - cancels the connection attempt.
   * @returns the client.
   */
  caldav(endpoint: ServerEndpoint, signal: AbortSignal): Promise<CalDavTransport>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    imapCaldavTransports: ImapCaldavTransports
  }
}

/** IMAP and CalDAV settings as written in `cordis.yml`. */
export interface ConfigInput extends AccountConfigInput {
  /** Login name and sender address. */
  username?: string | null
  /** Credential name holding the app password. */
  passwordCredential?: string | null
  /** Whether mail is connected. Defaults to true. */
  mail?: boolean | null
  /** Whether the calendar is connected. Defaults to true. */
  calendar?: boolean | null
  /** IMAP host. Required when `mail` is on. */
  imapHost?: string | null
  /** IMAP port. */
  imapPort?: number | null
  /** Whether IMAP uses TLS from the first byte. */
  imapSecure?: boolean | null
  /** Mailbox to watch and search. */
  mailbox?: string | null
  /** Mailbox that stores drafts. */
  draftsMailbox?: string | null
  /** SMTP host. Required when `mail` is on. */
  smtpHost?: string | null
  /** SMTP port. */
  smtpPort?: number | null
  /** Whether SMTP uses TLS from the first byte. */
  smtpSecure?: boolean | null
  /** URL of the CalDAV calendar collection. Required when `calendar` is on. */
  caldavUrl?: string | null
  /** Seconds after which IDLE restarts; servers drop IDLE after 29 minutes at most. */
  idleRestartSeconds?: number | null
  /** Seconds between CalDAV polls. */
  pollSeconds?: number | null
  /** Most messages one fetch reads. */
  fetchLimit?: number | null
}

/** Resolved IMAP and CalDAV settings. */
export interface ImapCaldavSpec extends AccountSpec {
  readonly username: string
  readonly passwordCredential: CredentialRef
  readonly mail: boolean
  readonly calendar: boolean
  readonly imapHost: string
  readonly imapPort: number
  readonly imapSecure: boolean
  readonly mailbox: string
  readonly draftsMailbox: string
  readonly smtpHost: string
  readonly smtpPort: number
  readonly smtpSecure: boolean
  readonly caldavUrl: string
  readonly idleRestartMs: number
  readonly pollMs: number
  readonly fetchLimit: number
}

/** Loader schema. */
export const Config: z<ConfigInput> = z.object({
  ...accountConfigFields,
  username: z.string(),
  passwordCredential: z.string(),
  mail: z.boolean(),
  calendar: z.boolean(),
  imapHost: z.string(),
  imapPort: z.number().step(1),
  imapSecure: z.boolean(),
  mailbox: z.string(),
  draftsMailbox: z.string(),
  smtpHost: z.string(),
  smtpPort: z.number().step(1),
  smtpSecure: z.boolean(),
  caldavUrl: z.string(),
  idleRestartSeconds: z.number().step(1),
  pollSeconds: z.number().step(1),
  fetchLimit: z.number().step(1),
})

const SCOPE = 'connectors/imap-caldav'

/**
 * Resolve and validate IMAP and CalDAV settings.
 * @param input - settings from `cordis.yml`.
 * @returns settings with every field present. A disabled account skips the required-field checks.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when an enabled account lacks a required setting or a value is out of range.
 */
export function resolveImapCaldavConfig(input: ConfigInput): ImapCaldavSpec {
  const base = resolveAccountSpec(SCOPE, input)
  const mail = input.mail ?? true
  const calendar = input.calendar ?? true
  if (base.enabled && !mail && !calendar) configFail(SCOPE, 'enable `mail`, `calendar`, or both')
  const required = (field: string, value: string | null | undefined, active: boolean): string => active && base.enabled ? text(SCOPE, field, value) : (value ?? '')
  return {
    ...base,
    username: required('username', input.username, true),
    passwordCredential: base.enabled ? credential(SCOPE, 'passwordCredential', input.passwordCredential) : ('' as CredentialRef),
    mail,
    calendar,
    imapHost: required('imapHost', input.imapHost, mail),
    imapPort: integer(SCOPE, 'imapPort', input.imapPort, 993, 1, 65_535),
    imapSecure: input.imapSecure ?? true,
    mailbox: input.mailbox ?? 'INBOX',
    draftsMailbox: input.draftsMailbox ?? 'Drafts',
    smtpHost: required('smtpHost', input.smtpHost, mail),
    smtpPort: integer(SCOPE, 'smtpPort', input.smtpPort, 465, 1, 65_535),
    smtpSecure: input.smtpSecure ?? true,
    caldavUrl: base.enabled && calendar ? baseUrl(SCOPE, 'caldavUrl', text(SCOPE, 'caldavUrl', input.caldavUrl), '') : (input.caldavUrl ?? ''),
    idleRestartMs: integer(SCOPE, 'idleRestartSeconds', input.idleRestartSeconds, 1_500, 30, 1_740) * 1000,
    pollMs: integer(SCOPE, 'pollSeconds', input.pollSeconds, 300, 5, 86_400) * 1000,
    fetchLimit: integer(SCOPE, 'fetchLimit', input.fetchLimit, 100, 1, 1_000),
  }
}

/** Dependencies of {@link createImapCaldavAccount}. */
export interface ImapCaldavAccountOptions {
  /** Resolved settings. */
  readonly spec: ImapCaldavSpec
  /** Service facilities. */
  readonly host: AccountHost
  /** Resolves credential values; rejects `CONNECTOR_CREDENTIAL_MISSING` when unset. */
  readonly secret: SecretReader
  /** Connection factory. */
  readonly transports: ImapCaldavTransports
}

function uidOf(id: string): number {
  const uid = Number(id)
  if (!Number.isInteger(uid) || uid < 1) throw new ConnectorError('a message id must be a positive integer UID', 'CONNECTOR_INVALID_INPUT')
  return uid
}

function parseCursor(cursor: string): { readonly uidValidity: string; readonly uid: number } {
  const split = cursor.lastIndexOf(':')
  return { uidValidity: cursor.slice(0, split), uid: Number(cursor.slice(split + 1)) }
}

/** IMAP, SMTP, and CalDAV account. */
class ImapCaldavAccount implements ConnectorAccount {
  readonly kind = 'imap-caldav'
  readonly instance: string
  private readonly runtime: AccountRuntime
  private imapConnection: Promise<ImapTransport> | undefined
  private smtpConnection: Promise<SmtpTransport> | undefined
  private caldavConnection: Promise<CalDavTransport> | undefined
  private mailQueued = false

  constructor(
    private readonly spec: ImapCaldavSpec,
    private readonly host: AccountHost,
    private readonly secret: SecretReader,
    private readonly transports: ImapCaldavTransports,
  ) {
    this.instance = spec.instance
    this.runtime = new AccountRuntime(host.clock, spec, (where, error) => { host.report(spec.instance, where, error) })
  }

  async start(): Promise<void> {
    const failures: unknown[] = []
    if (this.spec.mail) {
      await this.runtime.serial(() => this.startMail()).catch((error: unknown) => { failures.push(error) })
      this.runtime.loop('idle', () => this.idleOnce())
    }
    if (this.spec.calendar) this.runtime.loop('poll-calendar', async () => {
      await this.runtime.serial(() => this.syncCalendar())
      await this.runtime.sleep('poll-calendar', this.spec.pollMs)
    })
    if (failures.length > 0) throw failures[0]
  }

  async dispose(): Promise<void> {
    await this.runtime.dispose()
    const closing = [this.imapConnection, this.smtpConnection, this.caldavConnection]
    this.imapConnection = this.smtpConnection = this.caldavConnection = undefined
    await Promise.allSettled(closing.map(async connection => (await connection)?.close()))
  }

  /** The account polls and holds IDLE; it has no push endpoint. */
  handlePush(): Promise<PushResponse> {
    return Promise.resolve({ status: 404 })
  }

  // ---- connections ----

  private async login(): Promise<string> {
    return this.secret(this.spec.passwordCredential)
  }

  private imap(): Promise<ImapTransport> {
    this.imapConnection ??= this.login()
      .then(password => this.transports.imap({
        host: this.spec.imapHost, port: this.spec.imapPort, secure: this.spec.imapSecure, username: this.spec.username, password,
      }, this.runtime.signal))
      .catch((error: unknown) => { this.imapConnection = undefined; throw error })
    return this.imapConnection
  }

  private smtp(): Promise<SmtpTransport> {
    this.smtpConnection ??= this.login()
      .then(password => this.transports.smtp({
        host: this.spec.smtpHost, port: this.spec.smtpPort, secure: this.spec.smtpSecure, username: this.spec.username, password,
      }, this.runtime.signal))
      .catch((error: unknown) => { this.smtpConnection = undefined; throw error })
    return this.smtpConnection
  }

  private caldav(): Promise<CalDavTransport> {
    this.caldavConnection ??= this.login()
      .then(password => this.transports.caldav({ url: this.spec.caldavUrl, username: this.spec.username, password }, this.runtime.signal))
      .catch((error: unknown) => { this.caldavConnection = undefined; throw error })
    return this.caldavConnection
  }

  private async dropImap(): Promise<void> {
    const connection = this.imapConnection
    this.imapConnection = undefined
    await Promise.allSettled([connection?.then(transport => transport.close())])
  }

  // ---- mail sync ----

  private async startMail(): Promise<void> {
    if (this.host.cursors.get(this.instance, 'mail')?.cursor === undefined) {
      const status = await (await this.imap()).status(this.spec.mailbox, this.runtime.signal)
      await this.host.cursors.update(this.instance, 'mail', { cursor: `${status.uidValidity}:${status.uidNext - 1}` })
      return
    }
    await this.syncMail()
  }

  private async idleOnce(): Promise<void> {
    const restart = new AbortController()
    this.runtime.after('idle-restart', this.spec.idleRestartMs, () => { restart.abort() })
    try {
      const imap = await this.imap()
      await imap.idle(this.spec.mailbox, () => { this.queueMailSync() }, AbortSignal.any([this.runtime.signal, restart.signal]))
    } catch (error: unknown) {
      await this.dropImap()
      throw error
    } finally {
      this.runtime.cancel('idle-restart')
    }
  }

  private queueMailSync(): void {
    if (this.mailQueued) return
    this.mailQueued = true
    this.runtime.background('sync-mail', async () => {
      this.mailQueued = false
      await this.syncMail()
    })
  }

  private async syncMail(): Promise<void> {
    const imap = await this.imap()
    let cursor = this.host.cursors.get(this.instance, 'mail')?.cursor
    if (cursor === undefined) return this.startMail()
    for (let page = 0; page < this.spec.maxPagesPerSync; page += 1) {
      const { uidValidity, uid } = parseCursor(cursor)
      const fetched = await imap.fetchSince(this.spec.mailbox, uidValidity, uid, this.spec.fetchLimit, this.runtime.signal)
      if (fetched.status === 'uidvalidity-changed') return this.resyncMail(imap, 'uidvalidity-changed', fetched.uidValidity, fetched.uidNext)
      for (const message of fetched.messages) await this.emitMessage(uidValidity, message)
      const last = fetched.messages.at(-1)
      if (last !== undefined) {
        cursor = `${uidValidity}:${last.uid}`
        await this.host.cursors.update(this.instance, 'mail', { cursor })
      }
      if (fetched.messages.length < this.spec.fetchLimit) return
    }
  }

  private async resyncMail(imap: ImapTransport, reason: string, uidValidity: string, uidNext: number): Promise<void> {
    const recent = await imap.fetchRecent(this.spec.mailbox, this.spec.resyncLimit, this.runtime.signal)
    for (const message of recent) await this.emitMessage(uidValidity, message)
    await this.host.emit(this.instance, {
      name: 'mail.resync',
      pushId: `resync-${this.host.clock.now().getTime()}`,
      resource: `imap:${this.instance}`,
      data: { reason, listed: recent.length },
      occurredAt: this.host.clock.now().getTime(),
    })
    await this.host.cursors.recordResync(this.instance, 'mail', reason, `${uidValidity}:${uidNext - 1}`)
  }

  private async emitMessage(uidValidity: string, message: ImapMessage): Promise<void> {
    await this.host.emit(this.instance, {
      name: 'mail.received',
      pushId: `${uidValidity}:${message.uid}`,
      resource: `imap:${this.instance}/${this.spec.mailbox}/${message.uid}`,
      data: { ...this.summary(message), messageId: message.messageId },
      occurredAt: Date.parse(message.date) || this.host.clock.now().getTime(),
    })
  }

  // ---- calendar sync ----

  private async syncCalendar(): Promise<void> {
    const caldav = await this.caldav()
    const cursor = this.host.cursors.get(this.instance, 'calendar')?.cursor
    const result = await caldav.sync(cursor, this.runtime.signal)
    if (result.status === 'token-invalid') {
      const full = await caldav.sync(undefined, this.runtime.signal)
      if (full.status === 'token-invalid') throw new ConnectorError('caldav initial listing was refused', 'CONNECTOR_PROVIDER_FAILED')
      for (const change of full.changes.slice(0, this.spec.resyncLimit)) await this.emitChange(change)
      await this.host.cursors.recordResync(this.instance, 'calendar', 'sync-token-invalid', full.syncToken)
      return
    }
    if (cursor !== undefined) for (const change of result.changes) await this.emitChange(change)
    await this.host.cursors.update(this.instance, 'calendar', { cursor: result.syncToken })
  }

  private async emitChange(change: CalDavChange): Promise<void> {
    await this.host.emit(this.instance, {
      name: change.deleted ? 'calendar.cancelled' : 'calendar.changed',
      pushId: `${change.href}@${change.deleted ? 'removed' : (change.event?.start ?? '')}${change.event?.end ?? ''}${change.event?.title ?? ''}`,
      resource: `caldav:${this.instance}/${change.href}`,
      data: { id: change.href, title: change.event?.title ?? '', start: change.event?.start ?? '', end: change.event?.end ?? '' },
      occurredAt: this.host.clock.now().getTime(),
    })
  }

  // ---- backend ----

  private summary(message: ImapMessage): MailSummary {
    return {
      id: String(message.uid),
      from: message.from,
      subject: message.subject,
      snippet: truncate(message.snippet, this.host.limits.maxBodyChars),
      date: message.date,
    }
  }

  async searchMail(query: string, limit: number, signal: AbortSignal): Promise<readonly MailSummary[]> {
    return (await (await this.imap()).search(this.spec.mailbox, query, limit, signal)).map(message => this.summary(message))
  }

  async readMail(id: string, signal: AbortSignal): Promise<MailMessage> {
    const message = await (await this.imap()).read(this.spec.mailbox, uidOf(id), signal)
    return { ...this.summary(message), to: message.to, cc: message.cc, body: truncate(message.body, this.host.limits.maxBodyChars) }
  }

  async createDraft(draft: MailDraftInput, signal: AbortSignal): Promise<string> {
    return String(await (await this.imap()).appendDraft(this.spec.draftsMailbox, draft, signal))
  }

  async readDraft(id: string, signal: AbortSignal): Promise<MailDraft> {
    const message = await (await this.imap()).read(this.spec.draftsMailbox, uidOf(id), signal)
    return { id, to: message.to, cc: message.cc, subject: message.subject, body: truncate(message.body, this.host.limits.maxBodyChars) }
  }

  async sendDraft(id: string, signal: AbortSignal): Promise<void> {
    const imap = await this.imap()
    const uid = uidOf(id)
    const message = await imap.read(this.spec.draftsMailbox, uid, signal)
    const outgoing = { to: message.to, cc: message.cc, subject: message.subject, body: message.body }
    await (await this.smtp()).send(this.spec.username, outgoing, signal)
    await imap.remove(this.spec.draftsMailbox, uid, signal).catch((error: unknown) => {
      // The message already left; a draft that cannot be removed only stays in the drafts mailbox.
      this.host.report(this.instance, 'remove-draft', toError(error))
    })
  }

  async searchEvents(query: string, limit: number, signal: AbortSignal): Promise<readonly CalendarEvent[]> {
    return (await this.caldav()).search(query, limit, signal)
  }

  async readEvent(id: string, signal: AbortSignal): Promise<CalendarEvent> {
    return (await this.caldav()).get(id, signal)
  }

  async createEvent(event: EventInput, signal: AbortSignal): Promise<string> {
    return (await this.caldav()).put(event, signal)
  }

  async respondToEvent(id: string, response: EventResponse, signal: AbortSignal): Promise<void> {
    await (await this.caldav()).respond(id, this.spec.username, response, signal)
  }
}

/**
 * Build an IMAP and CalDAV account.
 * @param options - resolved settings, service facilities, credential reader, and connection factory.
 * @returns an account ready for `ctx.connectors.register`.
 */
export function createImapCaldavAccount(options: ImapCaldavAccountOptions): ConnectorAccount {
  return new ImapCaldavAccount(options.spec, options.host, options.secret, options.transports)
}

/**
 * Register the IMAP and CalDAV account when the module is enabled.
 * @param ctx - Host context with `connectors`, `credentials`, and `imapCaldavTransports`.
 * @param config - settings from `cordis.yml`.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when an enabled module has an invalid setting; nothing registers.
 */
export function apply(ctx: Context, config: ConfigInput): void {
  const spec = resolveImapCaldavConfig(config)
  if (!spec.enabled) return
  const secret = credentialReader(ctx.credentials)
  const account = createImapCaldavAccount({ spec, host: ctx.connectors.host, secret, transports: ctx.imapCaldavTransports })
  ctx.effect(() => ctx.connectors.register(account), `connectors-imap-caldav(${spec.instance})`)
}
