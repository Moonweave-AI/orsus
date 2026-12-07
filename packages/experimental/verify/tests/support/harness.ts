/** Shared harness: a real Cordis context with the evidence ledger and the verify plugin over fake environment ports. */

import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/cantilune-experimental-evidence'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import {
  Config,
  VerifyError,
  createVerifyPlugin,
  type ConfigInput,
  type FilePort,
  type JudgePort,
  type JudgeRequest,
  type ProcessPort,
  type ProcessRequest,
  type ProcessResult,
  type VerifierService,
  type VerifyErrorCode,
  type VerifyOptions,
} from '../../src/index.ts'

/** Process port that replays queued results and records every request. */
export class FakeProcess implements ProcessPort {
  readonly requests: ProcessRequest[] = []
  private readonly results: (ProcessResult | Error | ((request: ProcessRequest) => Promise<ProcessResult>))[] = []

  /**
   * Queue the outcome of the next run.
   * @param result - result to return, error to throw, or function that decides.
   * @returns this port.
   */
  next(result: ProcessResult | Error | ((request: ProcessRequest) => Promise<ProcessResult>)): this {
    this.results.push(result)
    return this
  }

  run(request: ProcessRequest): Promise<ProcessResult> {
    this.requests.push(request)
    const result = this.results.shift()
    if (result === undefined) return Promise.reject(new Error('FakeProcess has no queued result'))
    if (result instanceof Error) return Promise.reject(result)
    return typeof result === 'function' ? result(request) : Promise.resolve(result)
  }
}

/**
 * Process result with the given output.
 * @param stdout - standard output text.
 * @param overrides - other result fields.
 * @returns a finished process result with exit code 0.
 */
export function finished(stdout: string, overrides: Partial<ProcessResult> = {}): ProcessResult {
  return { exitCode: 0, stdout, stderr: '', timedOut: false, truncated: false, ...overrides }
}

/** File port over an in-memory file map. */
export class FakeFiles implements FilePort {
  readonly reads: string[] = []

  /**
   * @param files - file text by relative path.
   */
  constructor(private readonly files: Record<string, string>) {}

  readText(path: string): Promise<string> {
    this.reads.push(path)
    const text = this.files[path]
    return text === undefined
      ? Promise.reject(new VerifyError(`file "${path}" could not be read from the environment`, 'VERIFY_FILE_UNREADABLE'))
      : Promise.resolve(text)
  }
}

/** Judge port standing in for a model provider: replays queued answers per model and records requests. */
export class FakeJudge implements JudgePort {
  readonly requests: JudgeRequest[] = []
  private readonly answers: unknown[] = []

  /**
   * Queue the answer of the next question.
   * @param answer - structured answer, or an error to throw.
   * @returns this judge.
   */
  next(answer: unknown): this {
    this.answers.push(answer)
    return this
  }

  judge(request: JudgeRequest): Promise<unknown> {
    this.requests.push(request)
    if (this.answers.length === 0) return Promise.reject(new Error('FakeJudge has no queued answer'))
    const answer = this.answers.shift()
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  }
}

/** Booted plugin with its fakes. */
export interface BootedVerify {
  readonly ctx: Context
  readonly verifiers: VerifierService
  readonly process: FakeProcess
  readonly files: FakeFiles
  readonly judge: FakeJudge
  dispose(): Promise<void>
}

/** Options of {@link bootVerify}. */
export interface BootVerifyOptions {
  /** Plugin configuration overrides. */
  readonly config?: ConfigInput
  /** Files visible to the file port. */
  readonly files?: Record<string, string>
}

/**
 * Boot the evidence ledger and the verify plugin over fake ports.
 * @param options - configuration and files.
 * @returns the mounted registry with its fakes.
 */
export async function bootVerify(options: BootVerifyOptions = {}): Promise<BootedVerify> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
  const process = new FakeProcess()
  const files = new FakeFiles(options.files ?? {})
  const judge = new FakeJudge()
  await ctx.plugin(createVerifyPlugin({ process, files, judge }), Config(options.config ?? {}))
  return { ctx, verifiers: ctx.verifiers, process, files, judge, dispose: () => ctx.fiber.dispose() }
}

/**
 * Call options for one verification.
 * @param overrides - fields to change.
 * @returns options with a fixed principal, Session, event, and directory.
 */
export function callOptions(overrides: Partial<VerifyOptions> = {}): VerifyOptions {
  return {
    claim: 'The check holds.',
    createdBy: { kind: 'session', id: EvidenceActorId('verify-session') },
    session: SessionId('session-verify-1'),
    seq: 3,
    cwd: '/work',
    ...overrides,
  }
}

/**
 * Await a promise that must reject with a `VerifyError` and return its code.
 * @param promise - operation expected to fail.
 * @returns the error code.
 */
export async function rejectedCode(promise: Promise<unknown>): Promise<VerifyErrorCode> {
  const error: unknown = await promise.then(() => undefined, (reason: unknown) => reason)
  if (!(error instanceof VerifyError)) throw new Error(`expected a VerifyError, got ${String(error)}`)
  return error.code
}
