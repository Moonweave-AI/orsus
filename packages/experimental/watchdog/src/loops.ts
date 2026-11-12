/**
 * Host-side bus causal-chain loop detection: similar envelope content among one
 * participant set freezes the thread through `ctx.agentBus` and posts a watchdog alert.
 * Content comparison is deterministic cosine over token and character-trigram counts so
 * tests need no live model. This tree has no in-process embedding that would not call a model route.
 * @module @moonweaveai/dsh-experimental-watchdog/loops
 */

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

/** Actor `ctx.agentBus.freeze` accepts: any human may freeze an open thread. */
export const WATCHDOG_BUS_FREEZE_ACTOR: BusLoopMember = { kind: 'human', principal: 'watchdog' }

/** A resident or human as the bus stores participants. */
export type BusLoopMember =
  | { readonly kind: 'agent'; readonly resident: string }
  | { readonly kind: 'human'; readonly principal: string }

/** Thread states the detector distinguishes. */
export type BusLoopThreadState = 'open' | 'frozen' | 'closed'

/** One stored bus thread as the detector reads it. */
export interface BusLoopThread {
  /** Thread id. */
  readonly id: string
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
  readonly id: string
  /** Thread this envelope belongs to. */
  readonly threadId: string
  /** Sender. */
  readonly from: BusLoopMember
  /** Body compared for similarity. */
  readonly content: string
  /** Causing envelope id when this is a reply. */
  readonly causedBy?: string | undefined
  /** Epoch milliseconds. */
  readonly createdAt: number
}

/**
 * Bus methods the detector consumes. The Host `ctx.agentBus` satisfies this
 * without this module importing the agent-bus package.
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
  freeze(threadId: string, reason: string, actor: BusLoopMember): Promise<unknown>
  /**
   * Read one thread.
   * @param threadId - thread to read.
   * @returns the thread, or `undefined` when none has that id.
   */
  thread(threadId: string): BusLoopThread | undefined
  /**
   * Read a thread and its envelopes for a participant.
   * @param threadId - thread to read.
   * @param reader - member who must be a participant.
   * @returns envelopes oldest first.
   */
  read(threadId: string, reader: BusLoopMember): { readonly envelopes: readonly BusLoopEnvelope[] }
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
   * Store a thread freeze request and emit `watchdog/thread-frozen`.
   * @param params - thread to record.
   * @returns the Host acknowledgement.
   */
  freezeThread?(params: { readonly threadId: string; readonly reason?: string }): Promise<unknown>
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

/** Deployment-varying detector settings. */
export interface BusLoopDetectorOptions {
  /** Similar envelopes in the window that trip the rule. Minimum 2. */
  readonly loopRepeatThreshold?: number
  /** Minutes of envelope `createdAt` included in the window. Minimum 1. */
  readonly windowMinutes?: number
  /** Inclusive cosine at which two bodies count as the same content. In `(0, 1]`. */
  readonly similarityThreshold?: number
  /**
   * Content similarity in `[0, 1]`. Defaults to {@link tokenCosineSimilarity}.
   * @param left - earlier envelope body.
   * @param right - later envelope body.
   * @returns cosine in `[0, 1]`.
   */
  readonly contentSimilarity?: (left: string, right: string) => number
  /** Actor passed to `agentBus.freeze`. Defaults to {@link WATCHDOG_BUS_FREEZE_ACTOR}. */
  readonly freezeActor?: BusLoopMember
  /**
   * Receives freeze or notify failures. The envelope listener itself never throws.
   * @param error - rejection or thrown value.
   */
  readonly report?: (error: unknown) => void
}

/** Validated detector settings. */
export interface ResolvedBusLoopDetectorOptions {
  /** Similar envelopes in the window that trip the rule. */
  readonly loopRepeatThreshold: number
  /** Window length in milliseconds. */
  readonly windowMs: number
  /** Inclusive cosine that counts two bodies as the same content. */
  readonly similarityThreshold: number
  /**
   * Content similarity in `[0, 1]`.
   * @param left - earlier envelope body.
   * @param right - later envelope body.
   * @returns cosine in `[0, 1]`.
   */
  readonly contentSimilarity: (left: string, right: string) => number
  /** Actor passed to `agentBus.freeze`. */
  readonly freezeActor: BusLoopMember
  /**
   * Receives freeze or notify failures.
   * @param error - rejection or thrown value.
   */
  readonly report: (error: unknown) => void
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
  readonly target: string
  /** Facts that do not include envelope bodies. */
  readonly evidence: BusLoopEvidence
}

