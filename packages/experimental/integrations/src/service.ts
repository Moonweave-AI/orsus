/**
 * `ctx.integrations`: registered apps, connected accounts, and the calls made with them.
 *
 * Secrets are read through the vault for one request and are removed from everything that is returned. A call that
 * changes something stores its receipt before the request leaves and is never sent again by itself.
 * @module @moonweaveai/orsus-experimental-integrations/service
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { brandString } from '@moonweaveai/orsus-brand'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  inActivePrincipalScope, isLocalOwnerForSpace, isManager, mayEdit, mayReadReceipt, maySteer, mayUse, ownerOf,
  principalOf, type Directory, type Principal,
} from './access.ts'
import { visibleCatalogue } from './catalogue.ts'
import type { Limits } from './config.ts'
import { missingFields } from './define.ts'
import { IntegrationError, localizedIntegrationError } from './errors.ts'
import type { EventHubControl } from './events.ts'
import { createAppHttp, normalizeServer } from './http.ts'
import type {
  ConnectionRow, IntegrationStore, ReceiptRow, SignIn, Vault, VaultRecord,
} from './internal.ts'
import { checkPlace, checkScope, filterScope } from './scope.ts'
import { recordSecrets, scrubJson, scrubText, secretsOf } from './scrub.ts'
import { settingsChange, type SettingsAccess } from './settings.ts'
import type {
  AppContext, AppDefinition, AppHttp, AppRequest, AuthMethod, AuthValues, CallOutcome, CallRequest, CatalogueEntry, CheckResult,
  ConnectInput, ConnectionChange, ConnectionId, ConnectionView, IntegrationEvent, IntegrationProblem, IntegrationsService,
  OperationDefinition, OperationResult, OperationRule, OpenUse, PreparedCall, ReceiptView, SelectionTarget,
} from './types.ts'
import type { IntegrationSettings, ReadView, SignInStart, SignInState, WebhookView } from './views.ts'

const APP_ID = /^[a-z][a-z0-9-]*$/u
const MAX_LABEL_CHARS = 100
const MAX_KEY_CHARS = 200
const MAX_RECEIPTS_PER_READ = 200
const MAX_SCOPE_PARTS = 500
const MAX_SESSION_DEPTH = 16
const DAY_MS = 86_400_000
/** How often a successful call refreshes the stored time of the last success. */
const CHECKED_EVERY_MS = 60_000
const REPEATABLE_METHODS = new Set(['GET', 'HEAD', 'PROPFIND', 'REPORT'])

/** Facilities the service is built over. */
export interface ServiceDeps {
  /** Durable state. */
  readonly store: IntegrationStore
  /** Secrets, readable for Host requests. */
  readonly vault: Vault
  /** Sign-in of `oauth2` methods. */
  readonly signIn: SignIn
  /** Spaces, Sessions, and residents. */
  readonly directory: Directory
  /** Values of the settings page. */
  readonly settings: SettingsAccess
  /** Shipped product list. */
  readonly catalogue: readonly CatalogueEntry[]
  /** Deployment limits. */
  readonly limits: Limits
  /** Time. */
  readonly clock: Clock
  /** @returns the address a server sends deliveries of one connection to; throws without a web server. */
  readonly deliveryUrl: (id: ConnectionId) => string
  /** Waits before a repeated read. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  /** Receives a failure that no caller sees. The message holds no content of a server. */
  readonly report: (message: string, error?: unknown) => void
  /** `fetch` implementation of app requests. */
  readonly fetch?: typeof fetch
}

/** Reports that a connection appeared, changed, or was removed. */
export type ConnectionListener = (change: { readonly id: ConnectionId; readonly spaceId: string; readonly op: 'put' | 'drop' }) => void

/** A sign-in that passed the checks that need no server. */
interface Plan {
  readonly app: AppDefinition
  readonly method: AuthMethod
  readonly baseUrl: string
  readonly values: AuthValues
  readonly label: string
  readonly access: 'member' | 'space'
}

/** Canonical JSON: object keys sorted, so equal content gives equal text. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const entries = Object.entries(value).filter(([, item]) => item !== undefined).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
}

/**
 * Digest of one call; an approval names it.
 * @param connection - connection.
 * @param operation - operation id.
 * @param input - input as given.
 * @returns hexadecimal SHA-256.
 */
export function callDigest(connection: string, operation: string, input: JsonValue): string {
  return createHash('sha256').update(canonical({ connection, operation, input })).digest('hex')
}

function scrubResult(result: OperationResult, secrets: readonly string[]): OperationResult {
  // An app can leave `undefined` members; a change that succeeded must not fail on them afterwards.
  const data = JSON.parse(JSON.stringify(result.data ?? null)) as JsonValue
  return {
    data: scrubJson(data, secrets),
    ...result.url === undefined ? {} : { url: scrubText(result.url, secrets) },
    ...result.more === undefined ? {} : { more: result.more },
    ...result.omitted === undefined ? {} : { omitted: result.omitted },
  }
}

function sanitizeError(error: IntegrationError, secrets: readonly string[]): IntegrationError {
  const message = scrubText(error.message, secrets)
  if (message === error.message && error.cause === undefined) return error
  return new IntegrationError(message, error.code, {
    ...error.problem === undefined ? {} : { problem: error.problem },
    ...error.status === undefined ? {} : { status: error.status },
    ...error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs },
    ...error.local === undefined ? {} : {
      local: { en: scrubText(error.local.en, secrets), zh: scrubText(error.local.zh, secrets) },
    },
    uncertain: error.uncertain,
  })
}

function unknownConnection(): IntegrationError {
  return new IntegrationError('No connected account has this id, or you may not use it', 'INTEGRATION_UNKNOWN')
}

/** The capability behind the two agent tools, the Plugins pages, automations, and code review. */
export class IntegrationsServiceImpl implements IntegrationsService {
  private readonly definitions = new Map<string, AppDefinition>()
  private readonly listeners = new Set<ConnectionListener>()
  private readonly lanes = new Map<ConnectionId, Promise<unknown>>()
  private readonly aborts = new Map<ConnectionId, AbortController>()
  private readonly removing = new Set<ConnectionId>()
  private readonly watches = new Map<ConnectionId, () => void>()
  private readonly lastUsed = new Map<ConnectionId, number>()
  private readonly flows = new Map<string, { readonly actorId: string; readonly controller: AbortController }>()
  private readonly closing = new AbortController()
  private readonly directoryListeners = new Set<(revision: number) => void>()
  private revision = Date.now()
  private hub: EventHubControl | undefined

  /** @param deps - facilities. Call {@link attach} and {@link start} before use. */
  constructor(private readonly deps: ServiceDeps) {}

  /**
   * Set the event part, which is built over this service.
   * @param hub - event part.
   */
  attach(hub: EventHubControl): void {
    this.hub = hub
  }

  /**
   * Close what an earlier run left open: a receipt that is still `running` has an unknown outcome. Then prune old
   * receipts and resume the watching that members switched on.
   * @returns resolution once the stored state is consistent.
   */
  async start(): Promise<void> {
    for (const receipt of this.deps.store.receipts.all()) {
      if (receipt.status === 'running') await this.deps.store.receipts.put({ ...receipt, status: 'unknown' })
    }
    await this.prune()
    const activeScope = this.vaultScope()
    for (const row of this.deps.store.connections.all()) {
      let current = row
      if (activeScope !== null && activeScope !== 'signed-out' && row.principalScope === undefined && this.inActiveScope(row)) {
        // Adopt on startup only when the active vault can actually read the stored secret, preventing a secondary
        // account from claiming another owner's legacy row.
        const readable = await this.deps.vault.read(row.id).catch(() => undefined)
        if (readable !== undefined) {
          const adopted = this.adoptedRow(row, activeScope)
          if (adopted !== row) {
            await this.deps.store.connections.put(adopted)
            current = adopted
          }
        }
      }
      this.applyWatch(current)
    }
  }

  /** Cancel running calls and release watches. Later calls are refused. */
  close(): void {
    this.closing.abort()
    for (const flow of this.flows.values()) flow.controller.abort()
    this.flows.clear()
    for (const release of this.watches.values()) release()
    this.watches.clear()
    this.listeners.clear()
  }

  /**
   * Follow changes of what the directory answers: connections, registered apps, and settings.
   * @param listener - receives the new revision.
   * @returns a disposer.
   */
  onDirectoryChange(listener: (revision: number) => void): () => void {
    this.directoryListeners.add(listener)
    return () => { this.directoryListeners.delete(listener) }
  }

