/** Shared test harness: real Cordis context with evidence ledger, optional verifier registry, and deterministic fake environment ports. */

import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/cantilune-experimental-evidence'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import * as verifyPlugin from '@moonweaveai/cantilune-experimental-verify'
import { SessionId } from '@moonweaveai/cantilune-session'
import { systemClock, type Clock, type ClockCallback, type TimerHandle } from '@moonweaveai/cantilune-util-time'
import {
  Config,
  EvolveError,
  createEvolvePlugin,
  type ConfigInput,
  type EvolveErrorCode,
  type EvolveEvidenceContext,
  type EvolveService,
  type FilePort,
  type ProcessPort,
  type ProcessRequest,
  type ProcessResult,
  type Proposal,
  type ProposalRequest,
  type ProposerPort,
} from '../../src/index.ts'

/** Deterministic monotonic clock for reproducible evidence timestamps. */
export class FakeClock implements Clock {
  private current: number

  constructor(startMs = 1_700_000_000_000) {
    this.current = startMs
  }

  now(): Date {
    this.current += 10
    return new Date(this.current)
  }

  setTimeout(fn: ClockCallback, ms: number): TimerHandle {
    return systemClock.setTimeout(fn, ms)
  }

  clearTimeout(id: TimerHandle): void {
    systemClock.clearTimeout(id)
  }

  setInterval(fn: ClockCallback, ms: number): TimerHandle {
    return systemClock.setInterval(fn, ms)
  }

  clearInterval(id: TimerHandle): void {
    systemClock.clearInterval(id)
  }
}

/** In-memory environment file store enforcing abort checks and storing both relative and absolute environment paths. */
export class FakeFiles implements FilePort {
  readonly files = new Map<string, string>()
  readonly reads: string[] = []
  readonly writes: { readonly path: string; readonly content: string }[] = []

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) {
      this.files.set(key, value)
    }
  }

  readTextOptional(path: string, _cwd: string, signal: AbortSignal): Promise<string | undefined> {
    if (signal.aborted) return Promise.reject(new EvolveError('evolution was aborted', 'EVOLVE_ABORTED'))
    this.reads.push(path)
    return Promise.resolve(this.files.get(path))
  }

  writeText(path: string, content: string, _cwd: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new EvolveError('evolution was aborted', 'EVOLVE_ABORTED'))
    this.writes.push({ path, content })
    this.files.set(path, content)
    return Promise.resolve()
  }
}

/** Process port supporting queued results or a dynamic handler function. */
export class FakeProcess implements ProcessPort {
  readonly requests: ProcessRequest[] = []
  private readonly queue: (ProcessResult | Error | ((request: ProcessRequest) => Promise<ProcessResult> | ProcessResult))[] = []
  private fallbackHandler?: ((request: ProcessRequest) => Promise<ProcessResult> | ProcessResult) | undefined

  /**
   * Queue one result, error, or handler for the next process call.
   * @param item - outcome to return or throw.
   * @returns this port.
   */
  next(item: ProcessResult | Error | ((request: ProcessRequest) => Promise<ProcessResult> | ProcessResult)): this {
    this.queue.push(item)
    return this
  }

  /**
   * Set a fallback handler invoked whenever the queue is empty.
   * @param handler - callback evaluating each process request.
   * @returns this port.
   */
  onRun(handler: (request: ProcessRequest) => Promise<ProcessResult> | ProcessResult): this {
    this.fallbackHandler = handler
    return this
  }

  run(request: ProcessRequest): Promise<ProcessResult> {
    if (request.signal.aborted) return Promise.reject(new EvolveError('evolution was aborted', 'EVOLVE_ABORTED'))
    this.requests.push(request)
    const next = this.queue.shift()
    if (next !== undefined) {
      if (next instanceof Error) return Promise.reject(next)
      return typeof next === 'function' ? Promise.resolve(next(request)) : Promise.resolve(next)
    }
    if (this.fallbackHandler !== undefined) {
      return Promise.resolve(this.fallbackHandler(request))
    }
    return Promise.reject(new Error(`FakeProcess has no handler or queued result for ${request.argv.join(' ')}`))
  }
}

/** Proposer port replaying queued proposals or delegating to a dynamic callback. */
export class FakeProposer implements ProposerPort {
  readonly requests: ProposalRequest[] = []
  private readonly queue: (Proposal | Error | ((request: ProposalRequest) => Promise<Proposal> | Proposal))[] = []

  /**
   * Queue the next proposal, error, or generator callback.
   * @param item - proposal outcome.
   * @returns this proposer.
   */
  next(item: Proposal | Error | ((request: ProposalRequest) => Promise<Proposal> | Proposal)): this {
    this.queue.push(item)
    return this
  }

  propose(request: ProposalRequest): Promise<Proposal> {
    if (request.signal.aborted) return Promise.reject(new EvolveError('evolution was aborted', 'EVOLVE_ABORTED'))
    this.requests.push(request)
    const item = this.queue.shift()
    if (item === undefined) return Promise.reject(new Error('FakeProposer has no queued proposal'))
    if (item instanceof Error) return Promise.reject(item)
    return typeof item === 'function' ? Promise.resolve(item(request)) : Promise.resolve(item)
  }
}

/** Build a successful {@link ProcessResult}. */
export function okProcess(stdout = '', stderr = '', overrides: Partial<ProcessResult> = {}): ProcessResult {
  return { exitCode: 0, stdout, stderr, timedOut: false, truncated: false, ...overrides }
}

/** Booted evolve test environment. */
export interface BootedEvolve {
  readonly ctx: Context
  readonly evolve: EvolveService
  readonly process: FakeProcess
  readonly files: FakeFiles
  readonly proposer: FakeProposer
  readonly clock: FakeClock
  dispose(): Promise<void>
}

/** Options for {@link bootEvolve}. */
export interface BootEvolveOptions {
  readonly config?: ConfigInput
  readonly files?: Record<string, string>
  readonly withVerifiers?: boolean
}

/**
 * Boot a Cordis context with `evidence`, optional `verifiers`, and `evolve` over fake environment ports.
 * @param options - plugin config, initial environment files, and verifier flag.
 * @returns mounted context and test fakes.
 */
export async function bootEvolve(options: BootEvolveOptions = {}): Promise<BootedEvolve> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
  const process = new FakeProcess()
  const files = new FakeFiles(options.files)
  const proposer = new FakeProposer()
  const clock = new FakeClock()
  if (options.withVerifiers) {
    await ctx.plugin(verifyPlugin.createVerifyPlugin({}), verifyPlugin.Config({}))
  }
  await ctx.plugin(
    createEvolvePlugin({ process, files, proposer, clock }),
    Config(options.config ?? {}),
  )
  return {
    ctx,
    evolve: ctx.evolve,
    process,
    files,
    proposer,
    clock,
    dispose: () => ctx.fiber.dispose(),
  }
}

/** Default evidence attribution context for tests. */
export function evidenceContext(overrides: Partial<EvolveEvidenceContext> = {}): EvolveEvidenceContext {
  return {
    createdBy: { kind: 'resident', id: EvidenceActorId('evolve-tester') },
    session: SessionId('session-evolve-1'),
    seq: 7,
    ...overrides,
  }
}

/** Assert a promise rejects with {@link EvolveError} and return its code. */
export async function rejectedCode(promise: Promise<unknown>): Promise<EvolveErrorCode> {
  const reason: unknown = await promise.then(() => undefined, (error: unknown) => error)
  if (!(reason instanceof EvolveError)) {
    throw new Error(`expected EvolveError, got ${String(reason)}`)
  }
  return reason.code
}
