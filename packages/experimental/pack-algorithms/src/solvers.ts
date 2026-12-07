/**
 * Solver model validators and deterministic output parsers for SAT (DIMACS CNF — Kissat, CaDiCaL),
 * SMT (SMT-LIB2 — Z3), and LP/MIP (CPLEX LP — HiGHS, SCIP, OR-Tools).
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/solvers
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { AlgorithmsPackError } from './errors.ts'

/** Supported solver model input formats. */
export type SolverModelFormat = 'dimacs-cnf' | 'smt-lib2' | 'lp-mip'

/** Supported SAT solver identifiers. */
export type SatSolverKind = 'kissat' | 'cadical' | 'auto'

/** Supported LP/MIP solver identifiers. */
export type MipSolverKind = 'highs' | 'scip' | 'ortools' | 'auto'

/** One diagnostic finding produced while validating a solver model. */
export interface SolverDiagnostic {
  /** Stable diagnostic code. */
  readonly code: string
  /** Concrete description of the error or warning. */
  readonly message: string
  /** Optional 1-based line number in the model text. */
  readonly line?: number | undefined
}

/** Validation summary for a DIMACS CNF, SMT-LIB2, or LP/MIP model. */
export interface SolverValidationResult {
  /** `true` only when zero findings were reported. */
  readonly valid: boolean
  /** Model format checked. */
  readonly format: SolverModelFormat
  /** Parsed structural counts for auditability. */
  readonly stats: Readonly<Record<string, number | string>>
  /** Validation diagnostics; empty when `valid` is `true`. */
  readonly findings: readonly SolverDiagnostic[]
}

/** Parsed SAT solver output from Kissat or CaDiCaL. */
export interface SatSolverResult {
  /** Solver family reported or detected. */
  readonly solver: 'kissat' | 'cadical' | 'unknown'
  /** Satisfiability status parsed from `s ...` lines. */
  readonly status: 'satisfiable' | 'unsatisfiable' | 'unknown'
  /** Boolean variable assignment parsed from `v ...` lines (1-based variable id -> truth value). */
  readonly assignment: Readonly<Record<number, boolean>>
  /** Optional conflicts count parsed from comment statistics. */
  readonly conflicts?: number | undefined
  /** Optional process time in seconds parsed from comment statistics. */
  readonly processTimeSeconds?: number | undefined
}

/** Result of independently verifying a variable assignment against a DIMACS CNF formula. */
export interface DimacsVerificationResult {
  /** `true` when the CNF is valid and every clause has at least one satisfied literal. */
  readonly satisfied: boolean
  /** Total clauses checked. */
  readonly totalClauses: number
  /** Zero-based indices of clauses violated by the assignment. */
  readonly unsatisfiedClauses: readonly number[]
}

/** Parsed SMT solver output from Z3. */
export interface SmtSolverResult {
  /** Solver status parsed from `sat`, `unsat`, `unknown`, or error output. */
  readonly status: 'sat' | 'unsat' | 'unknown' | 'error'
  /** Variable/constant bindings parsed from `(define-fun name () Sort value)`. */
  readonly model: Readonly<Record<string, string>>
  /** Unsat core labels when `(get-unsat-core)` output is present. */
  readonly unsatCore: readonly string[]
  /** Error messages reported via `(error "...")`. */
  readonly errors: readonly string[]
}

/** Parsed LP/MIP solver output from HiGHS, SCIP, or OR-Tools. */
export interface MipSolverResult {
  /** Solver family reported or detected. */
  readonly solver: 'highs' | 'scip' | 'ortools' | 'unknown'
  /** Optimization outcome. */
  readonly status: 'optimal' | 'feasible' | 'infeasible' | 'unbounded' | 'unknown'
  /** Optimal or incumbent objective value, when present. */
  readonly objective?: number | undefined
  /** Primal variable values keyed by variable name. */
  readonly values: Readonly<Record<string, number>>
}

