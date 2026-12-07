/**
 * Vocabulary of the connectors package: the account backend that the model tools drive, the push surface that
 * providers call, the injected HTTP client, and the `ctx.connectors` service.
 * @module @moonweaveai/cantilune-experimental-connectors/types
 */

import type { CredentialRef } from '@moonweaveai/cantilune-credentials'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** Provider families a connector account can belong to. */
export type ConnectorKind = 'google' | 'microsoft' | 'imap-caldav'

/** Resource families a cursor tracks. */
export type ConnectorScope = 'mail' | 'calendar'

/**
 * Reads the current value of a credential, so a rotated value applies to the next call.
 * @param ref - credential name.
 * @returns the value.
 * @throws ConnectorError `CONNECTOR_CREDENTIAL_MISSING` when the credential has no value.
 */
export type SecretReader = (ref: CredentialRef) => Promise<string>

/** One outbound HTTP request of a connector. */
export interface HttpRequest {
  /** Upper-case method. */
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /** Absolute URL. */
  readonly url: string
  /** Request headers; credentials appear only here. */
  readonly headers: Readonly<Record<string, string>>
  /** Request body text, absent for none. */
  readonly body?: string | undefined
  /** Cancels the request. */
  readonly signal: AbortSignal
}

/** One HTTP response. Header names are lower case. */
export interface HttpResponse {
  /** Status code. */
  readonly status: number
  /** Response headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Response body text, truncated by the client at its configured limit. */
  readonly body: string
}

/**
 * Injected HTTP client. The default is {@link createFetchHttpClient}; tests point it at loopback servers they own.
 * @param request - request to send.
 * @returns the response; the client rejects only for transport failures, never for an error status.
 */
export type HttpClient = (request: HttpRequest) => Promise<HttpResponse>

/** A push as the provider sent it, after the listener read and bounded the body. */
export interface PushRequest {
  /** Upper-case method. */
  readonly method: string
  /** Query parameters of the URL. */
  readonly query: Readonly<Record<string, string>>
  /** Request headers with lower-case names. */
  readonly headers: Readonly<Record<string, string>>
  /** Request body text. */
  readonly body: string
}

/** The answer a push endpoint sends back to the provider. */
export interface PushResponse {
  /** Status code. */
  readonly status: number
  /** Response headers. */
  readonly headers?: Readonly<Record<string, string>> | undefined
  /** Response body text. */
  readonly body?: string | undefined
}

/** One inbound change an account reports to duty admission. */
export interface ConnectorPush {
  /** Lowercase dot-separated name, such as `mail.received`; it ends the CloudEvents `type`. */
  readonly name: string
  /** Provider-assigned id of the change; equal ids deduplicate. */
  readonly pushId: string
  /** What the change concerns, such as `gmail:<instance>/messages/<id>`; it is the CloudEvents subject. */
  readonly resource: string
  /** Bounded change content; untrusted provider data. */
  readonly data: JsonValue
  /** When the change occurred, in Unix epoch milliseconds. */
  readonly occurredAt: number
}

/** Message summary returned by search. */
export interface MailSummary {
  /** Provider message id. */
  readonly id: string
  /** Sender address line. */
  readonly from: string
  /** Subject line. */
  readonly subject: string
  /** Short plain-text preview. */
  readonly snippet: string
  /** Send time as an RFC 3339 instant, empty when the provider gave none. */
  readonly date: string
}

/** A full message. Content is untrusted provider data. */
export interface MailMessage extends MailSummary {
  /** Recipient addresses. */
  readonly to: readonly string[]
  /** Copied addresses. */
  readonly cc: readonly string[]
  /** Plain-text body, truncated at the configured limit. */
  readonly body: string
}

/** What the model writes into a draft. */
export interface MailDraftInput {
  /** Recipient addresses. */
  readonly to: readonly string[]
  /** Copied addresses. */
  readonly cc: readonly string[]
  /** Subject line. */
  readonly subject: string
  /** Plain-text body. */
  readonly body: string
  /** `Message-ID` header value of the message this replies to; Microsoft drafts omit threading headers. */
  readonly inReplyTo?: string | undefined
}

/** A stored draft. */
export interface MailDraft extends MailDraftInput {
  /** Provider draft id. */
  readonly id: string
}

/** Calendar event content the model proposes and a provider returns. */
export interface EventInput {
  /** Event title. */
  readonly title: string
  /** Start as an RFC 3339 instant with offset. */
  readonly start: string
  /** End as an RFC 3339 instant with offset, after `start`. */
  readonly end: string
  /** Attendee addresses. */
  readonly attendees: readonly string[]
  /** Place, empty for none. */
  readonly location: string
  /** Free text, empty for none. */
  readonly description: string
}

