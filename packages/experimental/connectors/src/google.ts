/**
 * Gmail and Google Calendar connector: Gmail watch through a Pub/Sub push endpoint with history sync from the
 * stored history id, Calendar push channels with renewal before expiry, and the search, read, draft, and event
 * calls the model tools drive.
 * @module @moonweaveai/cantilune-experimental-connectors/google
 */

import type { Context } from '@moonweaveai/cordis'
import { type CredentialRef } from '@moonweaveai/cantilune-credentials'
import z from '@moonweaveai/schemastery'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import {
  accountConfigFields, baseUrl, configFail, credential, integer, resolveAccountSpec, text,
  type AccountConfigInput, type AccountSpec,
} from './config.ts'
import { credentialReader } from './credential.ts'
import { ConnectorError, toError } from './errors.ts'
import { GoogleKeys, verifyPushToken } from './google-jwt.ts'
import { ProviderApi, withQuery } from './http.ts'
import { getArray, getNumber, getObject, getString, isObject, parseJson, type JsonObject } from './json.ts'
import { addressesOf, buildRfc822, secretsEqual, stripHtml, truncate } from './mail.ts'
import { AccountRuntime } from './runtime.ts'
import type {
  AccountHost, CalendarEvent, ConnectorAccount, EventInput, EventResponse, MailDraft, MailDraftInput, MailMessage,
  MailSummary, PushRequest, PushResponse, SecretReader,
} from './types.ts'

/** Cordis plugin name. */
export const name = 'connectors-google'

/** Services required before the account registers. */
export const inject = ['connectors', 'credentials']

/** Google settings as written in `cordis.yml`. */
export interface ConfigInput extends AccountConfigInput {
  /** Credential name holding the OAuth access token with Gmail and Calendar scopes. */
  accessTokenCredential?: string | null
  /** Whether Gmail is connected. Defaults to true. */
  mail?: boolean | null
  /** Whether Calendar is connected. Defaults to true. */
  calendar?: boolean | null
  /** Gmail API base URL. */
  gmailBaseUrl?: string | null
  /** Calendar API base URL. */
  calendarBaseUrl?: string | null
  /** Address of the mailbox; Pub/Sub notifications for another address are ignored. Required when `mail` is on. */
  emailAddress?: string | null
  /** Pub/Sub topic that Gmail publishes to, as `projects/<project>/topics/<topic>`. Required when `mail` is on. */
  pubsubTopic?: string | null
  /** Audience claim the push subscription's token must carry. Required when `mail` is on. */
  pubsubAudience?: string | null
  /** Service account email the push subscription authenticates as. Required when `mail` is on. */
  pubsubServiceAccount?: string | null
  /** Accepted token issuers; omitted or empty means `https://accounts.google.com` and `accounts.google.com`. */
  pubsubIssuers?: string[] | null
  /** URL of Google's signing keys in JWK form. */
  pubsubKeysUrl?: string | null
  /** Allowed token clock difference in seconds. */
  tokenSkewSeconds?: number | null
  /** Label ids the Gmail watch and resync cover; omitted or empty means `INBOX`. */
  labelIds?: string[] | null
  /** Calendar to watch. */
  calendarId?: string | null
  /** Public HTTPS URL Google calls for Calendar pushes: the push listener route of this instance. Required when `calendar` is on. */
  calendarAddress?: string | null
  /** Credential name holding the shared token Google sends back on every Calendar push. Required when `calendar` is on. */
  calendarTokenCredential?: string | null
  /** Requested lifetime of a Calendar channel in seconds. */
  calendarTtlSeconds?: number | null
  /** Items requested per provider page. */
  pageSize?: number | null
}

/** Resolved Google settings. */
export interface GoogleSpec extends AccountSpec {
  readonly accessTokenCredential: CredentialRef
  readonly mail: boolean
  readonly calendar: boolean
  readonly gmailBaseUrl: string
  readonly calendarBaseUrl: string
  readonly emailAddress: string
  readonly pubsubTopic: string
  readonly pubsubAudience: string
  readonly pubsubServiceAccount: string
  readonly pubsubIssuers: readonly string[]
  readonly pubsubKeysUrl: string
  readonly tokenSkewMs: number
  readonly labelIds: readonly string[]
  readonly calendarId: string
  readonly calendarAddress: string
  readonly calendarTokenCredential: CredentialRef
  readonly calendarTtlSeconds: number
  readonly pageSize: number
}