const DEFAULT_MAX_SOLVER_BYTES = 4_194_304

function checkByteBudget(text: string, maxBytes: number): void {
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new AlgorithmsPackError('maxBytes must be a positive integer', 'ALGORITHMS_SOLVER_INVALID')
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > maxBytes) {
    throw new AlgorithmsPackError(`solver input (${bytes} bytes) exceeds limit of ${maxBytes} bytes`, 'ALGORITHMS_SOLVER_INVALID')
  }
}

interface ParsedDimacs {
  readonly variables: number
  readonly declaredClauses: number
  readonly clauses: readonly (readonly number[])[]
  readonly findings: readonly SolverDiagnostic[]
}

function parseDimacsInternal(text: string): ParsedDimacs {
  const findings: SolverDiagnostic[] = []
  let variables = 0
  let declaredClauses = 0
  let headerSeen = false
  const clauses: number[][] = []
  let currentClause: number[] = []

  const lines = text.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1
    const trimmed = (lines[idx] ?? '').trim()
    if (trimmed.length === 0 || trimmed.startsWith('c ') || trimmed === 'c') continue
    if (trimmed === '%') break

    if (trimmed.startsWith('p ')) {
      if (headerSeen) {
        findings.push({ code: 'DIMACS_DUPLICATE_HEADER', message: 'duplicate DIMACS problem header', line: lineNum })
        continue
      }
      const match = /^p\s+cnf\s+(\d+)\s+(\d+)$/.exec(trimmed)
      if (match === null) {
        findings.push({ code: 'DIMACS_BAD_HEADER', message: 'expected header format "p cnf <vars> <clauses>"', line: lineNum })
        continue
      }
      variables = Number(match[1])
      declaredClauses = Number(match[2])
      headerSeen = true
      continue
    }

    if (!headerSeen) {
      findings.push({ code: 'DIMACS_MISSING_HEADER', message: 'clause literal appeared before "p cnf" header', line: lineNum })
      continue
    }

    const tokens = trimmed.split(/\s+/)
    for (const token of tokens) {
      if (!/^-?\d+$/.test(token)) {
        findings.push({ code: 'DIMACS_BAD_LITERAL', message: `non-integer literal token "${token}"`, line: lineNum })
        continue
      }
      const lit = Number(token)
      if (lit === 0) {
        if (currentClause.length === 0) {
          findings.push({ code: 'DIMACS_EMPTY_CLAUSE', message: 'empty clause terminator "0" found', line: lineNum })
        }
        clauses.push(currentClause)
        currentClause = []
      } else {
        const absLit = Math.abs(lit)
        if (absLit > variables) {
          findings.push({
            code: 'DIMACS_VAR_OUT_OF_RANGE',
            message: `literal ${lit} exceeds declared variable count ${variables}`,
            line: lineNum,
          })
        }
        currentClause.push(lit)
      }
    }
  }

  if (!headerSeen) {
    findings.push({ code: 'DIMACS_MISSING_HEADER', message: 'missing "p cnf <vars> <clauses>" header' })
  }
  if (currentClause.length > 0) {
    findings.push({ code: 'DIMACS_UNTERMINATED_CLAUSE', message: 'final clause is missing its trailing 0 terminator' })
  }
  if (headerSeen && clauses.length !== declaredClauses) {
    findings.push({
      code: 'DIMACS_CLAUSE_COUNT_MISMATCH',
      message: `declared ${declaredClauses} clauses in header but parsed ${clauses.length}`,
    })
  }

  return { variables, declaredClauses, clauses, findings }
}

/**
 * Validate a DIMACS CNF model prior to running Kissat or CaDiCaL.
 * @param text - DIMACS CNF source text.
 * @param maxBytes - maximum input size in UTF-8 bytes.
 * @returns validation result with variable, clause, and literal counts.
 * @throws AlgorithmsPackError `ALGORITHMS_SOLVER_INVALID` when `text` exceeds `maxBytes`.
 */
