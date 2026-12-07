/** In-memory ledger store for service tests. */

import type { WorkspaceActor } from '@moonweaveai/cantilune-experimental-workspace-domain'
import type { LedgerStore, StoredLedger } from '../src/ledger/store.ts'
import type { LedgerEntry, LedgerEntryId } from '../src/ledger/types.ts'

/** A {@link LedgerStore} that keeps entries and acknowledgements in memory. */
export class MemoryStore implements LedgerStore {
  readonly entries: LedgerEntry[] = []
  readonly acked = new Map<LedgerEntryId, string[]>()
  unreadable = 0

  list(_actor: WorkspaceActor, limit: number): Promise<StoredLedger> {
    return Promise.resolve({ entries: this.entries.slice(0, limit), acknowledged: this.acked, unreadable: this.unreadable })
  }

  add(_actor: WorkspaceActor, entries: readonly LedgerEntry[]): Promise<void> {
    this.entries.push(...entries)
    return Promise.resolve()
  }

  acknowledge(_actor: WorkspaceActor, ref: LedgerEntryId, key: string): Promise<boolean> {
    if (!this.entries.some(entry => entry.id === ref)) return Promise.resolve(false)
    this.acked.set(ref, [...this.acked.get(ref) ?? [], key])
    return Promise.resolve(true)
  }
}
