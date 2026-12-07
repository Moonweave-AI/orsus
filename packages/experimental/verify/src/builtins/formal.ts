/**
 * `formal` verifier: Lean 4 (with Mathlib in the configured project), Z3, and SymPy checks run through the
 * process port, so they execute inside the Session's environment.
 * @module @moonweaveai/cantilune-experimental-verify/builtins/formal
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { z } from 'zod'
import { VerifyError } from '../errors.ts'
import type { Command, ProcessResult } from '../ports.ts'
import type { Finding, Verdict, Verifier, VerifierRuntime } from '../types.ts'
import { clip, scrubPaths } from './common.ts'

/** Artifact of the `formal` verifier: one tool and its input. */
export const formalSchema = z.discriminatedUnion('tool', [
  z.object({
    tool: z.literal('lean'),
    /** Lean 4 source with the theorem and its proof; read over standard input. */
    source: z.string().min(1),
  }).strict(),
  z.object({
    tool: z.literal('z3'),
    /** SMT-LIB 2 script; read over standard input. */
    source: z.string().min(1),
    /** Result every `check-sat` must report; `unsat` proves validity of a negated goal. */
    expect: z.enum(['sat', 'unsat']).default('unsat'),
  }).strict(),
  z.object({
    tool: z.literal('sympy'),
    /** Left expression in SymPy syntax. */
    lhs: z.string().min(1),
    /** Right expression in SymPy syntax. */
    rhs: z.string().min(1),
  }).strict(),
])

/** Validated artifact of the `formal` verifier. */
export type FormalArtifact = z.infer<typeof formalSchema>

/**
 * Python program that decides whether two SymPy expressions are equal. It reads `{"lhs", "rhs"}` from standard
 * input and prints one JSON object: `{"equal": true | false | null}`, `{"error": "..."}`, or `{"missing": true}`
 * when SymPy is not installed.
 */
export const SYMPY_SCRIPT = [
  'import json, sys',
  'try:',
  '    from sympy.parsing.sympy_parser import parse_expr',
  'except ImportError:',
  '    print(json.dumps({"missing": True}))',
  '    sys.exit(3)',
  'data = json.load(sys.stdin)',
  'try:',
  '    difference = parse_expr(data["lhs"]) - parse_expr(data["rhs"])',
  '    print(json.dumps({"equal": difference.equals(0)}))',
  'except Exception as error:',
  '    print(json.dumps({"error": type(error).__name__ + ": " + str(error)}))',
].join('\n')

const sympyAnswerSchema = z.union([
  z.object({ equal: z.boolean().nullable() }),
  z.object({ error: z.string() }),
  z.object({ missing: z.literal(true) }),
])

function timeout(runtime: VerifierRuntime): Verdict {
  return {
    status: 'unverified',
    confidence: 1,
    findings: [{ code: 'TIMEOUT', message: `the tool did not finish within ${runtime.settings.processTimeoutMs} ms` }],
  }
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
}

function runTool(runtime: VerifierRuntime, argv: Command, stdin: string): Promise<ProcessResult> {
  const { options, settings, signal } = runtime
  return runtime.process.run({ argv, cwd: options.cwd, stdin, timeoutMs: settings.processTimeoutMs, signal })
}

