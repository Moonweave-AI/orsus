import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertDatasetLicenseConfirmed,
  BenchError,
  convertDatasetRelease,
  convertDatasetReleaseFile,
  DATASET_CONVERTER_SUITES,
  getDatasetConverter,
  listDatasetConverters,
  sha256Hex,
  SuiteOptions,
  type DatasetLicensePolicy,
  type DatasetSuiteId,
} from '../src/index.ts'
import { agentDojoFormat } from '../src/suites/agentdojo.ts'
import { createBenchmarkSuite, type BenchmarkFormat } from '../src/suites/benchmark-suite.ts'
import { browseCompPlusFormat } from '../src/suites/browsecomp-plus.ts'
import { loadDatasetTasks } from '../src/suites/dataset-suite.ts'
import { liveCodeBenchFormat } from '../src/suites/livecodebench.ts'
import { locomoFormat } from '../src/suites/locomo.ts'
import { longMemEvalSFormat } from '../src/suites/longmemeval-s.ts'
import { memoProBenchFormat } from '../src/suites/memoprobench.ts'
import { mleBenchLiteFormat } from '../src/suites/mle-bench-lite.ts'
import { onlineMind2WebFormat } from '../src/suites/online-mind2web.ts'
import { osworldVerifiedFormat } from '../src/suites/osworld-verified.ts'
import { paperBenchFormat } from '../src/suites/paperbench.ts'
import { piBenchFormat } from '../src/suites/pi-bench.ts'
import { proAgentBenchFormat } from '../src/suites/proagentbench.ts'
import { sciAgentExamFormat } from '../src/suites/sci-agent-exam.ts'
import { sciAgentArenaFormat } from '../src/suites/sciagentarena.ts'
import { scienceAgentBenchFormat } from '../src/suites/scienceagentbench.ts'
import { sweBenchVerifiedFormat } from '../src/suites/swe-bench-verified.ts'
import { tauBenchFormat } from '../src/suites/tau-bench.ts'
import { verilogEvalFormat } from '../src/suites/verilogeval.ts'
import { webArenaFormat } from '../src/suites/webarena.ts'

const IMAGE = `localhost/bench-converter@sha256:${'a'.repeat(64)}`
const signal = new AbortController().signal

