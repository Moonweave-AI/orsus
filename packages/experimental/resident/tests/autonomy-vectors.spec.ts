import { describe, expect, it } from 'vitest'
import { autonomyIssues } from '../src/charter-policy.ts'
import {
  AUTONOMY_MODES, AUTONOMY_VECTORS, AUTONOMY_VECTOR_NAMES, autonomyVectorOf, normalizeAutonomyMode,
} from '../src/autonomy-vectors.ts'
import { charterDraft } from './harness.ts'

describe('autonomy vectors', () => {
  it.each(AUTONOMY_VECTOR_NAMES)('%s is a valid charter matrix within AUTONOMY_CAPS and never drops below L2', (name) => {
    const draft = { ...charterDraft(), duties: [], autonomy: AUTONOMY_VECTORS[name] }
    expect(autonomyIssues(draft)).toEqual([])
    expect(AUTONOMY_VECTORS[name].spend).toBe(2)
    expect(Object.values(AUTONOMY_VECTORS[name]).every(level => level >= 2)).toBe(true)
  })

  it('names a matrix that equals a vector and leaves a custom matrix unnamed', () => {
    expect(AUTONOMY_MODES).toEqual(['ask', 'auto', 'full'])
    expect(autonomyVectorOf(AUTONOMY_VECTORS.ask)).toBe('ask')
    expect(autonomyVectorOf(AUTONOMY_VECTORS.auto)).toBe('auto')
    expect(autonomyVectorOf(AUTONOMY_VECTORS.full)).toBe('full')
    expect(autonomyVectorOf(AUTONOMY_VECTORS['ask-for-sensitive'])).toBe('auto')
    expect(autonomyVectorOf({ ...AUTONOMY_VECTORS.full, read: 1 })).toBeUndefined()
  })

  it('normalizes canonical and legacy autonomy mode strings into ask, auto, or full', () => {
    for (const raw of ['ask', 'manual', 'supervised', 'l1', 'read-only', 'ask-first', 'request-review']) {
      expect(normalizeAutonomyMode(raw)).toBe('ask')
    }
    for (const raw of ['auto', 'guided', 'l2', 'ask-for-sensitive', 'workspace-write', 'auto-accept-edits', 'default']) {
      expect(normalizeAutonomyMode(raw)).toBe('auto')
    }
    for (const raw of ['full', 'autonomous', 'l3', 'l4', 'full-auto', 'danger-full-access', 'bypass', 'turbo']) {
      expect(normalizeAutonomyMode(raw)).toBe('full')
    }
    expect(normalizeAutonomyMode('unknown-mode')).toBeUndefined()
  })
})
