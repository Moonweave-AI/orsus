/**
 * Shared filesystem path helpers for Cantilune user data.
 *
 * @module @moonweaveai/cantilune-home-paths
 */

import { existsSync } from 'node:fs'
import { opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

/** Directory name for the default Cantilune home under the OS home. */
export const CANTILUNE_HOME_DIR_NAME = '.cantilune'

/** Compatibility alias for {@link CANTILUNE_HOME_DIR_NAME}. */
export const DSH_HOME_DIR_NAME = CANTILUNE_HOME_DIR_NAME

/** Legacy directory name for an existing pre-rename home under the OS home. */
export const LEGACY_DSH_HOME_DIR_NAME = '.dsh'

/** Stable user-facing display form for the default Cantilune home. */
export const DEFAULT_CANTILUNE_HOME_DISPLAY = `~/${CANTILUNE_HOME_DIR_NAME}`

/** Compatibility alias for {@link DEFAULT_CANTILUNE_HOME_DISPLAY}. */
export const DEFAULT_DSH_HOME_DISPLAY = DEFAULT_CANTILUNE_HOME_DISPLAY

/** Stable user-facing display form for the legacy `~/.dsh` home. */
export const LEGACY_DSH_HOME_DISPLAY = `~/${LEGACY_DSH_HOME_DIR_NAME}`

/** Environment variable that overrides the default Cantilune home. */
export const CANTILUNE_HOME_ENV = 'CANTILUNE_HOME'

/** Compatibility alias for {@link CANTILUNE_HOME_ENV}. */
export const DSH_HOME_ENV = CANTILUNE_HOME_ENV

/** Legacy environment variable accepted as a fallback for {@link CANTILUNE_HOME_ENV}. */
export const LEGACY_DSH_HOME_ENV = 'DSH_HOME'

/** Directory name for the default shared agent configuration root under the OS home. */
export const AGENTS_HOME_DIR_NAME = '.agents'

/** Stable user-facing display form for the default shared agent configuration root. */
export const DEFAULT_AGENTS_HOME_DISPLAY = `~/${AGENTS_HOME_DIR_NAME}`

/** Environment variable that overrides the default shared agent configuration root. */
export const CANTILUNE_AGENTS_HOME_ENV = 'CANTILUNE_AGENTS_HOME'

/** Compatibility alias for {@link CANTILUNE_AGENTS_HOME_ENV}. */
export const AGENTS_HOME_ENV = CANTILUNE_AGENTS_HOME_ENV

/** Legacy environment variable accepted as a fallback for {@link CANTILUNE_AGENTS_HOME_ENV}. */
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
 * Resolve the default Cantilune home (`~/.cantilune`) under `homeDir`.
 * @param homeDir - operating-system home directory; defaults to `os.homedir()`.
 * @returns the absolute default Cantilune home path.
 */
export function defaultCantiluneHome(homeDir: string = homedir()): string {
  return join(homeDir, CANTILUNE_HOME_DIR_NAME)
}

/**
 * Resolve the legacy `.dsh` home (`~/.dsh`) under `homeDir`.
 * @param homeDir - operating-system home directory; defaults to `os.homedir()`.
 * @returns the absolute legacy home path.
 */
export function legacyDshHome(homeDir: string = homedir()): string {
  return join(homeDir, LEGACY_DSH_HOME_DIR_NAME)
}

/**
 * Resolve the default Cantilune home using Node's platform path rules.
 * @returns the absolute default harness home path.
 */
export function defaultDshHome(): string {
  return defaultCantiluneHome()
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
 * Resolve the single-root Cantilune home.
 *
 * Precedence, highest first: an explicit configured path, `$CANTILUNE_HOME`,
 * `$DSH_HOME`, then `~/.cantilune` — falling back to `~/.dsh` when
 * `~/.cantilune` does not exist and `~/.dsh` does. Empty or whitespace-only
 * overrides are treated as unset, so a blank override never resolves the home
 * to the current working directory.
 * @param configured - explicit harness-home override, which has highest precedence.
 * @param env - environment mapping used to read `CANTILUNE_HOME`, `DSH_HOME`, and the OS home.
 * @returns the normalized absolute harness home path.
 */
export function resolveDshHome(configured?: string, env: Record<string, string | undefined> = process.env): string {
  const explicit = configured ?? nonBlank(env[CANTILUNE_HOME_ENV]) ?? nonBlank(env[LEGACY_DSH_HOME_ENV])
  if (explicit !== undefined) return resolve(expandHomePath(explicit))
  const osHome = envHomeDir(env)
  const primary = defaultCantiluneHome(osHome)
  const legacy = legacyDshHome(osHome)
  return resolve(!existsSync(primary) && existsSync(legacy) ? legacy : primary)
}

/** Compatibility alias for {@link resolveDshHome}. */
export const resolveCantiluneHome = resolveDshHome

/**
 * Resolve the shared agent configuration root.
 *
 * Precedence, highest first: an explicit configured path, `$CANTILUNE_AGENTS_HOME`,
 * `$DSH_AGENTS_HOME`, then `~/.agents`. The root holds configuration shared with
 * other agent tools, so it stays independent of the Cantilune home. Empty or
 * whitespace-only overrides are treated as unset, so a blank override never
 * resolves the root to the current working directory.
 * @param configured - explicit shared-root override, which has highest precedence.
 * @param env - environment mapping used to read `CANTILUNE_AGENTS_HOME` and `DSH_AGENTS_HOME`.
 * @returns the normalized absolute shared agent configuration root.
 */
export function resolveAgentsHome(configured?: string, env: Record<string, string | undefined> = process.env): string {
  const selected = configured
    ?? nonBlank(env[CANTILUNE_AGENTS_HOME_ENV])
    ?? nonBlank(env[LEGACY_AGENTS_HOME_ENV])
    ?? defaultAgentsHome()
  return resolve(expandHomePath(selected))
}

/**
 * Join path segments onto the resolved Cantilune home.
 * @param segments - path segments appended to the Harness home; an empty list returns the home itself.
 * @returns the normalized absolute joined path.
 */
export function dshHomePath(...segments: string[]): string {
  return join(resolveDshHome(), ...segments)
}

/** Compatibility alias for {@link dshHomePath}. */
export const cantiluneHomePath = dshHomePath

/**
 * Join path segments onto the resolved Harness home's `cache` directory without creating it; no arguments returns the directory itself.
 * @param optionsOrSegment - explicit home override, or the first path segment; omission uses the default home resolution.
 * @param segments - additional path segments after the first child, if any.
 * @returns the normalized absolute cache path.
 */
export function dshCachePath(optionsOrSegment: { dshHome?: string } | string = {}, ...segments: string[]): string {
  if (typeof optionsOrSegment === 'string') return dshHomePath('cache', optionsOrSegment, ...segments)
  return join(resolveDshHome(optionsOrSegment.dshHome), 'cache', ...segments)
}

/** Compatibility alias for {@link dshCachePath}. */
export const cantiluneCachePath = dshCachePath

/**
 * Describe a resolved harness home symbolically for user-facing display.
 *
 * It never returns an absolute machine path: the default home is labelled
 * `~/.cantilune`, the legacy home is labelled `~/.dsh`, and any configured home
 * is labelled `$CANTILUNE_HOME`.
 * @param resolvedHome - the absolute path returned by {@link resolveDshHome}.
 * @returns `~/.cantilune` for the default home, `~/.dsh` for the legacy home, otherwise `$CANTILUNE_HOME`.
 */
export function dshHomeDisplay(resolvedHome: string): string {
  if (resolvedHome === resolve(defaultCantiluneHome())) return DEFAULT_CANTILUNE_HOME_DISPLAY
  if (resolvedHome === resolve(legacyDshHome())) return LEGACY_DSH_HOME_DISPLAY
  return `$${CANTILUNE_HOME_ENV}`
}

/** Compatibility alias for {@link dshHomeDisplay}. */
export const cantiluneHomeDisplay = dshHomeDisplay

/**
 * Describe a resolved shared agent configuration root symbolically for user-facing display.
 *
 * It never returns an absolute machine path: the default root is labelled
 * `~/.agents`, and any configured root is labelled `$CANTILUNE_AGENTS_HOME`.
 * @param resolvedHome - the absolute path returned by {@link resolveAgentsHome}.
 * @returns `~/.agents` for the default root, otherwise `$CANTILUNE_AGENTS_HOME`.
 */
export function agentsHomeDisplay(resolvedHome: string): string {
  return rootDisplay(resolvedHome, defaultAgentsHome(), DEFAULT_AGENTS_HOME_DISPLAY, CANTILUNE_AGENTS_HOME_ENV)
}
