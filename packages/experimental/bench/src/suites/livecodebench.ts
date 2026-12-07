/**
 * Suite `livecodebench`: contest problems solved by a Python program in solution.py; a task passes when every
 * test case prints the expected output. Reads `livecodebench.jsonl` from the directory `datasets.livecodebench`
 * names, one JSON object per line (`id`, `title`, `statement`, `tests`). Each test is a standard-input text and
 * the exact standard output; the grader quotes both into shell commands. License: MIT for the benchmark code;
 * problem texts stay under the terms of the contest sites and are not redistributable. No data ships in this
 * package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/livecodebench
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, shellQuote, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  title: z.string().min(1),
  statement: z.string().min(1),
  tests: z.array(z.strictObject({ input: z.string(), output: z.string() })).min(1),
})

/** One normalized LiveCodeBench row. */
export type LiveCodeBenchRow = z.infer<typeof row>

/** Loader and grader of the LiveCodeBench suite. */
export const liveCodeBenchFormat: BenchmarkFormat<LiveCodeBenchRow> = {
  suite: 'livecodebench',
  version: '1',
  file: 'livecodebench.jsonl',
  row,
  dataset: { name: 'LiveCodeBench', license: 'MIT for the benchmark code; problem texts stay under the terms of the contest sites and are not redistributable', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'python3' }],
  defaultSubsetSize: 20,
  defaultCostPerTaskUsd: 0.1,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [`Solve "${item.title}" with a Python 3 program saved as solution.py in the workspace. It reads standard input and writes standard output.`, item.statement].join('\n\n'),
    data: checkData(item.tests.map(test => `[ "$(printf '%s' ${shellQuote(test.input)} | python3 solution.py)" = ${shellQuote(test.output)} ]`)),
  }),
  grade: gradeCheckTask,
}

/** The LiveCodeBench suite factory; the plugin builds it from `datasets.livecodebench` and `suiteOptions.livecodebench`. */
export default benchmarkFactory(liveCodeBenchFormat)
