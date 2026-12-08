/**
 * Pure semantics of as-of recall, trust weighting, and listing order. Providers apply these functions so that every
 * implementation of `ctx.memory` ranks and filters facts identically.
 */

import { assertNever } from '@moonweaveai/orsus-util-values'
import { MemoryError } from './errors.ts'
import type { ResidentId } from './ids.ts'
import type {
  MemoryActor, MemoryFact, MemoryItem, MemoryScope, MemoryScopeLayer, RecallQuery, RecallSpec, Trust,
} from './types.ts'

/** Every trust level, most trusted first. */
export const TRUST_LEVELS: readonly Trust[] = ['verified', 'internal', 'untrusted']

/** All five memory scope layers ordered from narrowest (ephemeral) to broadest (cross-space user). */
export const MEMORY_SCOPE_LAYERS: readonly MemoryScopeLayer[] = ['session', 'agent', 'project', 'space', 'global']

/**
 * Derive the default backward-compatible scope for a resident id.
 * @param resident - resident owner identifier.
 * @returns an `agent`-layer scope keyed by the resident id.
 */
export function defaultScopeForResident(resident: ResidentId): MemoryScope {
  return { layer: 'agent', id: resident }
}

/**
 * Format a memory scope as a deterministic composite key (`layer:id`).
 * @param scope - scope layer and identifier.
 * @returns canonical scope key string.
 */
export function scopeKey(scope: MemoryScope): string {
  return `${scope.layer}:${scope.id}`
}

/**
 * Resolve the ordered list of scopes a query should search across the 5-layer hierarchy.
 * @param resident - legacy resident owner identifier used when no explicit scope is provided.
 * @param scope - single target scope.
 * @param scopes - explicit ordered inheritance chain (e.g. session -> agent -> project -> space -> global).
 * @param layers - optional layer filter restricting which scopes are included.
 * @returns deduplicated scopes in precedence order.
 */
export function resolveScopeChain(
  resident: ResidentId,
  scope?: MemoryScope,
  scopes?: readonly MemoryScope[],
  layers?: readonly MemoryScopeLayer[],
): readonly MemoryScope[] {
  const base: readonly MemoryScope[] = scopes !== undefined && scopes.length > 0
    ? scopes
    : scope !== undefined
      ? [scope]
      : [defaultScopeForResident(resident)]
  const allowed = layers === undefined || layers.length === 0 ? undefined : new Set<MemoryScopeLayer>(layers)
  const seen = new Set<string>()
  const resolved: MemoryScope[] = []
  for (const entry of base) {
    if (allowed !== undefined && !allowed.has(entry.layer)) continue
    const key = scopeKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    resolved.push(entry)
  }
  return resolved
}

/**
 * Compare a trust level with a minimum.
 * @param trust - the level of a fact.
 * @param minimum - the least trusted level the caller admits.
 * @returns true when `trust` is as trusted as `minimum` or more.
 */
export function isTrustAtLeast(trust: Trust, minimum: Trust): boolean {
  return TRUST_LEVELS.indexOf(trust) <= TRUST_LEVELS.indexOf(minimum)
}

/**
 * Combine the trust of several origins into the trust of a fact derived from all of them.
 * @param levels - the trust of every origin; at least one.
 * @returns the least trusted level among them.
 */
export function leastTrusted(levels: readonly [Trust, ...Trust[]]): Trust {
  let least: Trust = levels[0]
  for (const level of levels) if (!isTrustAtLeast(level, least)) least = level
  return least
}

/**
 * Decide whether a fact holds at an instant: it holds from `validFrom` inclusive until `invalidAt` exclusive.
 * @param fact - the fact's validity interval.
 * @param asOf - the instant to evaluate.
 * @returns true when `validFrom <= asOf` and the fact has no `invalidAt` or `invalidAt > asOf`.
 */
export function isCurrentAt(fact: Pick<MemoryFact, 'validFrom' | 'invalidAt'>, asOf: Date): boolean {
  if (fact.validFrom.getTime() > asOf.getTime()) return false
  return fact.invalidAt === undefined || fact.invalidAt.getTime() > asOf.getTime()
}

/**
 * Apply recall defaults and range checks to a request.
 * @param query - the caller's request.
 * @param now - the instant that replaces an omitted `asOf`.
 * @returns the request with `asOf`, `recordedBy` (default `asOf`), `entities`, `minTrust`, and `recordUse` filled in.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when `limit` is not a positive safe integer or `asOf` or `recordedBy` is an invalid date.
 */
