/**
 * Inner Thoughts Thought Reservoir (`arXiv:2501.00383`): bounded priority store for background observations and
 * insights with exponential salience decay, urgency weighting, suppression audit reasons, and opportune consumption.
 * @module @moonweaveai/orsus-experimental-intervention/reservoir
 */

import { randomUUID } from 'node:crypto'
import type { PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { InterventionError } from './errors.ts'
import { ThoughtId } from './ids.ts'

/** Input accepted by {@link ThoughtReservoir.pushThought}. */
export interface ThoughtInput {
  readonly resident: ResidentId
  readonly human?: PrincipalId | undefined
  readonly topic: string
  readonly summary: string
  readonly detail?: string | undefined
  /** Intrinsic relevance/salience in `[0, 1]`. */
  readonly salience: number
  /** Time sensitivity in `[0, 1]`. */
  readonly urgency: number
  /** Confidence in `[0, 1]`; defaults to `0.75`. */
  readonly confidence?: number | undefined
  /** Exponential half-life in milliseconds; defaults to config `defaultHalfLifeMs`. */
  readonly decayHalfLifeMs?: number | undefined
  /** Why this thought was initially suppressed instead of interrupting immediately. */
  readonly suppressionReason?: string | undefined
  /** Producer tag such as `heartbeat`, `dreamer`, `channel`, or `workspace`. */
  readonly source?: string | undefined
  /** Supporting references or URLs. */
  readonly evidence?: readonly string[] | undefined
  /** Optional deduplication key updating an existing active thought instead of duplicating it. */
  readonly dedupeKey?: string | undefined
  /** Optional explicit expiration instant in epoch milliseconds. */
  readonly expiresAt?: number | undefined
}

/** Stored thought projected with its live decayed `effectiveScore` at query time. */
export interface ThoughtRecord {
  readonly id: ThoughtId
  readonly resident: ResidentId
  readonly human?: PrincipalId | undefined
  readonly topic: string
  readonly summary: string
  readonly detail?: string | undefined
  readonly salience: number
  readonly urgency: number
  readonly confidence: number
  readonly decayHalfLifeMs: number
  readonly suppressionReason?: string | undefined
  readonly source?: string | undefined
  readonly evidence: readonly string[]
  readonly dedupeKey?: string | undefined
  readonly createdAt: number
  readonly updatedAt: number
  readonly expiresAt: number
  readonly consumedAt?: number | undefined
  readonly dismissedAt?: number | undefined
  /** Live decayed priority score in `[0, 1]`. */
  readonly effectiveScore: number
}

/** Filter options for {@link ThoughtReservoir.listThoughts}. */
export interface ThoughtQuery {
  readonly resident?: ResidentId | undefined
  readonly human?: PrincipalId | undefined
  readonly includeConsumed?: boolean | undefined
  readonly includeDismissed?: boolean | undefined
  readonly minScore?: number | undefined
  readonly limit?: number | undefined
}

/** Options for {@link ThoughtReservoir.consumeEligibleThoughts}. */
export interface ConsumeThoughtsOptions {
  readonly resident?: ResidentId | undefined
  readonly human?: PrincipalId | undefined
  /** Minimum effective score required for consumption; defaults to config `eligibleThreshold`. */
  readonly minScore?: number | undefined
  /** Maximum thoughts to consume in one batch; defaults to 5. */
  readonly limit?: number | undefined
}

/** Configuration bounds of {@link ThoughtReservoir}. */
export interface ThoughtReservoirConfig {
  /** Maximum active thoughts retained before lowest-priority eviction. */
  readonly maxItems: number
  /** Default exponential decay half-life in milliseconds. */
  readonly defaultHalfLifeMs: number
  /** Decayed score below which thoughts expire during pruning. */
  readonly minEffectiveScore: number
  /** Default minimum effective score required to surface in `consumeEligibleThoughts`. */
  readonly eligibleThreshold: number
}

interface StoredThought {
  readonly id: ThoughtId
  readonly resident: ResidentId
  readonly human?: PrincipalId | undefined
  readonly topic: string
  readonly summary: string
  readonly detail?: string | undefined
  readonly salience: number
  readonly urgency: number
  readonly confidence: number
  readonly decayHalfLifeMs: number
  readonly suppressionReason?: string | undefined
  readonly source?: string | undefined
  readonly evidence: readonly string[]
  readonly dedupeKey?: string | undefined
  readonly createdAt: number
  readonly updatedAt: number
  readonly expiresAt: number
  consumedAt?: number | undefined
  dismissedAt?: number | undefined
}

/**
 * Compute exponential half-life decayed priority score of one thought at `nowMs`:
 * `salience * 0.5^(age / halfLife) * (0.5 + 0.5 * urgency) * confidence`.
 * @param thought - thought fields carrying salience, urgency, confidence, half-life, and timestamp.
 * @param nowMs - evaluation instant in epoch milliseconds.
 * @returns score in `[0, 1]`.
 */
export function computeEffectiveThoughtScore(
  thought: Pick<ThoughtRecord, 'salience' | 'urgency' | 'confidence' | 'decayHalfLifeMs' | 'updatedAt'>,
  nowMs: number,
): number {
  const ageMs = Math.max(0, nowMs - thought.updatedAt)
  const decay = 0.5 ** (ageMs / thought.decayHalfLifeMs)
  return Math.max(0, Math.min(1, thought.salience * decay * (0.5 + 0.5 * thought.urgency) * thought.confidence))
}

function assertUnit(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new InterventionError(`thought ${name} must be a finite number in [0, 1]`, 'INTERVENTION_INVALID_THOUGHT')
  }
}