/** A calendar event as stored at the provider. Content is untrusted provider data. */
export interface CalendarEvent extends EventInput {
  /** Provider event id. */
  readonly id: string
  /** Organizer address, empty when unknown. */
  readonly organizer: string
  /** The account owner's response: `accepted`, `declined`, `tentative`, or `needs-action`. */
  readonly response: string
}

/** The response an account owner can give to an invitation. */
export type EventResponse = 'accepted' | 'declined' | 'tentative'

/**
 * What the model tools drive on one account. Every method honors `signal` and rejects with `ConnectorError`
 * (`CONNECTOR_PROVIDER_FAILED` for a provider refusal) without including credential values.
 */
export interface ConnectorBackend {
  /**
   * Search messages.
   * @param query - provider search text.
   * @param limit - most results.
   * @param signal - cancels the call.
   * @returns matching summaries, newest first.
   */
  searchMail(query: string, limit: number, signal: AbortSignal): Promise<readonly MailSummary[]>
  /**
   * Read one message.
   * @param id - provider message id.
   * @param signal - cancels the call.
   * @returns the message.
   */
  readMail(id: string, signal: AbortSignal): Promise<MailMessage>
  /**
   * Store a draft at the provider without sending it.
   * @param draft - draft content.
   * @param signal - cancels the call.
   * @returns the stored draft's id.
   */
  createDraft(draft: MailDraftInput, signal: AbortSignal): Promise<string>
  /**
   * Read a stored draft.
   * @param id - provider draft id.
   * @param signal - cancels the call.
   * @returns the draft exactly as stored.
   */
  readDraft(id: string, signal: AbortSignal): Promise<MailDraft>
  /**
   * Send a stored draft.
   * @param id - provider draft id.
   * @param signal - cancels the call.
   * @returns resolution once the provider accepted the message.
   */
  sendDraft(id: string, signal: AbortSignal): Promise<void>
  /**
   * Search calendar events.
   * @param query - provider search text.
   * @param limit - most results.
   * @param signal - cancels the call.
   * @returns matching events.
   */
  searchEvents(query: string, limit: number, signal: AbortSignal): Promise<readonly CalendarEvent[]>
  /**
   * Read one event.
   * @param id - provider event id.
   * @param signal - cancels the call.
   * @returns the event.
   */
  readEvent(id: string, signal: AbortSignal): Promise<CalendarEvent>
  /**
   * Create an event.
   * @param event - event content.
   * @param signal - cancels the call.
   * @returns the new event's id.
   */
  createEvent(event: EventInput, signal: AbortSignal): Promise<string>
  /**
   * Answer an invitation.
   * @param id - provider event id.
   * @param response - the answer.
   * @param signal - cancels the call.
   * @returns resolution once the provider recorded the answer.
   */
  respondToEvent(id: string, response: EventResponse, signal: AbortSignal): Promise<void>
}

/** One registered account: its backend, its push endpoint, and its lifecycle. */
export interface ConnectorAccount extends ConnectorBackend {
  /** Configured instance name; it is the CloudEvents source instance and the route segment of the push URL. */
  readonly instance: string
  /** Provider family. */
  readonly kind: ConnectorKind
  /**
   * Establish provider watches and subscriptions, catch up from the stored cursors, and arm renewal timers.
   * The service calls this once after registration and reports a failure; renewal timers retry it.
   * @returns resolution once the first watch or subscription attempt settled.
   */
  start(): Promise<void>
  /**
   * Answer one provider push. The account authenticates it first and refuses with 401 when authentication fails.
   * @param request - the push.
   * @returns the response for the provider.
   */
  handlePush(request: PushRequest): Promise<PushResponse>
  /**
   * Cancel timers, abort in-flight provider calls, and wait for sync work to settle. Idempotent.
   * @returns resolution once nothing of this account runs.
   */
  dispose(): Promise<void>
}

/** Identity and counters the service reports for one account. */
export interface ConnectorAccountStatus {
  /** Instance name. */
  readonly instance: string
  /** Provider family. */
  readonly kind: ConnectorKind
}

