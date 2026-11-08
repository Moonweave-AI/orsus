/** Current-API compilation scope for version-frozen upgrade guides. */
import { lt, parse, valid } from 'semver'

/**
 * Identify canonical upgrade guides frozen by an earlier root package version.
 * Frozen guide bytes retain historical APIs; excluding them does not validate those APIs.
 * Current, future, invalid, and unrelated paths remain eligible for compilation.
 * @param path - Repository-relative Markdown path; either slash convention is accepted.
 * @param currentVersion - Canonical semantic version from the root package manifest.
 * @returns Whether the guide belongs to a strictly earlier release version.
 * @throws If the current root version is not a canonical semantic version.
 */
export function isFrozenUpgradeGuidePath(path: string, currentVersion: string): boolean {
  const current = parse(currentVersion)
  const build = current !== null && current.build.length ? `+${current.build.join('.')}` : ''
  if (current === null || `${current.version}${build}` !== currentVersion) {
    throw new Error('doc-typecheck: root version must be a canonical semver')
  }
  const normalized = path.replaceAll('\\', '/')
  const match = /^docs\/upgrade-guide\/v([^/]+)\/[a-z0-9]+(?:-[a-z0-9]+)*\/guide(?:\.zh)?\.md$/.exec(normalized)
  const authoredVersion = match?.[1]
  if (authoredVersion === undefined) return false
  const historical = valid(authoredVersion)
  return historical !== null && historical === authoredVersion && lt(historical, current)
}
