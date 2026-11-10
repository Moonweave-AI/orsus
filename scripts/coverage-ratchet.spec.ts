import { existsSync } from 'node:fs'
import { matchesGlob, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CoverageRatchetError,
  assertValidRatchetRecord,
  coverageThresholds,
  describeRatchetViolation,
  parseCoverageSummary,
  ratchetEligiblePaths,
  verifyCoverageRatchet,
} from './coverage-ratchet.ts'
import type { CoverageMetrics, CoverageRatchetEntry, CoverageRatchetViolation } from './coverage-ratchet.ts'
import { coverageRatchetRecord } from './coverage-ratchet-record.ts'

const [first, second] = ratchetEligiblePaths as readonly [string, string]
const entry = (path: string, overrides: Partial<CoverageMetrics> = {}): CoverageRatchetEntry => ({
  path, statements: 90, branches: 80, functions: 85, lines: 90, ...overrides,
})
const full: CoverageMetrics = { statements: 100, branches: 100, functions: 100, lines: 100 }

describe('coverage ratchet record', () => {
  it('is valid', () => {
    assertValidRatchetRecord(coverageRatchetRecord)
  })

  it('only lists eligible paths that exist', () => {
    for (const { path } of coverageRatchetRecord) expect(existsSync(resolve(import.meta.dirname, '..', path))).toBe(true)
  })
})

describe('ratchetEligiblePaths', () => {
  it('is a frozen, sorted, duplicate-free list that contains every recorded path', () => {
    expect(ratchetEligiblePaths).toEqual([...new Set(ratchetEligiblePaths)].sort())
    for (const { path } of coverageRatchetRecord) expect(ratchetEligiblePaths).toContain(path)
  })

  it('names a new file as ineligible without listing the frozen paths', () => {
    const newFile = 'packages/client/ui-space/src/client/NewModule.tsx'
    expect(ratchetEligiblePaths).not.toContain(newFile)
    expect(() => { assertValidRatchetRecord([entry(newFile)]) }).toThrow(/eligible list is frozen; a new file stays at 100%/)
  })

  // Loaded by URL so the config's own typing issues stay out of this spec's program.
  const loadCoverage = async (): Promise<{ include: string[]; exclude: string[] }> => {
    const module = await import(new URL('../vitest.config.ts', import.meta.url).href) as {
      default: { test?: { coverage?: { include?: string[]; exclude?: string[] } } }
    }
    const coverage = module.default.test?.coverage
    return { include: coverage?.include ?? [], exclude: coverage?.exclude ?? [] }
  }

  it.each(ratchetEligiblePaths)('%s exists, is measured, and is not excluded', async (path) => {
    const { include, exclude } = await loadCoverage()
    expect(existsSync(resolve(import.meta.dirname, '..', path))).toBe(true)
    expect(include.some(glob => matchesGlob(path, glob))).toBe(true)
    expect(exclude.some(glob => matchesGlob(path, glob))).toBe(false)
  })
})

describe('assertValidRatchetRecord', () => {
  it('accepts eligible entries with floors below 100', () => {
    assertValidRatchetRecord([entry(first), entry(second)])
  })

  it.each([
    ['an ineligible path', [entry('packages/core/agent-loop/src/index.ts')], /not eligible/],
    ['a duplicate path', [entry(first), entry(first)], /duplicate entry/],
    ['a negative floor', [entry(first, { branches: -1 })], /branches floor/],
    ['a floor above 100', [entry(first, { lines: 101 })], /lines floor/],
    ['a non-finite floor', [entry(first, { functions: Number.NaN })], /functions floor/],
    ['an all-100 entry', [entry(first, full)], /remove the entry/],
  ])('rejects %s', (_name, record, message) => {
    expect(() => { assertValidRatchetRecord(record) }).toThrow(CoverageRatchetError)
    expect(() => { assertValidRatchetRecord(record) }).toThrow(message)
  })
})

describe('coverageThresholds', () => {
  it('is the plain per-file 100% gate for an empty record', () => {
    expect(coverageThresholds([])).toEqual({ perFile: true, ...full })
  })

  it('keeps unlisted files at 100% and gives listed files their floors', () => {
    expect(coverageThresholds([entry(first), entry(second, { lines: 70 })])).toEqual({
      perFile: true,
      [`!@(${first}|${second})`]: full,
      [first]: { statements: 90, branches: 80, functions: 85, lines: 90 },
      [second]: { statements: 90, branches: 80, functions: 85, lines: 70 },
    })
  })

  it('rejects an invalid record', () => {
    expect(() => { coverageThresholds([entry('elsewhere.ts')]) }).toThrow(CoverageRatchetError)
  })
})

