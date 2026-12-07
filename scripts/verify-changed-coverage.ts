/**
 * Changed-line coverage check, run after the instrumented coverage run wrote
 * `coverage/coverage-final.json`.
 *
 * Scope: files matching Vitest's `coverage.include` and not `coverage.exclude`
 * (`packages/<group>/<package>/src`). Changed lines are the new-side lines that
 * `git diff` against the base adds or modifies, including uncommitted and
 * untracked files; every line of a new file counts. A pure deletion adds none.
 *
 * Rule: an uncovered statement or branch arm fails when its source range
 * overlaps a changed line. A branch arm without a range (an implicit `else`)
 * is judged on the first line of its branch. An uncovered function fails only
 * when its declaration lines (name through the line where its parameter list or
 * body starts) overlap a changed line, so a function is judged when it is new
 * or its declaration changed; its inner statements are judged on their own
 * lines and a one-line edit never requires the rest of a large body. Uncovered
 * code on untouched lines is not judged.
 *
 * Base: `--base <ref>`, else `ORSUS_COVERAGE_BASE_REF`, else `origin/$GITHUB_BASE_REF`
 * on a pull request run, else locally `origin/main`, then `main`. The base is the
 * merge base of that ref and `HEAD`, resolved once. The check throws, so the
 * process exits non-zero, when the clone is shallow, no base resolves, or the
 * report is missing, older than a changed source file, or lacks a changed file
 * that the scope measures.
 *
 * Usage: `tsx scripts/verify-changed-coverage.ts [--base <ref>]`.
 *
 * @module
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { matchesGlob, relative, resolve, sep } from 'node:path'

/** Environment variable naming the base ref or commit; `--base` overrides it. */
export const COVERAGE_BASE_ENV = 'ORSUS_COVERAGE_BASE_REF'

/** Repository-relative location of the report written by Vitest's `json` coverage reporter. */
export const COVERAGE_REPORT_PATH = 'coverage/coverage-final.json'

/** Uncovered items listed before the failure output elides the rest. */
const MAX_REPORTED_ITEMS = 200

/** Failure that cannot be attributed to uncovered code: base, git, or report problems. */
export class ChangedCoverageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ChangedCoverageError'
  }
}

/** Source set the check judges: Vitest's `coverage.include` and `coverage.exclude` globs. */
export interface CoverageScope {
  readonly include: readonly string[]
  readonly exclude: readonly string[]
}

/**
 * Whether Vitest measures a repository-relative path under the scope.
 * @param scope - the coverage include and exclude globs.
 * @param path - repository-relative path with `/` separators.
 * @returns true when the path matches an include glob and no exclude glob.
 */
export function isMeasured(scope: CoverageScope, path: string): boolean {
  return scope.include.some(glob => matchesGlob(path, glob)) && !scope.exclude.some(glob => matchesGlob(path, glob))
}

/** Added or modified line numbers (1-based, new side) per repository-relative path. */
export type ChangedLines = ReadonlyMap<string, ReadonlySet<number>>

/**
 * Parse `git diff --unified=0` output into the new-side lines each file adds or modifies.
 * A pure deletion contributes no line.
 * @param diff - unified diff text with zero context lines and no renames.
 * @returns changed lines per path.
 */
export function parseChangedLines(diff: string): Map<string, Set<number>> {
  const changed = new Map<string, Set<number>>()
  let current: Set<number> | undefined
  // Hunk body lines still to skip; a content line may itself start with `+++ `.
  let pending = 0
  for (const line of diff.split('\n')) {
    if (pending > 0) {
      if (!line.startsWith('\\')) pending -= 1
      continue
    }
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).split('\t')[0] ?? ''
      if (target === '/dev/null') {
        current = undefined
        continue
      }
      const path = target.startsWith('b/') ? target.slice(2) : target
      current = changed.get(path) ?? new Set<number>()
      changed.set(path, current)
      continue
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk === null || current === undefined) continue
    const removed = hunk[1] === undefined ? 1 : Number(hunk[1])
    const first = Number(hunk[2])
    const added = hunk[3] === undefined ? 1 : Number(hunk[3])
    for (let offset = 0; offset < added; offset += 1) current.add(first + offset)
    pending = removed + added
  }
  return changed
}

