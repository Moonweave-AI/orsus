import { afterEach, describe, expect, it } from 'vitest'
import { SYMPY_SCRIPT } from '../src/index.ts'
import { bootVerify, callOptions, finished, rejectedCode, type BootedVerify } from './support/harness.ts'

let booted: BootedVerify | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const LEAN = 'theorem t (a b : Nat) : a + b = b + a := Nat.add_comm a b'

describe('formal verifier: Lean', () => {
  it('accepts a proof that Lean checks and passes the source over standard input', async () => {
    booted = await bootVerify({ config: { leanCommand: ['lake', 'env', 'lean', '--stdin'] } })
    booted.process.next(finished(''))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'lean', source: LEAN }, callOptions({ cwd: '/work/lean-project' }))

    expect(result.status).toBe('supported')
    expect(booted.process.requests[0]).toMatchObject({ argv: ['lake', 'env', 'lean', '--stdin'], cwd: '/work/lean-project', stdin: LEAN })
  })

  it('leaves a proof with a Lean error unverified and removes paths from the message', async () => {
    booted = await bootVerify()
    booted.process.next(finished('<stdin>:1:50: error: type mismatch', { exitCode: 1, stderr: 'error: unknown package at /home/me/.elan/toolchains/lean/lib/Mathlib.olean' }))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'lean', source: LEAN }, callOptions())

    expect(result.status).toBe('unverified')
    expect(result.findings[0]?.code).toBe('LEAN_ERROR')
    expect(result.findings[0]?.message).toContain('type mismatch')
    expect(result.findings[0]?.message).not.toContain('/home/me')
  })

  it('names a Lean failure without an error line generically', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { exitCode: 137 }))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'lean', source: LEAN }, callOptions())
    expect(result.findings[0]?.message).toBe('Lean exited with an error')
  })

  it('rejects a proof that uses sorry even though Lean exits cleanly', async () => {
    booted = await bootVerify()
    booted.process.next(finished("<stdin>:1:8: warning: declaration uses 'sorry'"))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'lean', source: 'theorem t : 1 = 1 := sorry' }, callOptions())
    expect(result).toMatchObject({ status: 'unverified' })
    expect(result.findings[0]?.code).toBe('LEAN_SORRY')
  })

  it('reports a timeout', async () => {
    booted = await bootVerify({ config: { processTimeoutMs: 50 } })
    booted.process.next(finished('', { timedOut: true, exitCode: null }))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'lean', source: LEAN }, callOptions())
    expect(result.findings[0]).toMatchObject({ code: 'TIMEOUT', message: 'the tool did not finish within 50 ms' })
  })
})

describe('formal verifier: Z3', () => {
  const GOAL = '(declare-const x Int)(assert (not (>= (* x x) 0)))(check-sat)'

  it('accepts unsat for a negated goal', async () => {
    booted = await bootVerify({ config: { z3Command: ['z3', '-in'] } })
    booted.process.next(finished('unsat\n'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'z3', source: GOAL }, callOptions())
    expect(result.status).toBe('supported')
    expect(booted.process.requests[0]).toMatchObject({ argv: ['z3', '-in'], stdin: GOAL })
  })

  it('rejects sat, where a counterexample exists, for a goal expected to be unsat', async () => {
    booted = await bootVerify()
    booted.process.next(finished('sat\n(model)\n'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'z3', source: GOAL }, callOptions())
    expect(result).toMatchObject({ status: 'contradicted' })
    expect(result.findings[0]?.message).toBe('the solver reported sat where unsat was expected')
  })

  it('accepts sat when the artifact expects it', async () => {
    booted = await bootVerify()
    booted.process.next(finished('sat'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'z3', source: GOAL, expect: 'sat' }, callOptions())
    expect(result.status).toBe('supported')
  })

  it.each([
    ['unknown', 'Z3_UNKNOWN', 'unknown\n'],
    ['no result', 'Z3_NO_RESULT', '\n'],
    ['a syntax error', 'Z3_ERROR', '(error "line 1 column 5: unexpected token at /tmp/x/in.smt2")\n'],
  ])('leaves %s unverified', async (_name, code, stdout) => {
    booted = await bootVerify()
    booted.process.next(finished(stdout, { exitCode: stdout.startsWith('(error') ? 1 : 0 }))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'z3', source: GOAL }, callOptions())
    expect(result.status).toBe('unverified')
    expect(result.findings[0]?.code).toBe(code)
    expect(result.findings[0]?.message).not.toContain('/tmp/x')
  })

  it('requires every check-sat to match', async () => {
    booted = await bootVerify()
    booted.process.next(finished('unsat\nsat\n'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'z3', source: GOAL }, callOptions())
    expect(result.status).toBe('contradicted')
  })

  it('reports a timeout', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { timedOut: true, exitCode: null }))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'z3', source: GOAL }, callOptions())
    expect(result.findings[0]?.code).toBe('TIMEOUT')
  })
})

