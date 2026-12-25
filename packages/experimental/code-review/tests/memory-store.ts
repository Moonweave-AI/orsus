/** Records of local branches held in memory. */

import type { BranchRecord, ReviewStore } from '../src/store.ts'

export function memoryStore(): ReviewStore {
  const rows = new Map<string, Map<string, BranchRecord>>()
  const empty: BranchRecord = { threads: [], activity: [], reviewers: [], labels: [], sessions: [] }
  return {
    read: (repository, branch) => rows.get(repository)?.get(branch) ?? empty,
    branches: repository => [...rows.get(repository) ?? []],
    change(repository, branch, apply) {
      const owned = rows.get(repository) ?? new Map<string, BranchRecord>()
      rows.set(repository, owned.set(branch, apply(owned.get(branch) ?? empty)))
      return Promise.resolve()
    },
  }
}
