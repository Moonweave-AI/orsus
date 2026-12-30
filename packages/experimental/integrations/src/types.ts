/**
 * Contract of the integrations capability: what an app definition declares, what a connection stores, and what the
 * `ctx.integrations` service offers to tools, automations, code review, and the Plugins page.
 *
 * Three facts stay separate. The catalogue lists products and says whether Orsus can connect them. An app definition
 * is the code that talks to one product. A connection is one signed-in account of an app; it owns the server address,
 * who may use it, and what agents may do with it. Secrets live in the credential store and never in a connection.
 * @module @moonweaveai/orsus-experimental-integrations/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { AppPresentation } from './presentation.ts'
import type { z } from 'zod'

/** Stable lowercase name of one app, such as `forgejo`. */
export type AppId = Branded<'IntegrationAppId'>

/** Opaque id of one connected account. It is safe to log and to show to a model. */
export type ConnectionId = Branded<'IntegrationConnectionId'>

/** Text the interface shows in the member's language. */
export interface LocalText {
  /** English text. */
  readonly en: string
  /** Simplified Chinese text. */
  readonly zh: string
}

/** Product families; the Plugins page groups and filters by them. */
export const APP_FAMILIES = [
  'code', 'messages', 'tasks', 'pages', 'files', 'office', 'feeds', 'research', 'design', 'monitoring', 'data', 'ai',
  'search', 'business', 'automation', 'identity',
] as const

/** One product family. */
export type AppFamily = typeof APP_FAMILIES[number]

/**
 * What using the product costs.
 * - `free`: free software that the member can run themself; no vendor account is needed.
 * - `own-account`: the vendor's service with the member's own account; the vendor's plan and limits apply.
 * - `metered`: calls can produce a bill. The free-only setting refuses it.
 */
export type AppCost = 'free' | 'own-account' | 'metered'

/** One entry of the product catalogue. An entry is information; it does not say that an account is connected. */
export interface CatalogueEntry {
  /** Entry id of the reviewed ecosystem list, such as `A-023`. */
  readonly id: string
  /** Product name. */
  readonly name: string
  /** Product family. */
  readonly family: AppFamily
  /** `open` for free software, `account` for a vendor service used with the member's own account. */
  readonly admission: 'open' | 'account'
  /** Review priority. */
  readonly priority: 'P0' | 'P1' | 'P2'
  /** What the product offers, in one line. */
  readonly summary: LocalText
  /** SPDX expression or the licence name the review recorded. */
  readonly license: string
  /** Cost class. */
  readonly cost: AppCost
  /** Upstream project address. */
  readonly upstream: string
  /** App definition that connects this product, absent while none exists. */
  readonly app?: AppId
  /** Name of the product's mark in the bundled icon set; the interface draws the first letter when it is missing. */
  readonly mark?: string
}

/** One field of a sign-in form. */
export interface AuthField {
  /** Key the value is stored and passed under. */
  readonly key: string
  /** Field label. */
  readonly label: LocalText
  /** `secret` values are masked, stored in the credential store, and never returned. */
  readonly kind: 'text' | 'secret'
  /** Example value. */
  readonly placeholder?: string
  /** False when the member may leave it empty; defaults to true. */
  readonly required?: boolean
}

/** Values of a sign-in form, keyed by {@link AuthField.key}. */
export type AuthValues = Readonly<Record<string, string>>

/** Outgoing request before it is sent. */
export interface OutgoingRequest {
  /** Upper-case method. */
  readonly method: string
  /** Absolute address on the connection's own server. */
  readonly url: string
  /** Headers with lower-case names. */
  readonly headers: Readonly<Record<string, string>>
  /** Encoded body, absent for none. */
  readonly body?: string | Uint8Array
}

/** OAuth 2 endpoints of an app. Relative paths resolve against the server address. */
export interface OAuthEndpoints {
  /** Authorization endpoint. */
  readonly authorize: string
  /** Token endpoint. */
  readonly token: string
  /** RFC 7009 revocation endpoint. */
  readonly revoke?: string
  /** RFC 8628 device authorization endpoint. */
  readonly device?: string
}

