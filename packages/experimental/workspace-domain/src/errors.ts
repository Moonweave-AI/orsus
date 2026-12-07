/**
 * Typed failures of the workspace domain. A request problem is an {@link ActResult}; these errors cover action
 * authors and states the caller cannot repair by changing the request.
 * @module @moonweaveai/cantilune-experimental-workspace-domain/errors
 */

import type { EntityRef, I18nText } from './types.ts'

/**
 * Thrown by an action's `plan` or `apply` when the request cannot be carried out; the domain returns it as an
 * `invalid` result. Nothing may have changed when `apply` throws it.
 */
export class WorkspaceActionInvalid extends Error {
  override readonly name = 'WorkspaceActionInvalid'

  /** @param reason - text the client renders to the member. */
  constructor(readonly reason: I18nText) {
    super(reason.key)
  }
}

/**
 * Thrown by an action's `plan` when the actor may never run the action on this target, such as an agent that changes
 * autonomy; the domain writes a refused activity row naming the target and returns a `forbidden` result.
 */
export class WorkspaceActionForbidden extends Error {
  override readonly name = 'WorkspaceActionForbidden'

  /**
   * @param reason - text the client renders to the member.
   * @param target - entity the refused action named, for the activity row.
   * @param text - past-tense line of what was attempted, for the activity row.
   */
  constructor(readonly reason: I18nText, readonly target: EntityRef, readonly text: I18nText) {
    super(reason.key)
  }
}

/** A kind was queried that no owner registered. */
export class WorkspaceKindUnknown extends Error {
  override readonly name = 'WorkspaceKindUnknown'

  /** @param kind - the unknown kind name. */
  constructor(readonly kind: string) {
    super(`no owner registered the workspace kind '${kind}'`)
  }
}

/**
 * An action changed its entities, or handed itself to approval, but its activity row could not be written. The change
 * stands and was published; the log lacks the entry, so it has no undo. The caller must treat the outcome as done and
 * unrecorded.
 */
export class WorkspaceActivityLost extends Error {
  override readonly name = 'WorkspaceActivityLost'

  /**
   * @param action - the action that applied.
   * @param cause - the ledger failure.
   */
  constructor(readonly action: string, cause: unknown) {
    super(`action '${action}' took effect but its activity row was not written`, { cause })
  }
}