/** Loader schema. */
export const Config: z<ConfigInput> = z.object({
  ...accountConfigFields,
  accessTokenCredential: z.string(),
  mail: z.boolean(),
  calendar: z.boolean(),
  gmailBaseUrl: z.string(),
  calendarBaseUrl: z.string(),
  emailAddress: z.string(),
  pubsubTopic: z.string(),
  pubsubAudience: z.string(),
  pubsubServiceAccount: z.string(),
  pubsubIssuers: z.array(String),
  pubsubKeysUrl: z.string(),
  tokenSkewSeconds: z.number().step(1),
  labelIds: z.array(String),
  calendarId: z.string(),
  calendarAddress: z.string(),
  calendarTokenCredential: z.string(),
  calendarTtlSeconds: z.number().step(1),
  pageSize: z.number().step(1),
})

const SCOPE = 'connectors/google'

/**
 * Resolve and validate Google settings.
 * @param input - settings from `cordis.yml`.
 * @returns settings with every field present. A disabled account skips the required-field checks.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when an enabled account lacks a required setting or a value is out of range.
 */
export function resolveGoogleConfig(input: ConfigInput): GoogleSpec {
  const base = resolveAccountSpec(SCOPE, input)
  const mail = input.mail ?? true
  const calendar = input.calendar ?? true
  const required = (field: string, value: string | null | undefined, active: boolean): string => active && base.enabled ? text(SCOPE, field, value) : (value ?? '')
  const rawAddress = required('calendarAddress', input.calendarAddress, calendar)
  const calendarAddress = rawAddress === '' ? '' : baseUrl(SCOPE, 'calendarAddress', rawAddress, '')
  if (base.enabled && !mail && !calendar) configFail(SCOPE, 'enable `mail`, `calendar`, or both')
  return {
    ...base,
    mail,
    calendar,
    accessTokenCredential: base.enabled ? credential(SCOPE, 'accessTokenCredential', input.accessTokenCredential) : ('' as CredentialRef),
    gmailBaseUrl: baseUrl(SCOPE, 'gmailBaseUrl', input.gmailBaseUrl, 'https://gmail.googleapis.com/gmail/v1'),
    calendarBaseUrl: baseUrl(SCOPE, 'calendarBaseUrl', input.calendarBaseUrl, 'https://www.googleapis.com/calendar/v3'),
    emailAddress: required('emailAddress', input.emailAddress, mail),
    pubsubTopic: required('pubsubTopic', input.pubsubTopic, mail),
    pubsubAudience: required('pubsubAudience', input.pubsubAudience, mail),
    pubsubServiceAccount: required('pubsubServiceAccount', input.pubsubServiceAccount, mail),
    pubsubIssuers: input.pubsubIssuers?.length ? input.pubsubIssuers : ['https://accounts.google.com', 'accounts.google.com'],
    pubsubKeysUrl: baseUrl(SCOPE, 'pubsubKeysUrl', input.pubsubKeysUrl, 'https://www.googleapis.com/oauth2/v3/certs'),
    tokenSkewMs: integer(SCOPE, 'tokenSkewSeconds', input.tokenSkewSeconds, 60, 0, 3_600) * 1000,
    labelIds: input.labelIds?.length ? input.labelIds : ['INBOX'],
    calendarId: input.calendarId ?? 'primary',
    calendarAddress,
    calendarTokenCredential: base.enabled && calendar ? credential(SCOPE, 'calendarTokenCredential', input.calendarTokenCredential) : ('' as CredentialRef),
    calendarTtlSeconds: integer(SCOPE, 'calendarTtlSeconds', input.calendarTtlSeconds, 604_800, 60, 2_592_000),
    pageSize: integer(SCOPE, 'pageSize', input.pageSize, 100, 1, 500),
  }
}

/** Dependencies of {@link createGoogleAccount}. */
export interface GoogleAccountOptions {
  /** Resolved settings. */
  readonly spec: GoogleSpec
  /** Service facilities. */
  readonly host: AccountHost
  /** Resolves credential values; rejects `CONNECTOR_CREDENTIAL_MISSING` when unset. */
  readonly secret: SecretReader
}

const header = (message: JsonValue | undefined, name: string): string => {
  const wanted = name.toLowerCase()
  for (const entry of getArray(getObject(message, 'payload'), 'headers')) {
    if (getString(entry, 'name').toLowerCase() === wanted) return getString(entry, 'value')
  }
  return ''
}

