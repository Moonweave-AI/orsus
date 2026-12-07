/**
 * Microsoft 365 connector over Microsoft Graph: change notifications for mail and calendar with the
 * validation-token handshake and subscription renewal, delta-query sync with bounded full resync, and the
 * search, read, draft, and event calls the model tools drive.
 * @module @moonweaveai/cantilune-experimental-connectors/microsoft
 */

import type { Context } from '@moonweaveai/cordis'
import type { CredentialRef } from '@moonweaveai/cantilune-credentials'
import z from '@moonweaveai/schemastery'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import {
  accountConfigFields, baseUrl, configFail, credential, integer, resolveAccountSpec, text,
  type AccountConfigInput, type AccountSpec,
} from './config.ts'
import { credentialReader } from './credential.ts'
import { ConnectorError } from './errors.ts'
import { ProviderApi, withQuery } from './http.ts'
import { getArray, getObject, getString, isObject, parseJson } from './json.ts'
import { secretsEqual, truncate } from './mail.ts'
import { AccountRuntime } from './runtime.ts'
import type {
  AccountHost, CalendarEvent, ConnectorAccount, ConnectorScope, EventInput, EventResponse, MailDraft, MailDraftInput,
  MailMessage, MailSummary, PushRequest, PushResponse, SecretReader,
} from './types.ts'

/** Cordis plugin name. */
export const name = 'connectors-microsoft'

/** Services required before the account registers. */
export const inject = ['connectors', 'credentials']

/** Microsoft settings as written in `cordis.yml`. */
export interface ConfigInput extends AccountConfigInput {
  /** Credential name holding the OAuth access token with Mail and Calendars scopes. */
  accessTokenCredential?: string | null
  /** Credential name holding the `clientState` secret that Graph echoes on every notification. */
  clientStateCredential?: string | null
  /** Public HTTPS URL Graph calls: the push listener route of this instance. */
  notificationUrl?: string | null
  /** Whether mail is connected. Defaults to true. */
  mail?: boolean | null
  /** Whether the calendar is connected. Defaults to true. */
  calendar?: boolean | null
  /** Graph base URL. */
  graphBaseUrl?: string | null
  /** Mail folder to watch. */
  mailFolder?: string | null
  /** Requested subscription lifetime in seconds; Graph caps mail and calendar subscriptions at 4230 minutes. */
  subscriptionTtlSeconds?: number | null
  /** Days ahead of now that calendar sync covers. */
  calendarWindowDays?: number | null
  /** Items requested per provider page. */
  pageSize?: number | null
}

/** Resolved Microsoft settings. */
export interface MicrosoftSpec extends AccountSpec {
  readonly accessTokenCredential: CredentialRef
  readonly clientStateCredential: CredentialRef
  readonly notificationUrl: string
  readonly mail: boolean
  readonly calendar: boolean
  readonly graphBaseUrl: string
  readonly mailFolder: string
  readonly subscriptionTtlMs: number
  readonly calendarWindowDays: number
  readonly pageSize: number
}

/** Loader schema. */
export const Config: z<ConfigInput> = z.object({
  ...accountConfigFields,
  accessTokenCredential: z.string(),
  clientStateCredential: z.string(),
  notificationUrl: z.string(),
  mail: z.boolean(),
  calendar: z.boolean(),
  graphBaseUrl: z.string(),
  mailFolder: z.string(),
  subscriptionTtlSeconds: z.number().step(1),
  calendarWindowDays: z.number().step(1),
  pageSize: z.number().step(1),
})

const SCOPE = 'connectors/microsoft'

/**
 * Resolve and validate Microsoft settings.
 * @param input - settings from `cordis.yml`.
 * @returns settings with every field present. A disabled account skips the required-field checks.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when an enabled account lacks a required setting or a value is out of range.
 */
