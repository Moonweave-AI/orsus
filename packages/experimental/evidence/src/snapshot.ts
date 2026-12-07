/**
 * Read-only view of the ledger subset one export covers, with identifiers for linked nodes.
 * @module @moonweaveai/cantilune-experimental-evidence/snapshot
 */

import { EvidenceError } from './errors.ts'
import { MAX_EPOCH_MS } from './ids.ts'
import type { ClaimSourceRecord, ClaimRecord, EvidenceActor, EvidenceRunRecord, SourceRecord } from './types.ts'

/** Claims, links, sources, and runs of one export, each sorted by id. */
export interface LedgerSnapshot {
  /** Claims in scope. */
  readonly claims: readonly ClaimRecord[]
  /** Links of the claims in scope. */
  readonly links: readonly ClaimSourceRecord[]
  /** Sources those links cite. */
  readonly sources: readonly SourceRecord[]
  /** Runs named by `experiment-run` sources. */
  readonly runs: readonly EvidenceRunRecord[]
}

/** Namespace of the evidence vocabulary and node identifiers. */
export const EVIDENCE_NAMESPACE = 'urn:cantilune:evidence'

/**
 * Build the IRI of one ledger node.
 * @param type - node type segment such as `claim` or `run`.
 * @param id - node identifier within its type.
 * @returns an absolute `urn:` IRI that is stable for the same inputs.
 */
export function nodeIri(type: 'claim' | 'source' | 'run' | 'agent', id: string): string {
  return `${EVIDENCE_NAMESPACE}:${type}:${encodeURIComponent(id)}`
}

/**
 * Build the IRI of the agent that created a claim.
 * @param actor - claim creator.
 * @returns an absolute `urn:` IRI.
 */
export function agentIri(actor: EvidenceActor): string {
  return nodeIri('agent', `${actor.kind}:${actor.id}`)
}

/**
 * Format epoch milliseconds as an ISO 8601 timestamp.
 * @param epochMs - finite epoch milliseconds within ECMAScript `Date` bounds (`|epochMs| <= MAX_EPOCH_MS`).
 * @returns the UTC timestamp.
 * @throws EvidenceError `EVIDENCE_INPUT_INVALID` when `epochMs` is not a valid finite `Date` timestamp.
 */
export function isoTime(epochMs: number): string {
  if (!Number.isFinite(epochMs) || Math.abs(epochMs) > MAX_EPOCH_MS) {
    throw new EvidenceError(`timestamp must be a finite epoch millisecond count within ±${MAX_EPOCH_MS}`, 'EVIDENCE_INPUT_INVALID')
  }
  const date = new Date(epochMs)
  /* v8 ignore next -- finite values within ±MAX_EPOCH_MS always construct a valid Date. */
  if (Number.isNaN(date.getTime())) throw new EvidenceError('timestamp is not a valid Date', 'EVIDENCE_INPUT_INVALID')
  return date.toISOString()
}
