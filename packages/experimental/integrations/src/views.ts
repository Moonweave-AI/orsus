/**
 * Data of the `integrations` Remote namespace: plain JSON for the Plugins pages. No view holds a secret.
 * @module @moonweaveai/orsus-experimental-integrations/views
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { AppPresentation } from './presentation.ts'
import type {
  AppCost, AppFamily, AuthField, CatalogueEntry, ConnectInput, ConnectionChange, ConnectionView, IntegrationProblem, LocalText,
  OperationEffect, OperationRule, ReceiptView, SelectionTarget,
} from './types.ts'

/** One sign-in method as the connect dialog draws it. */
export interface AuthMethodView {
  /** Method id. */
  readonly id: string
  /** Name. */
  readonly label: LocalText
  /** Kind of sign-in. */
  readonly kind: 'none' | 'fields' | 'oauth2'
  /** Form fields. */
  readonly fields: readonly AuthField[]
  /** Where the member obtains the values. */
  readonly help?: LocalText
  /** Page for creating a token, relative to the server address. */
  readonly helpPath?: string
  /** Permissions the sign-in needs. */
  readonly scopes?: readonly string[]
}

/** One operation as the app page lists it. */
export interface OperationView {
  /** Operation id. */
  readonly id: string
  /** Name. */
  readonly title: LocalText
  /** Effect. */
  readonly effect: OperationEffect
  /** Require a separate approval for each call, even if the connection previously allowed this operation. */
  readonly requireApproval?: boolean
  /** JSON Schema of the input, for the automation editor. */
  readonly input: JsonValue
}

/** One trigger as the app page and the automation editor list it. */
export interface TriggerView {
  /** Trigger id. */
  readonly id: string
  /** Name. */
  readonly title: LocalText
  /** Values an automation can test and insert. */
  readonly fields: Readonly<Record<string, LocalText>>
  /** True when it needs deliveries from the server. */
  readonly deliveryOnly: boolean
}

/** One connectable app. */
export interface AppView {
  /** App id. */
  readonly id: string
  /** Product name. */
  readonly name: string
  /** One line about it. */
  readonly summary: LocalText
  /** Family. */
  readonly family: AppFamily
  /** Cost class. */
  readonly cost: AppCost
  /** Mark name in the bundled icon set. */
  readonly mark?: string
  /** How the address is entered: typed, fixed, fixed with an own installation allowed, or part of the form. */
  readonly server: { readonly kind: 'typed' | 'fixed' | 'editable' | 'form'; readonly url?: string; readonly placeholder?: string }
  /** Sign-in methods, the recommended one first. */
  readonly auth: readonly AuthMethodView[]
  /** Operations. */
  readonly operations: readonly OperationView[]
  /** Triggers. */
  readonly triggers: readonly TriggerView[]
  /** Deliveries the server can send, with the setup text; absent when Orsus can only ask. */
  readonly webhook?: LocalText
  /** Whether Orsus can ask the server for changes. */
  readonly polls: boolean
  /** Content, wording, and colour of this app. */
  readonly presentation?: AppPresentation
  /** Example requests. */
  readonly examples: readonly LocalText[]
  /** Product versions the contract tests cover. */
  readonly tested: string
}

/** Everything the directory needs in one answer. */
export interface DirectoryView {
  /** Connectable apps in name order. */
  readonly apps: readonly AppView[]
  /** Reviewed catalogue. */
  readonly catalogue: readonly CatalogueEntry[]
  /** Connections the caller may use. */
  readonly connections: readonly ConnectionView[]
  /** Settings. */
  readonly settings: IntegrationSettings
}

/** Result of an operation a member ran on a page. */
export interface ReadView {
  /** Result data. */
  readonly data: JsonValue
  /** Page in the product. */
  readonly url?: string
  /** True when the product holds more. */
  readonly more: boolean
  /** Unix milliseconds. */
  readonly at: number
}

/** Settings of the Apps page. */
export interface IntegrationSettings {
  /** Refuse apps whose calls can produce a bill. */
  readonly freeOnly: boolean
  /** Seconds between two questions for changes. */
  readonly pollSeconds: number
  /** Days a receipt is kept. */
  readonly receiptDays: number
}

