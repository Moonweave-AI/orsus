/**
 * Typed autonomy failures and the codes of tool denials.
 * @module @moonweaveai/orsus-experimental-autonomy/errors
 */

/** Base of every failure the autonomy plugin raises on purpose. */
export abstract class AutonomyError extends Error {
  /** Stable discriminant; switch on it instead of parsing `message`. */
  abstract readonly code: string

  /**
   * @param message - display text naming the operation and the safe next step.
   * @param options - standard error options.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** A second inbox provider tried to register. The first stays active. */
export class AutonomyInboxConflict extends AutonomyError {
  readonly code = 'inbox-conflict'

  constructor() {
    super('An autonomy inbox provider is already registered; dispose it before registering another.')
  }
}

/** A configured merge/deploy pattern is not a valid regular expression. Nothing was loaded. */
export class AutonomyConfigInvalid extends AutonomyError {
  readonly code = 'config-invalid'

  /**
   * @param pattern - the offending `mergeDeployPatterns` entry.
   * @param cause - the `RegExp` syntax error.
   */
  constructor(readonly pattern: string, cause: unknown) {
    super(`Invalid mergeDeployPatterns entry '${pattern}'; write a valid regular expression.`, { cause })
  }
}

/** The resident plugin was loaded without `requireToolPolicy: true`, so no body-time policy seat exists. Nothing was loaded. */
export class AutonomyPolicySeatMissing extends AutonomyError {
  readonly code = 'policy-seat-missing'

  constructor() {
    super("Resident tool policy is not mounted; set 'requireToolPolicy: true' on the resident plugin so resident tool calls cannot run without autonomy.")
  }
}

/** A deferred action or report has no human recipient. Nothing was posted. */
export class AutonomyNoRecipient extends AutonomyError {
  readonly code = 'no-recipient'

  /** @param resident - resident whose charter escalation and the configured fallback name no human. */
  constructor(readonly resident: string) {
    super(`Resident '${resident}' has no human recipient; name a human in its charter escalation or set fallbackApprovers.`)
  }
}

/** A memory confirmation was requested while no inbox provider with confirmation support is registered. Nothing was posted. */
export class AutonomyMemoryConfirmationUnavailable extends AutonomyError {
  readonly code = 'memory-confirmation-unavailable'

  /** @param resident - resident whose fact needed a human confirmation. */
  constructor(readonly resident: string) {
    super(`Resident '${resident}' asked for a human to confirm a fact, but no inbox is available; load the human inbox or store the fact without verification.`)
  }
}

/** An approved memory confirmation arrived while no handler is registered; the fact stays unverified although the item is approved. */
export class AutonomyMemoryConfirmationUnhandled extends AutonomyError {
  readonly code = 'memory-confirmation-unhandled'

  /**
   * @param resident - resident whose fact was approved.
   * @param itemId - the approved inbox item.
   */
  constructor(readonly resident: string, readonly itemId: string) {
    super(`Inbox item '${itemId}' confirmed a fact of resident '${resident}', but no memory confirmation handler is registered, so the fact stays unverified.`)
  }
}

/** A second memory confirmation handler tried to register. The first stays active. */
export class AutonomyMemoryConfirmationConflict extends AutonomyError {
  readonly code = 'memory-confirmation-conflict'

  constructor() {
    super('A memory confirmation handler is already registered; dispose it before registering another.')
  }
}

/** A policy registration tried to move a never class to another kind. Nothing changed. */
export class AutonomyNeverClassChanged extends AutonomyError {
  readonly code = 'never-class-changed'

  /** @param actionClass - the never class. */
  constructor(readonly actionClass: string) {
    super(`The class '${actionClass}' is a never class and cannot be registered as routine or sensitive.`)
  }
}

/** A policy registration tried to make a sensitive class routine. Nothing changed. */
export class AutonomySensitiveClassRelaxed extends AutonomyError {
  readonly code = 'sensitive-class-relaxed'

  /** @param actionClass - the sensitive class. */
  constructor(readonly actionClass: string) {
    super(`The class '${actionClass}' is sensitive and cannot be registered as routine; a human decides each call. Register it as sensitive or never.`)
  }
}

/** Why a resident's tool call did not run; carried as the tool error `code`. */
export type AutonomyDenialCode =
  | 'AUTONOMY_UNAVAILABLE'
  | 'AUTONOMY_UNSUPPORTED'
  | 'AUTONOMY_SCOPE_VIOLATION'
  | 'AUTONOMY_L0'
  | 'AUTONOMY_TASK_L1'
  | 'AUTONOMY_PLUGIN_UNAVAILABLE'
  | 'AUTONOMY_PLUGIN_READ_ONLY'
  | 'AUTONOMY_APPROVAL_UNREVIEWABLE'
  | 'AUTONOMY_DRAFTED'
  | 'AUTONOMY_DRAFT_FAILED'
  | 'AUTONOMY_NO_INBOX'
  | 'AUTONOMY_ALLOWANCE_UNLOGGED'
  | 'AUTONOMY_NEVER_CLASS'
  | 'AUTONOMY_SAFETY_FLOOR'
  | 'AUTONOMY_POLICY_DENIED'
  | 'AUTONOMY_SUSPENDED'
  | 'AUTONOMY_SUSPEND_FAILED'

/** Tool error `name` of every autonomy denial. */
export const AUTONOMY_DENIAL_NAME = 'AutonomyDenied'

/** The cap request names a Session that is not bound to a live resident, or the resident differs. Nothing was stored. */
export class AutonomyCapStale extends AutonomyError {
  readonly code = 'cap-stale'

  /**
   * @param resident - resident the requester observed.
   * @param session - Session the requester observed.
   */
  constructor(readonly resident: string, readonly session: string) {
    super(`Session '${session}' is not bound to live resident '${resident}'; read the binding again.`)
  }
}

/** The resident has no cap to release. */
export class AutonomyNotCapped extends AutonomyError {
  readonly code = 'not-capped'

  /** @param resident - resident without a cap. */
  constructor(readonly resident: string) {
    super(`Resident '${resident}' has no autonomy cap.`)
  }
}

/** The autonomy plugin is unloading, so caps accept no further changes. */
export class AutonomyCapsClosed extends AutonomyError {
  readonly code = 'caps-closed'

  constructor() {
    super('Autonomy caps are closed because the autonomy plugin is unloading.')
  }
}

/** The allowance request is inconsistent or names a missing resident or Session. Nothing was stored. */
export class AllowanceInvalid extends AutonomyError {
  readonly code = 'allowance-invalid'

  /** @param reason - what the request got wrong and how to correct it. */
  constructor(readonly reason: string) {
    super(`Allowance not stored: ${reason}`)
  }
}

/** No allowance has the given id. */
export class AllowanceNotFound extends AutonomyError {
  readonly code = 'allowance-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: string) {
    super(`Allowance '${id}' does not exist.`)
  }
}

/** The autonomy plugin is unloading, so allowances accept no further changes. */
export class AllowanceClosed extends AutonomyError {
  readonly code = 'allowance-closed'

  constructor() {
    super('Autonomy allowances are closed because the autonomy plugin is unloading.')
  }
}