export function validateDimacsCnf(text: string, maxBytes = DEFAULT_MAX_SOLVER_BYTES): SolverValidationResult {
  checkByteBudget(text, maxBytes)
  const parsed = parseDimacsInternal(text)
  const literals = parsed.clauses.reduce((sum, clause) => sum + clause.length, 0)
  return {
    valid: parsed.findings.length === 0,
    format: 'dimacs-cnf',
    stats: {
      variables: parsed.variables,
      declaredClauses: parsed.declaredClauses,
      parsedClauses: parsed.clauses.length,
      literals,
    },
    findings: parsed.findings,
  }
}

/**
 * Validate an SMT-LIB2 script prior to running Z3: verifies balanced S-expressions, presence of `(check-sat)`,
 * and summarizes declarations, assertions, and logic.
 * @param text - SMT-LIB2 script text.
 * @param maxBytes - maximum input size in UTF-8 bytes.
 * @returns validation result and script statistics.
 * @throws AlgorithmsPackError `ALGORITHMS_SOLVER_INVALID` when `text` exceeds `maxBytes`.
 */
export function validateSmtLib2(text: string, maxBytes = DEFAULT_MAX_SOLVER_BYTES): SolverValidationResult {
  checkByteBudget(text, maxBytes)
  const findings: SolverDiagnostic[] = []
  let depth = 0
  let inString = false
  let inQuotedSymbol = false
  let inComment = false
  let line = 1
  const topCommands: string[] = []
  let currentCommand = ''
  let capturingCommand = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? ''
    if (ch === '\n') {
      line += 1
      inComment = false
      continue
    }
    if (inComment) continue
    if (inString) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          i += 1
        } else {
          inString = false
        }
      }
      continue
    }
    if (inQuotedSymbol) {
      if (ch === '|') inQuotedSymbol = false
      continue
    }
    if (ch === ';') {
      inComment = true
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '|') {
      inQuotedSymbol = true
      continue
    }
    if (ch === '(') {
      depth += 1
      if (depth === 1) {
        currentCommand = ''
        capturingCommand = true
      } else {
        capturingCommand = false
      }
      continue
    }
    if (ch === ')') {
      if (capturingCommand && currentCommand.length > 0) {
        topCommands.push(currentCommand)
        capturingCommand = false
      }
      depth -= 1
      if (depth < 0) {
        findings.push({ code: 'SMT_UNBALANCED_CLOSE', message: 'unexpected closing parenthesis ")"', line })
        depth = 0
      }
      continue
    }
    if (capturingCommand) {
      if (/\s/.test(ch)) {
        if (currentCommand.length > 0) {
          topCommands.push(currentCommand)
          capturingCommand = false
        }
      } else {
        currentCommand += ch
      }
    }
  }

  if (inString) findings.push({ code: 'SMT_UNTERMINATED_STRING', message: 'unterminated string literal' })
  if (inQuotedSymbol) findings.push({ code: 'SMT_UNTERMINATED_SYMBOL', message: 'unterminated quoted symbol "|...|"' })
  if (depth !== 0) findings.push({ code: 'SMT_UNBALANCED_OPEN', message: `${depth} unclosed opening parenthesis(es)` })

  const hasCheckSat = topCommands.some(cmd => cmd === 'check-sat' || cmd === 'check-sat-assuming')
  if (!hasCheckSat) {
    findings.push({ code: 'SMT_MISSING_CHECK_SAT', message: 'SMT-LIB2 script contains no (check-sat) command' })
  }

  const assertions = topCommands.filter(cmd => cmd === 'assert').length
  const declarations = topCommands.filter(cmd => cmd === 'declare-const' || cmd === 'declare-fun' || cmd === 'declare-sort').length
  const logicMatch = /\(\s*set-logic\s+([A-Za-z0-9_]+)\s*\)/.exec(text)

  return {
    valid: findings.length === 0,
    format: 'smt-lib2',
    stats: {
      commands: topCommands.length,
      assertions,
      declarations,
      logic: logicMatch?.[1] ?? 'UNSPECIFIED',
    },
    findings,
  }
}

