/** Connectors state: configured MCP servers with their connection and sign-in facts, and the actions on them. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { McpOAuthStatusView, McpServerView, McpTestView } from '@moonweaveai/orsus-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { parseOAuthCallback } from './connectors-draft.ts'

/** One result line under a server row. */
export interface ConnectorNotice {
  readonly tone: 'ok' | 'error'
  /** Copy key of the line; the detail is appended verbatim when present. */
  readonly key: 'reconnected' | 'revoked' | 'revokedLocal' | 'signedInNotice' | 'authorized' | 'actionFailed' | 'callbackInvalid'
  readonly detail?: string
}

/** What is running against one server. */
export type ConnectorAction = 'reconnect' | 'signIn' | 'revoke' | 'remove'

/** Shared Connectors state. */
export interface ConnectorsState {
  /** `idle` until the tab first renders. */
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly error: string | null
  readonly servers: readonly McpServerView[]
  /** Sign-in facts of each OAuth server, by name. */
  readonly oauth: Readonly<Record<string, McpOAuthStatusView>>
  readonly busy: Readonly<Record<string, ConnectorAction>>
  readonly notices: Readonly<Record<string, ConnectorNotice>>
}

/** The outcome of starting a sign-in: nothing to do, the page to open, or a failure. */
export type SignInStart =
  | { readonly kind: 'authorized' }
  | { readonly kind: 'redirect'; readonly url: string }
  | { readonly kind: 'failed' }

/** The outcome of testing a draft; a failed connection is a result the dialog shows. */
export type DraftTest =
  | { readonly kind: 'tested'; readonly result: McpTestView }
  | { readonly kind: 'refused'; readonly message: string }

/** The outcome of adding a server. */
export type DraftAdd = { readonly kind: 'added' } | { readonly kind: 'refused'; readonly message: string }

const INITIAL: ConnectorsState = { status: 'idle', error: null, servers: [], oauth: {}, busy: {}, notices: {} }

/** What the tab receives through injection. */
export interface ConnectorsFace {
  readonly hooks: {
    /** Connectors state, bound as `useConnectors`. */
    readonly connectors: SnapshotStore<ConnectorsState>
  }
  /** Read the servers once the tab first renders. */
  readonly ensure: () => void
  /** Read the servers again. */
  readonly reload: () => void
  readonly reconnect: (server: string) => void
  /** Start a sign-in; the tab opens the returned address. */
  readonly beginSignIn: (server: string) => Promise<SignInStart>
  /** Finish a sign-in from the redirected address the person pasted. */
  readonly completeSignIn: (server: string, callback: string) => Promise<boolean>
  readonly revoke: (server: string) => void
  readonly remove: (server: string) => void
  readonly test: (config: Record<string, JsonValue>) => Promise<DraftTest>
  readonly add: (config: Record<string, JsonValue>) => Promise<DraftAdd>
  readonly dismissNotice: (server: string) => void
}

/** Owns Connectors reads and actions for one Client. */
export class ConnectorsController {
  /** Shared state published to the tab. */
  readonly store: SnapshotStore<ConnectorsState> = createSnapshotStore<ConnectorsState>(INITIAL)
  private read = 0

