/**
 * L4 deterministic-first CUA escalation router strictly executing the 3-tier ladder:
 * L0 (protocol/CDP/IPC, <5ms, 0 tokens) -> L1 (compressed A11y short-ID tree, 10-50ms) ->
 * L2 (Set-of-Mark visual grounding + coordinate fallback, 100-300ms).
 * @module @moonweaveai/orsus-cua/router
 */

import type { Context } from '@moonweaveai/cordis'
import {
  computeTreeStateHash,
  verifyPostActionDiff,
  type CompressedUiNode,
  type UiBounds,
} from './tree-diff.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Deterministic-first CUA action router and tier telemetry service. */
    cuaRouter: DeterministicActionRouter
  }
}

/** Execution tier in the CUA 2.0 deterministic-first escalation ladder. */
export type ActionTier = 'L0' | 'L1' | 'L2'

/** Supported semantic action kinds routed by {@link DeterministicActionRouter}. */
export type RouterActionKind = 'click' | 'setValue' | 'waitForNode' | 'hover' | 'scroll' | 'pressKey' | 'typeText'

/** Numbered Set-of-Mark (SoM) overlay box derived from interactive UI nodes for L2 visual grounding. */
export interface SetOfMarkBox {
  /** One-based marker number rendered on the visual overlay. */
  readonly markId: number
  /** Stable short ID of the underlying compressed node. */
  readonly shortId: string
  /** Canonical normalized role. */
  readonly role: string
  /** Accessible label. */
  readonly name: string
  /** Element bounding box in window/viewport coordinates. */
  readonly bounds: UiBounds
  /** Center point `[x, y]` targeted by pointer dispatch. */
  readonly center: readonly [number, number]
}

/** Semantic anchor hints used by L1 when resolving a node by role, name, or semantic path. */
export interface SemanticNodeAnchor {
  /** Expected canonical role. */
  readonly role?: string | undefined
  /** Expected accessible name (case-insensitive substring or exact match). */
  readonly name?: string | undefined
  /** Expected hierarchical semantic path from {@link CompressedUiNode.semanticPath}. */
  readonly semanticPath?: string | undefined
}

/** Action request routed through L0 -> L1 -> L2 escalation. */
export interface RouterActionRequest {
  /** Action verb to execute. */
  readonly kind: RouterActionKind
  /** Human-readable intent recorded in diagnostics and traces. */
  readonly intent?: string | undefined
  /** L0 browser/Electron ARIA reference. */
  readonly ariaRef?: string | undefined
  /** L0 CDP DOM selector. */
  readonly cdpSelector?: string | undefined
  /** L0 direct OS/Shell/IPC command or endpoint hint. */
  readonly protocolCommand?: string | undefined
  /** L1 stable short ID (for example `btn_a1b2`). */
  readonly shortId?: string | undefined
  /** L1 semantic anchor fallback when `shortId` changed after layout edits. */
  readonly semanticAnchor?: SemanticNodeAnchor | undefined
  /** Predicate used by `waitForNode` and custom L1 lookups. */
  readonly predicate?: ((node: CompressedUiNode) => boolean) | undefined
  /** Replacement text for `setValue` or `typeText`. */
  readonly value?: string | undefined
  /** Key chord for `pressKey`. */
  readonly key?: string | undefined
  /** Horizontal scroll lines for `scroll`. */
  readonly deltaX?: number | undefined
  /** Vertical scroll lines for `scroll`. */
  readonly deltaY?: number | undefined
  /** L2 fallback coordinate pair `[x, y]` when target is unexposed in A11y (canvas/WebGL). */
  readonly fallbackCoords?: readonly [number, number] | undefined
  /** Maximum wait duration in milliseconds for `waitForNode`; defaults to `5000`. */
  readonly timeoutMs?: number | undefined
  /** Polling interval in milliseconds for `waitForNode`; defaults to `50`. */
  readonly pollIntervalMs?: number | undefined
  /** Optional minimum starting tier (`'L0'`, `'L1'`, or `'L2'`); defaults to `'L0'`. */
  readonly minTier?: ActionTier | undefined
  /** When `true` (default), compute post-action diff verification when L1 tree observation is available. */
  readonly verify?: boolean | undefined
}