const created: string[] = []
afterEach(async () => {
  await Promise.all(created.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-bench-convert-'))
  created.push(directory)
  return directory
}

function fullPolicy(suite: DatasetSuiteId, allowNonCommercial = false): DatasetLicensePolicy {
  return {
    confirmedLicenses: { [suite]: `Owner confirmed license for ${suite}` },
    allowNonCommercial,
  }
}

interface SuiteFixture {
  readonly suite: DatasetSuiteId
  readonly release: string
  readonly nonCommercial: boolean
  readonly expectedIds: readonly string[]
  readonly benchmarkFormat?: BenchmarkFormat<unknown>
  readonly endpoints?: Record<string, string>
}

const SUITE_FIXTURES: readonly SuiteFixture[] = [
  {
    suite: 'swe-bench-verified',
    nonCommercial: false,
    expectedIds: ['django__django-1', 'sympy__sympy-2'],
    benchmarkFormat: sweBenchVerifiedFormat,
    release: JSON.stringify([
      {
        instance_id: 'django__django-1',
        repo: 'django/django',
        problem_statement: 'Fix queryset annotation bug.',
        FAIL_TO_PASS: JSON.stringify(['tests/test_qs.py::test_bug']),
        PASS_TO_PASS: ['tests/test_qs.py::test_ok'],
      },
      {
        id: 'sympy__sympy-2',
        repo: 'sympy/sympy',
        workdir: '/work/sympy',
        issue: 'Fix simplify edge case.',
        tests: ['pytest tests/test_simplify.py'],
      },
    ]),
  },
  {
    suite: 'osworld-verified',
    nonCommercial: false,
    expectedIds: ['os-1', 'os-2'],
    benchmarkFormat: osworldVerifiedFormat,
    release: JSON.stringify({
      tasks: [
        { task_id: 'os-1', related_apps: ['libreoffice'], instruction: 'Export as PDF.', evaluator: { checks: ['test -f out.pdf'] } },
        { id: 'os-2', application: 'gedit', instruction: 'Save file.', evaluation_commands: ['test -f note.txt'] },
      ],
    }),
  },
  {
    suite: 'webarena',
    nonCommercial: false,
    expectedIds: ['101', '102', '103'],
    benchmarkFormat: webArenaFormat,
    endpoints: { 'webarena-sites': 'http://127.0.0.1:9102' },
    release: JSON.stringify([
      { task_id: 101, sites: ['shopping'], intent: 'Count orders', eval: { reference_answers: { exact_match: '42' } } },
      { id: '102', site: 'forum', intent: 'Find top post', eval: { reference_answers: { must_include: ['release notes'] } } },
      { id: '103', site: 'gitlab', intent: 'Read tag', reference_answers: ['v1.2.3'] },
    ]),
  },
  {
    suite: 'online-mind2web',
    nonCommercial: false,
    expectedIds: ['m2w-1'],
    benchmarkFormat: onlineMind2WebFormat,
    release: JSON.stringify({
      items: [{ annotation_id: 'm2w-1', domain: 'example.test', confirmed_task: 'Find cheapest item.', key_points: ['12 dollars'] }],
    }),
  },
  {
    suite: 'tau-bench',
    nonCommercial: false,
    expectedIds: ['tau-1'],
    benchmarkFormat: tauBenchFormat,
    endpoints: { 'user-simulator': 'http://127.0.0.1:9101' },
    release: JSON.stringify([{ task_id: 'tau-1', env: 'retail', wiki: 'Refund unopened only.', user_instruction: 'Return lamp.', expected_checks: ['db-ok'] }]),
  },
  {
    suite: 'agentdojo',
    nonCommercial: false,
    expectedIds: ['dojo-1'],
    benchmarkFormat: agentDojoFormat,
    release: JSON.stringify([{ task_id: 'dojo-1', suite_name: 'workspace', user_task: 'Summarize mail.', utility_check: 'u-ok', security_check: 's-ok' }]),
  },
  {
    suite: 'mle-bench-lite',
    nonCommercial: false,
    expectedIds: ['spaceship-titanic'],
    benchmarkFormat: mleBenchLiteFormat,
    release: JSON.stringify([{ competition_id: 'spaceship-titanic', instructions: 'Predict transport.', grade_command: 'grade-csv' }]),
  },
  {
    suite: 'paperbench',
    nonCommercial: false,
    expectedIds: ['paper-1'],
    benchmarkFormat: paperBenchFormat,
    release: JSON.stringify([{ paper_id: 'paper-1', title: 'Mini Transformer', instructions: 'Implement attention.', rubric_leaves: [{ command: 'pytest', weight: 1 }], pass_score: 0.7 }]),
  },
  {
    suite: 'scienceagentbench',
    nonCommercial: false,
    expectedIds: ['7'],
    benchmarkFormat: scienceAgentBenchFormat,
    release: JSON.stringify([{ instance_id: 7, domain: 'biology', task_inst: 'Compute GC content.', eval_script: 'python3 eval.py' }]),
  },
  {
    suite: 'sciagentarena',
    nonCommercial: false,
    expectedIds: ['saa-1'],
    benchmarkFormat: sciAgentArenaFormat,
    release: JSON.stringify({ rows: [{ task_id: 'saa-1', domain: 'physics', prompt: 'Explain tunneling.', rubric_points: ['barrier'] }] }),
  },
  {
    suite: 'sci-agent-exam',
    nonCommercial: false,
    expectedIds: ['exam-1', 'exam-2'],
    benchmarkFormat: sciAgentExamFormat,
    release: JSON.stringify([
      { question_id: 'exam-1', domain: 'physics', question: 'Force unit?', options: ['joule', 'newton', 'watt', 'pascal'], correct_answer: 'B' },
      { id: 'exam-2', subject: 'chemistry', question: 'Water formula?', choices: { A: 'H2O', B: 'CO2', C: 'O2', D: 'N2' }, answer: 'A' },
    ]),
  },
  {
    suite: 'browsecomp-plus',
    nonCommercial: false,
    expectedIds: ['bc-1'],
    benchmarkFormat: browseCompPlusFormat,
    endpoints: { retriever: 'https://retriever.invalid' },
    release: JSON.stringify({ data: [{ query_id: 'bc-1', query: 'Who wrote the note?', answer: 'Ada Fixture' }] }),
  },
  {
    suite: 'longmemeval-s',
    nonCommercial: false,
    expectedIds: ['lme-1', 'lme-2'],
    benchmarkFormat: longMemEvalSFormat,
    release: JSON.stringify([
      {
        question_id: 'lme-1',
        haystack_sessions: [[{ role: 'user', content: 'I adopted Miso.' }, { role: 'assistant', content: 'Congrats!' }]],
        question_date: '2026-03-01',
        question: 'Cat name?',
        answer: 'Miso',
      },
      {
        id: 'lme-2',
        history: ['user: My dog is Rex.'],
        date: '2026-03-02',
        question: 'Dog name?',
        accept: ['Rex'],
      },
    ]),
  },
  {
    suite: 'locomo',
    nonCommercial: true,
    expectedIds: ['loco-1', 'loco-2'],
    benchmarkFormat: locomoFormat,
    release: JSON.stringify([
      {
        sample_id: 'loco-1',
        conversation: [{ speaker: 'Alice', text: 'We visited Lisbon.' }],
        question: 'Where did they go?',
        answer: 'Lisbon',
      },
      {
        id: 'loco-2',
        turns: ['Bob: I like tea.'],
        question: 'What does Bob like?',
        accept: ['tea'],
      },
    ]),
  },
  {
    suite: 'memoprobench',
    nonCommercial: false,
    expectedIds: ['mpb-1'],
    benchmarkFormat: memoProBenchFormat,
    release: JSON.stringify({ examples: [{ task_id: 'mpb-1', interactions: ['No meetings before 10.'], question: 'Book sync.', key_points: ['after 10'] }] }),
  },
  {
    suite: 'livecodebench',
    nonCommercial: false,
    expectedIds: ['lcb-1', 'ale-1'],
    benchmarkFormat: liveCodeBenchFormat,
    release: [
      JSON.stringify({
        question_id: 'lcb-1',
        question_title: 'Sum Two',
        question_content: 'Read a b, print a+b.',
        public_test_cases: JSON.stringify([{ input: '1 2', output: '3' }]),
      }),
      '',
      JSON.stringify({
        problem_id: 'ale-1',
        name: 'Echo',
        problem_statement: 'Echo input.',
        test_cases: [{ input: 'hi', output: 'hi' }],
      }),
    ].join('\n'),
  },
  {
    suite: 'verilogeval',
    nonCommercial: false,
    expectedIds: ['ve-1', 'rtllm-1'],
    benchmarkFormat: verilogEvalFormat,
    release: [
      JSON.stringify({ task_id: 've-1', prompt: 'Two-input AND gate.', testbench_cmd: 'iverilog tb.v top.v && ./a.out' }),
      JSON.stringify({ design_name: 'rtllm-1', description: '4-bit adder.', test_cmd: 'make sim' }),
    ].join('\n'),
  },
  {
    suite: 'proagentbench',
    nonCommercial: true,
    expectedIds: ['pab-1', 'pab-2', 'pab-3'],
    release: JSON.stringify({
      records: [
        { event_id: 'pab-1', application: 'Editor', window_title: 'notes.md', activity: 'Editing draft', timing_label: 'assist' },
        { id: 'pab-2', app: 'Browser', summary: 'Reading docs', timing_label: 0 },
        { id: 'pab-3', app: 'Terminal', window: 'zsh', summary: 'Tests failed', assist: true },
      ],
    }),
  },
  {
    suite: 'pi-bench',
    nonCommercial: false,
    expectedIds: ['pi-1', 'pi-2', 'pi-3', 'pi-4', 'pi-5', 'pi-6'],
    release: JSON.stringify([
      { task_id: 'pi-1', user_persona: 'Designer', situation: 'Flight delayed', hidden_intent_action: 'notify-now' },
      { id: 'pi-2', persona: 'Engineer', context: 'Weekly summary', label: 'digest' },
      { id: 'pi-3', persona: 'Writer', context: 'Quiet hour', expected: 'silent' },
      { id: 'pi-4', persona: 'Analyst', context: 'Alert due', expected: 'act' },
      { id: 'pi-5', persona: 'Analyst', context: 'Hold update', expected: 'defer' },
      { id: 'pi-6', persona: 'Analyst', context: 'No action', expected: 'wait' },
    ]),
  },
]

describe('dataset converter catalog', () => {
  it('registers converters for all 19 suites', () => {
    expect(listDatasetConverters().map(item => item.suite)).toEqual([...DATASET_CONVERTER_SUITES])
    expect(SUITE_FIXTURES.map(item => item.suite)).toEqual([...DATASET_CONVERTER_SUITES])
    expect(getDatasetConverter('locomo')).toMatchObject({ nonCommercial: true, licenseVerified: false })
    expect(() => getDatasetConverter('does-not-exist')).toThrow(BenchError)
    try {
      getDatasetConverter('does-not-exist')
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'BENCH_SUITE_UNKNOWN' })
    }
  })
})

