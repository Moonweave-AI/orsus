/**
 * Coverage ratchet: files listed in the checked-in record
 * (coverage-ratchet-record.ts) meet recorded per-file floors instead of 100%
 * and fail on any decrease; every unlisted file stays at 100%. Vitest enforces
 * the floors and the 100% bar through `coverageThresholds`; `verifyCoverageRatchet`
 * checks what thresholds cannot: a listed file that reached 100% (entry must be
 * removed), a listed path that no longer exists, and a listed file the report
 * does not measure.
 */

import type { CoverageOptions } from 'vitest/node'

/** Coverage metrics a ratchet entry records, in report order. */
export const RATCHET_METRICS = ['statements', 'branches', 'functions', 'lines'] as const

/** One coverage metric name. */
export type RatchetMetric = typeof RATCHET_METRICS[number]

/**
 * Repository-relative paths allowed to hold a ratchet entry. Widening this
 * list is an owner decision, not a lane decision.
 */
export const ratchetEligiblePaths: readonly string[] = [
  'packages/api/space-controller/src/index.ts',
  'packages/client/ui-space/src/client/SpacePage.tsx',
  'packages/client/ui-space/src/client/store.ts',
  'packages/workspace/space/src/index.ts',
]

/** One ratchet entry: a file and its per-metric floors in percent. */
export type CoverageRatchetEntry = {
  /** Repository-relative POSIX path of a measured file under `packages/*\/*\/src`. */
  readonly path: string
} & { readonly [metric in RatchetMetric]: number }

/** Coverage percentages of one measured file, as Vitest's `json-summary` reports them. */
export type CoverageMetrics = { readonly [metric in RatchetMetric]: number }

/** Measured per-file coverage keyed by repository-relative POSIX path. */
export type CoverageSummaryByPath = ReadonlyMap<string, CoverageMetrics>

/** Vitest `coverage.thresholds`: global keys plus one glob key per ratchet group. */
export type RatchetThresholds = NonNullable<CoverageOptions['thresholds']>

/** Failure for a ratchet record or coverage summary that cannot be interpreted. */
export class CoverageRatchetError extends Error {
  /** Create an error whose message names the offending record entry or file. */
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CoverageRatchetError'
  }
}

/** One way a measured run violates the ratchet. */
export type CoverageRatchetViolation =
  | { readonly kind: 'below-floor'; readonly path: string; readonly metric: RatchetMetric; readonly actual: number; readonly floor: number }
  | { readonly kind: 'reached-full'; readonly path: string }
  | { readonly kind: 'missing-file'; readonly path: string }
  | { readonly kind: 'unmeasured'; readonly path: string }

function isFull(metrics: CoverageMetrics): boolean {
  return RATCHET_METRICS.every(metric => metrics[metric] === 100)
}

/**
 * Validate a ratchet record: eligible, unique paths; floors in [0, 100]; and
 * at least one floor below 100 per entry (an all-100 entry is a stale entry).
 * @param record - Entries to validate.
 * @throws CoverageRatchetError naming the first invalid entry.
 */
export function assertValidRatchetRecord(record: readonly CoverageRatchetEntry[]): void {
  const seen = new Set<string>()
  for (const entry of record) {
    if (!ratchetEligiblePaths.includes(entry.path)) {
      throw new CoverageRatchetError(`coverage ratchet: ${entry.path} is not eligible for a ratchet entry (eligible: ${ratchetEligiblePaths.join(', ')}).`)
    }
    if (seen.has(entry.path)) throw new CoverageRatchetError(`coverage ratchet: duplicate entry for ${entry.path}.`)
    seen.add(entry.path)
    for (const metric of RATCHET_METRICS) {
      const floor = entry[metric]
      if (!Number.isFinite(floor) || floor < 0 || floor > 100) {
        throw new CoverageRatchetError(`coverage ratchet: ${entry.path} ${metric} floor must be a number in [0, 100], got ${String(floor)}.`)
      }
    }
    if (isFull(entry)) {
      throw new CoverageRatchetError(`coverage ratchet: ${entry.path} records 100% on every metric; remove the entry.`)
    }
  }
}

/**
 * Build Vitest `coverage.thresholds` for a record. With an empty record this
 * is the plain per-file 100% gate. Otherwise the global level is replaced by
 * a negated extglob (`!@(a|b)`; a one-item brace set is not a set) selecting every unlisted file at 100%, plus one glob per
 * listed file at its floors (Vitest counts glob-matched files in the global
 * level too, so the global level cannot be kept).
 * @param record - Validated ratchet entries.
 * @returns the threshold object for `coverage.thresholds`.
 */
