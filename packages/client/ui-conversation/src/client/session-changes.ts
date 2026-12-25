/** The view of a Session's changes, supplied by the plugin that draws one. */

import type { SessionId } from '@moonweaveai/orsus-session/types'

/** One file of a Turn's recorded changes. */
export interface RecordedTurnFile {
  /** Path as the record displays it. */
  readonly path: string
  readonly added: number
  readonly deleted: number
}

/** One file's recorded Turn-start to Turn-end comparison, or why it has no text. */
export type RecordedTurnDifference =
  | { readonly kind: 'binary' | 'oversized' }
  | {
    readonly kind: 'text'
    readonly hunks: readonly {
      readonly oldStart: number
      readonly oldLines: number
      readonly newStart: number
      readonly newLines: number
      /** Unified-diff lines, each starting with a space, `+` or `-`. */
      readonly lines: readonly string[]
    }[]
  }

/** The recorded changes of one Turn: its coordinates and the reads of what was recorded. */
export interface RecordedTurnChanges {
  /** Sequence of the event that announced the record. */
  readonly seq: number
  readonly turn: number
  /**
   * Read the changed files.
   * @returns the files, or null once the Host no longer serves the record.
   */
  files(): Promise<readonly RecordedTurnFile[] | null>
  /**
   * Read one file's comparison.
   * @param index - the file's position in {@link files}.
   * @returns the comparison, or null once the Host no longer serves it; rejects when the read fails.
   */
  difference(index: number): Promise<RecordedTurnDifference | null>
}

/** Opens a Session's changes wherever the composed product shows them. */
export interface SessionChangesViews {
  /**
   * Register the view that shows a Session's changes; the latest registration is used.
   * Returning `false` declines the request so the caller can fall back to its own tab.
   * @param show - Opens the view for one Session's current changes, or for one Turn's recorded changes when given.
   * @returns a disposer that withdraws the registration.
   */
  provide(show: (sessionId: SessionId, turn?: RecordedTurnChanges) => void | boolean): () => void
  /**
   * Show a Session's changes in the registered view.
   * @param sessionId - Session whose changes are wanted.
   * @param turn - one Turn's recorded changes; omitted for the Session's current changes.
   * @returns false when no view is registered or the registered view declined, so the caller opens its own.
   */
  show(sessionId: SessionId, turn?: RecordedTurnChanges): boolean
}

/** The registry behind `ctx.conversation.changesViews` (one per controller). */
export class SessionChangesRegistry implements SessionChangesViews {
  private readonly views: Array<(sessionId: SessionId, turn?: RecordedTurnChanges) => void | boolean> = []

  /** @inheritdoc */
  provide(show: (sessionId: SessionId, turn?: RecordedTurnChanges) => void | boolean): () => void {
    this.views.push(show)
    return () => {
      const index = this.views.indexOf(show)
      if (index >= 0) this.views.splice(index, 1)
    }
  }

  /** @inheritdoc */
  show(sessionId: SessionId, turn?: RecordedTurnChanges): boolean {
    const view = this.views.at(-1)
    if (view === undefined) return false
    return (turn === undefined ? view(sessionId) : view(sessionId, turn)) !== false
  }
}
