import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/cantilune-experimental-evidence'
import * as verifyPlugin from '@moonweaveai/cantilune-experimental-verify'
import { afterEach, describe, expect, it } from 'vitest'
import * as evolvePlugin from '../src/index.ts'
import {
  Config,
  EVOLVE_STABILITY_VERIFIER_KIND,
  EvolveError,
  resolveSettings,
  type EvaluatorSpec,
  type ProcessRequest,
  type ProcessResult,
} from '../src/index.ts'
import {
  bootEvolve,
  evidenceContext,
  okProcess,
  rejectedCode,
  type BootedEvolve,
  type FakeFiles,
} from './support/harness.ts'

let booted: BootedEvolve | undefined
let rawContext: Context | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
  await rawContext?.fiber.dispose()
  rawContext = undefined
})

/**
 * Toy algorithm benchmark harness executing inside the simulated environment:
 * parses the candidate implementation of `countPairs(arr, target)` from `solver.js`,
 * runs property tests, runs a brute-force differential oracle, and produces deterministic
 * `perf stat -x,` instruction counts and cgroup `memory.peak` bytes matching its complexity.
 */
const SEED_SOLVER = [
  '// algo: quadratic-scan',
  'function countPairs(arr, target) {',
  '  let count = 0',
  '  for (let i = 0; i < arr.length; i++) {',
  '    for (let j = i + 1; j < arr.length; j++) {',
  '      if (arr[i] + arr[j] === target) count++',
  '    }',
  '  }',
  '  return count',
  '}',
  '',
].join('\n')

const LINEAR_DIFF = [
  '--- a/solver.js',
  '+++ b/solver.js',
  '@@ -1,10 +1,10 @@',
  '-// algo: quadratic-scan',
  '+// algo: hash-map-linear',
  ' function countPairs(arr, target) {',
  '   let count = 0',
  '-  for (let i = 0; i < arr.length; i++) {',
  '-    for (let j = i + 1; j < arr.length; j++) {',
  '-      if (arr[i] + arr[j] === target) count++',
  '-    }',
  '+  const seen = new Map()',
  '+  for (const x of arr) {',
  '+    count += seen.get(target - x) ?? 0',
  '+    seen.set(x, (seen.get(x) ?? 0) + 1)',
  '   }',
  '   return count',
  ' }',
].join('\n')

const SORTED_TWO_POINTER_DIFF = [
  '--- a/solver.js',
  '+++ b/solver.js',
  '@@ -1,10 +1,18 @@',
  '-// algo: quadratic-scan',
  '+// algo: sorted-low-mem',
  ' function countPairs(arr, target) {',
  '+  const sorted = [...arr].sort((a, b) => a - b)',
  '   let count = 0',
  '-  for (let i = 0; i < arr.length; i++) {',
  '-    for (let j = i + 1; j < arr.length; j++) {',
  '-      if (arr[i] + arr[j] === target) count++',
  '-    }',
  '+  let l = 0, r = sorted.length - 1',
  '+  while (l < r) {',
  '+    const s = sorted[l] + sorted[r]',
  '+    if (s === target) {',
  '+      if (sorted[l] === sorted[r]) { const n = r - l + 1; count += (n * (n - 1)) / 2; break }',
  '+      let lc = 1, rc = 1',
  '+      while (l + lc < r && sorted[l + lc] === sorted[l]) lc++',
  '+      while (r - rc > l && sorted[r - rc] === sorted[r]) rc++',
  '+      count += lc * rc; l += lc; r -= rc',
  '+    } else if (s < target) l++',
  '+    else r--',
  '   }',
  '   return count',
  ' }',
].join('\n')

const BROKEN_FAST_DIFF = [
  '--- a/solver.js',
  '+++ b/solver.js',
  '@@ -1,10 +1,4 @@',
  '-// algo: quadratic-scan',
  '+// algo: broken-constant',
  ' function countPairs(arr, target) {',
  '-  let count = 0',
  '-  for (let i = 0; i < arr.length; i++) {',
  '-    for (let j = i + 1; j < arr.length; j++) {',
  '-      if (arr[i] + arr[j] === target) count++',
  '-    }',
  '-  }',
  '-  return count',
  '+  return 0',
  ' }',
].join('\n')