export function resolveMicrosoftConfig(input: ConfigInput): MicrosoftSpec {
  const base = resolveAccountSpec(SCOPE, input)
  const mail = input.mail ?? true
  const calendar = input.calendar ?? true
  if (base.enabled && !mail && !calendar) configFail(SCOPE, 'enable `mail`, `calendar`, or both')
  return {
    ...base,
    accessTokenCredential: base.enabled ? credential(SCOPE, 'accessTokenCredential', input.accessTokenCredential) : ('' as CredentialRef),
    clientStateCredential: base.enabled ? credential(SCOPE, 'clientStateCredential', input.clientStateCredential) : ('' as CredentialRef),
    notificationUrl: base.enabled ? baseUrl(SCOPE, 'notificationUrl', text(SCOPE, 'notificationUrl', input.notificationUrl), '') : (input.notificationUrl ?? ''),
    mail,
    calendar,
    graphBaseUrl: baseUrl(SCOPE, 'graphBaseUrl', input.graphBaseUrl, 'https://graph.microsoft.com/v1.0'),
    mailFolder: input.mailFolder ?? 'inbox',
    subscriptionTtlMs: integer(SCOPE, 'subscriptionTtlSeconds', input.subscriptionTtlSeconds, 252_000, 60, 253_800) * 1000,
    calendarWindowDays: integer(SCOPE, 'calendarWindowDays', input.calendarWindowDays, 30, 1, 365),
    pageSize: integer(SCOPE, 'pageSize', input.pageSize, 50, 1, 500),
  }
}

/** Dependencies of {@link createMicrosoftAccount}. */
export interface MicrosoftAccountOptions {
  /** Resolved settings. */
  readonly spec: MicrosoftSpec
  /** Service facilities. */
  readonly host: AccountHost
  /** Resolves credential values; rejects `CONNECTOR_CREDENTIAL_MISSING` when unset. */
  readonly secret: SecretReader
}

const TEXT_BODY = { prefer: 'outlook.body-content-type="text", outlook.timezone="UTC"' }
const UTC_HEADERS = { prefer: 'outlook.timezone="UTC"' }
const MAIL_SELECT = 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,body,conversationId,isDraft'

const addressOf = (recipient: JsonValue | undefined): string => getString(getObject(recipient, 'emailAddress'), 'address')
const recipients = (message: JsonValue, key: string): string[] => getArray(message, key).map(addressOf).filter(address => address !== '')
const instant = (moment: JsonValue | undefined): string => {
  const value = getString(moment, 'dateTime')
  return value === '' ? '' : `${value.replace(/\.0+$/, '')}${/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? '' : 'Z'}`
}
const graphMoment = (iso: string): JsonValue => ({ dateTime: new Date(iso).toISOString().slice(0, -1), timeZone: 'UTC' })

/** Microsoft Graph account. */
class MicrosoftAccount implements ConnectorAccount {
  readonly kind = 'microsoft'
  readonly instance: string
  private readonly api: ProviderApi
  private readonly runtime: AccountRuntime
  private readonly queued = new Set<ConnectorScope>()

  constructor(private readonly spec: MicrosoftSpec, private readonly host: AccountHost, private readonly secret: SecretReader) {
    this.instance = spec.instance
    this.api = new ProviderApi('microsoft', host.http, () => secret(spec.accessTokenCredential))
    this.runtime = new AccountRuntime(host.clock, spec, (where, error) => { host.report(spec.instance, where, error) })
  }

  private get scopes(): ConnectorScope[] {
    return [...this.spec.mail ? ['mail' as const] : [], ...this.spec.calendar ? ['calendar' as const] : []]
  }

  async start(): Promise<void> {
    const failures: unknown[] = []
    for (const scope of this.scopes) {
      const begin = (): Promise<void> => this.startScope(scope)
      await this.runtime.serial(begin).catch((error: unknown) => {
        failures.push(error)
        this.runtime.after(`watch-${scope}`, this.spec.retryMs, () => { this.runtime.background(`watch-${scope}`, begin) })
      })
    }
    if (failures.length > 0) throw failures[0]
  }

  dispose(): Promise<void> {
    return this.runtime.dispose()
  }

  private graph(path: string): string {
    return `${this.spec.graphBaseUrl}${path}`
  }

  private sameOrigin(link: string): string {
    if (!link.startsWith(`${this.spec.graphBaseUrl}/`)) throw new ConnectorError('microsoft returned a link outside the Graph base URL', 'CONNECTOR_PROVIDER_FAILED')
    return link
  }

  // ---- subscriptions ----