/** Evidence stored on the incident; never includes envelope content. */
export interface BusLoopEvidence {
  /** Thread that tripped. */
  readonly threadId: string
  /** Size of the similar consecutive run. */
  readonly count: number
  /** Configured repeat threshold. */
  readonly threshold: number
  /** Sorted member keys of the thread participants. */
  readonly participantSet: readonly string[]
  /** Envelope ids in the similar run, oldest first. */
  readonly similarEnvelopeIds: readonly string[]
  /** Cosine of the last compared pair in the run, or `null` when the chain is empty or a singleton. */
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
  return dot / Math.sqrt(normA * normB)
}

/**
 * Validate detector options. Misconfiguration fails before any listener is attached.
 * @param options - caller-supplied settings.
 * @returns resolved settings.
 * @throws WatchdogConfigError when a tunable is out of range.
 */
export function resolveBusLoopDetectorOptions(
  options: BusLoopDetectorOptions = {},
): ResolvedBusLoopDetectorOptions {
  const loopRepeatThreshold = options.loopRepeatThreshold ?? DEFAULT_LOOP_REPEAT_THRESHOLD
  const windowMinutes = options.windowMinutes ?? DEFAULT_LOOP_WINDOW_MINUTES
  const similarityThreshold = options.similarityThreshold ?? DEFAULT_CONTENT_SIMILARITY_THRESHOLD
  requirePositiveInteger('loopRepeatThreshold', loopRepeatThreshold, 2)
  requirePositiveInteger('windowMinutes', windowMinutes, 1)
  if (!(similarityThreshold > 0) || similarityThreshold > 1 || !Number.isFinite(similarityThreshold)) {
    throw new WatchdogConfigError('similarityThreshold must be a finite number in (0, 1].')
  }
  return {
    loopRepeatThreshold,
    windowMs: windowMinutes * 60_000,
    similarityThreshold,
    contentSimilarity: options.contentSimilarity ?? tokenCosineSimilarity,
    freezeActor: options.freezeActor ?? WATCHDOG_BUS_FREEZE_ACTOR,
    report: options.report ?? noopReport,
  }
}

/**
 * Evaluate one tip envelope against its causal chain inside the time window.
 * @param thread - thread the tip belongs to.
 * @param envelopes - stored envelopes on that thread, any order.
 * @param tipId - envelope that just arrived.
 * @param options - resolved detector settings.
 * @returns whether the similar consecutive run meets `loopRepeatThreshold`.
 */
export function evaluateBusCausalLoop(
  thread: BusLoopThread,
  envelopes: readonly BusLoopEnvelope[],
  tipId: string,
  options: ResolvedBusLoopDetectorOptions,
): BusLoopEvaluation {
  const participantSet = [...new Set(thread.participants.map(busLoopMemberKey))].sort()
  const empty = emptyEvaluation(thread.id, options.loopRepeatThreshold, participantSet)
  switch (thread.state) {
    case 'open':
      break
    case 'frozen':
    case 'closed':
      return empty
    default:
      return assertNever(thread.state, 'BusLoopThread.state')
  }
  const byId = new Map<string, BusLoopEnvelope>()
  for (const envelope of envelopes) {
    if (envelope.threadId === thread.id) byId.set(envelope.id, envelope)
  }
  const tip = byId.get(tipId)
  if (tip === undefined) return empty
  const chain = causalChain(byId, tip)
  const windowStart = tip.createdAt - options.windowMs
  const windowed = chain.filter(envelope => envelope.createdAt >= windowStart)

  let previous: BusLoopEnvelope | undefined
  let streak: BusLoopEnvelope[] = []
  let lastSimilarity: number | null = null
  for (const current of windowed) {
    if (previous === undefined) {
      streak = [current]
    } else {
      const similarity = options.contentSimilarity(previous.content, current.content)
      lastSimilarity = similarity
      if (similarity >= options.similarityThreshold) streak.push(current)
      else streak = [current]
    }
    previous = current
  }
  const triggered = streak.length >= options.loopRepeatThreshold
  return {
    triggered,
    rule: BUS_LOOP_RULE,
    action: 'freeze-thread',
    target: thread.id,
    evidence: {
      threadId: thread.id,
      count: streak.length,
      threshold: options.loopRepeatThreshold,
      participantSet,
      similarEnvelopeIds: triggered ? streak.map(envelope => envelope.id) : [],
      lastSimilarity,
    },
  }
}

