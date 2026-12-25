/**
 * What the parts of this package share: stored rows, the store, the vault, and the host interface of the event and
 * sign-in parts. Nothing here is exported from the package.
 * @module
 */

import type {
  AppContext, AppDefinition, AuthMethod, AuthValues, ConnectInput, ConnectionId, ConnectionView, IntegrationEvent, IntegrationProblem,
  OperationRule, ReceiptView,
} from './types.ts'

/** Stored connection. It never holds a sign-in value. */
export interface ConnectionRow {
  /** Connection id. */
  readonly id: ConnectionId
  /** App id. */
  readonly app: string
  /** Name. */
  readonly label: string
  /** Signed-in account. */
  readonly account: string
  /** Server address. */
  readonly baseUrl: string
  /** Space. */
  readonly spaceId: string
  /** Member who connected it. */
  readonly ownerId: string
  /** Who may use it. */
  readonly access: 'member' | 'space'
  /** Sign-in method. */
  readonly method: string
  /** State. */
  readonly status: ConnectionView['status']
  /** Why it is not ready. */
  readonly problem?: IntegrationProblem
  /** Last success. */
  readonly checkedAt?: number
  /** Product version. */
  readonly version?: string
  /** Rules that differ from the default. */
  readonly rules: Readonly<Record<string, OperationRule>>
  /** Chosen parts of the account. */
  readonly scope?: readonly string[]
  /** Whether a member switched watching on; automations and code review watch on top of it. */
  readonly watch: boolean
  /** Creation time. */
  readonly createdAt: number
  /** Credential principal scope owning this connection when multi-account isolation is active. */
  readonly principalScope?: string
}

/** Position of the change feed of one connection. */
export interface CursorRow {
  /** Connection. */
  readonly connection: ConnectionId
  /** Position the app handed out. */
  readonly cursor: string
  /** Time of the last answer. */
  readonly at: number
}

/** One accepted change. The row exists before a listener runs and stays for de-duplication. */
export interface DeliveryRow {
  /** `<connection>/<provider event id>`. */
  readonly id: string
  /** Connection. */
  readonly connection: ConnectionId
  /** The change; dropped once every listener accepted it. */
  readonly event?: IntegrationEvent
  /** `pending` until every listener accepted it. */
  readonly status: 'pending' | 'done' | 'failed'
  /** Attempts so far. */
  readonly attempts: number
  /** Arrival time. */
  readonly at: number
}

/** One stored receipt. */
export interface ReceiptRow extends ReceiptView {
  /** Space of the connection, so a removed connection keeps its receipts readable. */
  readonly spaceId: string
  /** Owner of the connection at the time. */
  readonly ownerId: string
  /** Whether the connection served the whole Space. */
  readonly access: 'member' | 'space'
  /** Digest of connection, operation, and input. */
  readonly digest: string
}

/** One table of the store. Reads are synchronous; a write resolves when it is durable. */
export interface Table<Row> {
  /** @returns the row. */
  get(id: string): Row | undefined
  /** @returns every row. */
  all(): readonly Row[]
  /** Write a row. */
  put(row: Row): Promise<void>
  /**
   * Write a row only when its id is free.
   * @returns whether the row was written; false means that the id exists.
   */
  claim(row: Row): Promise<boolean>
  /** Remove rows. */
  drop(ids: readonly string[]): Promise<void>
}

/** Connections one agent window uses. */
export interface SelectionRow {
  /** `session/<id>` or `agent/<id>`. */
  readonly id: string
  /** Chosen connections. */
  readonly connections: readonly ConnectionId[]
  /** Member who chose. */
  readonly by: string
  /** Time of the choice. */
  readonly at: number
}

/** Durable state of the package: storage domain `integration`, version 1. */
export interface IntegrationStore {
  /** Connections by id. */
  readonly connections: Table<ConnectionRow>
  /** Receipts by id. */
  readonly receipts: Table<ReceiptRow>
  /** Cursors by connection. */
  readonly cursors: Table<CursorRow>
  /** Deliveries by `<connection>/<event>`. */
  readonly deliveries: Table<DeliveryRow>
  /** Choices of agent windows. */
  readonly selections: Table<SelectionRow>
}

