/** Shared revision-local assertion support semantics. */

import { expect, it } from 'vitest'
import { groupAssertionSourceRefs, mergeAssertionSourceRefs, selectSufficientAssertionRefs } from '../src/assertion-source-groups.ts'
import { sha256Hex } from '../src/lexical.ts'
import type { SourceRef } from '../src/types.ts'

function source(id: string): SourceRef {
  return { observation_id: id, start: 0, end: 4, source_content_hash: sha256Hex(id) }
}

const attribution = source('attribution')
const value = source('value')
const independent = source('independent report')
const comparison = source('comparison')

it('removes the whole joint proof when a necessary source is withdrawn', () => {
  const joint = groupAssertionSourceRefs([attribution, value])
  const separate = groupAssertionSourceRefs([independent])
  const merged = mergeAssertionSourceRefs(joint, separate)

  expect(selectSufficientAssertionRefs(joint, ref => ref.observation_id === attribution.observation_id))
    .toEqual({ grouped: true, affected: true, sourceRefs: [] })
  expect(selectSufficientAssertionRefs(merged, ref => ref.observation_id === attribution.observation_id))
    .toEqual({ grouped: true, affected: true, sourceRefs: separate })
  expect(selectSufficientAssertionRefs(merged, ref => ref.observation_id === independent.observation_id))
    .toEqual({ grouped: true, affected: true, sourceRefs: joint })
})

it('preserves shared members of a still complete group after a different group is withdrawn', () => {
  const original = groupAssertionSourceRefs([attribution, value])
  const alternative = groupAssertionSourceRefs([attribution, comparison])
  const merged = mergeAssertionSourceRefs(original, alternative)
  expect(merged).toHaveLength(3)
  expect(merged[0]?.derivation_groups).toHaveLength(2)
  expect(selectSufficientAssertionRefs(merged, ref => ref.observation_id === value.observation_id))
    .toEqual({ grouped: true, affected: true, sourceRefs: alternative })
})

it('keeps legacy and grouped membership of the same citation separate', () => {
  const requiredLegacy: SourceRef = { ...value, required_for_derivation: true }
  const legacy = [requiredLegacy, attribution]
  const grouped = groupAssertionSourceRefs([attribution, independent])
  const mixed = mergeAssertionSourceRefs(legacy, grouped)

  expect(mixed).toHaveLength(4)
  expect(selectSufficientAssertionRefs(mixed, ref => ref.observation_id === value.observation_id))
    .toEqual({ grouped: true, affected: true, sourceRefs: grouped })
  expect(selectSufficientAssertionRefs(mixed, ref => ref.observation_id === independent.observation_id))
    .toEqual({ grouped: true, affected: true, sourceRefs: legacy })
})

it('rejects a partly hydrated group and does not count repeated copies as separate members', () => {
  const joint = groupAssertionSourceRefs([attribution, value, value])
  expect(joint).toHaveLength(2)
  expect(joint[0]?.derivation_groups?.[0]?.member_count).toBe(2)
  const partial = joint.filter(ref => ref.observation_id === value.observation_id)
  expect(selectSufficientAssertionRefs([...partial, ...partial], () => false))
    .toEqual({ grouped: true, affected: true, sourceRefs: [] })
})
