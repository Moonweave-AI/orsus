import { describe } from 'vitest'
import { resolvePythonBin } from '../src/index.ts'
import { PythonInterpreterUnavailableError, resolveManagedPython } from '../src/interpreter.ts'

/** Result of probing the host's uv-managed CPython 3.12 once per test file. */
export type ManagedPythonProbe =
  | { readonly bin: string; readonly skipReason?: undefined }
  | { readonly bin: undefined; readonly skipReason: string }

/**
 * Probe the uv-managed CPython 3.12 interpreter once for a real-subprocess test file.
 * Returns the verified absolute path when provisioned, or the unavailable diagnostic so
 * suites skip with a clear reason instead of falling back to system `python3`.
 * @returns the verified path or skip reason.
 */
export function probeManagedPython(): ManagedPythonProbe {
  try {
    const managed = resolveManagedPython()
    const verified = resolvePythonBin(managed)
    if (verified === undefined) {
      return { bin: undefined, skipReason: `uv-managed CPython path ${JSON.stringify(managed)} is not an executable regular file` }
    }
    return { bin: verified }
  } catch (error: unknown) {
    if (error instanceof PythonInterpreterUnavailableError) {
      return { bin: undefined, skipReason: error.message }
    }
    throw error
  }
}

/**
 * Run `describe` when a uv-managed CPython 3.12 interpreter is provisioned, or skip it with the probe reason.
 * @param probe - result of {@link probeManagedPython}.
 * @param title - suite title.
 * @param fn - suite body.
 */
export function describeWithManagedPython(probe: ManagedPythonProbe, title: string, fn: () => void): void {
  if (probe.bin === undefined) {
    describe.skip(`${title} (skipped: ${probe.skipReason})`, fn)
  } else {
    describe(title, fn)
  }
}
