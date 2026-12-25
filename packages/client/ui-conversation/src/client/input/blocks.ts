/**
 * Composer blocks: the one way another plugin stops a session's input.
 *
 * The composer cannot read the plugins that would know — the dependency runs
 * ui-model-selection → ui-conversation, never back — so a blocker pushes here and the
 * bar reads its own session's store. A block carries the localized reason it
 * exists, because the plugin that raised it owns that copy; the composer only
 * knows how to render an inert textarea with a placeholder, exactly as it
 * already does for a session with no workspace.
 *
 * This is an affordance, not enforcement: the Host refuses a prompt it cannot
 * route regardless of what any client disables.
 */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ComposerBlock, ComposerBlocks } from '../contract/composer-blocks.ts'

/** The per-session composer-block registry (one instance per plugin fiber). */
export class ComposerBlockRegistry implements ComposerBlocks {
  private readonly stores = new Map<SessionId, SnapshotStore<ComposerBlock | undefined>>()
  private readonly sessionBlocks = new Map<SessionId, ComposerBlock>()
  private readonly sharedBlocks = new Set<ComposerBlock>()

  /** @inheritdoc */
  guard(block: ComposerBlock): () => void {
    const owned = { ...block }
    this.sharedBlocks.add(owned)
    this.refresh()
    return () => { if (this.sharedBlocks.delete(owned)) this.refresh() }
  }

  /** @inheritdoc */
  set(sessionId: SessionId, block: ComposerBlock | undefined): void {
    if (this.sessionBlocks.get(sessionId)?.reason === block?.reason) return
    if (block === undefined) this.sessionBlocks.delete(sessionId)
    else this.sessionBlocks.set(sessionId, block)
    this.storeFor(sessionId).set(this.resolve(sessionId))
  }

  /** @inheritdoc */
  storeFor(sessionId: SessionId): SnapshotStore<ComposerBlock | undefined> {
    const existing = this.stores.get(sessionId)
    if (existing !== undefined) return existing
    const created = createSnapshotStore(this.resolve(sessionId))
    this.stores.set(sessionId, created)
    return created
  }

  /** @inheritdoc */
  forget(sessionId: SessionId): void {
    this.stores.delete(sessionId)
    this.sessionBlocks.delete(sessionId)
  }

  private resolve(sessionId: SessionId): ComposerBlock | undefined {
    return [...this.sharedBlocks].find(block => block.exceptSessions?.includes(sessionId) !== true)
      ?? this.sessionBlocks.get(sessionId)
  }

  private refresh(): void {
    for (const [id, store] of this.stores) store.set(this.resolve(id))
  }
}