  private resource(scope: ConnectorScope): string {
    return scope === 'mail' ? `me/mailFolders/${this.spec.mailFolder}/messages` : 'me/events'
  }

  private async startScope(scope: ConnectorScope): Promise<void> {
    const record = this.host.cursors.get(this.instance, scope)
    const expires = record?.watchExpiresAt
    const fresh = expires !== undefined && record?.watchId !== undefined
      && expires - this.spec.renewBeforeMs > this.host.clock.now().getTime()
    const next = fresh
      ? expires
      : await this.subscribe(scope)
    this.runtime.keepAlive(`watch-${scope}`, next, () => this.renew(scope))
    await this.syncScope(scope)
  }

  private async subscribe(scope: ConnectorScope): Promise<number> {
    const clientState = await this.secret(this.spec.clientStateCredential)
    const result = await this.api.call({
      operation: 'subscriptions.create',
      method: 'POST',
      url: this.graph('/subscriptions'),
      json: {
        changeType: scope === 'mail' ? 'created,updated' : 'created,updated,deleted',
        notificationUrl: this.spec.notificationUrl,
        lifecycleNotificationUrl: this.spec.notificationUrl,
        resource: this.resource(scope),
        expirationDateTime: new Date(this.host.clock.now().getTime() + this.spec.subscriptionTtlMs).toISOString(),
        clientState,
      },
      signal: this.runtime.signal,
    })
    return this.storeSubscription(scope, result.json)
  }

  private async storeSubscription(scope: ConnectorScope, subscription: JsonValue | undefined): Promise<number> {
    const id = getString(subscription, 'id')
    const expires = Date.parse(getString(subscription, 'expirationDateTime'))
    if (id === '' || Number.isNaN(expires)) throw new ConnectorError('microsoft subscription answer is unreadable', 'CONNECTOR_PROVIDER_FAILED')
    await this.host.cursors.update(this.instance, scope, { watchId: id, watchExpiresAt: expires })
    return expires
  }

  private async renew(scope: ConnectorScope): Promise<number> {
    const id = this.host.cursors.get(this.instance, scope)?.watchId
    if (id === undefined) return this.subscribe(scope)
    const result = await this.api.call({
      operation: 'subscriptions.renew',
      method: 'PATCH',
      url: this.graph(`/subscriptions/${encodeURIComponent(id)}`),
      json: { expirationDateTime: new Date(this.host.clock.now().getTime() + this.spec.subscriptionTtlMs).toISOString() },
      accept: [404],
      signal: this.runtime.signal,
    })
    return result.status === 404 ? this.subscribe(scope) : this.storeSubscription(scope, result.json)
  }

  // ---- push ----

  async handlePush(request: PushRequest): Promise<PushResponse> {
    const token = request.query.validationToken
    if (token !== undefined) {
      // The handshake carries no secret; the echo is plain text and bounded so it cannot reflect markup or large input.
      return token.length > 0 && token.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(token)
        ? { status: 200, headers: { 'content-type': 'text/plain' }, body: token }
        : { status: 400 }
    }
    const notifications = getArray(parseJson(request.body), 'value')
    if (notifications.length === 0) throw new ConnectorError('push has no notifications', 'CONNECTOR_PUSH_UNAUTHENTICATED')
    const secret = await this.secret(this.spec.clientStateCredential)
    const handled: { scope: ConnectorScope; lifecycle: string }[] = []
    for (const notification of notifications) {
      const scope = this.scopes.find(candidate => this.host.cursors.get(this.instance, candidate)?.watchId === getString(notification, 'subscriptionId'))
      if (scope === undefined || !secretsEqual(getString(notification, 'clientState'), secret)) {
        throw new ConnectorError('push clientState refused', 'CONNECTOR_PUSH_UNAUTHENTICATED')
      }
      handled.push({ scope, lifecycle: getString(notification, 'lifecycleEvent') })
    }
    for (const { scope, lifecycle } of handled) this.react(scope, lifecycle)
    return { status: 202 }
  }

