/** The HTTP requests of one Connection: ended together when the connection is dropped, and checked when the Host stays silent. */
import type { RpcFetch } from './rpc.ts'

/** Why the Client ended a request: the Host may or may not have acted on it. */
export class ConnectionLostError extends Error {
  constructor() {
    super('connection lost, result unknown')
    this.name = 'ConnectionLostError'
  }
}

/** Connections a browser opens to one HTTP/1.1 host; this many checks use up every pooled one. */
const POOLED_CONNECTIONS = 6
/** Route no feature claims: any response, 404 included, shows that the Host was reached. */
const CHECK_PATH = 'api/connection/check'

/** How long a silent Host is waited for. */
export interface CarrierLimits {
  /** A request without response headers for this long makes the Client check that the Host still answers. */
  readonly stallMs: number
  /** Time one check may take. */
  readonly checkTimeoutMs: number
  /**
   * The Host is a process on this computer, watched by the shell that owns the page. Its connections cannot go silent
   * for good and its exit is reported by the operating system, so silence means busy: a lost event stream ends no
   * request, and only a refused or reset check replaces the connection.
   */
  readonly ownHost?: boolean
}

/**
 * Tie requests to the connection they were sent on. A request that waits for its response headers is never cut for
 * being slow while the Host answers checks: the Host cancels a call whose Client leaves, so an install or a dialog
 * must keep its request. Every request ends with {@link ConnectionLostError} when the connection is dropped.
 */
export class CarrierRequests {
  private epoch = new AbortController()
  private readonly unanswered = new Set<AbortController>()
  private checking: Promise<void> | undefined
  private flushing = 0
  private answers = 0

  /**
   * @param send - the transport's Fetch.
   * @param limits - current limits, or undefined while no connection loop runs over the network.
   * @param unreachable - called when a check found the Host silent.
   */
  constructor(
    private readonly send: RpcFetch,
    private readonly limits: () => CarrierLimits | undefined,
    private readonly unreachable: () => void,
  ) {}

  /**
   * The transport's Fetch, bound to the current connection.
   * @param input - document-relative route or URL.
   * @param init - request options; the caller's signal still ends the request.
   * @returns the carrier response, whose body also ends when the connection is dropped.
   */
  readonly fetch: RpcFetch = async (input, init) => {
    const own = new AbortController()
    const signals = [this.epoch.signal, own.signal, ...init.signal == null ? [] : [init.signal]]
    let timer: ReturnType<typeof setTimeout> | undefined
    const watch = (): void => {
      const stallMs = this.limits()?.stallMs
      if (stallMs === undefined) return
      timer = setTimeout(() => {
        void this.check().then(() => { if (this.unanswered.has(own)) watch() })
      }, stallMs)
    }
    this.unanswered.add(own)
    watch()
    try {
      const response = await this.send(input, { ...init, signal: AbortSignal.any(signals) })
      this.answers++
      return response
    } finally {
      clearTimeout(timer)
      this.unanswered.delete(own)
    }
  }

  /**
   * Ask the Host once whether it can be reached.
   * @returns false only when the request did not get through.
   */
  async reachable(): Promise<boolean> {
    const limits = this.limits()
    return limits === undefined || await this.reach(limits.checkTimeoutMs) === 'answered'
  }

  /** The connection is gone: end every request sent on it, the response bodies still being read included. */
  drop(): void {
    if (this.limits()?.ownHost === true) return
    const dropped = this.epoch
    this.epoch = new AbortController()
    dropped.abort(new ConnectionLostError())
    this.flush()
  }

  /** A connection replaced a lost one: end the requests that still wait for headers from before it. */
  endUnanswered(): void {
    if (this.limits()?.ownHost === true) return
    for (const own of this.unanswered) own.abort(new ConnectionLostError())
    this.flush()
  }

  /**
   * A browser keeps idle connections and does not learn that one went silent; a later request sent on it would wait for
   * good. Short requests take those connections first and, on their time limit, make the browser close them.
   */
  private flush(): void {
    const limits = this.limits()
    if (limits === undefined || this.flushing > 0) return
    for (let index = 0; index < POOLED_CONNECTIONS; index++) {
      this.flushing++
      void this.reach(limits.checkTimeoutMs).then(() => { this.flushing-- })
    }
  }

  /** One check at a time for all waiting requests; any answer arriving meanwhile also counts. */
  private check(): Promise<void> {
    const limits = this.limits()
    if (limits === undefined) return Promise.resolve()
    const before = this.answers
    this.checking ??= this.reach(limits.checkTimeoutMs).then((outcome) => {
      this.checking = undefined
      const dead = outcome === 'refused' || (outcome === 'silent' && limits.ownHost !== true)
      if (dead && this.answers === before) this.unreachable()
    })
    return this.checking
  }

  private async reach(timeoutMs: number): Promise<'answered' | 'refused' | 'silent'> {
    const limit = new AbortController()
    const timer = setTimeout(() => { limit.abort(new ConnectionLostError()) }, timeoutMs)
    try {
      await this.send(CHECK_PATH, { method: 'HEAD', cache: 'no-store', signal: limit.signal })
      return 'answered'
    } catch {
      // The request did not reach the Host: either nothing answered in time, or the connection was refused or reset.
      return limit.signal.aborted ? 'silent' : 'refused'
    } finally {
      clearTimeout(timer)
    }
  }
}
