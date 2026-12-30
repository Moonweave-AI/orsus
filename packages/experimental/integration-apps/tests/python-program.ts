/** Locate an executable Python interpreter on `PATH` for integration-app tests. */

import { spawnSync } from 'node:child_process'

/**
 * Find the first Python executable on `PATH` that exits with status 0 for `--version`.
 * Tries `python` before `python3` on Windows (where `python3` can be a Microsoft Store placeholder)
 * and `python3` before `python` on other platforms. Throws an error when neither program works.
 * @returns Executable name (`python3` or `python`) ready for child-process execution.
 */
export function findPythonProgram(): string {
  const candidates = process.platform === 'win32'
    ? ['python', 'python3'] as const
    : ['python3', 'python'] as const
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true })
    if (result.error === undefined && result.status === 0) return candidate
  }
  throw new Error(
    `Could not find a working Python interpreter on PATH (tried ${candidates.join(', ')} with --version).`,
  )
}
