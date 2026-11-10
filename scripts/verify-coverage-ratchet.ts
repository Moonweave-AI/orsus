/**
 * CLI for the coverage ratchet (coverage-ratchet.ts). Run after the
 * instrumented coverage gate wrote `coverage/coverage-summary.json`. A report
 * older than `vitest.config.ts` or the record is refused; the check cannot
 * see source or spec edits, so it is not proof the report covers the current tree.
 *
 *   tsx scripts/verify-coverage-ratchet.ts             verify the record against the report
 *   tsx scripts/verify-coverage-ratchet.ts --record P  print an entry for each path P
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assertValidRatchetRecord, describeRatchetViolation, parseCoverageSummary, verifyCoverageRatchet } from './coverage-ratchet.ts'
import { coverageRatchetRecord } from './coverage-ratchet-record.ts'
import type { CoverageRatchetEntry, CoverageSummaryByPath } from './coverage-ratchet.ts'

/** Repository-relative location of the report written by the `json-summary` reporter. */
export const COVERAGE_SUMMARY_PATH = 'coverage/coverage-summary.json'

/** Repository-relative files whose change invalidates an earlier report: the thresholds and the record. */
export const COVERAGE_RATCHET_INPUTS: readonly string[] = ['vitest.config.ts', 'scripts/coverage-ratchet-record.ts']

/**
 * Run the verifier or the `--record` printer.
 * @param record - Ratchet entries to enforce.
 * @param argv - Arguments after the script name.
 * @param root - Absolute repository root.
 * @param inputs - Repository-relative files; a report older than any of them is refused as stale.
 * @param log - Sink for stdout lines.
 * @param error - Sink for stderr lines.
 * @returns the process exit code.
 */
export function runVerifyCoverageRatchet(
  record: readonly CoverageRatchetEntry[],
  argv: readonly string[],
  root: string,
  inputs: readonly string[],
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
  const reportTime = statSync(summaryFile).mtimeMs
  const newer = inputs.find(input => statSync(join(root, input)).mtimeMs > reportTime)
  if (newer !== undefined) {
    error(`coverage-ratchet: ${COVERAGE_SUMMARY_PATH} is older than ${newer}; rerun the instrumented coverage gate (pnpm run test:coverage) first.`)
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
  process.exitCode = runVerifyCoverageRatchet(coverageRatchetRecord, process.argv.slice(2), resolve(import.meta.dirname, '..'), COVERAGE_RATCHET_INPUTS, console.log, console.error)
}