/** One way to sign in to an app. */
export interface AuthMethod {
  /** Id unique inside the app, such as `token`. */
  readonly id: string
  /** Name of the method. */
  readonly label: LocalText
  /** `none` needs nothing, `fields` sends what the member typed, `oauth2` signs in on the server's own page. */
  readonly kind: 'none' | 'fields' | 'oauth2'
  /** Form fields. An OAuth method asks for the client id and, when the server demands one, the client secret. */
  readonly fields: readonly AuthField[]
  /**
   * Persist a watch with a new connection when the sign-in request includes the member's opt-in.
   * @param values - input values declared by this method.
   * @returns whether a new connection should poll. Rechecks and renewals retain the existing setting.
   */
  readonly watchOnConnect?: (values: AuthValues) => boolean
  /** Where and how the member obtains the values. */
  readonly help?: LocalText
  /** Page on the server where the member creates a token, relative to the server address. */
  readonly helpPath?: string
  /** Permissions the token or sign-in needs, in the vendor's spelling. */
  readonly scopes?: readonly string[]
  /** Endpoints of an `oauth2` method. */
  readonly oauth?: OAuthEndpoints
  /**
   * Add the credentials to a request. It changes nothing else and runs for every request, immediately before sending.
   * @param request - request without credentials.
   * @param values - stored values; an `oauth2` method finds the access token under `accessToken`.
   * @returns the request to send.
   */
  authorize(request: OutgoingRequest, values: AuthValues): OutgoingRequest | Promise<OutgoingRequest>
}

/** Where the server of an app is. */
export type AppServer =
  /** The member runs it and types the address. */
  | { readonly kind: 'self-hosted'; readonly placeholder: string; readonly defaultUrl?: string }
  /** The vendor's fixed address. `editable` lets the member enter their own installation instead. */
  | { readonly kind: 'fixed'; readonly url: string; readonly editable?: boolean }
  /**
   * The sign-in form names the server, as for a database or a mailbox. `address` turns the values into the address
   * shown to members, without a password; `context.http` is refused.
   */
  | { readonly kind: 'fields'; readonly address: (values: AuthValues) => string }

/** One request of an operation. */
export interface AppRequest {
  /** Method; defaults to `GET`. */
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'PROPFIND' | 'REPORT' | 'MKCOL' | 'MOVE' | 'COPY' | 'HEAD'
  /** The request only reads although its method is `POST`, so it is sent again when the connection broke. */
  readonly reads?: boolean
  /**
   * Path relative to the server address. `{name}` placeholders are filled from `params` and percent-encoded. A path
   * never leaves the server address.
   */
  readonly path: string
  /** Values for the placeholders in `path`. `{+name}` keeps slashes. */
  readonly params?: Readonly<Record<string, string | number>>
  /** Query parameters; `undefined` is skipped and an array repeats the key. */
  readonly query?: Readonly<Record<string, string | number | boolean | readonly string[] | undefined>>
  /** Extra headers. */
  readonly headers?: Readonly<Record<string, string>>
  /** JSON body. */
  readonly json?: JsonValue
  /** Form body, sent as `application/x-www-form-urlencoded`. */
  readonly form?: Readonly<Record<string, string>>
  /** Any other body with its content type. */
  readonly body?: { readonly type: string; readonly data: string | Uint8Array }
  /** Error statuses the caller handles itself. */
  readonly accept?: readonly number[]
}

/** One answer. */
export interface AppResponse {
  /** Status code. */
  readonly status: number
  /** Headers with lower-case names. */
  readonly headers: Readonly<Record<string, string>>
  /** Body bytes, at most the configured limit. */
  readonly bytes: Uint8Array
  /** @returns the body decoded as UTF-8. */
  text(): string
}

/** How a list endpoint names its pages. */
export type PageStyle =
  /** `?page=1&limit=50`; ends at a short page. */
  | { readonly kind: 'page'; readonly page: string; readonly size: string; readonly first?: number; readonly perPage: number }
  /** `?offset=0&limit=50`; ends at a short page. */
  | { readonly kind: 'offset'; readonly offset: string; readonly size: string; readonly perPage: number }
  /** RFC 8288 `Link: <…>; rel="next"`. */
  | { readonly kind: 'link' }
  /** A cursor inside the body. */
  | { readonly kind: 'cursor'; readonly parameter: string; readonly read: (body: JsonValue) => string | undefined }

