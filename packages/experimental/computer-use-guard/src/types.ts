/**
 * Pure vocabulary for `@moonweaveai/orsus-experimental-computer-use-guard`:
 * never-operate codes, sensitive triggers, classification union, app rules,
 * classifier input, and optional host-screen crop interface.
 * @module @moonweaveai/orsus-experimental-computer-use-guard/types
 */

import type {
  CuaActionIntent,
  CuaAppIdentity,
  CuaBeforeActionKind,
  CuaBeforeActionTarget,
} from '@moonweaveai/orsus-cua'

/** All seven never-operate refusal codes enforced for every agent at every autonomy level. */
export const NEVER_OPERATE_CODES = [
  'NEVER_OPERATE_ORSUS',
  'NEVER_PASSWORD_MANAGER',
  'NEVER_OS_PRIVACY_SETTINGS',
  'NEVER_SECURE_FIELD',
  'NEVER_PAYMENT',
  'NEVER_CAPTCHA',
  'NEVER_GUARD_SETTINGS',
] as const

/** Closed union of never-operate refusal codes. */
export type NeverOperateCode = (typeof NEVER_OPERATE_CODES)[number]

/** Closed union of refusal codes emitted by the computer-use guard on `cua/before-action`. */
export type GuardRefusalCode =
  | NeverOperateCode
  | 'ACTION_APPROVAL_DENIED'
  | 'ACTION_APPROVAL_UNAVAILABLE'

/** Committing intent values assignable by shipped or configured app rules. */
export const GUARD_APP_RULE_INTENTS = ['send', 'submit', 'delete', 'publish'] as const

/** One committing intent assigned by a {@link GuardAppRule}. */
export type GuardAppRuleIntent = (typeof GUARD_APP_RULE_INTENTS)[number]

/** Validated app-specific committing-action rule keyed by app identity. */
export interface GuardAppRule {
  /** Stable identifier recorded in `matchedRule` metadata and logs. */
  id: string
  /** Application names, bundle ids, or `*` wildcard patterns matched against the target app. */
  apps: string[]
  /** CUA input action kind matched by this rule. */
  action: CuaBeforeActionKind
  /** Optional normalized key name matched for `pressKey` rules. */
  key?: string | undefined
  /** Modifier names that must all be pressed when this rule fires. */
  modifiers?: string[] | undefined
  /** Modifier names that must not be pressed when this rule fires. */
  forbiddenModifiers?: string[] | undefined
  /** Accessibility or DOM roles matched (case-insensitive). */
  rolePatterns?: string[] | undefined
  /** Control titles or accessible labels matched (case-insensitive). */
  titlePatterns?: string[] | undefined
  /** Committing intent assigned when the rule matches. */
  intent: GuardAppRuleIntent
  /** Human-readable explanation of why this app interaction is sensitive. */
  description: string
}

/** Shipped versioned app-rules document loaded from `runtime/default-app-rules.json`. */
export interface DefaultAppRulesDocument {
  /** Monotonic rules schema version. */
  version: number
  /** Default app-specific committing-action rules. */
  rules: GuardAppRule[]
}

/** One reason an action was classified as sensitive rather than routine. */
export type SensitiveTrigger =
  | {
    readonly kind: 'declared-intent'
    readonly intent: Exclude<CuaActionIntent, 'none' | 'pay'>
  }
  | {
    readonly kind: 'commit-vocabulary'
    readonly locale: string
    readonly matchedTerm: string
  }
  | {
    readonly kind: 'app-rule'
    readonly ruleId: string
    readonly intent: GuardAppRuleIntent
  }
  | {
    readonly kind: 'popup-install'
    readonly matchedTerm: string
  }
  | {
    readonly kind: 'untrusted-recipient'
    readonly recipients: readonly string[]
    readonly reason: string
  }
  | {
    readonly kind: 'unverified-text-target'
  }

/** Closed classification outcome returned by {@link classifyCuaAction}. */
export type GuardClassification =
  | {
    readonly kind: 'never'
    readonly code: NeverOperateCode
    readonly reason: string
    readonly personGuidance: string
  }
  | {
    readonly kind: 'sensitive'
    readonly triggers: readonly SensitiveTrigger[]
    readonly intent: string
    readonly summary: string
    readonly recipientFromUntrustedPage?: boolean
  }
  | {
    readonly kind: 'routine'
  }

