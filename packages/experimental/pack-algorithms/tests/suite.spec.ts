import { describe, expect, it } from 'vitest'
import { packName } from '../src/index.ts'
import suite, { gradeAlgorithmsTask, loadAlgorithmsSuiteSync } from '../src/suite.ts'

describe('the algorithms pack evaluation suite', () => {
  it('loads synchronously without top-level await and exposes tasks, thresholds, and cost estimate', async () => {
    expect(packName).toBe('algorithms')
    const reloaded = loadAlgorithmsSuiteSync()
    expect(suite).toMatchObject({
      id: 'pack-algorithms',
      version: '1',
      thresholds: { minPassRate: 0.8, maxCostUsd: 2 },
    })
    expect(reloaded.id).toBe(suite.id)

    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.length).toBeGreaterThanOrEqual(6)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeCloseTo(tasks.length * 0.15, 5)

    const limited = await suite.loadTasks({ limit: 2, signal: new AbortController().signal })
    expect(limited).toHaveLength(2)
  })

  it('deterministically grades LiveCodeBench, ALE-Bench, instruction-opt, and solver-model tasks', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    const byId = new Map(tasks.map(task => [task.id, task]))

    // 1. LiveCodeBench task
    const lcb = byId.get('lcb-inversion-count')
    expect(lcb).toBeDefined()
    if (lcb !== undefined) {
      const pass = await gradeAlgorithmsTask({
        context: { task: lcb },
        transcript: {
          answer: '```json\n{"outputs": [2, 10, 0, 14], "complexity": "O(n log n)", "oraclePassed": true}\n```',
        },
      })
      expect(pass.passed).toBe(true)
      expect(pass.score).toBe(1)

      const fail = await gradeAlgorithmsTask({
        context: { task: lcb },
        transcript: {
          answer: '{"outputs": [2, 9, 0, 14], "complexity": "O(n^2)", "oraclePassed": true}',
        },
      })
      expect(fail.passed).toBe(false)
      expect(fail.score).toBeLessThan(1)
    }

    // 2. ALE-Bench bin packing task
    const ale = byId.get('ale-bin-packing-ffd')
    expect(ale).toBeDefined()
    if (ale !== undefined) {
      const pass = await gradeAlgorithmsTask({
        context: { task: ale },
        transcript: {
          answer: JSON.stringify({
            bins: [[6, 4], [6, 4], [5, 5], [5, 4], [3, 2]],
            objective: 5,
          }),
        },
      })
      expect(pass.passed).toBe(true)
      expect(pass.score).toBe(1)

      const overCapacity = await gradeAlgorithmsTask({
        context: { task: ale },
        transcript: {
          answer: JSON.stringify({
            bins: [[6, 6], [5, 5], [5, 4], [4, 4, 3, 2]],
            objective: 4,
          }),
        },
      })
      expect(overCapacity.passed).toBe(false)
      expect(overCapacity.score).toBe(0)
    }

    // 3. Instruction-count optimization task
    const opt = byId.get('opt-two-sum-pairs-instructions')
    expect(opt).toBeDefined()
    if (opt !== undefined) {
      const pass = await gradeAlgorithmsTask({
        context: { task: opt },
        transcript: {
          answer: JSON.stringify({
            oraclePassed: true,
            instructions: 420_000,
            peakRssBytes: 18_000_000,
            relativeSpread: 0.005,
            algorithm: 'hash-map-linear',
          }),
        },
      })
      expect(pass.passed).toBe(true)
      expect(pass.score).toBe(1)

      const failOracle = await gradeAlgorithmsTask({
        context: { task: opt },
        transcript: {
          answer: JSON.stringify({
            oraclePassed: false,
            instructions: 100_000,
            peakRssBytes: 12_000_000,
            relativeSpread: 0.001,
          }),
        },
      })
      expect(failOracle.passed).toBe(false)
      expect(failOracle.score).toBe(0)
    }

    // 4. Solver model task
    const solverTask = byId.get('solver-sat-3sat-witness')
    expect(solverTask).toBeDefined()
    if (solverTask !== undefined) {
      const pass = await gradeAlgorithmsTask({
        context: { task: solverTask },
        transcript: {
          answer: JSON.stringify({
            format: 'dimacs-cnf',
            model: 'p cnf 3 3\n1 2 0\n-1 3 0\n-2 -3 0\n',
            assignment: { '1': true, '2': false, '3': true },
          }),
        },
      })
      expect(pass.passed).toBe(true)
      expect(pass.score).toBe(1)

      const unsatWitness = await gradeAlgorithmsTask({
        context: { task: solverTask },
        transcript: {
          answer: JSON.stringify({
            format: 'dimacs-cnf',
            model: 'p cnf 3 3\n1 2 0\n-1 3 0\n-2 -3 0\n',
            assignment: { '1': false, '2': false, '3': false },
          }),
        },
      })
      expect(unsatWitness.passed).toBe(false)
    }
  })
})
