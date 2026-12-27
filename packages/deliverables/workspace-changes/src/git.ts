/** Git working-tree snapshots, tree diffs, and ignore checks through the subprocess capability. */
import { copyFile, lstat, mkdir, mkdtemp, rename, rm, utimes } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { parseNumstat, type NumstatEntry } from './numstat.ts'
import { canonicalPath, isInside, toPosix } from './paths.ts'

/** Milliseconds a git child gets to exit after termination starts; a fixed lifecycle constant. */
const TERMINATE_GRACE_MS = 2_000
/** Retained stderr tail for diagnostics. */
const STDERR_TAIL_BYTES = 16 * 1024

/**
 * Settings every command runs under, above repository configuration. A
 * repository can name programs in its configuration, and a confined agent may
 * have written the repository, so hooks, the filesystem monitor, implicit bare
 * repositories, and every transport are off. Git hands command-line and
 * environment settings to the git processes it starts in submodules.
 */
const SAFE_CONFIG = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit']
/** An empty protocol allow list outranks `protocol.*.allow`, and lazy fetch would start a transport. */
const SAFE_ENV = { GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' }
/** Name, inside the private directory, of the index the last finished snapshot left. */
const KEPT_INDEX = 'last-index'

/** Settled git command facts; a nonzero exit is a result, not an exception. */
export interface GitRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  /** True when stdout exceeded the output cap and lost its head. */
  truncated: boolean
}

/** Per-command spawn facts. */
export interface GitRunOptions {
  cwd: string
  env?: Readonly<Record<string, string>> | undefined
  stdin?: string | undefined
  /** In-memory stdout cap for this command, replacing the runner's `outputMaxBytes`. */
  maxBytes?: number | undefined
  signal: AbortSignal
}

/** Bounds every git command runs under. */
export interface GitLimits {
  /** Milliseconds before a command is terminated. */
  timeoutMs: number
  /** In-memory stdout cap in bytes. */
  outputMaxBytes: number
  /** Commands running at the same time; a further one waits. Omitted, none waits. */
  maxConcurrent?: number | undefined
}

/** Runs one resolved git executable with scrubbed environment, timeout, and bounded output. */
export class GitRunner {
  private running = 0
  private readonly waiting: (() => void)[] = []

  constructor(
    private readonly subprocess: SubprocessRuntime,
    private readonly executable: string,
    private readonly limits: GitLimits,
  ) {}

  /**
   * Run `git <args>` to completion, once fewer than `maxConcurrent` other commands run.
   * @param args - git arguments; never shell-interpreted.
   * @param options - working directory, extra environment, stdin data, and cancellation.
   * @returns exit facts and collected output.
   * @throws when the command times out, is aborted, or cannot spawn.
   */
  async run(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
    await this.takeSlot(args, options.signal)
    try {
      return await this.spawn(args, options)
    } finally {
      const next = this.waiting.shift()
      if (next === undefined) this.running--
      else next()
    }
  }

  /** Occupy one of the concurrent command slots; a finishing command hands its slot to the oldest waiter. */
  private takeSlot(args: readonly string[], signal: AbortSignal): Promise<void> {
    if (this.running < (this.limits.maxConcurrent ?? Infinity)) {
      this.running++
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const granted = (): void => {
        signal.removeEventListener('abort', aborted)
        resolve()
      }
      const aborted = (): void => {
        this.waiting.splice(this.waiting.indexOf(granted), 1)
        reject(new Error(`git ${args.join(' ')} was aborted`))
      }
      if (signal.aborted) {
        reject(new Error(`git ${args.join(' ')} was aborted`))
        return
      }
      this.waiting.push(granted)
      signal.addEventListener('abort', aborted, { once: true })
    })
  }

  private async spawn(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
    const timeout = AbortSignal.timeout(this.limits.timeoutMs)
    const signal = AbortSignal.any([options.signal, timeout])
    const handle = this.subprocess.spawn({
      argv: [this.executable, ...SAFE_CONFIG, ...args],
      cwd: options.cwd,
      stdio: {
        stdin: options.stdin === undefined ? 'ignore' : { data: options.stdin },
        stdout: { maxBytes: options.maxBytes ?? this.limits.outputMaxBytes },
        stderr: { maxBytes: STDERR_TAIL_BYTES },
      },
      graceMs: TERMINATE_GRACE_MS,
      signal,
      // The subprocess credential scrub removes ambient GIT_CONFIG_KEY_n entries.
      env: { GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...SAFE_ENV, ...options.env },
    })
    const outcome = await handle.done
    if (signal.aborted) {
      throw new Error(`git ${args.join(' ')} ${timeout.aborted ? `timed out after ${this.limits.timeoutMs}ms` : 'was aborted'}`)
    }
    /* v8 ignore start -- collect-mode stdio always yields both readers. */
    const stdout = handle.collected.stdout?.readFrom(0) ?? { text: '', lossy: false }
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    /* v8 ignore stop */
    return { exitCode: outcome.exitCode, stdout: stdout.text, stderr, truncated: stdout.lossy }
  }
}