/** istanbul position; implicit branch arms carry an empty object. */
interface Position { readonly line?: number; readonly column?: number | null }

/** istanbul source range. */
interface Range { readonly start?: Position; readonly end?: Position }

/** One file of Vitest's `coverage-final.json` (istanbul format). */
export interface FileCoverage {
  readonly statementMap: Readonly<Record<string, Range>>
  readonly s: Readonly<Record<string, number>>
  readonly fnMap: Readonly<Record<string, { readonly name?: string; readonly decl?: Range; readonly loc?: Range }>>
  readonly f: Readonly<Record<string, number>>
  readonly branchMap: Readonly<Record<string, { readonly type?: string; readonly loc?: Range; readonly locations?: readonly Range[] }>>
  readonly b: Readonly<Record<string, readonly number[]>>
}

/** One uncovered statement, branch arm, or function that the change touches. */
export interface UncoveredItem {
  readonly line: number
  readonly kind: 'statement' | 'branch' | 'function'
  readonly detail: string
}

function usableLine(position: Position | undefined): number | undefined {
  const line = position?.line
  return typeof line === 'number' && Number.isFinite(line) && line >= 1 ? line : undefined
}

/**
 * First and last line of a range; the end falls back to the start line when absent.
 * @returns the line span, or undefined when the range has no usable start.
 */
function lineSpan(range: Range | undefined): readonly [number, number] | undefined {
  const start = usableLine(range?.start)
  if (start === undefined) return undefined
  return [start, Math.max(start, usableLine(range?.end) ?? start)]
}

function touches(changed: ReadonlySet<number>, span: readonly [number, number] | undefined): boolean {
  if (span === undefined) return false
  for (let line = span[0]; line <= span[1]; line += 1) if (changed.has(line)) return true
  return false
}

/**
 * Select the uncovered items a change touches in one file.
 *
 * - A statement or branch arm is judged when its source range overlaps a changed line.
 *   A branch arm without a range (an implicit `else`) is judged on the first line of its branch.
 * - A function is judged only when its declaration lines overlap a changed line: from the
 *   line of its name through the line where its body or parameter list starts. Statements
 *   inside the function are judged on their own lines, so a one-line edit in a large function
 *   does not require the rest of its body to be covered.
 * @param coverage - istanbul coverage of the file.
 * @param changed - added or modified lines of the file.
 * @returns uncovered items sorted by line.
 */
export function findUncoveredChanges(coverage: FileCoverage, changed: ReadonlySet<number>): UncoveredItem[] {
  const items: UncoveredItem[] = []
  for (const [id, range] of Object.entries(coverage.statementMap)) {
    const span = lineSpan(range)
    if (coverage.s[id] === 0 && span !== undefined && touches(changed, span)) {
      items.push({ line: span[0], kind: 'statement', detail: 'statement' })
    }
  }
  for (const [id, fn] of Object.entries(coverage.fnMap)) {
    if (coverage.f[id] !== 0) continue
    const decl = lineSpan(fn.decl) ?? lineSpan(fn.loc)
    if (decl === undefined) continue
    const header: readonly [number, number] = [decl[0], Math.max(decl[1], usableLine(fn.loc?.start) ?? decl[1])]
    if (touches(changed, header)) {
      items.push({ line: header[0], kind: 'function', detail: fn.name === undefined || fn.name === '' ? 'function' : `function ${fn.name}` })
    }
  }
  for (const [id, branch] of Object.entries(coverage.branchMap)) {
    const counts = coverage.b[id] ?? []
    const arms = branch.locations ?? []
    for (let arm = 0; arm < counts.length; arm += 1) {
      if (counts[arm] !== 0) continue
      const own = lineSpan(arms[arm])
      const owner = usableLine(branch.loc?.start)
      const span = own ?? (owner === undefined ? undefined : [owner, owner] as const)
      if (span !== undefined && touches(changed, span)) {
        items.push({ line: span[0], kind: 'branch', detail: `branch ${branch.type ?? 'arm'} arm ${arm + 1}/${counts.length}` })
      }
    }
  }
  return items.sort((left, right) => left.line - right.line || left.kind.localeCompare(right.kind))
}