/** Requests to the connection's own server. Every call carries the credentials, a deadline, and a size limit. */
export interface AppHttp {
  /**
   * Send one request.
   * @param request - the request.
   * @returns the answer for a 2xx or accepted status.
   * @throws IntegrationError with the reason class; the message holds neither the body nor a credential.
   */
  send(request: AppRequest): Promise<AppResponse>
  /**
   * Send one request and validate the JSON answer.
   * @param schema - expected body; unknown keys are dropped.
   * @param request - the request.
   * @returns the validated body.
   * @throws IntegrationError `INTEGRATION_BAD_ANSWER` when the body does not match.
   */
  json<T>(schema: z.ZodType<T>, request: AppRequest): Promise<T>
  /**
   * Read a list across pages.
   * @param read - turns one body into its items; use a schema's `parse`.
   * @param request - first request.
   * @param style - how pages are named.
   * @param limit - most items to return.
   * @returns the items and whether the server has more.
   */
  list<T>(read: (body: JsonValue) => readonly T[], request: AppRequest, style: PageStyle, limit: number): Promise<ListResult<T>>
}

/** Items of one list read. */
export interface ListResult<T> {
  /** Items in server order. */
  readonly items: readonly T[]
  /** True when the server has more than the limit. */
  readonly more: boolean
}

/** What an operation or trigger works with. It exists for one call only. */
export interface AppContext {
  /** Connection the call runs on. */
  readonly connection: {
    /** Connection id. */
    readonly id: ConnectionId
    /** Server address without a trailing slash. */
    readonly baseUrl: string
    /** Signed-in account name, empty before the first check. */
    readonly account: string
  }
  /** Requests to the server. */
  readonly http: AppHttp
  /** Cancels the call. */
  readonly signal: AbortSignal
  /** Most items a list operation returns. */
  readonly maxItems: number
  /**
   * Read a sign-in value for a protocol that signs or opens its own connection, such as S3, SQL, or IMAP.
   * @param key - field key.
   * @returns the value, or `undefined` when the member left it empty.
   */
  secret(key: string): string | undefined
}

/**
 * What an operation does to the product.
 * - `read` changes nothing.
 * - `write` creates or changes something.
 * - `send` reaches other people: a message, a comment, a publication, an invitation.
 * - `delete` removes something or cannot be undone.
 */
export type OperationEffect = 'read' | 'write' | 'send' | 'delete'

/** Result of an operation. Everything in it is content of the outside product. */
export interface OperationResult {
  /** Compact data for the model and for automations. */
  readonly data: JsonValue
  /** Page of the result in the product. */
  readonly url?: string
  /** True when the product holds more than was returned. */
  readonly more?: boolean
  /** Number of rows left out because they could not be attributed to a chosen part. */
  readonly omitted?: number
}

/** One operation of an app. */
export interface OperationDefinition<I = unknown> {
  /** Id unique inside the app: `<noun>.<verb>`, such as `issues.list`. */
  readonly id: string
  /** Short name for the interface. */
  readonly title: LocalText
  /** What it does and returns, for the model; one or two sentences. */
  readonly description: string
  /** Effect on the product. */
  readonly effect: OperationEffect
  /** Require a separate approval for each call, even if the connection previously allowed this operation. */
  readonly requireApproval?: boolean
  /** Validates the input; its JSON Schema is what the model sees. */
  readonly input: z.ZodType<I>
  /**
   * True when the caller writes the query or the address that selects the data, so neither the input nor the rows
   * can be tied to a part. Agents and automations are refused it while the connection is limited to chosen parts.
   */
  readonly unscoped?: boolean
  /**
   * Ask the server where the record or target of this call lies now. The service calls it before the operation runs
   * for an agent or automation while the connection is limited to chosen parts. Needed wherever the input that
   * names a part is not what the server uses to select the record, such as a move destination.
   * @param context - connection, requests, and cancellation.
   * @param input - validated input.
   * @returns every part the call touches; the call is refused unless there is at least one and all are chosen.
   */
  locate?(context: AppContext, input: I): Promise<readonly string[]>
  /**
   * Say exactly what a non-read call will do. The approval shows this text and the call is refused when the input
   * changed after approval. Required for every effect except `read`.
   * @param input - validated input.
   * @returns the exact content in plain text.
   */
  preview?(input: I): string
  /**
   * Do the work.
   * @param context - connection, requests, and cancellation.
   * @param input - validated input.
   * @returns the result.
   */
  run(context: AppContext, input: I): Promise<OperationResult>
}

