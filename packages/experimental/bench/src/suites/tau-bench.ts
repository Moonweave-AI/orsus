/**
 * Suite `tau-bench`: customer-service conversations over a simulated database and policy; a task passes when
 * the final database state checks succeed. Reads `tau-bench.jsonl` from the directory `datasets.tau-bench`
 * names, one JSON object per line (`id`, `domain`, `policy`, `scenario`, `checks`). The user is played by a
 * simulator the owner supplies; `checks` compare the database state in the environment with the expected one.
 * License: MIT for the benchmark code. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/tau-bench
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  domain: z.enum(['retail', 'airline']),
  policy: z.string().min(1),
  scenario: z.string().min(1),
  checks: z.array(z.string().min(1)).min(1),
})

/** One normalized tau-bench row. */
export type TauBenchRow = z.infer<typeof row>

/** Loader and grader of the tau-bench suite. */
export const tauBenchFormat: BenchmarkFormat<TauBenchRow> = {
  suite: 'tau-bench',
  version: '1',
  file: 'tau-bench.jsonl',
  row,
  dataset: { name: 'tau-bench', license: 'MIT for the benchmark code', licenseVerified: false },
  requirements: [
    { kind: 'image', reason: 'the domain tools and database' },
    { kind: 'service', name: 'user-simulator', reason: 'the simulated customer' },
  ],
  defaultSubsetSize: 15,
  defaultCostPerTaskUsd: 0.2,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [`You are a ${item.domain} support agent. Follow this policy.`, item.policy, `Customer situation: ${item.scenario}`].join('\n\n'),
    data: checkData(item.checks),
  }),
  grade: gradeCheckTask,
}

/** The tau-bench suite factory; the plugin builds it from `datasets.tau-bench` and `suiteOptions.tau-bench`. */
export default benchmarkFactory(tauBenchFormat)
