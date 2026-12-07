/**
 * Model-judge plumbing shared by the `rubric` and `cross-model` verifiers.
 * @module @moonweaveai/cantilune-experimental-verify/builtins/judge
 */

import type { z } from 'zod'
import { VerifyError } from '../errors.ts'
import type { ModelRoute } from '../ports.ts'
import type { VerifierRuntime } from '../types.ts'
import type { ObjectJsonSchema } from '@moonweaveai/cantilune-tools'

/**
 * Ask the configured judge one question and validate its structured answer.
 * @param runtime - supplies the judge port, the parent Agent, and cancellation.
 * @param route - configured model route, or `undefined` when none is set.
 * @param field - configuration field family named in the error when no route is set.
 * @param label - short child Session label.
 * @param prompt - complete instruction.
 * @param schema - JSON Schema of the requested answer.
 * @param answer - validator of the returned structure.
 * @returns the validated answer.
 * @throws VerifyError `VERIFY_MODEL_NOT_CONFIGURED`, `VERIFY_OPTIONS_INVALID` without a parent Agent,
 * `VERIFY_JUDGE_FAILED`, or `VERIFY_JUDGE_INVALID`.
 */
export async function askJudge<T>(
  runtime: VerifierRuntime,
  route: ModelRoute | undefined,
  field: string,
  label: string,
  prompt: string,
  schema: ObjectJsonSchema,
  answer: z.ZodType<T>,
): Promise<T> {
  if (route === undefined) throw new VerifyError(`configure ${field}Provider and ${field}Model to use the ${label} verifier`, 'VERIFY_MODEL_NOT_CONFIGURED')
  const { parent } = runtime.options
  if (parent === undefined) throw new VerifyError(`the ${label} verifier needs options.parent`, 'VERIFY_OPTIONS_INVALID')
  const structured = await runtime.judge.judge({ label, prompt, schema, route, parent, signal: runtime.signal })
  const parsed = answer.safeParse(structured)
  if (!parsed.success) throw new VerifyError(`the ${label} judge answered outside the requested structure`, 'VERIFY_JUDGE_INVALID')
  return parsed.data
}
