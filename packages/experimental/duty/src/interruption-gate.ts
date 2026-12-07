/**
 * Interruption gate: decides whether an item from a resident reaches a human at once or waits for the
 * human's brief, and learns each human's threshold from their feedback.
 * @module @moonweaveai/orsus-experimental-duty/interruption-gate
 */

import { randomUUID } from 'node:crypto'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { InterruptionError } from './interruption-errors.ts'
import { feedbackKey, type interruptionDomainSpec } from './interruption-schema.ts'
import {
  assertInterruptionConfig, assertInterruptionSignal, interruptionCost, interruptionScore, learnThreshold,
  localTime, resolveHumanSettings, verdictFromRating, type InterruptionConfig,
} from './interruption-score.ts'
import type {
  DigestEntry, FeedbackItemId, HumanInterruptionSettings, HumanInterruptionState, InterruptionFeedback,
  InterruptionItem, InterruptionOutcome, InterruptionPost, InterruptionSettingsSource, InterruptionSignal,
  InterruptionVerdict, SocialAttentionGateDelegate,
} from './interruption-types.ts'

const DAY_MS = 86_400_000

/** Dependencies of {@link InterruptionGate}. */
export interface InterruptionGateOptions {
  readonly clock: Clock
  /** Opened `duty_interruption` domain; the caller closes it. */
  readonly domain: Domain<typeof interruptionDomainSpec>
  /** Validated tunables. */
  readonly config: InterruptionConfig
  /** Per-human overrides; every human uses the defaults when absent. */
  readonly settings?: InterruptionSettingsSource | undefined
  /**
   * Creation time of a resident.
   * @param resident - sending resident.
   * @returns epoch milliseconds, or `undefined` when the resident is unknown.
   */
  residentCreatedAt(resident: ResidentId): number | undefined
  /** Delivers an immediate item; throws when the inbox refuses it. */
  readonly post: InterruptionPost
  /**
   * Canonical Social Attention Interrupt Gate (`ctx.intervention`), passed directly or resolved lazily from `ctx.duties`.
   * When present, non-exempt resident evaluation and delivery delegate to this single canonical gate with zero duplicated logic.
   */
  readonly canonicalGate?: SocialAttentionGateDelegate | (() => SocialAttentionGateDelegate | undefined) | undefined
}

/**
 * Score check in front of the human inbox. Items from humans and approvals pass with no score. Every other
 * resident item, including one labeled `brief`, needs a signal. It is held for the whole `digestOnlyDays`
 * window, and otherwise passes when `value * urgency * confidence - cost` reaches the recipient's threshold.
 */
export class InterruptionGate {
  private readonly clock: Clock
  private readonly domain: Domain<typeof interruptionDomainSpec>
  private readonly config: InterruptionConfig

  /**
   * @param options - clock, storage, configuration, settings, resident lookup, and inbox post.
   * @throws InterruptionError `INTERRUPTION_CONFIG_INVALID` when the configuration is inconsistent.
   */
  constructor(private readonly options: InterruptionGateOptions) {
    this.clock = options.clock
    this.domain = options.domain
    this.config = assertInterruptionConfig(options.config)
  }

  /**
   * Resolve a human's settings.
   * @param human - principal to resolve.
   * @returns overrides merged over the defaults.
   * @throws InterruptionError `INTERRUPTION_CONFIG_INVALID` when the overrides are invalid.
   */
  settingsOf(human: PrincipalId): HumanInterruptionSettings {
    return resolveHumanSettings(this.options.settings?.overrides(human), this.config)
  }

  /**
   * Read a human's interruption state.
   * @param human - principal to read.
   * @returns the stored state, or the initial state a first item would create.
   */
  stateOf(human: PrincipalId): HumanInterruptionState {
    return this.domain.table('human_state').get(human) ?? {
      human, threshold: this.config.baseThreshold, adjustedAt: this.clock.now().getTime(), sentDay: '', sentCount: 0,
    }
  }

  private delegate(): SocialAttentionGateDelegate | undefined {
    const configured = this.options.canonicalGate
    return typeof configured === 'function' ? configured() : configured
  }

