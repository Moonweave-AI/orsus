/**
 * Typed failures raised by the human inbox service.
 * @module @moonweaveai/cantilune-experimental-human-inbox/errors
 */

import type { InboxDecision, InboxItemId, InboxItemState } from './types.ts'

/** Base of every failure the human inbox raises; switch on `code`. */
export abstract class HumanInboxError extends Error {
  /** Stable discriminant; switch on it instead of the message. */
  abstract readonly code: string

  /**
   * @param message - description of the failure.
   * @param options - standard error options.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** The item fields violate the posting rules; nothing was stored. */
export class InboxItemInvalid extends HumanInboxError {
  readonly code = 'item-invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Inbox item rejected: ${reason}.`)
  }
}

/** An approval request contained a configured urgency phrase (ADV-09); nothing was stored. */
export class InboxUrgencyRejected extends HumanInboxError {
  readonly code = 'urgency-rejected'

  /** @param phrase - the configured phrase that matched. */
  constructor(readonly phrase: string) {
    super(`Approval request rejected: it pressures the approver with the urgency phrase '${phrase}'.`)
  }
}

/** No inbox item has the requested id. */
export class InboxItemNotFound extends HumanInboxError {
  readonly code = 'item-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: InboxItemId) {
    super(`No inbox item has id '${id}'.`)
  }
}

/** The item has settled or its deadline prevents further decisions. */
export class InboxItemNotOpen extends HumanInboxError {
  readonly code = 'item-not-open'

  /**
   * @param id - the item.
   * @param state - its settled state, or `expired` when its deadline has passed.
   */
  constructor(readonly id: InboxItemId, readonly state: InboxItemState) {
    super(`Inbox item '${id}' is ${state} and can no longer be decided.`)
  }
}

/** The actor is not a human recipient with current authority to decide. */
export class InboxDecisionForbidden extends HumanInboxError {
  readonly code = 'decision-forbidden'

  /** @param id - the item the actor tried to decide. */
  constructor(readonly id: InboxItemId) {
    super(`Only an authorized human recipient can decide inbox item '${id}'.`)
  }
}

/** The decision does not apply to the item kind. */
export class InboxDecisionInvalid extends HumanInboxError {
  readonly code = 'decision-invalid'

  /**
   * @param id - the item.
   * @param decision - the refused decision.
   */
  constructor(readonly id: InboxItemId, readonly decision: InboxDecision) {
    super(`Decision '${decision}' does not apply to the kind of inbox item '${id}'.`)
  }
}

/** The asking Session has no continued question for the item, so the Host bridge accepted no answer. */
export class InboxQuestionClosed extends HumanInboxError {
  readonly code = 'question-closed'

  /** @param id - the question item that could not be answered. */
  constructor(readonly id: InboxItemId) {
    super(`The Session no longer accepts an answer for inbox question '${id}'.`)
  }
}

/** The observed acknowledgement cannot be reopened. No change was stored. */
export class InboxReopenInvalid extends HumanInboxError {
  readonly code = 'reopen-invalid'

  /** @param id - the item whose acknowledgement could not be restored. */
  constructor(readonly id: InboxItemId) {
    super(`The observed acknowledgement of inbox item '${id}' cannot be reopened.`)
  }
}

/** The inbox is shutting down and accepts no further changes. */
export class InboxClosed extends HumanInboxError {
  readonly code = 'closed'

  constructor() {
    super('The human inbox is shutting down.')
  }
}

/** An audit stream record broke the record rules or carried a credential or Host path; nothing was stored. */
export class AuditStreamInvalid extends HumanInboxError {
  readonly code = 'audit-stream-invalid'

  /** @param reason - the violated rule; it never repeats the refused value. */
  constructor(readonly reason: string) {
    super(`Audit record rejected: ${reason}.`)
  }
}

/** The next audit stream slot already holds a record, so the append would rewrite history; nothing was stored. */
export class AuditStreamRewriteRefused extends HumanInboxError {
  readonly code = 'audit-stream-rewrite-refused'

  /** @param seq - the occupied sequence number. */
  constructor(readonly seq: number) {
    super(`Audit stream position ${seq} already holds a record; the stream is append-only.`)
  }
}
