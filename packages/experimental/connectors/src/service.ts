/**
 * The `ctx.connectors` service: account registry, duty delivery of inbound changes, the push listener, and the
 * event proposals that `connector_create_event` consumes.
 * @module @moonweaveai/cantilune-experimental-connectors/service
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createCloudEventParser, type CloudEventParser, type DutyService } from '@moonweaveai/cantilune-experimental-duty'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { ConnectorsSpec } from './config.ts'
import { ConnectorError, toError } from './errors.ts'
import type {
  AccountHost, ConnectorAccount, ConnectorAccountStatus, ConnectorPush, ConnectorService, CursorStore, EventInput,
  HttpClient, PushRequest, PushResponse,
} from './types.ts'

/** URL prefix of push routes: `/connectors/<instance>`. */
export const PUSH_PATH_PREFIX = '/connectors/'

/** One event proposal awaiting `connector_create_event`. */
interface Proposal {
  readonly instance: string
  readonly event: EventInput
  readonly expiresAt: number
}

/** Dependencies of {@link ConnectorServiceImpl}. */
export interface ConnectorServiceDeps {
  /** Resolved settings. */
  readonly spec: ConnectorsSpec
  /** Cursor store over the `connector_cursor` domain. */
  readonly cursors: CursorStore
  /** Admission service that receives inbound changes. */
  readonly duties: Pick<DutyService, 'deliver'>
  /** Provider HTTP client. */
  readonly http: HttpClient
  /** Timer and time source. */
  readonly clock: Clock
  /** Id source. */
  readonly newId: () => string
  /** Receives failures of background work. */
  readonly report: (message: string) => void
}

/** Service implementation; see {@link ConnectorService}. */
export class ConnectorServiceImpl implements ConnectorService {
  readonly host: AccountHost
  private readonly accounts = new Map<string, ConnectorAccount>()
  private readonly starting = new Set<Promise<void>>()
  private readonly proposals = new Map<string, Proposal>()
  private readonly parser: CloudEventParser
  private server: Server | undefined
  private closed = false
  private address: AddressInfo | undefined

  /** @param deps - settings, stores, and collaborators. */
  constructor(private readonly deps: ConnectorServiceDeps) {
    this.parser = createCloudEventParser({ maxDataBytes: deps.spec.maxDataBytes })
    this.host = {
      cursors: deps.cursors,
      http: deps.http,
      clock: deps.clock,
      limits: { maxBodyChars: deps.spec.maxBodyChars, maxSearchResults: deps.spec.maxSearchResults },
      emit: (instance, push) => this.emit(instance, push),
      report: (instance, where, error) => {
        deps.report(`connector ${instance}: ${where} failed (${error instanceof ConnectorError ? error.message : error.name})`)
      },
      newId: deps.newId,
    }
  }

  /** @inheritdoc */
  get listenAddress(): { readonly host: string; readonly port: number } | undefined {
    return this.address === undefined ? undefined : { host: this.address.address, port: this.address.port }
  }

