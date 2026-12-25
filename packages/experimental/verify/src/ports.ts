/**
 * Same-process ports through which verifiers reach the Session's environment: a process runner, a file reader,
 * and a model judge. Production adapters wrap `ctx.subprocess`, `ctx.fs`, and `ctx.subagents`, so a bound
 * environment decides where tools run; tests substitute fakes.
 * @module @moonweaveai/orsus-experimental-verify/ports
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { SubagentActivation, SubagentActivationSpec } from '@moonweaveai/orsus-subagent'
import { SubprocessExecutableNotFoundError, type SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { ObjectJsonSchema } from '@moonweaveai/orsus-tools'
import { VerifyError } from './errors.ts'

/** One finished or cut-off process. */
export interface ProcessResult {
  /** Exit code; `null` when a signal ended the process. */
  readonly exitCode: number | null
  /** Retained tail of standard output. */
  readonly stdout: string
  /** Retained tail of standard error. */
  readonly stderr: string
  /** Whether the timeout stopped the process. */
  readonly timedOut: boolean
  /** Whether either stream lost its head to the output bound. */
  readonly truncated: boolean
}

/** Program and arguments; the first entry is the program. */
export type Command = readonly [string, ...string[]]

/** One process to run in the Session's environment. */
export interface ProcessRequest {
  /** Program and arguments; `argv[0]` is a bare name or an absolute path in the environment. */
  readonly argv: Command
  /** Working directory in the environment. */
  readonly cwd: string
  /** Text written to standard input, then closed; absent leaves standard input empty. */
  readonly stdin?: string | undefined
  /** Milliseconds before the process is terminated. */
  readonly timeoutMs: number
  /** Stops the process when aborted. */
  readonly signal: AbortSignal
}

/** Runs one process in the Session's environment. */
export interface ProcessPort {
  /**
   * Run a process to completion.
   * @param request - program, directory, input, timeout, and cancellation.
   * @returns exit facts and retained output.
   * @throws VerifyError `VERIFY_TOOL_UNAVAILABLE` when the program is missing, `VERIFY_ABORTED` when the signal fired.
   */
  run(request: ProcessRequest): Promise<ProcessResult>
}

/** Reads text files from the Session's environment. */
export interface FilePort {
  /**
   * Read one file as UTF-8 text.
   * @param path - path relative to `cwd`.
   * @param cwd - working directory in the environment.
   * @param signal - aborts the read.
   * @returns decoded content.
   * @throws VerifyError `VERIFY_FILE_UNREADABLE` when the file is missing, too large, or unreadable.
   */
  readText(path: string, cwd: string, signal: AbortSignal): Promise<string>
}