function bruteForceOracle(arr: readonly number[], target: number): number {
  let count = 0
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      if (arr[i]! + arr[j]! === target) count += 1
    }
  }
  return count
}

function compileToySolver(source: string): (arr: number[], target: number) => number {
  return (arr, target) => {
    const result: unknown = runInNewContext(
      `${source}\ncountPairs(inputArr, inputTarget)`,
      { inputArr: [...arr], inputTarget: target },
    )
    if (typeof result !== 'number') throw new Error('solver did not return a number')
    return result
  }
}

function installToyEnvironmentHandler(
  files: FakeFiles,
  options: {
    readonly jitterOnTag?: string
  } = {},
): (request: ProcessRequest) => ProcessResult {
  const oracleInputs: readonly { readonly arr: readonly number[]; readonly target: number }[] = [
    { arr: [], target: 5 },
    { arr: [3], target: 6 },
    { arr: [1, 2, 3, 4, 5], target: 6 },
    { arr: [2, 2, 2, 2], target: 4 },
    { arr: [-3, 1, 4, -1, 5, -2, 6], target: 3 },
  ]
  let repCounter = 0

  return (request) => {
    const source = files.files.get('solver.js')
    if (source === undefined) return okProcess('', 'missing solver.js', { exitCode: 1 })
    const cmdStr = request.argv.join(' ')

    if (cmdStr.includes('property-tests')) {
      const solver = compileToySolver(source)
      // Property: empty array has 0 pairs; reversing array preserves pair count; negated values with negated target match.
      const sample = [1, 3, 2, 4, 2]
      if (solver([], 10) !== 0) return okProcess('', 'empty-array property failed', { exitCode: 1 })
      const forward = solver([...sample], 5)
      const reversed = solver([...sample].reverse(), 5)
      const negated = solver(sample.map(x => -x), -5)
      if (forward !== reversed || forward !== negated) {
        return okProcess('', 'symmetry property failed', { exitCode: 1 })
      }
      return okProcess('property tests passed')
    }

    if (cmdStr.includes('diff-oracle')) {
      const solver = compileToySolver(source)
      for (const testCase of oracleInputs) {
        const expected = bruteForceOracle(testCase.arr, testCase.target)
        const actual = solver([...testCase.arr], testCase.target)
        if (actual !== expected) {
          return okProcess('', `oracle mismatch for target=${testCase.target}: expected ${expected}, got ${actual}`, { exitCode: 1 })
        }
      }
      return okProcess('differential oracle passed')
    }

    if (cmdStr.includes('perf stat')) {
      repCounter += 1
      let instructions = 9_500_000
      let peakRssBytes = 6_000_000
      if (source.includes('hash-map-linear')) {
        instructions = 1_200_000
        peakRssBytes = 7_500_000
      } else if (source.includes('sorted-low-mem')) {
        instructions = 2_400_000
        peakRssBytes = 3_600_000
      } else if (source.includes('broken-constant')) {
        instructions = 100_000
        peakRssBytes = 1_500_000
      }
      if (options.jitterOnTag !== undefined && source.includes(options.jitterOnTag)) {
        instructions = repCounter % 2 === 0 ? Math.round(instructions * 1.45) : instructions
      }
      files.files.set('/sys/fs/cgroup/memory.peak', `${peakRssBytes}\n`)
      return okProcess('', `${instructions},,instructions:u,${instructions},100.00,,\n`)
    }

    return okProcess('', `unexpected command: ${cmdStr}`, { exitCode: 1 })
  }
}

const TOY_EVALUATOR: EvaluatorSpec = {
  propertyTestCommand: ['node', 'property-tests.mjs'],
  differentialOracleCommand: ['node', 'diff-oracle.mjs'],
  benchmarkCommand: ['node', 'bench.mjs'],
}