  /**
   * Bind the push listener when the settings ask for one.
   * @returns resolution once the listener accepts connections, or immediately when it is off.
   */
  async listen(): Promise<void> {
    const { spec } = this.deps
    if (!spec.listener) return
    const server = createServer((request, response) => { void this.serve(request, response) })
    server.requestTimeout = spec.pushTimeoutMs
    server.headersTimeout = spec.pushTimeoutMs
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(spec.listenPort, spec.listenHost, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.address = server.address() as AddressInfo
  }

  /** @inheritdoc */
  register(account: ConnectorAccount): () => void {
    if (this.closed) throw new ConnectorError('connector service is closed', 'CONNECTOR_CLOSED')
    if (this.accounts.has(account.instance)) {
      throw new ConnectorError(`connector account "${account.instance}" is already registered`, 'CONNECTOR_DUPLICATE_ACCOUNT')
    }
    this.accounts.set(account.instance, account)
    const start = account.start().catch((error: unknown) => {
      this.host.report(account.instance, 'start', toError(error))
    })
    this.starting.add(start)
    void start.finally(() => this.starting.delete(start))
    let disposed: Promise<void> | undefined
    return () => {
      if (this.accounts.get(account.instance) === account) this.accounts.delete(account.instance)
      disposed ??= account.dispose()
      void disposed
    }
  }

  /** @inheritdoc */
  get(instance: string): ConnectorAccount | undefined {
    return this.accounts.get(instance)
  }

  /** @inheritdoc */
  list(): readonly ConnectorAccountStatus[] {
    return [...this.accounts.values()].map(({ instance, kind }) => ({ instance, kind }))
  }

  /** @inheritdoc */
  async settled(): Promise<void> {
    await Promise.all([...this.starting])
  }

  /** @inheritdoc */
  async handlePush(instance: string, request: PushRequest): Promise<PushResponse> {
    const account = this.accounts.get(instance)
    if (account === undefined) return { status: 404 }
    try {
      return await account.handlePush(request)
    } catch (error: unknown) {
      if (error instanceof ConnectorError && error.code === 'CONNECTOR_PUSH_UNAUTHENTICATED') return { status: 401 }
      this.host.report(instance, 'push', toError(error))
      return { status: 500 }
    }
  }

  /**
   * Keep an event proposal for a later `connector_create_event`.
   * @param instance - account the proposal belongs to.
   * @param event - validated content.
   * @returns the proposal id and its expiry in Unix epoch milliseconds.
   */
  propose(instance: string, event: EventInput): { readonly id: string; readonly expiresAt: number } {
    const now = this.deps.clock.now().getTime()
    for (const [id, proposal] of this.proposals) if (proposal.expiresAt <= now) this.proposals.delete(id)
    while (this.proposals.size >= this.deps.spec.maxProposals) {
      for (const oldest of this.proposals.keys()) {
        this.proposals.delete(oldest)
        break
      }
    }
    const id = this.deps.newId()
    const expiresAt = now + this.deps.spec.proposalTtlSeconds * 1000
    this.proposals.set(id, { instance, event, expiresAt })
    return { id, expiresAt }
  }

  /**
   * Read a live proposal without consuming it.
   * @param instance - account the caller names.
   * @param id - proposal id.
   * @returns the content.
   * @throws ConnectorError `CONNECTOR_PROPOSAL_UNKNOWN` when absent, expired, or owned by another account.
   */
  proposal(instance: string, id: string): EventInput {
    const found = this.proposals.get(id)
    if (found === undefined || found.instance !== instance || found.expiresAt <= this.deps.clock.now().getTime()) {
      throw new ConnectorError('event proposal is unknown or expired', 'CONNECTOR_PROPOSAL_UNKNOWN')
    }
    return found.event
  }

  /**
   * Drop a proposal after it was used.
   * @param id - proposal id.
   */
  discardProposal(id: string): void {
    this.proposals.delete(id)
  }

  /**
   * Close the listener and dispose every account. Idempotent.
   * @returns resolution once nothing of the service runs.
   */
  async dispose(): Promise<void> {
    this.closed = true
    const server = this.server
    this.server = undefined
    this.address = undefined
    const closing = server === undefined ? undefined : new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    })
    const accounts = [...this.accounts.values()]
    this.accounts.clear()
    await Promise.all([closing, ...accounts.map(account => account.dispose())])
    this.proposals.clear()
  }

  private async emit(instance: string, push: ConnectorPush): Promise<void> {
    const { trigger } = this.parser.connector({ source: instance, ...push })
    const { residents } = this.deps.spec
    await this.deps.duties.deliver(residents.length === 0 ? trigger : { ...trigger, targets: residents })
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const result = await this.route(request).catch((error: unknown): PushResponse => {
      this.deps.report(`connector listener: request failed (${toError(error).name})`)
      return { status: 500 }
    })
    response.writeHead(result.status, result.headers)
    response.end(result.body)
  }

  private async route(request: IncomingMessage): Promise<PushResponse> {
    const url = new URL(`${request.url}`, 'http://listener.invalid')
    if (!url.pathname.startsWith(PUSH_PATH_PREFIX)) return { status: 404 }
    if (request.method !== 'POST') return { status: 405, headers: { allow: 'POST' } }
    const body = await this.readBody(request)
    if (body === undefined) return { status: 413, headers: { connection: 'close' } }
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(request.headers)) {
      headers[name] = Array.isArray(value) ? value.join(', ') : String(value)
    }
    return this.handlePush(url.pathname.slice(PUSH_PATH_PREFIX.length), {
      method: 'POST',
      query: Object.fromEntries(url.searchParams),
      headers,
      body,
    })
  }

  private async readBody(request: IncomingMessage): Promise<string | undefined> {
    const limit = this.deps.spec.maxPushBodyBytes
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > limit) return undefined
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
}