  private react(scope: ConnectorScope, lifecycle: string): void {
    switch (lifecycle) {
      case 'reauthorizationRequired':
        this.runtime.background(`renew-${scope}`, async () => { this.runtime.keepAlive(`watch-${scope}`, await this.renew(scope), () => this.renew(scope)) })
        return
      case 'subscriptionRemoved':
        this.runtime.background(`renew-${scope}`, async () => { this.runtime.keepAlive(`watch-${scope}`, await this.subscribe(scope), () => this.renew(scope)) })
        return
      default:
        this.queueSync(scope)
    }
  }

  private queueSync(scope: ConnectorScope): void {
    if (this.queued.has(scope)) return
    this.queued.add(scope)
    this.runtime.background(`sync-${scope}`, async () => {
      this.queued.delete(scope)
      await this.syncScope(scope)
    })
  }

  // ---- delta sync ----

  private deltaStart(scope: ConnectorScope): string {
    const now = this.host.clock.now()
    if (scope === 'mail') {
      return withQuery(this.graph(`/${this.resource('mail')}/delta`), { $select: MAIL_SELECT, $filter: `receivedDateTime ge ${now.toISOString()}` })
    }
    const end = new Date(now.getTime() + this.spec.calendarWindowDays * 86_400_000)
    return withQuery(this.graph('/me/calendarView/delta'), { startDateTime: now.toISOString(), endDateTime: end.toISOString() })
  }

  private async syncScope(scope: ConnectorScope): Promise<void> {
    const cursor = this.host.cursors.get(this.instance, scope)?.cursor
    if (cursor === undefined) {
      const link = await this.walk(scope, this.deltaStart(scope), false)
      if (link === undefined) throw new ConnectorError('microsoft baseline ended before a delta link', 'CONNECTOR_RESYNC_INCOMPLETE')
      await this.host.cursors.update(this.instance, scope, { cursor: link })
      return
    }
    const link = await this.walk(scope, this.sameOrigin(cursor), true)
    if (link === 'expired') return this.resync(scope, 'delta-expired')
    if (link === undefined) throw new ConnectorError('microsoft sync ended before its delta link', 'CONNECTOR_RESYNC_INCOMPLETE')
    await this.host.cursors.update(this.instance, scope, { cursor: link })
  }

  /** Follow one delta walk; answers the final delta link, `'expired'` for 410, or `undefined` when the page bound ended it. */
  private async walk(scope: ConnectorScope, start: string, emit: boolean): Promise<string | undefined> {
    let url: string = start
    for (let page = 0; page < this.spec.maxPagesPerSync; page += 1) {
      const result = await this.api.call({
        operation: 'delta.get',
        method: 'GET',
        url,
        headers: { prefer: `odata.maxpagesize=${this.spec.pageSize}, outlook.timezone="UTC"` },
        accept: [410],
        signal: this.runtime.signal,
      })
      if (result.status === 410) return 'expired'
      if (emit) for (const item of getArray(result.json, 'value')) await this.emitItem(scope, item)
      const delta = getString(result.json, '@odata.deltaLink')
      if (delta !== '') return this.sameOrigin(delta)
      url = this.sameOrigin(getString(result.json, '@odata.nextLink'))
    }
    return undefined
  }

  private async resync(scope: ConnectorScope, reason: string): Promise<void> {
    const link = await this.walk(scope, this.deltaStart(scope), false)
    if (link === undefined || link === 'expired') throw new ConnectorError('microsoft resync ended before a delta link', 'CONNECTOR_RESYNC_INCOMPLETE')
    const now = this.host.clock.now()
    const listing = scope === 'mail'
      ? withQuery(this.graph(`/${this.resource('mail')}`), { $select: MAIL_SELECT, $top: this.spec.resyncLimit, $orderby: 'receivedDateTime desc' })
      : withQuery(this.graph('/me/calendarView'), {
        startDateTime: now.toISOString(),
        endDateTime: new Date(now.getTime() + this.spec.calendarWindowDays * 86_400_000).toISOString(),
        $top: this.spec.resyncLimit,
      })
    const result = await this.api.call({ operation: 'resync.list', method: 'GET', url: listing, headers: UTC_HEADERS, signal: this.runtime.signal })
    const items = getArray(result.json, 'value').slice(0, this.spec.resyncLimit)
    for (const item of items) await this.emitItem(scope, item)
    await this.host.emit(this.instance, {
      name: `${scope}.resync`,
      pushId: `resync-${now.getTime()}`,
      resource: `graph:${this.instance}/${scope}`,
      data: { reason, listed: items.length },
      occurredAt: now.getTime(),
    })
    await this.host.cursors.recordResync(this.instance, scope, reason, link)
  }

