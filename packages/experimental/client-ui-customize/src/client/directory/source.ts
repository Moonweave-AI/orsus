/**
 * Directory data of the Plugins page over the `integrations` Remote: one snapshot with apps, catalogue, connections
 * and settings, and the commands that change connections. Sign-in values pass through and are never stored or logged.
 */

import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type {
  DirectoryView, IntegrationSettings, IntegrationsRemote, ReadView, SignInStart, SignInState, WebhookView,
} from '@moonweaveai/orsus-experimental-integrations'
import type {
  ConnectInput, ConnectionChange, ConnectionView, ReceiptView, SelectionTarget,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { LiveViewsRemote } from '../app-views/index.ts'
import { SharedDirectory, type DirectoryChanges } from './shared-directory.ts'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** The Remote namespace as the browser calls it: the abort signal is optional and failures are answers. */
export type IntegrationsClientRemote = DirectoryChanges & {
  readonly [K in Exclude<keyof IntegrationsRemote, 'changes'>]: IntegrationsRemote[K] extends (signal: AbortSignal) => Promise<infer R>
    ? (signal?: AbortSignal) => Promise<RemoteResult<R>>
    : IntegrationsRemote[K] extends (request: infer A, signal: AbortSignal) => Promise<infer R>
      ? (request: A, signal?: AbortSignal) => Promise<RemoteResult<R>>
      : never
}

/** A refused or failed command: the reason after `integrations/`, and the Host's safe message. */
export interface AppsFailure {
  readonly ok: false
  readonly reason: string
  readonly message: string
}

/** Answer of one command. */
export type AppsOutcome<T> = { readonly ok: true; readonly value: T } | AppsFailure

/** What the page knows about connected apps. `absent` means this product has no integrations service. */
export interface AppsModel {
  readonly status: 'absent' | 'loading' | 'ready' | 'error'
  /** Last successful answer; kept while a later read fails. */
  readonly data?: DirectoryView | undefined
  /** Why the last read failed. */
  readonly failure?: AppsFailure | undefined
}

/** Commands the Plugins pages run. */
export interface AppsCommands {
  /** Read the directory again. */
  reload(): Promise<void>
  /** Check a sign-in and store the account. */
  connect(input: ConnectInput): Promise<AppsOutcome<ConnectionView>>
  /** Check a connection again, with new values when given. */
  check(id: string, values?: Readonly<Record<string, string>>): Promise<AppsOutcome<ConnectionView>>
  /** Change name, access, rules, or watching. */
  update(id: string, change: ConnectionChange): Promise<AppsOutcome<ConnectionView>>
  /** Remove a connection and its secrets. */
  disconnect(id: string): Promise<AppsOutcome<null>>
  /** Start a sign-in on the server's own page. */
  signInBegin(input: ConnectInput): Promise<AppsOutcome<SignInStart>>
  /** Read the state of a started sign-in; a finished one is read into the directory. */
  signInState(flow: string): Promise<AppsOutcome<SignInState>>
  /** Give up a started sign-in. */
  signInCancel(flow: string): Promise<void>
  /** Calls that changed something through one connection, newest first. */
  receipts(connection: string): Promise<AppsOutcome<readonly ReceiptView[]>>
  /** Run a read operation for the member's own view, such as the choices of the scope. */
  read(id: string, operation: string, input: JsonValue): Promise<AppsOutcome<ReadView>>
  /** The calls the live views of an app page make; the same object for the life of the commands. */
  readonly live: LiveViewsRemote
  /** Delivery address; `renew` creates a secret that is returned once. */
  webhook(id: string, renew: boolean): Promise<AppsOutcome<WebhookView>>
  /** Change the settings of the Apps page. */
  settings(change: Partial<IntegrationSettings>): Promise<AppsOutcome<IntegrationSettings>>
  /** Read explicit connection selection for an agent or session when supported. */
  selection?(target: SelectionTarget): Promise<AppsOutcome<readonly string[] | null>>
  /** Store explicit connection selection for an agent or session when supported. */
  select?(target: SelectionTarget, connections: readonly string[] | null): Promise<AppsOutcome<null>>
}

/** Receipts shown on an app page. */
const RECEIPT_LIMIT = 20

const PREFIX = 'integrations/'

function failureOf(error: { readonly code?: string; readonly message?: string; readonly details?: unknown } | undefined): AppsFailure {
  const code = error?.code ?? ''
  // A server's refusal carries what it refused for, which says more than the code.
  const details = error?.details
  const problem = typeof details === 'object' && details !== null && 'problem' in details && typeof details.problem === 'string'
    ? details.problem
    : undefined
  return {
    ok: false,
    reason: problem ?? (code.startsWith(PREFIX) ? code.slice(PREFIX.length) : code),
    message: error?.message ?? '',
  }
}

/** Loads the directory and runs the commands over one Remote namespace. */
export class IntegrationsSource implements AppsCommands {
  private readonly store = createSnapshotStore<AppsModel>({ status: 'loading' })
  private readonly lifetime = new AbortController()
  private latest = 0

  /** Snapshot the pages follow. */
  readonly source: ObservableSnapshot<AppsModel> = this.store

  /** Live views get the Remote's own answers, which say whether a failed change may have been applied. */
  readonly live: LiveViewsRemote = {
    read: (request, signal) => this.remote.read(request, signal),
    prepare: (request, signal) => this.remote.prepare(request, signal),
    run: (request, signal) => this.remote.run(request, signal),
  }

  /**
   * @param remote - the mounted `integrations` namespace.
   * @param shared - the directory reads this source joins.
   */
  constructor(private readonly remote: IntegrationsClientRemote, private readonly shared = new SharedDirectory()) {}

  /** Stop: later answers change nothing. */
  dispose(): void {
    this.lifetime.abort()
  }

  /** Read the directory; only the newest read is kept. */
  async reload(): Promise<void> {
    const turn = ++this.latest
    // The read is shared, so disposing this source must not cancel it for the other readers.
    const answer = await this.settle(() => this.shared.read(() => this.remote.directory()))
    if (turn !== this.latest || this.lifetime.signal.aborted) return
    const { data } = this.store.getSnapshot()
    this.store.set(answer.ok
      ? { status: 'ready', data: answer.value }
      : { status: data === undefined ? 'error' : 'ready', data, failure: answer })
  }

  connect(input: ConnectInput): Promise<AppsOutcome<ConnectionView>> {
    return this.change(() => this.remote.connect(input, this.lifetime.signal))
  }

  check(id: string, values?: Readonly<Record<string, string>>): Promise<AppsOutcome<ConnectionView>> {
    return this.change(() => this.remote.check(values === undefined ? { id } : { id, values }, this.lifetime.signal))
  }

  update(id: string, change: ConnectionChange): Promise<AppsOutcome<ConnectionView>> {
    return this.change(() => this.remote.update({ id, change }, this.lifetime.signal))
  }

  disconnect(id: string): Promise<AppsOutcome<null>> {
    return this.change(() => this.remote.disconnect({ id }, this.lifetime.signal))
  }

  signInBegin(input: ConnectInput): Promise<AppsOutcome<SignInStart>> {
    return this.settle(() => this.remote.signInBegin(input, this.lifetime.signal))
  }

  async signInState(flow: string): Promise<AppsOutcome<SignInState>> {
    const answer = await this.settle(() => this.remote.signInState({ flow }, this.lifetime.signal))
    if (answer.ok && answer.value.status === 'connected') {
      this.shared.invalidate()
      await this.reload()
    }
    return answer
  }

  async signInCancel(flow: string): Promise<void> {
    await this.settle(() => this.remote.signInCancel({ flow }, this.lifetime.signal))
  }

  receipts(connection: string): Promise<AppsOutcome<readonly ReceiptView[]>> {
    return this.settle(() => this.remote.receipts({ connection, limit: RECEIPT_LIMIT }, this.lifetime.signal))
  }

  read(id: string, operation: string, input: JsonValue): Promise<AppsOutcome<ReadView>> {
    return this.settle(() => this.remote.read({ id, operation, input }, this.lifetime.signal))
  }

  webhook(id: string, renew: boolean): Promise<AppsOutcome<WebhookView>> {
    return this.settle(() => this.remote.webhook({ id, renew }, this.lifetime.signal))
  }

  settings(change: Partial<IntegrationSettings>): Promise<AppsOutcome<IntegrationSettings>> {
    return this.change(() => this.remote.settings(change, this.lifetime.signal))
  }

  selection(target: SelectionTarget): Promise<AppsOutcome<readonly string[] | null>> {
    return this.settle(() => this.remote.selection(target, this.lifetime.signal))
  }

  select(target: SelectionTarget, connections: readonly string[] | null): Promise<AppsOutcome<null>> {
    return this.change(() => this.remote.select({ target, connections }, this.lifetime.signal))
  }

  /** A change reads the directory again, also when it failed: the Host may have marked the connection. */
  private async change<T>(call: () => Promise<RemoteResult<T>>): Promise<AppsOutcome<T>> {
    const answer = await this.settle(call)
    this.shared.invalidate()
    await this.reload()
    return answer
  }

  private async settle<T>(call: () => Promise<RemoteResult<T>>): Promise<AppsOutcome<T>> {
    try {
      const result = await call()
      return result.ok ? { ok: true, value: result.value } : failureOf(result.error)
    } catch (error: unknown) {
      // The transport itself failed (closed connection, disposed client); the caller shows it like a Host answer.
      return { ok: false, reason: 'transport', message: error instanceof Error ? error.message : '' }
    }
  }
}
