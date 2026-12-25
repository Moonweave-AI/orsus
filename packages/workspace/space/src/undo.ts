/**
 * Undo of recorded operations: a table of inverse operations and the refusal for a target that changed after the
 * operation. The registry reads the stored inverse of an activity row, runs it through its handler, and marks the row.
 * @module orsus-space/undo
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** The stored inverse of one recorded operation, with the identity the handler runs it under. */
export interface UndoCommand {
  readonly spaceId: string
  /** Member undoing the operation; the handler authorizes against this member's current permissions. */
  readonly actorId: string
  /** Request identity of the undo; it links the inverse to the activity row it reverses. */
  readonly requestId: string
  /** Inverse arguments stored with the activity row. */
  readonly input: JsonValue
  /** Integer revision the inverse expects, when the operation has one. */
  readonly expectedRevision: number | undefined
}

/** One inverse operation, run as an ordinary operation under the undoing member's permissions. */
export interface UndoHandler {
  /**
   * Refuse before anything is reserved or written when the member may not run the inverse or its target changed after
   * the recorded operation. A changed target rejects with a `page/revision-conflict` {@link SpaceStateError}; the
   * registry reports it as `activity/changed-since`.
   * @param command - stored inverse and undoing member.
   */
  check(command: UndoCommand): void
  /**
   * Run the inverse. It repeats the `check` conditions at its own commit, so a change that races the undo refuses too.
   * @param command - stored inverse and undoing member.
   * @param restate - replaces the stored inverse input of the row, which stays not undone. A handler that refuses after
   *   it changed its targets and put them back calls this so that a later undo compares against their present state.
   */
  run(command: UndoCommand, restate: (input: JsonValue) => Promise<void>): Promise<void>
}

/** Inverse operations by name. */
export class UndoOperations {
  private readonly handlers = new Map<string, UndoHandler>()

  /**
   * Add the handler of one inverse operation.
   * @param operation - stable name stored in the activity row's inverse.
   * @param handler - runs the inverse.
   * @returns an idempotent disposer that removes this registration if it is still current.
   * @throws Error when the name already has a handler.
   */
  register(operation: string, handler: UndoHandler): () => void {
    if (this.handlers.has(operation)) throw new Error(`undo operation '${operation}' is already registered`)
    this.handlers.set(operation, handler)
    return () => {
      if (this.handlers.get(operation) === handler) this.handlers.delete(operation)
    }
  }

  /**
   * Look up an inverse operation.
   * @param operation - name stored in the activity row's inverse.
   * @returns the handler, or undefined when no owner registered the operation.
   */
  get(operation: string): UndoHandler | undefined {
    return this.handlers.get(operation)
  }
}

/**
 * Read the page and complete page revision of a page inverse.
 * @param input - JSON stored with a `page.trash` or `page.untrash` inverse.
 * @returns the page id and optional {@link pageMutationRevision} the page must still have.
 * @throws Error when the stored input is not a page inverse.
 */
export function pageInverseInput(input: JsonValue): { readonly pageId: string; readonly expectedStateRevision: string | undefined } {
  if (input === null || typeof input !== 'object' || Array.isArray(input) || typeof input['pageId'] !== 'string') {
    throw new Error('the stored inverse has no page id')
  }
  const revision = input['expectedStateRevision']
  return { pageId: input['pageId'], expectedStateRevision: typeof revision === 'string' ? revision : undefined }
}