describe('ctx.evolve end-to-end evolution loop', () => {
  it('improves a seeded toy benchmark within budget and records lineage claims in evidence and verifiers', async () => {
    booted = await bootEvolve({
      config: {
        maxGenerations: 2,
        maxEvaluations: 10,
        proposalsPerGeneration: 1,
        measure: { repetitions: 3 },
      },
      files: { 'solver.js': SEED_SOLVER },
      withVerifiers: true,
    })

    booted.process.onRun(installToyEnvironmentHandler(booted.files))
    booted.proposer
      .next({
        patch: LINEAR_DIFF,
        patchKind: 'unified-diff',
        rationale: 'Replace quadratic nested loop with O(n) hash map lookup',
        costUsd: 0.15,
        strategyTag: 'hash-map',
      })
      .next({
        patch: LINEAR_DIFF.replace('hash-map-linear', 'hash-map-linear-v2'),
        patchKind: 'full',
        rationale: 'Keep linear map variant',
        costUsd: 0.1,
      })

    // Generation 2 receives parent=linear, so supply a full replacement matching linear
    booted.proposer.next({ patch: SEED_SOLVER, patchKind: 'full', rationale: 'unused', costUsd: 0.05 })

    const result = await booted.evolve.run({
      objective: 'Minimize instructions for countPairs while preserving exact outputs',
      cwd: '/workspace',
      targetPath: 'solver.js',
      evaluator: TOY_EVALUATOR,
      evidence: evidenceContext(),
      budget: { maxGenerations: 1, maxEvaluations: 3, maxCostUsd: 1.0 },
    })

    expect(result.improved).toBe(true)
    expect(result.stopReason).toBe('budget-generations')
    expect(result.best.id).not.toBe(result.seed.id)
    expect(result.best.score).toBeGreaterThan(2.5)
    expect(result.best.measurement?.instructions?.median).toBe(1_200_000)
    expect(result.seed.measurement?.instructions?.median).toBe(9_500_000)
    expect(result.lineage.map(node => node.id)).toEqual([result.seed.id, result.best.id])
    expect(result.usage.evaluationsUsed).toBe(2)
    expect(result.usage.costUsd).toBeCloseTo(0.15, 6)

    // Best candidate source was persisted back into the environment workspace, along with population JSON.
    expect(booted.files.files.get('solver.js')).toContain('hash-map-linear')
    const snapshot = await booted.evolve.loadPopulation('/workspace')
    expect(snapshot?.candidates).toHaveLength(2)

    // Lineage and improvement verdict claims were recorded in ctx.evidence with complete run tuples.
    expect(result.verdictClaimId).not.toBeNull()
    const verdictClaim = booted.ctx.evidence.getClaim(result.verdictClaimId!)
    expect(verdictClaim?.kind).toBe('result')
    expect(verdictClaim?.status).toBe('supported')
    expect(verdictClaim?.text).toContain(result.seed.id)
    expect(verdictClaim?.text).toContain(result.best.id)
    expect(booted.ctx.evidence.linksOf(result.verdictClaimId!)).toHaveLength(2)

    // ctx.verifiers also recorded stability verification claims.
    const stabilityClaims = booted.ctx.evidence.listClaims().filter(claim => claim.verifier === EVOLVE_STABILITY_VERIFIER_KIND)
    expect(stabilityClaims.length).toBeGreaterThanOrEqual(2)
  })

  it('rejects a much faster candidate when the brute-force differential oracle fails', async () => {
    booted = await bootEvolve({
      config: {
        maxGenerations: 1,
        maxEvaluations: 5,
        proposalsPerGeneration: 1,
        measure: { repetitions: 2 },
      },
      files: { 'solver.js': SEED_SOLVER },
    })

    booted.process.onRun(installToyEnvironmentHandler(booted.files))
    booted.proposer.next({
      patch: BROKEN_FAST_DIFF,
      patchKind: 'unified-diff',
      rationale: 'Return constant zero in O(1) instructions',
      costUsd: 0.05,
    })

    const result = await booted.evolve.run({
      objective: 'Optimize countPairs',
      cwd: '/workspace',
      targetPath: 'solver.js',
      evaluator: TOY_EVALUATOR,
      evidence: evidenceContext(),
    })

    expect(result.improved).toBe(false)
    expect(result.best.id).toBe(result.seed.id)
    // Workspace must be restored to the valid seed, never left with broken-constant.
    expect(booted.files.files.get('solver.js')).toBe(SEED_SOLVER)

    const snapshot = await booted.evolve.loadPopulation('/workspace')
    const rejected = snapshot?.candidates.find(candidate => candidate.parentId === result.seed.id)
    expect(rejected?.status).toBe('rejected-correctness')
    expect(rejected?.measurement?.correctness.failureStage).toBe('differential-oracle')
    expect(rejected?.score).toBeNull()

    const rejectedClaim = rejected?.evidenceClaimId ? booted.ctx.evidence.getClaim(rejected.evidenceClaimId) : undefined
    expect(rejectedClaim?.status).toBe('contradicted')
    expect(rejectedClaim?.verifier).toBe('evolve-correctness')
  })

  it('rejects a candidate whose repeated perf measurements exceed stability tolerance', async () => {
    booted = await bootEvolve({
      config: {
        maxGenerations: 1,
        maxEvaluations: 5,
        proposalsPerGeneration: 1,
        measure: { repetitions: 3, instructionToleranceRatio: 0.02 },
      },
      files: { 'solver.js': SEED_SOLVER },
    })

    booted.process.onRun(installToyEnvironmentHandler(booted.files, { jitterOnTag: 'hash-map-linear' }))
    booted.proposer.next({
      patch: LINEAR_DIFF,
      patchKind: 'unified-diff',
      rationale: 'Hash map variant with noisy measurements',
      costUsd: 0.05,
    })

    const result = await booted.evolve.run({
      objective: 'Optimize countPairs stably',
      cwd: '/workspace',
      targetPath: 'solver.js',
      evaluator: TOY_EVALUATOR,
      evidence: evidenceContext(),
    })

    expect(result.improved).toBe(false)
    expect(result.best.id).toBe(result.seed.id)
    const snapshot = await booted.evolve.loadPopulation('/workspace')
    const rejected = snapshot?.candidates.find(candidate => candidate.parentId === result.seed.id)
    expect(rejected?.status).toBe('rejected-unstable')
    expect(rejected?.measurement?.stable).toBe(false)
    const claim = rejected?.evidenceClaimId ? booted.ctx.evidence.getClaim(rejected.evidenceClaimId) : undefined
    expect(claim?.status).toBe('unverified')
  })

  it('retains distinct behavioral niches in MAP-Elites diversity selection', async () => {
    booted = await bootEvolve({
      config: {
        maxGenerations: 1,
        maxEvaluations: 10,
        proposalsPerGeneration: 2,
        islandCount: 2,
        elitesPerNiche: 1,
        measure: { repetitions: 2 },
      },
      files: { 'solver.js': SEED_SOLVER },
    })

    booted.process.onRun(installToyEnvironmentHandler(booted.files))
    booted.proposer
      .next({
        patch: LINEAR_DIFF,
        patchKind: 'unified-diff',
        rationale: 'Hash map (fewer instructions, higher RSS)',
        strategyTag: 'hash-map',
      })
      .next({
        patch: SORTED_TWO_POINTER_DIFF,
        patchKind: 'unified-diff',
        rationale: 'Sorted two-pointer (lower RSS, moderate instructions)',
        strategyTag: 'two-pointer',
      })

    const result = await booted.evolve.run({
      objective: 'Explore distinct speed/memory tradeoffs',
      cwd: '/workspace',
      targetPath: 'solver.js',
      evaluator: TOY_EVALUATOR,
      evidence: evidenceContext(),
    })

    expect(result.improved).toBe(true)
    const nicheKeys = new Set(result.elites.map(elite => elite.nicheKey))
    // Seed + hash-map niche + two-pointer low-memory niche are all retained distinctly.
    expect(nicheKeys.size).toBe(3)
    const hashMapElite = result.elites.find(elite => elite.nicheKey.includes('hash-map'))
    const twoPointerElite = result.elites.find(elite => elite.nicheKey.includes('two-pointer'))
    expect(hashMapElite?.measurement?.instructions?.median).toBe(1_200_000)
    expect(twoPointerElite?.measurement?.peakRssBytes?.median).toBe(3_600_000)
    expect(result.best.nicheKey).toContain('two-pointer')
  })

  it('enforces maxEvaluations and maxCostUsd hard budgets cleanly and rejects over-cap overrides', async () => {
    booted = await bootEvolve({
      config: {
        maxGenerations: 5,
        maxEvaluations: 10,
        maxCostUsd: 1.0,
        proposalsPerGeneration: 3,
        measure: { repetitions: 2 },
      },
      files: { 'solver.js': SEED_SOLVER },
    })
    booted.process.onRun(installToyEnvironmentHandler(booted.files))

    // Budget override exceeding config cap must fail loud.
    expect(
      await rejectedCode(
        booted.evolve.run({
          objective: 'Exceed cap',
          cwd: '/workspace',
          targetPath: 'solver.js',
          evaluator: TOY_EVALUATOR,
          evidence: evidenceContext(),
          budget: { maxCostUsd: 5.0 },
        }),
      ),
    ).toBe('EVOLVE_OPTIONS_INVALID')

    // Stop cleanly on maxEvaluations = 2 (1 seed + 1 candidate).
    booted.proposer.next({ patch: LINEAR_DIFF, patchKind: 'unified-diff', rationale: 'linear', costUsd: 0.1 })
    const evalStop = await booted.evolve.run({
      objective: 'Test evaluation cap',
      cwd: '/workspace',
      targetPath: 'solver.js',
      evaluator: TOY_EVALUATOR,
      evidence: evidenceContext(),
      seedContent: SEED_SOLVER,
      budget: { maxEvaluations: 2, maxGenerations: 5 },
    })
    expect(evalStop.stopReason).toBe('budget-evaluations')
    expect(evalStop.usage.evaluationsUsed).toBe(2)

    // Stop cleanly on maxCostUsd before spending past the cap.
    booted.proposer
      .next({ patch: LINEAR_DIFF, patchKind: 'unified-diff', rationale: 'first', costUsd: 0.3 })
      .next({ patch: SORTED_TWO_POINTER_DIFF, patchKind: 'unified-diff', rationale: 'too expensive', costUsd: 0.5 })
    const costStop = await booted.evolve.run({
      objective: 'Test cost cap',
      cwd: '/workspace',
      targetPath: 'solver.js',
      evaluator: TOY_EVALUATOR,
      evidence: evidenceContext(),
      seedContent: SEED_SOLVER,
      budget: { maxCostUsd: 0.4, maxEvaluations: 10, maxGenerations: 5 },
    })
    expect(costStop.stopReason).toBe('budget-cost')
    expect(costStop.usage.evaluationsUsed).toBe(2)
  })

  it('cleans up workspace on abort and refuses calls after context disposal', async () => {
    booted = await bootEvolve({
      config: {
        maxGenerations: 3,
        maxEvaluations: 10,
        proposalsPerGeneration: 1,
        measure: { repetitions: 2 },
      },
      files: { 'solver.js': SEED_SOLVER },
      withVerifiers: true,
    })

    const abortController = new AbortController()
    booted.process.onRun(installToyEnvironmentHandler(booted.files))
    booted.proposer
      .next({ patch: LINEAR_DIFF, patchKind: 'unified-diff', rationale: 'good improvement' })
      .next(async (req) => {
        // Abort right after generation 1 succeeded and generation 2 begins.
        abortController.abort()
        if (req.signal.aborted) throw new EvolveError('evolution was aborted', 'EVOLVE_ABORTED')
        return { patch: BROKEN_FAST_DIFF, patchKind: 'unified-diff', rationale: 'unreachable' }
      })

    expect(
      await rejectedCode(
        booted.evolve.run({
          objective: 'Test abort recovery',
          cwd: '/workspace',
          targetPath: 'solver.js',
          evaluator: TOY_EVALUATOR,
          evidence: evidenceContext(),
          signal: abortController.signal,
        }),
      ),
    ).toBe('EVOLVE_ABORTED')

    // Best accepted candidate from generation 1 was restored cleanly into the workspace.
    expect(booted.files.files.get('solver.js')).toContain('hash-map-linear')

    // Disposing the Cordis context withdraws ctx.evolve, unregisters the verifier, and closes the service.
    const evolveRef = booted.evolve
    const verifiersRef = booted.ctx.verifiers
    expect(verifiersRef.kinds()).toContain(EVOLVE_STABILITY_VERIFIER_KIND)
    await booted.dispose()
    booted = undefined
    expect(verifiersRef.kinds()).not.toContain(EVOLVE_STABILITY_VERIFIER_KIND)
    expect(
      await rejectedCode(evolveRef.measure(TOY_EVALUATOR, { cwd: '/workspace' })),
    ).toBe('EVOLVE_CLOSED')
  })
})