/** Application identity inspected by the guard, extending {@link CuaAppIdentity} with optional process name. */
export interface GuardAppIdentity extends CuaAppIdentity {
  /** OS process name when supplied by the native or browser driver. */
  readonly processName?: string | undefined
}

/** Target control metadata inspected by the guard, extending {@link CuaBeforeActionTarget}. */
export interface GuardTarget extends CuaBeforeActionTarget {
  /** Target application or display identity. */
  readonly app: GuardAppIdentity
  /** Explicit secure/password text field indicator supplied by AX, UIA, AT-SPI, or DOM drivers. */
  readonly isSecureField?: boolean | undefined
  /** Platform accessibility identifier (such as `com.apple.settings.PrivacySecurity.extension`). */
  readonly axIdentifier?: string | undefined
  /** Window title owning the target control when distinct from `title`. */
  readonly windowTitle?: string | undefined
  /** Whether the targeted dialog or control appeared after the person's last prompt. */
  readonly appearedAfterLastPersonRequest?: boolean | undefined
}

/** Pure input accepted by the deterministic classifier; structurally compatible with `CuaBeforeAction`. */
export interface GuardActionInput {
  /** Target application and control metadata. */
  readonly target: GuardTarget
  /** Input action kind about to be dispatched. */
  readonly action: CuaBeforeActionKind
  /** Model-declared committing intent when supplied. */
  readonly declaredIntent?: CuaActionIntent | undefined
  /** Key name or key chord when `action === 'pressKey'`. */
  readonly key?: string | undefined
  /** Modifier keys attached to `pressKey`, `click`, or `drag`. */
  readonly modifiers?: readonly string[] | undefined
  /** Secondary AX action name when `action === 'performSecondaryAction'`. */
  readonly secondaryAction?: string | undefined
  /** Agent-supplied one-line summary of external effects ("what goes out"). */
  readonly summary?: string | undefined
  /** Destination recipients or addresses for an outgoing committing step. */
  readonly recipients?: readonly string[] | undefined
  /** File name being sent, uploaded, or deleted when known. */
  readonly fileName?: string | undefined
  /** Person's prompt text used for recipient plan-pinning verification. */
  readonly userPromptText?: string | undefined
  /** Known allowed contacts or addresses approved for recipient plan-pinning. */
  readonly allowedContacts?: readonly string[] | undefined
  /** Text argument when `action === 'typeText'` or `'paste'`. */
  readonly text?: string | undefined
  /** Value argument when `action === 'setValue'`. */
  readonly value?: string | undefined
  /** Optional override for the Orsus process PID checked by `NEVER_OPERATE_ORSUS`. */
  readonly currentPid?: number | undefined
}

/** Region of one display in logical points, measured from that display's top-left corner. */
export interface HostScreenCropRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly coordinateSpace: 'display-points'
}

/** The part of `ctx.get('hostScreen')` that cuts a picture out of the latest captured frame. */
export interface HostScreenCropService {
  /**
   * Cut a region out of the latest frame of one display without capturing the screen again.
   * @param displayId - display whose latest frame is used.
   * @param region - region to cut out; the frame's edge limits it on the right and at the bottom.
   * @param options - picture format and the signal that cancels the work.
   * @returns encoded picture bytes.
   */
  cropLatestFrame(
    displayId: string,
    region: HostScreenCropRegion,
    options: { readonly format: 'jpeg'; readonly signal: AbortSignal },
  ): Promise<{ readonly mimeType: string; readonly bytes: Uint8Array }>
}

/** The part of `ctx.get('attachments')` that stores the picture for the approval card. */
export interface CropPictureStore {
  /**
   * Store one picture.
   * @param image - picture bytes and their media type.
   * @returns reference of the stored picture.
   */
  saveImage(image: { readonly data: Uint8Array; readonly mediaType: string }): Promise<{ readonly attachmentId: string }>
}