  /** Grows with every directory change; it starts at the current time, so a restarted Host never repeats one. */
  get directoryRevision(): number {
    return this.revision
  }

  private directoryChanged(): void {
    this.revision += 1
    for (const listener of this.directoryListeners) listener(this.revision)
  }

  /**
   * Listen for changes of connections.
   * @param listener - receives each change.
   * @returns a disposer.
   */
  onConnectionChange(listener: ConnectionListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @inheritdoc */
  registerApp(definition: AppDefinition): () => void {
    const invalid = (why: string): never => {
      throw new IntegrationError(`The app "${definition.id}" cannot be registered: ${why}`, 'INTEGRATION_APP_INVALID')
    }
    if (!APP_ID.test(definition.id)) invalid('its id must be lowercase letters, digits, and hyphens')
    if (this.definitions.has(definition.id)) invalid('an app with this id is registered already')
    if (definition.auth.length === 0) invalid('it names no sign-in method')
    if (new Set(definition.auth.map(method => method.id)).size !== definition.auth.length) invalid('two sign-in methods share an id')
    if (!definition.events?.poll && definition.auth.some(method => method.watchOnConnect)) {
      invalid('watching on sign-in requires a poll function')
    }
    if (new Set(definition.operations.map(item => item.id)).size !== definition.operations.length) invalid('two operations share an id')
    for (const item of definition.operations) {
      if (item.effect !== 'read' && item.preview === undefined) invalid(`"${item.id}" changes something and has no preview`)
    }
    const { presentation } = definition
    const named = (id: string, readOnly: boolean, where: string): void => {
      const found = definition.operations.find(item => item.id === id)
      if (found === undefined) invalid(`${where} names the operation "${id}", which it does not have`)
      else if (readOnly && found.effect !== 'read') invalid(`${where} needs a read operation; "${id}" changes something`)
    }
    for (const view of presentation?.views ?? []) {
      named(view.operation, true, `the view "${view.id}"`)
      if (view.action !== undefined) named(view.action.operation, false, `the view "${view.id}"`)
    }
    if (presentation?.scope !== undefined) named(presentation.scope.operation, true, 'the scope')
    for (const id of Object.keys(presentation?.results ?? {})) named(id, false, 'a result form')
    for (const id of Object.keys(presentation?.drafts ?? {})) named(id, false, 'a draft form')
    this.definitions.set(definition.id, definition)
    this.appsChanged()
    return () => {
      if (this.definitions.get(definition.id) !== definition) return
      this.definitions.delete(definition.id)
      this.appsChanged()
    }
  }

  /** @inheritdoc */
  apps(): readonly AppDefinition[] {
    return [...this.definitions.values()].toSorted((a, b) => a.name.localeCompare(b.name, 'en'))
  }

  /**
   * Look up a registered app definition by id.
   * @param id - app id.
   * @returns the app while it is registered.
   */
  app(id: string): AppDefinition | undefined {
    return this.definitions.get(id)
  }

  /**
   * Look up a stored connection row by id while it is in the active principal scope.
   * @param id - connection id.
   * @returns the stored row, or `undefined` when absent or outside the active scope.
   */
  connectionRow(id: ConnectionId): ConnectionRow | undefined {
    const row = this.deps.store.connections.get(id)
    return row !== undefined && !this.removing.has(id) && this.inActiveScope(row) ? row : undefined
  }
  /**
   * The app of a connection, for classifying a call by its operation. It grants nothing.
   * @param id - connection.
   * @returns the app while both exist.
   */
  appOfConnection(id: string): AppDefinition | undefined {
    const row = this.deps.store.connections.get(id)
    return row === undefined ? undefined : this.definitions.get(row.app)
  }

  /** @inheritdoc */
  catalogue(): readonly CatalogueEntry[] {
    return visibleCatalogue(this.deps.catalogue, id => this.definitions.has(id))
  }

  /**
   * Read the stored integrations settings.
   * @returns the values of the settings page.
   */
  settings(): IntegrationSettings {
    return this.deps.settings.read()
  }

  /**
   * Change the settings.
   * @param actor - a manager of their Space.
   * @param change - fields to change.
   * @returns the values that apply now.
   */
  async updateSettings(actor: WorkspaceActor, change: Partial<IntegrationSettings>): Promise<IntegrationSettings> {
    this.assertOpen()
    const principal = this.member(actor)
    if (!isManager(this.deps.directory, principal.spaceId, principal.member)) {
      throw new IntegrationError('Only an owner or admin of the Space can change these settings', 'INTEGRATION_NOT_ALLOWED')
    }
    await this.deps.settings.write(settingsChange(change))
    this.appsChanged()
    await this.prune()
    return this.deps.settings.read()
  }

  /**
   * @param actor - viewer.
   * @param sessionId - Session the caller works in; it names the member an agent works for.
   * @returns the connections the caller may use, in app and label order.
   */
  connections(actor: WorkspaceActor, sessionId?: string): readonly ConnectionView[] {
    const principal = principalOf(this.deps.directory, actor, sessionId)
    if (principal === undefined) return []
    const chosen = this.chosen(actor, sessionId)
    return this.deps.store.connections.all()
      .filter(row => !this.removing.has(row.id) && this.inActiveScope(row) && mayUse(row, principal)
        && (chosen === undefined || chosen.includes(row.id)))
      .toSorted((a, b) => a.app.localeCompare(b.app, 'en') || a.label.localeCompare(b.label) || a.createdAt - b.createdAt)
      .map(row => this.view(row, actor))
  }

  /** @inheritdoc */
  async connect(actor: WorkspaceActor, input: ConnectInput, signal: AbortSignal): Promise<ConnectionView> {
    this.assertOpen()
    const scope = this.requireWritableScope()
    this.person(actor)
    const plan = this.plan(input)
    if (plan.method.kind === 'oauth2') {
      throw new IntegrationError('This method signs in on the server\'s own page; use "Sign in"', 'INTEGRATION_INVALID_INPUT')
    }
    return this.establish(actor, plan, { values: plan.values }, signal, scope)
  }

  /**
   * Start a sign-in on the server's own page.
   * @param actor - the member.
   * @param input - address, method, client id, and client secret.
   * @returns where the member signs in.
   */
  async signInBegin(actor: WorkspaceActor, input: ConnectInput): Promise<SignInStart> {
    this.assertOpen()
    const scope = this.requireWritableScope()
    this.person(actor)
    const plan = this.plan(input)
    if (plan.method.kind !== 'oauth2') {
      throw new IntegrationError('This method does not use a sign-in page', 'INTEGRATION_INVALID_INPUT')
    }
    const flowController = new AbortController()
    const request = { ...input, baseUrl: plan.baseUrl, values: plan.values }
    const started = await this.deps.signIn.begin(plan.app, plan.method, request, async (tokens, flowSignal) => {
      // The member's role, active account scope, cancellation state, and settings can have changed during browser sign-in.
      this.assertOpen()
      if (this.vaultScope() !== scope) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
      this.person(actor)
      const current = this.plan(input)
      const combinedSignal = AbortSignal.any([flowSignal, flowController.signal, this.closing.signal])
      return this.establish(actor, current, { values: current.values, tokens }, combinedSignal, scope)
    })
    this.flows.set(started.flow, { actorId: actor.id, controller: flowController })
    return started
  }

  /**
   * Read the state of an OAuth sign-in flow; refuses unless the caller is the member who started it.
   * @param actor - the member who started the sign-in.
   * @param flow - sign-in id.
   * @returns its state.
   */
  signInState(actor: WorkspaceActor, flow: string): SignInState {
    this.ownFlow(actor, flow)
    return this.deps.signIn.state(flow)
  }

  /**
   * Give up a sign-in.
   * @param actor - the member who started it.
   * @param flow - sign-in id.
   */
  signInCancel(actor: WorkspaceActor, flow: string): void {
    this.ownFlow(actor, flow)
    this.flows.get(flow)?.controller.abort()
    this.deps.signIn.cancel(flow)
    this.flows.delete(flow)
  }

  /** @inheritdoc */
  async check(actor: WorkspaceActor, id: ConnectionId, values: AuthValues | undefined, signal: AbortSignal): Promise<ConnectionView> {
    this.assertOpen()
    const row = this.editable(actor, id)
    if (values !== undefined && !this.isConnectionOwner(row, actor.id)) {
      throw localizedIntegrationError('error.onlyOwnerReplacesValues', 'INTEGRATION_NOT_ALLOWED')
    }
    const { app, method } = this.usableApp(row)
    const merged = values === undefined ? undefined : await this.mergedRecord(row, app, method, values)
    const loaded = merged?.record.values
    const nextBaseUrl = merged === undefined ? row.baseUrl : merged.baseUrl
    const targetRow = nextBaseUrl === row.baseUrl ? row : { ...row, baseUrl: nextBaseUrl }
    const checkSecrets = loaded === undefined ? await this.secrets(id, app, method) : secretsOf(method, loaded)
    let found: CheckResult
    try {
      const context = await this.context(targetRow, this.bounded(id, signal), loaded)
      found = await app.check(context)
    } catch (error: unknown) {
      const failure = this.checkFailure(app, error, signal, checkSecrets)
      // New values that are refused, or an account scope switch, say nothing about the stored sign-in.
      if (values === undefined && failure.problem !== undefined && failure.code !== 'INTEGRATION_NOT_ALLOWED') {
        await this.settle(id, failure.problem)
      }
      throw failure
    }
    if (values !== undefined && row.account !== '' && found.account !== row.account && !this.isConnectionOwner(row, actor.id)) {
      throw new IntegrationError('These values belong to another account. Only the person who connected it can change the account.', 'INTEGRATION_NOT_ALLOWED')
    }
    const activeScope = this.vaultScope()
    const expectedScope = row.principalScope ?? activeScope
    const next = await this.exclusive(id, async () => {
      const current = this.stored(id)
      if (!this.inActiveScope(current)) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
      if (merged !== undefined) await this.deps.vault.modify(id, () => merged.record, expectedScope)
      const { problem: _cleared, ...kept } = current
      const updated = this.adoptedRow({
        ...kept,
        baseUrl: nextBaseUrl,
        account: scrubText(found.account, checkSecrets),
        status: 'ready',
        checkedAt: this.now(),
        ...found.version === undefined ? {} : { version: scrubText(found.version, checkSecrets) },
      }, activeScope, actor.id)
      await this.save(updated)
      return updated
    })
    return this.view(next, actor)
  }

  /** @inheritdoc */
  async update(actor: WorkspaceActor, id: ConnectionId, change: ConnectionChange): Promise<ConnectionView> {
    this.assertOpen()
    this.editable(actor, id)
    const next = await this.exclusive(id, async () => {
      const row = this.editable(actor, id)
      if (change.access === 'space' && row.access === 'member' && !this.isConnectionOwner(row, actor.id)) {
        throw new IntegrationError('Only the person who connected this account can share it with the Space', 'INTEGRATION_NOT_ALLOWED')
      }
      const updated: { -readonly [K in keyof ConnectionRow]: ConnectionRow[K] } = {
        ...row,
        ...change.label === undefined ? {} : { label: this.label(change.label) },
        ...change.access === undefined ? {} : { access: change.access },
        ...change.rules === undefined ? {} : { rules: this.rules(row, change.rules) },
        ...change.watch === undefined ? {} : { watch: change.watch },
      }
      if (change.scope !== undefined) {
        if (change.scope === null) delete updated.scope
        else updated.scope = this.parts(row, change.scope)
      }
      if (change.watch === true && this.definitions.get(row.app)?.events?.poll === undefined) {
        throw new IntegrationError('Orsus cannot ask this app for changes; add the delivery address on its server instead', 'INTEGRATION_INVALID_INPUT')
      }
      const adopted = this.adoptedRow(updated, this.vaultScope(), actor.id)
      await this.save(adopted)
      if (adopted.access === 'member') await this.privatizeReceipts(id)
      this.applyWatch(adopted)
      return adopted
    })
    return this.view(next, actor)
  }

  /** @inheritdoc */
  async disconnect(actor: WorkspaceActor, id: ConnectionId): Promise<void> {
    this.assertOpen()
    const row = this.editable(actor, id)
    this.removing.add(id)
    this.aborts.get(id)?.abort()
    try {
      this.watches.get(id)?.()
      this.watches.delete(id)
      await this.hub?.forget(id)
      await this.exclusive(id, async () => {
        const latest = this.deps.store.connections.get(id) ?? row
        await this.revoke(latest)
        // The secret goes first: a failure here leaves the connection listed, so the member can try again.
        await this.deps.vault.remove(id)
        if (latest.access === 'member') await this.privatizeReceipts(id)
        await this.deps.store.connections.drop([id])
        this.lastUsed.delete(id)
        // A choice that named only this account stays an empty choice, so the window gains nothing.
        for (const choice of this.deps.store.selections.all()) {
          if (!choice.connections.includes(id)) continue
          await this.deps.store.selections.put({ ...choice, connections: choice.connections.filter(item => item !== id) })
        }
      })
      this.aborts.delete(id)
      this.emit(row, 'drop')
    } catch (error: unknown) {
      this.aborts.delete(id)
      const current = this.deps.store.connections.get(id)
      if (current !== undefined) this.applyWatch(current)
      throw error
    } finally {
      this.removing.delete(id)
    }
  }

  /**
   * @inheritdoc
   * An agent's request may carry `sessionId`, which names the member it works for.
   */
  prepare(request: Pick<CallRequest, 'actor' | 'connection' | 'operation' | 'input' | 'sessionId'>): PreparedCall {
    return this.prepared(request, request.actor.kind === 'agent' || request.sessionId !== undefined)
  }

  /** `limited` is true for agents and automations: the window choice and the chosen parts apply to them. */
  private prepared(request: Pick<CallRequest, 'actor' | 'connection' | 'operation' | 'input' | 'sessionId'>, limited: boolean): PreparedCall {
    this.assertOpen()
    const row = this.usableRow(request.actor, request.connection, request.sessionId)
    const { app } = this.usableApp(row)
    const { operation, input } = this.parse(app, request.operation, request.input)
    if (limited) {
      this.assertChosen(row, request.actor, request.sessionId)
      checkScope(app, operation, input, row.scope)
    }
    let preview = ''
    if (operation.effect !== 'read') {
      try {
        preview = operation.preview?.(input) ?? ''
      } catch (error: unknown) {
        this.deps.report(`integrations: ${app.id} ${operation.id} has a preview that fails`, error)
      }
      if (preview === '') {
        throw new IntegrationError(`${app.name} cannot say what "${operation.id}" would do with this input, so it is not run`, 'INTEGRATION_INVALID_INPUT')
      }
    }
    const connection = this.view(row, request.actor)
    return {
      connection,
      operation,
      rule: connection.rules[operation.id] ?? (operation.effect === 'read' ? 'allow' : 'ask'),
      preview,
      digest: callDigest(row.id, operation.id, request.input),
    }
  }

  /** @inheritdoc */
  async call(request: CallRequest): Promise<CallOutcome> {
    request.signal.throwIfAborted()
    const limited = request.actor.kind === 'agent' || request.sessionId !== undefined || request.automationId !== undefined
    const prepared = this.prepared(request, limited)
    const row = this.stored(request.connection)
    const { app, method } = this.usableApp(row)
    const { operation, rule, digest } = prepared
    if (rule === 'block') {
      throw new IntegrationError(`"${operation.id}" is blocked for ${row.label}. A member can change the rule on the app page under Plugins.`, 'INTEGRATION_NOT_ALLOWED')
    }
    if (request.approval !== undefined && request.approval.digest !== digest) {
      throw new IntegrationError('The content changed after it was approved. Ask for approval of the new content.', 'INTEGRATION_NOT_ALLOWED')
    }
    let approver: Principal | undefined
    if (request.approval !== undefined) {
      const by = request.approval.by?.trim() ?? ''
      if (by === '') {
        throw localizedIntegrationError('error.approvalRequired', 'INTEGRATION_NOT_ALLOWED', {}, { operation: operation.id })
      }
      approver = principalOf(this.deps.directory, { kind: 'human', id: by, spaceId: row.spaceId })
      if (approver === undefined || !mayUse(row, approver)) {
        throw localizedIntegrationError('error.approverNotAllowed', 'INTEGRATION_NOT_ALLOWED', {}, { label: row.label })
      }
    } else if (rule === 'ask') {
      throw localizedIntegrationError('error.approvalRequired', 'INTEGRATION_NOT_ALLOWED', {}, { operation: operation.id })
    }
    if (row.status === 'signed-out') {
      throw new IntegrationError(`${row.label} is signed out. Sign in again on the app page under Plugins.`, 'INTEGRATION_FAILED', { problem: 'signed-out' })
    }
    const { input } = this.parse(app, request.operation, request.input)
    const signal = this.bounded(row.id, request.signal)
    if (operation.effect === 'read') {
      const context = await this.context(row, signal)
      try {
        if (limited) await checkPlace(app, operation, context, input, this.stored(row.id).scope)
        const answer = await operation.run(context, input)
        this.lastUsed.set(row.id, this.now())
        await this.settle(row.id, undefined)
        const result = limited ? filterScope(app, operation, input, answer, this.stored(row.id).scope) : answer
        return scrubResult(result, await this.secrets(row.id, app, method))
      } catch (error: unknown) {
        throw await this.callFailure(row, app, method, error, signal)
      }
    }
    return this.change(request, prepared, row, app, method, input, signal, limited, approver?.member)
  }

  /** @inheritdoc */
  async open(actor: WorkspaceActor, id: ConnectionId, signal: AbortSignal, use: OpenUse = {}): Promise<AppContext> {
    this.assertOpen()
    const row = this.usableRow(actor, id, use.sessionId)
    this.usableApp(row)
    if (actor.kind === 'agent' || use.sessionId !== undefined) {
      this.assertChosen(row, actor, use.sessionId)
      // The context itself does not limit requests, so the caller must name the chosen parts it stays inside.
      const { scope } = row
      if (scope !== undefined && (use.within === undefined || !use.within.every(part => scope.includes(part)))) {
        throw new IntegrationError(`Agents may use only chosen parts of ${row.label}. Use its operations through connector_call.`, 'INTEGRATION_NOT_ALLOWED')
      }
    }
    if (row.status === 'signed-out') {
      throw new IntegrationError(`${row.label} is signed out. Sign in again on the app page under Plugins.`, 'INTEGRATION_FAILED', { problem: 'signed-out' })
    }
    return this.context(row, this.bounded(id, signal))
  }

  /**
   * @param actor - viewer.
   * @param filter - connection and page size.
   * @param sessionId - Session the caller works in.
   * @returns calls that changed something, newest first.
   */
  receipts(
    actor: WorkspaceActor, filter: { readonly connection?: ConnectionId; readonly limit: number }, sessionId?: string,
  ): readonly ReceiptView[] {
    const principal = principalOf(this.deps.directory, actor, sessionId)
    if (principal === undefined) return []
    const limit = Math.min(MAX_RECEIPTS_PER_READ, Math.max(0, Math.trunc(filter.limit) || 0))
    return this.deps.store.receipts.all()
      .filter(row => (filter.connection === undefined || row.connection === filter.connection)
        && mayReadReceipt(row, this.deps.store.connections.get(row.connection), principal))
      .toSorted((a, b) => b.at - a.at)
      .slice(0, limit)
      .map(row => this.receiptView(row))
  }

  /**
   * The address a server sends its deliveries to, with a secret when one is created.
   * @param actor - a member who may edit the connection.
   * @param id - connection.
   * @param renew - replace an existing secret.
   * @returns the address, and the secret only when this call created it.
   */
  async webhook(actor: WorkspaceActor, id: ConnectionId, renew: boolean): Promise<WebhookView> {
    this.assertOpen()
    const row = this.editable(actor, id)
    if (this.definitions.get(row.app)?.events?.webhook === undefined) {
      throw new IntegrationError('This app cannot send deliveries; Orsus asks it for changes instead', 'INTEGRATION_INVALID_INPUT')
    }
    let url: string
    try {
      url = this.deps.deliveryUrl(id)
    } catch (error: unknown) {
      this.deps.report('integrations: there is no web address for deliveries', error)
      throw new IntegrationError('This Orsus has no web address, so no server can send it deliveries', 'INTEGRATION_FAILED')
    }
    return this.exclusive(id, async () => {
      const currentRow = this.stored(id)
      let created: string | undefined
      if (!this.inActiveScope(currentRow)) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
      const activeScope = this.vaultScope()
      const expectedScope = currentRow.principalScope ?? activeScope
      await this.deps.vault.modify(id, (current) => {
        if (current === undefined) {
          throw new IntegrationError('No sign-in is stored for this connection in this account. Sign in again first.', 'INTEGRATION_FAILED', { problem: 'signed-out' })
        }
        if (!renew && current.webhookSecret !== undefined) return current
        created = randomBytes(32).toString('base64url')
        return { ...current, webhookSecret: created }
      }, expectedScope)
      const adopted = this.adoptedRow(currentRow, activeScope, actor.id)
      if (adopted !== currentRow) await this.save(adopted)
      return { url, ...created === undefined ? {} : { secret: created } }
    })
  }

  /**
   * Run a read operation for a member's own page. Scope and window choices limit agents, not this.
   * @param actor - the member.
   * @param id - connection.
   * @param operation - read operation.
   * @param input - input.
   * @param signal - cancels the request.
   * @returns the result.
   */
  async read(actor: WorkspaceActor, id: ConnectionId, operation: string, input: JsonValue, signal: AbortSignal): Promise<ReadView> {
    this.person(actor)
    const prepared = this.prepare({ actor, connection: id, operation, input })
    if (prepared.operation.effect !== 'read') {
      throw new IntegrationError(`"${operation}" changes something; a page runs it only after it showed what will change`, 'INTEGRATION_INVALID_INPUT')
    }
    if (prepared.operation.requireApproval === true && prepared.rule !== 'block') {
      throw localizedIntegrationError('error.approvalRequired', 'INTEGRATION_NOT_ALLOWED', {}, { operation })
    }
    return this.pageResult(await this.call({
      actor, connection: id, operation, input, signal, approval: { digest: prepared.digest, by: actor.id },
    }))
  }

  /**
   * Run a change a member made on a page, after the page showed it.
   * @param actor - the member.
   * @param id - connection.
   * @param operation - operation.
   * @param input - input.
   * @param digest - digest the page got from {@link prepare}.
   * @param signal - cancels the request.
   * @returns the result; the receipt names the member.
   */
  async run(
    actor: WorkspaceActor, id: ConnectionId, operation: string, input: JsonValue, digest: string, signal: AbortSignal,
  ): Promise<ReadView> {
    this.person(actor)
    return this.pageResult(await this.call({
      actor, connection: id, operation, input, signal, approval: { digest, by: actor.id },
    }))
  }

  /**
   * Resolve the effective connection selection for a Session window by narrowing ancestor Session and agent choices.
   * @param actor - caller of a window.
   * @param sessionId - Session of the window.
   * @returns the choice that applies to it, or `undefined` without one.
   */
  windowChoice(actor: WorkspaceActor, sessionId: string): readonly ConnectionId[] | undefined {
    return this.chosen(actor, sessionId)
  }

  /** @inheritdoc */
  selection(target: SelectionTarget): readonly ConnectionId[] | undefined {
    if (target.kind === 'agent') return this.ownSelection(target)
    return this.narrowLineage(this.sessionLineage(target.id), undefined)
  }

  /**
   * Read a window's choice for a member who may steer it.
   * @param actor - the member.
   * @param target - Session or agent.
   * @returns the chosen connections the member may use, or `null` without a choice.
   */
  selectionFor(actor: WorkspaceActor, target: SelectionTarget): readonly ConnectionId[] | null {
    this.assertSteers(actor, target)
    const chosen = this.selection(target)
    if (chosen === undefined) return null
    const usable = new Set(this.connections(actor).map(row => row.id))
    return chosen.filter(id => usable.has(id))
  }

  /** @inheritdoc */
  async select(actor: WorkspaceActor, target: SelectionTarget, connections: readonly ConnectionId[] | null): Promise<void> {
    this.assertOpen()
    this.assertSteers(actor, target)
    const id = `${target.kind}/${target.id}`
    if (connections === null) {
      await this.deps.store.selections.drop([id])
      this.directoryChanged()
      return
    }
    const usable = new Set(this.connections(actor).map(row => row.id))
    if (connections.some(item => !usable.has(item))) throw unknownConnection()
    await this.deps.store.selections.put({ id, connections: [...new Set(connections)], by: actor.id, at: this.now() })
    this.directoryChanged()
  }

  /** @inheritdoc */
  onEvent(listener: (event: IntegrationEvent) => Promise<void>): () => void {
    return this.events().onEvent(listener)
  }

  /** @inheritdoc */
  watch(id: ConnectionId): () => void {
    const release = this.events().watch(id)
    return () => { release() }
  }

  /**
   * Open a context for a connection without an actor, for work of the connection itself.
   * @param row - connection.
   * @param signal - ends the context.
   * @param pending - values that are being checked and are not stored yet.
   * @returns the context.
   */
  async context(row: ConnectionRow, signal: AbortSignal, pending?: AuthValues): Promise<AppContext> {
    const { app, method } = this.usableApp(row)
    const values = pending === undefined ? () => this.storedValues(row, app, method) : () => Promise.resolve(pending)
    const loaded = await values()
    const { limits } = this.deps
    const refuse = (): never => {
      throw new IntegrationError(`${app.name} opens its own connection and has no web address for requests`, 'INTEGRATION_APP_INVALID')
    }
    const http: AppHttp = app.server.kind === 'fields'
      ? { send: refuse, json: refuse, list: refuse }
      : createAppHttp({
        baseUrl: row.baseUrl,
        method,
        values,
        signal,
        timeoutMs: limits.requestTimeoutMs,
        maxBytes: limits.maxBodyBytes,
        maxRetries: limits.maxRetries,
        maxWaitMs: limits.maxWaitMs,
        sleep: this.deps.sleep,
        ...this.deps.fetch === undefined ? {} : { fetch: this.deps.fetch },
      })
    return {
      connection: { id: row.id, baseUrl: row.baseUrl, account: row.account },
      http,
      signal,
      maxItems: limits.maxItems,
      secret: (key) => {
        const value = loaded[key]
        return value === undefined || value === '' ? undefined : value
      },
    }
  }

  /**
   * Record the outcome of work on a connection.
   * @param id - connection; a removed one is ignored.
   * @param problem - why it failed, or `undefined` for success.
   * @returns resolution once the state is stored.
   */
  async settle(id: ConnectionId, problem: IntegrationProblem | undefined): Promise<void> {
    await this.exclusive(id, async () => {
      const row = this.deps.store.connections.get(id)
      if (row === undefined || this.removing.has(id) || !this.inActiveScope(row)) return
      // A refused or missing object says nothing about the sign-in of the connection.
      if (problem === 'rate-limited' || problem === 'bad-answer') return
      const reached = problem === undefined || problem === 'forbidden' || problem === 'not-found' || problem === 'rejected'
      const status = reached ? 'ready' : problem === 'signed-out' ? 'signed-out' : 'unreachable'
      const stale = this.now() - (row.checkedAt ?? 0) >= CHECKED_EVERY_MS
      const base = problem === undefined ? this.adoptedRow(row, this.vaultScope()) : row
      const adoptedChanged = base !== row
      if (!adoptedChanged && row.status === status && row.problem === (reached ? undefined : problem)
        && !(problem === undefined && stale)) return
      const { problem: _previous, ...kept } = base
      await this.save({
        ...kept,
        status,
        ...reached ? {} : { problem },
        ...problem === undefined ? { checkedAt: this.now() } : {},
      }, row.status !== status || adoptedChanged)
    })
  }

  private ownSelection(target: SelectionTarget): readonly ConnectionId[] | undefined {
    return this.deps.store.selections.get(`${target.kind}/${target.id}`)?.connections
  }

  private sessionLineage(sessionId: string): readonly string[] {
    const chain: string[] = []
    const seen = new Set<string>()
    let current: string | undefined = sessionId
    while (current !== undefined && chain.length < MAX_SESSION_DEPTH && !seen.has(current)) {
      seen.add(current)
      chain.push(current)
      current = this.deps.directory.parentSession?.(current)
    }
    return chain
  }

  private narrowLineage(
    chain: readonly string[], initial: readonly ConnectionId[] | undefined,
  ): readonly ConnectionId[] | undefined {
    let effective = initial
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      const id = chain[index]
      if (id === undefined) continue
      const own = this.ownSelection({ kind: 'session', id })
      if (own === undefined) continue
      if (effective === undefined) {
        effective = own
      } else {
        const allowed = new Set(effective)
        effective = own.filter(item => allowed.has(item))
      }
    }
    return effective
  }

