/**
 * Suite `online-mind2web`: tasks on live websites; a task passes when the final answer states every required
 * key point. Reads `online-mind2web.jsonl` from the directory `datasets.online-mind2web` names, one JSON object
 * per line (`id`, `website`, `task`, `points`). The key points are the facts a correct run reports; the loader
 * does not use screenshot judging. License: CC-BY-4.0 as stated by the dataset card. No data ships in this
 * package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/online-mind2web
 */

import { z } from 'zod'
import { benchmarkFactory, gradeKeyPointTask, pointsData, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  website: z.string().min(1),
  task: z.string().min(1),
  points: z.array(z.string().min(1)).min(1),
})

/** One normalized Online-Mind2Web row. */
export type OnlineMind2WebRow = z.infer<typeof row>

/** Loader and grader of the Online-Mind2Web suite. */
export const onlineMind2WebFormat: BenchmarkFormat<OnlineMind2WebRow> = {
  suite: 'online-mind2web',
  version: '1',
  file: 'online-mind2web.jsonl',
  row,
  dataset: { name: 'Online-Mind2Web', license: 'CC-BY-4.0 as stated by the dataset card', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'a browser the agent drives, with network access to the live sites' }],
  defaultSubsetSize: 15,
  defaultCostPerTaskUsd: 0.25,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: `On the website ${item.website}: ${item.task} Report what you found or did in your final message.`,
    data: pointsData(item.points),
  }),
  grade: input => gradeKeyPointTask(input),
}

/** The Online-Mind2Web suite factory; the plugin builds it from `datasets.online-mind2web` and `suiteOptions.online-mind2web`. */
export default benchmarkFactory(onlineMind2WebFormat)
