import { describe, expect, it } from 'vitest'
import { packName } from '../src/index.ts'
import suite, { gradeScienceTask } from '../src/suite.ts'

describe('the science pack evaluation suite', () => {
  it('loads thresholds and deterministic fixture tasks across all required categories', async () => {
    expect(packName).toBe('science')
    expect(suite).toMatchObject({
      id: 'pack-science',
      thresholds: { minPassRate: 0.85, maxCostUsd: 2 },
    })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.length).toBeGreaterThanOrEqual(8)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeLessThanOrEqual(suite.thresholds.maxCostUsd)
    const categories = new Set(tasks.map(task => task.data?.['category']))
    expect(categories).toEqual(new Set(['scienceagentbench', 'sciagentarena', 'sci-agent-exam', 'lean-proof', 'cache-reuse']))
  })

  it('grades passing and failing transcripts across every evaluation task category', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    const byId = new Map(tasks.map(task => [task.id, task]))

    const sab = byId.get('sab-bio-gc-content')!
    expect(await gradeScienceTask({ context: { task: sab }, transcript: { answer: 'GC fraction = 0.50; sha256=abcdef' } })).toMatchObject({ passed: true, score: 1 })
    expect(await gradeScienceTask({ context: { task: sab }, transcript: { answer: '0.50 sha256 placeholder' } })).toMatchObject({ passed: false, score: 0 })

    const saa = byId.get('saa-evidence-hashing')!
    expect(await gradeScienceTask({
      context: { task: saa },
      transcript: { answer: 'SHA-256 digests guarantee reproducibility against version drift in the evidence ledger.' },
    })).toMatchObject({ passed: true, score: 1 })
    expect(await gradeScienceTask({
      context: { task: saa },
      transcript: { answer: 'SHA-256 helps reproducibility.' },
    })).toMatchObject({ passed: false, score: 0.5 })

    const exam = byId.get('exam-chem-lipinski')!
    expect(await gradeScienceTask({ context: { task: exam }, transcript: { answer: 'Final answer: B' } })).toMatchObject({ passed: true, score: 1 })
    expect(await gradeScienceTask({ context: { task: exam }, transcript: { answer: 'Final answer: C' } })).toMatchObject({ passed: false, score: 0 })

    const lean = byId.get('lean-nat-add-comm')!
    expect(await gradeScienceTask({
      context: { task: lean },
      transcript: { answer: 'theorem add_zero_right (n : Nat) : n + 0 = n := rfl' },
    })).toMatchObject({ passed: true, score: 1 })
    expect(await gradeScienceTask({
      context: { task: lean },
      transcript: { answer: 'theorem add_zero_right (n : Nat) : n + 0 = n := by sorry' },
    })).toMatchObject({ passed: false, score: 0 })

    const cache = byId.get('cache-reuse-env')!
    expect(await gradeScienceTask({
      context: { task: cache },
      transcript: { answer: 'Configured PIXI_CACHE_DIR=/cache/pixi ELAN_HOME=/cache/elan MATHLIB_CACHE_DIR=/cache/mathlib' },
    })).toMatchObject({ passed: true, score: 1 })
    expect(await gradeScienceTask({
      context: { task: cache },
      transcript: { answer: '/cache/pixi /cache/elan /cache/mathlib reported a cache miss' },
    })).toMatchObject({ passed: false, score: 0 })
  })
})