/** Read access to git, injected so tests drive real repositories under any working directory. */
export type Git = (args: readonly string[]) => string

/**
 * Create a git runner for one repository.
 * @param root - repository working tree.
 * @returns a function returning stdout and throwing {@link ChangedCoverageError} on a non-zero exit.
 */
export function createGit(root: string): Git {
  return (args) => {
    const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
    if (result.error !== undefined) throw new ChangedCoverageError(`git ${args[0] ?? ''} could not run: ${result.error.message}`, { cause: result.error })
    if (result.status !== 0) throw new ChangedCoverageError(`git ${args.join(' ')} failed: ${result.stderr.trim()}`)
    return result.stdout
  }
}

/** The base the check compares against, resolved once. */
export interface ResolvedBase {
  /** The configured or defaulted ref. */
  readonly ref: string
  /** Merge base commit of `ref` and `HEAD`. */
  readonly commit: string
}

/**
 * Resolve the comparison base once.
 *
 * Precedence: `--base`, then `ORSUS_COVERAGE_BASE_REF`, then, on a GitHub pull request run,
 * `origin/$GITHUB_BASE_REF`, then locally the first resolvable of `origin/main` and `main`.
 * A configured ref has no fallback. The base is the merge base of the ref and `HEAD`.
 * @param git - git runner.
 * @param configured - value of `--base`, if given.
 * @param env - process environment.
 * @throws ChangedCoverageError when the clone is shallow, or no ref resolves, or no merge base exists.
 * @returns the ref and its merge base commit.
 */
export function resolveBase(git: Git, configured: string | undefined, env: NodeJS.ProcessEnv): ResolvedBase {
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    throw new ChangedCoverageError('the clone is shallow, so the merge base with the base ref is unreliable; fetch full history (actions/checkout fetch-depth: 0).')
  }
  const explicit = configured ?? (env[COVERAGE_BASE_ENV] === '' ? undefined : env[COVERAGE_BASE_ENV])
  const pullRequestBase = env['GITHUB_BASE_REF'] === undefined || env['GITHUB_BASE_REF'] === '' ? undefined : `origin/${env['GITHUB_BASE_REF']}`
  const candidates = explicit !== undefined ? [explicit] : pullRequestBase !== undefined ? [pullRequestBase] : ['origin/main', 'main']
  for (const ref of candidates) {
    let commit: string
    try {
      commit = git(['merge-base', ref, 'HEAD']).trim()
    } catch (error: unknown) {
      // The next candidate is tried; the last failure is reported below with the full candidate list.
      void error
      continue
    }
    return { ref, commit }
  }
  throw new ChangedCoverageError(`cannot resolve a merge base with ${candidates.map(ref => JSON.stringify(ref)).join(' or ')}; set ${COVERAGE_BASE_ENV} or pass --base <ref>, and fetch that ref's history.`)
}

/** Everything {@link runVerifyChangedCoverage} reads from its surroundings. */
export interface VerifyOptions {
  readonly root: string
  readonly scope: CoverageScope
  readonly argv: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly git: Git
  readonly log: (line: string) => void
  readonly error: (line: string) => void
}

function baseFromArgv(argv: readonly string[]): string | undefined {
  const index = argv.indexOf('--base')
  if (index < 0) return undefined
  const value = argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--')) throw new ChangedCoverageError('--base needs a ref or commit.')
  return value
}

function toRelative(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

function isFileCoverage(value: unknown): value is FileCoverage {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Partial<Record<keyof FileCoverage, unknown>>
  return (['statementMap', 's', 'fnMap', 'f', 'branchMap', 'b'] as const).every(key => typeof entry[key] === 'object' && entry[key] !== null)
}

function readReport(root: string): Map<string, FileCoverage> {
  const path = resolve(root, COVERAGE_REPORT_PATH)
  if (!existsSync(path)) throw new ChangedCoverageError(`${COVERAGE_REPORT_PATH} is missing; run the instrumented coverage run (pnpm run test:coverage) first.`)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error: unknown) {
    throw new ChangedCoverageError(`${COVERAGE_REPORT_PATH} is not valid JSON.`, { cause: error })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new ChangedCoverageError(`${COVERAGE_REPORT_PATH} must be a JSON object keyed by file.`)
  const report = new Map<string, FileCoverage>()
  for (const [file, coverage] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isFileCoverage(coverage)) throw new ChangedCoverageError(`${COVERAGE_REPORT_PATH}: entry for ${file} is not istanbul coverage data.`)
    report.set(toRelative(root, file), coverage)
  }
  return report
}

