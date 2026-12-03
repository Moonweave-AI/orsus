/** Default CPython resolution through `uv python find`, with typed failures that name the install command. */

import { execFileSync } from 'node:child_process'

/** The CPython minor version the repository provisions with `uv python install`. */
export const MANAGED_PYTHON_VERSION = '3.12'

/** Fixed bound for the `uv python find` call; it must not hang plugin activation. */
const UV_FIND_TIMEOUT_MS = 5_000

/** Why {@link resolveManagedPython} could not produce an interpreter path. */
export type PythonInterpreterUnavailableReason = 'uv-missing' | 'python-not-installed' | 'uv-failed'

/** Typed load failure raised when the managed CPython interpreter cannot be located. */
export class PythonInterpreterUnavailableError extends Error {
  override readonly name = 'PythonInterpreterUnavailableError'

  /**
   * @param reason - which resolution step failed.
   * @param detail - the underlying diagnostic, already trimmed.
   */
  constructor(readonly reason: PythonInterpreterUnavailableReason, detail: string) {
    super(`dsh-ptc-runtime-python: ${describeReason(reason, detail)}`)
  }
}

function describeReason(reason: PythonInterpreterUnavailableReason, detail: string): string {
  switch (reason) {
    case 'uv-missing':
      return `no CPython ${MANAGED_PYTHON_VERSION} interpreter: \`uv\` is not on PATH; install uv, run \`uv python install ${MANAGED_PYTHON_VERSION}\`, or set config.pythonBin to a CPython 3.10+ executable`
    case 'python-not-installed':
      return `uv found no CPython ${MANAGED_PYTHON_VERSION}; run \`uv python install ${MANAGED_PYTHON_VERSION}\` or set config.pythonBin to a CPython 3.10+ executable`
    case 'uv-failed':
      return `\`uv python find ${MANAGED_PYTHON_VERSION}\` failed (${detail}); run \`uv python install ${MANAGED_PYTHON_VERSION}\` or set config.pythonBin to a CPython 3.10+ executable`
    default: {
      const unreachable: never = reason
      return unreachable
    }
  }
}

/** Outcome of one `uv python find` invocation. */
export type UvFindOutcome =
  | { readonly kind: 'spawn-failed'; readonly code: string | undefined; readonly message: string }
  | { readonly kind: 'exited'; readonly status: number; readonly stdout: string; readonly stderr: string }

/** Runs `uv python find <version>` and reports the raw outcome; replaceable in tests. */
export type UvFindRunner = (version: string) => UvFindOutcome

/** Spawns the real `uv` found on the caller's `PATH`. */
export const runUvFind: UvFindRunner = (version) => {
  try {
    const stdout = execFileSync('uv', ['python', 'find', version], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: UV_FIND_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
    })
    return { kind: 'exited', status: 0, stdout, stderr: '' }
  } catch (error: unknown) {
    const failure = error as NodeJS.ErrnoException & { status?: number | null; stderr?: string | Buffer }
    if (typeof failure.status === 'number') {
      return { kind: 'exited', status: failure.status, stdout: '', stderr: String(failure.stderr ?? '') }
    }
    return { kind: 'spawn-failed', code: failure.code, message: failure.message }
  }
}

/**
 * Locate the CPython 3.12 interpreter that `uv python install 3.12` provisions.
 * Never falls back to the system `python3`.
 * @param run - the `uv python find` runner; defaults to the real `uv` on `PATH`.
 * @returns the interpreter path `uv` reported (an absolute path).
 * @throws PythonInterpreterUnavailableError when `uv` is missing, reports no 3.12, or fails.
 */
export function resolveManagedPython(run: UvFindRunner = runUvFind): string {
  const outcome = run(MANAGED_PYTHON_VERSION)
  if (outcome.kind === 'spawn-failed') {
    throw new PythonInterpreterUnavailableError(outcome.code === 'ENOENT' ? 'uv-missing' : 'uv-failed', outcome.message)
  }
  if (outcome.status !== 0) {
    // `uv python find` exits 2 when no matching interpreter is installed.
    const detail = outcome.stderr.trim()
    throw new PythonInterpreterUnavailableError(outcome.status === 2 ? 'python-not-installed' : 'uv-failed', detail === '' ? `exit status ${outcome.status}` : detail)
  }
  const path = outcome.stdout.trim()
  if (path === '') throw new PythonInterpreterUnavailableError('python-not-installed', 'empty output')
  return path
}