/** Bounded priority thought reservoir implementing exponential decay and selective opportune consumption. */
export class ThoughtReservoir {
  private readonly items = new Map<ThoughtId, StoredThought>()

  /**
   * @param clock - time source for creation, decay, and expiry.
   * @param config - reservoir bounds and decay defaults.
   * @param onChange - optional notification callback when reservoir state changes.
   */
  constructor(
    private readonly clock: Clock,
    private readonly config: ThoughtReservoirConfig,
    private readonly onChange?: () => void,
  ) {}

  /**
   * Insert or refresh a background observation in the bounded priority reservoir.
   * @param input - thought metadata, salience, urgency, decay half-life, and optional suppression reason.
   * @returns stored record with live `effectiveScore`.
   * @throws InterventionError `INTERVENTION_INVALID_THOUGHT` when text or numeric bounds are invalid.
   */
  pushThought(input: ThoughtInput): ThoughtRecord {
    const topic = input.topic.trim()
    const summary = input.summary.trim()
    if (topic === '' || summary === '') {
      throw new InterventionError('thought topic and summary must be non-empty', 'INTERVENTION_INVALID_THOUGHT')
    }
    assertUnit('salience', input.salience)
    assertUnit('urgency', input.urgency)
    const confidence = input.confidence ?? 0.75
    assertUnit('confidence', confidence)
    const decayHalfLifeMs = input.decayHalfLifeMs ?? this.config.defaultHalfLifeMs
    if (!Number.isFinite(decayHalfLifeMs) || decayHalfLifeMs <= 0) {
      throw new InterventionError('thought decayHalfLifeMs must be a positive finite number', 'INTERVENTION_INVALID_THOUGHT')
    }
    const now = this.clock.now().getTime()
    const defaultExpiry = now + Math.max(decayHalfLifeMs * 6, 60_000)
    const expiresAt = input.expiresAt ?? defaultExpiry
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      throw new InterventionError('thought expiresAt must be a future instant', 'INTERVENTION_INVALID_THOUGHT')
    }
    const dedupeKey = input.dedupeKey?.trim() === '' ? undefined : input.dedupeKey?.trim()
    const existing = dedupeKey === undefined
      ? undefined
      : [...this.items.values()].find(entry => entry.dedupeKey === dedupeKey && entry.resident === input.resident
        && entry.consumedAt === undefined && entry.dismissedAt === undefined)
    const id = existing?.id ?? ThoughtId(`thought:${now}:${randomUUID().slice(0, 8)}`)
    const stored: StoredThought = {
      id,
      resident: input.resident,
      ...(input.human === undefined ? {} : { human: input.human }),
      topic,
      summary,
      ...(input.detail === undefined ? {} : { detail: input.detail }),
      salience: input.salience,
      urgency: input.urgency,
      confidence,
      decayHalfLifeMs,
      ...(input.suppressionReason === undefined ? {} : { suppressionReason: input.suppressionReason }),
      ...(input.source === undefined ? {} : { source: input.source }),
      evidence: [...(input.evidence ?? [])],
      ...(dedupeKey === undefined ? {} : { dedupeKey }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt,
    }
    this.items.set(id, stored)
    this.enforceCapacity(now)
    this.onChange?.()
    return this.project(stored, now)
  }

  /**
   * Read one thought with its live decayed score.
   * @param id - thought id.
   * @returns projected thought, or `undefined` when absent.
   */
  getThought(id: ThoughtId): ThoughtRecord | undefined {
    const found = this.items.get(id)
    return found === undefined ? undefined : this.project(found, this.clock.now().getTime())
  }

  /**
   * List thoughts ordered by descending live `effectiveScore`, then newest first.
   * @param query - optional resident, human, consumption, score floor, and limit filters.
   * @returns projected thought records.
   */
  listThoughts(query: ThoughtQuery = {}): readonly ThoughtRecord[] {
    const now = this.clock.now().getTime()
    const includeConsumed = query.includeConsumed ?? false
    const includeDismissed = query.includeDismissed ?? false
    const limit = query.limit ?? this.config.maxItems
    const projected: ThoughtRecord[] = []
    for (const stored of this.items.values()) {
      if (!includeConsumed && stored.consumedAt !== undefined) continue
      if (!includeDismissed && stored.dismissedAt !== undefined) continue
      if (stored.expiresAt <= now && !includeConsumed && !includeDismissed) continue
      if (query.resident !== undefined && stored.resident !== query.resident) continue
      if (query.human !== undefined && stored.human !== undefined && stored.human !== query.human) continue
      const record = this.project(stored, now)
      if (query.minScore !== undefined && record.effectiveScore < query.minScore) continue
      projected.push(record)
    }
    return projected
      .sort((left, right) => right.effectiveScore - left.effectiveScore || right.updatedAt - left.updatedAt)
      .slice(0, limit)
  }

