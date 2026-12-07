/**
 * Form submission values shared by the host controller and the browser view.
 * @module @moonweaveai/cantilune-experimental-client-ui-space-views/types
 */

/** Who may submit a saved form. `public-link` still requires a signed-in member. */
export type SubmitterPolicy = 'members' | 'guests' | 'public-link'

/** Saved form after validation. Duplicate ids are removed in order. */
export interface FormSettings {
  /** Property ids the form asks for, besides the page title. */
  readonly fields: readonly string[]
  readonly submitter: SubmitterPolicy
  /** Automation rule ids allowed to run after a complete save. */
  readonly onSubmit: readonly string[]
}

/** One writable property shown on the form. */
export interface FormField {
  readonly id: string
  readonly name: string
  readonly type: string
}

/** Why a submission was refused before any page was created. */
export type FormInvalidReason = 'request' | 'title' | 'fields' | 'config' | 'limit'

/** Character and count limits the host enforces on a submission. */
export interface FormLimits {
  readonly maxTitleChars: number
  readonly maxFieldChars: number
  readonly maxFields: number
}

/** One property value in a submission. Text is stored and shown as plain text. */
export interface FormFieldInput {
  readonly propertyId: string
  readonly text: string
}

/** One rule that a form editor can select. */
export interface FormRuleOption {
  readonly id: string
  readonly name: string
}

/** Current settings and available choices for the authorized form editor. */
export interface FormEditor {
  readonly settings: FormSettings
  readonly rules: readonly FormRuleOption[]
}

/** Request to replace one saved form’s fields, submitter policy, and selected rules. */
export interface SaveFormRequest {
  readonly viewId: string
  readonly settings: FormSettings
}

/** Wire request for `form/submit`. The caller does not choose the actor. */
export interface FormSubmitRequest {
  /** Saved form view id in the signed-in member's space. */
  readonly viewId: string
  /**
   * Identity of this attempt. Retry a lost reply with the same view, title, and fields.
   * Changing any of those arguments under the same id conflicts without creating another response.
   */
  readonly requestId: string
  readonly title: string
  readonly fields: readonly FormFieldInput[]
}

/** Summary of the selected rules’ receipts at submission time. */
export type FormAutomationOutcome = 'none' | 'succeeded' | 'pending-approval' | 'incomplete' | 'unknown'

/** What happened after a page existed. `unstored` lists fields that were not written. */
export interface FormSubmitResult {
  readonly pageId: string
  readonly automations: FormAutomationOutcome
  readonly unstored: readonly string[]
  /** True when the attempt was cancelled after the page existed. Automations did not run. */
  readonly aborted: boolean
}

/** Remote failure codes this controller raises before a page exists, plus an unavailable code after a lost host. */
export type FormFailureCode =
  | 'form/unauthenticated'
  | 'form/forbidden'
  | 'form/not-found'
  | 'form/conflict'
  | 'form/cancelled'
  | 'form/rate-limited'
  | 'form/invalid'
  | 'form/unavailable'
  | 'form/outcome-unknown'

/** Result the browser view reads. Invalid requests keep the reason that selects the notice. */
export type FormClientResult =
  | { readonly ok: true; readonly value: FormSubmitResult }
  | { readonly ok: false; readonly code: 'form/invalid'; readonly reason: FormInvalidReason }
  | { readonly ok: false; readonly code: Exclude<FormFailureCode, 'form/invalid'> }

declare module '@moonweaveai/cantilune-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call had no verified Space member. */
    'form/unauthenticated': {}
    /** The member's role or page grant does not allow a response. */
    'form/forbidden': {}
    /** The view is missing, not a form, or not visible in this Space. */
    'form/not-found': {}
    /** This request id already belongs to different arguments. */
    'form/conflict': {}
    /** The attempt was cancelled before a page existed. */
    'form/cancelled': {}
    /** The member exceeded the submission rate or concurrency limit. Nothing was written. */
    'form/rate-limited': {}
    /** The view or the submission failed validation. Nothing was written. */
    'form/invalid': { readonly reason: FormInvalidReason }
    /** A previous attempt may have changed state without recording a completed receipt. */
    'form/outcome-unknown': {}
    /** The host could not accept the attempt. `code` is the underlying failure code. */
    'form/unavailable': { readonly code: string }
  }
}