/** Values an event carries. Automations test and insert them by name. */
export type EventData = Readonly<Record<string, string | number | boolean | null>>

/** One change that a product reported. */
export interface AppEvent {
  /** Id the product gives this change; equal ids are delivered once. */
  readonly id: string
  /** Trigger this event belongs to. */
  readonly trigger: string
  /** One line for people. */
  readonly title: string
  /** What changed, such as `web#41`. */
  readonly subject: string
  /** Page of the change in the product. */
  readonly url?: string
  /** Unix milliseconds. */
  readonly at: number
  /** Login name of the person or program that made the change; an automation skips changes of its own account. */
  readonly actor?: string
  /** Values for conditions and placeholders. */
  readonly data: EventData
}

/** One kind of change that can start an automation. */
export interface TriggerDefinition {
  /** Id unique inside the app, such as `pull-request.opened`. */
  readonly id: string
  /** Name such as "A pull request is opened". */
  readonly title: LocalText
  /** Names of the values in {@link AppEvent.data} with their meaning. */
  readonly fields: Readonly<Record<string, LocalText>>
  /** True when only a delivery reports this change and {@link EventSource.poll} cannot see it. */
  readonly deliveryOnly?: boolean
}

/** How an app reports changes. An app may support either or both ways. */
export interface EventSource {
  /** Changes the app can report. */
  readonly triggers: readonly TriggerDefinition[]
  /**
   * Ask the server for changes after a cursor. The first call receives no cursor, returns no events, and hands out
   * the current position.
   * @param context - connection and requests.
   * @param cursor - last stored position.
   * @returns the changes in order and the next position.
   */
  readonly poll?: (
    context: AppContext,
    cursor: string | undefined,
  ) => Promise<{ readonly events: readonly AppEvent[]; readonly cursor: string }>
  /**
   * Subscribe to local change hints while this connection is watched. Only a subsequent poll can supply events.
   * @param connection - signed-in account and method, without credentials.
   * @param changed - request a poll, coalesced with concurrent hints and subject to backoff.
   * @returns the disposer, or undefined when the method only supports scheduled polling.
   */
  readonly observe?: (
    connection: { readonly account: string; readonly method: string },
    changed: () => void,
  ) => (() => void) | undefined
  /** Deliveries the server sends to Orsus. */
  readonly webhook?: WebhookSource
}

/** One delivery as it arrived. */
export interface WebhookDelivery {
  /** Headers with lower-case names. */
  readonly headers: Readonly<Record<string, string>>
  /** Exact body bytes. */
  readonly body: Uint8Array
}

/** How deliveries of an app are checked and read. */
export interface WebhookSource {
  /** How the member adds the address and the secret on the server. */
  readonly setup: LocalText
  /**
   * Check the signature in constant time.
   * @param delivery - the delivery.
   * @param secret - secret Orsus generated for this connection.
   * @returns whether the server knew the secret.
   */
  verify(delivery: WebhookDelivery, secret: string): boolean
  /**
   * Read the changes of a verified delivery.
   * @param delivery - the delivery.
   * @returns its changes; an unknown event kind returns none.
   * @throws IntegrationError `INTEGRATION_BAD_ANSWER` when the body is not readable.
   */
  read(delivery: WebhookDelivery): readonly AppEvent[]
}

/** Outcome of a connection check. */
export interface CheckResult {
  /** Use a separate connection when the display name cannot identify a grant. Omission renews matching OAuth accounts. */
  readonly renewal?: 'separate'
  /** Signed-in account name. */
  readonly account: string
  /** Product version, when the server says it. */
  readonly version?: string
  /** One short fact that confirms access, such as "12 repositories". */
  readonly detail?: LocalText
}