  private async emitItem(scope: ConnectorScope, item: JsonValue): Promise<void> {
    const id = getString(item, 'id')
    if (id === '') return
    const removed = getObject(item, '@removed') !== undefined
    if (scope === 'mail') {
      if (removed || (isObject(item) && item.isDraft === true)) return
      await this.host.emit(this.instance, {
        name: 'mail.received',
        pushId: id,
        resource: `graph:${this.instance}/messages/${id}`,
        data: { ...this.mailSummary(item), threadId: getString(item, 'conversationId') },
        occurredAt: Date.parse(getString(item, 'receivedDateTime')) || this.host.clock.now().getTime(),
      })
      return
    }
    const modified = getString(item, 'lastModifiedDateTime')
    const cancelled = removed || (isObject(item) && item.isCancelled === true)
    await this.host.emit(this.instance, {
      name: cancelled ? 'calendar.cancelled' : 'calendar.changed',
      pushId: `${id}@${removed ? 'removed' : modified}`,
      resource: `graph:${this.instance}/events/${id}`,
      data: { id, title: getString(item, 'subject'), start: instant(getObject(item, 'start')), end: instant(getObject(item, 'end')), updated: modified },
      occurredAt: Date.parse(modified) || this.host.clock.now().getTime(),
    })
  }

  // ---- backend ----

  private mailSummary(message: JsonValue): MailSummary {
    return {
      id: getString(message, 'id'),
      from: addressOf(getObject(message, 'from')),
      subject: getString(message, 'subject'),
      snippet: truncate(getString(message, 'bodyPreview'), this.host.limits.maxBodyChars),
      date: getString(message, 'receivedDateTime'),
    }
  }

  private mailMessage(message: JsonValue): MailMessage {
    return {
      ...this.mailSummary(message),
      from: addressOf(getObject(message, 'from')) || getString(getObject(getObject(message, 'from'), 'emailAddress'), 'name'),
      to: recipients(message, 'toRecipients'),
      cc: recipients(message, 'ccRecipients'),
      body: truncate(getString(getObject(message, 'body'), 'content'), this.host.limits.maxBodyChars),
    }
  }

  async searchMail(query: string, limit: number, signal: AbortSignal): Promise<readonly MailSummary[]> {
    const result = await this.api.call({
      operation: 'messages.search',
      method: 'GET',
      url: withQuery(this.graph('/me/messages'), { $search: `"${query.replace(/"/g, ' ')}"`, $top: limit, $select: MAIL_SELECT }),
      signal,
    })
    return getArray(result.json, 'value').map(message => this.mailSummary(message))
  }

  async readMail(id: string, signal: AbortSignal): Promise<MailMessage> {
    const result = await this.api.call({
      operation: 'messages.get', method: 'GET', url: withQuery(this.graph(`/me/messages/${encodeURIComponent(id)}`), { $select: MAIL_SELECT }), headers: TEXT_BODY, signal,
    })
    return this.mailMessage(result.json ?? {})
  }

  async createDraft(draft: MailDraftInput, signal: AbortSignal): Promise<string> {
    const result = await this.api.call({
      operation: 'messages.create',
      method: 'POST',
      url: this.graph('/me/messages'),
      json: {
        subject: draft.subject,
        body: { contentType: 'text', content: draft.body },
        toRecipients: draft.to.map(address => ({ emailAddress: { address } })),
        ccRecipients: draft.cc.map(address => ({ emailAddress: { address } })),
      },
      signal,
    })
    const id = getString(result.json, 'id')
    if (id === '') throw new ConnectorError('microsoft messages.create returned an unreadable answer', 'CONNECTOR_PROVIDER_FAILED')
    return id
  }

  async readDraft(id: string, signal: AbortSignal): Promise<MailDraft> {
    const message = await this.readMail(id, signal)
    return { id, to: message.to, cc: message.cc, subject: message.subject, body: message.body }
  }