function collectChangedLines(git: Git, root: string, base: ResolvedBase, scope: CoverageScope): Map<string, Set<number>> {
  const measured = (path: string): boolean => isMeasured(scope, path)
  const diff = git(['diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-renames', '--diff-filter=AM', base.commit, '--', 'packages'])
  const changed = new Map([...parseChangedLines(diff)].filter(([path]) => measured(path)))
  for (const path of git(['ls-files', '--others', '--exclude-standard', '-z', '--', 'packages']).split('\0')) {
    if (path === '' || !measured(path)) continue
    const lines = readFileSync(resolve(root, path), 'utf8').split('\n')
    if (lines.at(-1) === '') lines.pop()
    changed.set(path, new Set(lines.map((_, index) => index + 1)))
  }
  return changed
}

/**
 * Run the check and print its verdict.
 * @param options - repository, scope, arguments, environment, git runner, and output sinks.
 * @throws ChangedCoverageError when the base cannot be resolved or the coverage data is missing,
 * stale, or lacks a changed measured source file.
 * @returns 0 when every changed item is covered, 1 when uncovered items are listed.
 */
export function runVerifyChangedCoverage(options: VerifyOptions): number {
  const { root, scope, env, git, log, error } = options
  const base = resolveBase(git, baseFromArgv(options.argv), env)
  const changed = collectChangedLines(git, root, base, scope)
  const label = `${base.ref} (merge base ${base.commit.slice(0, 10)})`
  if (changed.size === 0) {
    log(`changed-coverage: no measured source file changed since ${label}.`)
    return 0
  }
  const report = readReport(root)
  const reportTime = statSync(resolve(root, COVERAGE_REPORT_PATH)).mtimeMs
  const absent = [...changed.keys()].filter(path => !report.has(path))
  if (absent.length > 0) {
    throw new ChangedCoverageError(`changed source files are absent from ${COVERAGE_REPORT_PATH}, so their coverage is unknown (stale or partial run?): ${absent.join(', ')}`)
  }
  const newer = [...changed.keys()].filter(path => statSync(resolve(root, path)).mtimeMs > reportTime)
  if (newer.length > 0) {
    throw new ChangedCoverageError(`${COVERAGE_REPORT_PATH} is older than ${newer.join(', ')}; rerun the instrumented coverage run (pnpm run test:coverage).`)
  }
  const failures: string[] = []
  for (const [path, lines] of [...changed].sort(([left], [right]) => left.localeCompare(right))) {
    const coverage = report.get(path) as FileCoverage
    for (const item of findUncoveredChanges(coverage, lines)) failures.push(`${path}:${item.line} ${item.detail}`)
  }
  if (failures.length === 0) {
    log(`changed-coverage: ${changed.size} changed source file(s) since ${label} are covered.`)
    return 0
  }
  error(`changed-coverage: ${failures.length} uncovered item(s) on lines changed since ${label}:`)
  for (const line of failures.slice(0, MAX_REPORTED_ITEMS)) error(`  ${line}`)
  if (failures.length > MAX_REPORTED_ITEMS) error(`  ... and ${failures.length - MAX_REPORTED_ITEMS} more`)
  return 1
}

/* v8 ignore start -- process entry glue; runVerifyChangedCoverage carries the logic and its spec. */
if (import.meta.url === new URL(process.argv[1] ?? '', 'file:').href) {
  const root = resolve(import.meta.dirname, '..')
  try {
    const config = (await import('../vitest.config.ts')).default
    const coverage = config.test?.coverage
    const scope: CoverageScope = { include: coverage?.include ?? [], exclude: coverage?.exclude ?? [] }
    process.exitCode = runVerifyChangedCoverage({
      root, scope, argv: process.argv.slice(2), env: process.env, git: createGit(root), log: console.log, error: console.error,
    })
  } catch (error: unknown) {
    console.error(`changed-coverage: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
/* v8 ignore stop */