/**
 * Reject a failed command with its stderr.
 * @param result - settled command facts.
 * @param what - command description for the error message.
 * @returns the same result when it exited zero.
 */
function ok(result: GitRunResult, what: string): GitRunResult {
  if (result.exitCode !== 0) throw new Error(`${what} failed: ${result.stderr.trim()}`)
  return result
}

/** The repository enclosing a Session working directory and the private directory its snapshots write to. */
export interface GitWorkspace {
  /** Repository top-level directory, the root every diff path is relative to. */
  root: string
  /** Absolute git directory holding the repository's index. */
  gitDir: string
  /** Private directory holding the snapshot object store and each snapshot's scratch index. */
  scratch: string
  /** Environment that routes object writes to the private store and object reads through the repository's store. */
  env: Readonly<Record<string, string>>
  /** Work-tree paths a snapshot must skip: the private directory when a temporary root lies inside the work tree. */
  excludes: readonly string[]
  /** Identity of the repository's index that the kept index started from; absent while there is no kept index. */
  keptFrom?: string | undefined
}

/** Whether a filesystem error names a missing path. */
function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

/**
 * Locate the repository enclosing a working directory and prepare the private
 * directory its snapshots write to. The repository's own object store is
 * attached read-only as an alternate, so snapshots read committed content from
 * it and write nothing into it. A private directory that lies inside the work
 * tree, as a temporary root under the workspace does, is excluded from every
 * snapshot. A directory outside any repository yields null; any other git
 * failure throws.
 * @param git - command runner.
 * @param cwd - absolute Session working directory.
 * @param scratch - yields the private directory for snapshot objects and scratch indexes; called only for a located repository.
 * @param signal - cancellation.
 * @returns the repository, or null when the directory is not inside one.
 */
export async function locateGitWorkspace(
  git: GitRunner, cwd: string, scratch: () => Promise<string>, signal: AbortSignal,
): Promise<GitWorkspace | null> {
  const found = await git.run(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-path', 'objects'], { cwd, signal })
  if (found.exitCode === 128 && /not a git repository/i.test(found.stderr)) return null
  const lines = ok(found, 'git rev-parse').stdout.split('\n').map(line => resolve(cwd, line))
  const [root, gitDir, repositoryObjects] = lines as [string, string, string]
  // git reports the canonical root; compare the private directory in the same spelling.
  const directory = await canonicalPath(await scratch())
  const objects = join(directory, 'objects')
  await mkdir(objects, { recursive: true })
  const excludes = isInside(root, directory) ? [toPosix(relative(root, directory))] : []
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects }
  return { root, gitDir, scratch: directory, env, excludes }
}

/**
 * Collect the filter drivers and configured hooks that the repository at
 * `directory` and the repositories nested in its index name. `git add` runs the
 * filters of a nested repository when it checks that repository for changes.
 */
