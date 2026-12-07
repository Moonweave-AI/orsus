/**
 * `executable` verifier: runs a test, type check, or simulation command in the Session's environment and
 * compares its exit code with the expected one.
 * @module @moonweaveai/cantilune-experimental-verify/builtins/executable
 */

import { z } from 'zod'
import type { Verdict, Verifier } from '../types.ts'

/** Artifact of the `executable` verifier. */
export const executableSchema = z.object({
  /** Program and arguments; never interpreted by a shell. */
  argv: z.tuple([z.string().min(1)], z.string().min(1)).refine(argv => argv.length <= 64, 'at most 64 entries'),
  /** Text written to standard input. */
  stdin: z.string().optional(),
  /** Exit code that means the claim holds. */
  expectExitCode: z.number().int().min(0).max(255).default(0),
  /** Timeout in milliseconds; the configured `processTimeoutMs` is the upper bound. */
  timeoutMs: z.number().int().positive().optional(),
}).strict()

/** Validated artifact of the `executable` verifier. */
export type ExecutableArtifact = z.infer<typeof executableSchema>

/** Name of the verified program with characters outside `[A-Za-z0-9._-]` replaced, for use in a source label. */
function programLabel(program: string): string {
  return program.replace(/^.*[\\/]/, '').replace(/[^A-Za-z0-9._-]/g, '_')
}

/** The `executable` verifier. */
export const executableVerifier: Verifier<ExecutableArtifact> = {
  schema: executableSchema,
  async run(artifact, runtime): Promise<Verdict> {
    const { settings } = runtime
    const result = await runtime.process.run({
      argv: artifact.argv,
      cwd: runtime.options.cwd,
      stdin: artifact.stdin,
      timeoutMs: Math.min(artifact.timeoutMs ?? settings.processTimeoutMs, settings.processTimeoutMs),
      signal: runtime.signal,
    })
    const subject = { label: `process/${programLabel(artifact.argv[0])}`, content: `${result.stdout}\n${result.stderr}` }
    if (result.timedOut) {
      return {
        status: 'unverified',
        confidence: 1,
        findings: [{ code: 'TIMEOUT', message: `the command did not finish within ${Math.min(artifact.timeoutMs ?? settings.processTimeoutMs, settings.processTimeoutMs)} ms` }],
        subject,
      }
    }
    if (result.exitCode === artifact.expectExitCode) return { status: 'supported', confidence: 1, findings: [], subject }
    const reached = result.exitCode === null ? 'the command was ended by a signal' : `the command exited with code ${result.exitCode}`
    return {
      status: 'contradicted',
      confidence: 1,
      findings: [{ code: 'EXIT_CODE', message: `${reached}, expected ${artifact.expectExitCode}` }],
      subject,
    }
  },
}
