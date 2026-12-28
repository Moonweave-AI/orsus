/**
 * Ask a command-line agent what it can do without blocking the Host: one probe per program file and question, shared
 * by concurrent callers and kept while the file is unchanged.
 *
 * @module @moonweaveai/orsus-subagent/cli-probe
 */

import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { scrubbedParentEnv } from '@moonweaveai/orsus-subprocess'

/** Answer of one probe; `exitCode` is `null` when the program did not end by itself (time limit, launch error). */
export interface CliProbeResult {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
}

/**
 * Run a short non-interactive command with the environment every CLI receives.
 * @param command - program to start.
 * @param args - its arguments.
 * @param options - time limit, cancellation and variables added over the scrubbed environment.
 * @returns the answer; it does not reject for a failing program.
 */
export function runCliProbe(
  command: string,
  args: readonly string[],
  options: {
    readonly timeoutMs: number
    readonly signal?: AbortSignal | undefined
    readonly env?: Readonly<Record<string, string>> | undefined
  },
): Promise<CliProbeResult> {
  return new Promise((resolveResult) => {
    const child = execFile(
      command,
      [...args],
      {
        timeout: options.timeoutMs,
        maxBuffer: 64 * 1024,
        // A version or sign-in check is the CLI's own code: no Orsus settings or credential-named variables.
        env: { ...scrubbedParentEnv(), ...options.env },
        windowsHide: true,
        ...options.signal === undefined ? {} : { signal: options.signal },
      },
      (error, stdout, stderr) => {
        const exitCode = error === null ? 0 : typeof error.code === 'number' ? error.code : null
        resolveResult({ exitCode, stdout, stderr })
      },
    )
    child.stdin?.end()
  })
}

/**
 * Identify the content of a program file.
 * @param file - path of the program.
 * @returns a value that changes with the file, `undefined` when there is no such file.
 */
export function cliFileStamp(file: string): string | undefined {
  try {
    const stats = statSync(file)
    return stats.isFile() ? `${String(stats.mtimeMs)}:${String(stats.size)}` : undefined
  } catch (_missing) {
    return undefined
  }
}

interface Pending {
  readonly answer: Promise<CliProbeResult>
  readonly stop: AbortController
  waiting: number
  settled: boolean
}

/** The kept and running probes of one owner. */
export class CliProbes {
  private readonly programs = new Map<string, { readonly stamp: string; readonly asked: Map<string, Pending> }>()

  /**
   * @param stamp - identifies the content of a program file; answers of a file without one are not kept.
   */
  constructor(readonly stamp: (file: string) => string | undefined = cliFileStamp) {}

  /**
   * Ask one question of one program.
   * @param program - the program file the answer belongs to.
   * @param args - what is asked.
   * @param run - starts the probe; its signal aborts when nobody waits for the answer any more.
   * @param signal - this caller's cancellation.
   * @param fresh - ask again although an answer is kept.
   * @returns the answer.
   */
  ask(
    program: string,
    args: readonly string[],
    run: (signal: AbortSignal) => Promise<CliProbeResult>,
    signal?: AbortSignal,
    fresh: boolean = false,
  ): Promise<CliProbeResult> {
    if (signal?.aborted === true) return Promise.reject(signal.reason as Error)
    const stamp = this.stamp(program)
    if (stamp === undefined) return run(signal ?? new AbortController().signal)
    let kept = this.programs.get(program)
    if (kept?.stamp !== stamp) {
      kept = { stamp, asked: new Map() }
      this.programs.set(program, kept)
    }
    const { asked } = kept
    const question = JSON.stringify(args)
    let pending = asked.get(question)
    if (pending === undefined || (fresh && pending.settled)) {
      const stop = new AbortController()
      const started: Pending = { answer: run(stop.signal), stop, waiting: 0, settled: false }
      const forget = (): void => {
        if (asked.get(question) === started) asked.delete(question)
      }
      started.answer.then(
        (answer) => {
          started.settled = true
          if (answer.exitCode === null) forget()
        },
        () => {
          started.settled = true
          forget()
        },
      )
      asked.set(question, started)
      pending = started
    }
    return this.wait(pending, () => {
      if (asked.get(question) === pending) asked.delete(question)
    }, signal)
  }

  private wait(pending: Pending, forget: () => void, signal: AbortSignal | undefined): Promise<CliProbeResult> {
    pending.waiting += 1
    if (signal === undefined) return pending.answer
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        pending.waiting -= 1
        if (pending.waiting === 0 && !pending.settled) {
          forget()
          pending.stop.abort(signal.reason)
        }
        reject(signal.reason as Error)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      void pending.answer.then(resolve, reject).finally(() => { signal.removeEventListener('abort', onAbort) })
    })
  }

  /** Forget every answer and stop the running probes. */
  clear(): void {
    for (const { asked } of this.programs.values()) {
      for (const pending of asked.values()) if (!pending.settled) pending.stop.abort()
    }
    this.programs.clear()
  }
}

/** A `--help` that fails this way names a subcommand the program does not have. */
const MISSING_SUBCOMMAND = /\b(?:unrecognized|unknown|invalid) (?:sub)?command\b/iu

/**
 * Start arguments of Codex's app-server from the answer of `codex app-server --help`.
 * @param help - that answer.
 * @returns the arguments (plain `app-server` when no transport flag is offered), or `undefined` when this Codex has no app-server.
 */
export function codexAppServerArgs(help: CliProbeResult): readonly string[] | undefined {
  const words = `${help.stdout}\n${help.stderr}`
  if (help.exitCode !== 0) return help.exitCode !== null && MISSING_SUBCOMMAND.test(words) ? undefined : ['app-server']
  if (/--stdio\b/u.test(words)) return ['app-server', '--stdio']
  if (/--listen\b/u.test(words)) return ['app-server', '--listen', 'stdio://']
  return ['app-server']
}