/** Stored cursor and watch state of one account scope; see the `connector_cursor` domain. */
export interface ConnectorCursorRecord {
  /** Account instance. */
  readonly instance: string
  /** Resource family. */
  readonly scope: ConnectorScope
  /** Provider cursor: Gmail history id, Calendar or CalDAV sync token, Graph delta link, or IMAP `<uidvalidity>:<uid>`. */
  readonly cursor?: string | undefined
  /** Provider watch id: Calendar channel id or Graph subscription id. */
  readonly watchId?: string | undefined
  /** Provider watch resource id, when the provider assigns one. */
  readonly watchResource?: string | undefined
  /** When the watch expires, in Unix epoch milliseconds. */
  readonly watchExpiresAt?: number | undefined
  /** Count of bounded full resyncs run after the provider reported an expired cursor. */
  readonly resyncs: number
  /** When the last such resync ran, in Unix epoch milliseconds. */
  readonly lastResyncAt?: number | undefined
  /** Why the last resync ran. */
  readonly lastResyncReason?: string | undefined
  /** Last write time in Unix epoch milliseconds. */
  readonly updatedAt: number
}

/** Persistent cursor access that accounts use. */
export interface CursorStore {
  /**
   * Read a scope's record.
   * @param instance - account instance.
   * @param scope - resource family.
   * @returns the record, or `undefined` before the first write.
   */
  get(instance: string, scope: ConnectorScope): ConnectorCursorRecord | undefined
  /**
   * Merge fields into a scope's record durably.
   * @param instance - account instance.
   * @param scope - resource family.
   * @param patch - fields to set; a key whose value is `undefined` clears that field.
   * @returns the stored record.
   */
  update(
    instance: string,
    scope: ConnectorScope,
    patch: Partial<Omit<ConnectorCursorRecord, 'instance' | 'scope' | 'updatedAt'>>,
  ): Promise<ConnectorCursorRecord>
  /**
   * Record a bounded full resync after an expired cursor, with the cursor that replaces it.
   * @param instance - account instance.
   * @param scope - resource family.
   * @param reason - provider signal that ended the old cursor.
   * @param cursor - the new cursor.
   * @returns the stored record.
   */
  recordResync(instance: string, scope: ConnectorScope, reason: string, cursor: string | undefined): Promise<ConnectorCursorRecord>
}

/** Bounds the service applies to every account, from its validated configuration. */
export interface AccountLimits {
  /** Longest message body returned to the model, in UTF-16 code units. */
  readonly maxBodyChars: number
  /** Most results one search returns. */
  readonly maxSearchResults: number
}

/** What the service hands an account factory: everything an account needs from the Host. */
export interface AccountHost {
  /** Cursor access. */
  readonly cursors: CursorStore
  /** HTTP client for provider calls. */
  readonly http: HttpClient
  /** Clock for renewal and retry timers. */
  readonly clock: Clock
  /** Bounds applied to results. */
  readonly limits: AccountLimits
  /**
   * Deliver one change to duty admission. A rejection leaves the cursor unadvanced so the change repeats.
   * @param instance - account instance.
   * @param push - the change.
   * @returns resolution once admission decided.
   */
  emit(instance: string, push: ConnectorPush): Promise<void>
  /**
   * Report a background failure. The report carries the error class and message only.
   * @param instance - account instance.
   * @param where - operation that failed.
   * @param error - the failure.
   */
  report(instance: string, where: string, error: Error): void
  /**
   * Mint an unguessable id, for example a push channel id.
   * @returns a new id.
   */
  newId(): string
}

/** The `ctx.connectors` service. */
export interface ConnectorService {
  /**
   * Register an account. The service starts it and reports a start failure through the logger.
   * @param account - the account.
   * @returns disposer that unregisters and disposes the account.
   * @throws ConnectorError `CONNECTOR_DUPLICATE_ACCOUNT` when the instance exists, `CONNECTOR_CLOSED` after disposal.
   */
  register(account: ConnectorAccount): () => void
  /**
   * Look up an account.
   * @param instance - instance name.
   * @returns the account, or `undefined`.
   */
  get(instance: string): ConnectorAccount | undefined
  /**
   * List registered accounts.
   * @returns their instance names and kinds in registration order.
   */
  list(): readonly ConnectorAccountStatus[]
  /** Host facilities an account factory needs. */
  readonly host: AccountHost
  /**
   * Wait for every start attempt of registered accounts to settle. A failed attempt is reported and retried by the account.
   * @returns resolution once no registered account is starting.
   */
  settled(): Promise<void>
  /**
   * Route one push to its account, as the push listener does.
   * @param instance - route segment of the URL.
   * @param request - the push.
   * @returns the account's answer, 404 for an unknown instance.
   */
  handlePush(instance: string, request: PushRequest): Promise<PushResponse>
  /** Address of the push listener, `undefined` when the listener is off. */
  readonly listenAddress: { readonly host: string; readonly port: number } | undefined
}