const decodePart = (part: JsonValue | undefined): string => Buffer.from(getString(getObject(part, 'body'), 'data'), 'base64url').toString('utf8')

function findPart(part: JsonValue | undefined, mime: string): string | undefined {
  if (getString(part, 'mimeType') === mime && getString(getObject(part, 'body'), 'data') !== '') return decodePart(part)
  for (const child of getArray(part, 'parts')) {
    const found = findPart(child, mime)
    if (found !== undefined) return found
  }
  return undefined
}

const isoOf = (millis: number | undefined): string => millis === undefined ? '' : new Date(millis).toISOString()

/** Gmail and Calendar account over the REST APIs. */
class GoogleAccount implements ConnectorAccount {
  readonly kind = 'google'
  readonly instance: string
  private readonly api: ProviderApi
  private readonly keys: GoogleKeys
  private readonly runtime: AccountRuntime

  constructor(private readonly spec: GoogleSpec, private readonly host: AccountHost, private readonly secret: SecretReader) {
    this.instance = spec.instance
    this.api = new ProviderApi('google', host.http, () => secret(spec.accessTokenCredential))
    this.keys = new GoogleKeys(spec.pubsubKeysUrl, host.http, host.clock, spec.retryMs)
    this.runtime = new AccountRuntime(host.clock, spec, (where, error) => { host.report(spec.instance, where, error) })
  }

  async start(): Promise<void> {
    const failures: unknown[] = []
    for (const [enabled, key, begin] of [
      [this.spec.mail, 'mail-watch', () => this.startMail()],
      [this.spec.calendar, 'calendar-watch', () => this.startCalendar()],
    ] as const) {
      if (!enabled) continue
      await this.runtime.serial(begin).catch((error: unknown) => {
        failures.push(error)
        this.runtime.after(key, this.spec.retryMs, () => { this.runtime.background(key, begin) })
      })
    }
    if (failures.length > 0) throw failures[0]
  }

  dispose(): Promise<void> {
    return this.runtime.dispose()
  }

  async handlePush(request: PushRequest): Promise<PushResponse> {
    const channel = request.headers['x-goog-channel-id']
    if (channel !== undefined && this.spec.calendar) return this.calendarPush(request, channel)
    const authorization = request.headers.authorization
    if (authorization !== undefined && this.spec.mail) return this.mailPush(request, authorization)
    throw new ConnectorError('push has no provider authentication', 'CONNECTOR_PUSH_UNAUTHENTICATED')
  }

  // ---- Gmail ----

  private gmail(path: string): string {
    return `${this.spec.gmailBaseUrl}/users/me${path}`
  }

  private async startMail(): Promise<void> {
    const record = this.host.cursors.get(this.instance, 'mail')
    const expires = record?.watchExpiresAt
    const next = expires !== undefined && expires - this.spec.renewBeforeMs > this.host.clock.now().getTime()
      ? expires
      : await this.watchMail()
    this.runtime.keepAlive('mail-watch', next, () => this.watchMail())
    if (record?.cursor !== undefined) await this.syncMail()
  }

  private async watchMail(): Promise<number> {
    const result = await this.api.call({
      operation: 'users.watch',
      method: 'POST',
      url: this.gmail('/watch'),
      json: { topicName: this.spec.pubsubTopic, labelIds: [...this.spec.labelIds] },
      signal: this.runtime.signal,
    })
    const historyId = getString(result.json, 'historyId')
    const expiration = getNumber(result.json, 'expiration')
    if (historyId === '' || expiration === undefined) throw new ConnectorError('google users.watch returned an unreadable answer', 'CONNECTOR_PROVIDER_FAILED')
    const current = this.host.cursors.get(this.instance, 'mail')
    await this.host.cursors.update(this.instance, 'mail', {
      watchExpiresAt: expiration,
      ...current?.cursor === undefined ? { cursor: historyId } : {},
    })
    return expiration
  }