  /**
   * Decide one recipient's delivery without changing state. Delegates to the canonical `ctx.intervention`
   * Social Attention Interrupt Gate whenever mounted.
   * @param item - item to send; only `kind` and `from` matter.
   * @param human - recipient.
   * @param signal - the resident's declared signal; required unless the sender is a human or the kind is `approval`.
   * @returns the verdict. Exempt items carry no score. Every other verdict includes the score and threshold.
   * @throws InterruptionError `INTERRUPTION_RESIDENT_UNKNOWN` when the sender has no creation time, and
   * `INTERRUPTION_SIGNAL_INVALID` when a known resident's signal is missing or out of range. The age rule does
   * not skip the signal check.
   */
  evaluate(item: Pick<InterruptionItem, 'kind' | 'from'>, human: PrincipalId, signal: InterruptionSignal | undefined): InterruptionVerdict {
    if (item.from.kind !== 'agent' || item.kind === 'approval') {
      return { action: 'send', reason: 'exempt' }
    }
    const now = this.clock.now().getTime()
    const createdAt = this.options.residentCreatedAt(item.from.resident)
    if (createdAt === undefined) {
      throw new InterruptionError(
        `resident ${item.from.resident} has no creation time`,
        'INTERRUPTION_RESIDENT_UNKNOWN',
        { resident: item.from.resident },
      )
    }
    if (signal === undefined) {
      throw new InterruptionError('interruption signal is required for a resident item', 'INTERRUPTION_SIGNAL_INVALID')
    }
    assertInterruptionSignal(signal)
    const canonical = this.delegate()
    if (canonical !== undefined) {
      const verdict = canonical.evaluateGate({
        resident: item.from.resident,
        human,
        audience: 'owner',
        value: signal.value,
        urgency: signal.urgency,
        confidence: signal.confidence,
      })
      const scored = { score: verdict.score, threshold: verdict.threshold }
      if (now - createdAt < this.config.digestOnlyDays * DAY_MS) return { action: 'digest', reason: 'new-resident', ...scored }
      return verdict.action === 'deliver'
        ? { action: 'send', reason: 'above-threshold', ...scored }
        : { action: 'digest', reason: 'below-threshold', ...scored }
    }
    const settings = this.settingsOf(human)
    const local = localTime(now, settings.timeZone)
    const state = this.stateOf(human)
    const sentToday = state.sentDay === local.day ? state.sentCount : 0
    const score = interruptionScore(signal, interruptionCost(settings, local.hour, sentToday))
    const scored = { score, threshold: state.threshold }
    if (now - createdAt < this.config.digestOnlyDays * DAY_MS) return { action: 'digest', reason: 'new-resident', ...scored }
    return score >= state.threshold
      ? { action: 'send', reason: 'above-threshold', ...scored }
      : { action: 'digest', reason: 'below-threshold', ...scored }
  }