async function collectConfiguredPrograms(
  git: GitRunner, directory: string, found: { filters: Set<string>; hooks: Set<string> },
  env: Readonly<Record<string, string>> | undefined, signal: AbortSignal,
): Promise<void> {
  const configured = await git.run(['config', '--null', '--name-only', '--get-regexp', '^(filter|hook)\\.'], { cwd: directory, signal })
  if (configured.exitCode !== 1) ok(configured, `git config in ${directory}`)
  if (configured.truncated) throw new Error(`git config in ${directory} exceeded the configured output cap`)
  for (const key of configured.stdout.split('\0')) {
    const first = key.indexOf('.')
    const last = key.lastIndexOf('.')
    if (last > first) (key.startsWith('filter.') ? found.filters : found.hooks).add(key.slice(first + 1, last))
  }
  const listed = ok(await git.run(['ls-files', '-z', '--stage'], { cwd: directory, env, signal }), 'git ls-files')
  // A partial listing could omit a nested repository whose programs would then run.
  if (listed.truncated) throw new Error(`git ls-files in ${directory} exceeded the configured output cap`)
  for (const entry of listed.stdout.split('\0')) {
    if (!entry.startsWith('160000 ')) continue
    const nested = join(directory, entry.slice(entry.indexOf('\t') + 1))
    // Without its own `.git`, Git does not open the directory as a repository.
    if (await lstat(join(nested, '.git')).then(() => true, (error: unknown) => {
      if (isMissing(error)) return false
      throw error
    })) await collectConfiguredPrograms(git, nested, found, undefined, signal)
  }
}

/**
 * Environment settings that disable every filter driver and configured hook the
 * snapshot could run. A disabled filter stores work-tree bytes unchanged.
 * `env` selects the index whose nested repositories are inspected; it must be
 * the one the following command reads.
 */
async function disableConfiguredPrograms(
  git: GitRunner, workspace: GitWorkspace, env: Readonly<Record<string, string>>, signal: AbortSignal,
): Promise<Record<string, string>> {
  const found = { filters: new Set<string>(), hooks: new Set<string>() }
  await collectConfiguredPrograms(git, workspace.root, found, env, signal)
  const settings: [string, string][] = [
    ...[...found.filters].flatMap((driver): [string, string][] => [
      [`filter.${driver}.clean`, ''], [`filter.${driver}.smudge`, ''],
      [`filter.${driver}.process`, ''], [`filter.${driver}.required`, 'false'],
    ]),
    ...[...found.hooks].map((hook): [string, string] => [`hook.${hook}.enabled`, 'false']),
  ]
  return Object.fromEntries([
    ['GIT_CONFIG_COUNT', String(settings.length)],
    ...settings.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]]),
  ]) as Record<string, string>
}

/** Identity of an index file's content. Git replaces the file on every write. */
async function indexIdentity(path: string): Promise<string> {
  try {
    const { ino, size, mtimeNs, ctimeNs } = await lstat(path, { bigint: true })
    return [ino, size, mtimeNs, ctimeNs].join(':')
  } catch (error: unknown) {
    if (!isMissing(error)) throw error
    return 'none'
  }
}

/** Copy an index together with its write time, by which Git recognizes files edited in the second it was written. */
async function copyIndex(from: string, to: string): Promise<void> {
  const { atime, mtime } = await lstat(from)
  await copyFile(from, to)
  await utimes(to, atime, mtime)
}

/**
 * Seed `index` from the index the previous snapshot left, so Git reads only the files that changed since then.
 * Git covers an ignored path only when the index already holds it. The kept index is therefore used only while it holds the
 * same ignored paths as the repository's index: a path missing from it would be left out, and an extra one covered.
 * @returns false when the kept index does not qualify or its listing exceeds the output cap; `index` is then not written.
 */
async function seedFromKept(git: GitRunner, workspace: GitWorkspace, index: string, signal: AbortSignal): Promise<boolean> {
  const kept = join(workspace.scratch, KEPT_INDEX)
  const keptEnv = { ...workspace.env, GIT_INDEX_FILE: kept }
  const list = async (env: Readonly<Record<string, string>>, ...which: string[]): Promise<GitRunResult> =>
    ok(await git.run(['ls-files', '-z', ...which], { cwd: workspace.root, env, signal }), 'git ls-files')
  const ignored = ['--cached', '--ignored', '--exclude-standard']
  const [entries, own, last] = await Promise.all([
    list(keptEnv, '--stage'), list(workspace.env, ...ignored), list(keptEnv, ...ignored),
  ])
  if (entries.truncated || own.stdout !== last.stdout) return false
  await copyIndex(kept, index)
  return true
}

/**
 * Write the complete work tree, including untracked and modified files but
 * not ignored ones, as a tree object through a private index seeded from the
 * repository's index, or from the previous snapshot's index while the
 * repository's index stays the same. New blobs and the tree land in the private object store;
 * the repository's index, object store, work tree, and refs stay unchanged,
 * and an in-progress merge keeps its unmerged entries.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param signal - cancellation.
 * @returns the tree object id.
 */