export function coverageThresholds(record: readonly CoverageRatchetEntry[]): RatchetThresholds {
  assertValidRatchetRecord(record)
  const full: CoverageMetrics = { statements: 100, branches: 100, functions: 100, lines: 100 }
  if (record.length === 0) return { perFile: true, ...full }
  const thresholds: Record<string, CoverageMetrics | boolean> = {
    perFile: true,
    [`!@(${record.map(entry => entry.path).join('|')})`]: full,
  }
  for (const entry of record) {
    thresholds[entry.path] = {
      statements: entry.statements,
      branches: entry.branches,
      functions: entry.functions,
      lines: entry.lines,
    }
  }
  return thresholds
}

/**
 * Check a measured run against the record.
 * @param record - Validated ratchet entries.
 * @param summary - Measured per-file coverage keyed by repository-relative path.
 * @param exists - Whether a repository-relative path exists on disk.
 * @returns every violation, in record order; empty when the ratchet holds.
 */
export function verifyCoverageRatchet(
  record: readonly CoverageRatchetEntry[],
  summary: CoverageSummaryByPath,
  exists: (path: string) => boolean,
): CoverageRatchetViolation[] {
  const violations: CoverageRatchetViolation[] = []
  for (const entry of record) {
    if (!exists(entry.path)) {
      violations.push({ kind: 'missing-file', path: entry.path })
      continue
    }
    const actual = summary.get(entry.path)
    if (actual === undefined) {
      violations.push({ kind: 'unmeasured', path: entry.path })
      continue
    }
    if (isFull(actual)) {
      violations.push({ kind: 'reached-full', path: entry.path })
      continue
    }
    for (const metric of RATCHET_METRICS) {
      if (actual[metric] < entry[metric]) {
        violations.push({ kind: 'below-floor', path: entry.path, metric, actual: actual[metric], floor: entry[metric] })
      }
    }
  }
  return violations
}

/** Report text per violation kind; the mapped type makes the table exhaustive at compile time. */
const violationMessages: { readonly [kind in CoverageRatchetViolation['kind']]: (violation: Extract<CoverageRatchetViolation, { kind: kind }>) => string } = {
  'below-floor': violation => `${violation.path}: ${violation.metric} coverage ${String(violation.actual)}% is below its ratchet floor ${String(violation.floor)}%; restore the coverage (never lower the floor).`,
  'reached-full': violation => `${violation.path}: reached 100% on every metric; remove its entry from scripts/coverage-ratchet-record.ts.`,
  'missing-file': violation => `${violation.path}: listed in scripts/coverage-ratchet-record.ts but no longer exists; remove its entry.`,
  unmeasured: violation => `${violation.path}: listed in scripts/coverage-ratchet-record.ts but absent from the coverage report; check coverage.include/exclude in vitest.config.ts.`,
}

/**
 * Render one violation as an actionable report line.
 * @param violation - The violation to render.
 * @returns a single-line message naming the file and the required action.
 */
export function describeRatchetViolation(violation: CoverageRatchetViolation): string {
  const render = violationMessages[violation.kind] as (violation: CoverageRatchetViolation) => string
  return render(violation)
}

/**
 * Parse Vitest's `json-summary` coverage report into per-file metrics.
 * @param text - Contents of `coverage/coverage-summary.json`.
 * @param root - Absolute repository root; file keys are made relative to it.
 * @returns metrics keyed by repository-relative POSIX path (the `total` key is dropped).
 * @throws CoverageRatchetError when the text is not a coverage summary.
 */
export function parseCoverageSummary(text: string, root: string): CoverageSummaryByPath {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new CoverageRatchetError('coverage ratchet: coverage summary is not valid JSON.', { cause: error })
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new CoverageRatchetError('coverage ratchet: coverage summary must be a JSON object.')
  }
  const prefix = `${root.replaceAll('\\', '/').replace(/\/+$/, '')}/`
  const result = new Map<string, CoverageMetrics>()
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'total') continue
    const normalized = key.replaceAll('\\', '/')
    const path = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized
    result.set(path, readMetrics(path, value))
  }
  return result
}

function readMetrics(path: string, value: unknown): CoverageMetrics {
  const metrics: Partial<Record<RatchetMetric, number>> = {}
  for (const metric of RATCHET_METRICS) {
    const pct = typeof value === 'object' && value !== null
      ? (value as Partial<Record<RatchetMetric, { pct?: unknown }>>)[metric]?.pct
      : undefined
    if (typeof pct !== 'number') throw new CoverageRatchetError(`coverage ratchet: coverage summary entry for ${path} lacks a numeric ${metric}.pct.`)
    metrics[metric] = pct
  }
  return metrics as CoverageMetrics
}