/** Provider and model of one model route. */
export interface ModelRoute {
  /** Registered model provider route. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
}

/** One question to put to a judge model. */
export interface JudgeRequest {
  /** Short label persisted with the judge's child Session. */
  readonly label: string
  /** Complete instruction text. */
  readonly prompt: string
  /** Object-rooted JSON Schema the answer must satisfy. */
  readonly schema: ObjectJsonSchema
  /** Model that answers. */
  readonly route: ModelRoute
  /** Agent on whose behalf the judge runs; the judge's Session is its child. */
  readonly parent: Agent
  /** Stops the judge when aborted. */
  readonly signal: AbortSignal
}

/** Asks a model on a configured route for a structured answer. */
export interface JudgePort {
  /**
   * Run the judge once.
   * @param request - instruction, answer schema, model route, and parent Agent.
   * @returns the structured answer; the caller validates its content.
   * @throws VerifyError `VERIFY_JUDGE_FAILED` when the judge does not complete with a structured answer.
   */
  judge(request: JudgeRequest): Promise<unknown>
}

/** Bounds of {@link processPortOver}. */
export interface ProcessPortLimits {
  /** Milliseconds a terminated process has to exit. */
  readonly graceMs: number
  /** Bytes of each output stream retained from the tail. */
  readonly maxOutputBytes: number
}

/** Errors a {@link createProcessPort} port raises, built in its owner's error class. */
export interface ProcessPortErrors {
  /**
   * Error for a program the subprocess runtime cannot find.
   * @param program - last path segment of the program, so messages never carry a directory.
   * @param options - the lookup failure as `cause`.
   * @returns the error to throw.
   */
  unavailable(program: string, options: ErrorOptions): Error
  /**
   * Error for a run whose signal fired.
   * @param options - the interrupted lookup failure as `cause`; absent when the signal is found aborted between steps.
   * @returns the error to throw.
   */
  aborted(options?: ErrorOptions): Error
}

/**
 * Run processes through a subprocess runtime, raising lookup and cancellation failures through `errors`.
 * Each run resolves the program, spawns it with tail-bounded output and the request timeout, and waits for exit.
 * @param subprocess - `ctx.subprocess` or an equivalent provider.
 * @param limits - termination grace and output bound.
 * @param errors - builds the owner's unavailable-program and aborted errors.
 * @returns the process port.
 */
export function createProcessPort(
  subprocess: Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>,
  limits: ProcessPortLimits,
  errors: ProcessPortErrors,
): ProcessPort {
  const assertLive = (signal: AbortSignal): void => {
    if (signal.aborted) throw errors.aborted()
  }
  const resolveProgram = async (program: string, signal: AbortSignal): Promise<string> => {
    try {
      return await subprocess.resolveExecutable(program, undefined, signal)
    } catch (cause) {
      if (cause instanceof SubprocessExecutableNotFoundError) throw errors.unavailable(program.replace(/^.*[\\/]/, ''), { cause })
      if (signal.aborted) throw errors.aborted({ cause })
      throw cause
    }
  }
  return {
    async run(request) {
      const [program, ...args] = request.argv
      const executable = await resolveProgram(program, request.signal)
      assertLive(request.signal)
      const timeout = new AbortController()
      const timer = setTimeout(() => {
        timeout.abort()
      }, request.timeoutMs)
      try {
        const handle = subprocess.spawn({
          argv: [executable, ...args],
          cwd: request.cwd,
          stdio: {
            stdin: request.stdin === undefined ? 'ignore' : { data: request.stdin },
            stdout: { maxBytes: limits.maxOutputBytes },
            stderr: { maxBytes: limits.maxOutputBytes },
          },
          graceMs: limits.graceMs,
          signal: AbortSignal.any([request.signal, timeout.signal]),
        })
        const outcome = await handle.done
        await handle.waitForExit()
        assertLive(request.signal)
        const stdout = handle.collected.stdout?.readFrom(0)
        const stderr = handle.collected.stderr?.readFrom(0)
        return {
          exitCode: outcome.exitCode,
          stdout: stdout?.text ?? '',
          stderr: stderr?.text ?? '',
          timedOut: timeout.signal.aborted,
          truncated: stdout?.lossy === true || stderr?.lossy === true,
        }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

/**
 * Run processes through a subprocess runtime.
 * @param subprocess - `ctx.subprocess` or an equivalent provider.
 * @param limits - termination grace and output bound.
 * @returns the process port.
 */
export function processPortOver(subprocess: Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>, limits: ProcessPortLimits): ProcessPort {
  return createProcessPort(subprocess, limits, {
    unavailable: (program, options) => new VerifyError(`program "${program}" is not available in the environment`, 'VERIFY_TOOL_UNAVAILABLE', options),
    aborted: options => new VerifyError('verification was aborted', 'VERIFY_ABORTED', options),
  })
}

/**
 * Read files through a filesystem service.
 * @param fs - `ctx.fs` or an equivalent provider.
 * @param maxBytes - largest accepted file.
 * @returns the file port.
 */
export function filePortOver(fs: Pick<FileSystem, 'resolve' | 'readBytes'>, maxBytes: number): FilePort {
  return {
    async readText(path, cwd, signal) {
      try {
        const target = await fs.resolve(path, { cwd, signal })
        const bytes = await fs.readBytes(target, signal, maxBytes)
        return new TextDecoder().decode(bytes)
      } catch (cause) {
        if (signal.aborted) throw new VerifyError('verification was aborted', 'VERIFY_ABORTED', { cause })
        throw new VerifyError(`file "${path}" could not be read from the environment`, 'VERIFY_FILE_UNREADABLE', { cause })
      }
    },
  }
}

/** Subset of `ctx.subagents` the judge adapter needs. */
export interface SubagentStarter {
  /**
   * Start one managed child.
   * @param spec - provider, prompt, parent, and delivery.
   * @returns the running activation.
   */
  startActivation(spec: SubagentActivationSpec): Promise<SubagentActivation>
}

/**
 * Ask judges through the subagent seam: each question runs as a child Session of the parent Agent, so the
 * judge's prompt and answer are in the Session log.
 * @param subagents - `ctx.subagents` or an equivalent starter.
 * @param provider - registered subagent provider name that runs the child in this process.
 * @returns the judge port.
 */
export function judgePortOver(subagents: SubagentStarter, provider: string): JudgePort {
  return {
    async judge(request) {
      const activation = await subagents.startActivation({
        provider,
        label: request.label,
        request: {
          prompt: [{ type: 'text', text: request.prompt }],
          parent: request.parent,
          agentOptions: { provider: request.route.provider, model: request.route.model },
          outputSchema: request.schema,
        },
        signal: request.signal,
        delivery: 'caller',
      })
      try {
        const result = await activation.result
        if (result.stopReason !== 'completed' || result.structured === undefined) {
          throw new VerifyError(`the ${request.label} judge ended with "${result.stopReason}" and no usable answer`, 'VERIFY_JUDGE_FAILED')
        }
        return result.structured
      } finally {
        await activation.dispose()
      }
    },
  }
}

/** Service lookups behind {@link lookupPorts}; each returns `undefined` while the Cordis service is not mounted. */
export interface PortServices {
  /** `ctx.subprocess`, when mounted. */
  readonly subprocess: () => Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> | undefined
  /** `ctx.fs`, when mounted. */
  readonly fs: () => Pick<FileSystem, 'resolve' | 'readBytes'> | undefined
  /** `ctx.subagents`, when mounted. */
  readonly subagents: () => SubagentStarter | undefined
}

/** Settings {@link lookupPorts} reads. */
export interface PortSettings {
  /** Milliseconds a terminated process has to exit. */
  readonly processGraceMs: number
  /** Bytes of each process output stream retained from the tail. */
  readonly maxOutputBytes: number
  /** Largest file read, in bytes. */
  readonly maxFileBytes: number
  /** Registered subagent provider that runs judges in this process. */
  readonly subagentProvider: string
}

function unavailable(service: string): Promise<never> {
  return Promise.reject(new VerifyError(`ctx.${service} is not mounted, so this verifier cannot run`, 'VERIFY_SERVICE_UNAVAILABLE'))
}

/**
 * Build the three ports over Cordis services that are looked up at call time, so a service that is not mounted
 * fails only the verifiers that need it.
 * @param services - lookups of `ctx.subprocess`, `ctx.fs`, and `ctx.subagents`.
 * @param settings - process limits, file bound, and judge provider.
 * @returns process runner, file reader, and judge.
 */
export function lookupPorts(services: PortServices, settings: PortSettings): { process: ProcessPort; files: FilePort; judge: JudgePort } {
  return {
    process: {
      run: (request) => {
        const subprocess = services.subprocess()
        return subprocess === undefined ? unavailable('subprocess') : processPortOver(subprocess, { graceMs: settings.processGraceMs, maxOutputBytes: settings.maxOutputBytes }).run(request)
      },
    },
    files: {
      readText: (path, cwd, signal) => {
        const fs = services.fs()
        return fs === undefined ? unavailable('fs') : filePortOver(fs, settings.maxFileBytes).readText(path, cwd, signal)
      },
    },
    judge: {
      judge: (request) => {
        const subagents = services.subagents()
        return subagents === undefined ? unavailable('subagents') : judgePortOver(subagents, settings.subagentProvider).judge(request)
      },
    },
  }
}
