import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AlgorithmsPackError,
  buildDifferentialHarness,
  buildInstructionCountEvaluator,
} from '../src/index.ts'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('differential oracle harness and instruction-count evaluator builders', () => {
  it('builds C++23 sanitizer compile commands and executable verifier artifacts', () => {
    const asan = buildDifferentialHarness({
      language: 'cpp23',
      candidatePath: 'src/solve.cpp',
      oraclePath: 'src/oracle.cpp',
      seed: 42,
      randomCases: 100,
    })
    expect(asan.sanitizer).toBe('asan-ubsan')
    expect(asan.compileCommand).toContain('-std=c++23')
    expect(asan.compileCommand).toContain('-fsanitize=address,undefined')
    expect(asan.verifierArtifact.expectExitCode).toBe(0)
    expect(asan.verifierArtifact.argv).toEqual(['node', '.algorithms/diff-harness.mjs', '--oracle'])

    const tsan = buildDifferentialHarness({
      language: 'cpp23',
      candidatePath: 'src/parallel.cpp',
      oraclePath: 'src/oracle.cpp',
      sanitizer: 'tsan',
    })
    expect(tsan.compileCommand).toContain('-fsanitize=thread')

    const rust = buildDifferentialHarness({
      language: 'rust',
      candidatePath: 'target/release/candidate',
      oraclePath: 'target/release/oracle',
    })
    expect(rust.compileCommand).toEqual(['cargo', 'build', '--release'])
    expect(rust.sanitizer).toBe('none')
  })

  it('executes the generated Node differential harness to pass a matching candidate and catch a buggy one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pack-algorithms-harness-'))
    tempDirs.push(dir)

    const oracleSource = [
      "import { readFileSync } from 'node:fs'",
      'const tokens = readFileSync(0, "utf8").trim().split(/\\s+/).map(Number)',
      'const n = tokens[0] ?? 0',
      'const arr = tokens.slice(1, 1 + n)',
      'let inv = 0',
      'for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) if (arr[i] > arr[j]) inv++',
      'console.log(inv)',
      '',
    ].join('\n')

    const fastCorrectSource = [
      "import { readFileSync } from 'node:fs'",
      'const tokens = readFileSync(0, "utf8").trim().split(/\\s+/).map(Number)',
      'const n = tokens[0] ?? 0',
      'const arr = tokens.slice(1, 1 + n)',
      'function sortCount(a) {',
      '  if (a.length <= 1) return [a, 0]',
      '  const mid = a.length >> 1',
      '  const [l, li] = sortCount(a.slice(0, mid))',
      '  const [r, ri] = sortCount(a.slice(mid))',
      '  const merged = []',
      '  let i = 0, j = 0, inv = li + ri',
      '  while (i < l.length && j < r.length) {',
      '    if (l[i] <= r[j]) merged.push(l[i++])',
      '    else { merged.push(r[j++]); inv += l.length - i }',
      '  }',
      '  return [merged.concat(l.slice(i), r.slice(j)), inv]',
      '}',
      'console.log(sortCount(arr)[1])',
      '',
    ].join('\n')

    const buggySource = 'console.log(0)\n'

    writeFileSync(join(dir, 'oracle.mjs'), oracleSource)
    writeFileSync(join(dir, 'candidate.mjs'), fastCorrectSource)

    const harness = buildDifferentialHarness({
      language: 'node',
      candidatePath: 'candidate.mjs',
      oraclePath: 'oracle.mjs',
      seed: 1337,
      edgeCases: ['0\n', '4\n4 3 2 1\n'],
      randomCases: 2,
      maxInputSize: 12,
    })

    const scriptFull = join(dir, harness.harnessScriptPath)
    mkdirSync(dirname(scriptFull), { recursive: true })
    writeFileSync(scriptFull, harness.harnessScript)

    const passRun = spawnSync(harness.differentialOracleCommand[0], harness.differentialOracleCommand.slice(1), {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(passRun.status).toBe(0)
    expect(passRun.stdout).toContain('passed 4 oracle cases')

    const propRun = spawnSync(harness.propertyTestCommand[0], harness.propertyTestCommand.slice(1), {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(propRun.status).toBe(0)
    expect(propRun.stdout).toContain('passed 4 properties cases')

    // Swap in buggy candidate and verify the differential oracle catches it with counterexample details.
    writeFileSync(join(dir, 'candidate.mjs'), buggySource)
    const failRun = spawnSync(harness.differentialOracleCommand[0], harness.differentialOracleCommand.slice(1), {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(failRun.status).toBe(1)
    expect(failRun.stderr).toContain('counterexample')
    expect(failRun.stderr).toContain('seed=1337')
  }, 15_000)

  it('builds counter-based evaluator plans for ctx.evolve and refuses wall-clock-only or unchecked specs', () => {
    const harness = buildDifferentialHarness({
      language: 'node',
      candidatePath: 'solver.mjs',
      oraclePath: 'oracle.mjs',
    })
    const plan = buildInstructionCountEvaluator({
      benchmarkCommand: ['node', 'bench.mjs'],
      harness,
      repetitions: 3,
      instructionWeight: 1,
      rssWeight: 0.25,
    })
    expect(plan.evaluator.differentialOracleCommand).toEqual(harness.differentialOracleCommand)
    expect(plan.evaluator.propertyTestCommand).toEqual(harness.propertyTestCommand)
    expect(plan.evaluator.benchmarkCommand).toEqual(['node', 'bench.mjs'])
    expect(plan.measure.perfCommand).toEqual(['perf', 'stat', '-x,', '-e', 'instructions'])
    expect(plan.measure.cgroupMemoryPeakPath).toBe('/sys/fs/cgroup/memory.peak')
    expect(plan.measure.instructionWeight).toBeGreaterThan(0)
    expect(plan.measure.wallClockWeight).toBe(0)

    expect(() =>
      buildInstructionCountEvaluator({
        benchmarkCommand: ['node', 'bench.mjs'],
      }),
    ).toThrow(AlgorithmsPackError)

    expect(() =>
      buildInstructionCountEvaluator({
        benchmarkCommand: ['node', 'bench.mjs'],
        harness,
        instructionWeight: 0,
        wallClockWeight: 1,
      }),
    ).toThrow(/wall-clock time alone is refused/)

    expect(() =>
      buildDifferentialHarness({
        language: 'python',
        candidatePath: '../escape.py',
        oraclePath: 'oracle.py',
      }),
    ).toThrow(AlgorithmsPackError)
  })
})
