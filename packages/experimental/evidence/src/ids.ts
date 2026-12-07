/**
 * Branded identifiers, content addresses, and tuple vocabulary of the evidence ledger.
 * @module @moonweaveai/cantilune-experimental-evidence/ids
 */

import { createHash } from 'node:crypto'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Content address of one claim: the digest of its kind and text. */
export type ClaimId = Branded<'ClaimId'>

/**
 * Brand a claim identifier.
 * @param value - claim id minted by {@link claimIdOf} or read from storage.
 * @returns the same string carrying the `ClaimId` brand.
 */
export function ClaimId(value: string): ClaimId {
  return brandString<ClaimId>(value)
}

/** Content address of one source: the digest of its kind, locator, content hash, and located excerpt fields. */
export type SourceId = Branded<'SourceId'>

/**
 * Brand a source identifier.
 * @param value - source id minted by {@link sourceIdOf} or read from storage.
 * @returns the same string carrying the `SourceId` brand.
 */
export function SourceId(value: string): SourceId {
  return brandString<SourceId>(value)
}

/** Identifies one experiment run; minted per recorded run, not derived from content. */
export type RunId = Branded<'RunId'>

/**
 * Brand a run identifier.
 * @param value - run id minted by the service or read from storage.
 * @returns the same string carrying the `RunId` brand.
 */
export function RunId(value: string): RunId {
  return brandString<RunId>(value)
}

/** Identifies the principal behind an {@link EvidenceActor}: a resident, Session, or human account id, or a system component name. */
export type EvidenceActorId = Branded<'EvidenceActorId'>

/**
 * Brand an actor identifier.
 * @param value - resident id, Session id, human account id, or system component name.
 * @returns the same string carrying the `EvidenceActorId` brand.
 */
export function EvidenceActorId(value: string): EvidenceActorId {
  return brandString<EvidenceActorId>(value)
}

/** Lowercase hexadecimal SHA-256 digest of content, as produced by {@link hashContent}. */
export type ContentHash = Branded<'ContentHash'>

/**
 * Brand a content hash after checking its syntax.
 * @param value - candidate 64-character lowercase hexadecimal SHA-256 digest.
 * @returns the same string carrying the `ContentHash` brand.
 * @throws TypeError when `value` is not a lowercase SHA-256 hexadecimal digest.
 */
export function ContentHash(value: string): ContentHash {
  if (!isContentHash(value)) throw new TypeError('content hash must be 64 lowercase hexadecimal characters')
  return brandString<ContentHash>(value)
}

/**
 * Test whether a string is a lowercase SHA-256 hexadecimal digest.
 * @param value - candidate digest.
 * @returns `true` when `value` has exactly 64 lowercase hexadecimal characters.
 */
export function isContentHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

/** Maximum valid ECMAScript `Date` epoch timestamp in milliseconds (`8.64e15`). */
export const MAX_EPOCH_MS = 8_640_000_000_000_000

/**
 * Test whether a number is a non-negative integer epoch millisecond count within ECMAScript `Date` bounds.
 * @param value - candidate epoch millisecond timestamp.
 * @returns `true` when `value` is an integer in `[0, MAX_EPOCH_MS]` that represents a valid `Date`.
 */
export function isValidEpochMs(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_EPOCH_MS && !Number.isNaN(new Date(value).getTime())
}

/**
 * Test whether a string is a 40- or 64-character lowercase hexadecimal commit identifier.
 * @param value - candidate commit identifier.
 * @returns `true` when `value` matches the commit syntax.
 */
export function isValidCommit(value: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
}

/**
 * Test whether a string is a `sha256:`-prefixed lowercase 64-hex-digit image digest.
 * @param value - candidate image digest.
 * @returns `true` when `value` matches the image digest syntax.
 */
export function isValidImageDigest(value: string): boolean {
  return /^sha256:[0-9a-f]{64}$/.test(value)
}

/**
 * Hash content with SHA-256.
 * @param content - text or bytes to address.
 * @returns the lowercase hexadecimal digest.
 */
export function hashContent(content: string | Uint8Array): ContentHash {
  return brandString<ContentHash>(createHash('sha256').update(content).digest('hex'))
}

/** Kinds of claim the ledger records. */
export const CLAIM_KINDS = ['fact', 'number', 'citation', 'result', 'hypothesis'] as const

/** Kind of one claim. A `result` claim needs a complete run source. */
export type ClaimKind = (typeof CLAIM_KINDS)[number]

/** Verification states of a claim. */
export const CLAIM_STATUSES = ['supported', 'contradicted', 'unverified', 'retracted'] as const

/** Verification state of one claim. */
export type ClaimStatus = (typeof CLAIM_STATUSES)[number]

/** Kinds of source a claim can cite. */
export const SOURCE_KINDS = ['url', 'doi', 'arxiv', 'file', 'session-event', 'experiment-run', 'dataset'] as const

/** Kind of one source; the `locator` syntax depends on it. */
export type SourceKind = (typeof SOURCE_KINDS)[number]

/** How a source bears on a claim. */
export const LINK_RELATIONS = ['supports', 'contradicts'] as const

/** Relation recorded by one claim-source link. */
export type LinkRelation = (typeof LINK_RELATIONS)[number]

/** Run fields that must all be present before a run can back a `result` claim; `patchHash` is optional. */
export const RUN_TUPLE_FIELDS = [
  'commit',
  'imageDigest',
  'lockfileHash',
  'seed',
  'command',
  'datasetHash',
  'metricsHash',
  'startedAt',
  'endedAt',
] as const

/** Name of one required run tuple field. */
export type RunTupleField = (typeof RUN_TUPLE_FIELDS)[number]

function address(prefix: string, fields: readonly unknown[]): string {
  const digest = createHash('sha256').update(JSON.stringify(fields)).digest('hex')
  return `${prefix}-${digest}`
}

/**
 * Compute the content address of a claim.
 * @param kind - claim kind.
 * @param text - claim text as stored (already trimmed).
 * @returns the same id for the same kind and text.
 */
export function claimIdOf(kind: ClaimKind, text: string): ClaimId {
  return ClaimId(address('claim', [kind, text]))
}

/** Fields of a source that determine its content address. */
export interface SourceAddressFields {
  /** Source kind. */
  readonly kind: SourceKind
  /** Normalized locator. */
  readonly locator: string
  /** Hash of the cited content. */
  readonly contentHash: ContentHash
  /** Quoted passage, when recorded. */
  readonly excerpt?: string | undefined
  /** One-based page, when recorded. */
  readonly page?: number | undefined
  /** Section name, when recorded. */
  readonly section?: string | undefined
  /** Figure or table label, when recorded. */
  readonly figure?: string | undefined
}

/**
 * Compute the content address of a source. `retrievedAt` is not part of it, so
 * retrieving the same content again resolves to the same source.
 * @param fields - identity fields of the source.
 * @returns the same id for the same identity fields.
 */
export function sourceIdOf(fields: SourceAddressFields): SourceId {
  return SourceId(address('source', [
    fields.kind,
    fields.locator,
    fields.contentHash,
    fields.excerpt ?? null,
    fields.page ?? null,
    fields.section ?? null,
    fields.figure ?? null,
  ]))
}
