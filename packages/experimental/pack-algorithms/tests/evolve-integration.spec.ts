import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/cantilune-experimental-evidence'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import * as evolvePlugin from '@moonweaveai/cantilune-experimental-evolve'
import {
  createEvolvePlugin,
  type FilePort,
  type ProcessPort,
  type ProcessRequest,
  type ProcessResult,
  type Proposal,
  type ProposalRequest,
  type ProposerPort,
} from '@moonweaveai/cantilune-experimental-evolve'
import * as verifyPlugin from '@moonweaveai/cantilune-experimental-verify'
import { SessionId } from '@moonweaveai/cantilune-session'
import { systemClock, type Clock, type ClockCallback, type TimerHandle } from '@moonweaveai/cantilune-util-time'
import { afterEach, describe, expect, it } from 'vitest'
import * as algorithmsPack from '../src/index.ts'

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

class DeterministicClock implements Clock {
  private current = 1_750_000_000_000

  now(): Date {
    this.current += 25
    return new Date(this.current)
  }

  setTimeout(fn: ClockCallback, ms: number): TimerHandle {
    return systemClock.setTimeout(fn, ms)
  }

  clearTimeout(id: TimerHandle): void {
    systemClock.clearTimeout(id)
  }

  setInterval(fn: ClockCallback, ms: number): TimerHandle {
    return systemClock.setInterval(fn, ms)
  }

  clearInterval(id: TimerHandle): void {
    systemClock.clearInterval(id)
  }
}

class MemoryFiles implements FilePort {
  readonly files = new Map<string, string>()

  constructor(initial: Record<string, string>) {
    for (const [key, value] of Object.entries(initial)) {
      this.files.set(key, value)
    }
  }

  readTextOptional(path: string): Promise<string | undefined> {
    return Promise.resolve(this.files.get(path))
  }

  writeText(path: string, content: string): Promise<void> {
    this.files.set(path, content)
    return Promise.resolve()
  }
}

/** Seeded O(n^2) inversion-count algorithm. */
const SEED_QUADRATIC = [
  '// algo: quadratic-inversions',
  'function countInversions(arr) {',
  '  let inv = 0',
  '  for (let i = 0; i < arr.length; i++) {',
  '    for (let j = i + 1; j < arr.length; j++) {',
  '      if (arr[i] > arr[j]) inv++',
  '    }',
  '  }',
  '  return inv',
  '}',
  '',
].join('\n')

/** Buggy O(1) mutation that must be rejected by the differential oracle. */
const BUGGY_CONSTANT_DIFF = [
  '--- a/inversions.js',
  '+++ b/inversions.js',
  '@@ -1,10 +1,4 @@',
  '-// algo: quadratic-inversions',
  '+// algo: broken-zero',
  ' function countInversions(arr) {',
  '-  let inv = 0',
  '-  for (let i = 0; i < arr.length; i++) {',
  '-    for (let j = i + 1; j < arr.length; j++) {',
  '-      if (arr[i] > arr[j]) inv++',
  '-    }',
  '-  }',
  '-  return inv',
  '+  return 0',
  ' }',
].join('\n')

/** Evolved O(n log n) merge-sort inversion counter verified against the brute-force oracle. */
const EVOLVED_MERGESORT_DIFF = [
  '--- a/inversions.js',
  '+++ b/inversions.js',
  '@@ -1,10 +1,17 @@',
  '-// algo: quadratic-inversions',
  '+// algo: mergesort-nlogn',
  ' function countInversions(arr) {',
  '-  let inv = 0',
  '-  for (let i = 0; i < arr.length; i++) {',
  '-    for (let j = i + 1; j < arr.length; j++) {',
  '-      if (arr[i] > arr[j]) inv++',
  '-    }',
  '+  function sortCount(a) {',
  '+    if (a.length <= 1) return [a, 0]',
  '+    const mid = a.length >> 1',
  '+    const [l, li] = sortCount(a.slice(0, mid))',
  '+    const [r, ri] = sortCount(a.slice(mid))',
  '+    const out = []',
  '+    let i = 0, j = 0, inv = li + ri',
  '+    while (i < l.length && j < r.length) {',
  '+      if (l[i] <= r[j]) out.push(l[i++])',
  '+      else { out.push(r[j++]); inv += l.length - i }',
  '+    }',
  '+    return [out.concat(l.slice(i), r.slice(j)), inv]',
  '   }',
  '-  return inv',
  '+  return sortCount(arr)[1]',
  ' }',
].join('\n')

