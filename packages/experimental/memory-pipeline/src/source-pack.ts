/**
 * Objective chronological source-span presentation compatibility helper.
 * Preserves public type contracts while strictly prohibiting `[superseded_span]` string surgery,
 * Zone 1/2 splits, or manual tier quotas.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/source-pack
 */

import { packUnifiedCandidatesCelf } from './submodular-pack.ts'
import type { VerifiedSourceEvidence } from './source-evidence.ts'
import type {
  ContextPackItem,
  PresentedSourceGroup,
  PresentedSourceSpan,
  SourceRef,
  UnifiedMemoryCandidate,
} from './types.ts'

/** Bitemporal lineage pair linking a superseded assertion's refs to its successor. */
export interface SourceStateUpdate {
  readonly superseded_refs: readonly SourceRef[]
  readonly current_refs: readonly SourceRef[]
  readonly current_statement: string
  readonly change: 'corrected' | 'superseded'
}

/** Verified fact metadata available alongside source excerpts. */
export interface VerifiedFactAnnotation {
  readonly fact_version_id: string
  readonly statement: string
  readonly valid_from: string
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly source_refs: readonly SourceRef[]
  readonly supersedes_fact_version_id?: string | undefined
  readonly supersedes_value?: string | undefined
  readonly change?: 'corrected' | 'superseded' | undefined
}

/** Group of verified original source members eligible for chronological packing. */
export interface VerifiedSourceGroup {
  readonly members: readonly VerifiedSourceEvidence[]
  readonly assertion?: {
    readonly fact_version_id: string
    readonly derivation_group_id: string
  } | undefined
}

/**
 * Pack verified source groups through single-pass CELF submodular selection and lossless
 * objective chronological rendering.
 * @param groups - Ranked verified source groups.
 * @param budgetTokens - Available reader token budget.
 * @param countTokens - Exact reader token counter.
 * @param includeSpeaker - Whether to render speaker labels in line headers.
 * @returns Budgeted chronological items, spans, rendered body, and exact token count.
 */
export function buildSourcePresentation(
  groups: readonly VerifiedSourceGroup[],
  budgetTokens: number,
  countTokens: (text: string) => number,
  includeSpeaker = true,
): {
  readonly items: readonly ContextPackItem[]
  readonly spans: readonly PresentedSourceSpan[]
  readonly groups: readonly PresentedSourceGroup[]
  readonly body: string
  readonly tokens: number
} {
  const candidates: UnifiedMemoryCandidate[] = []
  const seen = new Set<string>()
  const total = Math.max(1, groups.length)

  for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
    const group = groups[gIdx]
    if (group === undefined) continue
    const rel = Math.max(1e-4, 1 - gIdx / (total + 1))
    for (const member of group.members) {
      if (seen.has(member.memory_version_id)) continue
      seen.add(member.memory_version_id)
      candidates.push({
        node_id: member.memory_version_id,
        tenant_id: '',
        namespace: member.namespace,
        granularity: 'source_unit',
        canonical_text: member.text,
        raw_text: member.text,
        valid_from: member.candidate.valid_from ?? member.candidate.recorded_from,
        valid_to: member.candidate.valid_to,
        recorded_from: member.candidate.recorded_from,
        recorded_to: null,
        ...(member.candidate.session_id === undefined ? {} : { session_id: member.candidate.session_id }),
        ...(member.candidate.sequence === undefined ? {} : { sequence: member.candidate.sequence }),
        ...(member.candidate.speaker_id === undefined ? {} : { speaker_id: member.candidate.speaker_id }),
        support_groups: [[member.span]],
        exact_span: member.span,
        supersedes_ids: [],
        extends_ids: [],
        rrf_score: rel,
        calibrated_relevance: rel,
        channel_ranks: {},
      })
    }
  }

  const packed = packUnifiedCandidatesCelf({
    candidates,
    budget_tokens: budgetTokens,
    count_tokens: countTokens,
    include_source_speaker: includeSpeaker,
    facet_count: Math.min(40, Math.max(1, candidates.length)),
    cost_exponent: 0.5,
  })

  return {
    items: packed.raw_evidence,
    spans: packed.presented_source_spans,
    groups: [],
    body: packed.body,
    tokens: packed.tokens,
  }
}