/** Tokens of an OAuth sign-in beside the form values. */
export interface OAuthTokens {
  /** Access token. */
  readonly accessToken: string
  /** Refresh token. */
  readonly refreshToken?: string
  /** Expiry in Unix milliseconds. */
  readonly expiresAt?: number
}

/** Secret part of a connection, stored as one grant record `integrations/<connection>`. */
export interface VaultRecord {
  /** Form values. */
  readonly values: AuthValues
  /** OAuth tokens. */
  readonly tokens?: OAuthTokens
  /** Secret of deliveries. */
  readonly webhookSecret?: string
}

/** The only place that reads and writes secrets of this package. */
export interface Vault {
  /** @returns the active credential principal scope, or `null` in single-owner mode. */
  scope?(): string | null
  /** @returns the record, or `undefined` when nothing is stored or the credential store refuses this caller. */
  read(id: ConnectionId): Promise<VaultRecord | undefined>
  /**
   * Change the record while no other process can.
   * @param id - connection.
   * @param change - receives the current record; the returned record is stored.
   * @param expectedScope - when given, refuses the write if the active principal scope changed.
   * @returns the stored record.
   */
  modify(
    id: ConnectionId,
    change: (current: VaultRecord | undefined) => Promise<VaultRecord> | VaultRecord,
    expectedScope?: string | null,
  ): Promise<VaultRecord>
  /** Delete the record. */
  remove(id: ConnectionId): Promise<void>
}

/** What the event part needs from the service. */
export interface EventsHost {
  /** Durable state. */
  readonly store: IntegrationStore
  /** Secrets. */
  readonly vault: Vault
  /** @returns the app of a connection while it is registered. */
  app(id: string): AppDefinition | undefined
  /** Open a context without an actor, for the connection's own background work. */
  context(row: ConnectionRow, signal: AbortSignal): Promise<AppContext>
  /** Record an outcome: `undefined` means success. It updates state, problem, and time. */
  settle(id: ConnectionId, problem: IntegrationProblem | undefined): Promise<void>
}

/** The event part: asks servers for changes, accepts deliveries, and hands each change to the listeners once. */
export interface EventHub {
  /** @see IntegrationsService.onEvent */
  onEvent(listener: (event: IntegrationEvent) => Promise<void>): () => void
  /** @see IntegrationsService.watch */
  watch(id: ConnectionId): () => void
  /** @returns whether the connection is watched. */
  watched(id: ConnectionId): boolean
  /** Accept one HTTP delivery. @returns the status to answer. */
  deliver(
    id: string,
    delivery: { readonly headers: Readonly<Record<string, string>>; readonly body: Uint8Array },
  ): Promise<202 | 400 | 401 | 404 | 503>
  /** Forget a removed connection: stops asking and drops its cursor and pending changes. */
  forget(id: ConnectionId): Promise<void>
  /** Stop everything and wait for running work. */
  close(): Promise<void>
}

/** The sign-in part for `oauth2` methods. */
export interface SignIn {
  /** Start a sign-in. */
  begin(
    app: AppDefinition,
    method: AuthMethod,
    input: ConnectInput & { readonly baseUrl: string },
    finish: (tokens: OAuthTokens, signal: AbortSignal) => Promise<ConnectionView>,
  ): Promise<import('./views.ts').SignInStart>
  /** @returns the state of a sign-in. */
  state(flow: string): import('./views.ts').SignInState
  /** Give up. */
  cancel(flow: string): void
  /** Answer the redirect of the server. @returns the page to show. */
  callback(url: URL): Promise<{ readonly status: number; readonly html: string }>
  /** Renew a token that ends soon; the vault lock keeps one renewal at a time. @returns the values for `authorize`. */
  fresh(row: ConnectionRow, app: AppDefinition, method: AuthMethod): Promise<AuthValues>
  /** Withdraw the tokens at the server; a failure is reported and does not stop the removal. */
  revoke(row: ConnectionRow, app: AppDefinition, method: AuthMethod, record: VaultRecord): Promise<void>
  /** Stop everything. */
  close(): void
}