  async sendDraft(id: string, signal: AbortSignal): Promise<void> {
    await this.api.call({ operation: 'messages.send', method: 'POST', url: this.graph(`/me/messages/${encodeURIComponent(id)}/send`), signal })
  }

  private toEvent(item: JsonValue | undefined): CalendarEvent {
    const response = getString(getObject(item, 'responseStatus'), 'response')
    return {
      id: getString(item, 'id'),
      title: truncate(getString(item, 'subject'), this.host.limits.maxBodyChars),
      start: instant(getObject(item, 'start')),
      end: instant(getObject(item, 'end')),
      attendees: getArray(item, 'attendees').map(addressOf).filter(address => address !== ''),
      location: getString(getObject(item, 'location'), 'displayName'),
      description: truncate(getString(getObject(item, 'body'), 'content') || getString(item, 'bodyPreview'), this.host.limits.maxBodyChars),
      organizer: addressOf(getObject(item, 'organizer')),
      response: ({ accepted: 'accepted', declined: 'declined', tentativelyAccepted: 'tentative' } as Record<string, string | undefined>)[response] ?? 'needs-action',
    }
  }

  async searchEvents(query: string, limit: number, signal: AbortSignal): Promise<readonly CalendarEvent[]> {
    const quoted = query.replace(/'/g, "''")
    const result = await this.api.call({
      operation: 'events.search',
      method: 'GET',
      url: withQuery(this.graph('/me/events'), {
        $top: limit,
        $orderby: 'start/dateTime',
        $filter: `start/dateTime ge '${this.host.clock.now().toISOString()}' and contains(subject,'${quoted}')`,
      }),
      headers: UTC_HEADERS,
      signal,
    })
    return getArray(result.json, 'value').map(item => this.toEvent(item))
  }

  async readEvent(id: string, signal: AbortSignal): Promise<CalendarEvent> {
    const result = await this.api.call({
      operation: 'events.get', method: 'GET', url: this.graph(`/me/events/${encodeURIComponent(id)}`), headers: { prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' }, signal,
    })
    return this.toEvent(result.json)
  }

  async createEvent(event: EventInput, signal: AbortSignal): Promise<string> {
    const result = await this.api.call({
      operation: 'events.create',
      method: 'POST',
      url: this.graph('/me/events'),
      json: {
        subject: event.title,
        body: { contentType: 'text', content: event.description },
        start: graphMoment(event.start),
        end: graphMoment(event.end),
        location: { displayName: event.location },
        attendees: event.attendees.map(address => ({ emailAddress: { address }, type: 'required' })),
      },
      signal,
    })
    const id = getString(result.json, 'id')
    if (id === '') throw new ConnectorError('microsoft events.create returned an unreadable answer', 'CONNECTOR_PROVIDER_FAILED')
    return id
  }

  async respondToEvent(id: string, response: EventResponse, signal: AbortSignal): Promise<void> {
    const action = response === 'accepted' ? 'accept' : response === 'declined' ? 'decline' : 'tentativelyAccept'
    await this.api.call({
      operation: `events.${action}`,
      method: 'POST',
      url: this.graph(`/me/events/${encodeURIComponent(id)}/${action}`),
      json: { sendResponse: true },
      signal,
    })
  }
}

/**
 * Build a Microsoft account.
 * @param options - resolved settings, service facilities, and the credential reader.
 * @returns an account ready for `ctx.connectors.register`.
 */
export function createMicrosoftAccount(options: MicrosoftAccountOptions): ConnectorAccount {
  return new MicrosoftAccount(options.spec, options.host, options.secret)
}

/**
 * Register the Microsoft account when the module is enabled.
 * @param ctx - Host context with `connectors` and `credentials`.
 * @param config - settings from `cordis.yml`.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when an enabled module has an invalid setting; nothing registers.
 */
export function apply(ctx: Context, config: ConfigInput): void {
  const spec = resolveMicrosoftConfig(config)
  if (!spec.enabled) return
  const secret = credentialReader(ctx.credentials)
  const account = createMicrosoftAccount({ spec, host: ctx.connectors.host, secret })
  ctx.effect(() => ctx.connectors.register(account), `connectors-microsoft(${spec.instance})`)
}
