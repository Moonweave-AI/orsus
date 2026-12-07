/**
 * Per-Session read denial: Host paths that confined processes and in-process
 * file readers must not read. Enforcement without OS support fails closed.
 *
 * @module dsh-sandbox/read-deny
 */

import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync, statfsSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { SandboxExecutionPolicy } from './index.ts'

/** Canonical read-denial specification, produced by {@link resolveReadDeny}. */
export interface SandboxReadDeny {
  /** Denied directories. An {@link allow} entry re-opens a subtree of one. */
  readonly roots: readonly string[]
  /** Denied files or directories that no {@link allow} entry re-opens. */
  readonly files: readonly string[]
  /** Readable subtrees, each strictly inside a denied root. */
  readonly allow: readonly string[]
  /**
   * Files that their owner replaces through siblings. Every sibling named
   * `<file>.*`, such as an atomic-write temporary or a writer lock, is denied too.
   */
  readonly replaced?: readonly string[]
}

/** Uncanonicalized denial named by the owners of the protected paths. */
export type SandboxReadDenyRequest = SandboxReadDeny

/**
 * Thrown before an execution that cannot enforce the Session's read denial,
 * so the command never starts.
 */
export class SandboxReadDenyUnenforceableError extends HarnessError {
  /** @param route - the execution route that lacks read-denial enforcement. */
  constructor(route: string) {
    super(
      `this Session must not read Harness secret and state files, and ${route} cannot enforce that; `
      + 'the command was not run. Use a confined sandbox mode on macOS (Seatbelt) or Linux (bubblewrap).',
      'SANDBOX_UNAVAILABLE',
    )
    this.name = 'SandboxReadDenyUnenforceableError'
  }
}

/**
 * Refuse a route that runs a process without a read-denying sandbox.
 * @param policy - the execution's resolved policy, if any.
 * @param route - the unconfined route, named in the error.
 * @throws SandboxReadDenyUnenforceableError when the policy carries a read denial.
 */
export function assertReadDenyAbsent(policy: SandboxExecutionPolicy | undefined, route: string): void {
  if (policy?.readDeny !== undefined) throw new SandboxReadDenyUnenforceableError(route)
}

/** Linux and macOS bound symlink chains near this depth; a longer chain cannot be opened. */
const MAX_LINK_HOPS = 40

function linkTarget(path: string): string | undefined {
  try {
    return readlinkSync(path)
  } catch (_notALink) {
    return undefined
  }
}

/**
 * Resolve symlinks through the deepest existing ancestor and keep the missing
 * suffix. A dangling link is followed, because a write through it creates its
 * target.
 */
function canonicalTarget(path: string, hops = 0): string {
  const missing: string[] = []
  let current = resolve(path)
  while (true) {
    try {
      return join(realpathSync.native(current), ...missing)
    } catch (_unresolvableSuffix) {
      const target = hops < MAX_LINK_HOPS ? linkTarget(current) : undefined
      if (target !== undefined) return canonicalTarget(join(resolve(dirname(current), target), ...missing), hops + 1)
      const parent = dirname(current)
      /* v8 ignore next -- a POSIX filesystem root always resolves; only an unmounted Windows drive or UNC root fails here */
      if (parent === current) return resolve(path)
      missing.unshift(basename(current))
      current = parent
    }
  }
}