  /**
   * Deliver an item to the recipients it clears and buffer it for the others. When a canonical `ctx.intervention`
   * gate is attached, established resident notifications route directly through that single gate.
   * @param item - item to deliver; `to` lists the recipients.
   * @param signal - the resident's declared signal; required unless the sender is a human or the kind is `approval`.
   * @returns who received the item at once, whose brief carries it, and each verdict.
   * @throws InterruptionError `INTERRUPTION_ITEM_INVALID` when `to` is empty, and the errors of {@link evaluate}.
   */
  async submit(item: InterruptionItem, signal?: InterruptionSignal): Promise<InterruptionOutcome> {
    if (item.to.length === 0) throw new InterruptionError('interruption item has no recipients', 'INTERRUPTION_ITEM_INVALID')
    const humans = [...new Set(item.to)]
    const canonical = this.delegate()
    if (canonical !== undefined && item.from.kind === 'agent' && item.kind !== 'approval') {
      const resident = item.from.resident
      const now = this.clock.now().getTime()
      const createdAt = this.options.residentCreatedAt(resident)
      if (createdAt === undefined) {
        throw new InterruptionError(`resident ${resident} has no creation time`, 'INTERRUPTION_RESIDENT_UNKNOWN', { resident })
      }
      if (signal === undefined) {
        throw new InterruptionError('interruption signal is required for a resident item', 'INTERRUPTION_SIGNAL_INVALID')
      }
      assertInterruptionSignal(signal)
      const verdicts: Record<PrincipalId, InterruptionVerdict> = {}
      const sent: PrincipalId[] = []
      const digested: PrincipalId[] = []
      const newResident = now - createdAt < this.config.digestOnlyDays * DAY_MS
      for (const human of humans) {
        if (newResident) {
          const evaluated = canonical.evaluateGate({
            resident, human, audience: 'owner', title: item.title, body: item.body,
            value: signal.value, urgency: signal.urgency, confidence: signal.confidence,
            ...(item.expiresAt === undefined ? {} : { deadline: item.expiresAt }),
          })
          verdicts[human] = { action: 'digest', reason: 'new-resident', score: evaluated.score, threshold: evaluated.threshold }
          digested.push(human)
          await this.buffer(item, resident, [{ human, score: evaluated.score }])
        } else {
          const delivered = await canonical.notify({
            resident, human, audience: 'owner', title: item.title, body: item.body,
            value: signal.value, urgency: signal.urgency, confidence: signal.confidence,
            ...(item.expiresAt === undefined ? {} : { deadline: item.expiresAt }),
          })
          if (delivered.outcome === 'delivered') {
            sent.push(human)
            verdicts[human] = { action: 'send', reason: 'above-threshold', score: delivered.score, threshold: delivered.threshold }
          } else {
            digested.push(human)
            verdicts[human] = { action: 'digest', reason: 'below-threshold', score: delivered.score, threshold: delivered.threshold }
          }
        }
      }
      return { sent, digested, verdicts }
    }
    const verdicts: Record<PrincipalId, InterruptionVerdict> = {}
    const sent: PrincipalId[] = []
    const held: { human: PrincipalId; score: number }[] = []
    for (const human of humans) {
      await this.learn(human)
      const verdict = this.evaluate(item, human, signal)
      verdicts[human] = verdict
      switch (verdict.action) {
        case 'send':
          sent.push(human)
          break
        case 'digest':
          held.push({ human, score: verdict.score })
          break
        /* v8 ignore next -- InterruptionVerdict.action is the closed union send | digest. */
        default: assertNever(verdict, 'interruption verdict')
      }
    }
    if (sent.length > 0) {
      await this.options.post({ ...item, to: sent })
      await this.recordSent(sent)
    }
    if (held.length > 0) {
      const { from } = item
      /* v8 ignore next 3 -- evaluate exempts every non-agent sender, so a digest verdict implies a resident sender. */
      if (from.kind !== 'agent') throw new InterruptionError('only a resident item can wait for a brief', 'INTERRUPTION_ITEM_INVALID')
      await this.buffer(item, from.resident, held)
    }
    return { sent, digested: held.map(entry => entry.human), verdicts }
  }

  private async recordSent(humans: readonly PrincipalId[]): Promise<void> {
    const now = this.clock.now().getTime()
    await this.domain.transaction((tx) => {
      const table = tx.table('human_state')
      for (const human of humans) {
        const day = localTime(now, this.settingsOf(human).timeZone).day
        const state = table.get(human) ?? this.stateOf(human)
        table.put(human, { ...state, sentDay: day, sentCount: (state.sentDay === day ? state.sentCount : 0) + 1 })
      }
    })
  }

  private async buffer(
    item: InterruptionItem,
    resident: ResidentId,
    held: readonly { readonly human: PrincipalId; readonly score: number }[],
  ): Promise<void> {
    const now = this.clock.now().getTime()
    await this.domain.transaction((tx) => {
      const table = tx.table('digest_buffer')
      for (const { human, score } of held) {
        const id = randomUUID()
        table.put(id, {
          id, human, resident, kind: item.kind, title: item.title, body: item.body, score, bufferedAt: now,
        })
      }
    })
  }

  /**
   * Store a human's verdict for the next learning step. A later verdict on the same item replaces an
   * earlier one.
   * @param feedback - the verdict; `at` defaults to now.
   */
  async recordFeedback(feedback: InterruptionFeedback): Promise<void> {
    const at = feedback.at ?? this.clock.now().getTime()
    await this.domain.table('feedback').put(feedbackKey(feedback.human, feedback.item), {
      item: feedback.item, human: feedback.human, verdict: feedback.verdict, at,
    })
  }