/** Where a server sends its deliveries. */
export interface WebhookView {
  /** Address to enter on the server. It is reachable only where this Orsus is reachable. */
  readonly url: string
  /** Shared secret; returned only when it was created by this call. */
  readonly secret?: string
}

/** A started sign-in on the server's own page. */
export type SignInStart =
  /** Open `url` in the browser. */
  | { readonly kind: 'browser'; readonly flow: string; readonly url: string }
  /** Open `url` and type `code`. */
  | { readonly kind: 'device'; readonly flow: string; readonly url: string; readonly code: string }

/** State of a started sign-in. */
export type SignInState =
  | { readonly status: 'waiting' }
  | { readonly status: 'connected'; readonly connection: ConnectionView }
  | { readonly status: 'failed'; readonly problem: IntegrationProblem | 'cancelled' | 'expired'; readonly message: string }

/**
 * Methods of the `integrations` Remote namespace. The caller is always the verified Space member of the transport; a
 * request never says who acts. Failures arrive as `RemoteError` with the code `integrations/<reason>`.
 */
export interface IntegrationsRemote {
  /** @returns apps, catalogue, connections, and settings. */
  directory(signal: AbortSignal): Promise<DirectoryView>
  /** A stream of directory revisions: the current one, then one after each change of what `directory` answers. */
  changes(signal: AbortSignal): AsyncIterable<number>
  /** @returns the connections the caller may use. */
  connections(signal: AbortSignal): Promise<readonly ConnectionView[]>
  /** Check a sign-in and store the account. */
  connect(input: ConnectInput, signal: AbortSignal): Promise<ConnectionView>
  /** Check again, with new values when given. */
  check(request: { readonly id: string; readonly values?: Readonly<Record<string, string>> }, signal: AbortSignal): Promise<ConnectionView>
  /** Change name, access, rules, or watching. */
  update(request: { readonly id: string; readonly change: ConnectionChange }, signal: AbortSignal): Promise<ConnectionView>
  /** Remove a connection and its secrets. */
  disconnect(request: { readonly id: string }, signal: AbortSignal): Promise<null>
  /** Start an OAuth sign-in; the values hold the client id and secret. */
  signInBegin(input: ConnectInput, signal: AbortSignal): Promise<SignInStart>
  /** Read the state of a started sign-in. */
  signInState(request: { readonly flow: string }, signal: AbortSignal): Promise<SignInState>
  /** Give up a started sign-in. */
  signInCancel(request: { readonly flow: string }, signal: AbortSignal): Promise<null>
  /**
   * Run a read operation for the caller's own view: a live view of the app page, or the choices of its scope. A
   * blocked operation is refused.
   */
  read(request: { readonly id: string; readonly operation: string; readonly input: JsonValue }, signal: AbortSignal): Promise<ReadView>
  /** Say exactly what a change would do. The page shows it and sends the digest back with {@link run}. */
  prepare(
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue },
    signal: AbortSignal,
  ): Promise<{ readonly preview: string; readonly digest: string }>
  /** Run a change the caller made on the page, such as completing a task. The digest shows that the caller saw it. */
  run(
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue; readonly digest: string },
    signal: AbortSignal,
  ): Promise<ReadView>
  /** Read which connections a Session or an agent uses; `null` means every one its member may use. */
  selection(target: SelectionTarget, signal: AbortSignal): Promise<readonly string[] | null>
  /** Choose the connections of a Session or an agent. */
  select(request: { readonly target: SelectionTarget; readonly connections: readonly string[] | null }, signal: AbortSignal): Promise<null>
  /** List calls that changed something. */
  receipts(request: { readonly connection?: string; readonly limit: number }, signal: AbortSignal): Promise<readonly ReceiptView[]>
  /** Read the delivery address; `renew` creates a new secret and returns it once. */
  webhook(request: { readonly id: string; readonly renew: boolean }, signal: AbortSignal): Promise<WebhookView>
  /** Change the settings; a Space manager only. */
  settings(change: Partial<IntegrationSettings>, signal: AbortSignal): Promise<IntegrationSettings>
}

/** A rule choice of the app page. */
export type RuleChange = Readonly<Record<string, OperationRule>>