/**
 * Validate a CPLEX LP / MIP formulation prior to running HiGHS, SCIP, or OR-Tools.
 * @param text - CPLEX LP formulation text.
 * @param maxBytes - maximum input size in UTF-8 bytes.
 * @returns validation result with objective sense, constraint count, and variable section counts.
 * @throws AlgorithmsPackError `ALGORITHMS_SOLVER_INVALID` when `text` exceeds `maxBytes`.
 */
export function validateLpMip(text: string, maxBytes = DEFAULT_MAX_SOLVER_BYTES): SolverValidationResult {
  checkByteBudget(text, maxBytes)
  const findings: SolverDiagnostic[] = []
  type Section = 'none' | 'objective' | 'constraints' | 'bounds' | 'general' | 'binary' | 'end'
  let section: Section = 'none'
  let sense: 'minimize' | 'maximize' | 'unknown' = 'unknown'
  let objectiveLines = 0
  let constraints = 0
  let binaryVars = 0
  let integerVars = 0
  let sawEnd = false

  const lines = text.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1
    const withoutComment = (lines[idx] ?? '').replace(/\\.*$/, '').trim()
    if (withoutComment.length === 0) continue

    const lower = withoutComment.toLowerCase()
    if (lower === 'minimize' || lower === 'min' || lower === 'minimum') {
      section = 'objective'
      sense = 'minimize'
      continue
    }
    if (lower === 'maximize' || lower === 'max' || lower === 'maximum') {
      section = 'objective'
      sense = 'maximize'
      continue
    }
    if (lower === 'subject to' || lower === 'such that' || lower === 's.t.' || lower === 'st') {
      section = 'constraints'
      continue
    }
    if (lower === 'bounds' || lower === 'bound') {
      section = 'bounds'
      continue
    }
    if (lower === 'general' || lower === 'generals' || lower === 'gen' || lower === 'integer' || lower === 'integers') {
      section = 'general'
      continue
    }
    if (lower === 'binary' || lower === 'binaries' || lower === 'bin') {
      section = 'binary'
      continue
    }
    if (lower === 'end') {
      section = 'end'
      sawEnd = true
      continue
    }

    switch (section) {
      case 'none':
        findings.push({ code: 'LP_BEFORE_OBJECTIVE', message: 'content appeared before Minimize/Maximize objective header', line: lineNum })
        break
      case 'objective':
        objectiveLines += 1
        break
      case 'constraints': {
        const match = /(<=|>=|=)\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.exec(withoutComment)
        if (match === null) {
          findings.push({ code: 'LP_MALFORMED_CONSTRAINT', message: 'constraint line must end with <=, >=, or = followed by a numeric RHS', line: lineNum })
        } else {
          constraints += 1
        }
        break
      }
      case 'bounds':
        break
      case 'general':
        integerVars += withoutComment.split(/\s+/).filter(Boolean).length
        break
      case 'binary':
        binaryVars += withoutComment.split(/\s+/).filter(Boolean).length
        break
      case 'end':
        findings.push({ code: 'LP_AFTER_END', message: 'unexpected content after End marker', line: lineNum })
        break
      default:
        assertNever(section, 'validateLpMip')
    }
  }

  if (sense === 'unknown') {
    findings.push({ code: 'LP_MISSING_OBJECTIVE', message: 'missing Minimize or Maximize section' })
  } else if (objectiveLines === 0) {
    findings.push({ code: 'LP_EMPTY_OBJECTIVE', message: 'objective section contains no expression' })
  }
  if (!sawEnd) {
    findings.push({ code: 'LP_MISSING_END', message: 'LP/MIP formulation is missing trailing "End" line' })
  }

  return {
    valid: findings.length === 0,
    format: 'lp-mip',
    stats: {
      sense,
      constraints,
      binaryVars,
      integerVars,
    },
    findings,
  }
}

