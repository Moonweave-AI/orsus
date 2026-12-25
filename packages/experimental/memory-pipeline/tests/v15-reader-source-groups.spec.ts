/** Exercise exact source coverage for assertion groups. */

import { describe, expect, it } from 'vitest'
import { completeAssertionGroups, coversAssertionGroup, type VerifiedSourceEvidence } from '../src/source-evidence.ts'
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

function support(members: readonly VerifiedSourceEvidence[], id = groupId): VerifiedSourceEvidence[] {
  const expected = members.map(member => member.span)
  return members.map(member => ({
    ...member, proof_fact_version_id: factId, proof_derivation_group_id: id, assertion_members: expected,
  }))
}

const actor = source('earlier', '🧭 I am the surveyor.', 'Mira', 1)
const reply = source('reply', 'The surveyor signed the ledger.', 'Sol', 3)
const restatement = source('restated', 'I signed the ledger before the north door opened.', 'Mira', 2)
const pair = support([actor, reply])
const alternative = support([restatement], alternativeId)

describe('Reader assertion source groups', () => {
  it('requires exact complete source intervals instead of treating any matching member as sufficient', () => {
    expect(coversAssertionGroup(pair)).toBe(true)
    expect(coversAssertionGroup(pair.slice(1))).toBe(false)
    expect(coversAssertionGroup([...pair.slice(1), ...alternative])).toBe(false)
    expect(coversAssertionGroup(alternative)).toBe(true)
    const witness = pair[0]
    if (witness === undefined) throw new Error('Missing expected witness')
    const clipped = { ...witness, span: { ...witness.span, start: 1 } }
    expect(coversAssertionGroup([clipped, ...pair.slice(1)])).toBe(false)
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
})
