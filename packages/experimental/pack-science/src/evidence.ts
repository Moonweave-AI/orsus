/**
 * Canonical SHA-256 hashing for sequences, structures, and connector payloads, plus structured evidence
 * source descriptors compatible with `ctx.evidence.addSource()`.
 * @module @moonweaveai/cantilune-experimental-pack-science/evidence
 */

import {
  ContentHash,
  hashContent,
  isContentHash,
  type EvidenceService,
  type SourceInput,
  type SourceRecord,
} from '@moonweaveai/cantilune-experimental-evidence'
import { PackScienceError } from './errors.ts'
import type { ScienceConnectorId, ScienceEvidenceSource } from './types.ts'

/** Query parameters stripped from evidence locator URLs so credentials never enter the ledger. */
const SENSITIVE_QUERY_PARAMS = new Set([
  'access_token', 'api_key', 'apikey', 'auth', 'authorization', 'client_secret', 'id_token', 'key',
  'passwd', 'password', 'refresh_token', 'secret', 'sig', 'signature', 'token',
  'x-amz-credential', 'x-amz-security-token', 'x-amz-signature',
])

/** Maximum excerpt length carried by a connector evidence source descriptor. */
const MAX_DESCRIPTOR_EXCERPT_CHARS = 500

/**
 * Normalize a biological sequence (nucleotide or amino acid): strip whitespace and uppercase.
 * @param raw - raw sequence text (FASTA body or API sequence string).
 * @returns canonical uppercase sequence free of whitespace.
 * @throws PackScienceError `PACK_SCIENCE_INVALID_INPUT` when the normalized sequence is empty.
 */
export function normalizeSequence(raw: string): string {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase()
  if (cleaned.length === 0) {
    throw new PackScienceError('sequence content must not be empty', 'PACK_SCIENCE_INVALID_INPUT')
  }
  return cleaned
}

/**
 * Compute the lowercase SHA-256 content hash of a biological sequence after canonical normalization.
 * @param raw - raw nucleotide or amino acid sequence text.
 * @returns canonical normalized sequence and its SHA-256 {@link ContentHash}.
 */
export function hashSequence(raw: string): { readonly sequence: string; readonly hash: ContentHash } {
  const sequence = normalizeSequence(raw)
  return { sequence, hash: hashContent(sequence) }
}

/**
 * Compute the lowercase SHA-256 content hash of a molecular or coordinate structure payload (mmCIF, PDB, or canonical SMILES).
 * Normalizes CRLF line endings to LF so macOS, Linux, and Windows replays yield identical digests.
 * @param content - UTF-8 structure text or canonical SMILES string.
 * @returns normalized text and its SHA-256 {@link ContentHash}.
 * @throws PackScienceError `PACK_SCIENCE_INVALID_INPUT` when `content` is empty.
 */
export function hashStructure(content: string): { readonly normalized: string; readonly hash: ContentHash } {
  const normalized = content.replaceAll('\r\n', '\n')
  if (normalized.trim().length === 0) {
    throw new PackScienceError('structure content must not be empty', 'PACK_SCIENCE_INVALID_INPUT')
  }
  return { normalized, hash: hashContent(normalized) }
}

/**
 * Compute the lowercase SHA-256 content hash of an arbitrary text or binary payload.
 * @param content - UTF-8 text or raw bytes.
 * @returns SHA-256 {@link ContentHash}.
 */
export function hashPayload(content: string | Uint8Array): ContentHash {
  return hashContent(content)
}

/**
 * Strip embedded userinfo and sensitive query parameters from a URL so it satisfies `ctx.evidence` locator rules.
 * @param rawUrl - request URL.
 * @returns clean `http:` or `https:` locator URL.
 * @throws PackScienceError `PACK_SCIENCE_INVALID_INPUT` when `rawUrl` is not a valid HTTP(S) URL.
 */
export function sanitizeEvidenceUrl(rawUrl: string): string {
  if (!URL.canParse(rawUrl)) {
    throw new PackScienceError('evidence locator must be a valid URL', 'PACK_SCIENCE_INVALID_INPUT')
  }
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PackScienceError('evidence locator must use http or https', 'PACK_SCIENCE_INVALID_INPUT')
  }
  url.username = ''
  url.password = ''
  url.hash = ''
  const toDelete: string[] = []
  for (const key of url.searchParams.keys()) {
    if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) toDelete.push(key)
  }
  for (const key of toDelete) url.searchParams.delete(key)
  return url.href
}