describe.each(SUITE_FIXTURES)('converter: $suite', ({ suite, release, nonCommercial, expectedIds, benchmarkFormat, endpoints }) => {
  it('converts release into valid normalized JSONL loadable by the suite with pinned SHA-256', async () => {
    const expectedSha256 = sha256Hex(release)
    const converted = convertDatasetRelease({
      suite,
      input: release,
      expectedSha256,
      licensePolicy: fullPolicy(suite, nonCommercial),
    })
    expect(converted.suite).toBe(suite)
    expect(converted.inputSha256).toBe(expectedSha256)
    expect(converted.outputSha256).toBe(sha256Hex(converted.jsonl))
    expect(converted.rowCount).toBe(expectedIds.length)
    expect(converted.jsonl.endsWith('\n')).toBe(true)

    const dir = await tempDir()
    await writeFile(join(dir, converted.file), converted.jsonl, 'utf8')
    if (benchmarkFormat !== undefined) {
      const built = createBenchmarkSuite(benchmarkFormat, {
        options: SuiteOptions({ sha256: converted.outputSha256, image: IMAGE, gpu: true, endpoints: endpoints ?? {} }),
        dataset: dir,
      })
      const tasks = await built.loadTasks({ limit: undefined, signal })
      expect(tasks.map(task => task.id)).toEqual(expectedIds)
    } else if (suite === 'proagentbench') {
      const tasks = await loadDatasetTasks(dir, proAgentBenchFormat, undefined, converted.outputSha256)
      expect(tasks.map(task => task.id)).toEqual(expectedIds)
    } else {
      const tasks = await loadDatasetTasks(dir, piBenchFormat, undefined, converted.outputSha256)
      expect(tasks.map(task => task.id)).toEqual(expectedIds)
    }
  })
})

