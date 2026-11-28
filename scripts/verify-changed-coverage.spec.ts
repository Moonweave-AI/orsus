import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  COVERAGE_BASE_ENV,
  COVERAGE_REPORT_PATH,
  ChangedCoverageError,
  createGit,
  findUncoveredChanges,
  isMeasured,
  parseChangedLines,
  resolveBase,
  runVerifyChangedCoverage,
} from './verify-changed-coverage.ts'
import type { CoverageScope, FileCoverage } from './verify-changed-coverage.ts'

const scope: CoverageScope = { include: ['packages/*/*/src/**/*.{ts,tsx}'], exclude: ['packages/*/*/src/types.ts'] }
const SOURCE = 'packages/g/p/src/a.ts'
const range = (start: number, end = start): { start: { line: number; column: number }; end: { line: number; column: number } } => ({
  start: { line: start, column: 0 }, end: { line: end, column: 10 },
})
const emptyCoverage: FileCoverage = { statementMap: {}, s: {}, fnMap: {}, f: {}, branchMap: {}, b: {} }

describe('parseChangedLines', () => {
  it('collects new-side lines of added and modified hunks and ignores pure deletions', () => {
    const diff = [
      'diff --git a/x.ts b/x.ts',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -3 +3,2 @@',
      '-old',
      '+new one',
      '+new two',
      '@@ -9,2 +10,0 @@',
      '-gone',
      '-gone',
      '@@ -20,0 +21 @@',
      '+added',
      'diff --git a/gone.ts b/gone.ts',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-x',
    ].join('\n')
    expect([...parseChangedLines(diff)]).toEqual([['x.ts', new Set([3, 4, 21])]])
  })

  it('reads an added line that itself starts with +++ as content, not a file header', () => {
    const diff = ['+++ b/x.ts', '@@ -1 +1 @@', '-a', '++++ b/other', '\\ No newline at end of file'].join('\n')
    expect([...parseChangedLines(diff)]).toEqual([['x.ts', new Set([1])]])
  })
})

describe('isMeasured', () => {
  it('applies include and exclude globs', () => {
    expect(isMeasured(scope, SOURCE)).toBe(true)
    expect(isMeasured(scope, 'packages/g/p/src/types.ts')).toBe(false)
    expect(isMeasured(scope, 'packages/g/p/tests/a.spec.ts')).toBe(false)
  })
})

describe('findUncoveredChanges', () => {
  const coverage: FileCoverage = {
    statementMap: { 0: range(5, 9), 1: range(6), 2: range(7), 3: range(20) },
    s: { 0: 1, 1: 0, 2: 1, 3: 0 },
    fnMap: {
      0: { name: 'big', decl: range(4), loc: { start: { line: 4, column: 10 }, end: { line: 30, column: 1 } } },
      1: { name: 'multi', decl: range(40), loc: { start: { line: 42, column: 0 }, end: { line: 50, column: 1 } } },
    },
    f: { 0: 0, 1: 0 },
    branchMap: {
      0: { type: 'if', loc: range(12), locations: [range(12), { start: {}, end: {} }] },
      1: { type: 'binary-expr', loc: range(15), locations: [range(15), range(16, 17)] },
    },
    b: { 0: [1, 0], 1: [1, 0] },
  }
  const kinds = (changed: number[]): string[] => findUncoveredChanges(coverage, new Set(changed)).map(item => `${item.line}:${item.detail}`)

  it('judges statements on their own lines, not by the enclosing function body', () => {
    expect(kinds([7])).toEqual([])
    expect(kinds([6])).toEqual(['6:statement'])
  })

  it('flags a multi-line statement when any of its lines changed', () => {
    const multi: FileCoverage = { ...emptyCoverage, statementMap: { 0: range(10, 14) }, s: { 0: 0 } }
    expect(findUncoveredChanges(multi, new Set([13])).map(item => item.line)).toEqual([10])
    expect(findUncoveredChanges(multi, new Set([15]))).toEqual([])
  })

  it('flags an uncovered function only when its declaration lines changed', () => {
    expect(kinds([10])).toEqual([])
    expect(kinds([4])).toEqual(['4:function big'])
    expect(kinds([42])).toEqual(['40:function multi'])
    expect(kinds([41])).toEqual(['40:function multi'])
  })

  it('flags an uncovered branch arm by its range and an implicit arm by its branch line', () => {
    expect(kinds([12])).toEqual(['12:branch if arm 2/2'])
    expect(kinds([17])).toEqual(['16:branch binary-expr arm 2/2'])
    expect(kinds([16])).toEqual(['16:branch binary-expr arm 2/2'])
    expect(kinds([13])).toEqual([])
  })

  it('reports nothing for untouched uncovered code', () => {
    expect(kinds([100])).toEqual([])
  })
})