/** One app that Orsus can connect. */
export interface AppDefinition {
  /** Lowercase name; also the last part of the app's address on the Plugins page. */
  readonly id: AppId
  /** Product name. */
  readonly name: string
  /** One line about what it offers. */
  readonly summary: LocalText
  /** Product family. */
  readonly family: AppFamily
  /** Cost class. */
  readonly cost: AppCost
  /** Name of the app mark in the bundled icon set; the interface draws the first letter when it is missing. */
  readonly mark?: string
  /** Where the server is. */
  readonly server: AppServer
  /** Ways to sign in, the recommended one first. */
  readonly auth: readonly AuthMethod[]
  /** Operations. */
  readonly operations: readonly OperationDefinition[]
  /** Changes it reports. */
  readonly events?: EventSource
  /** Content, wording, and colour that are this app's own inside the shared frame. */
  readonly presentation?: AppPresentation
  /** Example requests that start a session; two or three. */
  readonly examples: readonly LocalText[]
  /** Product versions the contract tests cover. */
  readonly tested: string
  /**
   * Confirm that the address and the sign-in work, with read access only.
   * @param context - connection and requests.
   * @returns the account.
   */
  check(context: AppContext): Promise<CheckResult>
}

/** What agents may do with one operation: run it, ask a member each time, or never run it. */
export type OperationRule = 'allow' | 'ask' | 'block'

/** State of a connection. `signed-out` needs a new sign-in; `unreachable` recovers by itself. */
export type ConnectionStatus = 'ready' | 'signed-out' | 'unreachable'

/** One connected account as members and agents see it. It holds no secret. */
export interface ConnectionView {
  /** Connection id. */
  readonly id: ConnectionId
  /** App. */
  readonly app: AppId
  /** Name the member gave it; defaults to the server's host name. */
  readonly label: string
  /** Signed-in account name. */
  readonly account: string
  /** Server address. */
  readonly baseUrl: string
  /** Space it belongs to. */
  readonly spaceId: string
  /** Member who connected it. */
  readonly ownerId: string
  /** `member`: only the owner and agents working for them; `space`: everyone in the Space. */
  readonly access: 'member' | 'space'
  /** Sign-in method. */
  readonly method: string
  /** State. */
  readonly status: ConnectionStatus
  /** Why it is not ready, as a stable code. */
  readonly problem?: IntegrationProblem
  /** Last successful check or call in Unix milliseconds. */
  readonly checkedAt?: number
  /** Latest executed tool call or receipt on this connection in Unix milliseconds; absent until used. */
  readonly lastUsedAt?: number
  /** Active Space agent ids permitted to use this connection. */
  readonly agents?: readonly string[]
  /** Product version of the last check. */
  readonly version?: string
  /** Effective overrides including mandatory approval. Other reads run and other changes ask. */
  readonly rules: Readonly<Record<string, OperationRule>>
  /** Chosen parts of the account, such as repositories; absent when agents may use all of it. */
  readonly scope?: readonly string[]
  /** True while Orsus asks the server for changes. */
  readonly watching: boolean
  /** Whether the viewer may change it. */
  readonly editable: boolean
  /** Creation time in Unix milliseconds. */
  readonly createdAt: number
}

/** Why a call or a check failed, as shown to members and agents. */
export type IntegrationProblem =
  | 'signed-out' | 'forbidden' | 'not-found' | 'rate-limited' | 'unreachable' | 'server-error' | 'rejected' | 'bad-answer'

/** What a member submits to connect an account. */
export interface ConnectInput {
  /** App. */
  readonly app: string
  /** Sign-in method. */
  readonly method: string
  /** Server address; ignored for a fixed server that is not editable. */
  readonly baseUrl?: string
  /** Form values. */
  readonly values: AuthValues
  /** Name; the host name when absent. */
  readonly label?: string
  /** Who may use it. */
  readonly access: 'member' | 'space'
}