/** Outcome returned by an L0 protocol/CDP/IPC adapter. */
export type L0ExecutionResult =
  | {
    readonly handled: true
    readonly detail?: string | undefined
    readonly stateChanged?: boolean | undefined
    readonly stateHash?: string | undefined
  }
  | {
    readonly handled: false
    readonly reason: string
  }

/** L0 protocol/CDP/IPC execution backend (`<5ms`, 0 LLM tokens). */
export interface L0ProtocolAdapter {
  /** Diagnostic adapter name (for example `'cdp-aria'`, `'os-ipc'`). */
  readonly name: string
  /**
   * Quick check whether this adapter can attempt `request`.
   * @param request - incoming router request.
   * @returns `true` when this adapter should be attempted at L0.
   */
  canHandle(request: RouterActionRequest): boolean
  /**
   * Execute `request` directly over protocol/DOM/IPC without visual grounding.
   * @param request - incoming router request.
   * @param signal - optional cancellation signal.
   * @returns handled confirmation or explicit decline reason for escalation to L1.
   */
  execute(request: RouterActionRequest, signal?: AbortSignal): Promise<L0ExecutionResult>
}

/** L1 compressed accessibility tree backend (`10-50ms`, minimal tokens). */
export interface L1AccessibilityAdapter {
  /**
   * Capture the current compressed accessibility tree.
   * @param signal - optional cancellation signal.
   * @returns compressed UI nodes with stable short IDs.
   */
  getTree(signal?: AbortSignal): Promise<readonly CompressedUiNode[]>
  /**
   * Click a resolved accessibility node deterministically.
   * @param node - resolved target node.
   * @param signal - optional cancellation signal.
   */
  clickNode(node: CompressedUiNode, signal?: AbortSignal): Promise<void>
  /**
   * Set the value of a resolved input node deterministically.
   * @param node - resolved target node.
   * @param value - replacement text value.
   * @param signal - optional cancellation signal.
   */
  setValue(node: CompressedUiNode, value: string, signal?: AbortSignal): Promise<void>
  /**
   * Optional hover over a resolved accessibility node.
   * @param node - resolved target node.
   * @param signal - optional cancellation signal.
   */
  hoverNode?(node: CompressedUiNode, signal?: AbortSignal): Promise<void>
  /**
   * Optional keyboard chord dispatch.
   * @param key - key chord string.
   * @param signal - optional cancellation signal.
   */
  pressKey?(key: string, signal?: AbortSignal): Promise<void>
  /**
   * Optional literal text entry at current focus.
   * @param text - literal text.
   * @param signal - optional cancellation signal.
   */
  typeText?(text: string, signal?: AbortSignal): Promise<void>
}

/** Outcome returned by an L2 hybrid visual grounding adapter. */
export type L2ExecutionResult =
  | {
    readonly handled: true
    readonly coords: readonly [number, number]
    readonly markId?: number | undefined
    readonly detail?: string | undefined
  }
  | {
    readonly handled: false
    readonly reason: string
  }

/** L2 hybrid visual/Set-of-Mark grounding fallback (`100-300ms`, on-demand only). */
export interface L2VisualAdapter {
  /**
   * Ground and dispatch an action using Set-of-Mark boxes or coordinate transform fallback.
   * @param request - incoming router request.
   * @param marks - Set-of-Mark annotations computed from the latest compressed tree.
   * @param signal - optional cancellation signal.
   * @returns handled coordinates or explicit failure reason.
   */
  groundAndExecute(
    request: RouterActionRequest,
    marks: readonly SetOfMarkBox[],
    signal?: AbortSignal,
  ): Promise<L2ExecutionResult>
}

/** Single tier-escalation diagnostic record. */
export interface TierEscalationRecord {
  /** Tier that declined or failed to resolve the target. */
  readonly tier: ActionTier
  /** Actionable reason why execution escalated to the next tier. */
  readonly reason: string
}

