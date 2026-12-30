/**
 * Remote namespace `integrations`: what the Plugins pages call. The caller is the verified Space member of the
 * transport; no request says who acts.
 * @module @moonweaveai/orsus-experimental-integrations/controller
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { hostDirectory, mayUse, principalOf, type Directory } from './access.ts'
import { IntegrationError, type IntegrationErrorCode } from './errors.ts'
import { inputSchema } from './scope.ts'
import type { IntegrationsServiceImpl } from './service.ts'
import type { AppDefinition, ConnectInput, ConnectionChange, ConnectionId, ConnectionView, ReceiptView, SelectionTarget } from './types.ts'
import type {
  AppView, DirectoryView, IntegrationSettings, ReadView, SignInStart, SignInState, WebhookView,
} from './views.ts'

/** Host services the controller reads. */
export const controllerInject = ['integrations', 'verifiedSpaceMember'] as const

/** Details of every `integrations/*` failure. */
interface FailureDetails {
  /** Why a server or a call refused, when known. */
  readonly problem?: string
  /** True when it is not known whether a change was applied. */
  readonly uncertain?: boolean
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Remote controller of the `integrations` namespace. */
    integrationsController: IntegrationsController
  }
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member Peer. */
    'integrations/unauthenticated': FailureDetails
    /** The app definition is not valid. */
    'integrations/app-invalid': FailureDetails
    /** No such app, operation, connection, or sign-in. */
    'integrations/unknown': FailureDetails
    /** The member may not do this. */
    'integrations/not-allowed': FailureDetails
    /** A value is missing or malformed. */
    'integrations/invalid-input': FailureDetails
    /** "Free apps only" refuses a paid app. */
    'integrations/paid-refused': FailureDetails
    /** The server or the network refused. */
    'integrations/failed': FailureDetails
    /** The server answered with something Orsus cannot read. */
    'integrations/bad-answer': FailureDetails
    /** The call was cancelled. */
    'integrations/cancelled': FailureDetails
    /** Connected apps are shutting down. */
    'integrations/closed': FailureDetails
  }
}

const REASONS = {
  INTEGRATION_APP_INVALID: 'integrations/app-invalid',
  INTEGRATION_UNKNOWN: 'integrations/unknown',
  INTEGRATION_NOT_ALLOWED: 'integrations/not-allowed',
  INTEGRATION_INVALID_INPUT: 'integrations/invalid-input',
  INTEGRATION_PAID_REFUSED: 'integrations/paid-refused',
  INTEGRATION_FAILED: 'integrations/failed',
  INTEGRATION_BAD_ANSWER: 'integrations/bad-answer',
  INTEGRATION_CANCELLED: 'integrations/cancelled',
  INTEGRATION_CLOSED: 'integrations/closed',
} as const satisfies Record<IntegrationErrorCode, string>

function remoteFailure(error: unknown): unknown {
  if (!(error instanceof IntegrationError)) return error
  return new RemoteError(REASONS[error.code], error.message, {
    ...error.problem === undefined ? {} : { problem: error.problem },
    ...error.uncertain ? { uncertain: true } : {},
  })
}

interface ResidentsFace {
  list(): readonly {
    readonly id: string
    readonly name: string
    readonly state: string
  }[]
}

function getResidents(ctx: Context): ResidentsFace | undefined {
  const candidate: unknown = ctx.get('residents')
  if (typeof candidate === 'object' && candidate !== null && 'list' in candidate && typeof candidate.list === 'function') {
    return candidate as ResidentsFace
  }
  return undefined
}

/**
 * Resolve active Space resident ids permitted to use a connection.
 * @param ctx - Host context.
 * @param directory - Space and resident lookup.
 * @param service - integrations service.
 * @param connectionId - connection id.
 * @returns active resident ids in the connection's Space that may use it.
 */
