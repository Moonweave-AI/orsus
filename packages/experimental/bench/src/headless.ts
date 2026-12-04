/**
 * Task runner over the `dsh` headless profile: runs the suite's setup script, then `dsh --profile headless --json`
 * inside the task environment, and hands the recorded Session to a keeper before the environment is destroyed.
 * @module @moonweaveai/dsh-experimental-bench/headless
 */

import { z } from 'zod'
import { BenchError } from './errors.ts'
import type { BenchArtifact, TaskContext, TaskRunner, TaskRunRequest, TaskTranscript, TaskUsage } from './types.ts'

/** Identifies the recorded Session of one finished headless run. */
export interface SessionHandle {
  /** Session id the `session` event of the JSON stream reported. */
  readonly sessionId: string
  /** The task whose environment still holds the Session. */
  readonly context: TaskContext
}

/** Settings and Session hooks of {@link headlessRunner}. */
export interface HeadlessRunnerOptions {
  /** Program and leading arguments that start `dsh` inside the environment, such as `['dsh']`. */
  readonly command: readonly [string, ...string[]]
  /** Milliseconds the setup script and the headless run may each take. */
  readonly stepTimeoutMs: number
  /**
   * Read the tokens and cost of the run from its recorded Session.
   * @param handle - the finished run.
   * @returns usage summed over the Session.
   */
  readUsage(handle: SessionHandle): Promise<TaskUsage>
  /**
   * Copy the recorded Session out of the environment, which is destroyed with its volumes right afterwards.
   * @param handle - the finished run.
   * @returns the kept artifacts with locators outside the environment.
   */
  keepSession(handle: SessionHandle): Promise<readonly BenchArtifact[]>
}

interface StreamFacts {
  readonly sessionId: string | undefined
  readonly answer: string | undefined
}

const streamEventSchema = z.looseObject({ type: z.string(), sessionId: z.string().optional(), text: z.string().optional() })

/** Read the `session` and `final` events of a `--json` stream; other lines, including a line cut short, are ignored. */
function readStream(stdout: string): StreamFacts {
  let sessionId: string | undefined
  let answer: string | undefined
  for (const line of stdout.split('\n')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (notJson: unknown) {
      // `JSON.parse` throws only SyntaxError: a diagnostic line or a line cut by the exec port's output bound.
      void notJson
      continue
    }
    const event = streamEventSchema.safeParse(parsed)
    if (!event.success) continue
    if (event.data.type === 'session' && event.data.sessionId !== undefined) sessionId = event.data.sessionId
    if (event.data.type === 'final' && event.data.text !== undefined) answer = event.data.text
  }
  return { sessionId, answer }
}

/**
 * Build the task runner over the headless profile.
 * @param options - the `dsh` command, step timeout, and Session hooks.
 * @returns a runner whose setup and agent steps run through `TaskContext.exec`.
 */
export function headlessRunner(options: HeadlessRunnerOptions): TaskRunner {
  return {
    async run(request: TaskRunRequest): Promise<TaskTranscript> {
      const { context, setup } = request
      const { task, preset, workspacePath } = context
      if (setup !== '') {
        const prepared = await context.exec({ argv: ['sh', '-c', setup], cwd: workspacePath, timeoutMs: options.stepTimeoutMs })
        if (prepared.exitCode !== 0 || prepared.timedOut) {
          throw new BenchError(`The setup script of task ${task.id} failed (exit ${prepared.exitCode ?? 'signal'}).`, 'BENCH_SETUP_FAILED')
        }
      }
      const [program, ...leading] = options.command
      const patches = preset.patches.flatMap(patch => ['--patch', patch])
      const ran = await context.exec({
        argv: [program, ...leading, '--profile', 'headless', '--json', ...patches, task.prompt],
        cwd: workspacePath,
        timeoutMs: options.stepTimeoutMs,
      })
      if (ran.exitCode !== 0 || ran.timedOut) {
        throw new BenchError(`The headless run of task ${task.id} failed (exit ${ran.exitCode ?? 'signal'}).`, 'BENCH_AGENT_FAILED')
      }
      const { sessionId, answer } = readStream(ran.stdout)
      if (sessionId === undefined || answer === undefined) {
        throw new BenchError(`The headless run of task ${task.id} printed no session and final event.`, 'BENCH_AGENT_OUTPUT_INVALID')
      }
      const handle: SessionHandle = { sessionId, context }
      const usage = await options.readUsage(handle)
      const artifacts = await options.keepSession(handle)
      return { sessionId, answer, usage, artifacts }
    },
  }
}
