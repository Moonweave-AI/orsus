/**
 * Parser of the per-file statistics of one `git diff`, shared by harness runs and Session worktrees.
 * @module @moonweaveai/orsus-subagent/git-diff-stat
 */

import type { HarnessDiffFile } from './harness-types.ts'

/** Changed files of a diff with their line totals. */
export interface GitDiffStat {
  readonly files: HarnessDiffFile[]
  readonly insertions: number
  readonly deletions: number
}

/**
 * Join `git diff --numstat` with `git diff --name-status`.
 * @param numstat - `--numstat` output; a binary file's `-` counts as 0 lines.
 * @param nameStatus - `--name-status` output of the same diff; a file it does not name counts as modified.
 * @returns the files in `--numstat` order and the summed line counts.
 */
export function parseGitDiffStat(numstat: string, nameStatus: string): GitDiffStat {
  const statusByPath = new Map<string, HarnessDiffFile['status']>()
  for (const line of nameStatus.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const code = trimmed[0]
    const path = trimmed.slice(trimmed.lastIndexOf('\t') + 1)
    if (code === 'A') statusByPath.set(path, 'added')
    else if (code === 'D') statusByPath.set(path, 'deleted')
    else if (code === 'R') statusByPath.set(path, 'renamed')
    else statusByPath.set(path, 'modified')
  }

  const files: HarnessDiffFile[] = []
  let insertions = 0
  let deletions = 0
  for (const line of numstat.split(/\r?\n/u)) {
    if (line.trim().length === 0) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    // A binary file's `-` does not parse and counts as 0.
    const ins = Number.parseInt(parts[0] as string, 10) || 0
    const del = Number.parseInt(parts[1] as string, 10) || 0
    const path = parts.slice(2).join('\t')
    insertions += ins
    deletions += del
    files.push({ path, insertions: ins, deletions: del, status: statusByPath.get(path) ?? 'modified' })
  }
  return { files, insertions, deletions }
}
