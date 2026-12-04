/** IMAP, SMTP, and CalDAV test doubles and the account world built on them. */

import { credentialReader } from '../src/credential.ts'
import type { ConnectorAccount } from '../src/index.ts'
import {
  createImapCaldavAccount, resolveImapCaldavConfig,
  type CalDavChange, type CalDavSync, type CalDavTransport, type ConfigInput, type ImapCaldavTransports, type ImapFetch,
  type ImapMessage, type ImapStatus, type ImapTransport, type ServerEndpoint, type SmtpTransport,
} from '../src/imap-caldav.ts'
import type { CalendarEvent, EventInput, EventResponse, MailDraftInput } from '../src/types.ts'
import { bootConnectors, type BootOptions, type World } from './harness.ts'

/** Build one IMAP message. */
export function imapMessage(uid: number, subject = `Subject ${uid}`): ImapMessage {
  return { uid, messageId: `<${uid}@example.com>`, id: String(uid), from: 'ann@example.com', subject, snippet: `snippet ${uid}`, date: '2026-12-03T10:05:00Z', to: ['owner@example.com'], cc: [], body: `body ${uid}` }
}

/** Build one calendar event. */
export function calEvent(id: string, title = 'Planning'): CalendarEvent {
  return { id, title, start: '2026-12-04T09:00:00Z', end: '2026-12-04T10:00:00Z', location: 'Room 4', description: 'Agenda', organizer: 'boss@example.com', attendees: ['owner@example.com'], response: 'needs-action' }
}

/** Scriptable IMAP connection. */
export class FakeImap implements ImapTransport {
  status_: ImapStatus = { uidValidity: 'v1', uidNext: 11 }
  fetches: ImapFetch[] = []
  fetchCalls: { mailbox: string; uidValidity: string; afterUid: number; limit: number }[] = []
  recent: ImapMessage[] = []
  stored = new Map<string, ImapMessage>()
  appended: MailDraftInput[] = []
  removed: string[] = []
  removeFailure: Error | undefined
  idleFailure: Error | undefined
  idleCalls = 0
  closed = 0
  private change: (() => void) | undefined

  async status(): Promise<ImapStatus> { return this.status_ }

  async fetchSince(mailbox: string, uidValidity: string, afterUid: number, limit: number): Promise<ImapFetch> {
    this.fetchCalls.push({ mailbox, uidValidity, afterUid, limit })
    return this.fetches.shift() ?? { status: 'ok', messages: [] }
  }

  async fetchRecent(): Promise<readonly ImapMessage[]> { return this.recent }