async function checkLean(source: string, runtime: VerifierRuntime): Promise<Verdict> {
  const result = await runTool(runtime, runtime.settings.leanCommand, source)
  const subject = { label: 'formal/lean', content: source }
  if (result.timedOut) return { ...timeout(runtime), subject }
  const output = `${result.stdout}\n${result.stderr}`
  const findings: Finding[] = []
  if (result.exitCode !== 0) {
    const errors = lines(output).filter(line => /\berror\b/.test(line)).slice(0, 3)
    findings.push({ code: 'LEAN_ERROR', message: clip(scrubPaths(errors.length === 0 ? 'Lean exited with an error' : errors.join(' | ')), 500) })
  }
  if (/declaration uses ['`]?sorry/.test(output)) findings.push({ code: 'LEAN_SORRY', message: 'the proof is incomplete: a declaration uses sorry' })
  return { status: findings.length === 0 ? 'supported' : 'unverified', confidence: 1, findings, subject }
}

async function checkZ3(source: string, expect: 'sat' | 'unsat', runtime: VerifierRuntime): Promise<Verdict> {
  const result = await runTool(runtime, runtime.settings.z3Command, source)
  const subject = { label: 'formal/z3', content: source }
  if (result.timedOut) return { ...timeout(runtime), subject }
  const output = lines(result.stdout)
  const error = output.find(line => line.startsWith('(error'))
  if (error !== undefined) {
    return { status: 'unverified', confidence: 1, findings: [{ code: 'Z3_ERROR', message: clip(scrubPaths(error), 500) }], subject }
  }
  const answers = output.filter(line => line === 'sat' || line === 'unsat' || line === 'unknown')
  if (answers.length === 0) {
    return { status: 'unverified', confidence: 1, findings: [{ code: 'Z3_NO_RESULT', message: 'the script reported no check-sat result' }], subject }
  }
  if (answers.includes('unknown')) {
    return { status: 'unverified', confidence: 1, findings: [{ code: 'Z3_UNKNOWN', message: 'the solver could not decide the script' }], subject }
  }
  const unexpected = answers.find(answer => answer !== expect)
  if (unexpected !== undefined) {
    return { status: 'contradicted', confidence: 1, findings: [{ code: 'Z3_UNEXPECTED', message: `the solver reported ${unexpected} where ${expect} was expected` }], subject }
  }
  return { status: 'supported', confidence: 1, findings: [], subject }
}

async function checkSympy(lhs: string, rhs: string, runtime: VerifierRuntime): Promise<Verdict> {
  const result = await runTool(runtime, [...runtime.settings.pythonCommand, '-c', SYMPY_SCRIPT], JSON.stringify({ lhs, rhs }))
  const subject = { label: 'formal/sympy', content: `${lhs} == ${rhs}` }
  if (result.timedOut) return { ...timeout(runtime), subject }
  const answer = sympyAnswerSchema.safeParse(parseJsonLine(result.stdout))
  if (!answer.success) throw new VerifyError('the SymPy check produced output that is not a result', 'VERIFY_TOOL_OUTPUT')
  const value = answer.data
  if ('missing' in value) throw new VerifyError('SymPy is not installed in the environment', 'VERIFY_TOOL_UNAVAILABLE')
  if ('error' in value) {
    return { status: 'unverified', confidence: 1, findings: [{ code: 'SYMPY_ERROR', message: clip(scrubPaths(value.error), 300) }], subject }
  }
  if (value.equal === true) return { status: 'supported', confidence: 1, findings: [], subject }
  if (value.equal === false) {
    return { status: 'contradicted', confidence: 1, findings: [{ code: 'NOT_EQUIVALENT', message: 'the expressions are not equal' }], subject }
  }
  return { status: 'unverified', confidence: 1, findings: [{ code: 'SYMPY_UNDECIDED', message: 'SymPy could not decide whether the expressions are equal' }], subject }
}

/** Parse the last non-empty output line as JSON; text that is not JSON becomes `undefined`, which no answer schema accepts. */
function parseJsonLine(text: string): unknown {
  const last = lines(text).at(-1)
  if (last === undefined) return undefined
  try {
    return JSON.parse(last)
  } catch (_syntaxError: unknown) {
    // JSON.parse throws only SyntaxError; the caller reports unparsable output as VERIFY_TOOL_OUTPUT.
    return undefined
  }
}

/** The `formal` verifier. */
export const formalVerifier: Verifier<FormalArtifact> = {
  schema: formalSchema,
  run(artifact, runtime): Promise<Verdict> {
    switch (artifact.tool) {
      case 'lean':
        return checkLean(artifact.source, runtime)
      case 'z3':
        return checkZ3(artifact.source, artifact.expect, runtime)
      case 'sympy':
        return checkSympy(artifact.lhs, artifact.rhs, runtime)
      /* v8 ignore next 3 -- the artifact union is closed and every member is handled above. */
      default:
        return assertNever(artifact)
    }
  },
}