/** Record of one call that changed something, kept for the "Recent use" list and for safe retries. */
export interface ReceiptView {
  /** Receipt id; it is the idempotency key of the call. */
  readonly id: string
  /** Connection. */
  readonly connection: ConnectionId
  /** Operation id. */
  readonly operation: string
  /** Effect. */
  readonly effect: OperationEffect
  /** Exact content that was approved. */
  readonly preview: string
  /** `unknown` means the request was sent and no answer arrived; it is never repeated by itself. */
  readonly status: 'running' | 'done' | 'failed' | 'unknown'
  /** Page of the result. */
  readonly url?: string
  /** Who called: a member, an agent, or an automation. */
  readonly by: { readonly kind: 'member' | 'agent' | 'automation'; readonly id: string }
  /** Session the call belongs to. */
  readonly sessionId?: string
  /** Member who approved it. */
  readonly approvedBy?: string
  /** Unix milliseconds. */
  readonly at: number
}

/** Who a connection is opened for by another Host service. */
export interface OpenUse {
  /** Session whose agent causes the use, also when its actor is a member: the window choice and the chosen parts apply. */
  readonly sessionId?: string
  /** Chosen parts that every request made with the context stays inside. The caller checks this before each request. */
  readonly within?: readonly string[]
}

/** One call from inside Orsus. */
export interface CallRequest {
  /** Who acts. */
  readonly actor: WorkspaceActor
  /** Connection to use. */
  readonly connection: ConnectionId
  /** Operation id. */
  readonly operation: string
  /** Input; validated by the operation. */
  readonly input: JsonValue
  /** Same key, same call: a repeated key returns the stored receipt and sends nothing. */
  readonly idempotencyKey?: string
  /** Session the call belongs to. */
  readonly sessionId?: string
  /** Automation that calls. */
  readonly automationId?: string
  /**
   * Proof that a member who may use the connection approved exactly this call: the digest
   * {@link IntegrationsService.prepare} returned and the member's principal id (`by`). Needed when the rule is `ask`.
   */
  readonly approval?: { readonly digest: string; readonly by?: string }
  /** Cancels the call. */
  readonly signal: AbortSignal
}

/** What a call would do, before it runs. */
export interface PreparedCall {
  /** Connection. */
  readonly connection: ConnectionView
  /** Operation. */
  readonly operation: OperationDefinition
  /** Effective rule for this actor. */
  readonly rule: OperationRule
  /** Exact content for the approval; empty for a read. */
  readonly preview: string
  /** Digest over connection, operation, and input. */
  readonly digest: string
}

/** Outcome of a finished call. */
export interface CallOutcome extends OperationResult {
  /** Receipt of a call that changed something. */
  readonly receipt?: ReceiptView
}

/** One delivered change with the connection it came from. */
export interface IntegrationEvent extends AppEvent {
  /** App. */
  readonly app: AppId
  /** Connection. */
  readonly connection: ConnectionId
  /** Space of the connection. */
  readonly spaceId: string
}

/** One agent window: a Session, or a resident agent with all of its Sessions. */
export type SelectionTarget = { readonly kind: 'session'; readonly id: string } | { readonly kind: 'agent'; readonly id: string }