describe('verifyCoverageRatchet', () => {
  const present = (): boolean => true
  const measured = (path: string, metrics: CoverageMetrics): Map<string, CoverageMetrics> => new Map([[path, metrics]])

  it('passes at or above the floors', () => {
    const summary = measured(first, { statements: 90, branches: 99.9, functions: 85, lines: 91 })
    expect(verifyCoverageRatchet([entry(first)], summary, present)).toEqual([])
  })

  it('reports every metric below its floor', () => {
    const summary = measured(first, { statements: 89.99, branches: 80, functions: 10, lines: 90 })
    expect(verifyCoverageRatchet([entry(first)], summary, present)).toEqual([
      { kind: 'below-floor', path: first, metric: 'statements', actual: 89.99, floor: 90 },
      { kind: 'below-floor', path: first, metric: 'functions', actual: 10, floor: 85 },
    ])
  })

  it('requires removing the entry once the file reaches 100%', () => {
    expect(verifyCoverageRatchet([entry(first)], measured(first, full), present)).toEqual([{ kind: 'reached-full', path: first }])
  })

  it('reports a listed path that no longer exists, before looking at the report', () => {
    expect(verifyCoverageRatchet([entry(first)], new Map(), () => false)).toEqual([{ kind: 'missing-file', path: first }])
  })

  it('reports a listed file the report does not measure', () => {
    expect(verifyCoverageRatchet([entry(first)], new Map(), present)).toEqual([{ kind: 'unmeasured', path: first }])
  })

  it('passes an empty record', () => {
    expect(verifyCoverageRatchet([], new Map(), present)).toEqual([])
  })
})

describe('describeRatchetViolation', () => {
  it.each<[CoverageRatchetViolation, RegExp]>([
    [{ kind: 'below-floor', path: first, metric: 'lines', actual: 1, floor: 2 }, /lines coverage 1% is below its ratchet floor 2%/],
    [{ kind: 'reached-full', path: first }, /remove its entry/],
    [{ kind: 'missing-file', path: first }, /no longer exists/],
    [{ kind: 'unmeasured', path: first }, /absent from the coverage report/],
  ])('names the file and action for %j', (violation, message) => {
    const text = describeRatchetViolation(violation)
    expect(text).toContain(first)
    expect(text).toMatch(message)
  })
})

describe('parseCoverageSummary', () => {
  const metric = (pct: number): { pct: number } => ({ pct })
  const row = { statements: metric(1), branches: metric(2), functions: metric(3), lines: metric(4) }

  it('keys files by repository-relative POSIX path and drops the total row', () => {
    const text = JSON.stringify({ total: row, '/repo/a/b.ts': row, 'C:\\repo\\c.ts': row, '/elsewhere/d.ts': row })
    expect([...parseCoverageSummary(text, '/repo').keys()]).toEqual(['a/b.ts', 'C:/repo/c.ts', '/elsewhere/d.ts'])
    expect([...parseCoverageSummary(text, 'C:\\repo\\').keys()]).toContain('c.ts')
    expect(parseCoverageSummary(text, '/repo').get('a/b.ts')).toEqual({ statements: 1, branches: 2, functions: 3, lines: 4 })
  })

  it('rejects invalid JSON, non-objects, and rows without numeric percentages', () => {
    expect(() => { parseCoverageSummary('{', '/repo') }).toThrow(/not valid JSON/)
    expect(() => { parseCoverageSummary('null', '/repo') }).toThrow(/JSON object/)
    expect(() => { parseCoverageSummary('3', '/repo') }).toThrow(/JSON object/)
    expect(() => { parseCoverageSummary(JSON.stringify({ '/repo/a.ts': 1 }), '/repo') }).toThrow(/a\.ts lacks a numeric statements\.pct/)
    expect(() => { parseCoverageSummary(JSON.stringify({ '/repo/a.ts': { ...row, lines: { pct: 'Unknown' } } }), '/repo') }).toThrow(/lines\.pct/)
  })
})