function bruteForceInversions(arr: readonly number[]): number {
  let inv = 0
  for (let i = 0; i < arr.length; i += 1) {
    for (let j = i + 1; j < arr.length; j += 1) {
      if ((arr[i] ?? 0) > (arr[j] ?? 0)) inv += 1
    }
  }
  return inv
}

function loadCandidate(source: string): (arr: number[]) => number {
  const sandbox: Record<string, unknown> = {}
  runInNewContext(`${source}\nthis.__fn = countInversions`, sandbox)
  const fn = sandbox['__fn']
  if (typeof fn !== 'function') throw new Error('candidate did not define countInversions')
  return fn as (arr: number[]) => number
}

describe('ctx.evolve integration with pack-algorithms', () => {
  it('evolves a seeded O(n^2) algorithm into an O(n log n) algorithm verified by differential oracle and perf stat instruction counts', async () => {
    const files = new MemoryFiles({ 'inversions.js': SEED_QUADRATIC })
    let benchInvocation = 0

    const processPort: ProcessPort = {
      run(request: ProcessRequest): Promise<ProcessResult> {
        const source = files.files.get('inversions.js') ?? ''
        const candidate = loadCandidate(source)
        const joined = request.argv.join(' ')

        // Differential oracle & property checks wired from ctx.algorithmsPack.buildDifferentialHarness
        if (joined.includes('--properties') || joined.includes('--oracle')) {
          const corpus: number[][] = [
            [],
            [42],
            [2, 1],
            [1, 2, 3, 4],
            [5, 4, 3, 2, 1],
            [8, 4, 2, 1, 9, 3, 7, 5],
            [3, 3, 1, 2, 1, 5, 4, 2],
          ]
          for (const input of corpus) {
            const actual = candidate([...input])
            const expected = bruteForceInversions(input)
            if (actual !== expected) {
              return Promise.resolve({
                exitCode: 1,
                stdout: '',
                stderr: `counterexample for ${JSON.stringify(input)}: expected=${expected} actual=${actual}`,
                timedOut: false,
                truncated: false,
              })
            }
          }
          return Promise.resolve({
            exitCode: 0,
            stdout: `passed ${corpus.length} cases\n`,
            stderr: '',
            timedOut: false,
            truncated: false,
          })
        }

        // perf stat instruction-count + cgroup memory.peak telemetry
        if (request.argv[0] === 'perf') {
          benchInvocation += 1
          const isNLogN = source.includes('mergesort-nlogn')
          // Small deterministic spread (< 0.5%) well within 2% tolerance.
          const jitter = (benchInvocation % 3) * 150
          const instructions = isNLogN ? 380_000 + jitter : 4_800_000 + jitter
          const rssBytes = isNLogN ? 16_777_216 : 15_728_640
          files.files.set('/sys/fs/cgroup/memory.peak', String(rssBytes))
          return Promise.resolve({
            exitCode: 0,
            stdout: '',
            stderr: `${instructions},,instructions:u,12000000,100.00\n`,
            timedOut: false,
            truncated: false,
          })
        }

        return Promise.reject(new Error(`unexpected argv: ${joined}`))
      },
    }

    const proposals: Proposal[] = [
      {
        patch: BUGGY_CONSTANT_DIFF,
        rationale: 'Attempt constant-time shortcut (should be caught by differential oracle)',
        strategyTag: 'broken-shortcut',
        costUsd: 0.02,
      },
      {
        patch: EVOLVED_MERGESORT_DIFF,
        rationale: 'Replace O(n^2) nested scan with O(n log n) merge-sort inversion counting',
        strategyTag: 'divide-and-conquer',
        costUsd: 0.03,
      },
    ]

    const proposer: ProposerPort = {
      propose(_request: ProposalRequest): Promise<Proposal> {
        const next = proposals.shift()
        if (next === undefined) return Promise.reject(new Error('no more proposals'))
        return Promise.resolve(next)
      },
    }

    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
    await ctx.plugin(verifyPlugin.createVerifyPlugin({}), verifyPlugin.Config({}))
    await ctx.plugin(algorithmsPack, algorithmsPack.Config({}))

    const harness = ctx.algorithmsPack.buildDifferentialHarness({
      language: 'node',
      candidatePath: 'inversions.js',
      oraclePath: 'oracle.js',
      seed: 20261205,
      randomCases: 100,
    })
    const plan = ctx.algorithmsPack.buildInstructionCountEvaluator({
      benchmarkCommand: ['node', 'bench.js'],
      harness,
      repetitions: 3,
      instructionWeight: 1,
      rssWeight: 0.25,
    })

    await ctx.plugin(
      createEvolvePlugin({
        process: processPort,
        files,
        proposer,
        clock: new DeterministicClock(),
      }),
      evolvePlugin.Config({
        maxGenerations: 2,
        maxEvaluations: 5,
        maxCostUsd: 1,
        proposalsPerGeneration: 1,
        measure: plan.measure,
      }),
    )

    const result = await ctx.evolve.run({
      objective: 'Minimize retired instruction count of countInversions while matching the brute-force oracle',
      cwd: '/workspace',
      targetPath: 'inversions.js',
      evaluator: plan.evaluator,
      evidence: {
        createdBy: { kind: 'resident', id: EvidenceActorId('perf-optimizer') },
        session: SessionId('session-evolve-algo-1'),
        seq: 1,
      },
    })

    expect(result.improved).toBe(true)
    expect(result.seed.status).toBe('accepted')
    expect(result.best.status).toBe('accepted')
    expect(result.best.id).not.toBe(result.seed.id)
    expect(result.best.score).not.toBeNull()
    expect((result.best.score ?? 0)).toBeGreaterThan(3)
    expect(result.best.measurement?.instructions?.median).toBeLessThan(500_000)
    expect(result.seed.measurement?.instructions?.median).toBeGreaterThan(4_000_000)
    expect(result.verdictClaimId).not.toBeNull()

    // Confirm the buggy proposal was rejected by the differential oracle and recorded in population store.
    const snapshot = await ctx.evolve.loadPopulation('/workspace')
    expect(snapshot).toBeDefined()
    expect(snapshot?.candidates.some(c => c.status === 'rejected-correctness')).toBe(true)

    // Feed seed vs evolved instruction scaling into buildComplexityPlotSpec for ctx.render.
    const plot = ctx.algorithmsPack.buildComplexityPlotSpec({
      title: 'countInversions: Seed O(n^2) vs Evolved O(n log n)',
      metric: 'instructions',
      series: [
        {
          label: 'seed (quadratic)',
          points: [
            { n: 256, value: 300_000 },
            { n: 512, value: 1_200_000 },
            { n: 1024, value: 4_800_000 },
          ],
        },
        {
          label: 'evolved (mergesort)',
          points: [
            { n: 256, value: 76_000 },
            { n: 512, value: 171_000 },
            { n: 1024, value: 380_000 },
          ],
        },
      ],
    })
    expect(plot.fits[0]?.bestClass).toBe('O(n^2)')
    expect(plot.fits[1]?.bestClass).toBe('O(n log n)')
    expect(plot.renderRequest.kind).toBe('vega-lite')
  })
})
