/** Shared point-in-time Host inventory for native Cantilune plugin cards. */
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { PluginInventorySnapshot } from '@moonweaveai/dsh-api-remotes/client'

/** Native Loader modules with an official Plugins page. */
export const GROUPS = ['space', 'content', 'work', 'agency'] as const
/** One independently composed native tool group. */
export type CantilunePluginGroup = typeof GROUPS[number]
/** One genuine Host Loader row. */
export type NativePluginEntry = PluginInventorySnapshot['entries'][number]
/** Visible loading and failure states never retain an implied active state. */
export type NativePluginInventoryState =
  | { readonly status: 'loading'; readonly snapshot: PluginInventorySnapshot | null }
  | { readonly status: 'failed'; readonly snapshot: PluginInventorySnapshot | null }
  | { readonly status: 'ready'; readonly snapshot: PluginInventorySnapshot }

/**
 * Select actual configured rows for one native module, including disabled duplicates.
 * @param state - most recently completed Host inventory read.
 * @param group - independently composed capability group.
 * @returns matching Loader rows, without synthesizing absent entries.
 */
export function nativePluginEntries(state: NativePluginInventoryState, group: CantilunePluginGroup): readonly NativePluginEntry[] {
  return state.snapshot !== null ? state.snapshot.entries.filter(entry =>
    entry.moduleName === `@moonweaveai/dsh-cantilune-tools/${group}`) : []
}

/** Summary states derived from actual Loader enablement and Fiber phases. */
export type NativePluginStatus = 'loading' | 'unavailable' | 'notConfigured' | 'disabled' | 'active'
  | 'starting' | 'failed' | 'unloading' | 'inactive'

/**
 * Resolve group status without treating enablement as proof of an active Fiber.
 * @param state - current inventory request state.
 * @param group - native group whose rows are summarized.
 * @returns a conservative status for the matching effective entries.
 */
export function nativePluginStatus(state: NativePluginInventoryState, group: CantilunePluginGroup): NativePluginStatus {
  if (state.status === 'loading') return 'loading'
  if (state.status === 'failed') return 'unavailable'
  const entries = nativePluginEntries(state, group)
  if (entries.length === 0) return 'notConfigured'
  const enabled = entries.filter(entry => entry.enabled)
  if (enabled.length === 0) return 'disabled'
  if (enabled.some(entry => entry.fiberPhase === 'failed')) return 'failed'
  if (enabled.every(entry => entry.fiberPhase === 'active')) return 'active'
  if (enabled.some(entry => entry.fiberPhase === 'unloading')) return 'unloading'
  if (enabled.some(entry => entry.fiberPhase === 'pending' || entry.fiberPhase === 'loading')) return 'starting'
  return 'inactive'
}

/** Latest-request ownership prevents stale reads and late disposal writes. */
export class NativePluginInventoryController {
  /** Shared card snapshot; the slot renderer binds its selector hook. */
  readonly state = createSnapshotStore<NativePluginInventoryState>({ status: 'loading', snapshot: null })
  private generation = 0
  private disposed = false

  /** @param list - authenticated Host inventory read. */
  constructor(private readonly list: () => Promise<PluginInventorySnapshot>) {}

  /** Read current Host status; unavailable reads remain visibly unavailable. */
  async reload(): Promise<void> {
    if (this.disposed) return
    const generation = ++this.generation
    const snapshot = this.state.getSnapshot().snapshot
    this.state.set({ status: 'loading', snapshot })
    try {
      const snapshot = await this.list()
      if (generation === this.generation) this.state.set({ status: 'ready', snapshot })
    } catch (_error) {
      // The page owns the actionable failure and retry; a failed read supplies no lifecycle facts.
      if (generation === this.generation) this.state.set({ status: 'failed', snapshot })
    }
  }

  /** Invalidate in-flight reads before the card registrations leave. */
  dispose(): void { this.disposed = true; this.generation++ }
}