export function resolveRecallQuery(query: RecallQuery, now: Date): RecallSpec {
  if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
    throw new MemoryError(`memory: recall limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
  }
  const asOf = query.asOf ?? now
  if (Number.isNaN(asOf.getTime())) throw new MemoryError('memory: recall asOf is an invalid date', 'MEMORY_INVALID_REQUEST')
  const recordedBy = query.recordedBy ?? asOf
  if (Number.isNaN(recordedBy.getTime())) throw new MemoryError('memory: recall recordedBy is an invalid date', 'MEMORY_INVALID_REQUEST')
  return {
    resident: query.resident,
    ...(query.scope === undefined ? {} : { scope: query.scope }),
    ...(query.scopes === undefined ? {} : { scopes: query.scopes }),
    ...(query.layers === undefined ? {} : { layers: query.layers }),
    ...(query.kinds === undefined ? {} : { kinds: query.kinds }),
    text: query.text,
    entities: query.entities ?? [],
    asOf,
    recordedBy,
    limit: query.limit,
    minTrust: query.minTrust ?? 'untrusted',
    recordUse: query.recordUse ?? true,
    ...(query.clientId === undefined ? {} : { clientId: query.clientId }),
  }
}

/**
 * Turn a matched fact into a recall item.
 * @param fact - the matched fact.
 * @param relevance - the provider's relevance score before trust weighting.
 * @param untrustedWeight - factor in [0, 1] applied to untrusted facts only.
 * @returns the item with the weighted score and an `untrustedMarker` that is true exactly for untrusted facts.
 */
export function scoreFact(fact: MemoryFact, relevance: number, untrustedWeight: number): MemoryItem {
  const untrusted = fact.trust === 'untrusted'
  return {
    id: fact.id,
    statement: fact.statement,
    entities: fact.entities,
    ...(fact.entity === undefined ? {} : { entity: fact.entity }),
    ...(fact.predicate === undefined ? {} : { predicate: fact.predicate }),
    ...(fact.scope === undefined ? {} : { scope: fact.scope }),
    ...(fact.kind === undefined ? {} : { kind: fact.kind }),
    ...(fact.pinned === undefined ? {} : { pinned: fact.pinned }),
    ...(fact.paused === undefined ? {} : { paused: fact.paused }),
    ...(fact.pausedAt === undefined ? {} : { pausedAt: fact.pausedAt }),
    ...(fact.accessCount === undefined ? {} : { accessCount: fact.accessCount }),
    validFrom: fact.validFrom,
    ...(fact.invalidAt === undefined ? {} : { invalidAt: fact.invalidAt }),
    ...(fact.archivedAt === undefined ? {} : { archivedAt: fact.archivedAt }),
    source: fact.source,
    trust: fact.trust,
    score: untrusted ? relevance * untrustedWeight : relevance,
    untrustedMarker: untrusted,
  }
}

/**
 * Order recall items: higher score first, then later `validFrom`, then smaller fact id, so equal scores rank the same
 * way on every run.
 * @param a - first item.
 * @param b - second item.
 * @returns a negative number when `a` ranks before `b`, positive when after, zero only for the same fact.
 */
export function compareRecallItems(a: MemoryItem, b: MemoryItem): number {
  if (a.score !== b.score) return b.score - a.score
  return compareValidFromThenId(a, b)
}

/**
 * Order current-fact listings: later `validFrom` first, then smaller fact id. The order does not depend on the
 * instant of listing, so a `MemoryPageRequest.after` cursor stays valid while facts are invalidated between pages.
 * @param a - first fact.
 * @param b - second fact.
 * @returns a negative number when `a` lists before `b`, positive when after, zero only for the same fact.
 */
export function compareListedFacts(a: MemoryFact, b: MemoryFact): number {
  return compareValidFromThenId(a, b)
}

function compareValidFromThenId(a: MemoryFact, b: MemoryFact): number {
  const byValidFrom = b.validFrom.getTime() - a.validFrom.getTime()
  if (byValidFrom !== 0) return byValidFrom
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

/**
 * Select the items a recall may return. This is the last step of every provider's `recall`: it enforces the
 * visibility rule even when an index returned stale candidates.
 * @param candidates - scored matches; may include facts that are not current at `spec.asOf`.
 * @param spec - the resolved request.
 * @returns at most `spec.limit` items that hold at `spec.asOf` and meet `spec.minTrust`, ordered by {@link compareRecallItems}.
 */
export function selectRecall(candidates: readonly MemoryItem[], spec: RecallSpec): readonly MemoryItem[] {
  return candidates
    .filter(item => item.paused !== true && isCurrentAt(item, spec.asOf) && isTrustAtLeast(item.trust, spec.minTrust))
    .sort(compareRecallItems)
    .slice(0, spec.limit)
}

/**
 * Render an actor as the stable text a provider stores with an invalidation.
 * @param actor - who invalidated the fact.
 * @returns `human:<principal>`, `agent:<resident>`, or `system:<job>`.
 */
export function formatActor(actor: MemoryActor): string {
  switch (actor.kind) {
    case 'human': return `human:${actor.principal}`
    case 'agent': return `agent:${actor.resident}`
    case 'system': return `system:${actor.job}`
    default: return assertNever(actor, 'memory actor kind')
  }
}
