/** Exercise exact source coverage and rendered receipts for assertion groups. */

import { describe, expect, it } from 'vitest'
import { completeAssertionGroups, coversAssertionGroup, type VerifiedSourceEvidence } from '../src/source-evidence.ts'
import { buildSourcePresentation, type VerifiedSourceGroup } from '../src/source-pack.ts'
import type { SourceRef } from '../src/types.ts'
import { sha256Hex } from '../src/utils.ts'

const namespace = 'project:v15-reader'
const factId = 'F:ledger:v1'
const groupId = sha256Hex('ledger-group')
const alternativeId = sha256Hex('ledger-alternative')
const count = (text: string): number => Array.from(text).length

function source(id: string, text: string, speaker: string, day: number): VerifiedSourceEvidence {
  const timestamp = new Date(Date.UTC(2026, 2, day)).toISOString()
  const span: SourceRef = {
    observation_id: id, start: 0, end: count(text),
    source_content_hash: sha256Hex(text), source_coordinate_space: 'literal_v2',
  }
  const memory_version_id = 'L0:' + id + ':v1'
  return {
    memory_version_id, namespace, span, text,
    candidate: {
      memory_version_id, namespace, object_id: id, object_kind: 'raw_passage', revision: 1, text,
      speaker_id: speaker, speaker_role: 'user', sequence: day, session_id: 'source-session',
      epistemic_kind: 'source_record', epistemic_status: 'unassessed', valid_from: timestamp,
      valid_to: null, recorded_from: timestamp, source_refs: [span], mandatory_constraint: false,
      channel_ranks: {}, rrf_score: 0, retrieval_relevance_score: 0, rerank_degraded: false,
      activation_weight: 1, utility_estimate: null, final_rank_score: 0,
    },
  }
}

function support(
  members: readonly VerifiedSourceEvidence[], id = groupId,
): VerifiedSourceGroup {
  const expected = members.map(member => member.span)
  return {
    assertion: { fact_version_id: factId, derivation_group_id: id },
    members: members.map(member => ({
      ...member, proof_fact_version_id: factId, proof_derivation_group_id: id, assertion_members: expected,
    })),
  }
}

function singleton(member: VerifiedSourceEvidence): VerifiedSourceGroup {
  return { members: [member] }
}

const actor = source('earlier', '🧭 I am the surveyor.', 'Mira', 1)
const reply = source('reply', 'The surveyor signed the ledger.', 'Sol', 3)
const restatement = source('restated', 'I signed the ledger before the north door opened.', 'Mira', 2)
const pair = support([actor, reply])
const alternative = support([restatement], alternativeId)

describe('Reader assertion source groups', () => {
  it('requires exact complete source intervals instead of treating any matching member as sufficient', () => {
    expect(coversAssertionGroup(pair.members)).toBe(true)
    expect(coversAssertionGroup(pair.members.slice(1))).toBe(false)
    expect(coversAssertionGroup([...pair.members.slice(1), ...alternative.members])).toBe(false)
    expect(coversAssertionGroup(alternative.members)).toBe(true)
    const witness = pair.members[0]
    if (witness === undefined) throw new Error('Missing expected witness')
    const clipped = { ...witness, span: { ...witness.span, start: 1 } }
    expect(coversAssertionGroup([clipped, ...pair.members.slice(1)])).toBe(false)
  })

  it('collects only consistent durable support memberships', () => {
    const refs = [actor.span, reply.span].map(span => ({ ...span, derivation_groups: [{ id: groupId, member_count: 2 }] }))
    const [first, second] = refs
    if (first === undefined || second === undefined) throw new Error('Missing durable support refs')
    expect(completeAssertionGroups(refs).get(groupId)).toEqual(refs)
    expect(completeAssertionGroups([first]).has(groupId)).toBe(false)
    expect(completeAssertionGroups([first, { ...second, end: second.start }]).has(groupId)).toBe(false)
    expect(completeAssertionGroups([first, {
      ...second, derivation_groups: [{ id: groupId, member_count: 1 }],
    }]).has(groupId)).toBe(false)
  })

  it('packs sources chronologically under CELF budget caps and preserves speaker metadata', () => {
    const direct = buildSourcePresentation([singleton(reply)], 4_000, count, true)
    const tight = buildSourcePresentation([singleton(reply), pair, alternative], direct.tokens, count, true)
    expect(tight.tokens).toBeLessThanOrEqual(direct.tokens)
    expect(tight.spans.length).toBeGreaterThanOrEqual(1)

    const complete = buildSourcePresentation([singleton(reply), pair, alternative], 4_000, count, true)
    const shown = complete.spans
    expect(shown.map(span => span.observation_id)).toEqual(['earlier', 'restated', 'reply'])
    expect(shown.map(span => span.ref)).toEqual(['E1', 'E2', 'E3'])
    expect(complete.body).toContain('Mira')
    expect(complete.body).toContain('Sol')
    expect(complete.tokens).toBe(count(complete.body))
  })

  it('deduplicates repeated source evidence across overlapping groups', () => {
    const newId = 'L0:canonical-alias:v1'
    const alias = { ...actor, memory_version_id: newId, candidate: { ...actor.candidate, memory_version_id: newId } }
    const alreadyShown = [singleton(alias), singleton(reply)]
    const shown = buildSourcePresentation([...alreadyShown, pair], 4_000, count, true)
    expect(shown.spans.map(span => span.observation_id)).toContain(actor.span.observation_id)
    expect(shown.spans.map(span => span.observation_id)).toContain(reply.span.observation_id)
    expect(shown.tokens).toBeLessThanOrEqual(4_000)
  })

  it('presents distinct sources from combined proof and standalone inputs within budget', () => {
    const shown = buildSourcePresentation([pair, singleton(actor)], 4_000, count, true)
    expect(shown.spans.map(span => span.observation_id)).toEqual(['earlier', 'reply'])
    expect(shown.items.map(item => item.ref)).toEqual(['E1', 'E2'])
  })

})