export function eligibleAgentsForConnection(
  ctx: Context,
  directory: Directory,
  service: IntegrationsServiceImpl,
  connectionId: ConnectionId,
): readonly string[] {
  const row = service.connectionRow(connectionId)
  const residents = getResidents(ctx)
  if (row === undefined || residents === undefined) return []
  const out: string[] = []
  for (const resident of residents.list()) {
    if (resident.state === 'archived') continue
    if (directory.residentSpace(resident.id) !== row.spaceId) continue
    const chosen = service.selection({ kind: 'agent', id: resident.id })
    if (chosen !== undefined && !chosen.includes(row.id)) continue
    if (row.access === 'member') {
      const principal = principalOf(directory, { kind: 'agent', id: resident.id, spaceId: row.spaceId })
      if (principal === undefined || !mayUse(row, principal)) continue
    }
    out.push(resident.id)
  }
  return out
}

/**
 * Describe an app for the Plugins pages. It contains no function and no secret.
 * @param app - registered app.
 * @returns the view.
 */
export function appView(app: AppDefinition): AppView {
  const { server } = app
  const url = server.kind === 'fixed' ? server.url : server.kind === 'self-hosted' ? server.defaultUrl : undefined
  return {
    id: app.id,
    name: app.name,
    summary: app.summary,
    family: app.family,
    cost: app.cost,
    ...app.mark === undefined ? {} : { mark: app.mark },
    server: {
      kind: server.kind === 'self-hosted' ? 'typed' : server.kind === 'fields' ? 'form' : server.editable === true ? 'editable' : 'fixed',
      ...url === undefined ? {} : { url },
      ...server.kind === 'self-hosted' ? { placeholder: server.placeholder } : {},
    },
    auth: app.auth.map(method => ({
      id: method.id,
      label: method.label,
      kind: method.kind,
      fields: method.fields,
      ...method.help === undefined ? {} : { help: method.help },
      ...method.helpPath === undefined ? {} : { helpPath: method.helpPath },
      ...method.scopes === undefined ? {} : { scopes: method.scopes },
    })),
    operations: app.operations.map(operation => ({
      id: operation.id,
      title: operation.title,
      effect: operation.effect,
      ...operation.requireApproval === true ? { requireApproval: true } : {},
      input: inputSchema(operation),
    })),
    triggers: (app.events?.triggers ?? []).map(trigger => ({
      id: trigger.id,
      title: trigger.title,
      fields: trigger.fields,
      deliveryOnly: trigger.deliveryOnly === true,
    })),
    ...app.events?.webhook === undefined ? {} : { webhook: app.events.webhook.setup },
    polls: app.events?.poll !== undefined,
    ...app.presentation === undefined ? {} : { presentation: app.presentation },
    examples: app.examples,
    tested: app.tested,
  }
}

/** Controller of the `integrations` namespace. */
export class IntegrationsController extends TypertRemoteService {
  static readonly inject = controllerInject

  private readonly service: IntegrationsServiceImpl

  /**
   * @param ctx - Host context carrying the services in {@link controllerInject}.
   * @param options - the service behind `ctx.integrations`.
   */
  constructor(ctx: Context, options: { readonly service: IntegrationsServiceImpl }) {
    super(ctx, 'integrationsController', { namespace: 'integrations' })
    this.service = options.service
  }

  /**
   * Return registered apps, catalogue entries, caller-visible connections, and settings; rejects unauthenticated callers.
   * @param signal - cancels the call.
   * @returns apps, catalogue, connections, and settings.
   */
  @Remote('directory')
  async directory(signal: AbortSignal): Promise<DirectoryView> {
    const dir = hostDirectory(this.ctx)
    return this.answer(signal, actor => ({
      apps: this.service.apps().map(appView),
      catalogue: this.service.catalogue(),
      connections: this.service.connections(actor).map(conn => ({
        ...conn,
        agents: eligibleAgentsForConnection(this.ctx, dir, this.service, conn.id),
      })),
      settings: this.service.settings(),
    }))
  }