  private async mailPush(request: PushRequest, authorization: string): Promise<PushResponse> {
    const match = /^Bearer (\S+)$/.exec(authorization)
    if (match?.[1] === undefined) throw new ConnectorError('push token refused', 'CONNECTOR_PUSH_UNAUTHENTICATED')
    await verifyPushToken(match[1], this.keys, {
      audience: this.spec.pubsubAudience,
      issuers: this.spec.pubsubIssuers,
      email: this.spec.pubsubServiceAccount,
      skewMs: this.spec.tokenSkewMs,
    }, this.host.clock, this.runtime.signal)
    const envelope = parseJson(request.body)
    const payload = parseJson(Buffer.from(getString(getObject(envelope, 'message'), 'data'), 'base64').toString('utf8'))
    if (getString(payload, 'emailAddress').toLowerCase() !== this.spec.emailAddress.toLowerCase()) return { status: 204 }
    await this.runtime.serial(() => this.syncMail())
    return { status: 204 }
  }

  private async syncMail(): Promise<void> {
    const cursor = this.host.cursors.get(this.instance, 'mail')?.cursor
    if (cursor === undefined) {
      const profile = await this.api.call({ operation: 'users.getProfile', method: 'GET', url: this.gmail('/profile'), signal: this.runtime.signal })
      await this.host.cursors.update(this.instance, 'mail', { cursor: getString(profile.json, 'historyId') })
      return
    }
    let pageToken: string | undefined
    for (let page = 0; page < this.spec.maxPagesPerSync; page += 1) {
      const result = await this.api.call({
        operation: 'history.list',
        method: 'GET',
        url: withQuery(this.gmail('/history'), {
          startHistoryId: cursor,
          historyTypes: 'messageAdded',
          labelId: this.spec.labelIds[0],
          maxResults: this.spec.pageSize,
          pageToken,
        }),
        accept: [404],
        signal: this.runtime.signal,
      })
      if (result.status === 404) return this.resyncMail('history-expired')
      const history = getArray(result.json, 'history')
      const seen = new Set<string>()
      for (const record of history) {
        for (const added of getArray(record, 'messagesAdded')) {
          const id = getString(getObject(added, 'message'), 'id')
          if (id === '' || seen.has(id)) continue
          seen.add(id)
          await this.emitMessage(id)
        }
      }
      pageToken = getString(result.json, 'nextPageToken') || undefined
      const advanced = pageToken === undefined ? getString(result.json, 'historyId') : getString(history.at(-1), 'id')
      if (advanced !== '') await this.host.cursors.update(this.instance, 'mail', { cursor: advanced })
      if (pageToken === undefined) return
    }
  }

  private async resyncMail(reason: string): Promise<void> {
    const listing = await this.api.call({
      operation: 'messages.list',
      method: 'GET',
      url: withQuery(this.gmail('/messages'), { labelIds: [...this.spec.labelIds], maxResults: this.spec.resyncLimit }),
      signal: this.runtime.signal,
    })
    const ids = getArray(listing.json, 'messages').map(entry => getString(entry, 'id')).filter(id => id !== '')
    for (const id of ids) await this.emitMessage(id)
    const profile = await this.api.call({ operation: 'users.getProfile', method: 'GET', url: this.gmail('/profile'), signal: this.runtime.signal })
    await this.host.emit(this.instance, {
      name: 'mail.resync',
      pushId: `resync-${this.host.clock.now().getTime()}`,
      resource: `gmail:${this.instance}`,
      data: { reason, listed: ids.length },
      occurredAt: this.host.clock.now().getTime(),
    })
    await this.host.cursors.recordResync(this.instance, 'mail', reason, getString(profile.json, 'historyId') || undefined)
  }

  private async emitMessage(id: string): Promise<void> {
    const message = await this.fetchMetadata(id, this.runtime.signal)
    if (message === undefined) return
    const summary = this.summarize(message)
    await this.host.emit(this.instance, {
      name: 'mail.received',
      pushId: id,
      resource: `gmail:${this.instance}/messages/${id}`,
      data: { ...summary, threadId: getString(message, 'threadId') },
      occurredAt: getNumber(message, 'internalDate') ?? this.host.clock.now().getTime(),
    })
  }

  private async fetchMetadata(id: string, signal: AbortSignal): Promise<JsonObject | undefined> {
    const result = await this.api.call({
      operation: 'messages.get',
      method: 'GET',
      url: withQuery(this.gmail(`/messages/${encodeURIComponent(id)}`), {
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date'],
      }),
      accept: [404],
      signal,
    })
    return result.status === 404 || !isObject(result.json) ? undefined : result.json
  }