export async function snapshotTree(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<string> {
  const scratch = await mkdtemp(join(workspace.scratch, 'index-'))
  try {
    const index = join(scratch, 'index')
    const own = join(workspace.gitDir, 'index')
    const identity = await indexIdentity(own)
    if (workspace.keptFrom !== identity || !await seedFromKept(git, workspace, index, signal)) {
      // A repository without an index yet (fresh `git init`) starts from scratch.
      await copyIndex(own, index).catch((error: unknown) => {
        if (!isMissing(error)) throw error
      })
    }
    const indexed = { ...workspace.env, GIT_INDEX_FILE: index }
    const env = { ...indexed, ...await disableConfiguredPrograms(git, workspace, indexed, signal) }
    // `--ignore-errors` skips unreadable files and reports them through exit code 1; the index is still complete.
    const pathspec = workspace.excludes.length === 0 ? [] : ['--', '.', ...workspace.excludes.map(path => `:(exclude)${path}`)]
    const added = await git.run(['add', '--all', '--ignore-errors', ...pathspec], { cwd: workspace.root, env, signal })
    /* v8 ignore next -- git reports a skipped unreadable file only on hosts whose permissions the tests can revoke. */
    if (added.exitCode !== 1) ok(added, `git add in ${workspace.root}`)
    const tree = ok(await git.run(['write-tree'], { cwd: workspace.root, env, signal }), 'git write-tree').stdout.trim()
    // An index that skipped an unreadable file holds an older version of it or none.
    workspace.keptFrom = undefined
    if (added.exitCode === 0) {
      await rename(index, join(workspace.scratch, KEPT_INDEX))
      workspace.keptFrom = identity
    }
    return tree
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** A blob one snapshot tree holds at a path. */
export interface TreeBlob {
  oid: string
  /** Object size in bytes. */
  size: number
}

/**
 * The blob a snapshot tree holds at one path.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param tree - snapshot tree id.
 * @param path - slash-separated path relative to the repository root.
 * @param signal - cancellation.
 * @returns the blob, or null when the tree holds nothing at the path or holds a gitlink or tree there.
 */
export async function treeBlob(
  git: GitRunner, workspace: GitWorkspace, tree: string, path: string, signal: AbortSignal,
): Promise<TreeBlob | null> {
  // The path is a pathspec; literal matching keeps `*`, `?`, and `[` in a file name from selecting another entry.
  const result = ok(await git.run(['ls-tree', '-z', '-l', tree, '--', path], {
    cwd: workspace.root, env: { ...workspace.env, GIT_LITERAL_PATHSPECS: '1' }, signal,
  }), 'git ls-tree')
  const entry = result.stdout.split('\0')[0] as string
  const match = /^\d+ (\S+) ([0-9a-f]+) +(\d+)\t/.exec(entry)
  if (match === null || match[1] !== 'blob') return null
  return { oid: match[2] as string, size: Number(match[3]) }
}

/**
 * The text of one blob whose size {@link treeBlob} reported within the cap.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param oid - blob id.
 * @param maxBytes - inclusive byte cap the caller checked the blob's size against.
 * @param signal - cancellation.
 * @returns the blob decoded as UTF-8.
 */
export async function blobText(
  git: GitRunner, workspace: GitWorkspace, oid: string, maxBytes: number, signal: AbortSignal,
): Promise<string> {
  const result = ok(await git.run(['cat-file', 'blob', oid], { cwd: workspace.root, env: workspace.env, maxBytes, signal }), 'git cat-file')
  /* v8 ignore next -- callers size the blob with treeBlob first; a blob is immutable, so the cap cannot be exceeded here. */
  if (result.truncated) throw new Error(`blob ${oid} exceeds ${maxBytes} bytes`)
  return result.stdout
}

/**
 * Per-file line counts between two snapshot trees, with renames detected.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param before - turn-start tree id.
 * @param after - turn-end tree id.
 * @param signal - cancellation.
 * @returns changed files relative to the repository root.
 * @throws when git fails or the output exceeded the cap.
 */
export async function diffTrees(
  git: GitRunner, workspace: GitWorkspace, before: string, after: string, signal: AbortSignal,
): Promise<NumstatEntry[]> {
  if (before === after) return []
  const result = ok(await git.run(['diff-tree', '-r', '-M', '-z', '--numstat', '--no-ext-diff', '--no-textconv', before, after], {
    cwd: workspace.root, env: workspace.env, signal,
  }), 'git diff-tree')
  if (result.truncated) throw new Error('git diff-tree output exceeded the configured cap')
  return parseNumstat(result.stdout)
}

/**
 * Work-tree directories the index records as gitlinks: nested repositories and
 * submodules, whose contents snapshots never descend into and `check-ignore`
 * refuses to classify.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param signal - cancellation.
 * @returns slash-separated gitlink paths relative to the repository root.
 */
export async function gitlinkPaths(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<Set<string>> {
  const result = ok(await git.run(['ls-files', '-z', '--stage'], { cwd: workspace.root, env: workspace.env, signal }), 'git ls-files')
  const links = new Set<string>()
  for (const entry of result.stdout.split('\0')) {
    if (entry.startsWith('160000 ')) links.add(entry.slice(entry.indexOf('\t') + 1))
  }
  return links
}

/**
 * The subset of work-tree paths that the repository ignores. Tracked files
 * are never reported, so a tracked file matching an ignore pattern still
 * counts as covered by snapshots.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param paths - slash-separated paths relative to the repository root.
 * @param signal - cancellation.
 * @returns the ignored members of `paths`.
 */
export async function ignoredPaths(
  git: GitRunner, workspace: GitWorkspace, paths: readonly string[], signal: AbortSignal,
): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const result = await git.run(['check-ignore', '-z', '--stdin'], {
    cwd: workspace.root, env: workspace.env, stdin: `${paths.join('\0')}\0`, signal,
  })
  if (result.exitCode === 1) return new Set()
  return new Set(ok(result, 'git check-ignore').stdout.split('\0').filter(path => path !== ''))
}

/** One path whose snapshot content differs between two trees. */
export interface TreeChange {
  /** Slash-separated path relative to the repository root. */
  path: string
  /** `added` when the later tree holds the path and the earlier does not; otherwise the earlier tree holds it. */
  status: 'added' | 'present'
}

/**
 * Every path whose content or type differs between two snapshot trees, without rename detection.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param before - earlier tree id.
 * @param after - later tree id.
 * @param signal - cancellation.
 * @returns changed paths relative to the repository root.
 * @throws when git fails or the output exceeded the cap.
 */
export async function changedPaths(
  git: GitRunner, workspace: GitWorkspace, before: string, after: string, signal: AbortSignal,
): Promise<TreeChange[]> {
  if (before === after) return []
  const result = ok(await git.run(['diff-tree', '-r', '--no-renames', '-z', '--name-status', '--no-ext-diff', before, after], {
    cwd: workspace.root, env: workspace.env, signal,
  }), 'git diff-tree')
  if (result.truncated) throw new Error('git diff-tree output exceeded the configured cap')
  const fields = result.stdout.split('\0')
  const changes: TreeChange[] = []
  for (let index = 0; index + 1 < fields.length; index += 2) {
    changes.push({ path: fields[index + 1] as string, status: fields[index] === 'A' ? 'added' : 'present' })
  }
  return changes
}

/**
 * Write the content a snapshot tree holds at each path into the work tree, replacing what is there, with every
 * filter driver and hook disabled. File modes and symbolic links come from the tree; line endings follow the
 * repository's `core.autocrlf`, `core.eol`, and `text` settings, as in the snapshot.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param tree - snapshot tree id to read content from.
 * @param paths - slash-separated paths relative to the repository root, each present in `tree`.
 * @param signal - cancellation.
 * @throws when git cannot write a path, for example because a directory occupies it.
 */
export async function checkoutTreePaths(
  git: GitRunner, workspace: GitWorkspace, tree: string, paths: readonly string[], signal: AbortSignal,
): Promise<void> {
  if (paths.length === 0) return
  const scratch = await mkdtemp(join(workspace.scratch, 'checkout-'))
  try {
    const env = { ...workspace.env, ...await disableConfiguredPrograms(git, workspace, workspace.env, signal), GIT_INDEX_FILE: join(scratch, 'index') }
    ok(await git.run(['read-tree', tree], { cwd: workspace.root, env, signal }), 'git read-tree')
    ok(await git.run(['checkout-index', '-f', '-z', '--stdin'], {
      cwd: workspace.root, env, stdin: `${paths.join('\0')}\0`, signal,
    }), 'git checkout-index')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
