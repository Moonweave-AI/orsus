/**
 * Shared filesystem path helpers for Orsus user data.
 *
 * @module @moonweaveai/orsus-home-paths
 */

import { constants as fsConstants, existsSync, readdirSync, statSync } from 'node:fs'
import { copyFile, lstat, mkdir, opendir, readdir, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

/** Directory name for the default Orsus home under the OS home. */
export const ORSUS_HOME_DIR_NAME = '.orsus'

/** Legacy directory name for an existing pre-rename home under the OS home. */
export const LEGACY_ORSUS_HOME_DIR_NAME = '.dsh'

/** Legacy Cantilune directory name accepted as a fallback when `.orsus` is absent or unpopulated. */
export const LEGACY_CANTILUNE_HOME_DIR_NAME = '.cantilune'

/** Stable user-facing display form for the default Orsus home. */
export const DEFAULT_ORSUS_HOME_DISPLAY = `~/${ORSUS_HOME_DIR_NAME}`

/** Stable user-facing display form for the legacy `~/.dsh` home. */
export const LEGACY_ORSUS_HOME_DISPLAY = `~/${LEGACY_ORSUS_HOME_DIR_NAME}`

/** Stable user-facing display form for the legacy `~/.cantilune` home. */
export const LEGACY_CANTILUNE_HOME_DISPLAY = `~/${LEGACY_CANTILUNE_HOME_DIR_NAME}`

/**
 * User-owned data subdirectories stored under the Orsus home, decoupled from
 * the immutable application binary directory.
 */
export const ORSUS_USER_DATA_DIR_NAMES = [
  'storages',
  'sessions',
  'memory',
  'skills',
  'profiles',
  'credentials',
  'backups',
] as const

/** Top-level user configuration files that mark a populated Orsus home. */
export const ORSUS_USER_CONFIG_FILE_NAMES = [
  '.credentials.yaml',
  'cordis.yml',
  'cordis.patch.yml',
  'settings.json',
  'config.json',
  'auth.json',
] as const

/** Subdirectories copied non-destructively when merging a legacy home into `~/.orsus`. */
export const LEGACY_HOME_MERGE_DIR_NAMES = [
  'storages',
  'memory',
  'sessions',
  'profiles',
  'skills',
  'credentials',
  'spaces',
  'workspaces',
] as const

/** Result of a non-destructive legacy-home merge into `~/.orsus`. */
export interface LegacyHomeMergeResult {
  /** Whether at least one missing file was copied from the legacy home. */
  readonly merged: boolean
  /** POSIX-style relative paths copied into the target home. */
  readonly copiedFiles: readonly string[]
  /** POSIX-style relative paths preserved without overwriting in the target home. */
  readonly skippedFiles: readonly string[]
}

/** Ephemeral files ignored when checking whether a home directory holds user data. */
const EPHEMERAL_FILE_NAMES = new Set(['lock', '.DS_Store', 'Thumbs.db'])

/** Environment variable that overrides the default Orsus home. */
export const ORSUS_HOME_ENV = 'ORSUS_HOME'

/** Legacy environment variable accepted as a fallback for {@link ORSUS_HOME_ENV}. */
export const LEGACY_ORSUS_HOME_ENV = 'DSH_HOME'

/** Directory name for the default shared agent configuration root under the OS home. */
export const AGENTS_HOME_DIR_NAME = '.agents'

/** Stable user-facing display form for the default shared agent configuration root. */
export const DEFAULT_AGENTS_HOME_DISPLAY = `~/${AGENTS_HOME_DIR_NAME}`

/** Environment variable that overrides the default shared agent configuration root. */
export const ORSUS_AGENTS_HOME_ENV = 'ORSUS_AGENTS_HOME'

/** Compatibility alias for {@link ORSUS_AGENTS_HOME_ENV}. */
export const AGENTS_HOME_ENV = ORSUS_AGENTS_HOME_ENV

/** Legacy environment variable accepted as a fallback for {@link ORSUS_AGENTS_HOME_ENV}. */
export const LEGACY_AGENTS_HOME_ENV = 'DSH_AGENTS_HOME'

/**
 * Give a native filesystem watcher one canonical spelling of a path, even
 * when its final components do not exist yet. The deepest existing ancestor
 * is resolved through {@link realpath}; when a suffix is missing, that
 * ancestor is also proved to be an enumerable directory before the suffix is
 * restored. This prevents Windows from treating a regular-file ancestor as
 * ordinary absence, and prevents short-name aliases from being mixed with
 * long paths emitted by the native watcher backend.
 * @param path - Watch target or root, resolved against the current directory.
 * @returns the target with its existing ancestor canonicalized.
 * @throws when ancestor traversal encounters an error other than absence, or
 * the existing ancestor of a missing suffix is not an enumerable directory.
 */
export async function canonicalizeWatchPath(path: string): Promise<string> {
  let current = resolve(path)
  const missing: string[] = []
  while (true) {
    try {
      const canonical = await realpath(current)
      if (missing.length > 0) {
        // A Windows file-as-parent probe reports ENOENT. Opening the resolved
        // ancestor preserves the cross-platform directory requirement.
        const directory = await opendir(canonical)
        await directory.close()
      }
      return join(canonical, ...missing.reverse())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const parent = dirname(current)
      /* v8 ignore next -- a filesystem root exists, so traversal resolves before this guard */
      if (parent === current) throw error
      missing.push(basename(current))
      current = parent
    }
  }
}

/**
 * Resolve the default Orsus home (`~/.orsus`) under `homeDir`.
 * @param homeDir - operating-system home directory; defaults to `os.homedir()`.
 * @returns the absolute default Orsus home path.
 */
export function defaultOrsusHome(homeDir: string = homedir()): string {
  return join(homeDir, ORSUS_HOME_DIR_NAME)
}

/**
 * Resolve the legacy `.dsh` home (`~/.dsh`) under `homeDir`.
 * @param homeDir - operating-system home directory; defaults to `os.homedir()`.
 * @returns the absolute legacy `.dsh` home path.
 */
export function legacyDshHome(homeDir: string = homedir()): string {
  return join(homeDir, LEGACY_ORSUS_HOME_DIR_NAME)
}

/**
 * Resolve the legacy `.cantilune` home (`~/.cantilune`) under `homeDir`.
 * @param homeDir - operating-system home directory; defaults to `os.homedir()`.
 * @returns the absolute legacy `.cantilune` home path.
 */
export function legacyCantiluneHome(homeDir: string = homedir()): string {
  return join(homeDir, LEGACY_CANTILUNE_HOME_DIR_NAME)
}

/**
 * Check recursively whether a directory holds at least one non-ephemeral file.
 * @param directory - candidate directory path.
 * @param remainingDepth - recursion depth cap to keep startup resolution bounded.
 * @returns true when at least one non-ephemeral file exists inside `directory`.
 */
function directoryContainsUserDataFile(directory: string, remainingDepth: number): boolean {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch (_error) {
    // Missing or unreadable directory cannot contribute user data.
    return false
  }
  for (const entry of entries) {
    if (EPHEMERAL_FILE_NAMES.has(entry.name)) continue
    if (entry.isFile() || entry.isSymbolicLink()) return true
    if (entry.isDirectory() && remainingDepth > 0) {
      if (directoryContainsUserDataFile(join(directory, entry.name), remainingDepth - 1)) return true
    }
  }
  return false
}

/**
 * Determine whether `homePath` contains persisted Orsus user data rather than
 * being absent, empty, or populated only by transient stubs such as `cache/`.
 * @param homePath - candidate Orsus or legacy home directory.
 * @returns true when persisted user state or configuration files exist under `homePath`.
 */
export function hasOrsusUserData(homePath: string): boolean {
  try {
    if (!statSync(homePath).isDirectory()) return false
  } catch (_error) {
    // Absent or inaccessible home directory holds no user data.
    return false
  }
  for (const configFile of ORSUS_USER_CONFIG_FILE_NAMES) {
    try {
      if (statSync(join(homePath, configFile)).isFile()) return true
    } catch (_error) {
      // Missing config file: continue checking remaining markers.
    }
  }
  for (const dataDir of ORSUS_USER_DATA_DIR_NAMES) {
    if (directoryContainsUserDataFile(join(homePath, dataDir), 4)) return true
  }
  return false
}

async function pathExistsAny(targetPath: string): Promise<boolean> {
  try {
    await lstat(targetPath)
    return true
  } catch (_error) {
    // Absent path can safely accept a non-destructive copy.
    return false
  }
}

function sqliteSidecarBase(relPath: string): string | undefined {
  if (relPath.endsWith('-wal') || relPath.endsWith('-shm')) {
    const base = relPath.slice(0, -4)
    if (base.endsWith('.sqlite') || base.endsWith('.db')) return base
  }
  return undefined
}

async function copyFileNonDestructively(
  sourcePath: string,
  destPath: string,
  relPath: string,
  copiedFiles: string[],
  skippedFiles: string[],
  skippedSet: Set<string>,
): Promise<void> {
  const sidecarBase = sqliteSidecarBase(relPath)
  if (sidecarBase !== undefined && skippedSet.has(sidecarBase)) {
    skippedFiles.push(relPath)
    skippedSet.add(relPath)
    return
  }
  if (await pathExistsAny(destPath)) {
    skippedFiles.push(relPath)
    skippedSet.add(relPath)
    return
  }
  await mkdir(dirname(destPath), { recursive: true })
  try {
    await copyFile(sourcePath, destPath, fsConstants.COPYFILE_EXCL)
    copiedFiles.push(relPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      skippedFiles.push(relPath)
      skippedSet.add(relPath)
      return
    }
    throw error
  }
}

async function mergeDirectoryTree(
  sourceDir: string,
  destDir: string,
  relPrefix: string,
  remainingDepth: number,
  copiedFiles: string[],
  skippedFiles: string[],
  skippedSet: Set<string>,
): Promise<void> {
  let entries
  try {
    entries = await readdir(sourceDir, { withFileTypes: true })
  } catch (_error) {
    // Missing or unreadable legacy subdirectory has nothing to merge.
    return
  }
  // Sort lexicographically so base `.sqlite` files are evaluated before `-shm`/`-wal` sidecars.
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (EPHEMERAL_FILE_NAMES.has(entry.name)) continue
    if (entry.isSymbolicLink()) continue
    const nextRel = `${relPrefix}/${entry.name}`
    const nextSource = join(sourceDir, entry.name)
    const nextDest = join(destDir, entry.name)
    if (entry.isFile()) {
      await copyFileNonDestructively(nextSource, nextDest, nextRel, copiedFiles, skippedFiles, skippedSet)
    } else if (entry.isDirectory() && remainingDepth > 0) {
      await mergeDirectoryTree(nextSource, nextDest, nextRel, remainingDepth - 1, copiedFiles, skippedFiles, skippedSet)
    }
  }
}