  private summarize(message: JsonValue | undefined): MailSummary {
    return {
      id: getString(message, 'id'),
      from: header(message, 'From'),
      subject: header(message, 'Subject'),
      snippet: truncate(getString(message, 'snippet'), this.host.limits.maxBodyChars),
      date: isoOf(getNumber(message, 'internalDate')),
    }
  }

  private fullMessage(message: JsonValue | undefined): MailMessage {
    const payload = getObject(message, 'payload')
    const plain = findPart(payload, 'text/plain')
    const html = plain === undefined ? findPart(payload, 'text/html') : undefined
    return {
      ...this.summarize(message),
      to: addressesOf(header(message, 'To')),
      cc: addressesOf(header(message, 'Cc')),
      body: truncate(plain ?? (html === undefined ? '' : stripHtml(html)), this.host.limits.maxBodyChars),
    }
  }

  async searchMail(query: string, limit: number, signal: AbortSignal): Promise<readonly MailSummary[]> {
    const listing = await this.api.call({
      operation: 'messages.list', method: 'GET', url: withQuery(this.gmail('/messages'), { q: query, maxResults: limit }), signal,
    })
    const found: MailSummary[] = []
    for (const entry of getArray(listing.json, 'messages')) {
      const message = await this.fetchMetadata(getString(entry, 'id'), signal)
      if (message !== undefined) found.push(this.summarize(message))
    }
    return found
  }

  async readMail(id: string, signal: AbortSignal): Promise<MailMessage> {
    const result = await this.api.call({
      operation: 'messages.get', method: 'GET', url: withQuery(this.gmail(`/messages/${encodeURIComponent(id)}`), { format: 'full' }), signal,
    })
    return this.fullMessage(result.json)
  }

  async createDraft(draft: MailDraftInput, signal: AbortSignal): Promise<string> {
    const raw = Buffer.from(buildRfc822(draft), 'utf8').toString('base64url')
    const result = await this.api.call({ operation: 'drafts.create', method: 'POST', url: this.gmail('/drafts'), json: { message: { raw } }, signal })
    const id = getString(result.json, 'id')
    if (id === '') throw new ConnectorError('google drafts.create returned an unreadable answer', 'CONNECTOR_PROVIDER_FAILED')
    return id
  }

  async readDraft(id: string, signal: AbortSignal): Promise<MailDraft> {
    const result = await this.api.call({
      operation: 'drafts.get', method: 'GET', url: withQuery(this.gmail(`/drafts/${encodeURIComponent(id)}`), { format: 'full' }), signal,
    })
    const message = this.fullMessage(getObject(result.json, 'message'))
    const reply = header(getObject(result.json, 'message'), 'In-Reply-To')
    return {
      id,
      to: message.to,
      cc: message.cc,
      subject: message.subject,
      body: message.body,
      ...reply === '' ? {} : { inReplyTo: reply },
    }
  }

  async sendDraft(id: string, signal: AbortSignal): Promise<void> {
    await this.api.call({ operation: 'drafts.send', method: 'POST', url: this.gmail('/drafts/send'), json: { id }, signal })
  }

  // ---- Calendar ----

  private calendar(path: string): string {
    return `${this.spec.calendarBaseUrl}${path}`
  }

  private events(path = ''): string {
    return this.calendar(`/calendars/${encodeURIComponent(this.spec.calendarId)}/events${path}`)
  }

  private async startCalendar(): Promise<void> {
    const record = this.host.cursors.get(this.instance, 'calendar')
    const expires = record?.watchExpiresAt
    const fresh = expires !== undefined && record?.watchId !== undefined
      && expires - this.spec.renewBeforeMs > this.host.clock.now().getTime()
    const next = fresh
      ? expires
      : await this.watchCalendar()
    this.runtime.keepAlive('calendar-watch', next, () => this.watchCalendar())
    await this.syncCalendar()
  }

  private async watchCalendar(): Promise<number> {
    const id = this.host.newId()
    const token = await this.secret(this.spec.calendarTokenCredential)
    const result = await this.api.call({
      operation: 'events.watch',
      method: 'POST',
      url: this.events('/watch'),
      json: {
        id,
        type: 'web_hook',
        address: this.spec.calendarAddress,
        token,
        params: { ttl: String(this.spec.calendarTtlSeconds) },
      },
      signal: this.runtime.signal,
    })
    const expiration = getNumber(result.json, 'expiration')
    if (expiration === undefined) throw new ConnectorError('google events.watch returned an unreadable answer', 'CONNECTOR_PROVIDER_FAILED')
    const previous = this.host.cursors.get(this.instance, 'calendar')
    await this.host.cursors.update(this.instance, 'calendar', {
      watchId: id,
      watchResource: getString(result.json, 'resourceId') || undefined,
      watchExpiresAt: expiration,
    })
    if (previous?.watchId !== undefined) await this.stopChannel(previous.watchId, previous.watchResource)
    return expiration
  }

