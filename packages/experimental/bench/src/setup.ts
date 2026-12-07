/**
 * Setup step shared by the task runners: runs the suite's setup script in the task environment.
 * @module @moonweaveai/cantilune-experimental-bench/setup
 */

import { BenchError } from './errors.ts'
import type { TaskRunRequest } from './types.ts'

/**
 * Run the suite's setup script with `sh -c` in the task workspace; an empty script runs nothing.
 * @param request - the task request whose context executes the script.
 * @param timeoutMs - milliseconds the script may take.
 * @returns resolution once the script exits with code 0.
 * @throws BenchError `BENCH_SETUP_FAILED` when the script fails or times out; the message carries no process output.
 */
export async function runSetup(request: TaskRunRequest, timeoutMs: number): Promise<void> {
  const { context, setup } = request
  if (setup === '') return
  const prepared = await context.exec({ argv: ['sh', '-c', setup], cwd: context.workspacePath, timeoutMs })
  if (prepared.exitCode !== 0 || prepared.timedOut) {
    throw new BenchError(`The setup script of task ${context.task.id} failed (exit ${prepared.exitCode ?? 'signal'}).`, 'BENCH_SETUP_FAILED')
  }
}
