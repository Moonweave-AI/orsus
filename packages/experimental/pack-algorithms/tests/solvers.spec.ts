import { describe, expect, it } from 'vitest'
import {
  AlgorithmsPackError,
  parseMipSolverOutput,
  parseSatSolverOutput,
  parseSmtSolverOutput,
  validateDimacsCnf,
  validateLpMip,
  validateSmtLib2,
  validateSolverModel,
  verifyDimacsModel,
} from '../src/index.ts'

describe('SAT, SMT, and LP/MIP solver helpers', () => {
  it('validates DIMACS CNF, parses Kissat/CaDiCaL output, and verifies clause satisfaction', () => {
    const cnf = [
      'c 3-variable satisfiable instance',
      'p cnf 3 3',
      '1 2 0',
      '-1 3 0',
      '-2 -3 0',
    ].join('\n')

    const valid = validateDimacsCnf(cnf)
    expect(valid.valid).toBe(true)
    expect(valid.stats).toEqual({ variables: 3, declaredClauses: 3, parsedClauses: 3, literals: 6 })

    const kissatOut = [
      'c ---- [ banner ] ----',
      'c Kissat SAT Solver 4.0.2',
      's SATISFIABLE',
      'v 1 -2 3 0',
      'c conflicts: 2',
      'c process-time: 0.01 seconds',
    ].join('\n')

    const parsed = parseSatSolverOutput(kissatOut)
    expect(parsed.solver).toBe('kissat')
    expect(parsed.status).toBe('satisfiable')
    expect(parsed.assignment).toEqual({ 1: true, 2: false, 3: true })
    expect(parsed.conflicts).toBe(2)
    expect(parsed.processTimeSeconds).toBe(0.01)

    const verification = verifyDimacsModel(cnf, parsed.assignment)
    expect(verification).toEqual({ satisfied: true, totalClauses: 3, unsatisfiedClauses: [] })

    const badVerification = verifyDimacsModel(cnf, { 1: false, 2: false, 3: true })
    expect(badVerification.satisfied).toBe(false)
    expect(badVerification.unsatisfiedClauses).toEqual([0])

    const cadicalUnsat = parseSatSolverOutput('c CaDiCaL 2.1.3\ns UNSATISFIABLE\n')
    expect(cadicalUnsat.solver).toBe('cadical')
    expect(cadicalUnsat.status).toBe('unsatisfiable')

    const badCnf = validateSolverModel('dimacs-cnf', 'p cnf 2 2\n1 5 0\n')
    expect(badCnf.valid).toBe(false)
    expect(badCnf.findings.some(f => f.code === 'DIMACS_VAR_OUT_OF_RANGE')).toBe(true)
    expect(badCnf.findings.some(f => f.code === 'DIMACS_CLAUSE_COUNT_MISMATCH')).toBe(true)
  })

  it('validates SMT-LIB2 scripts and parses Z3 sat/unsat/error outputs', () => {
    const smt = [
      '; integer linear arithmetic example',
      '(set-logic QF_LIA)',
      '(declare-const x Int)',
      '(declare-const y Int)',
      '(assert (= (+ x y) 10))',
      '(assert (> x 6))',
      '(check-sat)',
      '(get-model)',
    ].join('\n')

    const validation = validateSmtLib2(smt)
    expect(validation.valid).toBe(true)
    expect(validation.stats).toMatchObject({ logic: 'QF_LIA', declarations: 2, assertions: 2 })

    const z3Sat = [
      'sat',
      '(',
      '  (define-fun x () Int 7)',
      '  (define-fun y () Int (- 3))',
      ')',
    ].join('\n')
    const parsedSat = parseSmtSolverOutput(z3Sat)
    expect(parsedSat.status).toBe('sat')
    expect(parsedSat.model).toEqual({ x: '7', y: '-3' })
    expect(parsedSat.errors).toEqual([])

    const z3Unsat = 'unsat\n(c1 c3)\n'
    const parsedUnsat = parseSmtSolverOutput(z3Unsat)
    expect(parsedUnsat.status).toBe('unsat')
    expect(parsedUnsat.unsatCore).toEqual(['c1', 'c3'])

    const z3Err = '(error "line 3 column 12: unknown constant z")\n'
    const parsedErr = parseSmtSolverOutput(z3Err)
    expect(parsedErr.status).toBe('error')
    expect(parsedErr.errors).toEqual(['line 3 column 12: unknown constant z'])

    const missingCheck = validateSmtLib2('(declare-const x Int)\n(assert (> x 0))')
    expect(missingCheck.valid).toBe(false)
    expect(missingCheck.findings[0]?.code).toBe('SMT_MISSING_CHECK_SAT')
  })

  it('validates CPLEX LP/MIP models and parses HiGHS, SCIP, and OR-Tools outputs', () => {
    const lp = [
      '\\ 0-1 knapsack MIP',
      'Maximize',
      ' obj: 10 x1 + 14 x2 + 12 x3',
      'Subject To',
      ' cap: 4 x1 + 6 x2 + 5 x3 <= 10',
      'Binary',
      ' x1 x2 x3',
      'End',
    ].join('\n')

    const valid = validateLpMip(lp)
    expect(valid.valid).toBe(true)
    expect(valid.stats).toEqual({ sense: 'maximize', constraints: 1, binaryVars: 3, integerVars: 0 })

    const highsOut = [
      'Running HiGHS 1.9.0',
      'Model status      : Optimal',
      'Objective value   : 24',
      '# Columns 3',
      'x1 1',
      'x2 1',
      'x3 0',
    ].join('\n')
    const highsParsed = parseMipSolverOutput(highsOut)
    expect(highsParsed).toEqual({
      solver: 'highs',
      status: 'optimal',
      objective: 24,
      values: { x1: 1, x2: 1, x3: 0 },
    })

    const scipOut = [
      'SCIP Status        : problem is solved [optimal solution found]',
      'primal solution (original space):',
      'objective value: 24',
      'x1 1 (obj:10)',
      'x2 1 (obj:14)',
      'Statistics',
    ].join('\n')
    const scipParsed = parseMipSolverOutput(scipOut)
    expect(scipParsed).toEqual({
      solver: 'scip',
      status: 'optimal',
      objective: 24,
      values: { x1: 1, x2: 1 },
    })

    const ortoolsOut = [
      'OR-Tools CP-SAT summary',
      'Status: OPTIMAL',
      'Objective: 24',
      'x1 = 1',
      'x2 = 1',
      'x3 = 0',
    ].join('\n')
    const ortoolsParsed = parseMipSolverOutput(ortoolsOut)
    expect(ortoolsParsed).toEqual({
      solver: 'ortools',
      status: 'optimal',
      objective: 24,
      values: { x1: 1, x2: 1, x3: 0 },
    })

    const badLp = validateLpMip('Maximize\n x1\nSubject To\n bad_constraint\n')
    expect(badLp.valid).toBe(false)
    expect(badLp.findings.some(f => f.code === 'LP_MALFORMED_CONSTRAINT')).toBe(true)
    expect(badLp.findings.some(f => f.code === 'LP_MISSING_END')).toBe(true)

    expect(() => validateSolverModel('dimacs-cnf', 'p cnf 1 0\n', 4)).toThrow(AlgorithmsPackError)
  })
})