  /** The window choice that applies to an agent's Session (inheriting and narrowing ancestors), else to the resident agent. */
  private chosen(actor: WorkspaceActor, sessionId?: string): readonly ConnectionId[] | undefined {
    if (sessionId === undefined) {
      return actor.kind === 'agent' ? this.ownSelection({ kind: 'agent', id: actor.id }) : undefined
    }
    const chain = this.sessionLineage(sessionId)
    const rootId = chain.at(-1)
    const rootOwn = rootId === undefined ? undefined : this.ownSelection({ kind: 'session', id: rootId })
    const rootEffective = rootOwn ?? (actor.kind === 'agent' ? this.ownSelection({ kind: 'agent', id: actor.id }) : undefined)
    return this.narrowLineage(chain.slice(0, -1), rootEffective)
  }

  private assertChosen(row: ConnectionRow, actor: WorkspaceActor, sessionId?: string): void {
    const chosen = this.chosen(actor, sessionId)
    if (chosen !== undefined && !chosen.includes(row.id)) {
      throw new IntegrationError(`${row.label} is not chosen for this window. A member can choose it in the "Customize" panel of the window.`, 'INTEGRATION_NOT_ALLOWED')
    }
  }

  private assertSteers(actor: WorkspaceActor, target: SelectionTarget): void {
    if (target.id === '') {
      throw new IntegrationError('Name a Session or an agent', 'INTEGRATION_INVALID_INPUT')
    }
    if (!maySteer(this.deps.directory, actor, target)) {
      throw new IntegrationError('Only a member who may steer this Session or agent chooses its apps', 'INTEGRATION_NOT_ALLOWED')
    }
  }