/**
 * Validate a solver model in DIMACS CNF, SMT-LIB2, or CPLEX LP/MIP format.
 * @param format - solver model format discriminant.
 * @param text - raw model source text.
 * @param maxBytes - maximum input size in UTF-8 bytes.
 * @returns structured validation summary with findings.
 * @throws AlgorithmsPackError `ALGORITHMS_SOLVER_INVALID` when `text` exceeds `maxBytes`.
 */
export function validateSolverModel(
  format: SolverModelFormat,
  text: string,
  maxBytes = DEFAULT_MAX_SOLVER_BYTES,
): SolverValidationResult {
  switch (format) {
    case 'dimacs-cnf':
      return validateDimacsCnf(text, maxBytes)
    case 'smt-lib2':
      return validateSmtLib2(text, maxBytes)
    case 'lp-mip':
      return validateLpMip(text, maxBytes)
    default:
      return assertNever(format, 'validateSolverModel')
  }
}

/**
 * Parse SAT Competition output from Kissat or CaDiCaL (`s SATISFIABLE`/`s UNSATISFIABLE` and `v ... 0` model lines).
 * @param text - raw stdout from Kissat or CaDiCaL.
 * @param solver - explicit solver name or `'auto'` to detect from banner comments.
 * @returns structured SAT status, variable assignment map, and optional telemetry.
 */
export function parseSatSolverOutput(text: string, solver: SatSolverKind = 'auto'): SatSolverResult {
  let detected: 'kissat' | 'cadical' | 'unknown' = solver === 'auto' ? 'unknown' : solver
  let status: SatSolverResult['status'] = 'unknown'
  const assignment: Record<number, boolean> = {}
  let conflicts: number | undefined
  let processTimeSeconds: number | undefined

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue

    if (detected === 'unknown' && line.startsWith('c')) {
      if (/\bkissat\b/i.test(line)) detected = 'kissat'
      else if (/\bcadical\b/i.test(line)) detected = 'cadical'
    }

    if (line.startsWith('s ')) {
      const verdict = line.slice(2).trim().toUpperCase()
      if (verdict === 'SATISFIABLE') status = 'satisfiable'
      else if (verdict === 'UNSATISFIABLE') status = 'unsatisfiable'
      else if (verdict === 'UNKNOWN') status = 'unknown'
      continue
    }

    if (line.startsWith('v ')) {
      const tokens = line.slice(2).trim().split(/\s+/)
      for (const token of tokens) {
        if (!/^-?\d+$/.test(token)) continue
        const lit = Number(token)
        if (lit === 0) break
        assignment[Math.abs(lit)] = lit > 0
      }
      continue
    }

    const conflictMatch = /^c\s+conflicts:\s*(\d+)/i.exec(line)
    if (conflictMatch?.[1] !== undefined) conflicts = Number(conflictMatch[1])

    const timeMatch = /^c\s+(?:process-time|total process time).*?(\d+(?:\.\d+)?)\s*seconds/i.exec(line)
    if (timeMatch?.[1] !== undefined) processTimeSeconds = Number(timeMatch[1])
  }

  return {
    solver: detected,
    status,
    assignment,
    ...(conflicts === undefined ? {} : { conflicts }),
    ...(processTimeSeconds === undefined ? {} : { processTimeSeconds }),
  }
}

/**
 * Independently check a variable assignment against every clause in a DIMACS CNF formula.
 * @param cnfText - DIMACS CNF source text.
 * @param assignment - map from 1-based variable id to Boolean truth value.
 * @returns satisfaction verdict and zero-based indices of any unsatisfied clauses.
 * @throws AlgorithmsPackError `ALGORITHMS_SOLVER_INVALID` when the CNF text itself is malformed.
 */
