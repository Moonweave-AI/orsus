/** Experimental identity checks over independently observed built Web runtime records. */

import { globSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EntryOptions } from '@moonweaveai/cordis-plugin-loader'
import { loadOverlayPatches } from '../../../../../../packages/boot/app-boot/src/index.ts'
import { WORKSPACE_BUNDLES, bundlePatchPaths } from '../../../../../../packages/boot/app-boot/src/profile.ts'
import type { OrsusBundleManifest } from '../../../../../../packages/util/package-manifest/src/types.ts'
import { hasExperimentalPackageReference, isExperimentalPackageName } from '../../../../../../scripts/experimental-package-policy.ts'
import { modulePackage } from './runtime-roster.ts'
import type { RuntimeRoster } from './runtime-roster.ts'

const defaultRepoRoot = fileURLToPath(new URL('../../../../../../', import.meta.url))

interface WorkspaceManifestRecord {
  readonly name?: string
  readonly dependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly orsus?: { readonly bundle?: OrsusBundleManifest }
}

/** Extract the bare npm package name from a root or subpath package specifier. */
export function packageSpecifierRoot(specifier: string): string | undefined {
  if (!specifier.startsWith('@') && /^[A-Za-z0-9._-]+(?:\/|$)/u.test(specifier) && !specifier.includes(':')) {
    return specifier.split('/', 1)[0]
  }
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/')
    if (parts.length >= 2 && parts[0] !== '' && parts[1] !== '') return `${parts[0]}/${parts[1]}`
  }
  return undefined
}

function collectEntryPackages(entries: readonly EntryOptions[], out: Set<string>): void {
  for (const entry of entries) {
    if (typeof entry.name === 'string') {
      const pkg = packageSpecifierRoot(entry.name)
      if (pkg !== undefined) out.add(pkg)
    }
    if ((entry.group === true || entry.name === 'cordis:group') && Array.isArray(entry.config)) {
      collectEntryPackages(entry.config as readonly EntryOptions[], out)
    }
    const presetPlugins = (entry.config as { readonly plugins?: unknown } | undefined)?.plugins
    if (entry.name === '@moonweaveai/orsus-agent-preset' && Array.isArray(presetPlugins)) {
      collectEntryPackages(presetPlugins as readonly EntryOptions[], out)
    }
  }
}

/**
 * Collect every package name declared by {@link WORKSPACE_BUNDLES}, directly through bundle patches and recursively
 * through runtime dependencies (`dependencies`, `optionalDependencies`, and `peerDependencies`) in `root`.
 * @param root - workspace root directory holding `packages/<group>/<pkg>/package.json`.
 * @param bundles - declared workspace-layer bundle names; defaults to {@link WORKSPACE_BUNDLES}.
 * @returns package names reachable from the declared workspace layer.
 */
export function workspaceLayerPackages(
  root: string = defaultRepoRoot,
  bundles: readonly string[] = WORKSPACE_BUNDLES,
): ReadonlySet<string> {
  const byName = new Map<string, { readonly dir: string; readonly manifest: WorkspaceManifestRecord }>()
  for (const rel of globSync('packages/*/*/package.json', { cwd: root })) {
    const full = resolve(root, rel)
    const manifest = JSON.parse(readFileSync(full, 'utf8')) as WorkspaceManifestRecord
    if (typeof manifest.name === 'string') {
      byName.set(manifest.name, { dir: dirname(full), manifest })
    }
  }
  const collected = new Set<string>()
  const queue = [...bundles]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (collected.has(current)) continue
    collected.add(current)
    const entry = byName.get(current)
    if (entry === undefined) continue
    const bundleMeta = entry.manifest.orsus?.bundle
    if (bundleMeta !== undefined) {
      const patchDeclared = new Set<string>()
      for (const patchPath of bundlePatchPaths(entry.dir, bundleMeta)) {
        for (const patch of loadOverlayPatches('isolation', patchPath)) {
          if (typeof patch.name === 'string') {
            const pkg = packageSpecifierRoot(patch.name)
            if (pkg !== undefined) patchDeclared.add(pkg)
          }
          if (patch.insert !== undefined) collectEntryPackages(patch.insert, patchDeclared)
        }
      }
      for (const pkg of patchDeclared) {
        if (!collected.has(pkg)) queue.push(pkg)
      }
    }
    for (const section of [
      entry.manifest.dependencies,
      entry.manifest.optionalDependencies,
      entry.manifest.peerDependencies,
    ]) {
      for (const dep of Object.keys(section ?? {})) {
        if (!collected.has(dep)) queue.push(dep)
      }
    }
  }
  return collected
}

function owningPackageOfReference(reference: string): string | undefined {
  if (reference.startsWith('file:')) return modulePackage(reference)
  return packageSpecifierRoot(reference)
}

function isAllowedExperimentalReference(reference: string, allowedPackages: ReadonlySet<string> | undefined): boolean {
  if (allowedPackages === undefined) return false
  const pkg = owningPackageOfReference(reference)
  return pkg !== undefined && allowedPackages.has(pkg)
}

/**
 * Filter module or plugin identifier strings to forbidden experimental package references.
 * @param identifiers - observed Client or Host module and entry specifiers.
 * @param allowedPackages - optional workspace-layer package allowlist from {@link workspaceLayerPackages}.
 * @returns sorted forbidden experimental identifier references.
 */
export function experimentalIdentifierReferences(
  identifiers: Iterable<string>,
  allowedPackages?: ReadonlySet<string>,
): string[] {
  return [...new Set(identifiers)]
    .filter(reference => hasExperimentalPackageReference(reference) && !isAllowedExperimentalReference(reference, allowedPackages))
    .sort()
}

/**
 * Locate experimental package identities and experimental source/artifact paths in runtime evidence.
 * @param roster - independently collected Web runtime records.
 * @param allowedPackages - optional workspace-layer package allowlist from {@link workspaceLayerPackages}.
 * @returns diagnostic evidence for every forbidden package reference.
 */
export function experimentalRuntimeReferences(
  roster: RuntimeRoster,
  allowedPackages?: ReadonlySet<string>,
): string[] {
  const references = new Set([
    ...roster.entries.map(entry => entry.name),
    ...roster.plugins.flatMap(plugin => [plugin.owner ?? '', ...plugin.modules]),
    ...roster.modules,
    ...roster.client.entries.flatMap(entry => [entry.id, ...entry.inject ?? [], ...entry.external ?? []]),
    ...roster.client.batches.flatMap(batch => batch.entries),
  ])
  return [...references].filter((reference) => {
    const isExperimental = hasExperimentalPackageReference(reference)
      || (reference.startsWith('file:') && (fileURLToPath(reference).replaceAll('\\', '/').includes('/packages/experimental/')
        || isExperimentalPackageName(modulePackage(reference) ?? '')))
    return isExperimental && !isAllowedExperimentalReference(reference, allowedPackages)
  }).sort()
}