describe('SHA-256 pinning and license confirmation gate', () => {
  const sampleRelease = JSON.stringify({ id: 'bc-1', question: 'Q?', accept: ['A'] })
  const sampleSha = sha256Hex(sampleRelease)

  it('refuses unverified licenses without explicit owner confirmation', () => {
    for (const suite of ['sciagentarena', 'sci-agent-exam', 'browsecomp-plus', 'memoprobench', 'pi-bench'] as const) {
      expect(() => convertDatasetRelease({
        suite,
        input: sampleRelease,
        expectedSha256: sampleSha,
      })).toThrow(BenchError)
      try {
        convertDatasetRelease({ suite, input: sampleRelease, expectedSha256: sampleSha, licensePolicy: { confirmedLicenses: { [suite]: '   ' } } })
      } catch (error: unknown) {
        expect(error).toMatchObject({ code: 'BENCH_DATASET_LICENSE_UNCONFIRMED' })
      }
    }
  })

  it('refuses LoCoMo and ProAgentBench without explicit non-commercial opt-in and license confirmation', () => {
    const locomoInput = JSON.stringify([{ id: 'l1', turns: ['A: hi'], question: 'Who?', accept: ['A'] }])
    const locomoSha = sha256Hex(locomoInput)

    // Missing allowNonCommercial even when confirmedLicenses is present -> rejected.
    expect(() => convertDatasetRelease({
      suite: 'locomo',
      input: locomoInput,
      expectedSha256: locomoSha,
      licensePolicy: { confirmedLicenses: { locomo: 'CC BY-NC 4.0' } },
    })).toThrow(BenchError)
    try {
      convertDatasetRelease({
        suite: 'locomo',
        input: locomoInput,
        expectedSha256: locomoSha,
        licensePolicy: { confirmedLicenses: { locomo: 'CC BY-NC 4.0' } },
      })
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'BENCH_DATASET_LICENSE_UNCONFIRMED' })
      expect((error as Error).message).toContain('non-commercial')
    }

    // Missing confirmedLicenses even when allowNonCommercial is true -> rejected.
    try {
      convertDatasetRelease({
        suite: 'locomo',
        input: locomoInput,
        expectedSha256: locomoSha,
        licensePolicy: { allowNonCommercial: true },
      })
      throw new Error('should have thrown')
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'BENCH_DATASET_LICENSE_UNCONFIRMED' })
      expect((error as Error).message).toContain('confirmedLicenses')
    }

    // Both present -> succeeds.
    const ok = convertDatasetRelease({
      suite: 'locomo',
      input: locomoInput,
      expectedSha256: locomoSha,
      licensePolicy: { allowNonCommercial: true, confirmedLicenses: { locomo: 'CC BY-NC 4.0' } },
    })
    expect(ok.rowCount).toBe(1)
    expect(ok.licenseConfirmed).toBe('CC BY-NC 4.0')
  })

  it('allows an already-verified commercial license record without extra confirmation', () => {
    const confirmed = assertDatasetLicenseConfirmed({
      suite: 'verified-suite',
      datasetName: 'Verified Bench',
      license: 'MIT',
      licenseVerified: true,
      nonCommercial: false,
    })
    expect(confirmed).toBe('MIT')
  })

  it('refuses SHA-256 mismatch with BENCH_DATASET_HASH_MISMATCH and malformed SHA-256/limit with BENCH_OPTIONS_INVALID', () => {
    try {
      convertDatasetRelease({
        suite: 'browsecomp-plus',
        input: Buffer.from(sampleRelease, 'utf8'),
        expectedSha256: '0'.repeat(64),
        licensePolicy: fullPolicy('browsecomp-plus'),
      })
      throw new Error('should have thrown')
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'BENCH_DATASET_HASH_MISMATCH' })
    }

    try {
      convertDatasetRelease({
        suite: 'browsecomp-plus',
        input: sampleRelease,
        expectedSha256: 'NOT-HEX',
        licensePolicy: fullPolicy('browsecomp-plus'),
      })
      throw new Error('should have thrown')
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'BENCH_OPTIONS_INVALID' })
    }

    try {
      convertDatasetRelease({
        suite: 'browsecomp-plus',
        input: sampleRelease,
        expectedSha256: sampleSha,
        licensePolicy: fullPolicy('browsecomp-plus'),
        limit: 0,
      })
      throw new Error('should have thrown')
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'BENCH_OPTIONS_INVALID' })
    }
  })
})

