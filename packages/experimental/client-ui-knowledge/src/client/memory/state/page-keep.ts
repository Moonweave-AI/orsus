/** The last memory page each member saw, so that opening it again shows it at once. */
import type { MemoryExplorerMentalModel, MemoryExplorerSnapshot } from '../../../types.ts'
import type { KnowledgePort } from '../../port.ts'

/** The unfiltered page as last read. */
export interface KeptMemoryPage {
  readonly snapshot: MemoryExplorerSnapshot
  readonly details: MemoryExplorerSnapshot | null
  readonly models: readonly MemoryExplorerMentalModel[]
}

/** Kept pages of one plugin instance. */
export interface MemoryPageKeep {
  get(port: KnowledgePort, lease: AbortSignal): KeptMemoryPage | undefined
  set(port: KnowledgePort, lease: AbortSignal, page: KeptMemoryPage): void
  delete(lease: AbortSignal): void
}

/**
 * Keep pages by member access lease: another person or Space has another lease, and a revoked lease reads nothing.
 * @returns the store; an unused lease releases its page with it.
 */
export function createMemoryPageKeep(): MemoryPageKeep {
  const pages = new WeakMap<AbortSignal, { readonly port: KnowledgePort; readonly page: KeptMemoryPage }>()
  return {
    get(port, lease) {
      const kept = pages.get(lease)
      return lease.aborted || kept?.port !== port ? undefined : kept.page
    },
    set(port, lease, page) { if (!lease.aborted) pages.set(lease, { port, page }) },
    delete(lease) { pages.delete(lease) },
  }
}
