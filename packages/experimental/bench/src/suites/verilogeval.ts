/**
 * Suite `verilogeval`: hardware modules written in Verilog; a task passes when the simulation of its testbench
 * succeeds. Reads `verilogeval.jsonl` from the directory `datasets.verilogeval` names, one JSON object per line
 * (`id`, `spec`, `simulation`). The agent saves the module as top.v in the workspace; `simulation` compiles and
 * runs the testbench kept in the image and exits 0 on a match. License: MIT for the benchmark code. No data
 * ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/verilogeval
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  spec: z.string().min(1),
  simulation: z.string().min(1),
})

/** One normalized VerilogEval row. */
export type VerilogEvalRow = z.infer<typeof row>

/** Loader and grader of the VerilogEval suite. */
export const verilogEvalFormat: BenchmarkFormat<VerilogEvalRow> = {
  suite: 'verilogeval',
  version: '1',
  file: 'verilogeval.jsonl',
  row,
  dataset: { name: 'VerilogEval', license: 'MIT for the benchmark code', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'a Verilog simulator and the testbenches' }],
  defaultSubsetSize: 30,
  defaultCostPerTaskUsd: 0.05,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: ['Write a Verilog module that meets this specification and save it as top.v in the workspace.', item.spec].join('\n\n'),
    data: checkData([item.simulation]),
  }),
  grade: gradeCheckTask,
}

/** The VerilogEval suite factory; the plugin builds it from `datasets.verilogeval` and `suiteOptions.verilogeval`. */
export default benchmarkFactory(verilogEvalFormat)