  idle(_mailbox: string, onChange: () => void, signal: AbortSignal): Promise<void> {
    this.idleCalls += 1
    if (this.idleFailure !== undefined) {
      const failure = this.idleFailure
      this.idleFailure = undefined
      return Promise.reject(failure)
    }
    this.change = onChange
    return new Promise((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  }

  /** Simulate a server notification during IDLE. */
  notify(): void { this.change?.() }

  async search(_mailbox: string, _query: string, limit: number): Promise<readonly ImapMessage[]> {
    return [imapMessage(21), imapMessage(20)].slice(0, limit)
  }

  async read(mailbox: string, uid: number): Promise<ImapMessage> {
    const found = this.stored.get(`${mailbox}/${uid}`)
    if (found === undefined) throw new Error('no such message')
    return found
  }

  async appendDraft(_mailbox: string, draft: MailDraftInput): Promise<number> {
    this.appended.push(draft)
    return 77
  }

  async remove(mailbox: string, uid: number): Promise<void> {
    if (this.removeFailure !== undefined) throw this.removeFailure
    this.removed.push(`${mailbox}/${uid}`)
  }

  async close(): Promise<void> { this.closed += 1 }
}

/** Scriptable SMTP connection. */
export class FakeSmtp implements SmtpTransport {
  sent: { from: string; draft: MailDraftInput }[] = []
  closed = 0
  async send(from: string, draft: MailDraftInput): Promise<void> { this.sent.push({ from, draft }) }
  async close(): Promise<void> { this.closed += 1 }
}

/** Scriptable CalDAV client. */
export class FakeCalDav implements CalDavTransport {
  syncs: CalDavSync[] = []
  syncTokens: (string | undefined)[] = []
  puts: EventInput[] = []
  responses: { href: string; attendee: string; response: EventResponse }[] = []
  closed = 0

  async sync(syncToken: string | undefined): Promise<CalDavSync> {
    this.syncTokens.push(syncToken)
    return this.syncs.shift() ?? { status: 'ok', changes: [], syncToken: syncToken ?? 'tok-0' }
  }

  async search(_query: string, limit: number): Promise<readonly CalendarEvent[]> { return [calEvent('/cal/a.ics')].slice(0, limit) }
  async get(href: string): Promise<CalendarEvent> { return calEvent(href) }
  async put(event: EventInput): Promise<string> { this.puts.push(event); return '/cal/new.ics' }
  async respond(href: string, attendee: string, response: EventResponse): Promise<void> {
    this.responses.push({ href, attendee, response })
  }
  async close(): Promise<void> { this.closed += 1 }
}

/** Connection factory handing out the fakes and recording endpoints. */
export class FakeTransports implements ImapCaldavTransports {
  imaps: FakeImap[] = [new FakeImap()]
  smtps: FakeSmtp[] = [new FakeSmtp()]
  caldavs: FakeCalDav[] = [new FakeCalDav()]
  endpoints: ServerEndpoint[] = []
  failures = { imap: 0, smtp: 0, caldav: 0 }
  private opened = { imap: 0, smtp: 0, caldav: 0 }

  private open<T>(kind: 'imap' | 'smtp' | 'caldav', pool: T[], endpoint: ServerEndpoint): Promise<T> {
    this.endpoints.push(endpoint)
    if (this.failures[kind] > 0) {
      this.failures[kind] -= 1
      return Promise.reject(new Error(`${kind} connect failed`))
    }
    const index = this.opened[kind]++
    const next = pool[Math.min(index, pool.length - 1)]
    if (next === undefined) return Promise.reject(new Error('no fake'))
    return Promise.resolve(next)
  }

  imap(endpoint: ServerEndpoint): Promise<ImapTransport> { return this.open('imap', this.imaps, endpoint) }
  smtp(endpoint: ServerEndpoint): Promise<SmtpTransport> { return this.open('smtp', this.smtps, endpoint) }
  caldav(endpoint: ServerEndpoint): Promise<CalDavTransport> { return this.open('caldav', this.caldavs, endpoint) }
}

/** A booted IMAP and CalDAV account. */
export interface ImapWorld {
  readonly world: World
  readonly transports: FakeTransports
  readonly account: ConnectorAccount
  readonly config: ConfigInput
  rebuild(): ConnectorAccount
  close(): Promise<void>
}

/** A change with a stored event, for CalDAV scripts. */
export function change(href: string, deleted = false): CalDavChange {
  return deleted ? { href, deleted } : { href, deleted, event: calEvent(href) }
}

/**
 * Boot an IMAP and CalDAV account over fakes.
 * @param options - config overrides, transports, and boot options.
 */
export async function startImap(
  options: { config?: ConfigInput; transports?: FakeTransports; boot?: BootOptions; register?: boolean } = {},
): Promise<ImapWorld> {
  const transports = options.transports ?? new FakeTransports()
  const world = await bootConnectors({ secrets: { APP_PASSWORD: 'app-secret-1', ...options.boot?.secrets }, ...options.boot })
  const config: ConfigInput = {
    enabled: true,
    instance: 'i1',
    username: 'owner@example.com',
    passwordCredential: 'APP_PASSWORD',
    imapHost: 'imap.example.com',
    smtpHost: 'smtp.example.com',
    caldavUrl: 'https://cal.example.com/dav/owner/',
    ...options.config,
  }
  const rebuild = (): ConnectorAccount => createImapCaldavAccount({
    spec: resolveImapCaldavConfig(config),
    host: world.connectors.host,
    secret: credentialReader(world.ctx.credentials),
    transports,
  })
  const account = rebuild()
  if (options.register !== false) await world.add(account)
  return { world, transports, account, config, rebuild, close: () => world.dispose() }
}