export function verifyDimacsModel(
  cnfText: string,
  assignment: Readonly<Record<number, boolean>>,
): DimacsVerificationResult {
  const parsed = parseDimacsInternal(cnfText)
  if (parsed.findings.length > 0) {
    throw new AlgorithmsPackError(`cannot verify model against invalid DIMACS CNF: ${parsed.findings[0]?.message ?? 'malformed'}`, 'ALGORITHMS_SOLVER_INVALID')
  }
  const unsatisfiedClauses: number[] = []
  for (let idx = 0; idx < parsed.clauses.length; idx += 1) {
    const clause = parsed.clauses[idx] ?? []
    const ok = clause.some((lit) => {
      const val = assignment[Math.abs(lit)]
      if (val === undefined) return false
      return lit > 0 ? val : !val
    })
    if (!ok) unsatisfiedClauses.push(idx)
  }
  return {
    satisfied: unsatisfiedClauses.length === 0,
    totalClauses: parsed.clauses.length,
    unsatisfiedClauses,
  }
}

/**
 * Parse Z3 SMT-LIB2 output (`sat`/`unsat`/`unknown`, `(define-fun ...)` model bindings, unsat core, and errors).
 * @param text - raw stdout/stderr from Z3.
 * @returns structured SMT verdict, variable bindings, unsat core, and errors.
 */
export function parseSmtSolverOutput(text: string): SmtSolverResult {
  let status: SmtSolverResult['status'] = 'unknown'
  const model: Record<string, string> = {}
  const unsatCore: string[] = []
  const errors: string[] = []

  for (const match of text.matchAll(/\(\s*error\s+"([^"]*)"\s*\)/g)) {
    if (match[1] !== undefined) errors.push(match[1])
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === 'sat') status = 'sat'
    else if (line === 'unsat') status = 'unsat'
    else if (line === 'unknown' && status === 'unknown') status = 'unknown'
  }

  if (errors.length > 0 && status === 'unknown') {
    status = 'error'
  }

  const defineStart = /\(\s*define-fun\s+([^\s()]+)\s+\(\s*\)\s+([^\s()]+|\([^)]+\))\s+/g
  for (const match of text.matchAll(defineStart)) {
    const name = match[1]?.trim()
    const matchStart = match.index
    if (name === undefined) continue
    let cursor = matchStart + match[0].length
    let depth = 1
    let inString = false
    const valueStart = cursor
    while (cursor < text.length && depth > 0) {
      const ch = text[cursor] ?? ''
      if (inString) {
        if (ch === '"') {
          if (text[cursor + 1] === '"') cursor += 1
          else inString = false
        }
      } else if (ch === '"') {
        inString = true
      } else if (ch === '(') {
        depth += 1
      } else if (ch === ')') {
        depth -= 1
        if (depth === 0) break
      }
      cursor += 1
    }
    if (depth === 0) {
      const rawVal = text.slice(valueStart, cursor).trim()
      // Normalize negative integers written as `(- 5)` to `-5`.
      const negMatch = /^\(\s*-\s+(\d+(?:\.\d+)?)\s*\)$/.exec(rawVal)
      model[name] = negMatch?.[1] !== undefined ? `-${negMatch[1]}` : rawVal.replace(/\s+/g, ' ')
    }
  }

  if (status === 'unsat') {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    const unsatIndex = lines.indexOf('unsat')
    const nextLine = unsatIndex >= 0 ? lines[unsatIndex + 1] : undefined
    if (nextLine !== undefined && nextLine.startsWith('(') && nextLine.endsWith(')') && !nextLine.startsWith('(error')) {
      const inner = nextLine.slice(1, -1).trim()
      if (inner.length > 0) {
        for (const label of inner.split(/\s+/)) unsatCore.push(label)
      }
    }
  }

  return { status, model, unsatCore, errors }
}