  /**
   * Tell the caller when {@link directory} would answer differently, so it keeps the last answer until then. Rejects
   * unauthenticated callers.
   * @param signal - ends the stream.
   * @returns the current revision, then each later one.
   */
  @Remote({ mode: 'stream' })
  async *changes(signal: AbortSignal): AsyncIterable<number> {
    await this.answer(signal, () => null)
    let wake = Promise.withResolvers<undefined>()
    const stop = this.service.onDirectoryChange(() => { wake.resolve(undefined) })
    const abort = (): void => { wake.resolve(undefined) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      let sent: number | undefined
      while (!signal.aborted) {
        const current = this.service.directoryRevision
        if (current !== sent) {
          sent = current
          yield current
          continue
        }
        await wake.promise
        wake = Promise.withResolvers<undefined>()
      }
    } finally {
      stop()
      signal.removeEventListener('abort', abort)
    }
  }

  /**
   * List connected accounts available to the caller; rejects unauthenticated callers.
   * @param signal - cancels the call.
   * @returns the connections the caller may use.
   */
  @Remote('connections')
  async connections(signal: AbortSignal): Promise<readonly ConnectionView[]> {
    const dir = hostDirectory(this.ctx)
    return this.answer(signal, actor => this.service.connections(actor).map(conn => ({
      ...conn,
      agents: eligibleAgentsForConnection(this.ctx, dir, this.service, conn.id),
    })))
  }

  /**
   * Check a sign-in and store the account.
   * @param input - app, method, address, values, and access.
   * @param signal - cancels the check.
   * @returns the connection.
   */
  @Remote('connect')
  async connect(input: ConnectInput, signal: AbortSignal): Promise<ConnectionView> {
    return this.answer(signal, actor => this.service.connect(actor, input, signal))
  }

  /**
   * Check a connection again.
   * @param request - connection, and new values when they are replaced.
   * @param signal - cancels the check.
   * @returns the connection.
   */
  @Remote('check')
  async check(
    request: { readonly id: string; readonly values?: Readonly<Record<string, string>> }, signal: AbortSignal,
  ): Promise<ConnectionView> {
    return this.answer(signal, actor => this.service.check(actor, request.id as ConnectionId, request.values, signal))
  }

  /**
   * Change name, access, rules, chosen parts, or watching.
   * @param request - connection and change.
   * @param signal - cancels the call before it starts.
   * @returns the connection.
   */
  @Remote('update')
  async update(request: { readonly id: string; readonly change: ConnectionChange }, signal: AbortSignal): Promise<ConnectionView> {
    return this.answer(signal, actor => this.service.update(actor, request.id as ConnectionId, request.change))
  }

  /**
   * Remove a connection and its secrets.
   * @param request - connection.
   * @param signal - cancels the call before it starts.
   * @returns null once removed.
   */
  @Remote('disconnect')
  async disconnect(request: { readonly id: string }, signal: AbortSignal): Promise<null> {
    return this.answer(signal, async (actor) => {
      await this.service.disconnect(actor, request.id as ConnectionId)
      return null
    })
  }

  /**
   * Start a sign-in on the server's page.
   * @param input - address, method, client id, and client secret.
   * @param signal - cancels the call.
   * @returns where the member signs in.
   */
  @Remote('signInBegin')
  async signInBegin(input: ConnectInput, signal: AbortSignal): Promise<SignInStart> {
    return this.answer(signal, actor => this.service.signInBegin(actor, input))
  }

  /**
   * Read the state of an OAuth sign-in flow started by the caller; rejects unauthenticated callers or unknown flows.
   * @param request - sign-in.
   * @param signal - cancels the call.
   * @returns its state.
   */
  @Remote('signInState')
  async signInState(request: { readonly flow: string }, signal: AbortSignal): Promise<SignInState> {
    return this.answer(signal, actor => this.service.signInState(actor, request.flow))
  }

  /**
   * Give up a sign-in.
   * @param request - sign-in.
   * @param signal - cancels the call.
   * @returns null.
   */
  @Remote('signInCancel')
  async signInCancel(request: { readonly flow: string }, signal: AbortSignal): Promise<null> {
    return this.answer(signal, (actor) => {
      this.service.signInCancel(actor, request.flow)
      return null
    })
  }

