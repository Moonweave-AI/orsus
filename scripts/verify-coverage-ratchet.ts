/**
 * CLI for the coverage ratchet (coverage-ratchet.ts). Run after the
 * instrumented coverage gate wrote `coverage/coverage-summary.json`.
 *
 *   tsx scripts/verify-coverage-ratchet.ts             verify the record against the report
 *   tsx scripts/verify-coverage-ratchet.ts --record P  print an entry for each path P
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assertValidRatchetRecord, describeRatchetViolation, parseCoverageSummary, verifyCoverageRatchet } from './coverage-ratchet.ts'
import { coverageRatchetRecord } from './coverage-ratchet-record.ts'
import type { CoverageRatchetEntry, CoverageSummaryByPath } from './coverage-ratchet.ts'

/** Repository-relative location of the report written by the `json-summary` reporter. */
export const COVERAGE_SUMMARY_PATH = 'coverage/coverage-summary.json'

/**
 * Run the verifier or the `--record` printer.
 * @param record - Ratchet entries to enforce.
 * @param argv - Arguments after the script name.
 * @param root - Absolute repository root.
 * @param log - Sink for stdout lines.
 * @param error - Sink for stderr lines.
 * @returns the process exit code.
 */
export function runVerifyCoverageRatchet(
  record: readonly CoverageRatchetEntry[],
  argv: readonly string[],
  root: string,
  log: (line: string) => void,
  error: (line: string) => void,
): number {
  assertValidRatchetRecord(record)
  const recordIndex = argv.indexOf('--record')
  if (record.length === 0 && recordIndex < 0) {
    log('coverage-ratchet: record is empty; every file stays at 100%.')
    return 0
  }
  const summaryFile = join(root, COVERAGE_SUMMARY_PATH)
  if (!existsSync(summaryFile)) {
    error(`coverage-ratchet: ${COVERAGE_SUMMARY_PATH} is missing; run the instrumented coverage gate first.`)
    return 1
  }
  const summary = parseCoverageSummary(readFileSync(summaryFile, 'utf8'), root)
  if (recordIndex >= 0) return printEntries(argv.slice(recordIndex + 1), summary, log, error)
  const violations = verifyCoverageRatchet(record, summary, path => existsSync(join(root, path)))
  for (const violation of violations) error(`coverage-ratchet: ${describeRatchetViolation(violation)}`)
  if (violations.length === 0) log(`coverage-ratchet: ${String(record.length)} listed file(s) meet their floors.`)
  return violations.length === 0 ? 0 : 1
}

function printEntries(
  paths: readonly string[],
  summary: CoverageSummaryByPath,
  log: (line: string) => void,
  error: (line: string) => void,
): number {
  let code = 0
  for (const path of paths) {
    const metrics = summary.get(path)
    if (metrics === undefined) {
      error(`coverage-ratchet: ${path} is absent from the coverage report.`)
      code = 1
      continue
    }
    const { statements, branches, functions, lines } = metrics
    log(`  { path: '${path}', statements: ${String(statements)}, branches: ${String(branches)}, functions: ${String(functions)}, lines: ${String(lines)} },`)
  }
  return code
}

/* v8 ignore next 3 -- process entry glue; runVerifyCoverageRatchet carries the logic and its spec. */
if (import.meta.main) {
  process.exitCode = runVerifyCoverageRatchet(coverageRatchetRecord, process.argv.slice(2), resolve(import.meta.dirname, '..'), console.log, console.error)
}