/**
 * Copy missing user data non-destructively from a legacy home (`~/.dsh` or
 * `~/.cantilune`) into `orsusHome`. Existing files in `orsusHome` are never
 * overwritten, SQLite `-wal`/`-shm` sidecars are never mixed onto an existing
 * target database, and `legacyHome` is never modified or deleted. Repeated
 * calls are idempotent.
 * @param orsusHome - Target Orsus home directory (`~/.orsus`).
 * @param legacyHome - Source legacy home directory (`~/.dsh` or `~/.cantilune`).
 * @returns Summary of copied and preserved relative file paths.
 */
export async function mergeLegacyHomeIntoOrsusHome(
  orsusHome: string,
  legacyHome: string,
): Promise<LegacyHomeMergeResult> {
  const targetRoot = resolve(orsusHome)
  const sourceRoot = resolve(legacyHome)
  if (targetRoot === sourceRoot) {
    return { merged: false, copiedFiles: [], skippedFiles: [] }
  }
  try {
    if (!(await lstat(sourceRoot)).isDirectory()) {
      return { merged: false, copiedFiles: [], skippedFiles: [] }
    }
  } catch (_error) {
    // Absent legacy home requires no merge.
    return { merged: false, copiedFiles: [], skippedFiles: [] }
  }

  const copiedFiles: string[] = []
  const skippedFiles: string[] = []
  const skippedSet = new Set<string>()

  for (const fileName of ORSUS_USER_CONFIG_FILE_NAMES) {
    const sourcePath = join(sourceRoot, fileName)
    let info
    try {
      info = await lstat(sourcePath)
    } catch (_error) {
      // Missing optional root config file: continue.
      continue
    }
    if (!info.isFile()) continue
    await copyFileNonDestructively(sourcePath, join(targetRoot, fileName), fileName, copiedFiles, skippedFiles, skippedSet)
  }

  for (const dirName of LEGACY_HOME_MERGE_DIR_NAMES) {
    await mergeDirectoryTree(
      join(sourceRoot, dirName),
      join(targetRoot, dirName),
      dirName,
      8,
      copiedFiles,
      skippedFiles,
      skippedSet,
    )
  }

  return {
    merged: copiedFiles.length > 0,
    copiedFiles,
    skippedFiles,
  }
}