  /**
   * Consume top eligible active thoughts whose decayed priority score meets `minScore`, marking them consumed.
   * @param options - resident/human filter, score floor, and batch limit.
   * @returns consumed thoughts in descending priority order.
   */
  consumeEligibleThoughts(options: ConsumeThoughtsOptions = {}): readonly ThoughtRecord[] {
    const now = this.clock.now().getTime()
    this.pruneExpiredThoughts(now)
    const minScore = options.minScore ?? this.config.eligibleThreshold
    const limit = options.limit ?? 5
    const eligible = this.listThoughts({
      ...(options.resident === undefined ? {} : { resident: options.resident }),
      ...(options.human === undefined ? {} : { human: options.human }),
      minScore,
      limit,
    })
    if (eligible.length === 0) return []
    const consumed: ThoughtRecord[] = []
    for (const item of eligible) {
      const stored = this.items.get(item.id)
      if (stored === undefined) continue
      stored.consumedAt = now
      consumed.push(this.project(stored, now))
    }
    this.onChange?.()
    return consumed
  }

  /**
   * Remove active thoughts that have expired by wall clock or decayed below `minEffectiveScore`.
   * @param nowMs - evaluation instant in epoch milliseconds; defaults to current clock time.
   * @returns number of pruned thoughts.
   */
  pruneExpiredThoughts(nowMs: number = this.clock.now().getTime()): number {
    let removed = 0
    for (const [id, stored] of [...this.items.entries()]) {
      if (stored.consumedAt !== undefined || stored.dismissedAt !== undefined) continue
      const score = computeEffectiveThoughtScore(stored, nowMs)
      if (stored.expiresAt <= nowMs || score < this.config.minEffectiveScore) {
        this.items.delete(id)
        removed += 1
      }
    }
    if (removed > 0) this.onChange?.()
    return removed
  }

  /**
   * Dismiss a thought so it no longer surfaces in digests or check-ins.
   * @param id - thought id.
   * @returns `true` if the thought existed and was dismissed.
   */
  dismissThought(id: ThoughtId): boolean {
    const stored = this.items.get(id)
    if (stored === undefined || stored.dismissedAt !== undefined) return false
    stored.dismissedAt = this.clock.now().getTime()
    this.onChange?.()
    return true
  }

  /**
   * Mark a specific thought as consumed (for example when promoted into a live notification).
   * @param id - thought id.
   * @returns updated thought record, or `undefined` when absent.
   */
  markConsumed(id: ThoughtId): ThoughtRecord | undefined {
    const stored = this.items.get(id)
    if (stored === undefined) return undefined
    const now = this.clock.now().getTime()
    stored.consumedAt = now
    this.onChange?.()
    return this.project(stored, now)
  }

  private enforceCapacity(nowMs: number): void {
    this.pruneExpiredThoughts(nowMs)
    const active = [...this.items.values()].filter(entry => entry.consumedAt === undefined && entry.dismissedAt === undefined)
    if (active.length <= this.config.maxItems) return
    const sortedLowestFirst = active.sort((left, right) =>
      computeEffectiveThoughtScore(left, nowMs) - computeEffectiveThoughtScore(right, nowMs) || left.updatedAt - right.updatedAt)
    const excess = active.length - this.config.maxItems
    for (const victim of sortedLowestFirst.slice(0, excess)) this.items.delete(victim.id)
  }

  private project(stored: StoredThought, nowMs: number): ThoughtRecord {
    return {
      id: stored.id,
      resident: stored.resident,
      ...(stored.human === undefined ? {} : { human: stored.human }),
      topic: stored.topic,
      summary: stored.summary,
      ...(stored.detail === undefined ? {} : { detail: stored.detail }),
      salience: stored.salience,
      urgency: stored.urgency,
      confidence: stored.confidence,
      decayHalfLifeMs: stored.decayHalfLifeMs,
      ...(stored.suppressionReason === undefined ? {} : { suppressionReason: stored.suppressionReason }),
      ...(stored.source === undefined ? {} : { source: stored.source }),
      evidence: [...stored.evidence],
      ...(stored.dedupeKey === undefined ? {} : { dedupeKey: stored.dedupeKey }),
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
      expiresAt: stored.expiresAt,
      ...(stored.consumedAt === undefined ? {} : { consumedAt: stored.consumedAt }),
      ...(stored.dismissedAt === undefined ? {} : { dismissedAt: stored.dismissedAt }),
      effectiveScore: computeEffectiveThoughtScore(stored, nowMs),
    }
  }
}