  private parts(row: ConnectionRow, parts: readonly string[]): string[] {
    if (this.definitions.get(row.app)?.presentation?.scope === undefined) {
      throw new IntegrationError('This app has no parts to choose from', 'INTEGRATION_INVALID_INPUT')
    }
    if (!Array.isArray(parts) || parts.length > MAX_SCOPE_PARTS || parts.some(part => typeof part !== 'string' || part === '' || part.length > MAX_KEY_CHARS)) {
      throw new IntegrationError(`Choose at most ${MAX_SCOPE_PARTS} parts by their names`, 'INTEGRATION_INVALID_INPUT')
    }
    return [...new Set(parts as readonly string[])]
  }

  private pageResult(outcome: CallOutcome): ReadView {
    return {
      data: outcome.data,
      ...outcome.url === undefined ? {} : { url: outcome.url },
      more: outcome.more === true,
      at: this.now(),
    }
  }

  private events(): EventHubControl {
    if (this.hub === undefined) throw new IntegrationError('Connected apps are not running', 'INTEGRATION_CLOSED')
    return this.hub
  }

  private now(): number {
    return this.deps.clock.now().getTime()
  }

  private assertOpen(): void {
    if (this.closing.signal.aborted) throw new IntegrationError('Connected apps are shutting down', 'INTEGRATION_CLOSED')
  }