/**
 * Run {@link mergeLegacyHomeIntoOrsusHome} once per legacy home, so a file removed from `orsusHome` later is not copied
 * back. A marker file in `orsusHome` records the finished merge; a merge that throws leaves no marker and runs again.
 * @param orsusHome - Target Orsus home directory (`~/.orsus`).
 * @param legacyHome - Source legacy home directory (`~/.dsh` or `~/.cantilune`).
 * @returns Summary of the merge; nothing is copied when the marker exists.
 */
export async function mergeLegacyHomeOnce(orsusHome: string, legacyHome: string): Promise<LegacyHomeMergeResult> {
  const marker = join(resolve(orsusHome), `.merged-from-${basename(resolve(legacyHome)).replace(/^\.+/u, '')}`)
  if (await pathExistsAny(marker)) return { merged: false, copiedFiles: [], skippedFiles: [] }
  const result = await mergeLegacyHomeIntoOrsusHome(orsusHome, legacyHome)
  await writeFile(marker, '')
  return result
}

/**
 * Check whether `candidatePath` equals or resides inside `parentDir`.
 * @param candidatePath - path to test.
 * @param parentDir - enclosing directory boundary.
 * @returns true when `candidatePath` is `parentDir` or a descendant of it.
 */
export function isPathInsideDirectory(candidatePath: string, parentDir: string): boolean {
  const rel = relative(resolve(parentDir), resolve(candidatePath))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Verify that the user-data home is decoupled from the immutable application
 * binary/runtime directory carrying `desktop-runtime.json`.
 * @param userDataRoot - resolved Orsus user-data home directory.
 * @param runtimeRoot - immutable application binary or runtime directory.
 * @throws when `userDataRoot` equals or resides inside `runtimeRoot`.
 */
export function assertUserDataDecoupledFromRuntime(userDataRoot: string, runtimeRoot: string): void {
  if (isPathInsideDirectory(userDataRoot, runtimeRoot)) {
    throw new Error(
      `orsus home-paths: user data root "${resolve(userDataRoot)}" must stay outside immutable runtime "${resolve(runtimeRoot)}"`,
    )
  }
}

/**
 * Resolve the default shared agent configuration root using Node's platform path rules.
 * @returns the absolute default shared agent configuration root.
 */
export function defaultAgentsHome(): string {
  return join(homedir(), AGENTS_HOME_DIR_NAME)
}

/**
 * Expand supported tilde prefixes against the operating-system home.
 * @param path - configured path that may begin with `~`, `~/`, or `~\`.
 * @returns the expanded path, or the original value when no supported prefix is present.
 */
export function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/** Return `value` when it contains non-whitespace characters, otherwise `undefined`. */
function nonBlank(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined
}

/** Resolve the OS home directory corresponding to an environment mapping. */
function envHomeDir(env: Record<string, string | undefined>): string {
  if (env === process.env) return homedir()
  /* v8 ignore next -- platform-specific home environment variable */
  const envHome = (process.platform === 'win32' ? env['USERPROFILE'] : env['HOME'])?.trim()
  return envHome !== undefined && envHome.length > 0 ? envHome : homedir()
}

/**
 * Label one resolved user-data root symbolically for user-facing display.
 * @param resolvedRoot - absolute path returned by the matching resolver.
 * @param defaultRoot - absolute default root whose symbolic label applies to a match.
 * @param defaultLabel - symbolic label for the default root.
 * @param envName - environment variable name that labels any other root.
 * @returns the symbolic label.
 */
function rootDisplay(resolvedRoot: string, defaultRoot: string, defaultLabel: string, envName: string): string {
  return resolvedRoot === resolve(defaultRoot) ? defaultLabel : `$${envName}`
}

/**
 * Resolve the single-root Orsus home.
 *
 * Precedence, highest first: an explicit configured path, `$ORSUS_HOME`,
 * `$DSH_HOME`, then `~/.orsus`. When `~/.orsus` is absent or contains no user
 * data (such as an empty orphan directory or transient `cache/` stub), populated
 * legacy `~/.dsh` or `~/.cantilune` homes take precedence so upgrades never
 * start blank. Empty or whitespace-only overrides are treated as unset, so a
 * blank override never resolves the home to the current working directory.
 * @param configured - explicit harness-home override, which has highest precedence.
 * @param env - environment mapping used to read `ORSUS_HOME`, `DSH_HOME`, and the OS home.
 * @returns the normalized absolute harness home path.
 */
export function resolveOrsusHome(configured?: string, env: Record<string, string | undefined> = process.env): string {
  const explicit = configured ?? nonBlank(env[ORSUS_HOME_ENV]) ?? nonBlank(env[LEGACY_ORSUS_HOME_ENV])
  if (explicit !== undefined) return resolve(expandHomePath(explicit))
  const osHome = envHomeDir(env)
  const primary = defaultOrsusHome(osHome)
  const legacyDsh = legacyDshHome(osHome)
  const legacyCantilune = legacyCantiluneHome(osHome)
  if (hasOrsusUserData(primary)) return resolve(primary)
  if (hasOrsusUserData(legacyDsh)) return resolve(legacyDsh)
  if (hasOrsusUserData(legacyCantilune)) return resolve(legacyCantilune)
  if (!existsSync(primary)) {
    if (existsSync(legacyDsh)) return resolve(legacyDsh)
    if (existsSync(legacyCantilune)) return resolve(legacyCantilune)
  }
  return resolve(primary)
}

/**
 * Resolve the shared agent configuration root.
 *
 * Precedence, highest first: an explicit configured path, `$ORSUS_AGENTS_HOME`,
 * the legacy `$DSH_AGENTS_HOME`, then `~/.agents`. The root holds configuration shared with
 * other agent tools, so it stays independent of the Orsus home. Empty or
 * whitespace-only overrides are treated as unset, so a blank override never
 * resolves the root to the current working directory.
 * @param configured - explicit shared-root override, which has highest precedence.
 * @param env - environment mapping used to read `ORSUS_AGENTS_HOME` and `DSH_AGENTS_HOME`.
 * @returns the normalized absolute shared agent configuration root.
 */
export function resolveAgentsHome(configured?: string, env: Record<string, string | undefined> = process.env): string {
  const selected = configured
    ?? nonBlank(env[ORSUS_AGENTS_HOME_ENV])
    ?? nonBlank(env[LEGACY_AGENTS_HOME_ENV])
    ?? defaultAgentsHome()
  return resolve(expandHomePath(selected))
}

/**
 * Join path segments onto the resolved Orsus home.
 * @param segments - path segments appended to the Harness home; an empty list returns the home itself.
 * @returns the normalized absolute joined path.
 */
export function orsusHomePath(...segments: string[]): string {
  return join(resolveOrsusHome(), ...segments)
}

/**
 * Join path segments onto the resolved Harness home's `cache` directory without creating it; no arguments returns the directory itself.
 * @param optionsOrSegment - explicit home override, or the first path segment; omission uses the default home resolution.
 * @param segments - additional path segments after the first child, if any.
 * @returns the normalized absolute cache path.
 */
export function orsusCachePath(optionsOrSegment: { orsusHome?: string } | string = {}, ...segments: string[]): string {
  if (typeof optionsOrSegment === 'string') return orsusHomePath('cache', optionsOrSegment, ...segments)
  return join(resolveOrsusHome(optionsOrSegment.orsusHome), 'cache', ...segments)
}

/**
 * Join path segments onto the resolved Harness home's `backups` directory without creating it; no arguments returns the directory itself.
 * @param optionsOrSegment - explicit home override, or the first path segment; omission uses the default home resolution.
 * @param segments - additional path segments after the first child, if any.
 * @returns the normalized absolute backups path.
 */
export function orsusBackupsPath(optionsOrSegment: { orsusHome?: string } | string = {}, ...segments: string[]): string {
  if (typeof optionsOrSegment === 'string') return orsusHomePath('backups', optionsOrSegment, ...segments)
  return join(resolveOrsusHome(optionsOrSegment.orsusHome), 'backups', ...segments)
}

/**
 * Describe a resolved harness home symbolically for user-facing display.
 *
 * It never returns an absolute machine path: the default home is labelled
 * `~/.orsus`, legacy homes are labelled `~/.dsh` or `~/.cantilune`, and any
 * configured home is labelled `$ORSUS_HOME`.
 * @param resolvedHome - the absolute path returned by {@link resolveOrsusHome}.
 * @returns `~/.orsus`, `~/.dsh`, `~/.cantilune`, or `$ORSUS_HOME`.
 */
export function orsusHomeDisplay(resolvedHome: string): string {
  if (resolvedHome === resolve(defaultOrsusHome())) return DEFAULT_ORSUS_HOME_DISPLAY
  if (resolvedHome === resolve(legacyDshHome())) return LEGACY_ORSUS_HOME_DISPLAY
  if (resolvedHome === resolve(legacyCantiluneHome())) return LEGACY_CANTILUNE_HOME_DISPLAY
  return `$${ORSUS_HOME_ENV}`
}

/**
 * Describe a resolved shared agent configuration root symbolically for user-facing display.
 *
 * It never returns an absolute machine path: the default root is labelled
 * `~/.agents`, and any configured root is labelled `$ORSUS_AGENTS_HOME`.
 * @param resolvedHome - the absolute path returned by {@link resolveAgentsHome}.
 * @returns `~/.agents` for the default root, otherwise `$ORSUS_AGENTS_HOME`.
 */
export function agentsHomeDisplay(resolvedHome: string): string {
  return rootDisplay(resolvedHome, defaultAgentsHome(), DEFAULT_AGENTS_HOME_DISPLAY, ORSUS_AGENTS_HOME_ENV)
}
