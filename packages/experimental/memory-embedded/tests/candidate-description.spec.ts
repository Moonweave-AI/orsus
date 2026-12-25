/** How stored passages and trajectories are described to a reader, and what canonical JSON refuses. */
import { describe, expect, it } from 'vitest'
import { canonicalJson, EmbeddedMemoryError, type QualifiedNamespace } from '../src/index.ts'
import { rawPassageCandidate, trajectoryCandidate, unrankedScores } from '../src/source-candidates.ts'

const namespace: QualifiedNamespace = 'project:described'
const at = '2026-02-01T00:00:00.000Z'

describe('candidate descriptions', () => {
  const passage = {
    passage_id: 'passage', tenant_id: 'tenant', namespace, observation_id: 'note', session_id: 'talk', sequence: 1, passage_ordinal: 0,
    text: 'The folder is blue.', indexed_text: 'The folder is blue.', start_code_point: 0, end_code_point: 19, char_start: 0, char_end: 19,
    event_time: null, recorded_at: at, created_at: at, resolved_time_anchors: [], content_hash: 'hash', retention_status: 'active',
    speaker_id: 'owner', speaker_role: 'user', epistemic_role: 'user_stated', source_kind: 'direct_statement', embedding_space_id: 'space',
  } as const

  it.each([['declared', 'declared'], ['role', 'role'], ['guessed', undefined]])(
    'reports a speaker identity recorded as %s', (recorded, shown) => {
      expect(rawPassageCandidate(passage, recorded))
        .toMatchObject({ speaker_identity_kind: shown, valid_from: null })
    })

  it('mentions a pitfall only when the trajectory has one', () => {
    const scores = unrankedScores()
    const step = {
      trajectory_id: 'step', namespace, environment_id: 'mac', domain: 'files', goal: 'tidy', action_taken: 'move',
      outcome: 'succeeded', preconditions: [], source_refs: [], event_time: at, recorded_at: at,
    } as const
    expect(trajectoryCandidate({ ...step, pitfall_or_constraint: null }, scores).text)
      .toBe('[env:mac] [files] goal=tidy action=move outcome=succeeded')
    expect(trajectoryCandidate({ ...step, pitfall_or_constraint: 'locked' }, scores).text).toMatch(/ pitfall=locked$/)
  })
})

describe('canonical JSON', () => {
  it.each([[Number.NaN, 'Non-finite numbers'], [1n, 'Unsupported value type: bigint']])('refuses %s', (value, message) => {
    expect(() => canonicalJson({ value })).toThrow(EmbeddedMemoryError)
    expect(() => canonicalJson({ value })).toThrow(message)
  })
})
