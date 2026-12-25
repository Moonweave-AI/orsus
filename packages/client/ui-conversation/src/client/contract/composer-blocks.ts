import type { SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** Why one session's composer is inert. */
export interface ComposerBlock {
  /** Localized placeholder owned by the plugin that raised the block. */
  readonly reason: string
  /** The member may not stop a running turn either: every stop control and the stop shortcut are off. */
  readonly lockStop?: boolean
  /** Sessions a shared block leaves usable. A per-Session block ignores this. */
  readonly exceptSessions?: readonly string[]
}

/** The registry face other plugins reach through `ctx.conversation.blocks`. */
export interface ComposerBlocks {
  /**
   * Disable every composer the block does not except, until a shared prerequisite is restored.
   * @param block - Localized reason for the disabled composers.
   * @returns Disposer for this block.
   */
  guard(block: ComposerBlock): () => void
  /**
   * Raise or clear this session's block.
   * @param sessionId - Session whose composer is affected.
   * @param block - Block to raise, or undefined to clear it.
   */
  set(sessionId: SessionId, block: ComposerBlock | undefined): void
  /**
   * Resolve the observable block state for one Session.
   * @param sessionId - Session to observe.
   * @returns Identity-stable block store.
   */
  storeFor(sessionId: SessionId): SnapshotStore<ComposerBlock | undefined>
  /**
   * Drop one Session's store.
   * @param sessionId - Session being released.
   */
  forget(sessionId: SessionId): void
}