  /** @param ctx - the plugin context whose `remote.mcp` namespace answers. */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * Bind the tab to this controller.
   * @returns the tab's injected state source and actions.
   */
  face(): ConnectorsFace {
    return {
      hooks: { connectors: this.store },
      ensure: () => { if (this.state().status === 'idle') void this.load() },
      reload: () => { void this.load() },
      reconnect: (server) => { void this.act(server, 'reconnect', async () => {
        const result = await this.ctx.remote.mcp.reconnect(server)
        return result.ok ? { tone: 'ok', key: 'reconnected' } : failed(result.error.message)
      }) },
      beginSignIn: async (server) => {
        this.mark(server, 'signIn')
        const result = await this.ctx.remote.mcp.oauthBegin(server)
        this.mark(server, undefined)
        if (!result.ok) {
          this.notify(server, failed(result.error.message))
          return { kind: 'failed' }
        }
        if (result.value.status === 'authorized') {
          this.notify(server, { tone: 'ok', key: 'authorized' })
          void this.load()
          return { kind: 'authorized' }
        }
        return { kind: 'redirect', url: result.value.authorizationUrl }
      },
      completeSignIn: async (server, callback) => {
        const parsed = parseOAuthCallback(callback)
        if (parsed === undefined) {
          this.notify(server, { tone: 'error', key: 'callbackInvalid' })
          return false
        }
        this.mark(server, 'signIn')
        const result = await this.ctx.remote.mcp.oauthComplete(server, parsed.code, parsed.state, parsed.iss)
        this.mark(server, undefined)
        this.notify(server, result.ok ? { tone: 'ok', key: 'signedInNotice' } : failed(result.error.message))
        if (result.ok) void this.load()
        return result.ok
      },
      revoke: (server) => { void this.act(server, 'revoke', async () => {
        const result = await this.ctx.remote.mcp.oauthRevoke(server)
        if (!result.ok) return failed(result.error.message)
        void this.load()
        return result.value.revoked
          ? { tone: 'ok', key: 'revoked' }
          : { tone: 'ok', key: 'revokedLocal', ...result.value.reason === undefined ? {} : { detail: result.value.reason } }
      }) },
      remove: (server) => { void this.act(server, 'remove', async () => {
        const result = await this.ctx.remote.mcp.removeServer(server)
        if (!result.ok) return failed(result.error.message)
        void this.load()
        return undefined
      }) },
      test: async (config) => {
        const result = await this.ctx.remote.mcp.test(config)
        return result.ok ? { kind: 'tested', result: result.value } : { kind: 'refused', message: result.error.message }
      },
      add: async (config) => {
        const result = await this.ctx.remote.mcp.addServer(config)
        if (!result.ok) return { kind: 'refused', message: result.error.message }
        void this.load()
        return { kind: 'added' }
      },
      dismissNotice: (server) => { this.patch(state => ({ notices: omit(state.notices, server) })) },
    }
  }

  private state(): ConnectorsState {
    return this.store.getSnapshot()
  }

  private patch(change: (state: ConnectorsState) => Partial<ConnectorsState>): void {
    this.store.set({ ...this.state(), ...change(this.state()) })
  }

  private mark(server: string, action: ConnectorAction | undefined): void {
    this.patch(state => ({ busy: action === undefined ? omit(state.busy, server) : { ...state.busy, [server]: action } }))
  }

  private notify(server: string, notice: ConnectorNotice | undefined): void {
    this.patch(state => ({ notices: notice === undefined ? omit(state.notices, server) : { ...state.notices, [server]: notice } }))
  }

  /** Run one action on a server, showing what it answered; `undefined` clears the server's line. */
  private async act(server: string, action: ConnectorAction, run: () => Promise<ConnectorNotice | undefined>): Promise<void> {
    this.mark(server, action)
    const notice = await run()
    this.mark(server, undefined)
    this.notify(server, notice)
  }

  /** Read the servers and the sign-in facts of the OAuth ones; the latest read wins. */
  private async load(): Promise<void> {
    const read = ++this.read
    this.patch(() => ({ status: 'loading', error: null }))
    const listed = await this.ctx.remote.mcp.list()
    if (read !== this.read) return
    if (!listed.ok) {
      this.patch(() => ({ status: 'error', error: listed.error.message }))
      return
    }
    const answers = await Promise.all(listed.value.filter(server => server.oauth).map(async server =>
      [server.name, await this.ctx.remote.mcp.oauthStatus(server.name)] as const))
    if (read !== this.read) return
    const oauth: Record<string, McpOAuthStatusView> = {}
    for (const [name, answer] of answers) if (answer.ok) oauth[name] = answer.value
    this.patch(() => ({ status: 'ready', error: null, servers: listed.value, oauth }))
  }
}

function failed(detail: string): ConnectorNotice {
  return { tone: 'error', key: 'actionFailed', detail }
}

function omit<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
}
