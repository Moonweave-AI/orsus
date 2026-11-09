import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ratchetEligiblePaths } from './coverage-ratchet.ts'
import type { CoverageRatchetEntry } from './coverage-ratchet.ts'
import { COVERAGE_SUMMARY_PATH, runVerifyCoverageRatchet } from './verify-coverage-ratchet.ts'

const [path] = ratchetEligiblePaths as readonly [string]
const record: CoverageRatchetEntry[] = [{ path, statements: 90, branches: 80, functions: 85, lines: 90 }]
const row = (pct: number): Record<string, { pct: number }> => ({
  statements: { pct }, branches: { pct }, functions: { pct }, lines: { pct },
})

const INPUT = 'vitest.config.ts'
let root: string
let out: string[]
let err: string[]
const run = (argv: string[], entries: readonly CoverageRatchetEntry[] = record): number =>
  runVerifyCoverageRatchet(entries, argv, root, [INPUT], line => out.push(line), line => err.push(line))
const writeSummary = (pct: number): void => {
  mkdirSync(dirname(join(root, COVERAGE_SUMMARY_PATH)), { recursive: true })
  writeFileSync(join(root, INPUT), '')
  writeFileSync(join(root, COVERAGE_SUMMARY_PATH), JSON.stringify({ total: row(pct), [join(root, path)]: row(pct) }))
}
const writeSource = (): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), '')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coverage-ratchet-'))
  out = []
  err = []
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('runVerifyCoverageRatchet', () => {
  it('passes without a report when the record is empty', () => {
    expect(run([], [])).toBe(0)
    expect(out.join('\n')).toContain('record is empty')
  })

  it('fails when the report is missing', () => {
    expect(run([])).toBe(1)
    expect(err.join('\n')).toContain('is missing')
  })

  it('passes when listed files meet their floors', () => {
    writeSource()
    writeSummary(95)
    expect(run([])).toBe(0)
    expect(out.join('\n')).toContain('1 listed file(s) meet their floors')
  })

  it('fails on a decrease, a full file, and a vanished file', () => {
    writeSource()
    writeSummary(50)
    expect(run([])).toBe(1)
    expect(err.join('\n')).toContain('below its ratchet floor')
    writeSummary(100)
    err.length = 0
    expect(run([])).toBe(1)
    expect(err.join('\n')).toContain('remove its entry')
    rmSync(join(root, path))
    err.length = 0
    expect(run([])).toBe(1)
    expect(err.join('\n')).toContain('no longer exists')
  })

  it('rejects an invalid record before reading the report', () => {
    expect(() => run([], [{ ...record[0] as CoverageRatchetEntry, path: 'elsewhere.ts' }])).toThrow(/not eligible/)
  })

  it('refuses a report older than a watched input', () => {
    writeSource()
    writeSummary(95)
    const old = new Date(Date.now() - 60_000)
    utimesSync(join(root, COVERAGE_SUMMARY_PATH), old, old)
    expect(run([])).toBe(1)
    expect(err.join('\n')).toContain(`older than ${INPUT}`)
  })

  it('prints entries for --record, even with an empty record', () => {
    writeSummary(87.5)
    expect(run(['--record', path], [])).toBe(0)
    expect(out).toEqual([`  { path: '${path}', statements: 87.5, branches: 87.5, functions: 87.5, lines: 87.5 },`])
  })

  it('reports --record paths absent from the report', () => {
    writeSummary(87.5)
    expect(run(['--record', 'nope.ts'])).toBe(1)
    expect(err.join('\n')).toContain('nope.ts is absent')
  })
})
