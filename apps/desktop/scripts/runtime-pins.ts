/**
 * Hold the third-party packages of the Desktop runtime to the versions and integrity hashes in the repository's
 * pnpm-lock.yaml: overrides pin each dependency edge before resolution, and the resolved lockfile is checked
 * before anything is installed.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'

interface LockedDependencies {
  readonly dependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
}

interface Lockfile {
  readonly importers?: Readonly<Record<string, {
    readonly dependencies?: Readonly<Record<string, { readonly version: string }>>
    readonly optionalDependencies?: Readonly<Record<string, { readonly version: string }>>
    readonly devDependencies?: Readonly<Record<string, { readonly version: string }>>
  }>>
  readonly packages?: Readonly<Record<string, {
    readonly resolution?: { readonly integrity?: string; readonly tarball?: string }
  }>>
  readonly snapshots?: Readonly<Record<string, LockedDependencies>>
}

/** Locked values that name a package from this repository or disk rather than a published release. */
const LOCAL = /^(?:link|file|workspace):/u

function parseLockfile(text: string): Lockfile {
  const value = yaml.load(text)
  if (typeof value !== 'object' || value === null || !('packages' in value)) {
    throw new Error('desktop runtime: a pnpm lockfile without a packages section cannot pin the runtime')
  }
  return value as Lockfile
}

/** Drop the peer-context suffix pnpm appends to a resolved version. */
function withoutPeers(reference: string): string {
  const peers = reference.indexOf('(')
  return peers === -1 ? reference : reference.slice(0, peers)
}

/** The `packages`/`snapshots` key and override value for one locked dependency edge. */
function locked(name: string, reference: string): { key: string; spec: string } {
  const version = withoutPeers(reference)
  // An alias records `real-name@version` where a plain dependency records only the version.
  return version.lastIndexOf('@') > 0
    ? { key: reference, spec: `npm:${version}` }
    : { key: `${name}@${reference}`, spec: version }
}

/**
 * Derive one override per third-party dependency edge reachable from the runtime's workspace packages.
 * @param repositoryRoot - directory holding pnpm-lock.yaml and the workspace packages it lists.
 * @param localPackages - names of the workspace packages shipped in the runtime.
 * @returns overrides keyed `parent>child` or `parent@version>child`.
 * @throws when a shipped package is not an importer of the lockfile.
 */
export function runtimeOverrides(repositoryRoot: string, localPackages: readonly string[]): Record<string, string> {
  const lock = parseLockfile(readFileSync(join(repositoryRoot, 'pnpm-lock.yaml'), 'utf8'))
  const importers = new Map<string, { directory: string; peers: readonly string[] }>()
  for (const directory of Object.keys(lock.importers ?? {})) {
    const path = join(repositoryRoot, directory, 'package.json')
    if (!existsSync(path)) continue
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      name?: string
      peerDependencies?: Record<string, string>
    }
    if (manifest.name !== undefined) {
      importers.set(manifest.name, { directory, peers: Object.keys(manifest.peerDependencies ?? {}) })
    }
  }
  const overrides: Record<string, string> = {}
  const pending: string[] = []
  const seen = new Set<string>()
  const pin = (parent: string, name: string, reference: string): void => {
    if (LOCAL.test(reference)) return
    const { key, spec } = locked(name, reference)
    overrides[`${parent}>${name}`] = spec
    if (!seen.has(key)) {
      seen.add(key)
      pending.push(key)
    }
  }
  for (const name of localPackages) {
    const importer = importers.get(name)
    if (importer === undefined) throw new Error(`desktop runtime: ${name} is missing from pnpm-lock.yaml; run pnpm install`)
    const entry = lock.importers?.[importer.directory]
    // A workspace package records a third-party peer only through the development dependency that satisfies it.
    const peers = Object.entries(entry?.devDependencies ?? {}).filter(([child]) => importer.peers.includes(child))
    for (const [child, { version }] of [
      ...peers, ...Object.entries(entry?.optionalDependencies ?? {}), ...Object.entries(entry?.dependencies ?? {}),
    ]) pin(name, child, version)
  }
  for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
    const snapshot = lock.snapshots?.[key]
    const parent = withoutPeers(key)
    for (const [child, reference] of Object.entries({ ...snapshot?.optionalDependencies, ...snapshot?.dependencies })) {
      pin(parent, child, reference)
    }
  }
  return overrides
}

/**
 * Add the locked pins to the runtime project's workspace file, keeping its explicit overrides.
 * @param projectRoot - disposable runtime project containing pnpm-workspace.yaml.
 * @param pins - result of {@link runtimeOverrides}.
 */
export function writeRuntimeOverrides(projectRoot: string, pins: Readonly<Record<string, string>>): void {
  const path = join(projectRoot, 'pnpm-workspace.yaml')
  const workspace = yaml.load(readFileSync(path, 'utf8')) as Record<string, unknown> & { overrides?: Record<string, string> }
  writeFileSync(path, yaml.dump({ ...workspace, overrides: { ...pins, ...workspace.overrides } }, { lineWidth: -1 }))
}

/**
 * Reject a runtime lockfile that resolved any published package the repository lockfile does not contain with the
 * same integrity.
 * @param runtimeLock - text of the runtime project's pnpm-lock.yaml.
 * @param repositoryLock - text of the repository's pnpm-lock.yaml.
 * @throws with every differing `name@version`.
 */
export function verifyRuntimeResolutions(runtimeLock: string, repositoryLock: string): void {
  const source = parseLockfile(repositoryLock).packages ?? {}
  const differences: string[] = []
  for (const [key, entry] of Object.entries(parseLockfile(runtimeLock).packages ?? {})) {
    // Packages built from this repository differ by design; their keys name a file.
    if (/@(?:file|link|workspace):/u.test(key)) continue
    const expected = source[key]?.resolution
    if (expected === undefined) differences.push(`${key} (version not in pnpm-lock.yaml)`)
    else if (entry.resolution?.integrity !== expected.integrity || entry.resolution?.tarball !== expected.tarball) {
      differences.push(`${key} (integrity differs)`)
    }
  }
  if (differences.length > 0) {
    throw new Error(`desktop runtime: ${String(differences.length)} packages do not match the repository pnpm-lock.yaml. `
      + `Add them to the lockfile with pnpm install, or correct the pins:\n${differences.sort().join('\n')}`)
  }
}