  /**
   * Run a read operation for the caller's own page.
   * @param request - connection, operation, and input.
   * @param signal - cancels the request.
   * @returns the result.
   */
  @Remote('read')
  async read(
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue }, signal: AbortSignal,
  ): Promise<ReadView> {
    return this.answer(signal, actor => this.service.read(actor, request.id as ConnectionId, request.operation, request.input, signal))
  }

  /**
   * Say exactly what a change would do.
   * @param request - connection, operation, and input.
   * @param signal - cancels the call.
   * @returns the text and the digest to send back with `run`.
   */
  @Remote('prepare')
  async prepare(
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue }, signal: AbortSignal,
  ): Promise<{ readonly preview: string; readonly digest: string }> {
    return this.answer(signal, (actor) => {
      const { preview, digest } = this.service.prepare({
        actor, connection: request.id as ConnectionId, operation: request.operation, input: request.input,
      })
      return { preview, digest }
    })
  }

  /**
   * Run a change the caller made on the page.
   * @param request - connection, operation, input, and the digest from `prepare`.
   * @param signal - cancels the request.
   * @returns the result.
   */
  @Remote('run')
  async run(
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue; readonly digest: string }, signal: AbortSignal,
  ): Promise<ReadView> {
    return this.answer(signal, actor =>
      this.service.run(actor, request.id as ConnectionId, request.operation, request.input, request.digest, signal))
  }

  /**
   * Read the chosen connections for a Session or agent the caller may steer; rejects unauthenticated or unauthorized callers.
   * @param target - Session or agent.
   * @param signal - cancels the call.
   * @returns its chosen connections, or null without a choice.
   */
  @Remote('selection')
  async selection(target: SelectionTarget, signal: AbortSignal): Promise<readonly string[] | null> {
    return this.answer(signal, actor => this.service.selectionFor(actor, target))
  }

  /**
   * Choose the connections of a Session or an agent.
   * @param request - target and connections; `null` removes the choice.
   * @param signal - cancels the call before it starts.
   * @returns null once stored.
   */
  @Remote('select')
  async select(
    request: { readonly target: SelectionTarget; readonly connections: readonly string[] | null }, signal: AbortSignal,
  ): Promise<null> {
    return this.answer(signal, async (actor) => {
      await this.service.select(actor, request.target, request.connections as readonly ConnectionId[] | null)
      return null
    })
  }

  /**
   * List recent write receipts visible to the caller; rejects unauthenticated callers.
   * @param request - connection and page size.
   * @param signal - cancels the call.
   * @returns calls that changed something, newest first.
   */
  @Remote('receipts')
  async receipts(request: { readonly connection?: string; readonly limit: number }, signal: AbortSignal): Promise<readonly ReceiptView[]> {
    return this.answer(signal, actor => this.service.receipts(actor, {
      limit: request.limit,
      ...request.connection === undefined ? {} : { connection: request.connection as ConnectionId },
    }))
  }

  /**
   * Read the address a server sends deliveries to.
   * @param request - connection; `renew` creates a new secret.
   * @param signal - cancels the call.
   * @returns the address, and the secret when this call created it.
   */
  @Remote('webhook')
  async webhook(request: { readonly id: string; readonly renew: boolean }, signal: AbortSignal): Promise<WebhookView> {
    return this.answer(signal, actor => this.service.webhook(actor, request.id as ConnectionId, request.renew))
  }

  /**
   * Change the settings.
   * @param change - fields to change.
   * @param signal - cancels the call before it starts.
   * @returns the values that apply.
   */
  @Remote('settings')
  async settings(change: Partial<IntegrationSettings>, signal: AbortSignal): Promise<IntegrationSettings> {
    return this.answer(signal, actor => this.service.updateSettings(actor, change))
  }

  private async answer<T>(signal: AbortSignal, work: (actor: WorkspaceActor) => T | Promise<T>): Promise<T> {
    signal.throwIfAborted()
    const invocation = this.ctx.invocation
    const member = invocation === undefined ? undefined : this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) {
      throw new RemoteError('integrations/unauthenticated', 'Space peer authentication required: sign in to the Space first', {})
    }
    try {
      return await work({ kind: 'human', id: member.principalId, spaceId: member.spaceId })
    } catch (error: unknown) {
      throw remoteFailure(error)
    }
  }
}