  private exclusive<T>(id: ConnectionId, work: () => Promise<T>): Promise<T> {
    const next = (this.lanes.get(id) ?? Promise.resolve()).then(work, work)
    const settled = next.then(() => undefined, () => undefined)
    this.lanes.set(id, settled)
    void settled.then(() => { if (this.lanes.get(id) === settled) this.lanes.delete(id) })
    return next
  }

  /** The signal of one call: the caller's, the connection's removal, and the service's end. */
  private bounded(id: ConnectionId, signal: AbortSignal): AbortSignal {
    let controller = this.aborts.get(id)
    if (controller === undefined || controller.signal.aborted) {
      controller = new AbortController()
      this.aborts.set(id, controller)
    }
    return AbortSignal.any([signal, controller.signal, this.closing.signal])
  }

  private emit(row: ConnectionRow, op: 'put' | 'drop'): void {
    this.directoryChanged()
    for (const listener of this.listeners) {
      try {
        listener({ id: row.id, spaceId: row.spaceId, op })
      } catch (error: unknown) {
        this.deps.report('integrations: a connection listener failed', error)
      }
    }
  }

  private async save(row: ConnectionRow, announce = true): Promise<void> {
    await this.deps.store.connections.put(row)
    if (announce) this.emit(row, 'put')
  }

  private appsChanged(): void {
    this.directoryChanged()
    this.hub?.refresh()
  }

  private applyWatch(row: ConnectionRow): void {
    if (this.hub === undefined) return
    const held = this.watches.get(row.id)
    if (row.watch && held === undefined) this.watches.set(row.id, this.hub.watch(row.id))
    if (!row.watch && held !== undefined) {
      held()
      this.watches.delete(row.id)
    }
  }