/**
 * Subscribe to `ctx.agentBus.onEnvelope`, freeze a looping thread through the bus, and
 * post a watchdog alert when `ctx.watchdog` is present.
 * @param ctx - Host context providing `agentBus` and `effect`.
 * @param options - detector tunables.
 * @returns disposer and an idle drain for tests.
 * @throws WatchdogConfigError when a tunable is out of range.
 */
export function installBusLoopDetector(
  ctx: BusLoopContext,
  options: BusLoopDetectorOptions = {},
): BusLoopDetectorHandle {
  const config = resolveBusLoopDetectorOptions(options)
  const pending = new Set<Promise<void>>()
  const handled = new Set<string>()
  let stopListen: (() => void) | undefined = ctx.agentBus.onEnvelope((envelope) => {
    const work = inspect(ctx, envelope, config, handled)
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

async function inspect(
  ctx: BusLoopContext,
  envelope: BusLoopEnvelope,
  config: ResolvedBusLoopDetectorOptions,
  handled: Set<string>,
): Promise<void> {
  if (handled.has(envelope.threadId)) return
  let thread: BusLoopThread | undefined
  try {
    thread = ctx.agentBus.thread(envelope.threadId)
  } catch (error: unknown) {
    config.report(error)
    return
  }
  if (thread === undefined) return
  let transcript: { readonly envelopes: readonly BusLoopEnvelope[] }
  try {
    transcript = ctx.agentBus.read(envelope.threadId, thread.starter)
  } catch (error: unknown) {
    config.report(error)
    return
  }
  const verdict = evaluateBusCausalLoop(thread, transcript.envelopes, envelope.id, config)
  if (!verdict.triggered) return
  handled.add(envelope.threadId)
  try {
    await ctx.agentBus.freeze(envelope.threadId, BUS_LOOP_FREEZE_REASON, config.freezeActor)
  } catch (error: unknown) {
    if (!isIgnorableFreezeFailure(error)) {
      handled.delete(envelope.threadId)
      config.report(error)
      return
    }
  }
  const watchdog = ctx.watchdog
  if (watchdog === undefined) return
  try {
    if (watchdog.freezeThread !== undefined) {
      await watchdog.freezeThread({ threadId: envelope.threadId, reason: BUS_LOOP_FREEZE_REASON })
    }
    await watchdog.notify({ item: alertItem(verdict) })
  } catch (error: unknown) {
    config.report(error)
  }
}

function alertItem(verdict: BusLoopEvaluation): WatchdogNotificationItem {
  const evidence: WatchdogEvidence = {
    count: verdict.evidence.count,
    threshold: verdict.evidence.threshold,
    participantSet: verdict.evidence.participantSet,
    similarEnvelopeIds: verdict.evidence.similarEnvelopeIds,
  }
  return {
    title: 'Bus causal loop frozen',
    body: `Thread ${verdict.target} repeated similar envelopes ${verdict.evidence.count} times.`,
    kind: 'alert',
    rule: BUS_LOOP_RULE,
    action: 'freeze-thread',
    target: verdict.target,
    evidence,
  }
}

function causalChain(byId: ReadonlyMap<string, BusLoopEnvelope>, tip: BusLoopEnvelope): BusLoopEnvelope[] {
  const chain: BusLoopEnvelope[] = []
  const seen = new Set<string>()
  let current: BusLoopEnvelope | undefined = tip
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id)
    chain.push(current)
    current = current.causedBy === undefined ? undefined : byId.get(current.causedBy)
  }
  chain.reverse()
  return chain
}

function emptyEvaluation(
  threadId: string,
  threshold: number,
  participantSet: readonly string[],
): BusLoopEvaluation {
  return {
    triggered: false,
    rule: BUS_LOOP_RULE,
    action: 'freeze-thread',
    target: threadId,
    evidence: {
      threadId,
      count: 0,
      threshold,
      participantSet,
      similarEnvelopeIds: [],
      lastSimilarity: null,
    },
  }
}

function featureBag(text: string): Map<string, number> {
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

function requirePositiveInteger(field: string, value: number, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new WatchdogConfigError(`${field} must be an integer of at least ${minimum}.`)
  }
}

function isIgnorableFreezeFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  const code = error.code
  return code === 'thread-frozen' || code === 'thread-closed'
}

function noopReport(_error: unknown): void {}

function assertNever(value: never, context: string): never {
  throw new Error(`unreachable variant in ${context}: ${JSON.stringify(value)}`)
}
