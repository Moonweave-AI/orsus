/**
 * Runs Git on the Host for the local provider. Repository hooks, the file system monitor, and prompts are off.
 * @module
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-subprocess'

/** Outcome of one Git command. */
export interface GitResult {
  /** Exit code; -1 when a signal ended the process. */
  readonly code: number
  /** Output, cut at the limit. */
  readonly stdout: string
  /** Error output. */
  readonly stderr: string
  /** True when the output was larger than the limit. */
  readonly truncated: boolean
}

/** Runs one Git command in a directory. */
export type GitRunner = (cwd: string, args: readonly string[], signal: AbortSignal) => Promise<GitResult>

/** Options every command starts with: no program that a repository configures runs, and paths are not quoted. */
export const GIT_OPTIONS = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false',
  '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicprefix=false',
] as const

/**
 * Bind Git to the Host's subprocess service.
 * @param ctx - context with `subprocess`.
 * @param bounds - executable, deadline, and largest output.
 * @returns the runner.
 */
export function gitRunner(ctx: Context,
  bounds: { readonly command: string; readonly timeoutMs: number; readonly maxBytes: number }): GitRunner {
  return async (cwd, args, signal) => {
    const executable = await ctx.subprocess.resolveExecutable(bounds.command, undefined, signal)
    const handle = ctx.subprocess.spawn({
      argv: [executable, ...GIT_OPTIONS, ...args],
      cwd,
      stdio: { stdin: 'ignore', stdout: { maxBytes: bounds.maxBytes }, stderr: { maxBytes: 65_536 } },
      graceMs: 2_000,
      signal: AbortSignal.any([signal, AbortSignal.timeout(bounds.timeoutMs)]),
    })
    const outcome = await handle.done
    const out = handle.collected.stdout?.readFrom(0)
    signal.throwIfAborted()
    return {
      code: outcome.exitCode ?? -1,
      stdout: out?.text ?? '',
      stderr: handle.collected.stderr?.readFrom(0).text ?? '',
      truncated: out?.lossy === true,
    }
  }
}
