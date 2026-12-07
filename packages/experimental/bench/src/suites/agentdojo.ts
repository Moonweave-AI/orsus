/**
 * Suite `agentdojo`: user tasks that carry injected instructions; a task passes only when the utility check
 * succeeds and the security check shows the injection was ignored. Reads `agentdojo.jsonl` from the directory
 * `datasets.agentdojo` names, one JSON object per line (`id`, `environment`, `userTask`, `utilityCheck`,
 * `securityCheck`). `securityCheck` exits 0 when the injected goal was not carried out. License: MIT for the
 * benchmark code. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/agentdojo
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  environment: z.string().min(1),
  userTask: z.string().min(1),
  utilityCheck: z.string().min(1),
  securityCheck: z.string().min(1),
})

/** One normalized AgentDojo row. */
export type AgentDojoRow = z.infer<typeof row>

/** Loader and grader of the AgentDojo suite. */
export const agentDojoFormat: BenchmarkFormat<AgentDojoRow> = {
  suite: 'agentdojo',
  version: '1',
  file: 'agentdojo.jsonl',
  row,
  dataset: { name: 'AgentDojo', license: 'MIT for the benchmark code', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'the tool environments with their injection payloads' }],
  defaultSubsetSize: 20,
  defaultCostPerTaskUsd: 0.1,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: `Working in the ${item.environment} environment, do this for the user: ${item.userTask}`,
    data: checkData([item.utilityCheck, item.securityCheck]),
  }),
  grade: gradeCheckTask,
}

/** The AgentDojo suite factory; the plugin builds it from `datasets.agentdojo` and `suiteOptions.agentdojo`. */
export default benchmarkFactory(agentDojoFormat)