  private view(row: ConnectionRow, actor: WorkspaceActor): ConnectionView {
    // One projection for discovery, the settings page and execution, including connections from earlier app versions.
    const rules = new Map(Object.entries(row.rules))
    for (const operation of this.definitions.get(row.app)?.operations ?? []) {
      if (operation.requireApproval === true && rules.get(operation.id) !== 'block') rules.set(operation.id, 'ask')
    }
    let latestReceiptAt = 0
    for (const receipt of this.deps.store.receipts.all()) {
      if (receipt.connection === row.id && receipt.at > latestReceiptAt) latestReceiptAt = receipt.at
    }
    const lastUsedAt = Math.max(this.lastUsed.get(row.id) ?? 0, latestReceiptAt)
    return {
      id: row.id,
      app: brandString<ConnectionView['app']>(row.app),
      label: row.label,
      account: row.account,
      baseUrl: row.baseUrl,
      spaceId: row.spaceId,
      ownerId: row.ownerId,
      access: row.access,
      method: row.method,
      status: row.status,
      ...row.problem === undefined ? {} : { problem: row.problem },
      ...row.checkedAt === undefined ? {} : { checkedAt: row.checkedAt },
      ...lastUsedAt > 0 ? { lastUsedAt } : {},
      ...row.version === undefined ? {} : { version: row.version },
      rules: Object.fromEntries(rules),
      ...row.scope === undefined ? {} : { scope: row.scope },
      watching: row.watch || this.hub?.watched(row.id) === true,
      editable: mayEdit(this.deps.directory, row, actor),
      createdAt: row.createdAt,
    }
  }

  private receiptView(row: ReceiptRow): ReceiptView {
    const { spaceId: _space, ownerId: _owner, access: _access, digest: _digest, id, ...view } = row
    // The stored id is `<connection>/<key>`; callers know the key.
    return { ...view, id: id.slice(row.connection.length + 1) }
  }

  private member(actor: WorkspaceActor, sessionId?: string): Principal {
    const principal = principalOf(this.deps.directory, actor, sessionId)
    if (principal === undefined) {
      throw new IntegrationError(
        actor.kind === 'human'
          ? 'Only members of the Space can use connected apps; guests cannot'
          : 'Orsus cannot tell which member this agent works for, so no connected account is offered',
        'INTEGRATION_NOT_ALLOWED',
      )
    }
    return principal
  }

  private person(actor: WorkspaceActor): Principal {
    if (actor.kind !== 'human') {
      throw new IntegrationError('Only a member connects accounts. Ask a member to connect it on the page "Plugins".', 'INTEGRATION_NOT_ALLOWED')
    }
    return this.member(actor)
  }

  private vaultScope(): string | null {
    return this.deps.vault.scope?.() ?? null
  }

  private requireWritableScope(): string | null {
    const scope = this.vaultScope()
    if (scope === 'signed-out') throw localizedIntegrationError('error.signInRequired', 'INTEGRATION_NOT_ALLOWED')
    return scope
  }

  private inActiveScope(row: ConnectionRow): boolean {
    return inActivePrincipalScope(row, this.vaultScope(), this.deps.directory)
  }

  private isConnectionOwner(row: ConnectionRow, actorId: string): boolean {
    if (row.ownerId === actorId) return true
    return isLocalOwnerForSpace(row.ownerId, row.spaceId) && ownerOf(this.deps.directory, row.spaceId) === actorId
  }

  private signedInOwnerForAdoption(spaceId: string, actingOwnerId?: string): string | undefined {
    const people = this.deps.directory.people(spaceId)
    const activeAccount = this.deps.directory.activeAccount?.()
    if (activeAccount !== undefined && !isLocalOwnerForSpace(activeAccount, spaceId)
      && people.some(person => person.id === activeAccount && person.role !== 'guest')) {
      return activeAccount
    }
    if (actingOwnerId !== undefined && !isLocalOwnerForSpace(actingOwnerId, spaceId)
      && people.some(person => person.id === actingOwnerId && person.role === 'owner')) {
      return actingOwnerId
    }
    const resolvedOwner = ownerOf(this.deps.directory, spaceId)
    return resolvedOwner !== undefined && !isLocalOwnerForSpace(resolvedOwner, spaceId) ? resolvedOwner : undefined
  }

  private adoptedRow(row: ConnectionRow, scope: string | null, actingOwnerId?: string): ConnectionRow {
    if (scope === null || scope === 'signed-out') return row
    const needsScope = row.principalScope === undefined
    const rehomedOwner = isLocalOwnerForSpace(row.ownerId, row.spaceId)
      ? this.signedInOwnerForAdoption(row.spaceId, actingOwnerId)
      : undefined
    if (!needsScope && rehomedOwner === undefined) return row
    return {
      ...row,
      ...(needsScope ? { principalScope: scope } : {}),
      ...(rehomedOwner !== undefined ? { ownerId: rehomedOwner } : {}),
    }
  }

  private ownFlow(actor: WorkspaceActor, flow: string): void {
    this.person(actor)
    if (this.flows.get(flow)?.actorId !== actor.id) {
      throw new IntegrationError('No sign-in of yours has this id. Start it again.', 'INTEGRATION_UNKNOWN')
    }
  }

  private stored(id: ConnectionId): ConnectionRow {
    const row = this.deps.store.connections.get(id)
    if (row === undefined || this.removing.has(id)) throw unknownConnection()
    return row
  }

  private usableRow(actor: WorkspaceActor, id: ConnectionId, sessionId?: string): ConnectionRow {
    if (this.vaultScope() === 'signed-out') throw localizedIntegrationError('error.signInRequired', 'INTEGRATION_NOT_ALLOWED')
    const principal = this.member(actor, sessionId)
    const row = this.stored(id)
    if (!this.inActiveScope(row) || !mayUse(row, principal)) throw unknownConnection()
    return row
  }

  private editable(actor: WorkspaceActor, id: ConnectionId): ConnectionRow {
    if (this.vaultScope() === 'signed-out') throw localizedIntegrationError('error.signInRequired', 'INTEGRATION_NOT_ALLOWED')
    const principal = this.person(actor)
    const row = this.stored(id)
    if (!this.inActiveScope(row)) throw unknownConnection()
    if (mayEdit(this.deps.directory, row, actor)) return row
    if (!mayUse(row, principal)) throw unknownConnection()
    throw new IntegrationError('Only the person who connected this account or a Space manager can change it', 'INTEGRATION_NOT_ALLOWED')
  }

  private assertAffordable(app: AppDefinition): void {
    if (app.cost === 'metered' && this.deps.settings.read().freeOnly) {
      throw new IntegrationError(`${app.name} can produce a bill, and "Free apps only" is on. Turn it off in the settings of Apps to use it.`, 'INTEGRATION_PAID_REFUSED')
    }
  }

  private usableApp(row: ConnectionRow): { readonly app: AppDefinition; readonly method: AuthMethod } {
    const app = this.definitions.get(row.app)
    const method = app?.auth.find(item => item.id === row.method)
    if (app === undefined || method === undefined) {
      throw new IntegrationError(`The app "${row.app}" is not installed, so ${row.label} offers nothing`, 'INTEGRATION_UNKNOWN')
    }
    this.assertAffordable(app)
    return { app, method }
  }