describe('evolve plugin configuration and service checks', () => {
  it('mounts from the module and fails when environment services are absent instead of falling back to host', async () => {
    rawContext = new Context()
    await mountMemoryStorageDomain(rawContext)
    await rawContext.plugin(evidencePlugin, evidencePlugin.Config({}))
    await rawContext.plugin(evolvePlugin, Config({}))

    expect(evolvePlugin.name).toBe('evolve')
    expect(evolvePlugin.inject).toEqual(['evidence'])
    expect(
      await rejectedCode(rawContext.evolve.measure(TOY_EVALUATOR, { cwd: '/workspace' })),
    ).toBe('EVOLVE_SERVICE_UNAVAILABLE')
    expect(
      await rejectedCode(rawContext.evolve.loadPopulation('/workspace')),
    ).toBe('EVOLVE_SERVICE_UNAVAILABLE')
  })

  it('refuses unknown top-level and measure config keys before mounting ctx.evolve', async () => {
    rawContext = new Context()
    await mountMemoryStorageDomain(rawContext)
    await rawContext.plugin(evidencePlugin, evidencePlugin.Config({}))

    await expect(
      rawContext.plugin(evolvePlugin, Object.assign(Config({}), { unexpectedFlag: true })),
    ).rejects.toThrow(/unknown config key "unexpectedFlag"/)
    expect(rawContext.get('evolve')).toBeUndefined()

    const badMeasure = Config({})
    Object.assign(badMeasure.measure, { bogusMetric: 1 })
    await expect(rawContext.plugin(evolvePlugin, badMeasure)).rejects.toThrow(/unknown config key "measure\.bogusMetric"/)
    expect(rawContext.get('evolve')).toBeUndefined()
  })

  it('refuses half-set proposer routes, invalid paths, and wall-clock-only weight settings', async () => {
    rawContext = new Context()
    await mountMemoryStorageDomain(rawContext)
    await rawContext.plugin(evidencePlugin, evidencePlugin.Config({}))
    await rawContext.plugin(verifyPlugin.createVerifyPlugin({}), verifyPlugin.Config({}))

    await expect(
      rawContext.plugin(evolvePlugin, Config({ proposerProvider: 'openai' })),
    ).rejects.toThrow(/proposerProvider and proposerModel must be set together/)

    await expect(
      rawContext.plugin(evolvePlugin, Config({ populationPath: '../escape.json' })),
    ).rejects.toThrow(/must not contain "\.\."/)

    const base: evolvePlugin.SettingsInput = Config({})
    expect(() =>
      resolveSettings({ ...base, measure: { ...base.measure, instructionWeight: 0, wallClockWeight: 1 } }),
    ).toThrow(/instructionWeight must be > 0/)
    expect(() =>
      resolveSettings({ ...base, measure: { ...base.measure, repetitions: 1 } }),
    ).toThrow(/repetitions must be an integer >= 2/)
    expect(() => Config({ maxGenerations: 0 })).toThrow()
    expect(() => Config({ measure: { perfCommand: [] } })).toThrow()
  })
})