  private async stopChannel(id: string, resourceId: string | undefined): Promise<void> {
    try {
      await this.api.call({
        operation: 'channels.stop',
        method: 'POST',
        url: this.calendar('/channels/stop'),
        json: { id, ...resourceId === undefined ? {} : { resourceId } },
        accept: [404],
        signal: this.runtime.signal,
      })
    } catch (error: unknown) {
      // The replacement channel is already stored; an old channel that outlives its stop expires on its own.
      this.host.report(this.instance, 'channels.stop', toError(error))
    }
  }

  private async calendarPush(request: PushRequest, channel: string): Promise<PushResponse> {
    const record = this.host.cursors.get(this.instance, 'calendar')
    const token = await this.secret(this.spec.calendarTokenCredential)
    if (
      record?.watchId === undefined
      || channel !== record.watchId
      || !secretsEqual(request.headers['x-goog-channel-token'] ?? '', token)
    ) throw new ConnectorError('push token refused', 'CONNECTOR_PUSH_UNAUTHENTICATED')
    if (request.headers['x-goog-resource-state'] !== 'sync') await this.runtime.serial(() => this.syncCalendar())
    return { status: 200 }
  }

  private async syncCalendar(): Promise<void> {
    const cursor = this.host.cursors.get(this.instance, 'calendar')?.cursor
    if (cursor === undefined) return this.fullCalendarSync(false, undefined)
    let pageToken: string | undefined
    for (let page = 0; page < this.spec.maxPagesPerSync; page += 1) {
      const result = await this.api.call({
        operation: 'events.list',
        method: 'GET',
        url: withQuery(this.events(), { syncToken: cursor, maxResults: this.spec.pageSize, pageToken }),
        accept: [410],
        signal: this.runtime.signal,
      })
      if (result.status === 410) return this.fullCalendarSync(true, 'sync-token-expired')
      for (const item of getArray(result.json, 'items')) await this.emitEvent(item)
      pageToken = getString(result.json, 'nextPageToken') || undefined
      if (pageToken === undefined) {
        await this.host.cursors.update(this.instance, 'calendar', { cursor: getString(result.json, 'nextSyncToken') || cursor })
        return
      }
    }
    throw new ConnectorError('google calendar sync ended before its last page', 'CONNECTOR_RESYNC_INCOMPLETE')
  }

  private async fullCalendarSync(emit: boolean, reason: string | undefined): Promise<void> {
    let pageToken: string | undefined
    let token = ''
    let emitted = 0
    const timeMin = this.host.clock.now().toISOString()
    for (let page = 0; page < this.spec.maxPagesPerSync && token === ''; page += 1) {
      const result = await this.api.call({
        operation: 'events.list',
        method: 'GET',
        url: withQuery(this.events(), { timeMin, maxResults: this.spec.pageSize, pageToken }),
        signal: this.runtime.signal,
      })
      for (const item of getArray(result.json, 'items')) {
        if (!emit || emitted >= this.spec.resyncLimit) break
        emitted += 1
        await this.emitEvent(item)
      }
      pageToken = getString(result.json, 'nextPageToken') || undefined
      token = getString(result.json, 'nextSyncToken')
    }
    if (token === '') throw new ConnectorError('google calendar resync ended before a sync token', 'CONNECTOR_RESYNC_INCOMPLETE')
    if (reason === undefined) await this.host.cursors.update(this.instance, 'calendar', { cursor: token })
    else await this.host.cursors.recordResync(this.instance, 'calendar', reason, token)
  }

  private async emitEvent(item: JsonValue): Promise<void> {
    const id = getString(item, 'id')
    if (id === '') return
    const updated = getString(item, 'updated')
    const cancelled = getString(item, 'status') === 'cancelled'
    await this.host.emit(this.instance, {
      name: cancelled ? 'calendar.cancelled' : 'calendar.changed',
      pushId: `${id}@${updated}`,
      resource: `gcal:${this.instance}/events/${id}`,
      data: { id, title: getString(item, 'summary'), status: getString(item, 'status'), start: this.when(item, 'start'), end: this.when(item, 'end'), updated },
      occurredAt: Date.parse(updated) || this.host.clock.now().getTime(),
    })
  }