/** Structured result of one routed action across the L0 -> L1 -> L2 ladder. */
export interface RouterActionResult {
  /** Whether the action completed on one of the three tiers. */
  readonly ok: boolean
  /** Winning tier (or final attempted tier on failure). */
  readonly tier: ActionTier
  /** Ordered list of tiers attempted for this request. */
  readonly attemptedTiers: readonly ActionTier[]
  /** Escalation reasons recorded whenever a lower tier declined or missed. */
  readonly escalations: readonly TierEscalationRecord[]
  /** End-to-end wall-clock latency in milliseconds. */
  readonly latencyMs: number
  /** Whether post-action structural verification succeeded. */
  readonly verified: boolean
  /** Whether observable UI state changed after the action. */
  readonly stateChanged: boolean
  /** Compact structural diff summary or verification description. */
  readonly diffSummary: string
  /** Pre-action state hash when observed. */
  readonly preStateHash?: string | undefined
  /** Post-action state hash when observed. */
  readonly postStateHash?: string | undefined
  /** Resolved accessibility node when handled at L1. */
  readonly matchedNode?: CompressedUiNode | undefined
  /** Set-of-Mark boxes built when escalating to L2. */
  readonly somMarks?: readonly SetOfMarkBox[] | undefined
  /** Dispatched coordinates when handled at L2. */
  readonly coords?: readonly [number, number] | undefined
  /** Estimated reasoning token cost (0 for L0, 60 for L1, 450 for L2). */
  readonly tokensEstimated: number
  /** Failure reason when `ok` is `false`. */
  readonly error?: string | undefined
}

/** Aggregated telemetry counters exposed on `ctx.cuaRouter`. */
export interface RouterTelemetry {
  /** Actions resolved directly at L0 (protocol/CDP/IPC, 0 tokens). */
  readonly l0Hits: number
  /** Actions resolved at L1 (compressed A11y short-ID tree). */
  readonly l1Hits: number
  /** Actions escalated to L2 (visual/SoM fallback). */
  readonly l2Fallbacks: number
  /** Total successful actions across all tiers. */
  readonly totalActions: number
  /** Mean action latency in milliseconds. */
  readonly avgLatencyMs: number
  /** Fraction of actions resolved at 0 reasoning tokens (`l0Hits / totalActions`). */
  readonly zeroTokenRatio: number
  /** Number of compiled deterministic CUA skills registered. */
  readonly compiledSkillsCount: number
}

/** Optional collaborators for {@link DeterministicActionRouter}. */
export interface DeterministicRouterOptions {
  /** Initial L0 protocol adapters tried in order. */
  readonly l0Adapters?: readonly L0ProtocolAdapter[] | undefined
  /** L1 compressed accessibility tree adapter. */
  readonly l1Adapter?: L1AccessibilityAdapter | undefined
  /** L2 hybrid Set-of-Mark visual fallback adapter. */
  readonly l2Adapter?: L2VisualAdapter | undefined
  /** Monotonic millisecond clock override for deterministic tests. */
  readonly now?: (() => number) | undefined
  /** Async sleep override for deterministic `waitForNode` tests. */
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined
}