/**
 * Parse LP/MIP solver output from HiGHS, SCIP, or OR-Tools into a unified structured result.
 * @param text - raw stdout from HiGHS, SCIP, or an OR-Tools script.
 * @param solver - explicit solver kind or `'auto'` to infer from solver banners.
 * @returns optimization status, objective value when solved, and primal variable values.
 */
export function parseMipSolverOutput(text: string, solver: MipSolverKind = 'auto'): MipSolverResult {
  let detected: 'highs' | 'scip' | 'ortools' | 'unknown' = solver === 'auto' ? 'unknown' : solver
  if (detected === 'unknown') {
    if (/\bHiGHS\b|Model status\s*:/i.test(text)) detected = 'highs'
    else if (/\bSCIP Status\b/i.test(text)) detected = 'scip'
    else if (/\bOR-Tools\b|\bCP-SAT\b|^Status:\s*(?:OPTIMAL|FEASIBLE|INFEASIBLE|UNBOUNDED)/im.test(text)) detected = 'ortools'
  }

  let status: MipSolverResult['status'] = 'unknown'
  let objective: number | undefined
  const values: Record<string, number> = {}

  const lines = text.split(/\r?\n/)
  let inHighsColumns = false
  let inScipPrimal = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0) {
      inHighsColumns = false
      continue
    }

    // Status extraction across HiGHS, SCIP, and OR-Tools.
    const statusMatch = /^(?:Model status|SCIP Status|Status)\s*:\s*(.+)$/i.exec(line)
    if (statusMatch?.[1] !== undefined) {
      const rawStatus = statusMatch[1].toLowerCase()
      if (rawStatus.includes('optimal')) status = 'optimal'
      else if (rawStatus.includes('infeasible')) status = 'infeasible'
      else if (rawStatus.includes('unbounded')) status = 'unbounded'
      else if (rawStatus.includes('feasible')) status = 'feasible'
      continue
    }

    // Objective extraction across HiGHS, SCIP, and OR-Tools.
    const objMatch = /^(?:Objective value|Objective|Primal Bound)\s*:\s*([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i.exec(line)
    if (objMatch?.[1] !== undefined) {
      objective = Number(objMatch[1])
      continue
    }

    if (/^# Columns\b/i.test(line)) {
      inHighsColumns = true
      continue
    }
    if (/^primal solution/i.test(line)) {
      inScipPrimal = true
      continue
    }
    if (/^Statistics\b/i.test(line)) {
      inScipPrimal = false
      continue
    }

    if (inHighsColumns) {
      const colMatch = /^([A-Za-z_][A-Za-z0-9_[\].]*)\s+([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.exec(line)
      if (colMatch?.[1] !== undefined && colMatch[2] !== undefined) {
        values[colMatch[1]] = Number(colMatch[2])
      }
      continue
    }

    if (inScipPrimal) {
      if (line.startsWith('objective value:')) {
        const scipObj = /objective value:\s*([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i.exec(line)
        if (scipObj?.[1] !== undefined) objective = Number(scipObj[1])
        continue
      }
      const scipVar = /^([A-Za-z_][A-Za-z0-9_[\].]*)\s+([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s+\(obj:/.exec(line)
      if (scipVar?.[1] !== undefined && scipVar[2] !== undefined) {
        values[scipVar[1]] = Number(scipVar[2])
      }
      continue
    }

    // Generic `x1 = 3` or `var x1 = 3` lines (OR-Tools / custom solver summaries).
    const varMatch = /^(?:var\s+)?([A-Za-z_][A-Za-z0-9_[\].]*)\s*=\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.exec(line)
    if (varMatch?.[1] !== undefined && varMatch[2] !== undefined) {
      values[varMatch[1]] = Number(varMatch[2])
    }
  }

  return {
    solver: detected,
    status,
    ...(objective === undefined ? {} : { objective }),
    values,
  }
}