/** Case- and normalization-insensitive spelling, used only where over-matching denies more. */
function fold(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

function foldedUnder(path: string, root: string): boolean {
  const target = fold(path)
  const base = fold(root)
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
}

function identityOf(path: string): string | undefined {
  try {
    const info = statSync(path, { bigint: true })
    return `${info.dev}:${info.ino}`
  } catch (_absentOrUnreadable) {
    return undefined
  }
}

function ancestors(path: string): string[] {
  const chain = [path]
  let current = path
  while (dirname(current) !== current) {
    current = dirname(current)
    chain.push(current)
  }
  return chain
}

/** Symlinked direct children of a denied root; their targets hold the same state. */
function linkedChildren(root: string): string[] {
  let names: string[]
  try {
    names = readdirSync(root)
  } catch (_absentRoot) {
    return []
  }
  return names.map(name => join(root, name)).filter((child) => {
    try {
      return lstatSync(child).isSymbolicLink()
    } catch (_removedDuringScan) {
      return false
    }
  })
}

/**
 * Paths that expose the memory, arguments, environment, or open files of the
 * reading process. An in-process reader and an unconfined search run as the
 * Host, so these paths would disclose the Host's own state.
 */
const PROCESS_STATE_PATHS = ['/proc', '/dev/fd', '/dev/stdin', '/dev/stdout', '/dev/stderr', '/dev/mem', '/dev/kmem', '/dev/port']

/** `statfs` type of the Linux process filesystem, which can be mounted outside `/proc`. */
const PROC_SUPER_MAGIC = 0x9fa0

function onProcessFilesystem(path: string): boolean {
  if (process.platform !== 'linux') return false
  for (const candidate of ancestors(path)) {
    try {
      return statfsSync(candidate).type === PROC_SUPER_MAGIC
    } catch (_absentCandidate) {
      continue
    }
  }
  return false
}

/** Whether the spelled path, any symlink hop of it, or its target names process state. */
function namesProcessState(path: string, target: string): boolean {
  /* v8 ignore next -- Windows-only exit; the POSIX coverage lanes cannot take this branch */
  if (process.platform === 'win32') return false
  const spellings = [resolve(path), target]
  let current = resolve(path)
  for (let hops = 0; hops < MAX_LINK_HOPS; hops += 1) {
    const next = linkTarget(current)
    if (next === undefined) break
    current = resolve(dirname(current), next)
    spellings.push(current)
  }
  return spellings.some(spelling => PROCESS_STATE_PATHS.some(root => foldedUnder(spelling, root)))
    || onProcessFilesystem(target)
}

/** A replaced file keeps its spelled name when its directory is resolved, because a rename replaces a link itself. */
function replacedSpellings(path: string): string[] {
  return [join(canonicalTarget(dirname(resolve(path))), basename(path)), canonicalTarget(path)]
}

/**
 * Canonicalize a denial against the filesystem. Symlinked direct children of a
 * denied root add their targets. An allow entry survives only when it lies
 * strictly inside a denied root and contains no denied root or file, so a
 * workspace that equals or contains the Harness home re-opens nothing.
 * @param request - the paths named by their owners.
 * @returns the canonical, deduplicated specification.
 */
export function resolveReadDeny(request: SandboxReadDenyRequest): SandboxReadDeny {
  const unique = (paths: readonly string[]): string[] => [...new Set(paths)]
  const named = unique(request.roots.map(path => canonicalTarget(path)))
  const replaced = unique((request.replaced ?? []).flatMap(replacedSpellings))
  const files = unique([...request.files.map(path => canonicalTarget(path)), ...replaced])
  const allow = unique(request.allow.map(path => canonicalTarget(path))).filter(entry =>
    named.some(root => entry !== root && entry.startsWith(root + sep))
    && ![...named, ...files].some(denied => foldedUnder(denied, entry)))
  const linked = named.flatMap(linkedChildren).map(path => canonicalTarget(path))
    .filter(target => !allow.some(entry => foldedUnder(target, entry)) && !named.some(root => foldedUnder(root, target)))
  return {
    roots: unique([...named, ...linked]), files, allow,
    ...request.replaced === undefined ? {} : { replaced },
  }
}

/**
 * Decide whether an in-process reader must refuse a Host path. Process state,
 * such as `/proc`, is always refused. Symlinks are resolved. Case, Unicode normalization, firmlink, and hard-link aliases of a
 * denied file are matched by filesystem identity or folded spelling.
 * @param path - absolute Host path about to be read, written, or listed.
 * @param deny - the Session's canonical denial.
 * @returns true when the path is denied.
 */
export function isReadDenied(path: string, deny: SandboxReadDeny): boolean {
  const target = canonicalTarget(path)
  if (namesProcessState(path, target)) return true
  if ((deny.replaced ?? []).some(file => fold(target).startsWith(`${fold(file)}.`))) return true
  const chain = ancestors(target)
  const chainIds = chain.map(identityOf)
  for (const file of deny.files) {
    const id = identityOf(file)
    if (foldedUnder(target, file) || (id !== undefined && chainIds.includes(id))) return true
  }
  const allowed = new Set(deny.allow.map(identityOf).filter(id => id !== undefined))
  const denied = new Set(deny.roots.map(identityOf).filter(id => id !== undefined))
  // The nearest ancestor that names an allow entry or a denied root decides.
  for (const [index, candidate] of chain.entries()) {
    const id = chainIds[index]
    if (deny.allow.includes(candidate) || (id !== undefined && allowed.has(id))) return false
    if (id !== undefined && denied.has(id)) return true
    if (deny.roots.some(root => fold(root) === fold(candidate))) return true
  }
  return false
}