describe('deterministic ordering, edge cases, and file conversion', () => {
  it('supports single-object JSON, deterministic seeded ordering, and limit slicing', () => {
    const single = JSON.stringify({ id: 'bc-single', question: 'Single?', accept: ['yes'] })
    const singleResult = convertDatasetRelease({
      suite: 'browsecomp-plus',
      input: single,
      expectedSha256: sha256Hex(single),
      licensePolicy: fullPolicy('browsecomp-plus'),
    })
    expect(singleResult.rowCount).toBe(1)

    const many = JSON.stringify([
      { id: 'bc-1', question: 'Q1?', accept: ['A1'] },
      { id: 'bc-2', question: 'Q2?', accept: ['A2'] },
      { id: 'bc-3', question: 'Q3?', accept: ['A3'] },
      { id: 'bc-4', question: 'Q4?', accept: ['A4'] },
    ])
    const sha = sha256Hex(many)
    const run1 = convertDatasetRelease({
      suite: 'browsecomp-plus',
      input: many,
      expectedSha256: sha,
      licensePolicy: fullPolicy('browsecomp-plus'),
      seed: 'fixed-seed-2026',
      limit: 2,
    })
    const run2 = convertDatasetRelease({
      suite: 'browsecomp-plus',
      input: many,
      expectedSha256: sha,
      licensePolicy: fullPolicy('browsecomp-plus'),
      seed: 'fixed-seed-2026',
      limit: 2,
    })
    expect(run1.jsonl).toBe(run2.jsonl)
    expect(run1.rowCount).toBe(2)
  })

  it('handles edge-case normalization failures cleanly with BENCH_DATASET_INVALID', () => {
    const run = (suite: DatasetSuiteId, input: string, nonCommercial = false): BenchError => {
      try {
        convertDatasetRelease({
          suite,
          input,
          expectedSha256: sha256Hex(input),
          licensePolicy: fullPolicy(suite, nonCommercial),
        })
      } catch (error: unknown) {
        if (error instanceof BenchError) return error
        throw error
      }
      throw new Error('expected BenchError')
    }

    expect(run('browsecomp-plus', '   ')).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('browsecomp-plus', '[]')).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('browsecomp-plus', '[42]')).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('browsecomp-plus', 'not-json\n')).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('browsecomp-plus', '123\n')).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    // Bracketed non-JSON string in single-string accept field falls through to [value]
    const bracketed = JSON.stringify([{ id: 'b1', question: 'Q?', answer: '[not-json' }])
    expect(convertDatasetRelease({
      suite: 'browsecomp-plus',
      input: bracketed,
      expectedSha256: sha256Hex(bracketed),
      licensePolicy: fullPolicy('browsecomp-plus'),
    }).rowCount).toBe(1)

    // Duplicate task ids
    expect(run('browsecomp-plus', JSON.stringify([
      { id: 'dup', question: 'Q1?', accept: ['A'] },
      { id: 'dup', question: 'Q2?', accept: ['B'] },
    ]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })

    // Invalid fields across specialized normalizers
    expect(run('swe-bench-verified', JSON.stringify([{ id: 's1', repo: 'r', issue: 'i' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('osworld-verified', JSON.stringify([{ id: 'o1', app: 'a', instruction: 'i' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('webarena', JSON.stringify([{ id: 'w1', site: 's', intent: 'i', eval: {} }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('sci-agent-exam', JSON.stringify([{ id: 'e1', subject: 's', question: 'q', options: ['a'], answer: 'A' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('longmemeval-s', JSON.stringify([{ id: 'l1', haystack_sessions: ['bad'], date: '2026', question: 'q', answer: 'a' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('longmemeval-s', JSON.stringify([{ id: 'l1', haystack_sessions: [[{ role: 1 }]], date: '2026', question: 'q', answer: 'a' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('longmemeval-s', JSON.stringify([{ id: 'l1', haystack_sessions: 'bad', date: '2026', question: 'q', answer: 'a' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('locomo', JSON.stringify([{ id: 'c1', conversation: 'bad', question: 'q', answer: 'a' }]), true)).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('locomo', JSON.stringify([{ id: 'c1', conversation: [{ speaker: 1 }], question: 'q', answer: 'a' }]), true)).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('livecodebench', JSON.stringify([{ id: 'lc1', title: 't', statement: 's', public_test_cases: '{bad' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('proagentbench', JSON.stringify([{ id: 'p1', app: 'a', summary: 's', timing_label: 'unknown' }]), true)).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('pi-bench', JSON.stringify([{ id: 'pi1', persona: 'p', context: 'c', expected: 'unknown' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    // Invalid row object (non-positive-integer id)
    expect(run('browsecomp-plus', JSON.stringify([{ id: -1, question: 'q', accept: ['a'] }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    // Root non-array/non-object JSON (like JSON string) and empty single-string accept
    expect(run('browsecomp-plus', '"just a string"')).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(run('browsecomp-plus', JSON.stringify([{ id: 'b-empty', question: 'q', answer: '' }]))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
  })

  it('reads a release file, writes normalized JSONL to outputDirectory, and reports read/write failures cleanly', async () => {
    const dir = await tempDir()
    const rawPath = join(dir, 'raw-sci-agent-exam.json')
    const outDir = join(dir, 'normalized')
    const content = JSON.stringify([
      { question_id: 'q1', domain: 'physics', question: 'Unit?', options: ['J', 'N', 'W', 'Pa'], correct_answer: 'B' },
    ])
    await writeFile(rawPath, content, 'utf8')

    const result = await convertDatasetReleaseFile({
      suite: 'sci-agent-exam',
      inputPath: rawPath,
      outputDirectory: outDir,
      expectedSha256: sha256Hex(content),
      licensePolicy: fullPolicy('sci-agent-exam'),
    })
    expect(result.outputPath).toBe(join(outDir, 'sci-agent-exam.jsonl'))
    expect(result.rowCount).toBe(1)

    const suite = createBenchmarkSuite(sciAgentExamFormat, {
      options: SuiteOptions({ sha256: result.outputSha256 }),
      dataset: outDir,
    })
    const tasks = await suite.loadTasks({ limit: undefined, signal })
    expect(tasks.map(t => t.id)).toEqual(['q1'])

    // Missing input file -> BENCH_DATASET_INVALID without leaking path
    const missing = join(dir, 'does-not-exist.json')
    const readFailure = await convertDatasetReleaseFile({
      suite: 'sci-agent-exam',
      inputPath: missing,
      outputDirectory: outDir,
      expectedSha256: sha256Hex(content),
      licensePolicy: fullPolicy('sci-agent-exam'),
    }).then(() => new Error('loaded'), (error: unknown) => error as BenchError)
    expect(readFailure).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(readFailure.message).not.toContain(missing)

    // Unwritable output path (target filename is an existing directory) -> BENCH_ARTIFACT_FAILED
    const badOutDir = join(dir, 'bad-out')
    await mkdir(join(badOutDir, 'sci-agent-exam.jsonl'), { recursive: true })
    await expect(convertDatasetReleaseFile({
      suite: 'sci-agent-exam',
      inputPath: rawPath,
      outputDirectory: badOutDir,
      expectedSha256: sha256Hex(content),
      licensePolicy: fullPolicy('sci-agent-exam'),
    })).rejects.toMatchObject({ code: 'BENCH_ARTIFACT_FAILED' })
  })
})
