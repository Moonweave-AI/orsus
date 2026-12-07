/** Atomic relation and owner-claim staging; evidence remains in its independent immutable ledgers. */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { DomainTransactionTable } from '@moonweaveai/cantilune-storage-domain'
import { ReferenceClaimId, ReferenceRelationId, referenceOwner, referenceRelationRecord,
  type ReferenceAliasRecord, type ReferenceClaimRecord, type ReferenceOwner, type ReferenceRelationRecord } from './reference-spec.ts'

/** Tables staged together by the owning Space transaction. */
export interface ReferenceWriteStore {
  readonly relations: Pick<DomainTransactionTable<ReferenceRelationId, ReferenceRelationRecord>, 'get' | 'entries' | 'put' | 'delete'>
  readonly claims: Pick<DomainTransactionTable<ReferenceClaimId, ReferenceClaimRecord>, 'get' | 'entries' | 'put' | 'delete'>
  readonly aliases: Pick<DomainTransactionTable<string, ReferenceAliasRecord>, 'get' | 'entries' | 'put' | 'delete'>
}

/**
 * Hash durable identity fields in stable key order; attribution and lifecycle are separate claims.
 * @param value - JSON identity fields.
 * @returns stable canonical digest.
 */
export function referenceDigest(value: object): string {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => [key, canonical(entry)])) : value
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

/**
 * Resolve one versioned, scoped relation independently of its declarations and evidence receipts.
 * @param input - Complete relation; opaque legacy anchors never become block anchors implicitly.
 * @returns validated identified relation.
 */
export function canonicalReference(input: ReferenceRelationRecord): ReferenceRelationRecord & { readonly id: ReferenceRelationId } {
  const record = referenceRelationRecord.parse(input)
  return { id: ReferenceRelationId(`relation:v2:${referenceDigest(record)}`), ...record }
}

/**
 * Stage a unique relation and one active owner assertion without overwriting prior incarnations.
 * @param store - Transaction-owned tables.
 * @param relation - Exact canonical fields, with no authority implied by their presence.
 * @param owner - Server-validated assertion owner.
 * @param metadata - Original attribution, optional occurrence and retained legacy identities.
 * @returns existing or newly staged claim; identical writes are no-ops.
 */
export function stageReferenceClaim(store: ReferenceWriteStore, relation: ReferenceRelationRecord, owner: ReferenceOwner,
  metadata: Pick<ReferenceClaimRecord, 'createdAt' | 'createdBy'> & Partial<Pick<ReferenceClaimRecord, 'occurrence' | 'legacyIds'>>,
): ReferenceClaimRecord & { readonly id: ReferenceClaimId } {
  const normalizedOwner = referenceOwner.parse(owner)
  const { id: relationId, ...record } = canonicalReference(relation), existingRelation = store.relations.get(relationId)
  if (existingRelation !== undefined && !isDeepStrictEqual(existingRelation, record)) throw new Error('A canonical relation identity has conflicting fields')
  if (existingRelation === undefined) store.relations.put(relationId, record)
  let incarnation = 0
  for (const [id, claim] of store.claims.entries()) {
    if (claim.relationId !== relationId || !isDeepStrictEqual(claim.owner, normalizedOwner)) continue
    if (claim.retractedAt === null) {
      if (!isDeepStrictEqual(claim.occurrence, metadata.occurrence ?? null)) throw new Error('An immutable source occurrence has conflicting positions')
      return { id, ...structuredClone(claim) }
    }
    incarnation = Math.max(incarnation, claim.incarnation + 1)
  }
  const id = ReferenceClaimId(`claim:v2:${referenceDigest({ relationId, owner: normalizedOwner, incarnation })}`)
  const claim: ReferenceClaimRecord = { relationId, owner: normalizedOwner, incarnation,
    occurrence: metadata.occurrence ?? null, legacyIds: [...metadata.legacyIds ?? []], createdAt: metadata.createdAt,
    createdBy: metadata.createdBy, retractedAt: null, retractedBy: null }
  store.claims.put(id, claim)
  return { id, ...structuredClone(claim) }
}