describe('runVerifyChangedCoverage', () => {
  let root: string
  let out: string[]
  let err: string[]

  const git = (...args: string[]): void => {
    const result = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    })
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  }
  const write = (path: string, lines: number): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), Array.from({ length: lines }, (_, index) => `line ${index + 1}`).join('\n') + '\n')
  }
  const commit = (message: string): void => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
  }
  const report = (files: Record<string, Partial<FileCoverage>>, ageMs = -10_000): void => {
    const path = join(root, COVERAGE_REPORT_PATH)
    mkdirSync(dirname(path), { recursive: true })
    const entries = Object.entries(files).map(([file, data]) => [join(root, file), { ...emptyCoverage, ...data }])
    writeFileSync(path, JSON.stringify(Object.fromEntries(entries)))
    const time = new Date(Date.now() - ageMs)
    utimesSync(path, time, time)
  }
  const stmt = (lines: Array<[number, number]>): Partial<FileCoverage> => ({
    statementMap: Object.fromEntries(lines.map(([line], index) => [index, range(line)])),
    s: Object.fromEntries(lines.map(([, hits], index) => [index, hits])),
  })
  const run = (argv: string[] = [], env: NodeJS.ProcessEnv = {}): number =>
    runVerifyChangedCoverage({ root, scope, argv, env, git: createGit(root), log: line => out.push(line), error: line => err.push(line) })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'changed-coverage-'))
    out = []
    err = []
    git('init', '-q', '-b', 'main')
    write(SOURCE, 10)
    write('packages/g/p/tests/a.spec.ts', 3)
    commit('base')
    git('checkout', '-q', '-b', 'feature')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('passes when nothing measured changed', () => {
    write('packages/g/p/tests/b.spec.ts', 2)
    write('packages/g/p/src/types.ts', 4)
    expect(run(['--base', 'main'])).toBe(0)
    expect(out.join('\n')).toContain('no measured source file changed')
  })

  it('fails on an uncovered added line, listing file:line and kind', () => {
    write(SOURCE, 12)
    commit('add lines')
    report({ [SOURCE]: stmt([[3, 0], [11, 0], [12, 1]]) })
    expect(run(['--base', 'main'])).toBe(1)
    expect(err.join('\n')).toContain(`${SOURCE}:11 statement`)
    expect(err.join('\n')).not.toContain(`${SOURCE}:3 `)
  })

  it('includes uncommitted working-tree changes', () => {
    write(SOURCE, 11)
    report({ [SOURCE]: stmt([[11, 0]]) }, -10_000)
    expect(run(['--base', 'main'])).toBe(1)
    expect(err.join('\n')).toContain(`${SOURCE}:11 statement`)
  })

  it('fails on an uncovered new file and counts all of its lines', () => {
    write('packages/g/p/src/new.ts', 3)
    commit('new file')
    report({ [SOURCE]: emptyCoverage, 'packages/g/p/src/new.ts': stmt([[1, 1], [3, 0]]) })
    expect(run(['--base', 'main'])).toBe(1)
    expect(err.join('\n')).toContain('packages/g/p/src/new.ts:3 statement')
  })

  it('fails on an uncovered new untracked file', () => {
    write('packages/g/p/src/untracked.ts', 2)
    report({ 'packages/g/p/src/untracked.ts': stmt([[2, 0]]) })
    expect(run(['--base', 'main'])).toBe(1)
    expect(err.join('\n')).toContain('packages/g/p/src/untracked.ts:2 statement')
  })

  it('fails on an uncovered branch arm of a modified line', () => {
    writeFileSync(join(root, SOURCE), readFileSync(join(root, SOURCE), 'utf8').split('\n').map((line, index) => (index === 4 ? 'changed' : line)).join('\n'))
    commit('modify line 5')
    report({
      [SOURCE]: {
        branchMap: { 0: { type: 'if', loc: range(5), locations: [range(5), { start: {}, end: {} }] } },
        b: { 0: [3, 0] },
      },
    })
    expect(run(['--base', 'main'])).toBe(1)
    expect(err.join('\n')).toContain(`${SOURCE}:5 branch if arm 2/2`)
  })

  it('passes when only untouched code is uncovered', () => {
    write(SOURCE, 12)
    commit('append')
    report({ [SOURCE]: stmt([[2, 0], [11, 1], [12, 1]]) })
    expect(run(['--base', 'main'])).toBe(0)
    expect(out.join('\n')).toContain('covered')
  })

  it('fails when a changed measured file is absent from the coverage data', () => {
    write(SOURCE, 12)
    commit('append')
    report({ 'packages/g/p/src/other.ts': stmt([[1, 1]]) })
    expect(() => run(['--base', 'main'])).toThrow(/absent from coverage\/coverage-final\.json.*packages\/g\/p\/src\/a\.ts/)
  })

  it('fails when the coverage data is missing or older than a changed source file', () => {
    write(SOURCE, 12)
    commit('append')
    expect(() => run(['--base', 'main'])).toThrow(/is missing/)
    report({ [SOURCE]: stmt([[11, 1]]) }, 3_600_000)
    expect(() => run(['--base', 'main'])).toThrow(/is older than/)
  })

  it('fails when the base cannot be resolved', () => {
    write(SOURCE, 12)
    commit('append')
    report({ [SOURCE]: stmt([[11, 1]]) })
    expect(() => run(['--base', 'no-such-ref'])).toThrow(ChangedCoverageError)
    expect(() => run([], { [COVERAGE_BASE_ENV]: 'no-such-ref' })).toThrow(/cannot resolve a merge base with "no-such-ref"/)
  })

  it('fails in a shallow clone', () => {
    write(SOURCE, 12)
    commit('append')
    const clone = join(root, '..', `${root.split('/').at(-1) ?? 'x'}-shallow`)
    try {
      const result = spawnSync('git', ['clone', '-q', '--depth', '1', `file://${root}`, clone], { encoding: 'utf8' })
      expect(result.status).toBe(0)
      expect(() => resolveBase(createGit(clone), 'main', {})).toThrow(/shallow/)
    } finally {
      rmSync(clone, { recursive: true, force: true })
    }
  })

  it('defaults to the pull request target branch, then to main', () => {
    const git2 = createGit(root)
    expect(resolveBase(git2, undefined, {}).ref).toBe('main')
    expect(() => resolveBase(git2, undefined, { GITHUB_BASE_REF: 'release' })).toThrow(/"origin\/release"/)
  })

  it('elides output beyond the reporting cap', () => {
    write(SOURCE, 400)
    commit('many')
    report({ [SOURCE]: stmt(Array.from({ length: 300 }, (_, index) => [11 + index, 0] as [number, number])) })
    expect(run(['--base', 'main'])).toBe(1)
    expect(err.at(-1)).toBe('  ... and 100 more')
  })
})
