/**
 * Content pins of installed bundles: the commit a profile's `pnpm-lock.yaml` records for a git dependency, compared
 * with the commit a caller approved.
 * @module @moonweaveai/cantilune-plugin-manager/pin
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { ManagementFailure } from './failure.ts'

const GIT_PIN = /^git:([0-9a-f]{40})$/
const COMMIT_SEGMENT = /\/([0-9a-f]{40})(?:$|[?#])/

/**
 * Read a content pin. The only form is `git:<40 lowercase hex digits>`, the commit a git dependency resolved to.
 * @param pin - the pin as the caller wrote it.
 * @returns the commit it names.
 * @throws {ManagementFailure} `invalid-spec` for any other form, so a pin that cannot be checked never passes.
 */
export function parsePin(pin: string): string {
  const commit = GIT_PIN.exec(pin)?.[1]
  if (commit === undefined) throw new ManagementFailure('invalid-spec')
  return commit
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function lockedVersion(importer: Readonly<Record<string, unknown>> | undefined, name: string): string | undefined {
  for (const section of ['dependencies', 'optionalDependencies', 'devDependencies']) {
    const version = record(record(importer?.[section])?.[name])?.version
    if (typeof version === 'string') return version
  }
  return undefined
}

function resolvedCommit(resolution: Readonly<Record<string, unknown>> | undefined): string | undefined {
  if (typeof resolution?.commit === 'string') return resolution.commit
  // A hosted repository resolves to a tarball URL whose last path segment is the commit.
  return typeof resolution?.tarball === 'string' ? COMMIT_SEGMENT.exec(resolution.tarball)?.[1] : undefined
}

/**
 * Check one direct dependency of a profile against a commit pin, reading the resolution pnpm recorded when it installed it.
 * @param profileDir - profile directory that holds `pnpm-lock.yaml`.
 * @param name - the dependency name in the profile manifest.
 * @param pin - `git:<commit>` the dependency must have resolved to.
 * @returns `true` when the lockfile records exactly that commit for the dependency; `false` when it records another
 *   commit, a registry resolution, no entry, or no lockfile. A lockfile that cannot be parsed throws.
 * @throws {ManagementFailure} `invalid-spec` when `pin` is not a commit pin.
 */
export function lockedPinMatches(profileDir: string, name: string, pin: string): boolean {
  const expected = parsePin(pin)
  const path = join(profileDir, 'pnpm-lock.yaml')
  if (!existsSync(path)) return false
  const lock = record(parse(readFileSync(path, 'utf8')))
  const version = lockedVersion(record(record(lock?.importers)?.['.']), name)
  if (version === undefined) return false
  const packages = record(lock?.packages) ?? {}
  return resolvedCommit(record(record(packages[`${name}@${version}`])?.resolution)) === expected
}