/** Inputs to {@link createScienceEvidenceSource}. */
export interface ScienceEvidenceSourceInput {
  /** Connector that produced the payload. */
  readonly connector: ScienceConnectorId
  /** Artifact category whose content was hashed. */
  readonly artifactKind: ScienceEvidenceSource['artifactKind']
  /** Source-native accession or query identifier. */
  readonly accession: string
  /** Canonical retrieval URL (credentials and sensitive query params are stripped automatically). */
  readonly url: string
  /** Lowercase SHA-256 digest of the cited sequence, structure, or record. */
  readonly contentHash: ContentHash
  /** Retrieval timestamp in epoch milliseconds. */
  readonly retrievedAt: number
  /** Section tag describing the payload format (for example `sequence/fasta` or `structure/mmcif`). */
  readonly section: string
  /** Short human-readable summary excerpt. */
  readonly excerpt: string
}

/**
 * Construct a {@link ScienceEvidenceSource} descriptor ready for `ctx.evidence.addSource()`.
 * @param input - connector metadata, URL, content hash, retrieval timestamp, section, and excerpt.
 * @returns frozen evidence source descriptor.
 */
export function createScienceEvidenceSource(input: ScienceEvidenceSourceInput): ScienceEvidenceSource {
  const locator = sanitizeEvidenceUrl(input.url)
  const trimmedExcerpt = input.excerpt.trim()
  const excerpt = trimmedExcerpt.length > MAX_DESCRIPTOR_EXCERPT_CHARS
    ? `${trimmedExcerpt.slice(0, MAX_DESCRIPTOR_EXCERPT_CHARS - 1)}…`
    : trimmedExcerpt
  return Object.freeze({
    kind: 'url',
    locator,
    contentHash: input.contentHash,
    retrievedAt: input.retrievedAt,
    section: input.section,
    excerpt: excerpt.length > 0 ? excerpt : undefined,
    connector: input.connector,
    artifactKind: input.artifactKind,
    accession: input.accession,
  })
}

/**
 * Project a {@link ScienceEvidenceSource} to the exact {@link SourceInput} fields accepted by `ctx.evidence.addSource()`.
 * @param descriptor - science connector evidence source descriptor.
 * @returns plain `SourceInput` record.
 */
export function toEvidenceSourceInput(descriptor: ScienceEvidenceSource): SourceInput {
  return {
    kind: descriptor.kind,
    locator: descriptor.locator,
    contentHash: descriptor.contentHash,
    retrievedAt: descriptor.retrievedAt,
    ...(descriptor.excerpt !== undefined ? { excerpt: descriptor.excerpt } : {}),
    ...(descriptor.section !== undefined ? { section: descriptor.section } : {}),
  }
}

/**
 * Record one or more science connector evidence descriptors into a mounted `ctx.evidence` service.
 * @param evidence - mounted evidence ledger service.
 * @param descriptors - science evidence source descriptors returned by connector calls.
 * @returns stored {@link SourceRecord} entries in the same order.
 */
export async function recordScienceEvidence(
  evidence: Pick<EvidenceService, 'addSource'>,
  descriptors: readonly ScienceEvidenceSource[],
): Promise<readonly SourceRecord[]> {
  const recorded: SourceRecord[] = []
  for (const descriptor of descriptors) {
    recorded.push(await evidence.addSource(toEvidenceSourceInput(descriptor)))
  }
  return recorded
}

/**
 * Parse a single FASTA record into its header line and normalized sequence.
 * @param fastaText - raw FASTA response text.
 * @returns header (without leading `>`) and canonical uppercase sequence.
 * @throws PackScienceError `PACK_SCIENCE_PARSE` when no valid FASTA sequence is present.
 */
export function parseFastaRecord(fastaText: string): { readonly header: string; readonly sequence: string } {
  const lines = fastaText.replaceAll('\r\n', '\n').split('\n')
  let header: string | undefined
  const body: string[] = []
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line === '') continue
    if (line.startsWith('>')) {
      if (header !== undefined) break
      header = line.slice(1).trim()
      continue
    }
    if (header !== undefined) body.push(line)
  }
  if (header === undefined || header === '' || body.length === 0) {
    throw new PackScienceError('FASTA payload lacks a header or sequence body', 'PACK_SCIENCE_PARSE')
  }
  return { header, sequence: normalizeSequence(body.join('')) }
}

/**
 * Select a server-supplied SHA-256 digest when valid, otherwise fall back to the SHA-256 of the canonical JSON payload.
 * @param candidate - optional hex digest reported by an external API (such as Galaxy).
 * @param fallbackPayload - raw response bytes hashed when `candidate` is absent or not a SHA-256 digest.
 * @returns lowercase 64-character SHA-256 {@link ContentHash}.
 */
export function selectContentHash(candidate: string | undefined, fallbackPayload: Uint8Array): ContentHash {
  if (candidate !== undefined) {
    const lower = candidate.trim().toLowerCase()
    if (isContentHash(lower)) return ContentHash(lower)
  }
  return hashContent(fallbackPayload)
}