  /**
   * Store a message-feedback rating as a verdict on an inbox item. `positive` becomes `useful` and
   * `negative` becomes `not-useful`. Message feedback has no `too-frequent` rating; callers use
   * {@link recordFeedback} for that verdict. The rating's message id is not an inbox item id.
   * @param feedback - the inbox item, the human, and the message-feedback rating. `at` defaults to now.
   */
  async recordRating(feedback: {
    readonly item: FeedbackItemId
    readonly human: PrincipalId
    readonly rating: 'positive' | 'negative'
    /** Epoch milliseconds; defaults to the clock's current time. */
    readonly at?: number | undefined
  }): Promise<void> {
    await this.recordFeedback({
      item: feedback.item,
      human: feedback.human,
      verdict: verdictFromRating(feedback.rating),
      ...(feedback.at === undefined ? {} : { at: feedback.at }),
    })
  }

  /**
   * Apply the learning step when `feedbackIntervalDays` have passed since the human's last one. The step
   * consumes the verdicts stored so far and moves the threshold by at most `thresholdStep`. A human seen
   * for the first time starts the interval now and does not consume verdicts until it elapses. The read
   * and the write share one transaction, so overlapping calls apply the step once.
   * @param human - principal to update.
   * @returns the human's state after the call.
   */
  async learn(human: PrincipalId): Promise<HumanInterruptionState> {
    const now = this.clock.now().getTime()
    return this.domain.transaction((tx) => {
      const table = tx.table('human_state')
      const stored = table.get(human)
      if (stored === undefined) {
        const initial: HumanInterruptionState = {
          human, threshold: this.config.baseThreshold, adjustedAt: now, sentDay: '', sentCount: 0,
        }
        table.put(human, initial)
        return initial
      }
      if (now - stored.adjustedAt < this.config.feedbackIntervalDays * DAY_MS) return stored
      const feedback = tx.table('feedback')
      const own = [...feedback.entries()].filter(([, row]) => row.human === human && row.at <= now)
      const next = {
        ...stored,
        threshold: learnThreshold(stored.threshold, own.map(([, row]) => row.verdict), this.config),
        adjustedAt: now,
      }
      for (const [key] of own) feedback.delete(key)
      table.put(human, next)
      return next
    })
  }

  /**
   * Read the items held for a human's brief, including held digests from the canonical `ctx.intervention` gate when attached.
   * @param human - principal whose buffer to read.
   * @returns entries by descending score, then oldest first.
   */
  pending(human: PrincipalId): readonly DigestEntry[] {
    const local = [...this.domain.table('digest_buffer').entries()]
      .map(([, entry]) => entry)
      .filter(entry => entry.human === human)
    const canonical = this.delegate()
    const delegated: DigestEntry[] = canonical === undefined
      ? []
      : canonical.notifications({ human, outcome: 'digest' })
        .filter(record => record.digestedAt === undefined)
        .map(record => ({
          id: record.id,
          human: record.human,
          resident: record.resident,
          kind: 'alert' as const,
          title: record.title,
          body: record.body,
          score: record.score,
          bufferedAt: record.decidedAt,
        }))
    return [...local, ...delegated]
      .sort((a, b) => b.score - a.score || a.bufferedAt - b.bufferedAt || a.id.localeCompare(b.id))
  }

  /**
   * Remove the entries a delivered brief carried and record the brief day, in one transaction. A listed id
   * that is missing or belongs to another human stays. Entries buffered after the brief was built stay.
   * @param human - principal the brief went to.
   * @param entries - ids of the entries the brief listed; empty for a day without items.
   * @param day - local day of the brief.
   */
  async completeBrief(human: PrincipalId, entries: readonly string[], day: string): Promise<void> {
    await this.domain.transaction((tx) => {
      const buffer = tx.table('digest_buffer')
      for (const id of entries) {
        const row = buffer.get(id)
        if (row !== undefined && row.human === human) buffer.delete(id)
      }
      const state = tx.table('human_state').get(human) ?? this.stateOf(human)
      tx.table('human_state').put(human, { ...state, lastBriefDay: day })
    })
  }
}

/**
 * Read resident creation times for {@link InterruptionGate}.
 * @param residents - registry whose `get` returns the resident, or `undefined` when the id is unknown.
 * @returns the `residentCreatedAt` lookup. An unknown id yields `undefined`, which the check rejects.
 */
export function createdAtFromResidents(
  residents: { get(id: ResidentId): { readonly createdAt: number } | undefined },
): (resident: ResidentId) => number | undefined {
  return (resident) => {
    const view = residents.get(resident)
    if (view === undefined) return undefined
    return view.createdAt
  }
}
