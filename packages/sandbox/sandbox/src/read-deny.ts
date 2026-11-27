/**
 * Per-Session read denial: Host paths that confined processes and in-process
 * file readers must not read. Enforcement without OS support fails closed.
 *
 * @module dsh-sandbox/read-deny
 */

import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { HarnessError } from '@moonweaveai/dsh-llm'
import type { SandboxExecutionPolicy } from './index.ts'

/** Canonical read-denial specification, produced by {@link resolveReadDeny}. */
export interface SandboxReadDeny {
  /** Denied directories. An {@link allow} entry re-opens a subtree of one. */
  readonly roots: readonly string[]
  /** Denied files or directories that no {@link allow} entry re-opens. */
  readonly files: readonly string[]
  /** Readable subtrees, each strictly inside a denied root. */
  readonly allow: readonly string[]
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

/** Resolve symlinks through the deepest existing ancestor and keep the missing suffix. */
function canonicalTarget(path: string): string {
  const missing: string[] = []
  let current = resolve(path)
  while (true) {
    try {
      return join(realpathSync.native(current), ...missing)
    } catch (_unresolvableSuffix) {
      const parent = dirname(current)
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
 * Canonicalize a denial against the filesystem. Symlinked direct children of a
 * denied root add their targets. An allow entry survives only when it lies
 * strictly inside a denied root and contains no denied root or file, so a
 * workspace that equals or contains the Harness home re-opens nothing.
 * @param request - the paths named by their owners.
 * @returns the canonical, deduplicated specification.
 */
export function resolveReadDeny(request: SandboxReadDenyRequest): SandboxReadDeny {
  const unique = (paths: readonly string[]): string[] => [...new Set(paths)]
  const named = unique(request.roots.map(canonicalTarget))
  const files = unique(request.files.map(canonicalTarget))
  const allow = unique(request.allow.map(canonicalTarget)).filter(entry =>
    named.some(root => entry !== root && entry.startsWith(root + sep))
    && ![...named, ...files].some(denied => foldedUnder(denied, entry)))
  const linked = named.flatMap(linkedChildren).map(canonicalTarget)
    .filter(target => !allow.some(entry => foldedUnder(target, entry)) && !named.some(root => foldedUnder(root, target)))
  return { roots: unique([...named, ...linked]), files, allow }
}

/**
 * Decide whether an in-process reader must refuse a Host path. Symlinks are
 * resolved. Case, Unicode normalization, firmlink, and hard-link aliases of a
 * denied file are matched by filesystem identity or folded spelling.
 * @param path - absolute Host path about to be read, written, or listed.
 * @param deny - the Session's canonical denial.
 * @returns true when the path is denied.
 */
export function isReadDenied(path: string, deny: SandboxReadDeny): boolean {
  const target = canonicalTarget(path)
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
