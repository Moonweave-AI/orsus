/**
 * Host-side bus causal-chain loop detection: similar envelope content among the senders of
 * one causal chain freezes the thread through `ctx.agentBus` and posts a watchdog alert.
 * Content comparison is deterministic cosine over token and character-trigram counts so
 * tests need no live model. This tree has no in-process embedding that would not call a model route.
 * @module @moonweaveai/cantilune-experimental-watchdog
 */

import type { EnvelopeId, ThreadId } from '@moonweaveai/cantilune-experimental-agent-bus/types'
import type { MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import { WatchdogConfigError } from './errors.ts'
import type { WatchdogEvidence, WatchdogNotificationItem } from './types.ts'

/** Rule name recorded on a bus causal-loop incident. */
export const BUS_LOOP_RULE = 'bus-loop-repeat'

/** Freeze reason stored on the bus thread. */
export const BUS_LOOP_FREEZE_REASON = 'bus-loop-repeat'

/** Identical to the monitor `loopRepeatThreshold` default. */
export const DEFAULT_LOOP_REPEAT_THRESHOLD = 4

/** Rolling window, in minutes, over which similar envelopes are counted. */
export const DEFAULT_LOOP_WINDOW_MINUTES = 15

/** Minimum cosine that counts two envelope bodies as the same content. */
export const DEFAULT_CONTENT_SIMILARITY_THRESHOLD = 0.85

/** Trimmed body length below which an envelope is not compared at all. */
export const DEFAULT_MIN_CONTENT_LENGTH = 12

/** Most recent chain envelopes compared pairwise. */
export const DEFAULT_MAX_CHAIN_ENVELOPES = 32

/** Seconds, on the envelope clock, before a thread whose check failed is checked again. */
export const DEFAULT_FAILURE_BACKOFF_SECONDS = 60

/** Threads whose failure backoff or last freeze time is remembered. */
export const DEFAULT_MAX_TRACKED_THREADS = 1024

/** Actor `ctx.agentBus.freeze` accepts: any human may freeze an open thread. */
export const WATCHDOG_BUS_FREEZE_ACTOR: BusLoopMember = { kind: 'human', principal: 'watchdog' }

/** A resident or human as the bus stores participants. */
export type BusLoopMember = MemberRef

/** Thread states the detector distinguishes. */
export type BusLoopThreadState = 'open' | 'frozen' | 'closed'

/** One stored bus thread as the detector reads it. */
export interface BusLoopThread {
  /** Thread id. */
  readonly id: ThreadId
  /** Whether the thread still accepts envelopes. */
  readonly state: BusLoopThreadState
  /** Expanded members on the thread. */
  readonly participants: readonly BusLoopMember[]
  /** Member used as `read` principal. */
  readonly starter: BusLoopMember
}

/** One stored envelope as the detector reads it. */
export interface BusLoopEnvelope {
  /** Envelope id. */
  readonly id: EnvelopeId
  /** Thread this envelope belongs to. */
  readonly threadId: ThreadId
  /** Sender. */
  readonly from: BusLoopMember
  /** Body compared for similarity. */
  readonly content: string
  /** Causing envelope id when this is a reply. */
  readonly causedBy?: EnvelopeId | undefined
  /** Epoch milliseconds. */
  readonly createdAt: number
}

/**
 * Bus methods the detector consumes. The Host `ctx.agentBus` (`AgentBusService`) satisfies
 * this structurally; a type-level test in this package keeps that true.
 */
export interface BusLoopBus {
  /**
   * Observe envelopes after delivery records are stored.
   * @param listener - called with the stored envelope.
   * @returns a disposer that removes the listener.
   */
  onEnvelope(listener: (envelope: BusLoopEnvelope) => void): () => void
  /**
   * Freeze an open thread.
   * @param threadId - thread to freeze.
   * @param reason - non-empty explanation stored on the thread.
   * @param actor - who is freezing it; {@link WATCHDOG_BUS_FREEZE_ACTOR} is a human.
   * @returns the frozen thread, or any acknowledgement the bus returns.
   */
  freeze(threadId: ThreadId, reason: string, actor: BusLoopMember): Promise<unknown>
  /**
   * Read one thread.
   * @param threadId - thread to read.
   * @returns the thread, or `undefined` when none has that id.
   */
  thread(threadId: ThreadId): BusLoopThread | undefined
  /**
   * Read a thread and its envelopes for a participant.
   * @param threadId - thread to read.
   * @param reader - member who must be a participant.
   * @returns envelopes oldest first.
   */
  read(threadId: ThreadId, reader: BusLoopMember): { readonly envelopes: readonly BusLoopEnvelope[] }
}

/** Watchdog Host methods used to record the freeze and post the alert. */
export interface BusLoopWatchdog {
  /**
   * Store an incident and emit `watchdog/alert`.
   * @param params - notification payload.
   * @returns the Host acknowledgement.
   */
  notify(params: { readonly item: WatchdogNotificationItem }): Promise<unknown>
  /**
   * Store a thread freeze request and emit `watchdog/thread-frozen`. The record is not
   * enforcement: only `agentBus.freeze` stops the thread.
   * @param params - thread to record.
   * @returns the Host acknowledgement.
   */
  freezeThread?(params: { readonly threadId: ThreadId; readonly reason?: string }): Promise<unknown>
}

/** Host context the detector binds to. */
export interface BusLoopContext {
  /** Agent bus the detector observes and freezes. */
  readonly agentBus: BusLoopBus
  /** Optional Host watchdog used to record the incident and alert. */
  readonly watchdog?: BusLoopWatchdog | undefined
  /**
   * Register a disposer on the owning fiber.
   * @param factory - returns the disposer.
   * @param label - effect label.
   * @returns a handle the fiber already tracks; callers may ignore it.
   */
  effect(factory: () => () => void, label?: string): unknown
}

/** Step of the detector that failed. */
export type BusLoopFailureStage = 'thread' | 'read' | 'evaluate' | 'freeze' | 'record' | 'notify'

/** One failure the detector could not recover from. */
export interface BusLoopFailure {
  /** Step that failed. */
  readonly stage: BusLoopFailureStage
  /** Thread being checked. */
  readonly threadId: ThreadId
  /** Rejection or thrown value. */
  readonly error: unknown
  /** What is now known about the thread and the alert, for the operator. */
  readonly outcome: string
}

/** Deployment-varying detector settings. */
export interface BusLoopDetectorOptions {
  /**
   * Receives every failure the detector cannot recover from, including a freeze the bus
   * refused and an alert whose delivery is unknown. Required so no failure is silent. It
   * should not throw; a throw is written to stderr and the detector continues.
   * @param failure - failed step, thread, error, and resulting state.
   */
  readonly report: (failure: BusLoopFailure) => void
  /** Similar envelopes in the window that trip the rule. Minimum 2. */
  readonly loopRepeatThreshold?: number
  /** Minutes of envelope `createdAt` included in the window. Minimum 1. */
  readonly windowMinutes?: number
  /** Inclusive cosine at which two bodies count as the same content. In `(0, 1]`. */
  readonly similarityThreshold?: number
  /** Trimmed body length an envelope needs to be compared. Minimum 1. */
  readonly minContentLength?: number
  /** Most recent chain envelopes compared pairwise. At least `loopRepeatThreshold`. */
  readonly maxChainEnvelopes?: number
  /** Seconds before a thread whose check failed is checked again. Minimum 1. */
  readonly failureBackoffSeconds?: number
  /** Threads whose failure backoff or freeze time is remembered; the oldest is dropped. Minimum 1. */
  readonly maxTrackedThreads?: number
  /**
   * Content similarity in `[0, 1]`. Defaults to {@link tokenCosineSimilarity}. A result that
   * is NaN or outside `[0, 1]` throws {@link WatchdogConfigError}.
   * @param left - earlier envelope body.
   * @param right - later envelope body.
   * @returns similarity in `[0, 1]`.
   */
  readonly contentSimilarity?: (left: string, right: string) => number
  /** Actor passed to `agentBus.freeze`. Defaults to {@link WATCHDOG_BUS_FREEZE_ACTOR}. */
  readonly freezeActor?: BusLoopMember
}

/** Validated detector settings. */
export interface ResolvedBusLoopDetectorOptions {
  /** Similar envelopes in the window that trip the rule. */
  readonly loopRepeatThreshold: number
  /** Window length in milliseconds. */
  readonly windowMs: number
  /** Inclusive cosine that counts two bodies as the same content. */
  readonly similarityThreshold: number
  /** Trimmed body length an envelope needs to be compared. */
  readonly minContentLength: number
  /** Most recent chain envelopes compared pairwise. */
  readonly maxChainEnvelopes: number
  /** Failure backoff in milliseconds. */
  readonly failureBackoffMs: number
  /** Threads whose failure backoff or freeze time is remembered. */
  readonly maxTrackedThreads: number
  /**
   * Content similarity in `[0, 1]`; throws {@link WatchdogConfigError} on any other result.
   * @param left - earlier envelope body.
   * @param right - later envelope body.
   * @returns similarity in `[0, 1]`.
   */
  readonly contentSimilarity: (left: string, right: string) => number
  /** Actor passed to `agentBus.freeze`. */
  readonly freezeActor: BusLoopMember
  /**
   * Receives failures the detector cannot recover from.
   * @param failure - failed step, thread, error, and resulting state.
   */
  readonly report: (failure: BusLoopFailure) => void
}

/** Result of evaluating one causal chain against the loop rule. */
export interface BusLoopEvaluation {
  /** Whether the rule tripped. */
  readonly triggered: boolean
  /** Rule name. */
  readonly rule: typeof BUS_LOOP_RULE
  /** Remediation the installer applies. */
  readonly action: 'freeze-thread'
  /** Thread id. */
  readonly target: ThreadId
  /** Facts that do not include envelope bodies. */
  readonly evidence: BusLoopEvidence
}

/** Evidence stored on the incident; never includes envelope content. */
export interface BusLoopEvidence {
  /** Thread that tripped. */
  readonly threadId: ThreadId
  /** Envelopes in the window that are similar to another envelope in the window. */
  readonly count: number
  /** Configured repeat threshold. */
  readonly threshold: number
  /** Sorted member keys of the senders of the similar envelopes. */
  readonly participantSet: readonly string[]
  /** Ids of the similar envelopes, oldest first; empty unless the rule tripped. */
  readonly similarEnvelopeIds: readonly EnvelopeId[]
  /** Highest similarity between the tip and an earlier compared envelope, or `null` when the tip was not compared. */
  readonly lastSimilarity: number | null
}

/** Disposer and drain handle returned by {@link installBusLoopDetector}. */
export interface BusLoopDetectorHandle {
  /** Remove the envelope listener. Idempotent. */
  dispose(): void
  /**
   * Wait until every freeze/alert started so far has settled.
   * @returns after the in-flight set is empty.
   */
  idle(): Promise<void>
}

/**
 * Stable key for a bus member, matching agent-bus `memberKey`.
 * @param member - resident or human.
 * @returns `agent:<id>` or `human:<principal>`.
 */
export function busLoopMemberKey(member: BusLoopMember): string {
  switch (member.kind) {
    case 'agent':
      return `agent:${member.resident}`
    case 'human':
      return `human:${member.principal}`
    default:
      return assertNever(member, 'BusLoopMember.kind')
  }
}

/**
 * Cosine similarity of bag-of-tokens plus character-trigram counts.
 * @param left - first envelope body.
 * @param right - second envelope body.
 * @returns 1 when both are empty or identical; 0 when either bag is empty and the other is not.
 */
export function tokenCosineSimilarity(left: string, right: string): number {
  if (left === right) return 1
  const a = featureBag(left)
  const b = featureBag(right)
  if (a.size === 0 && b.size === 0) return 1
  let dot = 0
  let normA = 0
  let normB = 0
  for (const value of a.values()) normA += value * value
  for (const value of b.values()) normB += value * value
  if (normA === 0 || normB === 0) return 0
  for (const [key, value] of a) {
    const other = b.get(key)
    if (other !== undefined) dot += value * other
  }
  return Math.min(1, dot / Math.sqrt(normA * normB))
}

/**
 * Validate detector options. Misconfiguration fails before any listener is attached.
 * @param options - caller-supplied settings.
 * @returns resolved settings.
 * @throws WatchdogConfigError when a tunable is out of range.
 */
export function resolveBusLoopDetectorOptions(options: BusLoopDetectorOptions): ResolvedBusLoopDetectorOptions {
  const loopRepeatThreshold = options.loopRepeatThreshold ?? DEFAULT_LOOP_REPEAT_THRESHOLD
  const windowMinutes = options.windowMinutes ?? DEFAULT_LOOP_WINDOW_MINUTES
  const similarityThreshold = options.similarityThreshold ?? DEFAULT_CONTENT_SIMILARITY_THRESHOLD
  const minContentLength = options.minContentLength ?? DEFAULT_MIN_CONTENT_LENGTH
  const maxChainEnvelopes = options.maxChainEnvelopes ?? DEFAULT_MAX_CHAIN_ENVELOPES
  const failureBackoffSeconds = options.failureBackoffSeconds ?? DEFAULT_FAILURE_BACKOFF_SECONDS
  const maxTrackedThreads = options.maxTrackedThreads ?? DEFAULT_MAX_TRACKED_THREADS
  requireInteger('loopRepeatThreshold', loopRepeatThreshold, 2)
  requireInteger('windowMinutes', windowMinutes, 1)
  requireInteger('minContentLength', minContentLength, 1)
  requireInteger('maxChainEnvelopes', maxChainEnvelopes, loopRepeatThreshold)
  requireInteger('failureBackoffSeconds', failureBackoffSeconds, 1)
  requireInteger('maxTrackedThreads', maxTrackedThreads, 1)
  if (!(similarityThreshold > 0) || similarityThreshold > 1 || !Number.isFinite(similarityThreshold)) {
    throw new WatchdogConfigError('similarityThreshold must be a finite number in (0, 1].')
  }
  return {
    loopRepeatThreshold,
    windowMs: windowMinutes * 60_000,
    similarityThreshold,
    minContentLength,
    maxChainEnvelopes,
    failureBackoffMs: failureBackoffSeconds * 1_000,
    maxTrackedThreads,
    contentSimilarity: checkedSimilarity(options.contentSimilarity ?? tokenCosineSimilarity),
    freezeActor: options.freezeActor ?? WATCHDOG_BUS_FREEZE_ACTOR,
    report: options.report,
  }
}

/**
 * Evaluate one tip envelope against its causal chain inside the time window. Every compared
 * envelope in the window counts when it is similar to at least one other compared envelope
 * in the window, so alternating senders with varied wording and one dissimilar envelope in
 * the middle do not reset the count.
 * @param thread - thread the tip belongs to.
 * @param envelopes - stored envelopes on that thread, any order.
 * @param tipId - envelope that just arrived.
 * @param options - resolved detector settings.
 * @param notBefore - envelopes created at or before this epoch millisecond are ignored, such
 * as the moment this detector froze the thread before a human unfroze it.
 * @returns whether the similar envelope count meets `loopRepeatThreshold`.
 * @throws WatchdogConfigError when a custom `contentSimilarity` returns an invalid value.
 */
export function evaluateBusCausalLoop(
  thread: BusLoopThread,
  envelopes: readonly BusLoopEnvelope[],
  tipId: EnvelopeId,
  options: ResolvedBusLoopDetectorOptions,
  notBefore: number = Number.NEGATIVE_INFINITY,
): BusLoopEvaluation {
  const empty = emptyEvaluation(thread.id, options.loopRepeatThreshold)
  if (!isOpen(thread.state)) return empty
  const byId = new Map<EnvelopeId, BusLoopEnvelope>()
  for (const envelope of envelopes) {
    if (envelope.threadId === thread.id) byId.set(envelope.id, envelope)
  }
  const tip = byId.get(tipId)
  if (tip === undefined) return empty
  const windowStart = tip.createdAt - options.windowMs
  const inWindow = (envelope: BusLoopEnvelope): boolean => envelope.createdAt >= windowStart && envelope.createdAt > notBefore
  const chain = causalChain(byId, tip, inWindow, options.maxChainEnvelopes)
  const compared = chain.filter(envelope => envelope.content.trim().length >= options.minContentLength)

  const similar = new Set<number>()
  let tipSimilarity: number | null = null
  const tipIndex = compared.length - 1
  const tipCompared = compared[tipIndex] === tip
  activeBagCache = new Map()
  try {
    for (const [later, laterEnvelope] of compared.entries()) {
      for (const [earlier, earlierEnvelope] of compared.slice(0, later).entries()) {
        const similarity = options.contentSimilarity(earlierEnvelope.content, laterEnvelope.content)
        if (later === tipIndex && tipCompared) {
          tipSimilarity = tipSimilarity === null ? similarity : Math.max(tipSimilarity, similarity)
        }
        if (similarity >= options.similarityThreshold) {
          similar.add(earlier)
          similar.add(later)
        }
      }
    }
  } finally {
    activeBagCache = undefined
  }
  const members = compared.filter((_, index) => similar.has(index))
  const triggered = members.length >= options.loopRepeatThreshold
  return {
    triggered,
    rule: BUS_LOOP_RULE,
    action: 'freeze-thread',
    target: thread.id,
    evidence: {
      threadId: thread.id,
      count: members.length,
      threshold: options.loopRepeatThreshold,
      participantSet: [...new Set(members.map(envelope => busLoopMemberKey(envelope.from)))].sort(),
      similarEnvelopeIds: triggered ? members.map(envelope => envelope.id) : [],
      lastSimilarity: tipSimilarity,
    },
  }
}

/**
 * Subscribe to `ctx.agentBus.onEnvelope`, freeze a looping thread through the bus, and
 * post a watchdog alert when `ctx.watchdog` is present.
 *
 * Only `agentBus.freeze` enforces anything. `watchdog.freezeThread` and `watchdog.notify`
 * store records (`enforced: false`). A freeze the bus refuses (for example `freeze-forbidden`)
 * leaves the thread open: the detector reports it, then skips that thread until
 * `failureBackoffSeconds` have passed on the envelope clock. An alert or record that fails
 * after the freeze is reported once and is not retried, since its delivery state is unknown.
 * @param ctx - Host context providing `agentBus` and `effect`.
 * @param options - detector tunables and the required failure sink.
 * @returns disposer and an idle drain for tests.
 * @throws WatchdogConfigError when a tunable is out of range.
 */
export function installBusLoopDetector(
  ctx: BusLoopContext,
  options: BusLoopDetectorOptions,
): BusLoopDetectorHandle {
  const config = resolveBusLoopDetectorOptions(options)
  const pending = new Set<Promise<void>>()
  const state: DetectorState = {
    inFlight: new Set(),
    retryAt: new Map(),
    frozenAt: new Map(),
  }
  let stopListen: (() => void) | undefined = ctx.agentBus.onEnvelope((envelope) => {
    const work = inspect(ctx, envelope, config, state)
    pending.add(work)
    void work.finally(() => {
      pending.delete(work)
    })
  })

  const dispose = (): void => {
    stopListen?.()
    stopListen = undefined
  }

  ctx.effect(() => dispose, 'watchdog: bus-loop-detector')

  return {
    dispose,
    idle: async () => {
      while (pending.size > 0) await Promise.all([...pending])
    },
  }
}

/** Per-detector memory; every map is bounded by `maxTrackedThreads` or by concurrency. */
interface DetectorState {
  /** Threads whose freeze or alert is awaiting the bus. */
  readonly inFlight: Set<ThreadId>
  /** Thread to the envelope time before which a failed check is not repeated. */
  readonly retryAt: Map<ThreadId, number>
  /** Thread to the tip time of the envelope that tripped this detector's last freeze. */
  readonly frozenAt: Map<ThreadId, number>
}

type FreezeOutcome = 'frozen' | 'already-frozen' | 'closed'

function inspect(
  ctx: BusLoopContext,
  envelope: BusLoopEnvelope,
  config: ResolvedBusLoopDetectorOptions,
  state: DetectorState,
): Promise<void> {
  const threadId = envelope.threadId
  // A root envelope starts a chain of one; only replies can extend a loop.
  if (envelope.causedBy === undefined) return Promise.resolve()
  if (state.inFlight.has(threadId)) return Promise.resolve()
  const retryAt = state.retryAt.get(threadId)
  if (retryAt !== undefined && envelope.createdAt < retryAt) return Promise.resolve()
  return check(ctx, envelope, config, state)
}

async function check(
  ctx: BusLoopContext,
  envelope: BusLoopEnvelope,
  config: ResolvedBusLoopDetectorOptions,
  state: DetectorState,
): Promise<void> {
  const threadId = envelope.threadId
  const failBackoff = (stage: BusLoopFailureStage, error: unknown, outcome: string): void => {
    remember(state.retryAt, threadId, envelope.createdAt + config.failureBackoffMs, config.maxTrackedThreads)
    safeReport(config, { stage, threadId, error, outcome })
  }
  let thread: BusLoopThread | undefined
  try {
    thread = ctx.agentBus.thread(threadId)
  } catch (error: unknown) {
    failBackoff('thread', error, 'Thread state unread; loop check skipped until the backoff passes.')
    return
  }
  if (thread === undefined) return
  if (!isOpen(thread.state)) {
    state.retryAt.delete(threadId)
    return
  }
  let transcript: { readonly envelopes: readonly BusLoopEnvelope[] }
  try {
    transcript = ctx.agentBus.read(threadId, thread.starter)
  } catch (error: unknown) {
    failBackoff('read', error, 'Thread transcript unread; loop check skipped until the backoff passes.')
    return
  }
  let verdict: BusLoopEvaluation
  try {
    verdict = evaluateBusCausalLoop(thread, transcript.envelopes, envelope.id, config, state.frozenAt.get(threadId))
  } catch (error: unknown) {
    failBackoff('evaluate', error, 'Loop evaluation failed; loop check skipped until the backoff passes.')
    return
  }
  state.retryAt.delete(threadId)
  if (!verdict.triggered) return

  state.inFlight.add(threadId)
  try {
    await freezeAndAlert(ctx, envelope, verdict, config, state, failBackoff)
  } finally {
    state.inFlight.delete(threadId)
  }
}

async function freezeAndAlert(
  ctx: BusLoopContext,
  envelope: BusLoopEnvelope,
  verdict: BusLoopEvaluation,
  config: ResolvedBusLoopDetectorOptions,
  state: DetectorState,
  failBackoff: (stage: BusLoopFailureStage, error: unknown, outcome: string) => void,
): Promise<void> {
  const threadId = envelope.threadId
  let outcome: FreezeOutcome
  try {
    await ctx.agentBus.freeze(threadId, BUS_LOOP_FREEZE_REASON, config.freezeActor)
    outcome = 'frozen'
  } catch (error: unknown) {
    const code = failureCode(error)
    if (code === 'thread-frozen') outcome = 'already-frozen'
    else if (code === 'thread-closed') outcome = 'closed'
    else {
      failBackoff('freeze', error, 'Loop detected but the thread is still open; the freeze is retried after the backoff.')
      return
    }
  }
  remember(state.frozenAt, threadId, envelope.createdAt, config.maxTrackedThreads)

  const watchdog = ctx.watchdog
  if (watchdog === undefined) return
  if (watchdog.freezeThread !== undefined) {
    try {
      await watchdog.freezeThread({ threadId, reason: BUS_LOOP_FREEZE_REASON })
    } catch (error: unknown) {
      safeReport(config, {
        stage: 'record',
        threadId,
        error,
        outcome: `Thread freeze result is ${outcome}; the watchdog freeze record was not stored.`,
      })
    }
  }
  try {
    await watchdog.notify({ item: alertItem(verdict, outcome) })
  } catch (error: unknown) {
    safeReport(config, {
      stage: 'notify',
      threadId,
      error,
      outcome: `Thread freeze result is ${outcome}; whether the alert was stored is unknown and it is not retried.`,
    })
  }
}

const OUTCOME_TEXT: Record<FreezeOutcome, { readonly title: string; readonly tail: string }> = {
  frozen: { title: 'Bus causal loop frozen', tail: 'the detector froze it' },
  'already-frozen': { title: 'Bus causal loop on a frozen thread', tail: 'it was already frozen' },
  closed: { title: 'Bus causal loop on a closed thread', tail: 'it is closed and was not frozen' },
}

function alertItem(verdict: BusLoopEvaluation, outcome: FreezeOutcome): WatchdogNotificationItem {
  const evidence: WatchdogEvidence = {
    count: verdict.evidence.count,
    threshold: verdict.evidence.threshold,
    participantSet: verdict.evidence.participantSet,
    similarEnvelopeIds: verdict.evidence.similarEnvelopeIds,
  }
  const text = OUTCOME_TEXT[outcome]
  return {
    title: text.title,
    body: `Thread ${verdict.target}: ${verdict.evidence.count} similar envelopes among ${verdict.evidence.participantSet.join(', ')}; ${text.tail}.`,
    kind: 'alert',
    rule: BUS_LOOP_RULE,
    action: 'freeze-thread',
    target: verdict.target,
    evidence,
  }
}

function causalChain(
  byId: ReadonlyMap<EnvelopeId, BusLoopEnvelope>,
  tip: BusLoopEnvelope,
  inWindow: (envelope: BusLoopEnvelope) => boolean,
  limit: number,
): BusLoopEnvelope[] {
  const chain: BusLoopEnvelope[] = []
  const seen = new Set<EnvelopeId>()
  let current: BusLoopEnvelope | undefined = tip
  while (current !== undefined && !seen.has(current.id) && chain.length < limit && inWindow(current)) {
    seen.add(current.id)
    chain.push(current)
    current = current.causedBy === undefined ? undefined : byId.get(current.causedBy)
  }
  chain.reverse()
  return chain
}

function emptyEvaluation(threadId: ThreadId, threshold: number): BusLoopEvaluation {
  return {
    triggered: false,
    rule: BUS_LOOP_RULE,
    action: 'freeze-thread',
    target: threadId,
    evidence: {
      threadId,
      count: 0,
      threshold,
      participantSet: [],
      similarEnvelopeIds: [],
      lastSimilarity: null,
    },
  }
}

/** Feature bags of the bodies in the evaluation running now; the evaluation is synchronous. */
let activeBagCache: Map<string, Map<string, number>> | undefined

function featureBag(text: string): Map<string, number> {
  const cached = activeBagCache?.get(text)
  if (cached !== undefined) return cached
  const bag = buildFeatureBag(text)
  activeBagCache?.set(text, bag)
  return bag
}

function buildFeatureBag(text: string): Map<string, number> {
  const normalized = text.normalize('NFKC').toLowerCase()
  const bag = new Map<string, number>()
  const bump = (key: string): void => {
    bag.set(key, (bag.get(key) ?? 0) + 1)
  }
  for (const token of normalized.match(/\p{L}+\p{N}*|\p{N}+/gu) ?? []) bump(`w:${token}`)
  const compact = normalized.replace(/\s+/g, ' ').trim()
  if (compact.length >= 3) {
    for (let index = 0; index <= compact.length - 3; index++) bump(`g:${compact.slice(index, index + 3)}`)
  } else if (compact.length > 0) {
    bump(`g:${compact}`)
  }
  return bag
}

/** Deliver a failure; a throwing `report` is written to stderr so no failure path rejects. */
function safeReport(config: ResolvedBusLoopDetectorOptions, failure: BusLoopFailure): void {
  try {
    config.report(failure)
  } catch (reportError: unknown) {
    process.stderr.write(
      `bus-loop-detector: report threw while reporting a ${failure.stage} failure on thread ${failure.threadId}: ${String(reportError)}\n`,
    )
  }
}

function isOpen(state: BusLoopThreadState): boolean {
  switch (state) {
    case 'open':
      return true
    case 'frozen':
    case 'closed':
      return false
    default:
      return assertNever(state, 'BusLoopThread.state')
  }
}

function checkedSimilarity(
  similarity: (left: string, right: string) => number,
): (left: string, right: string) => number {
  return (left, right) => {
    const value = similarity(left, right)
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new WatchdogConfigError(`contentSimilarity must return a number in [0, 1]; it returned ${String(value)}.`)
    }
    return value
  }
}

/** Insert or refresh an entry, dropping the oldest entries beyond `cap`. */
function remember<K, V>(map: Map<K, V>, key: K, value: V, cap: number): void {
  map.delete(key)
  map.set(key, value)
  for (const oldest of map.keys()) {
    if (map.size <= cap) break
    map.delete(oldest)
  }
}

function requireInteger(field: string, value: number, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new WatchdogConfigError(`${field} must be an integer of at least ${minimum}.`)
  }
}

function failureCode(error: unknown): unknown {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return error.code
}

function assertNever(value: never, context: string): never {
  throw new Error(`unreachable variant in ${context}: ${JSON.stringify(value)}`)
}
