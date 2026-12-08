/** Desktop profile initialization and native recovery. */

import {
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  closeSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  DESKTOP_HOST_PACKAGE,
  desktopCorePackageOverrides,
  verifyDesktopCorePackageSet,
} from './core-package-set.ts'
import type { DesktopPaths } from './paths.ts'
import type { DesktopRelease } from './release.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import {
  initProfile, PROFILE_TEMPLATES, removeLinkProjections, sanitizeProfile, type ProfileTemplate,
} from '@moonweaveai/orsus-app-boot'

const PROJECT_NAME = '@moonweaveai/orsus-desktop-runtime'
const ORSUS_PACKAGE = '@moonweaveai/orsus'
const CORE_BUILD_PACKAGE = '@moonweaveai/orsus-subprocess-local'
const WEB_PROFILE = PROFILE_TEMPLATES.web as ProfileTemplate
/** Bundled organization workspace layer that populates the full Orsus Desktop sidebar and tools. */
export const ORG_SYSTEM_PROFILE_BUNDLE = '@moonweaveai/orsus-experimental-org-system-profile'
/** Default bundle layers activated for Desktop profiles unless `ORSUS_DESKTOP_MINIMAL=1` is set. */
export const DESKTOP_DEFAULT_BUNDLES: readonly string[] = [
  ...WEB_PROFILE.bundles,
  ORG_SYSTEM_PROFILE_BUNDLE,
]
const WORKSPACE_SETTINGS = 'nodeLinker: hoisted\nautoInstallPeers: false\n'
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`, { mode: 0o600 })
}

function defaultDesktopProfileBundles(runtimeDsh?: string): readonly string[] {
  if (process.env.ORSUS_DESKTOP_MINIMAL === '1') return WEB_PROFILE.bundles
  if (
    runtimeDsh !== undefined
    && existsSync(runtimeDsh)
    && !existsSync(join(runtimeDsh, 'node_modules', ORG_SYSTEM_PROFILE_BUNDLE, 'package.json'))
  ) {
    return WEB_PROFILE.bundles
  }
  return DESKTOP_DEFAULT_BUNDLES
}

function normalizeLegacyBundleName(name: string): string {
  if (name === '@moonweaveai/dsh') return '@moonweaveai/orsus'
  if (name.startsWith('@moonweaveai/dsh-')) return `@moonweaveai/orsus-${name.slice('@moonweaveai/dsh-'.length)}`
  return name
}

function upgradeLegacyDesktopProfile(projectDir: string, targetBundles: readonly string[]): void {
  if (!targetBundles.includes(ORG_SYSTEM_PROFILE_BUNDLE)) return
  const manifestPath = join(projectDir, 'package.json')
  if (!existsSync(manifestPath)) return
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    // Malformed user manifests are left intact for normal diagnostics and recovery.
    return
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
  const record = parsed as Record<string, unknown>
  const dependencies = record.dependencies
  if (dependencies !== undefined && (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)
    || Object.keys(dependencies).length > 0)) {
    return
  }
  const meta = (record.orsus ?? record.dsh) as { profile?: { bundles?: unknown } } | undefined
  const rawBundles = meta?.profile?.bundles
  if (!Array.isArray(rawBundles) || !rawBundles.every((entry): entry is string => typeof entry === 'string')) return
  const normalized = [...new Set(rawBundles.map(normalizeLegacyBundleName))]
  if (
    normalized.length !== WEB_PROFILE.bundles.length
    || !normalized.every((name, index) => name === WEB_PROFILE.bundles[index])
  ) {
    return
  }
  const { dsh: _legacyDsh, ...rest } = record
  const currentMeta = (record.orsus ?? record.dsh) as Record<string, unknown>
  const currentProfile = (currentMeta.profile ?? {}) as Record<string, unknown>
  writeFileSync(
    manifestPath,
    `${JSON.stringify({
      ...rest,
      orsus: { ...currentMeta, profile: { ...currentProfile, bundles: [...targetBundles] } },
    }, undefined, 2)}\n`,
  )
}

function workspaceFile(overrides: Readonly<Record<string, string>> = {}): string {
  const entries = Object.entries(overrides).sort(([left], [right]) => left.localeCompare(right))
  const overrideSection = entries.length === 0
    ? ''
    : `overrides:\n${entries.map(([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`).join('\n')}\n`
  if (entries.length === 0) return `packages:\n  - .\n\n${WORKSPACE_SETTINGS}`
  const coreBuildSpec = overrides[CORE_BUILD_PACKAGE]
  const coreBuildKey = coreBuildSpec === undefined
    ? CORE_BUILD_PACKAGE
    : `${CORE_BUILD_PACKAGE}@${coreBuildSpec.replace('file:./', 'file:')}`
  return `packages:\n  - .\n\n${overrideSection}${WORKSPACE_SETTINGS}blockExoticSubdeps: false\nallowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  ${JSON.stringify(coreBuildKey)}: true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n  electron-winstaller: false\n  msgpackr-extract: false\n  '@jackwener/opencli': false\n  browser-tabs-lock: false\n`
}

function migrateProfileSettings(projectDir: string): void {
  const path = join(projectDir, 'pnpm-workspace.yaml')
  if (!existsSync(path)) return
  const legacy = `packages:\n  - .\n\n${WORKSPACE_SETTINGS}strictDepBuilds: true\nallowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  "${CORE_BUILD_PACKAGE}": true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`
  if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') === legacy) {
    writeFileSync(path, workspaceFile())
  }
}

/** Initializes the Desktop profile and disables third-party bundles during recovery. */
export class DesktopProjectManager {
  /**
   * @param paths - Electron-owned package state and reserved desktop profile paths.
   * @param runtime - location of the bundled application runtime.
   */
  constructor(
    readonly paths: DesktopPaths,
    readonly runtime: { readonly dsh: string },
  ) {}

  /**
   * Back up the profile patch and disable third-party bundles without loading application resources.
   * The caller must stop the Host first.
   * @returns Backup path after the locked profile write, or undefined if the patch was absent.
   */
  async disableAllPlugins(): Promise<string | undefined> {
    return this.withLock(() => sanitizeProfile('orsus', this.paths.profile, defaultDesktopProfileBundles(this.runtime.dsh)))
  }

  /**
   * Load application metadata and prepare the external plugin profile without installing packages.
   */
  async applyRelease(): Promise<void> {
    await this.withLock(() => {
      // Validation only: an unreadable or mismatched runtime descriptor stops preparation before the Host starts.
      readDesktopRuntime(this.runtime.dsh)
      migrateProfileSettings(this.paths.profile)
      const bundles = defaultDesktopProfileBundles(this.runtime.dsh)
      createPluginProfile(this.paths.profile, bundles)
      upgradeLegacyDesktopProfile(this.paths.profile, bundles)
      removeLinkProjections(this.paths.profile)
    })
  }

  private async withLock<T>(operation: () => T | Promise<T>): Promise<T> {
    mkdirSync(this.paths.profile, { recursive: true, mode: 0o700 })
    const lockPath = join(realpathSync(this.paths.profile), 'lock')
    let descriptor: number
    try {
      descriptor = openSync(lockPath, 'wx', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const lock = lstatSync(lockPath)
        if (lock.isSymbolicLink() || !lock.isFile()) {
          throw new Error('desktop project: profile lock is not a regular file')
        }
        const owner = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10)
        let active = !Number.isSafeInteger(owner) || owner <= 0
        if (!active) {
          try {
            process.kill(owner, 0)
            active = true
          } catch (signalError) {
            active = (signalError as NodeJS.ErrnoException).code !== 'ESRCH'
          }
        }
        if (active) throw new Error('desktop project: another profile operation is active')
        unlinkSync(lockPath)
        descriptor = openSync(lockPath, 'wx', 0o600)
      } else {
        throw error
      }
    }
    try {
      writeSync(descriptor, `${String(process.pid)}\n`)
      fsyncSync(descriptor)
      return await operation()
    } finally {
      closeSync(descriptor)
      unlinkSync(lockPath)
    }
  }
}

/** Create build-only project metadata for materializing the signed runtime. */
export function createRuntimeProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const packageSet = verifyDesktopCorePackageSet(projectDir, release.version)
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: desktopCorePackageOverrides(packageSet),
    orsus: { profile: { bundles: [...WEB_PROFILE.bundles] } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(
    join(projectDir, 'pnpm-workspace.yaml'),
    workspaceFile(desktopCorePackageOverrides(packageSet)),
    { mode: 0o600 },
  )
}

/**
 * Create metadata for the unpackaged development project that links the current workspace.
 * @param projectDir - Disposable development profile directory.
 * @param release - Release identity shared by the linked CLI package and Electron shell.
 */
export function createDevelopmentProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: {
      [ORSUS_PACKAGE]: release.version,
      [DESKTOP_HOST_PACKAGE]: release.version,
    },
    orsus: { profile: { bundles: [...WEB_PROFILE.bundles] } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(join(projectDir, 'pnpm-workspace.yaml'), workspaceFile(), { mode: 0o600 })
}

/**
 * Create the first external plugin profile without running a package manager.
 * @param projectDir - Desktop profile directory to initialize.
 * @param bundles - Bundle list written when initializing a new profile; defaults to the full Desktop workspace bundle set.
 */
export function createPluginProfile(projectDir: string, bundles: readonly string[] = defaultDesktopProfileBundles()): void {
  initProfile(projectDir, bundles)
}
