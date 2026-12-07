/** Default CPython resolution through `uv python find`, with typed failures that name the install command. */

import { execFileSync } from 'node:child_process'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { assertNever } from '@moonweaveai/cantilune-util-values'

/** The CPython minor version the repository provisions with `uv python install`. */
export const MANAGED_PYTHON_VERSION = '3.12'

/** Fixed bound for the `uv python find` call; it must not hang plugin activation. */
const UV_FIND_TIMEOUT_MS = 5_000

/** Environment variables stripped before `uv python find` so active venvs, conda, or uv overrides cannot redirect discovery. */
const STRIPPED_UV_ENV_KEYS = new Set([
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'UV_PYTHON',
  'UV_PYTHON_PREFERENCE',
  'UV_SYSTEM_PYTHON',
  'UV_MANAGED_PYTHON',
  'UV_NO_MANAGED_PYTHON',
  'UV_PYTHON_DOWNLOADS',
  'UV_CONFIG_FILE',
  'UV_PROJECT',
  'UV_WORKING_DIR',
])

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
      return `uv found no managed CPython ${MANAGED_PYTHON_VERSION}; run \`uv python install ${MANAGED_PYTHON_VERSION}\` or set config.pythonBin to a CPython 3.10+ executable`
    case 'uv-failed':
      return `\`uv python find\` for managed CPython ${MANAGED_PYTHON_VERSION} failed (${detail}); run \`uv python install ${MANAGED_PYTHON_VERSION}\` or set config.pythonBin to a CPython 3.10+ executable`
    /* v8 ignore next -- Closed PythonInterpreterUnavailableReason union. */
    default: return assertNever(reason, 'PythonInterpreterUnavailableReason')
  }
}

/** Outcome of one `uv python find` invocation. */
export type UvFindOutcome =
  | { readonly kind: 'spawn-failed'; readonly code: string | undefined; readonly message: string }
  | { readonly kind: 'exited'; readonly status: number; readonly stdout: string; readonly stderr: string }

/** Runs `uv python find` for a managed CPython version and reports the raw outcome; replaceable in tests. */
export type UvFindRunner = (version: string) => UvFindOutcome

/** Build the child environment for `uv python find` without virtualenv or uv discovery overrides. */
function uvFindEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !STRIPPED_UV_ENV_KEYS.has(key)),
  )
}

/**
 * Resolve `bin` to one executable absolute path. A basename searches the
 * current process `PATH`, skipping empty and relative entries so lookup never
 * resolves against the working directory. An absolute path is verified in
 * place, and an explicitly relative path is resolved against the current
 * working directory. When no candidate is an executable regular file,
 * `undefined` is returned so callers never fall back to `execvp` default paths.
 * @param bin - executable absolute path, relative path, or bare command name.
 * @returns an absolute path when resolvable, else `undefined`.
 */
export function resolvePythonBin(bin: string): string | undefined {
  const executableFile = (candidate: string): string | undefined => {
    try {
      accessSync(candidate, fsConstants.X_OK)
      return statSync(candidate).isFile() ? candidate : undefined
    } catch {
      // Missing, inaccessible, and non-stat-able candidates are ordinary
      // lookup misses; callers report the final load error.
      return undefined
    }
  }
  if (isAbsolute(bin)) return executableFile(bin)
  if (bin.includes('/')) return executableFile(resolve(bin))
  const path = process.env.PATH
  /* v8 ignore next -- PATH is set in every environment the runtime boots in; the guard is defensive. */
  if (path === undefined) return undefined
  for (const dir of path.split(delimiter)) {
    // Empty PATH segments (`::`, implicitly CWD on POSIX) and relative
    // segments (`bin` or `.`) are skipped so a bare name never resolves
    // against a working or world-writable directory.
    if (dir === '' || !isAbsolute(dir)) continue
    const executable = executableFile(join(dir, bin))
    if (executable !== undefined) return executable
  }
  return undefined
}

/**
 * Spawns the absolute `uv` resolved from absolute `PATH` entries, restricted to
 * uv-managed installations with `cwd: '/'` and scrubbed env.
 */
export const runUvFind: UvFindRunner = (version) => {
  const uvBin = resolvePythonBin('uv')
  if (uvBin === undefined) {
    return { kind: 'spawn-failed', code: 'ENOENT', message: 'uv is not on PATH' }
  }
  try {
    const stdout = execFileSync(uvBin, [
      'python',
      'find',
      '--system',
      '--managed-python',
      '--no-project',
      '--no-config',
      '--no-python-downloads',
      version,
    ], {
      cwd: '/',
      env: uvFindEnvironment(),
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
      return { kind: 'exited', status: failure.status, stdout: '', stderr: String(failure.stderr) }
    }
    return { kind: 'spawn-failed', code: failure.code, message: failure.message }
  }
}

/**
 * Locate the uv-managed CPython 3.12 interpreter provisioned by `uv python install 3.12`.
 * Never falls back to a system interpreter or workspace virtual environment.
 * @param run - the `uv python find` runner; defaults to the real `uv` on `PATH`.
 * @returns the absolute interpreter path `uv` reported.
 * @throws PythonInterpreterUnavailableError when `uv` is missing, reports no managed 3.12, returns a non-absolute path, or fails.
 */
export function resolveManagedPython(run: UvFindRunner = runUvFind): string {
  const outcome = run(MANAGED_PYTHON_VERSION)
  if (outcome.kind === 'spawn-failed') {
    throw new PythonInterpreterUnavailableError(outcome.code === 'ENOENT' ? 'uv-missing' : 'uv-failed', outcome.message)
  }
  if (outcome.status !== 0) {
    // `uv python find` exits 2 when no matching managed interpreter is installed.
    const detail = outcome.stderr.trim()
    throw new PythonInterpreterUnavailableError(outcome.status === 2 ? 'python-not-installed' : 'uv-failed', detail === '' ? `exit status ${outcome.status}` : detail)
  }
  const path = outcome.stdout.trim()
  if (path === '') throw new PythonInterpreterUnavailableError('python-not-installed', 'empty output')
  if (!isAbsolute(path)) {
    throw new PythonInterpreterUnavailableError('uv-failed', `uv reported a non-absolute path: ${JSON.stringify(path)}`)
  }
  return path
}