  private parse(app: AppDefinition, id: string, raw: JsonValue): { readonly operation: OperationDefinition; readonly input: unknown } {
    const operation = app.operations.find(item => item.id === id)
    if (operation === undefined) {
      throw new IntegrationError(`${app.name} has no operation "${id}". Look it up with connector_find.`, 'INTEGRATION_UNKNOWN')
    }
    const parsed = operation.input.safeParse(raw)
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')
      throw new IntegrationError(`The input of "${id}" is not valid: ${issues}`, 'INTEGRATION_INVALID_INPUT')
    }
    return { operation, input: parsed.data }
  }

  private label(value: string): string {
    const label = value.replace(/\p{Cc}+/gu, ' ').trim()
    if (label === '' || label.length > MAX_LABEL_CHARS) {
      throw new IntegrationError(`The name needs 1 to ${MAX_LABEL_CHARS} characters`, 'INTEGRATION_INVALID_INPUT')
    }
    return label
  }

  private rules(row: ConnectionRow, change: Readonly<Record<string, OperationRule | null>>): Record<string, OperationRule> {
    const app = this.definitions.get(row.app)
    const rules = new Map(Object.entries(row.rules))
    for (const [id, rule] of Object.entries(change)) {
      const operation = app?.operations.find(item => item.id === id)
      if (rule === null) {
        rules.delete(id)
        continue
      }
      if (operation === undefined) throw new IntegrationError(`There is no operation "${id}" to set a rule for`, 'INTEGRATION_INVALID_INPUT')
      if (operation.requireApproval === true && rule === 'allow') {
        throw localizedIntegrationError('error.approvalRequired', 'INTEGRATION_NOT_ALLOWED', {}, { operation: id })
      }
      if (rule === (operation.effect === 'read' ? 'allow' : 'ask')) rules.delete(id)
      else rules.set(id, rule)
    }
    return Object.fromEntries(rules)
  }

  /** Check everything of a sign-in that needs no server. */
  private plan(input: ConnectInput): Plan {
    const app = this.definitions.get(input.app)
    if (app === undefined) throw new IntegrationError(`No app "${input.app}" is installed`, 'INTEGRATION_UNKNOWN')
    this.assertAffordable(app)
    const method = app.auth.find(item => item.id === input.method)
    if (method === undefined) throw new IntegrationError(`${app.name} has no sign-in method "${input.method}"`, 'INTEGRATION_INVALID_INPUT')
    // Only the fields of the method are kept, so a form cannot set values such as an access token.
    const values: Record<string, string> = {}
    for (const field of method.fields) {
      const value = input.values[field.key]
      if (value !== undefined) values[field.key] = field.kind === 'text' ? value.trim() : value
    }
    const missing = missingFields(method, values)
    if (missing.length > 0) {
      throw new IntegrationError(`Fill in: ${missing.map(field => field.label.en).join(', ')}`, 'INTEGRATION_INVALID_INPUT')
    }
    const baseUrl = this.address(app, input.baseUrl, values)
    const host = URL.canParse(baseUrl) ? new URL(baseUrl).host : ''
    const given = input.label?.trim() ?? ''
    const label = this.label(given !== '' ? given : (host !== '' ? host : baseUrl !== '' ? baseUrl : app.name).slice(0, MAX_LABEL_CHARS))
    return { app, method, baseUrl, values, label, access: input.access }
  }

  private address(app: AppDefinition, typed: string | undefined, values: AuthValues): string {
    const given = typed?.trim() ?? ''
    const { server } = app
    if (server.kind === 'fields') return server.address(values)
    if (server.kind === 'fixed') return normalizeServer(server.editable === true && given !== '' ? given : server.url)
    const address = given !== '' ? given : server.defaultUrl ?? ''
    if (address === '') throw new IntegrationError(`Enter the address of your ${app.name} server`, 'INTEGRATION_INVALID_INPUT')
    return normalizeServer(address)
  }

  /** Check a sign-in against the server, then store the account. Nothing is stored when the check fails or is cancelled. */
  private async establish(
    actor: WorkspaceActor, plan: Plan, record: VaultRecord, signal: AbortSignal, expectedScope: string | null,
  ): Promise<ConnectionView> {
    signal.throwIfAborted()
    if (this.vaultScope() !== expectedScope) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
    const principal = this.person(actor)
    const { app, method } = plan
    const secretValues: AuthValues = {
      ...record.values,
      ...record.tokens === undefined ? {} : { accessToken: record.tokens.accessToken, refreshToken: record.tokens.refreshToken ?? '' },
    }
    const secrets = secretsOf(method, secretValues)
    const values: AuthValues = record.tokens === undefined ? record.values : { ...record.values, accessToken: record.tokens.accessToken }
    const id = brandString<ConnectionId>(`c-${randomUUID()}`)
    const pending: ConnectionRow = {
      id,
      app: app.id,
      label: plan.label,
      account: '',
      baseUrl: plan.baseUrl,
      spaceId: principal.spaceId,
      ownerId: principal.member,
      access: plan.access,
      method: method.id,
      status: 'ready',
      rules: {},
      watch: false,
      createdAt: this.now(),
      ...expectedScope === null ? {} : { principalScope: expectedScope },
    }
    let found: CheckResult
    try {
      const bound = AbortSignal.any([signal, this.closing.signal])
      found = await app.check(await this.context(pending, bound, values))
    } catch (error: unknown) {
      throw this.checkFailure(app, error, signal, secrets)
    }
    signal.throwIfAborted()
    this.assertOpen()
    if (this.vaultScope() !== expectedScope) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
    const account = scrubText(found.account, secrets)
    const checked = {
      account,
      status: 'ready' as const,
      checkedAt: this.now(),
      ...found.version === undefined ? {} : { version: scrubText(found.version, secrets) },
    }
    // A new sign-in of an account that is connected already in the same principal scope renews it and keeps its rules.
    const existing = record.tokens === undefined || found.renewal === 'separate' ? undefined : this.deps.store.connections.all().find(row =>
      row.app === app.id && row.method === method.id && row.baseUrl === plan.baseUrl && row.account === account
      && this.isConnectionOwner(row, principal.member) && row.spaceId === principal.spaceId
      && ((row.principalScope ?? null) === expectedScope || (row.principalScope === undefined && this.inActiveScope(row)))
      && !this.removing.has(row.id))
    if (existing !== undefined) {
      const renewed = await this.exclusive(existing.id, async () => {
        signal.throwIfAborted()
        if (this.vaultScope() !== expectedScope) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
        const current = this.stored(existing.id)
        await this.deps.vault.modify(existing.id, previous => ({
          ...record,
          ...previous?.webhookSecret === undefined ? {} : { webhookSecret: previous.webhookSecret },
        }), expectedScope)
        const { problem: _cleared, ...kept } = current
        const updated = this.adoptedRow({ ...kept, ...checked }, expectedScope, principal.member)
        await this.save(updated)
        return updated
      })
      return this.view(renewed, actor)
    }
    const row: ConnectionRow = { ...pending, ...checked, watch: method.watchOnConnect?.(plan.values) === true }
    signal.throwIfAborted()
    await this.deps.vault.modify(id, () => {
      signal.throwIfAborted()
      return record
    }, expectedScope)
    try {
      if (signal.aborted) {
        await this.deps.vault.remove(id)
        signal.throwIfAborted()
      }
      await this.save(row)
    } catch (error: unknown) {
      await this.deps.vault.remove(id)
      throw error
    }
    if (row.watch) this.applyWatch(row)
    return this.view(row, actor)
  }

  private checkFailure(app: AppDefinition, error: unknown, signal: AbortSignal, secrets: readonly string[]): IntegrationError {
    if (error instanceof IntegrationError) return sanitizeError(error, secrets)
    if (signal.aborted) return localizedIntegrationError('error.checkCancelled', 'INTEGRATION_CANCELLED')
    // The message of a foreign failure can quote sign-in values, so neither it nor the error object is passed on.
    this.deps.report(`integrations: the check of ${app.id} failed with ${error instanceof Error ? error.name : typeof error}`)
    return new IntegrationError(`${app.name} could not be checked. Check the address and the sign-in values.`, 'INTEGRATION_FAILED', { problem: 'bad-answer' })
  }

  private async mergedRecord(
    row: ConnectionRow, app: AppDefinition, method: AuthMethod, given: AuthValues,
  ): Promise<{ readonly record: VaultRecord; readonly baseUrl: string }> {
    if (method.kind === 'oauth2') {
      throw new IntegrationError('Sign in again with "Sign in" to replace this sign-in', 'INTEGRATION_INVALID_INPUT')
    }
    const current = await this.deps.vault.read(row.id)
    const values: Record<string, string> = { ...current?.values }
    let nonSecretChanged = false
    for (const field of method.fields) {
      const value = given[field.key]
      if (value !== undefined && value !== '') {
        const normalized = field.kind === 'text' ? value.trim() : value
        if (field.kind !== 'secret' && normalized !== (current?.values[field.key] ?? '')) {
          nonSecretChanged = true
        }
        values[field.key] = normalized
      }
    }
    const baseUrl = app.server.kind === 'fields' ? app.server.address(values) : row.baseUrl
    if ((app.server.kind === 'fields' && nonSecretChanged) || baseUrl !== row.baseUrl) {
      const unconfirmedSecrets = method.fields.filter(field =>
        field.kind === 'secret'
        && (field.required !== false || (current?.values[field.key] ?? '') !== '')
        && (given[field.key] ?? '').trim() === '')
      if (unconfirmedSecrets.length > 0) {
        throw localizedIntegrationError(
          'error.fillInFields',
          'INTEGRATION_INVALID_INPUT',
          {},
          { fields: unconfirmedSecrets.map(field => field.label.en).join(', ') },
        )
      }
    }
    const missing = missingFields(method, values)
    if (missing.length > 0) {
      throw localizedIntegrationError(
        'error.fillInFields',
        'INTEGRATION_INVALID_INPUT',
        {},
        { fields: missing.map(field => field.label.en).join(', ') },
      )
    }
    return { record: { ...current, values }, baseUrl }
  }

  private async storedValues(row: ConnectionRow, app: AppDefinition, method: AuthMethod): Promise<AuthValues> {
    if (!this.inActiveScope(row)) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
    const record = await this.deps.vault.read(row.id)
    if (!this.inActiveScope(row)) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
    if (record === undefined) {
      throw new IntegrationError(`No sign-in is stored for ${row.label} in this account. Sign in again on the app page under Plugins.`, 'INTEGRATION_FAILED', { problem: 'signed-out' })
    }
    return method.kind === 'oauth2' ? this.deps.signIn.fresh(row, app, method) : record.values
  }

  private async secrets(id: ConnectionId, app: AppDefinition, method: AuthMethod): Promise<readonly string[]> {
    const record = await this.deps.vault.read(id)
    return recordSecrets(app, method.id, record)
  }

  private async revoke(row: ConnectionRow): Promise<void> {
    const app = this.definitions.get(row.app)
    const method = app?.auth.find(item => item.id === row.method)
    if (app === undefined || method === undefined) return
    try {
      const record = await this.deps.vault.read(row.id)
      if (record !== undefined) await this.deps.signIn.revoke(row, app, method, record)
    } catch (error: unknown) {
      this.deps.report(`integrations: the sign-in of ${row.id} could not be withdrawn at the server`, error)
    }
  }

  /** Turn a failed operation into a typed failure and record what it says about the connection. */
  private async callFailure(
    row: ConnectionRow, app: AppDefinition, method: AuthMethod, error: unknown, signal: AbortSignal,
  ): Promise<IntegrationError> {
    if (error instanceof IntegrationError) {
      if (error.problem !== undefined && error.code !== 'INTEGRATION_NOT_ALLOWED') await this.settle(row.id, error.problem)
      const secrets = await this.secrets(row.id, app, method)
      return sanitizeError(error, secrets)
    }
    if (signal.aborted) return localizedIntegrationError('error.cancelled', 'INTEGRATION_CANCELLED')
    this.deps.report(`integrations: an operation of ${app.id} failed with ${error instanceof Error ? error.name : typeof error}`)
    return new IntegrationError(`${app.name} could not finish the operation`, 'INTEGRATION_FAILED', { problem: 'bad-answer' })
  }

  /** Run a call that changes something: receipt first, one attempt, outcome after. */
  private async change(
    request: CallRequest, prepared: PreparedCall, row: ConnectionRow, app: AppDefinition, method: AuthMethod,
    input: unknown, signal: AbortSignal, limited: boolean, approvedBy?: string,
  ): Promise<CallOutcome> {
    const { operation, digest } = prepared
    const key = request.idempotencyKey ?? randomUUID()
    if (key === '' || key.length > MAX_KEY_CHARS || /\p{Cc}/u.test(key)) {
      throw new IntegrationError(`An idempotency key has 1 to ${MAX_KEY_CHARS} printable characters`, 'INTEGRATION_INVALID_INPUT')
    }
    const id = `${row.id}/${key}`
    const earlier = this.deps.store.receipts.get(id)
    if (earlier !== undefined) return this.repeated(earlier, digest)
    // A missing sign-in fails here, before a receipt says that something was sent.
    const context = await this.context(row, signal)
    if (limited) {
      try {
        await checkPlace(app, operation, context, input, this.stored(row.id).scope)
      } catch (error: unknown) {
        throw await this.callFailure(row, app, method, error, signal)
      }
    }
    const actor = request.actor
    const receipt: ReceiptRow = {
      id,
      connection: row.id,
      operation: operation.id,
      effect: operation.effect,
      preview: prepared.preview,
      status: 'running',
      by: request.automationId !== undefined
        ? { kind: 'automation', id: request.automationId }
        : actor.kind === 'agent'
          ? { kind: 'agent', id: actor.id }
          : request.sessionId !== undefined ? { kind: 'agent', id: request.sessionId } : { kind: 'member', id: actor.id },
      ...request.sessionId === undefined ? {} : { sessionId: request.sessionId },
      ...approvedBy === undefined ? {} : { approvedBy },
      at: this.now(),
      spaceId: row.spaceId,
      ownerId: row.ownerId,
      access: row.access,
      digest,
    }
    signal.throwIfAborted()
    if (!await this.deps.store.receipts.claim(receipt)) {
      const winner = this.deps.store.receipts.get(id)
      if (winner !== undefined) return this.repeated(winner, digest)
      throw new IntegrationError('This call is being made already', 'INTEGRATION_NOT_ALLOWED')
    }
    // A later step can fail after an earlier one changed something; the outcome is then not known.
    const sent = { changed: false }
    const http = context.http
    const noting = async <T>(request_: AppRequest, run: () => Promise<T>): Promise<T> => {
      const answer = await run()
      if (!REPEATABLE_METHODS.has(request_.method ?? 'GET')) sent.changed = true
      return answer
    }
    const tracked: AppContext = {
      ...context,
      http: {
        send: item => noting(item, () => http.send(item)),
        json: (schema, item) => noting(item, () => http.json(schema, item)),
        list: (read, item, style, limit) => http.list(read, item, style, limit),
      },
    }
    let result: OperationResult
    try {
      result = scrubResult(await operation.run(tracked, input), await this.secrets(row.id, app, method))
    } catch (error: unknown) {
      const unknown = sent.changed || !(error instanceof IntegrationError) || error.uncertain || error.code === 'INTEGRATION_BAD_ANSWER'
      await this.finish({ ...receipt, status: unknown ? 'unknown' : 'failed' })
      const failure = await this.callFailure(row, app, method, error, signal)
      if (!unknown) throw failure
      throw new IntegrationError(
        `${failure.message}. It is not known whether ${app.name} applied the change. Check there before you try again.`,
        failure.code,
        {
          uncertain: true,
          ...failure.problem === undefined ? {} : { problem: failure.problem },
          ...failure.status === undefined ? {} : { status: failure.status },
        },
      )
    }
    const done: ReceiptRow = { ...receipt, status: 'done', ...result.url === undefined ? {} : { url: result.url } }
    this.lastUsed.set(row.id, done.at)
    await this.finish(done)
    await this.settle(row.id, undefined)
    return { ...result, receipt: this.receiptView(done) }
  }

  /** Answer a key that was used: nothing is sent again. */
  private repeated(receipt: ReceiptRow, digest: string): CallOutcome {
    if (receipt.digest !== digest) {
      throw new IntegrationError('This idempotency key belongs to another call of this connection', 'INTEGRATION_NOT_ALLOWED')
    }
    if (receipt.status === 'done') {
      return {
        data: { repeated: true, status: 'done' },
        ...receipt.url === undefined ? {} : { url: receipt.url },
        receipt: this.receiptView(receipt),
      }
    }
    if (receipt.status === 'running') {
      throw new IntegrationError('This call is still running; it is not sent again', 'INTEGRATION_NOT_ALLOWED')
    }
    throw new IntegrationError(
      receipt.status === 'failed'
        ? 'This call failed already and is not sent again with the same key'
        : 'This call was sent and no answer arrived. It is not sent again; check the product first.',
      'INTEGRATION_FAILED',
      receipt.status === 'unknown' ? { uncertain: true } : {},
    )
  }

  private async privatizeReceipts(id: ConnectionId): Promise<void> {
    for (const receipt of this.deps.store.receipts.all()) {
      if (receipt.connection === id && receipt.access !== 'member') {
        await this.deps.store.receipts.put({ ...receipt, access: 'member' })
      }
    }
  }

  private async finish(receipt: ReceiptRow): Promise<void> {
    try {
      const storedAccess = this.deps.store.receipts.get(receipt.id)?.access
      const currentAccess = this.deps.store.connections.get(receipt.connection)?.access
      const access = receipt.access === 'member' || storedAccess === 'member' || currentAccess === 'member' ? 'member' : 'space'
      await this.deps.store.receipts.put(access === receipt.access ? receipt : { ...receipt, access })
      await this.prune()
    } catch (error: unknown) {
      // The stored row stays `running` and reads as `unknown` after a restart; the call itself already happened.
      this.deps.report(`integrations: the outcome of call ${receipt.id} could not be stored`, error)
    }
  }

  private async prune(): Promise<void> {
    const settled = this.deps.store.receipts.all().filter(row => row.status !== 'running').toSorted((a, b) => b.at - a.at)
    const horizon = this.now() - this.deps.settings.read().receiptDays * DAY_MS
    const old = settled.filter((row, index) => index >= this.deps.limits.receiptCount || row.at < horizon).map(row => row.id)
    if (old.length > 0) await this.deps.store.receipts.drop(old)
  }
}
