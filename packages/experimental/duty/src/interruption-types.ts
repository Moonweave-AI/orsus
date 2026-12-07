/**
 * Interruption vocabulary: the signal a resident attaches to an outgoing item, per-human settings, feedback
 * verdicts, and the ports that bind the gate to the human inbox and to settings storage.
 * @module @moonweaveai/orsus-experimental-duty/interruption-types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { FactId } from '@moonweaveai/orsus-experimental-memory/types'
import type { MemberRef, PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'

/** Identifies the inbox item a human gave feedback on; the same brand as the human inbox's item id. */
export type FeedbackItemId = Branded<'InboxItemId'>

/**
 * Brand the id of an inbox item that feedback refers to.
 * @param value - item id issued by the human inbox.
 * @returns the same string with its compile-time brand.
 */
export function FeedbackItemId(value: string): FeedbackItemId {
  return value as FeedbackItemId
}

/**
 * What a resident declares about an item it wants to send. Each field lies in `[0, 1]`: `value` is how much
 * the human gains from seeing it, `urgency` how soon it loses that value, and `confidence` how sure the
 * resident is that it is correct and relevant.
 */
export interface InterruptionSignal {
  readonly value: number
  readonly urgency: number
  readonly confidence: number
}

/** Item kinds the gate can carry; identical to the human inbox's item kinds. */
export const INTERRUPTION_ITEM_KINDS = [
  'approval', 'draft', 'requisition', 'proposal', 'mention', 'assignment', 'reminder', 'brief', 'alert',
] as const

/** One kind of {@link InterruptionItem}. */
export type InterruptionItemKind = (typeof INTERRUPTION_ITEM_KINDS)[number]

/** Item to send to humans; structurally the human inbox's `NewInboxItem`. */
export interface InterruptionItem {
  readonly kind: InterruptionItemKind
  /** Recipients; at least one. */
  readonly to: readonly PrincipalId[]
  readonly from: MemberRef
  readonly title: string
  readonly body: string
  readonly basis?: {
    readonly trigger?: string | undefined
    readonly triage?: string | undefined
    readonly facts?: readonly FactId[] | undefined
    readonly diff?: string | undefined
  } | undefined
  readonly section?: string | undefined
  /** Epoch milliseconds. */
  readonly expiresAt?: number | undefined
}

/** Verdicts a human can give on a delivered item. */
export const FEEDBACK_VERDICTS = ['useful', 'not-useful', 'too-frequent'] as const

/** A human's judgment of one delivered item. */
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number]

/** One verdict as supplied to the gate. */
export interface InterruptionFeedback {
  readonly item: FeedbackItemId
  readonly human: PrincipalId
  readonly verdict: FeedbackVerdict
  /** Epoch milliseconds; defaults to the clock's current time. */
  readonly at?: number | undefined
}

/** Settings that shape one human's cost of being interrupted and when their brief arrives. */
export interface HumanInterruptionSettings {
  /** IANA zone of the human; hours, days, and the brief time are read in it. */
  readonly timeZone: string
  /** Local `HH:MM` at which the daily brief is posted. */
  readonly digestTime: string
  /** First local hour (0 to 23) of the working day. */
  readonly workHoursStart: number
  /** Local hour (1 to 24) at which the working day ends; greater than `workHoursStart`. */
  readonly workHoursEnd: number
  /** Cost added to the score for an item outside working hours. */
  readonly offHoursCost: number
  /** Cost added per item already sent to this human today. */
  readonly sentCost: number
}

/** Fields a settings source overrides; absent fields take the configured defaults. */
export type HumanInterruptionOverrides = Partial<HumanInterruptionSettings>

/** Reads per-human overrides, for example from the user's settings. */
export interface InterruptionSettingsSource {
  /**
   * Read the human's overrides.
   * @param human - principal whose settings to read.
   * @returns the overrides, or `undefined` when the human has none.
   */
  overrides(human: PrincipalId): HumanInterruptionOverrides | undefined
}

/** Where an immediate item or a brief goes; the Host binds it to `ctx.humanInbox.post`. */
export type InterruptionPost = (item: InterruptionItem) => Promise<void>

/** Why an item was sent at once or held for the brief. */
export type InterruptionReason =
  | 'exempt'
  | 'new-resident'
  | 'above-threshold'
  | 'below-threshold'