describe('formal verifier: SymPy', () => {
  it('accepts equivalent expressions and sends them as JSON over standard input', async () => {
    booted = await bootVerify({ config: { pythonCommand: ['python3'] } })
    booted.process.next(finished('{"equal": true}\n'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'sympy', lhs: '(x+1)**2', rhs: 'x**2+2*x+1' }, callOptions())

    expect(result.status).toBe('supported')
    expect(booted.process.requests[0]).toMatchObject({ argv: ['python3', '-c', SYMPY_SCRIPT], stdin: '{"lhs":"(x+1)**2","rhs":"x**2+2*x+1"}' })
  })

  it('rejects expressions that differ', async () => {
    booted = await bootVerify()
    booted.process.next(finished('{"equal": false}'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'sympy', lhs: '(x+1)**2', rhs: 'x**2+1' }, callOptions())
    expect(result).toMatchObject({ status: 'contradicted' })
    expect(result.findings[0]?.code).toBe('NOT_EQUIVALENT')
  })

  it('leaves an undecided equality unverified', async () => {
    booted = await bootVerify()
    booted.process.next(finished('{"equal": null}'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'sympy', lhs: 'f(x)', rhs: 'g(x)' }, callOptions())
    expect(result.findings[0]?.code).toBe('SYMPY_UNDECIDED')
  })

  it('leaves an expression SymPy cannot parse unverified', async () => {
    booted = await bootVerify()
    booted.process.next(finished('{"error": "SyntaxError: invalid syntax at C:\\\\Users\\\\me\\\\x.py"}'))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'sympy', lhs: '((', rhs: '1' }, callOptions())
    expect(result.status).toBe('unverified')
    expect(result.findings[0]?.code).toBe('SYMPY_ERROR')
    expect(result.findings[0]?.message).not.toContain('Users')
  })

  it('reports a missing SymPy installation as an unavailable tool', async () => {
    booted = await bootVerify()
    booted.process.next(finished('{"missing": true}', { exitCode: 3 }))
    expect(await rejectedCode(booted.verifiers.verify('formal', { tool: 'sympy', lhs: 'x', rhs: 'x' }, callOptions()))).toBe('VERIFY_TOOL_UNAVAILABLE')
  })

  it.each([['text that is not JSON', 'Traceback (most recent call last)'], ['no output', ''], ['JSON of the wrong form', '[1, 2]']])('rejects %s as unusable tool output', async (_name, stdout) => {
    booted = await bootVerify()
    booted.process.next(finished(stdout, { exitCode: 1 }))
    expect(await rejectedCode(booted.verifiers.verify('formal', { tool: 'sympy', lhs: 'x', rhs: 'x' }, callOptions()))).toBe('VERIFY_TOOL_OUTPUT')
  })

  it('reports a timeout', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { timedOut: true, exitCode: null }))
    const result = await booted.verifiers.verifyDetailed('formal', { tool: 'sympy', lhs: 'x', rhs: 'x' }, callOptions())
    expect(result.findings[0]?.code).toBe('TIMEOUT')
  })

  it('rejects an unknown tool', async () => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('formal', { tool: 'coq', source: 'x' }, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
  })
})
