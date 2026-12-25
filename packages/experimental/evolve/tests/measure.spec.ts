import { afterEach, describe, expect, it } from 'vitest'
import { SubprocessExecutableNotFoundError } from '@moonweaveai/orsus-subprocess'
import {
  checkStability,
  computeCompositeScore,
  parseCgroupMemoryPeak,
  parsePeakRssOutput,
  parsePerfStatOutput,
  processPortOver,
  summarizeMetric,
} from '../src/index.ts'
import { bootEvolve, okProcess, rejectedCode, type BootedEvolve } from './support/harness.ts'

let booted: BootedEvolve | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

describe('deterministic measurement parsers', () => {
  it('parses perf stat CSV (-x,) output with instruction counts and task-clock', () => {
    const csv = [
      '1482000,,instructions:u,1482000,100.00,1.42,insn per cycle',
      '1043000,,cycles:u,1482000,100.00,,',
      '2.15,msec,task-clock:u,2150000,100.00,0.999,CPUs utilized',
    ].join('\n')
    const parsed = parsePerfStatOutput(csv)
    expect(parsed.instructions).toBe(1_482_000)
    expect(parsed.wallClockMs).toBeCloseTo(2.15, 5)
  })

  it('parses human-readable perf stat output', () => {
    const output = [
      ' Performance counter stats for "./bench":',
      '         2,345,678      instructions:u            #    1.35  insn per cycle',
      '       0.004500000 seconds time elapsed',
    ].join('\n')
    const parsed = parsePerfStatOutput(output)
    expect(parsed.instructions).toBe(2_345_678)
    expect(parsed.wallClockMs).toBeCloseTo(4.5, 5)
  })

  it('refuses <not counted> and <not supported> instruction counts', () => {
    expect(() => parsePerfStatOutput('<not counted>,,instructions,0,100.00,,')).toThrow(/<not counted>/)
    expect(() => parsePerfStatOutput('   <not supported>      instructions:u')).toThrow(/<not supported>/)
  })

  it('parses cgroup v2 memory.peak and rejects malformed values', () => {
    expect(parseCgroupMemoryPeak('16777216\n')).toBe(16_777_216)
    expect(() => parseCgroupMemoryPeak('max\n')).toThrow(/positive integer/)
    expect(() => parseCgroupMemoryPeak('0')).toThrow(/positive integer/)
    expect(() => parseCgroupMemoryPeak('-100')).toThrow(/positive integer/)
  })

  it('parses peak RSS from cgroup output, GNU time -v, and BSD time -l', () => {
    expect(parsePeakRssOutput('cgroup.memory.peak: 8388608')).toEqual({ bytes: 8_388_608, source: 'cgroup-output' })
    expect(parsePeakRssOutput('Maximum resident set size (kbytes): 4096\n')).toEqual({ bytes: 4_194_304, source: 'time-v' })
    expect(parsePeakRssOutput('   12582912  maximum resident set size\n')).toEqual({ bytes: 12_582_912, source: 'time-l' })
    expect(parsePeakRssOutput('wall_clock_ms=12.4')).toBeUndefined()
  })
})