/**
 * Decision for one recipient. `exempt` carries no score. Every other reason includes the score and the
 * threshold that were current, including when age alone holds the item.
 */
export type InterruptionVerdict =
  | { readonly action: 'send'; readonly reason: 'exempt' }
  | {
    readonly action: 'send'
    readonly reason: 'above-threshold'
    /** `value * urgency * confidence - cost`. */
    readonly score: number
    /** The human's threshold at decision time. */
    readonly threshold: number
  }
  | {
    readonly action: 'digest'
    readonly reason: 'new-resident' | 'below-threshold'
    /** `value * urgency * confidence - cost`. */
    readonly score: number
    /** The human's threshold at decision time. */
    readonly threshold: number
  }

/** Result of submitting one item. */
export interface InterruptionOutcome {
  /** Recipients that received the item immediately. */
  readonly sent: readonly PrincipalId[]
  /** Recipients whose copy waits for their brief. */
  readonly digested: readonly PrincipalId[]
  /** The verdict per recipient. */
  readonly verdicts: Readonly<Record<PrincipalId, InterruptionVerdict>>
}

/** One item held for a human's brief. */
export interface DigestEntry {
  /** Unique key of the entry. */
  readonly id: string
  readonly human: PrincipalId
  readonly resident: ResidentId
  readonly kind: InterruptionItemKind
  readonly title: string
  readonly body: string
  readonly score: number
  /** Epoch milliseconds. */
  readonly bufferedAt: number
}

/** Durable interruption state of one human. */
export interface HumanInterruptionState {
  readonly human: PrincipalId
  /** Items scoring below this are held for the brief. */
  readonly threshold: number
  /** Epoch milliseconds of the last weekly learning step, or of first sight. */
  readonly adjustedAt: number
  /** Local day (`YYYY-MM-DD`) that `sentCount` belongs to. */
  readonly sentDay: string
  /** Items sent immediately on `sentDay`. */
  readonly sentCount: number
  /** Local day of the last brief run, empty or not; `undefined` before the first. */
  readonly lastBriefDay?: string | undefined
}

/** One stored verdict waiting for the next learning step. */
export interface StoredFeedback {
  readonly item: FeedbackItemId
  readonly human: PrincipalId
  readonly verdict: FeedbackVerdict
  /** Epoch milliseconds. */
  readonly at: number
}

/** Canonical Social Attention Interrupt Gate interface satisfied by `ctx.intervention` without a circular import. */
export interface SocialAttentionGateDelegate {
  /**
   * Evaluate one notification signal without mutating state.
   * @param request - resident, recipient human, signal, and optional title/body/deadline.
   * @returns canonical gate verdict with score and threshold.
   */
  evaluateGate(request: {
    readonly resident: ResidentId
    readonly human: PrincipalId
    readonly audience?: 'owner' | 'member' | undefined
    readonly title?: string | undefined
    readonly body?: string | undefined
    readonly value: number
    readonly urgency: number
    readonly confidence: number
    readonly deadline?: number | undefined
  }): {
    readonly action: 'deliver' | 'digest' | 'drop'
    readonly reason: string
    readonly score: number
    readonly threshold: number
  }
  /**
   * Decide and deliver or digest a proactive notification through the canonical gate.
   * @param request - message text, recipient, resident, and signal.
   * @returns canonical notification outcome.
   */
  notify(request: {
    readonly resident: ResidentId
    readonly human: PrincipalId
    readonly audience: 'owner' | 'member'
    readonly title: string
    readonly body: string
    readonly value: number
    readonly urgency: number
    readonly confidence: number
    readonly deadline?: number | undefined
  }): Promise<{
    readonly id: string
    readonly outcome: 'delivered' | 'digest' | 'dropped'
    readonly reason: string
    readonly score: number
    readonly threshold: number
  }>
  /**
   * Read held digest notifications for a human.
   * @param range - recipient and outcome filter.
   * @returns stored notification records.
   */
  notifications(range?: {
    readonly human?: PrincipalId | undefined
    readonly outcome?: 'delivered' | 'digest' | 'dropped' | undefined
  }): readonly {
    readonly id: string
    readonly human: PrincipalId
    readonly resident: ResidentId
    readonly title: string
    readonly body: string
    readonly score: number
    readonly decidedAt: number
    readonly digestedAt?: number | undefined
  }[]
  /**
   * Flush pending digest notifications.
   * @returns number of digested notifications.
   */
  runDigest(): Promise<number>
}
