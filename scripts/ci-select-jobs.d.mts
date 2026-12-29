/** Selected CI job flags and targeted unit-test list produced by `scripts/ci-select-jobs.mjs`. */
export interface CiJobSelection {
  readonly full: boolean
  readonly static_job: boolean
  readonly static_code: boolean
  readonly static_docs: boolean
  readonly build: boolean
  readonly unit_mode: 'full' | 'targeted' | 'none'
  readonly unit_targets: string
  readonly python: boolean
  readonly computer_e2e: boolean
  readonly windows_host: boolean
  readonly windows_smoke: boolean
}

/** Return the fail-safe full CI selection with every job enabled. */
export function fullSelection(): CiJobSelection

/**
 * Compute the minimal sound CI job matrix for changed repository paths.
 * @param changedFiles - Repository-relative POSIX paths, or `null` when diffing is unavailable.
 * @param eventName - GitHub Actions event name (`pull_request`, `push`, `workflow_dispatch`).
 * @param fileExists - Predicate checking whether a changed spec file still exists on disk.
 * @returns Job activation flags and targeted vitest JSON array when applicable.
 */
export function selectCiJobs(
  changedFiles: readonly string[] | null,
  eventName?: string,
  fileExists?: (path: string) => boolean,
): CiJobSelection
