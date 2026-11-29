import { describe, expect, it } from 'vitest'
import { autonomyIssues } from '../src/charter-policy.ts'
import { AUTONOMY_VECTORS, AUTONOMY_VECTOR_NAMES, autonomyVectorOf } from '../src/autonomy-vectors.ts'
import { charterDraft } from './harness.ts'

describe('autonomy vectors', () => {
  it.each(AUTONOMY_VECTOR_NAMES)('%s is a valid charter matrix that never lets an agent spend', (name) => {
    const draft = { ...charterDraft(), duties: [], autonomy: AUTONOMY_VECTORS[name] }
    expect(autonomyIssues(draft)).toEqual([])
    expect(AUTONOMY_VECTORS[name].spend).toBe(0)
  })

  it('names a matrix that equals a vector and leaves a custom matrix unnamed', () => {
    expect(autonomyVectorOf(AUTONOMY_VECTORS.full)).toBe('full')
    expect(autonomyVectorOf(AUTONOMY_VECTORS['ask-for-sensitive'])).toBe('ask-for-sensitive')
    expect(autonomyVectorOf({ ...AUTONOMY_VECTORS.full, read: 1 })).toBeUndefined()
  })
})