const DEFAULT_TOKENS_BY_TIER: Readonly<Record<ActionTier, number>> = {
  L0: 0,
  L1: 60,
  L2: 450,
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Router wait aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Router wait aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function resolveL1Node(
  nodes: readonly CompressedUiNode[],
  request: RouterActionRequest,
): CompressedUiNode | undefined {
  if (request.predicate !== undefined) {
    return nodes.find(request.predicate)
  }
  if (request.shortId !== undefined) {
    const exact = nodes.find(node => node.shortId === request.shortId)
    if (exact !== undefined) return exact
  }
  const anchor = request.semanticAnchor
  if (anchor === undefined) return undefined
  if (anchor.semanticPath !== undefined) {
    const byPath = nodes.find(node => node.semanticPath === anchor.semanticPath)
    if (byPath !== undefined) return byPath
  }
  const targetName = anchor.name?.trim().toLowerCase()
  const targetRole = anchor.role?.trim().toLowerCase()
  return nodes.find((node) => {
    const roleMatch = targetRole === undefined || node.role.toLowerCase() === targetRole
    const nameMatch = targetName === undefined
      || node.name.toLowerCase() === targetName
      || node.name.toLowerCase().includes(targetName)
    return roleMatch && nameMatch
  })
}

/**
 * Deterministic-first CUA action router enforcing the L0 -> L1 -> L2 escalation ladder with live telemetry.
 */
export class DeterministicActionRouter {
  private readonly l0Adapters: L0ProtocolAdapter[] = []
  private l1Adapter: L1AccessibilityAdapter | undefined
  private l2Adapter: L2VisualAdapter | undefined
  private readonly now: () => number
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>

  private _l0Hits = 0
  private _l1Hits = 0
  private _l2Fallbacks = 0
  private _totalLatencyMs = 0
  private _compiledSkillsCount = 0

  /** @param options - optional tier adapters and timing overrides. */
  constructor(options: DeterministicRouterOptions = {}) {
    if (options.l0Adapters !== undefined) this.l0Adapters.push(...options.l0Adapters)
    this.l1Adapter = options.l1Adapter
    this.l2Adapter = options.l2Adapter
    this.now = options.now ?? (() => performance.now())
    this.sleepFn = options.sleep ?? defaultSleep
  }

  /** Number of actions resolved directly at L0. */
  get l0Hits(): number { return this._l0Hits }
  /** Number of actions resolved at L1. */
  get l1Hits(): number { return this._l1Hits }
  /** Number of actions escalated to L2 visual fallback. */
  get l2Fallbacks(): number { return this._l2Fallbacks }
  /** Total number of registered compiled CUA skills. */
  get compiledSkillsCount(): number { return this._compiledSkillsCount }

  /** Average latency across completed actions in milliseconds. */
  get avgLatencyMs(): number {
    const total = this._l0Hits + this._l1Hits + this._l2Fallbacks
    return total === 0 ? 0 : Number((this._totalLatencyMs / total).toFixed(2))
  }

  /** Ratio of actions executed at 0 reasoning tokens (L0). */
  get zeroTokenRatio(): number {
    const total = this._l0Hits + this._l1Hits + this._l2Fallbacks
    return total === 0 ? 0 : Number((this._l0Hits / total).toFixed(4))
  }

  /**
   * Snapshot every live router telemetry counter.
   * @returns immutable telemetry counters.
   */
  telemetry(): RouterTelemetry {
    const totalActions = this._l0Hits + this._l1Hits + this._l2Fallbacks
    return {
      l0Hits: this._l0Hits,
      l1Hits: this._l1Hits,
      l2Fallbacks: this._l2Fallbacks,
      totalActions,
      avgLatencyMs: this.avgLatencyMs,
      zeroTokenRatio: this.zeroTokenRatio,
      compiledSkillsCount: this._compiledSkillsCount,
    }
  }

  /** Reset tier hit and latency telemetry counters while retaining compiled skill counts. */
  resetTelemetry(): void {
    this._l0Hits = 0
    this._l1Hits = 0
    this._l2Fallbacks = 0
    this._totalLatencyMs = 0
  }

  /**
   * Increment the compiled skill telemetry counter after a deterministic skill registers.
   * @param delta - positive increment; defaults to `1`.
   */
  recordCompiledSkill(delta: number = 1): void {
    if (delta > 0) this._compiledSkillsCount += delta
  }

  /**
   * Set the exact count of active compiled skills.
   * @param count - non-negative skill count.
   */
  setCompiledSkillsCount(count: number): void {
    this._compiledSkillsCount = Math.max(0, Math.floor(count))
  }

  /**
   * Register an L0 protocol/CDP/IPC adapter.
   * @param adapter - L0 adapter implementation.
   * @returns disposer that unregisters this exact adapter.
   */
  registerL0(adapter: L0ProtocolAdapter): () => void {
    this.l0Adapters.push(adapter)
    return () => {
      const index = this.l0Adapters.indexOf(adapter)
      if (index >= 0) this.l0Adapters.splice(index, 1)
    }
  }

  /**
   * Attach or replace the L1 accessibility tree adapter.
   * @param adapter - L1 adapter, or `undefined` to detach.
   */
  setL1(adapter: L1AccessibilityAdapter | undefined): void {
    this.l1Adapter = adapter
  }

  /**
   * Attach or replace the L2 hybrid visual grounding adapter.
   * @param adapter - L2 adapter, or `undefined` to detach.
   */
  setL2(adapter: L2VisualAdapter | undefined): void {
    this.l2Adapter = adapter
  }

  /**
   * Build numbered Set-of-Mark (SoM) bounding-box annotations for interactive nodes with screen bounds.
   * @param nodes - compressed UI nodes.
   * @returns numbered SoM boxes in document order.
   */
  buildSetOfMark(nodes: readonly CompressedUiNode[]): SetOfMarkBox[] {
    const marks: SetOfMarkBox[] = []
    let markId = 1
    for (const node of nodes) {
      if (!node.interactive || node.bounds === undefined) continue
      marks.push({
        markId,
        shortId: node.shortId,
        role: node.role,
        name: node.name,
        bounds: node.bounds,
        center: [
          Math.round(node.bounds.x + node.bounds.width / 2),
          Math.round(node.bounds.y + node.bounds.height / 2),
        ],
      })
      markId += 1
    }
    return marks
  }

  /**
   * Convenience helper clicking an L1 short-ID node with optional semantic anchor and L2 coordinate fallback.
   * @param shortId - stable short ID from {@link CompressedUiNode.shortId}.
   * @param options - optional fallback anchors, L0 hints, and cancellation signal.
   * @returns routed action outcome.
   */
  clickNode(
    shortId: string,
    options: Pick<RouterActionRequest, 'intent' | 'ariaRef' | 'cdpSelector' | 'semanticAnchor' | 'fallbackCoords' | 'verify'> & {
      readonly signal?: AbortSignal | undefined
    } = {},
  ): Promise<RouterActionResult> {
    return this.execute({
      kind: 'click',
      shortId,
      intent: options.intent ?? `click ${shortId}`,
      ariaRef: options.ariaRef,
      cdpSelector: options.cdpSelector,
      semanticAnchor: options.semanticAnchor,
      fallbackCoords: options.fallbackCoords,
      verify: options.verify,
    }, options.signal)
  }

  /**
   * Convenience helper setting the value of an L1 short-ID input node.
   * @param shortId - stable short ID of the target input control.
   * @param value - replacement text value.
   * @param options - optional fallback anchors, L0 hints, and cancellation signal.
   * @returns routed action outcome.
   */
  setValue(
    shortId: string,
    value: string,
    options: Pick<RouterActionRequest, 'intent' | 'ariaRef' | 'cdpSelector' | 'semanticAnchor' | 'fallbackCoords' | 'verify'> & {
      readonly signal?: AbortSignal | undefined
    } = {},
  ): Promise<RouterActionResult> {
    return this.execute({
      kind: 'setValue',
      shortId,
      value,
      intent: options.intent ?? `setValue ${shortId}`,
      ariaRef: options.ariaRef,
      cdpSelector: options.cdpSelector,
      semanticAnchor: options.semanticAnchor,
      fallbackCoords: options.fallbackCoords,
      verify: options.verify,
    }, options.signal)
  }

  /**
   * Poll the compressed L1 accessibility tree until a node satisfies `predicate` or `timeoutMs` elapses.
   * @param predicate - matcher evaluated on each observed compressed UI node.
   * @param options - timeout, polling interval, and cancellation signal.
   * @returns routed wait outcome with `matchedNode` on success.
   */
  waitForNode(
    predicate: (node: CompressedUiNode) => boolean,
    options: {
      readonly timeoutMs?: number | undefined
      readonly pollIntervalMs?: number | undefined
      readonly signal?: AbortSignal | undefined
    } = {},
  ): Promise<RouterActionResult> {
    return this.execute({
      kind: 'waitForNode',
      predicate,
      timeoutMs: options.timeoutMs,
      pollIntervalMs: options.pollIntervalMs,
      verify: false,
    }, options.signal)
  }

  /**
   * Execute an action through the L0 -> L1 -> L2 ladder using per-call adapter overrides without mutating
   * shared router adapters, while aggregating winning tier and latency into this router's telemetry.
   * @param request - structured action request.
   * @param overrides - optional per-invocation L0/L1/L2 adapters layered over this router's registered adapters.
   * @param signal - optional cancellation signal.
   * @returns routed result carrying tier, escalation history, latency, and structural diff verification.
   */
  async executeWithAdapters(
    request: RouterActionRequest,
    overrides: {
      readonly l0Adapters?: readonly L0ProtocolAdapter[] | undefined
      readonly l1Adapter?: L1AccessibilityAdapter | undefined
      readonly l2Adapter?: L2VisualAdapter | undefined
    },
    signal?: AbortSignal,
  ): Promise<RouterActionResult> {
    const scoped = new DeterministicActionRouter({
      l0Adapters: [...this.l0Adapters, ...(overrides.l0Adapters ?? [])],
      l1Adapter: overrides.l1Adapter ?? this.l1Adapter,
      l2Adapter: overrides.l2Adapter ?? this.l2Adapter,
      now: this.now,
      sleep: this.sleepFn,
    })
    const result = await scoped.execute(request, signal)
    if (result.ok) {
      this.recordHit(result.tier, result.latencyMs)
    }
    return result
  }

  /**
   * Execute an action strictly following the deterministic-first L0 -> L1 -> L2 ladder.
   * @param request - structured action request.
   * @param signal - optional cancellation signal.
   * @returns routed result carrying tier, escalation history, latency, and structural diff verification.
   */
  async execute(request: RouterActionRequest, signal?: AbortSignal): Promise<RouterActionResult> {
    signal?.throwIfAborted()
    const startedAt = this.now()
    const minTier = request.minTier ?? 'L0'
    const shouldVerify = request.verify !== false
    const attemptedTiers: ActionTier[] = []
    const escalations: TierEscalationRecord[] = []

    const waiting = request.kind === 'waitForNode'
    const preTree = this.l1Adapter !== undefined && !waiting && shouldVerify ? await this.safeReadTree(signal) : undefined
    signal?.throwIfAborted()
    const preStateHash = preTree !== undefined ? computeTreeStateHash(preTree) : undefined

    // Tier L0: Protocol / CDP DOM & ARIA refs / direct OS or Shell API (<5ms, 0 tokens).
    if (minTier === 'L0' && !waiting) {
      const l0Attempt = await this.tryL0(request, signal)
      signal?.throwIfAborted()
      if (l0Attempt.attempted) attemptedTiers.push('L0')
      if (l0Attempt.handled) {
        const latencyMs = Math.max(0, this.now() - startedAt)
        const verification = await this.verifyPostAction(preTree, shouldVerify, l0Attempt.stateChanged, l0Attempt.stateHash, signal)
        this.recordHit('L0', latencyMs)
        return {
          ok: true,
          tier: 'L0',
          attemptedTiers,
          escalations,
          latencyMs,
          verified: verification.verified,
          stateChanged: verification.stateChanged,
          diffSummary: verification.diffSummary,
          preStateHash,
          postStateHash: verification.postStateHash,
          tokensEstimated: DEFAULT_TOKENS_BY_TIER.L0,
        }
      }
      if (l0Attempt.reason !== undefined) {
        escalations.push({ tier: 'L0', reason: l0Attempt.reason })
      }
    }

    // Tier L1: Compressed A11y tree short-ID deterministic action (10-50ms, minimal tokens).
    if (waiting || minTier === 'L0' || minTier === 'L1') {
      attemptedTiers.push('L1')
      const l1Attempt = await this.tryL1(request, preTree, signal)
      signal?.throwIfAborted()
      if (l1Attempt.handled) {
        const latencyMs = Math.max(0, this.now() - startedAt)
        const verification = request.kind === 'waitForNode'
          ? { verified: true, stateChanged: false, diffSummary: `Matched [${l1Attempt.node?.shortId ?? 'node'}]`, postStateHash: preStateHash }
          : await this.verifyPostAction(preTree, shouldVerify, undefined, undefined, signal)
        this.recordHit('L1', latencyMs)
        return {
          ok: true,
          tier: 'L1',
          attemptedTiers,
          escalations,
          latencyMs,
          verified: verification.verified,
          stateChanged: verification.stateChanged,
          diffSummary: verification.diffSummary,
          preStateHash,
          postStateHash: verification.postStateHash,
          matchedNode: l1Attempt.node,
          tokensEstimated: DEFAULT_TOKENS_BY_TIER.L1,
        }
      }
      escalations.push({ tier: 'L1', reason: l1Attempt.reason })
      if (waiting) {
        return {
          ok: false, tier: 'L1', attemptedTiers, escalations,
          latencyMs: Math.max(0, this.now() - startedAt),
          verified: false, stateChanged: false, diffSummary: l1Attempt.reason,
          tokensEstimated: DEFAULT_TOKENS_BY_TIER.L1, error: l1Attempt.reason,
        }
      }
    }

    // Tier L2: On-demand Set-of-Mark visual grounding + coordinate fallback (100-300ms).
    attemptedTiers.push('L2')
    const somMarks = preTree !== undefined ? this.buildSetOfMark(preTree) : []
    const l2Attempt = await this.tryL2(request, somMarks, signal)
    signal?.throwIfAborted()
    const latencyMs = Math.max(0, this.now() - startedAt)
    if (l2Attempt.handled) {
      const verification = await this.verifyPostAction(preTree, shouldVerify, undefined, undefined, signal)
      this.recordHit('L2', latencyMs)
      return {
        ok: true,
        tier: 'L2',
        attemptedTiers,
        escalations,
        latencyMs,
        verified: verification.verified,
        stateChanged: verification.stateChanged,
        diffSummary: verification.diffSummary,
        preStateHash,
        postStateHash: verification.postStateHash,
        somMarks,
        coords: l2Attempt.coords,
        tokensEstimated: DEFAULT_TOKENS_BY_TIER.L2,
      }
    }

    escalations.push({ tier: 'L2', reason: l2Attempt.reason })
    return {
      ok: false,
      tier: 'L2',
      attemptedTiers,
      escalations,
      latencyMs,
      verified: false,
      stateChanged: false,
      diffSummary: `Action failed across ${attemptedTiers.join(' -> ')}: ${l2Attempt.reason}`,
      preStateHash,
      somMarks,
      tokensEstimated: DEFAULT_TOKENS_BY_TIER.L2,
      error: l2Attempt.reason,
    }
  }

  private async tryL0(
    request: RouterActionRequest,
    signal?: AbortSignal,
  ): Promise<{
    readonly attempted: boolean
    readonly handled: boolean
    readonly reason?: string | undefined
    readonly stateChanged?: boolean | undefined
    readonly stateHash?: string | undefined
  }> {
    if (this.l0Adapters.length === 0) {
      return { attempted: false, handled: false, reason: 'No L0 protocol/CDP adapter registered' }
    }
    const reasons: string[] = []
    let attempted = false
    for (const adapter of this.l0Adapters) {
      if (!adapter.canHandle(request)) continue
      attempted = true
      signal?.throwIfAborted()
      const outcome = await adapter.execute(request, signal)
      if (outcome.handled) {
        return {
          attempted: true,
          handled: true,
          stateChanged: outcome.stateChanged,
          stateHash: outcome.stateHash,
        }
      }
      reasons.push(`${adapter.name}: ${outcome.reason}`)
    }
    return {
      attempted,
      handled: false,
      reason: reasons.length > 0 ? reasons.join('; ') : 'Target has no L0 protocol/DOM handle',
    }
  }

  private async waitForMatch(
    adapter: L1AccessibilityAdapter,
    request: RouterActionRequest,
    caller?: AbortSignal,
  ): Promise<CompressedUiNode> {
    const timeoutMs = request.timeoutMs ?? 5000
    const pollMs = request.pollIntervalMs ?? 50
    const deadline = this.now() + timeoutMs
    const timeout = new Error(`Timed out waiting for node after ${timeoutMs}ms`)
    const controller = new AbortController()
    const signal = caller === undefined ? controller.signal : AbortSignal.any([caller, controller.signal])
    const timer = setTimeout(() => { controller.abort(timeout) }, timeoutMs)
    const cancelled = Promise.withResolvers<never>()
    const abort = () => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    const poll = async () => {
      for (;;) {
        signal.throwIfAborted()
        const nodes = await adapter.getTree(signal)
        signal.throwIfAborted()
        const match = resolveL1Node(nodes, request)
        if (match !== undefined) return match
        const remaining = deadline - this.now()
        if (remaining <= 0) throw timeout
        await this.sleepFn(Math.min(pollMs, remaining), signal)
      }
    }
    try {
      return await Promise.race([poll(), cancelled.promise])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }

  private async tryL1(
    request: RouterActionRequest,
    preTree: readonly CompressedUiNode[] | undefined,
    signal?: AbortSignal,
  ): Promise<
    | { readonly handled: true; readonly node?: CompressedUiNode | undefined }
    | { readonly handled: false; readonly reason: string }
  > {
    const adapter = this.l1Adapter
    if (adapter === undefined) {
      return { handled: false, reason: 'No L1 accessibility adapter mounted' }
    }
    if (request.kind === 'waitForNode') {
      try {
        return { handled: true, node: await this.waitForMatch(adapter, request, signal) }
      } catch (error) {
        signal?.throwIfAborted()
        return { handled: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
    // Only an explicit miss permits another dispatch. A thrown input error can have an unknown outcome.
    if (request.kind === 'pressKey') {
      if (adapter.pressKey === undefined || request.key === undefined) {
        return { handled: false, reason: 'L1 pressKey unavailable or key omitted' }
      }
      await adapter.pressKey(request.key, signal)
      return { handled: true }
    }
    if (request.kind === 'typeText') {
      if (adapter.typeText === undefined || request.value === undefined) {
        return { handled: false, reason: 'L1 typeText unavailable or value omitted' }
      }
      await adapter.typeText(request.value, signal)
      return { handled: true }
    }
    if (request.kind === 'scroll') {
      return { handled: false, reason: 'Scroll requires coordinate target; escalating to L2' }
    }
    const tree = preTree ?? await adapter.getTree(signal)
    signal?.throwIfAborted()
    const node = resolveL1Node(tree, request)
    if (node === undefined) {
      return { handled: false, reason: `Target ${request.shortId ?? request.intent ?? 'node'} not exposed in L1 A11y tree` }
    }
    switch (request.kind) {
      case 'click':
        await adapter.clickNode(node, signal)
        return { handled: true, node }
      case 'setValue':
        if (request.value === undefined) return { handled: false, reason: 'setValue requires a string value' }
        await adapter.setValue(node, request.value, signal)
        return { handled: true, node }
      case 'hover':
        if (adapter.hoverNode === undefined) return { handled: false, reason: 'L1 hoverNode not implemented' }
        await adapter.hoverNode(node, signal)
        return { handled: true, node }
    }
  }

  private async tryL2(
    request: RouterActionRequest,
    marks: readonly SetOfMarkBox[],
    signal?: AbortSignal,
  ): Promise<L2ExecutionResult> {
    if (this.l2Adapter === undefined) {
      if (request.fallbackCoords !== undefined) {
        return { handled: false, reason: 'No L2 visual grounding adapter mounted for fallback coordinates' }
      }
      return { handled: false, reason: 'No L2 visual grounding adapter mounted' }
    }
    try {
      return await this.l2Adapter.groundAndExecute(request, marks, signal)
    } catch (error) {
      return { handled: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  private async safeReadTree(signal?: AbortSignal): Promise<readonly CompressedUiNode[] | undefined> {
    if (this.l1Adapter === undefined) return undefined
    try {
      return await this.l1Adapter.getTree(signal)
    } catch (_unavailable) {
      signal?.throwIfAborted()
      return undefined
    }
  }

  private async verifyPostAction(
    preTree: readonly CompressedUiNode[] | undefined,
    shouldVerify: boolean,
    l0StateChanged: boolean | undefined,
    l0StateHash: string | undefined,
    signal?: AbortSignal,
  ): Promise<{
    readonly verified: boolean
    readonly stateChanged: boolean
    readonly diffSummary: string
    readonly postStateHash?: string | undefined
  }> {
    if (!shouldVerify) {
      return { verified: false, stateChanged: l0StateChanged ?? false, diffSummary: 'Verification skipped', postStateHash: l0StateHash }
    }
    if (preTree !== undefined && this.l1Adapter !== undefined) {
      const postTree = await this.safeReadTree(signal)
      if (postTree !== undefined) {
        const outcome = verifyPostActionDiff(preTree, postTree)
        return {
          verified: true,
          stateChanged: outcome.stateChanged,
          diffSummary: outcome.diffSummary,
          postStateHash: outcome.stateHash,
        }
      }
    }
    if (l0StateChanged !== undefined || l0StateHash !== undefined) {
      return {
        verified: true,
        stateChanged: l0StateChanged ?? true,
        diffSummary: l0StateChanged === false ? 'L0 confirmed no state change' : 'L0 protocol state verified',
        postStateHash: l0StateHash,
      }
    }
    return { verified: false, stateChanged: false, diffSummary: 'Post-action observation unavailable' }
  }

  private recordHit(tier: ActionTier, latencyMs: number): void {
    this._totalLatencyMs += latencyMs
    if (tier === 'L0') this._l0Hits += 1
    else if (tier === 'L1') this._l1Hits += 1
    else this._l2Fallbacks += 1
  }
}

/**
 * Provide a {@link DeterministicActionRouter} instance on `ctx.cuaRouter` when none is mounted yet.
 * @param ctx - Host Cordis context.
 * @param options - optional initial tier adapters.
 * @returns the mounted router instance.
 */
export function ensureCuaRouter(ctx: Context, options: DeterministicRouterOptions = {}): DeterministicActionRouter {
  const existing = ctx.get('cuaRouter')
  if (existing !== undefined) return existing
  const router = new DeterministicActionRouter(options)
  ctx.provide('cuaRouter', router)
  return router
}
