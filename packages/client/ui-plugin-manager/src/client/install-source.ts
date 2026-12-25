/** Source labels and preliminary source selection for the install form. */

import type { PluginManagerLocaleKey } from './locales.ts'

/** The installable source categories exposed by the form. */
export const INSTALL_SOURCES = ['package', 'git', 'tarball', 'path'] as const

/** One category selected in the install form. */
export type InstallSource = typeof INSTALL_SOURCES[number]

/** Labels, examples, and guidance for each source's input. */
export const INSTALL_SOURCE_FIELDS = {
  package: { tab: 'installSourcePackage', placeholder: 'installSpecPlaceholder', hint: 'installPackageHint' },
  git: { tab: 'installSourceGit', placeholder: 'installGitPlaceholder', hint: 'installGitHint' },
  tarball: { tab: 'installSourceTarball', placeholder: 'installTarballPlaceholder', hint: 'installTarballHint' },
  path: { tab: 'installSourcePath', placeholder: 'installPathPlaceholder', hint: 'installPathHint' },
} as const satisfies Record<InstallSource, Record<'tab' | 'placeholder' | 'hint', PluginManagerLocaleKey>>

/**
 * Identify the source category a completed input resembles. The Host checks the full spec and resolves the source.
 * @param value - typed or prefilled install spec.
 * @returns the apparent category, or undefined when the form cannot identify the source.
 */
export function installSourceOf(value: string): InstallSource | undefined {
  const spec = value.trim()
  const path = spec.replace(/^(?:file|link):/, '')
  const local = /^(?:\/|\\\\|[a-z]:[\\/])/i.test(path)
  const web = /^https?:\/\//i.test(spec)
  if ((local || web) && /\.(?:tgz|tar\.gz)(?:#.*)?$/i.test(spec)) return 'tarball'
  if (local) return 'path'
  if (/^(?:(?:github|gitlab|bitbucket|gist):|git(?:\+[a-z]+)?:\/\/|git@[^:]+:).+$/i.test(spec)
    || (web && /^https?:\/\/[^/]+\/[^/]+\/[^/#]+(?:#.*)?$/i.test(spec))) return 'git'
  return /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:@.+)?$/.test(spec) ? 'package' : undefined
}