/** The `ctx.integrations` service. */
export interface IntegrationsService {
  /**
   * Add an app. An effect: pass the disposer to `ctx.effect`.
   * @param definition - the app.
   * @returns a disposer that removes it; its connections stay stored and offer nothing until it returns.
   * @throws IntegrationError `INTEGRATION_APP_INVALID` when the id exists or a non-read operation has no preview.
   */
  registerApp(definition: AppDefinition): () => void
  /**
   * List the registered apps.
   * @returns every registered app in name order.
   */
  apps(): readonly AppDefinition[]
  /**
   * List the product catalogue.
   * @returns the products; `app` is set where a registered app connects the product.
   */
  catalogue(): readonly CatalogueEntry[]
  /**
   * List the connections an actor may use: their own and those of the Space. An agent sees what the member it works
   * for may use; a signed-out connection is listed and offers no operation.
   * @param actor - viewer.
   * @param sessionId - Session an agent asks from; it names the member the agent works for and the connections chosen for it.
   * @returns connections in app and label order.
   */
  connections(actor: WorkspaceActor, sessionId?: string): readonly ConnectionView[]
  /**
   * Check the sign-in and store the account. Only a member connects; an agent asks for it.
   * @param actor - the member.
   * @param input - address, method, and values.
   * @param signal - cancels the check.
   * @returns the stored connection.
   * @throws IntegrationError with the problem when the check fails; nothing is stored then.
   */
  connect(actor: WorkspaceActor, input: ConnectInput, signal: AbortSignal): Promise<ConnectionView>
  /**
   * Check a connection again, with new sign-in values when given.
   * @param actor - a member who may edit it.
   * @param id - connection.
   * @param values - new values; the stored ones are used when absent.
   * @param signal - cancels the check.
   * @returns the updated connection.
   */
  check(actor: WorkspaceActor, id: ConnectionId, values: AuthValues | undefined, signal: AbortSignal): Promise<ConnectionView>
  /**
   * Change the name, who may use it, or the rules.
   * @param actor - a member who may edit it.
   * @param id - connection.
   * @param change - fields to change.
   * @returns the updated connection.
   */
  update(actor: WorkspaceActor, id: ConnectionId, change: ConnectionChange): Promise<ConnectionView>
  /**
   * Remove a connection, its secrets, its cursor, and its pending deliveries. The token is revoked when the app can.
   * Receipts stay.
   * @param actor - a member who may edit it.
   * @param id - connection.
   * @returns resolution once nothing of it remains.
   */
  disconnect(actor: WorkspaceActor, id: ConnectionId): Promise<void>
  /**
   * Say what a call would do and which rule applies, without contacting the server.
   * @param request - actor, connection, operation, and input.
   * @returns the prepared call.
   * @throws IntegrationError when the actor may not use the connection, or the input is invalid.
   */
  prepare(request: Pick<CallRequest, 'actor' | 'connection' | 'operation' | 'input' | 'sessionId'>): PreparedCall
  /**
   * Run one operation. A write stores its receipt before the request leaves.
   * @param request - the call.
   * @returns the result.
   * @throws IntegrationError `INTEGRATION_NOT_ALLOWED` when the rule is `block`, or `ask` without a matching approval.
   */
  call(request: CallRequest): Promise<CallOutcome>
  /**
   * Open a connection for another Host service that brings its own requests, such as code review. The caller applies
   * the rules of the operations it stands for.
   * @param actor - who acts.
   * @param id - connection.
   * @param signal - ends the context.
   * @param use - the agent use this context is for. Without it an agent is refused while parts are chosen.
   * @returns the context.
   */
  open(actor: WorkspaceActor, id: ConnectionId, signal: AbortSignal, use?: OpenUse): Promise<AppContext>
  /**
   * Read which connections an agent window uses. Without a choice it uses every connection its member may use.
   * @param target - one Session, or one resident agent for all of its Sessions; a Session's own choice comes first.
   * @returns the chosen connections, or `undefined` without a choice.
   */
  selection(target: SelectionTarget): readonly ConnectionId[] | undefined
  /**
   * Choose which connections an agent window uses. Only a member who may steer the agent or Session chooses.
   * @param actor - the member.
   * @param target - Session or agent.
   * @param connections - chosen connections; an empty list turns all apps off, `null` removes the choice.
   */
  select(actor: WorkspaceActor, target: SelectionTarget, connections: readonly ConnectionId[] | null): Promise<void>
  /**
   * List calls that changed something.
   * @param actor - viewer.
   * @param filter - connection and page size.
   * @returns newest first.
   */
  receipts(actor: WorkspaceActor, filter: { readonly connection?: ConnectionId; readonly limit: number }): readonly ReceiptView[]
  /**
   * Listen for delivered changes. A rejection leaves the delivery stored, and it is offered again.
   * @param listener - receives each change once.
   * @returns a disposer.
   */
  onEvent(listener: (event: IntegrationEvent) => Promise<void>): () => void
  /**
   * Take part in watching: while at least one watcher of a connection exists, Orsus asks the server for changes.
   * @param id - connection.
   * @returns a disposer.
   */
  watch(id: ConnectionId): () => void
}

/** Fields a member may change on a connection. */
export interface ConnectionChange {
  /** New name. */
  readonly label?: string
  /** Who may use it. */
  readonly access?: 'member' | 'space'
  /** Rules to set; `null` returns an operation to its default. */
  readonly rules?: Readonly<Record<string, OperationRule | null>>
  /** Parts of the account that agents may use; `null` opens all of it. */
  readonly scope?: readonly string[] | null
  /** Ask the server for changes even while no automation needs them. */
  readonly watch?: boolean
}