  private when(item: JsonValue | undefined, key: string): string {
    const moment = getObject(item, key)
    return getString(moment, 'dateTime') || getString(moment, 'date')
  }

  private toEvent(item: JsonValue | undefined): CalendarEvent {
    const attendees = getArray(item, 'attendees')
    const self = attendees.find(entry => isObject(entry) && entry.self === true)
    return {
      id: getString(item, 'id'),
      title: truncate(getString(item, 'summary'), this.host.limits.maxBodyChars),
      start: this.when(item, 'start'),
      end: this.when(item, 'end'),
      attendees: attendees.map(entry => getString(entry, 'email')).filter(email => email !== ''),
      location: getString(item, 'location'),
      description: truncate(getString(item, 'description'), this.host.limits.maxBodyChars),
      organizer: getString(getObject(item, 'organizer'), 'email'),
      response: self === undefined ? 'needs-action' : (getString(self, 'responseStatus') || 'needs-action'),
    }
  }

  async searchEvents(query: string, limit: number, signal: AbortSignal): Promise<readonly CalendarEvent[]> {
    const result = await this.api.call({
      operation: 'events.list',
      method: 'GET',
      url: withQuery(this.events(), { q: query, maxResults: limit, singleEvents: 'true', orderBy: 'startTime', timeMin: this.host.clock.now().toISOString() }),
      signal,
    })
    return getArray(result.json, 'items').map(item => this.toEvent(item))
  }

  async readEvent(id: string, signal: AbortSignal): Promise<CalendarEvent> {
    const result = await this.api.call({ operation: 'events.get', method: 'GET', url: this.events(`/${encodeURIComponent(id)}`), signal })
    return this.toEvent(result.json)
  }

  async createEvent(event: EventInput, signal: AbortSignal): Promise<string> {
    const result = await this.api.call({
      operation: 'events.insert',
      method: 'POST',
      url: withQuery(this.events(), { sendUpdates: 'all' }),
      json: {
        summary: event.title,
        location: event.location,
        description: event.description,
        start: { dateTime: event.start },
        end: { dateTime: event.end },
        attendees: event.attendees.map(email => ({ email })),
      },
      signal,
    })
    const id = getString(result.json, 'id')
    if (id === '') throw new ConnectorError('google events.insert returned an unreadable answer', 'CONNECTOR_PROVIDER_FAILED')
    return id
  }

  async respondToEvent(id: string, response: EventResponse, signal: AbortSignal): Promise<void> {
    const current = await this.api.call({ operation: 'events.get', method: 'GET', url: this.events(`/${encodeURIComponent(id)}`), signal })
    const attendees = getArray(current.json, 'attendees')
    if (!attendees.some(entry => isObject(entry) && entry.self === true)) {
      throw new ConnectorError('the account is not an attendee of this event', 'CONNECTOR_INVALID_INPUT')
    }
    await this.api.call({
      operation: 'events.patch',
      method: 'PATCH',
      url: withQuery(this.events(`/${encodeURIComponent(id)}`), { sendUpdates: 'all' }),
      json: { attendees: attendees.map(entry => isObject(entry) && entry.self === true ? { ...entry, responseStatus: response } : entry) },
      signal,
    })
  }
}

/**
 * Build a Google account.
 * @param options - resolved settings, service facilities, and the credential reader.
 * @returns an account ready for `ctx.connectors.register`.
 */
export function createGoogleAccount(options: GoogleAccountOptions): ConnectorAccount {
  return new GoogleAccount(options.spec, options.host, options.secret)
}

/**
 * Register the Google account when the module is enabled.
 * @param ctx - Host context with `connectors` and `credentials`.
 * @param config - settings from `cordis.yml`.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when an enabled module has an invalid setting; nothing registers.
 */
export function apply(ctx: Context, config: ConfigInput): void {
  const spec = resolveGoogleConfig(config)
  if (!spec.enabled) return
  const secret = credentialReader(ctx.credentials)
  const account = createGoogleAccount({ spec, host: ctx.connectors.host, secret })
  ctx.effect(() => ctx.connectors.register(account), `connectors-google(${spec.instance})`)
}
