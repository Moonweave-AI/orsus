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

  it('gives ask, auto, and full clearly distinct operational levels', () => {
    // ask requires confirmation for domain writes, tasks, workforce, external sends, merges, and spend.
    expect(AUTONOMY_VECTORS.ask.read).toBe(4)
    expect(AUTONOMY_VECTORS.ask['write-domain']).toBe(2)
    expect(AUTONOMY_VECTORS.ask.task).toBe(2)
    expect(AUTONOMY_VECTORS.ask.workforce).toBe(2)
    expect(AUTONOMY_VECTORS.ask['external-send']).toBe(2)
    expect(AUTONOMY_VECTORS.ask['merge-deploy']).toBe(2)

    // auto auto-approves routine workspace/task/messaging while keeping external/merge/spend/workforce at L2.
    expect(AUTONOMY_VECTORS.auto['write-domain']).toBe(4)
    expect(AUTONOMY_VECTORS.auto.task).toBe(4)
    expect(AUTONOMY_VECTORS.auto['message-agent']).toBe(4)
    expect(AUTONOMY_VECTORS.auto['message-human']).toBe(4)
    expect(AUTONOMY_VECTORS.auto.workforce).toBe(2)
    expect(AUTONOMY_VECTORS.auto['external-send']).toBe(2)
    expect(AUTONOMY_VECTORS.auto['merge-deploy']).toBe(2)

    // full elevates external-send, merge-deploy, and workforce to L4 (spend stays capped at L2).
    expect(AUTONOMY_VECTORS.full['external-send']).toBe(4)
    expect(AUTONOMY_VECTORS.full['merge-deploy']).toBe(4)
    expect(AUTONOMY_VECTORS.full.workforce).toBe(4)
    expect(AUTONOMY_VECTORS.full.spend).toBe(2)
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
