/**
 * Read-only view of the ledger subset one export covers, with identifiers for linked nodes.
 * @module @moonweaveai/dsh-experimental-evidence/snapshot
 */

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
 * @param epochMs - epoch milliseconds.
 * @returns the UTC timestamp.
 */
export function isoTime(epochMs: number): string {
  return new Date(epochMs).toISOString()
}