describe('repeated measurement stability and deterministic ranking', () => {
  it('marks repeated measurements of the same program stable within instruction and RSS tolerances', async () => {
    booted = await bootEvolve({
      config: {
        measure: {
          repetitions: 3,
          instructionToleranceRatio: 0.02,
          rssToleranceRatio: 0.05,
        },
      },
      files: {
        '/sys/fs/cgroup/memory.peak': '8388608\n',
      },
    })

    // Property test + differential oracle + 3 repeated perf stat runs within 0.5% spread.
    booted.process
      .next(okProcess('properties ok'))
      .next(okProcess('oracle ok'))
      .next(okProcess('', '1000000,,instructions,1000000,100.00,,\n'))
      .next(okProcess('', '1003000,,instructions,1003000,100.00,,\n'))
      .next(okProcess('', '1005000,,instructions,1005000,100.00,,\n'))

    const report = await booted.evolve.measure(
      {
        propertyTestCommand: ['node', 'props.mjs'],
        differentialOracleCommand: ['node', 'oracle.mjs'],
        benchmarkCommand: ['node', 'bench.mjs'],
      },
      { cwd: '/workspace' },
    )

    expect(report.correctness.passed).toBe(true)
    expect(report.stable).toBe(true)
    expect(report.stabilityFindings).toEqual([])
    expect(report.samples).toHaveLength(3)
    expect(report.instructions?.median).toBe(1_003_000)
    expect(report.instructions?.relativeSpread).toBeLessThanOrEqual(0.02)
    expect(report.peakRssBytes?.median).toBe(8_388_608)
    expect(report.samples.every(sample => sample.rssSource === 'cgroup-file')).toBe(true)
  })

  it('flags unstable instruction counts and peak RSS when repeated runs exceed tolerance', async () => {
    booted = await bootEvolve({
      config: {
        measure: {
          repetitions: 3,
          instructionToleranceRatio: 0.02,
          rssToleranceRatio: 0.05,
        },
      },
    })

    booted.process
      .next(okProcess('oracle ok'))
      .next(okProcess('', '1000000,,instructions,1000000,100.00,,\ncgroup.memory.peak: 4000000\n'))
      .next(okProcess('', '1200000,,instructions,1200000,100.00,,\ncgroup.memory.peak: 4800000\n'))
      .next(okProcess('', '1050000,,instructions,1050000,100.00,,\ncgroup.memory.peak: 4100000\n'))

    const report = await booted.evolve.measure(
      {
        differentialOracleCommand: ['node', 'oracle.mjs'],
        benchmarkCommand: ['node', 'bench.mjs'],
      },
      { cwd: '/workspace' },
    )

    expect(report.correctness.passed).toBe(true)
    expect(report.stable).toBe(false)
    expect(report.stabilityFindings.map(finding => finding.metric)).toEqual(['instructions', 'peakRssBytes'])
  })

  it('falls back to /usr/bin/time -v when cgroup memory.peak is absent in the environment', async () => {
    booted = await bootEvolve({
      config: {
        measure: {
          repetitions: 2,
          cgroupMemoryPeakPath: '/sys/fs/cgroup/memory.peak',
          timeCommand: ['/usr/bin/time', '-v'],
        },
      },
    })

    booted.process
      .next(okProcess('props ok'))
      .next(okProcess('', '500000,,instructions,500000,100.00,,\n'))
      .next(okProcess('', '\tMaximum resident set size (kbytes): 2048\n'))
      .next(okProcess('', '501000,,instructions,501000,100.00,,\n'))
      .next(okProcess('', '\tMaximum resident set size (kbytes): 2050\n'))

    const report = await booted.evolve.measure(
      {
        propertyTestCommand: ['node', 'props.mjs'],
        benchmarkCommand: ['node', 'bench.mjs'],
      },
      { cwd: '/workspace' },
    )

    expect(report.stable).toBe(true)
    expect(report.peakRssBytes?.median).toBe(2049 * 1024)
    expect(report.samples.every(sample => sample.rssSource === 'time-v')).toBe(true)
  })

  it('refuses wall-clock-only measurements that omit perf stat instructions or peak RSS', async () => {
    booted = await bootEvolve({ config: { measure: { repetitions: 2 } } })

    // Missing perf stat instructions (wall-clock only)
    booted.process
      .next(okProcess('props ok'))
      .next(okProcess('wall_clock_ms=14.2\n', ''))

    expect(
      await rejectedCode(
        booted.evolve.measure(
          { propertyTestCommand: ['node', 'props.mjs'], benchmarkCommand: ['node', 'bench.mjs'] },
          { cwd: '/workspace' },
        ),
      ),
    ).toBe('EVOLVE_MEASUREMENT_UNPARSEABLE')

    // Has instructions, but neither cgroup nor time fallback yields peak RSS
    booted.process
      .next(okProcess('props ok'))
      .next(okProcess('', '1000000,,instructions,1000000,100.00,,\n'))
      .next(okProcess('elapsed 0.01s', ''))

    expect(
      await rejectedCode(
        booted.evolve.measure(
          { propertyTestCommand: ['node', 'props.mjs'], benchmarkCommand: ['node', 'bench.mjs'] },
          { cwd: '/workspace' },
        ),
      ),
    ).toBe('EVOLVE_MEASUREMENT_UNPARSEABLE')
  })

  it('computes composite fitness score anchored on instruction count and peak RSS', () => {
    const seed = {
      correctness: { passed: true },
      stable: true,
      samples: [],
      instructions: summarizeMetric([1_000_000, 1_000_000]),
      peakRssBytes: summarizeMetric([4_000_000, 4_000_000]),
      stabilityFindings: [],
      startedAt: 1,
      endedAt: 2,
    }
    const faster = {
      ...seed,
      instructions: summarizeMetric([250_000, 250_000]),
      peakRssBytes: summarizeMetric([2_000_000, 2_000_000]),
    }

    expect(computeCompositeScore(seed, seed, { instructionWeight: 1, rssWeight: 0.25, wallClockWeight: 0 })).toBeCloseTo(1.0, 6)
    const fasterScore = computeCompositeScore(faster, seed, { instructionWeight: 1, rssWeight: 0.25, wallClockWeight: 0 })
    expect(fasterScore).toBeGreaterThan(3.0)
    expect(() =>
      computeCompositeScore(faster, seed, { instructionWeight: 0, rssWeight: 0, wallClockWeight: 1 }),
    ).toThrow(/instructionWeight must be > 0/)

    const unstable = checkStability(
      summarizeMetric([100, 130]),
      summarizeMetric([1000, 1005]),
      { instructionToleranceRatio: 0.02, rssToleranceRatio: 0.05 },
    )
    expect(unstable.stable).toBe(false)
    expect(unstable.findings).toHaveLength(1)
  })
})

describe('the process port over ctx.subprocess', () => {
  it('names a missing program and an aborted evolution with evolve error codes', async () => {
    const port = processPortOver({
      resolveExecutable: program => Promise.reject(new SubprocessExecutableNotFoundError(program)),
      spawn: () => { throw new Error('nothing to spawn') },
    }, { graceMs: 10, maxOutputBytes: 10 })
    const run = (signal: AbortSignal) => port.run({ argv: ['/opt/bin/perf'], cwd: '/tmp', timeoutMs: 10, signal })
    expect(await rejectedCode(run(new AbortController().signal))).toBe('EVOLVE_TOOL_UNAVAILABLE')
    const found = processPortOver({
      resolveExecutable: program => Promise.resolve(program),
      spawn: () => { throw new Error('nothing to spawn') },
    }, { graceMs: 10, maxOutputBytes: 10 })
    expect(await rejectedCode(found.run({ argv: ['perf'], cwd: '/tmp', timeoutMs: 10, signal: AbortSignal.abort() })))
      .toBe('EVOLVE_ABORTED')
  })
})
