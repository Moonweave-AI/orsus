/**
 * The `skill` kind: skills a workspace writes or installs for its agents, persisted canonically at
 * `$ORSUS_HOME/skills/<slug>/SKILL.md` with YAML frontmatter (`name`, `description`, `enabled`, `category`, `tags`)
 * and synchronized with `$ORSUS_HOME/skills/.disabled.json`, `ctx.skills`, and the workspace people domain.
 * @module @moonweaveai/orsus-experimental-workspace-people/skills
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { join, posix as posixPath, resolve, win32 as win32Path } from 'node:path'
import type { SkillCandidate, SkillViewOptions } from '@moonweaveai/orsus-skill'
import { sameHostPath, stripWin32NamespacePrefix } from '@moonweaveai/orsus-space'
import { ResidentId, SKILL_PLUGIN_ID, resolvePluginPermissions, type PluginPermission } from '@moonweaveai/orsus-experimental-resident'
import { amendWithApproval } from './charterAutonomy.ts'
import {
  EntityId, type EntityPatch, type EntitySummary, type SemanticField, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedKey, scopedTable, scopedTxTable, unscopeKey } from '@moonweaveai/orsus-storage-domain'
import type { SkillRecord } from './schema.ts'
import {
  EXTENSION_DOMAIN_CATEGORIES, classifyExtensionCategory, deriveExtensionTags, humanizePackageName,
  normalizeExtensionCategory, type ExtensionDomainCategory,
} from './plugins.ts'
import {
  PERSON_KIND, SKILL_KIND, bump, entityHref, humanTitle, inResidentPresetScope, invalid, pageOf, putPatch,
  resolveFromEntities, revOf, withInFlightPerson, approverPrincipalFor, type PeopleDomain, type PeopleEnv,
} from './support.ts'
import { resolveExtensionHomeDir, writeSkillFileAtomic } from '@moonweaveai/orsus-plugin-manager/extension-source'

/** The registry provider label and source of workspace skills. */
const PROVIDER = 'workspace-people'
/** Multi-space fallback provider name used when two Spaces define custom skills with the same slug. */
const SPACES_PROVIDER = 'workspace-people-spaces'

/** Maximum accepted skill body length in characters (64 KiB, matching `agent-instructions`). */
export const SKILL_BODY_MAX = 65_536

/** Durable KV record cap enforced by `schema.ts`; full bodies live canonically in `$ORSUS_HOME/skills/<slug>/SKILL.md`. */
export const KV_SKILL_BODY_MAX = 20_000

const SKILL_DESCRIPTION_MAX_LENGTH = 1024
const DISABLED_OVERRIDES_FILENAME = '.disabled.json'
// Staging directory lives outside $ORSUS_HOME/skills so failed cleanup never exposes trashed skills to discovery.
const TRASH_STAGING_DIRNAME = '.skills-trash-staging'
const TRASH_COMMITTED_SUFFIX = '.orsus-trash-committed'
const TRASH_MARKER_KIND = 'orsus-skill-trash'
// Share the per-file mutex across workspace-people and capability-catalog without adding a cross-package dependency.
const DISABLED_OVERRIDE_LOCKS_KEY = Symbol.for('orsus.skills.disabledOverrideLocks')
const SKILL_WRITE_LOCKS_KEY = Symbol.for('orsus.skills.writeLocks')
function getLockMap(symbol: symbol): Map<string, Promise<void>> {
  const scope = globalThis as Record<PropertyKey, unknown>
  const existing = scope[symbol]
  if (existing instanceof Map) return existing as Map<string, Promise<void>>
  const created = new Map<string, Promise<void>>()
  scope[symbol] = created
  return created
}
// Resolved staged directory paths owned by live in-flight delete calls; sweepTrashStaging never touches these.
const activeTrashStagePaths = new Set<string>()

async function withKeyedLock<T>(locks: Map<string, Promise<void>>, lockKey: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(lockKey) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolveLock) => { release = resolveLock })
  const tail = previous.then(() => current)
  locks.set(lockKey, tail)
  await previous
  try {
    return await work()
  } finally {
    release()
    if (locks.get(lockKey) === tail) locks.delete(lockKey)
  }
}

/**
 * Normalize a filesystem path into a platform-canonical lock key so Windows paths differing only in
 * drive/segment casing or `\\?\` extended-length prefixes serialize on the same mutex.
 * @param targetPath - path to normalize.
 * @param platform - target host platform (`process.platform` by default).
 * @returns canonical mutex key.
 */
export function normalizeSkillLockKey(targetPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return win32Path.resolve(stripWin32NamespacePrefix(targetPath)).toLowerCase()
  }
  return resolve(targetPath)
}

async function withDisabledOverrideLock<T>(disabledFile: string, work: () => Promise<T>): Promise<T> {
  return await withKeyedLock(getLockMap(DISABLED_OVERRIDE_LOCKS_KEY), normalizeSkillLockKey(disabledFile), work)
}

async function withSkillWriteLocks<T>(keys: readonly string[], work: () => Promise<T>): Promise<T> {
  const uniqueSorted = [...new Set(keys)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const locks = getLockMap(SKILL_WRITE_LOCKS_KEY)
  const acquire = (index: number): Promise<T> => {
    const key = uniqueSorted[index]
    if (key === undefined) return work()
    return withKeyedLock(locks, key, () => acquire(index + 1))
  }
  return await acquire(0)
}

function cloneSkillRuntimeMeta(meta: SkillRuntimeMeta | undefined): SkillRuntimeMeta | undefined {
  if (meta === undefined) return undefined
  return {
    ...meta,
    ...(meta.tags === undefined ? {} : { tags: [...meta.tags] }),
  }
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function readDisabledFileStrict(path: string): Promise<{ readonly existed: boolean; readonly slugs: Set<string> }> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error: unknown) {
    if (isEnoentError(error)) return { existed: false, slugs: new Set<string>() }
    throw error
  }
  return { existed: true, slugs: parseDisabledListStrict(raw, path) }
}

async function applyDisabledSkillOverrides(
  entries: readonly { readonly slug: string; readonly disabled: boolean }[],
  orsusHome?: string,
): Promise<void> {
  if (entries.length === 0) return
  const path = disabledOverridesPath(orsusHome)
  await withDisabledOverrideLock(path, async () => {
    const { slugs: current } = await readDisabledFileStrict(path)
    let changed = false
    for (const entry of entries) {
      const had = current.has(entry.slug)
      if (entry.disabled === had) continue
      if (entry.disabled) current.add(entry.slug)
      else current.delete(entry.slug)
      changed = true
    }
    if (!changed) return
    const dir = resolveOrsusSkillsDir(orsusHome)
    await mkdir(dir, { recursive: true })
    const sorted = [...current].sort((a, b) => a.localeCompare(b))
    const tmpPath = `${path}.tmp-${process.pid}-${randomUUID()}`
    try {
      await writeFile(tmpPath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8')
      await rename(tmpPath, path)
    } catch (error: unknown) {
      await rm(tmpPath, { force: true })
      throw error
    }
  })
}

interface VerifiedStagingRoot {
  readonly dev: string
  readonly ino: string
  readonly realStaging: string
}

interface CommittedTrashMarker {
  readonly kind: typeof TRASH_MARKER_KIND
  readonly version: 2
  readonly entry: string
  readonly dev: string
  readonly ino: string
}

/** Fixed-length SHA-256 marker basename keeping marker names well under 255-byte filesystem limits even for 200-char skill IDs. */
function trashMarkerName(entryName: string): string {
  const digest = createHash('sha256').update(entryName).digest('hex')
  return `.${digest}${TRASH_COMMITTED_SUFFIX}`
}

function sameRootId(a: VerifiedStagingRoot, b: VerifiedStagingRoot, platform: NodeJS.Platform = process.platform): boolean {
  return a.dev === b.dev && a.ino === b.ino && sameHostPath(a.realStaging, b.realStaging, platform)
}

async function matchesCommittedDirectory(candidatePath: string, dev: string, ino: string): Promise<boolean> {
  const entryStat = await lstat(candidatePath, { bigint: true })
  return !entryStat.isSymbolicLink()
    && entryStat.isDirectory()
    && entryStat.dev.toString() === dev
    && entryStat.ino.toString() === ino
}

async function ensureAndVerifyStagingRoot(homeDir: string, stagingRoot: string): Promise<VerifiedStagingRoot | undefined> {
  try {
    await lstat(stagingRoot)
  } catch (error: unknown) {
    if (!isEnoentError(error)) return undefined
    await mkdir(stagingRoot, { recursive: true })
  }
  return await verifyStagingRoot(homeDir, stagingRoot)
}

/**
 * Preserve an unreadable/unrestorable skill manifest inside the verified staging root outside `skills/`.
 * Never throws: returns a status suffix describing either the saved backup path or why backup failed.
 * @param homeDir - resolved Orsus home directory.
 * @param skillSlug - skill identifier used for the backup filename.
 * @param priorText - original `SKILL.md` contents captured before installation.
 * @returns human-readable parenthetical note for inclusion in the unresolved-rollback error message.
 */
export async function stashUnrestoredSkillManifest(
  homeDir: string,
  skillSlug: string,
  priorText: string | undefined,
): Promise<string> {
  if (priorText === undefined) return ''
  try {
    const stagingRoot = join(homeDir, TRASH_STAGING_DIRNAME)
    const verified = await ensureAndVerifyStagingRoot(homeDir, stagingRoot)
    if (verified === undefined) {
      return ` (backup skipped: staging root "${stagingRoot}" is not a real directory contained within "${homeDir}")`
    }
    const holdFile = join(stagingRoot, `.rollback-unrestored-${skillSlug}-${randomUUID()}.md`)
    await writeFile(holdFile, priorText, 'utf8')
    return ` (original manifest preserved at ${holdFile})`
  } catch (backupErr: unknown) {
    const msg = backupErr instanceof Error ? backupErr.message : String(backupErr)
    return ` (backup failed: ${msg})`
  }
}

/**
 * Verify that `realStaging` resolves to the direct `.skills-trash-staging` child of `realHome` on `platform`,
 * tolerating Windows drive-letter case differences and `\\?\` extended-length prefixes.
 * @param realHome - resolved realpath of the Orsus home directory.
 * @param realStaging - resolved realpath of the trash staging directory.
 * @param platform - target host platform (`process.platform` by default).
 * @returns true when `realStaging` is the expected direct child of `realHome`.
 */
export function isExpectedStagingRealPath(
  realHome: string,
  realStaging: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathMod = platform === 'win32' ? win32Path : posixPath
  const cleanHome = platform === 'win32' ? stripWin32NamespacePrefix(realHome) : realHome
  return sameHostPath(realStaging, pathMod.join(cleanHome, TRASH_STAGING_DIRNAME), platform)
}

async function verifyStagingRoot(
  homeDir: string,
  stagingRoot: string,
  platform: NodeJS.Platform = process.platform,
): Promise<VerifiedStagingRoot | undefined> {
  try {
    const stat = await lstat(stagingRoot, { bigint: true })
    if (stat.isSymbolicLink() || !stat.isDirectory()) return undefined
    const [realHome, realStaging] = await Promise.all([realpath(homeDir), realpath(stagingRoot)])
    if (!isExpectedStagingRealPath(realHome, realStaging, platform)) return undefined
    return { dev: stat.dev.toString(), ino: stat.ino.toString(), realStaging }
  } catch (_statError: unknown) {
    // Missing or unreadable staging root cannot be verified safe for staging or deletion.
    return undefined
  }
}

async function readCommittedTrashMarker(markerPath: string, markerFileName: string): Promise<CommittedTrashMarker | undefined> {
  try {
    const stat = await lstat(markerPath)
    if (stat.isSymbolicLink() || !stat.isFile()) return undefined
    const parsed: unknown = JSON.parse(await readFile(markerPath, 'utf8'))
    if (
      typeof parsed !== 'object'
      || parsed === null
      || !('kind' in parsed) || parsed.kind !== TRASH_MARKER_KIND
      || !('version' in parsed) || parsed.version !== 2
      || !('entry' in parsed) || typeof parsed.entry !== 'string'
      || parsed.entry === '' || parsed.entry === '.' || parsed.entry === '..'
      || parsed.entry.includes('/') || parsed.entry.includes('\\')
      || !('dev' in parsed) || typeof parsed.dev !== 'string' || !/^\d+$/.test(parsed.dev)
      || !('ino' in parsed) || typeof parsed.ino !== 'string' || !/^\d+$/.test(parsed.ino)
    ) {
      return undefined
    }
    if (markerFileName !== trashMarkerName(parsed.entry)) return undefined
    return {
      kind: TRASH_MARKER_KIND,
      version: 2,
      entry: parsed.entry,
      dev: parsed.dev,
      ino: parsed.ino,
    }
  } catch (_markerError: unknown) {
    // Missing, unreadable, or malformed markers leave the entry untouched.
    return undefined
  }
}

async function writeTrashCommittedMarker(
  stagingRoot: string,
  stagedTrashDir: string,
  entryName: string,
  expectedId: { readonly dev: string; readonly ino: string },
): Promise<{ readonly markerPath: string; readonly dev: string; readonly ino: string } | undefined> {
  try {
    if (!await matchesCommittedDirectory(stagedTrashDir, expectedId.dev, expectedId.ino)) return undefined
    const markerPath = join(stagingRoot, trashMarkerName(entryName))
    const payload: CommittedTrashMarker = {
      kind: TRASH_MARKER_KIND,
      version: 2,
      entry: entryName,
      dev: expectedId.dev,
      ino: expectedId.ino,
    }
    await writeFile(markerPath, `${JSON.stringify(payload)}\n`, 'utf8')
    return { markerPath, dev: expectedId.dev, ino: expectedId.ino }
  } catch (_markerWriteError: unknown) {
    // Without a committed marker bound to original directory identity, later sweeps leave the entry untouched.
    return undefined
  }
}

async function sweepTrashStaging(
  homeDir: string,
  stagingRoot: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const rootId = await verifyStagingRoot(homeDir, stagingRoot, platform)
  if (rootId === undefined) return
  let entries: string[]
  try {
    entries = await readdir(stagingRoot)
  } catch (_readError: unknown) {
    // Keep staging directory for a later retry when unreadable.
    return
  }
  const pathMod = platform === 'win32' ? win32Path : posixPath
  const resolvedRoot = pathMod.resolve(platform === 'win32' ? stripWin32NamespacePrefix(stagingRoot) : stagingRoot)
  const entrySet = new Set(entries)
  for (const name of entries) {
    if (!name.endsWith(TRASH_COMMITTED_SUFFIX)) continue
    const markerPath = join(stagingRoot, name)
    const marker = await readCommittedTrashMarker(markerPath, name)
    if (marker === undefined) continue
    const candidatePath = join(stagingRoot, marker.entry)
    const candidateParent = pathMod.dirname(
      pathMod.resolve(platform === 'win32' ? stripWin32NamespacePrefix(candidatePath) : candidatePath),
    )
    if (!sameHostPath(candidateParent, resolvedRoot, platform)) continue
    if (activeTrashStagePaths.has(normalizeSkillLockKey(candidatePath, platform))) continue
    if (!entrySet.has(marker.entry)) {
      try {
        const latestRoot = await verifyStagingRoot(homeDir, stagingRoot, platform)
        if (latestRoot === undefined || !sameRootId(rootId, latestRoot, platform)) return
        await rm(markerPath, { force: true })
      } catch (_rmMarkerError: unknown) {
        // Retain orphaned marker until cleanup succeeds.
      }
      continue
    }
    try {
      if (!await matchesCommittedDirectory(candidatePath, marker.dev, marker.ino)) continue
      const latestRoot = await verifyStagingRoot(homeDir, stagingRoot, platform)
      if (latestRoot === undefined || !sameRootId(rootId, latestRoot, platform)) return
      if (!await matchesCommittedDirectory(candidatePath, marker.dev, marker.ino)) continue
      await rm(candidatePath, { recursive: true, force: true })
      await rm(markerPath, { force: true })
    } catch (_rmError: unknown) {
      // Leave unremovable staged entries outside discovery with their committed marker for future cleanup attempts.
    }
  }
}

/** Supplementary skill metadata read from or written to canonical `SKILL.md` frontmatter. */
export interface SkillRuntimeMeta {
  readonly category?: ExtensionDomainCategory | undefined
  readonly tags?: readonly string[] | undefined
  readonly fullBody?: string | undefined
  readonly digest?: string | undefined
  readonly source?: string | undefined
  readonly version?: string | undefined
  readonly filePath?: string | undefined
  readonly enabled?: boolean | undefined
}

/** Input fields used to render a canonical `$ORSUS_HOME/skills/<slug>/SKILL.md` document. */
export interface CanonicalSkillFormatInput {
  readonly slug: string
  readonly description: string
  readonly body: string
  readonly enabled: boolean
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
  readonly source?: string | undefined
  readonly version?: string | undefined
  readonly approvedBy?: string | undefined
}

/** Parsed representation of a canonical `$ORSUS_HOME/skills/<slug>/SKILL.md` file on disk. */
export interface CanonicalSkillDiskRecord {
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly enabled?: boolean | undefined
  readonly category?: ExtensionDomainCategory | undefined
  readonly tags?: readonly string[] | undefined
  readonly source?: string | undefined
  readonly version?: string | undefined
  readonly digest?: string | undefined
  readonly body: string
  readonly filePath: string
}

/** Shared handle managing skill registry synchronization and canonical disk projection across `skills` and `extension-normalizer`. */
export interface SkillRegistrarHandle {
  /** Re-sync one stored skill into `ctx.skills`. */
  sync(spaceId: string, id: string): void
  /** Store supplementary metadata hints for one skill (disk `SKILL.md` remains authoritative when present). */
  setMeta(spaceId: string, id: string, meta: SkillRuntimeMeta): void
  /** Read raw in-memory metadata hints without merging canonical disk `SKILL.md`. */
  getRawMeta?(spaceId: string, id: string): SkillRuntimeMeta | undefined
  /** Replace or clear raw in-memory metadata hints exactly as captured earlier. */
  restoreMeta?(spaceId: string, id: string, meta: SkillRuntimeMeta | undefined): void
  /** Clear any in-memory supplementary metadata hints stored for one skill. */
  clearMeta(spaceId: string, id: string): void
  /** Unregister a skill from `ctx.skills` immediately without re-reading the DB row. */
  unregister(spaceId: string, id: string): void
  /** Read metadata for one skill from canonical disk `SKILL.md` first, falling back to any in-memory hint. */
  getMeta(spaceId: string, id: string): SkillRuntimeMeta | undefined
  /** Build a full `WorkspaceEntity` for one stored skill row with category, tags, and unclipped body. */
  entityOf(spaceId: string, id: string, row: SkillRecord): WorkspaceEntity
  /** Invalidate any live `SkillGate` / multi-space provider bound to this registrar. */
  invalidateGate?(): void
  /** Subscribe a gate/provider invalidation callback; returns a disposer. */
  onGateInvalidate?(callback: () => void): () => void
  /** Return the Space ID currently holding the `ctx.skills.register()` slot for `skillName`, if any. */
  registeredSpaceFor?(skillName: string): string | undefined
  /** Unregister every runtime skill contribution owned by this handle. */
  dispose(): void
}

/**
 * Resolve the user's Orsus home directory matching `@moonweaveai/orsus-home-paths` precedence.
 * @param configured - optional explicit home directory override.
 * @returns resolved absolute home directory path.
 */
export function resolveOrsusHomeDir(configured?: string): string {
  return resolveExtensionHomeDir(configured)
}

/**
 * Resolve the canonical `$ORSUS_HOME/skills` directory path.
 * @param orsusHome - optional explicit home directory override.
 * @returns absolute skills root directory.
 */
export function resolveOrsusSkillsDir(orsusHome?: string): string {
  return join(resolveOrsusHomeDir(orsusHome), 'skills')
}

/**
 * Resolve the canonical directory `$ORSUS_HOME/skills/<slug>` for one skill.
 * @param skillSlug - kebab-case skill slug.
 * @param orsusHome - optional explicit home directory override.
 * @returns absolute directory path for the skill bundle.
 */
export function canonicalSkillDir(skillSlug: string, orsusHome?: string): string {
  return join(resolveOrsusSkillsDir(orsusHome), skillSlug)
}

/**
 * Resolve the canonical file path `$ORSUS_HOME/skills/<slug>/SKILL.md` for one skill.
 * @param skillSlug - kebab-case skill slug.
 * @param orsusHome - optional explicit home directory override.
 * @returns absolute path to `SKILL.md`.
 */
export function canonicalSkillPath(skillSlug: string, orsusHome?: string): string {
  return join(canonicalSkillDir(skillSlug, orsusHome), 'SKILL.md')
}

/**
 * Resolve the shared disabled skills override file `$ORSUS_HOME/skills/.disabled.json`.
 * @param orsusHome - optional explicit home directory override.
 * @returns absolute path to `.disabled.json`.
 */
export function disabledOverridesPath(orsusHome?: string): string {
  return join(resolveOrsusSkillsDir(orsusHome), DISABLED_OVERRIDES_FILENAME)
}

function parseDisabledList(raw: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(raw)
    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && 'disabled' in parsed && Array.isArray(parsed.disabled)
        ? parsed.disabled
        : []
    const out = new Set<string>()
    for (const item of list) {
      if (typeof item === 'string' && item.trim() !== '') out.add(item.trim())
    }
    return out
  } catch (_error: unknown) {
    // Malformed override file is ignored so valid skills continue loading.
    return new Set<string>()
  }
}

function readDisabledOverrideRaw(orsusHome?: string): { readonly path: string; readonly raw: string } | undefined {
  const path = disabledOverridesPath(orsusHome)
  try {
    return { path, raw: readFileSync(path, 'utf8') }
  } catch (error: unknown) {
    if (isEnoentError(error)) return undefined
    throw error
  }
}

/**
 * Read the current set of disabled skill names from `$ORSUS_HOME/skills/.disabled.json`.
 * @param orsusHome - optional explicit home directory override.
 * @returns set of disabled skill names.
 */
export function readDisabledSkillOverrides(orsusHome?: string): Set<string> {
  const loaded = readDisabledOverrideRaw(orsusHome)
  return loaded === undefined ? new Set<string>() : parseDisabledList(loaded.raw)
}

function parseDisabledListStrict(raw: string, path: string): Set<string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    throw new Error(`Disabled skills override file "${path}" is malformed JSON; refusing to overwrite existing overrides.`, { cause: error })
  }
  let list: unknown[]
  if (Array.isArray(parsed)) {
    list = parsed
  } else if (typeof parsed === 'object' && parsed !== null && 'disabled' in parsed && Array.isArray(parsed.disabled)) {
    list = parsed.disabled
  } else {
    throw new Error(`Disabled skills override file "${path}" has an invalid format; refusing to overwrite existing overrides.`)
  }
  if (!list.every((item): item is string => typeof item === 'string')) {
    throw new Error(`Disabled skills override file "${path}" contains non-string entries; refusing to overwrite existing overrides.`)
  }
  const out = new Set<string>()
  for (const item of list) {
    const trimmed = item.trim()
    if (trimmed !== '') out.add(trimmed)
  }
  return out
}

function readDisabledSkillOverridesStrict(orsusHome?: string): Set<string> {
  const loaded = readDisabledOverrideRaw(orsusHome)
  return loaded === undefined ? new Set<string>() : parseDisabledListStrict(loaded.raw, loaded.path)
}

/**
 * Read and strictly validate `$ORSUS_HOME/skills/.disabled.json` in one operation so callers distinguish true
 * `ENOENT` absence from `EACCES`/`ENOTDIR`/`EIO` failures without an `existsSync` TOCTOU window.
 * @param orsusHome - optional explicit home directory override.
 * @returns whether `.disabled.json` existed and its validated disabled skill names.
 */
export async function readDisabledSkillOverrideState(
  orsusHome?: string,
): Promise<{ readonly existed: boolean; readonly slugs: Set<string> }> {
  return await readDisabledFileStrict(disabledOverridesPath(orsusHome))
}

/**
 * Validate `$ORSUS_HOME/skills/.disabled.json` strictly without mutating disk so callers fail closed before changing
 * canonical `SKILL.md` files or directories.
 * @param orsusHome - optional explicit home directory override.
 * @returns validated set of disabled skill names (empty when `.disabled.json` does not exist).
 */
export async function assertDisabledSkillOverridesReadable(orsusHome?: string): Promise<Set<string>> {
  return (await readDisabledSkillOverrideState(orsusHome)).slugs
}

/**
 * Update `$ORSUS_HOME/skills/.disabled.json` to mark one skill disabled or re-enabled.
 * Fails closed when an existing `.disabled.json` is unreadable or malformed so prior disables are never erased.
 * @param skillSlug - skill name/slug to toggle.
 * @param disabled - `true` to disable, `false` to re-enable.
 * @param orsusHome - optional explicit home directory override.
 * @returns resolves after the override file is updated (or left untouched if no change was needed).
 */
export async function writeDisabledSkillOverride(
  skillSlug: string,
  disabled: boolean,
  orsusHome?: string,
): Promise<void> {
  await applyDisabledSkillOverrides([{ slug: skillSlug, disabled }], orsusHome)
}

function yamlQuote(value: string): string {
  const singleLine = value.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
  return JSON.stringify(singleLine)
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(trimmed)
      return typeof decoded === 'string' ? decoded : trimmed.slice(1, -1)
    } catch (_error: unknown) {
      // Fall back to literal unwrapping when a quoted string contains invalid JSON escapes.
      return trimmed.slice(1, -1)
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseTagList(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const trimmed = raw.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        const list = parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(s => s.trim())
        return list.length > 0 ? list : undefined
      }
    } catch (_error: unknown) {
      // Fall back to comma parsing below for unquoted YAML flow arrays.
      const inner = trimmed.replace(/^\[|\]$/g, '')
      const list = inner.split(',').map(part => unquoteYamlScalar(part).trim()).filter(Boolean)
      return list.length > 0 ? list : undefined
    }
  }
  const list = trimmed.split(',').map(part => unquoteYamlScalar(part).trim()).filter(Boolean)
  return list.length > 0 ? list : undefined
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined
  switch (raw.trim().toLowerCase()) {
    case 'true':
    case 'yes':
    case 'on':
    case '1':
      return true
    case 'false':
    case 'no':
    case 'off':
    case '0':
      return false
    default:
      return undefined
  }
}

/**
 * Render canonical `$ORSUS_HOME/skills/<slug>/SKILL.md` Markdown with YAML frontmatter carrying
 * `name`, `description`, `enabled`, `category`, `tags`, and `metadata`, plus a content SHA-256 digest.
 * @param input - canonical skill attributes and body.
 * @returns formatted Markdown document and `sha256:<hex>` digest.
 */
export function formatCanonicalSkillMarkdown(
  input: CanonicalSkillFormatInput,
): { readonly markdown: string; readonly digest: string } {
  const description = (input.description.trim() !== '' ? input.description.trim() : `Skill ${input.slug}`).slice(0, SKILL_DESCRIPTION_MAX_LENGTH)
  const body = input.body.slice(0, SKILL_BODY_MAX)
  const version = input.version !== undefined && input.version.trim() !== '' ? input.version.trim() : '1.0.0'
  const source = input.source !== undefined && input.source.trim() !== '' ? input.source.trim() : 'workspace'
  const approvedBy = input.approvedBy !== undefined && input.approvedBy.trim() !== '' ? input.approvedBy.trim() : 'workspace'
  const cleanTags = [...new Set(input.tags.map(tag => tag.trim()).filter(Boolean))]
  const contentHash = createHash('sha256')
    .update(`${input.slug}\0${description}\0${body}`)
    .digest('hex')
  const digest = `sha256:${contentHash}`
  const frontmatterLines = [
    '---',
    `name: ${input.slug}`,
    `description: ${yamlQuote(description)}`,
    `enabled: ${input.enabled ? 'true' : 'false'}`,
    `category: ${yamlQuote(input.category)}`,
    `tags: ${JSON.stringify(cleanTags)}`,
    'metadata:',
    `  category: ${yamlQuote(input.category)}`,
    `  source: ${yamlQuote(source)}`,
    `  version: ${yamlQuote(version)}`,
    `  digest: ${yamlQuote(digest)}`,
    `  approvedBy: ${yamlQuote(approvedBy)}`,
    `  tags: ${yamlQuote(cleanTags.join(','))}`,
    '---',
  ]
  const markdown = body === '' ? `${frontmatterLines.join('\n')}\n` : `${frontmatterLines.join('\n')}\n\n${body}\n`
  return { markdown, digest }
}

/**
 * Parse one indented `key: value` frontmatter metadata line and store non-empty values in `metadata`.
 * @param rawLine - raw indented YAML line inside a `metadata:` block.
 * @param metadata - target metadata map mutated in place when a non-empty value matches.
 */
export function parseIndentedMetadataEntry(rawLine: string, metadata: Record<string, string>): void {
  const kv = /^\s+([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rawLine)
  if (kv === null) return
  const key = kv[1] as string
  const val = unquoteYamlScalar(kv[2] ?? '')
  if (val !== '') metadata[key] = val
}

/**
 * Read and parse a canonical `$ORSUS_HOME/skills/<slug>/SKILL.md` file from disk.
 * @param filePath - absolute path to `SKILL.md`.
 * @returns parsed frontmatter fields and full unclipped body, or `undefined` if absent or unreadable.
 */
export function parseCanonicalSkillFile(filePath: string): CanonicalSkillDiskRecord | undefined {
  if (filePath === '' || !existsSync(filePath)) return undefined
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (_error: unknown) {
    // Missing or inaccessible disk file falls back cleanly to the caller.
    return undefined
  }
  const trimmedStart = raw.replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(trimmedStart)
  if (match === null) {
    return { body: trimmedStart.trim(), filePath }
  }
  const yamlBlock = match[1] ?? ''
  const rawBody = match[2] ?? ''
  const body = rawBody.replace(/^\r?\n/, '').replace(/\r?\n$/, '')
  const fields: Record<string, string> = {}
  const metadata: Record<string, string> = {}
  const listTags: string[] = []
  let section: 'root' | 'metadata' | 'tags' = 'root'
  for (const rawLine of yamlBlock.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    if (/^metadata\s*:\s*$/i.test(trimmed)) {
      section = 'metadata'
      continue
    }
    if (/^tags\s*:\s*$/i.test(trimmed)) {
      section = 'tags'
      continue
    }
    if (section === 'metadata' && /^\s{2,}/.test(rawLine)) {
      parseIndentedMetadataEntry(rawLine, metadata)
      continue
    }
    if (section === 'tags' && /^\s*-\s+/.test(rawLine)) {
      const item = unquoteYamlScalar(rawLine.replace(/^\s*-\s+/, ''))
      if (item !== '') listTags.push(item)
      continue
    }
    section = 'root'
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rawLine)
    if (kv !== null) {
      const key = kv[1] as string
      const val = unquoteYamlScalar(kv[2] ?? '')
      if (val !== '') fields[key] = val
    }
  }
  const category = normalizeExtensionCategory(fields['category'] ?? metadata['category'])
  const tags = listTags.length > 0
    ? listTags
    : parseTagList(fields['tags']) ?? parseTagList(metadata['tags'])
  const enabled = parseOptionalBool(fields['enabled'])
  const source = metadata['source'] ?? fields['source']
  const version = metadata['version'] ?? fields['version']
  const digest = metadata['digest'] ?? fields['digest']
  return {
    ...(fields['name'] === undefined ? {} : { name: fields['name'] }),
    ...(fields['description'] === undefined ? {} : { description: fields['description'] }),
    ...(enabled === undefined ? {} : { enabled }),
    ...(category === undefined ? {} : { category }),
    ...(tags === undefined ? {} : { tags }),
    ...(source === undefined ? {} : { source }),
    ...(version === undefined ? {} : { version }),
    ...(digest === undefined ? {} : { digest }),
    body,
    filePath,
  }
}

/**
 * Write a canonical `$ORSUS_HOME/skills/<slug>/SKILL.md` file to disk atomically via temp file + rename.
 * @param input - canonical skill attributes and body.
 * @param orsusHome - optional explicit home directory override.
 * @param onCommitted - optional hook invoked strictly after `rename` commits the destination manifest.
 * @returns written path, digest, and rendered Markdown.
 */
export async function writeCanonicalSkillFile(
  input: CanonicalSkillFormatInput,
  orsusHome?: string,
  onCommitted?: () => void,
): Promise<{ readonly path: string; readonly digest: string; readonly markdown: string }> {
  const { markdown, digest } = formatCanonicalSkillMarkdown(input)
  const dir = canonicalSkillDir(input.slug, orsusHome)
  const path = join(dir, 'SKILL.md')
  await mkdir(dir, { recursive: true })
  await writeSkillFileAtomic(path, markdown)
  onCommitted?.()
  return { path, digest, markdown }
}

/**
 * Remove `$ORSUS_HOME/skills/<slug>/` from disk if it exists.
 * @param skillSlug - skill directory slug to remove.
 * @param orsusHome - optional explicit home directory override.
 * @returns resolves after the directory is deleted.
 */
export async function removeCanonicalSkillDir(skillSlug: string, orsusHome?: string): Promise<void> {
  await rm(canonicalSkillDir(skillSlug, orsusHome), { recursive: true, force: true })
}

/**
 * Restore only the `SKILL.md` file (and remove `skillDir` only if newly created and empty) after a failed override write.
 * Never recursively removes a pre-existing directory that may hold unrelated skill files.
 * @param skillDir - canonical `$ORSUS_HOME/skills/<slug>` directory path.
 * @param skillFile - canonical `SKILL.md` file path.
 * @param dirExistedBefore - whether `skillDir` existed before the failed write.
 * @param priorSkillText - previous `SKILL.md` contents, or `undefined` when absent before the write.
 * @param expectedWrittenHash - optional SHA-256 hex digest of the file written by this attempt;
 *   skips rollback if a concurrent writer changed `SKILL.md`.
 */
export async function rollbackWrittenSkillFile(
  skillDir: string,
  skillFile: string,
  dirExistedBefore: boolean,
  priorSkillText: string | undefined,
  expectedWrittenHash?: string,
): Promise<void> {
  if (expectedWrittenHash !== undefined) {
    let currentHash: string | undefined
    try {
      const currentText = await readFile(skillFile, 'utf8')
      currentHash = sha256Text(currentText)
    } catch (_readErr: unknown) {
      // File already missing; do not recreate or overwrite concurrently removed content.
      return
    }
    if (currentHash !== expectedWrittenHash) return
  }
  if (priorSkillText !== undefined) {
    await writeSkillFileAtomic(skillFile, priorSkillText)
    return
  }
  await rm(skillFile, { force: true })
  if (!dirExistedBefore) {
    try {
      await rmdir(skillDir)
    } catch (_rmdirError: unknown) {
      // Preserve directory when non-empty (unrelated concurrent files) or already removed.
    }
  }
}

function emitSkillFilesystemReload(ctx: PeopleEnv['ctx'], changedPath?: string): void {
  ;(ctx as { emit(name: string, ...args: unknown[]): void }).emit('skill-filesystem/reload', changedPath)
}

const bilingualField: SemanticField<[string, string]> = {
  meta: {
    type: 'tuple<string, string>',
    required: true,
    description: 'Bilingual [zh, en] text pair.',
  },
  parse(raw, fieldName) {
    if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== 'string' || typeof raw[1] !== 'string') {
      return { ok: false, message: `Field '${fieldName}' must be a [zh, en] string pair.` }
    }
    if (raw[0].length > 200 || raw[1].length > 200) {
      return { ok: false, message: `Field '${fieldName}' entries must be at most 200 characters.` }
    }
    return { ok: true, value: [raw[0], raw[1]] }
  },
}

const skillNameField: SemanticField<string | [string, string]> = {
  meta: {
    type: 'string | tuple<string, string>',
    required: true,
    aliases: ['title'],
    description: 'Skill name string or [zh, en] bilingual tuple.',
  },
  parse(raw, fieldName) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed.length < 1 || trimmed.length > 200) {
        return { ok: false, message: `Field '${fieldName}' must be 1 to 200 characters.` }
      }
      return { ok: true, value: trimmed }
    }
    return bilingualField.parse(raw, fieldName)
  },
}

const WINDOWS_RESERVED_SKILL_SLUG = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/iu

/**
 * Derive the kebab-case id and registry name of a skill name, avoiding Windows reserved DOS device names.
 * Non-ASCII titles (such as CJK names) produce a deterministic `skill-<8-hex>` slug instead of colliding on `'x'`.
 * @param text - raw display name.
 * @returns filesystem-safe kebab-case slug.
 */
export const slug = (text: string): string => {
  const ascii = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (ascii === '') {
    const trimmed = text.trim()
    if (trimmed === '') return 'x'
    return `skill-${createHash('sha256').update(trimmed.normalize('NFC'), 'utf8').digest('hex').slice(0, 8)}`
  }
  return WINDOWS_RESERVED_SKILL_SLUG.test(ascii) ? `${ascii}-skill` : ascii
}

function registrySkillSlug(_domain: PeopleDomain, _spaceId: string, id: string, row: SkillRecord): string {
  return row.registrySlug ?? id
}

function activeResidentIdsInSpace(ctx: PeopleEnv['ctx'], spaceId: string): string[] {
  return ctx.residents.list()
    .filter(resident => resident.state === 'active' && resident.charter.personaPage.spaceId === spaceId)
    .map(resident => resident.id)
}

function effectiveAgentsForRow(ctx: PeopleEnv['ctx'], spaceId: string, row: SkillRecord): string[] {
  if (!row.on || row.trashed === true) return []
  const activeIds = activeResidentIdsInSpace(ctx, spaceId)
  const excluded = new Set(row.excludedAgents ?? [])
  const allowed = row.agents.length > 0 ? new Set(row.agents) : undefined
  return activeIds.filter(id => !excluded.has(id) && (allowed === undefined || allowed.has(id)))
}

const bi = (value: string | readonly [string, string]): [string, string] => typeof value === 'string' ? [value, value] : [value[0], value[1]]

function isBuiltinOverride(id: string, row: SkillRecord): boolean {
  return row.scope === 'plugin' && row.by === 'system' && !existsSync(canonicalSkillPath(id))
}

function readDiskRecordForSkill(id: string, filePath?: string): CanonicalSkillDiskRecord | undefined {
  if (filePath !== undefined && filePath !== '') {
    const explicit = parseCanonicalSkillFile(filePath)
    if (explicit !== undefined) return explicit
  }
  return parseCanonicalSkillFile(canonicalSkillPath(id))
}

function resolveFullBody(id: string, row: SkillRecord, meta: SkillRuntimeMeta | undefined): string {
  const disk = readDiskRecordForSkill(id, meta?.filePath)
  if (disk !== undefined) return disk.body
  if (meta?.fullBody !== undefined) return meta.fullBody
  return row.body
}

function resolveMetaWithDisk(id: string, meta: SkillRuntimeMeta | undefined): SkillRuntimeMeta | undefined {
  const disk = readDiskRecordForSkill(id, meta?.filePath)
  if (disk === undefined) return meta
  return {
    ...meta,
    ...(disk.category === undefined ? {} : { category: disk.category }),
    ...(disk.tags === undefined ? {} : { tags: disk.tags }),
    ...(disk.digest === undefined ? {} : { digest: disk.digest }),
    ...(disk.source === undefined ? {} : { source: disk.source }),
    ...(disk.version === undefined ? {} : { version: disk.version }),
    ...(disk.enabled === undefined ? {} : { enabled: disk.enabled }),
    fullBody: disk.body,
    filePath: disk.filePath,
  }
}

type SkillFileEntry = {
  path: string
  size: number
}

function listSkillFilesSync(dirPath: string | undefined, bodyText: string): SkillFileEntry[] {
  const fallback = (): SkillFileEntry[] => [{ path: 'SKILL.md', size: Buffer.byteLength(bodyText, 'utf8') }]
  if (dirPath === undefined || dirPath === '' || !existsSync(dirPath)) return fallback()
  try {
    const rootStat = lstatSync(dirPath)
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return fallback()
    const found: SkillFileEntry[] = []
    const walk = (absDir: string, relPrefix: string, depth: number): void => {
      if (depth > 3 || found.length >= 48) return
      let entries: string[]
      try {
        entries = readdirSync(absDir).sort((a, b) => a.localeCompare(b))
      } catch (_readDirErr: unknown) {
        return
      }
      for (const entry of entries) {
        if (found.length >= 48) break
        if (entry === '' || entry.startsWith('.')) continue
        const full = join(absDir, entry)
        const rel = relPrefix === '' ? entry : `${relPrefix}/${entry}`
        try {
          const st = lstatSync(full)
          if (st.isSymbolicLink()) continue
          if (st.isDirectory()) {
            walk(full, rel, depth + 1)
          } else if (st.isFile()) {
            found.push({ path: rel, size: st.size })
          }
        } catch (_statErr: unknown) {
          continue
        }
      }
    }
    walk(dirPath, '', 0)
    if (found.length === 0) return fallback()
    found.sort((a, b) => (a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : a.path.localeCompare(b.path)))
    return found
  } catch (_listErr: unknown) {
    return fallback()
  }
}

function humanizeSkillOrigin(provider: string, source: string): string {
  if (provider === 'orsus-office') return 'Office'
  if (provider === 'filesystem') {
    switch (source) {
      case 'user-agents': return '~/.agents/skills'
      case 'user-orsus': return '~/.orsus/skills'
      case 'project-agents': return '.agents/skills'
      case 'project-orsus': return '.orsus/skills'
      default: return 'Local skills'
    }
  }
  if (provider.startsWith('orsus-')) return humanizePackageName(`@moonweaveai/${provider}`)
  return humanizePackageName(provider)
}

/**
 * Check whether a skill companion file path is a safe relative POSIX path on macOS, Windows, and Linux.
 * @param relativePath - relative file path requested under a skill directory.
 * @returns true when `relativePath` contains no traversal, control/illegal Win32 characters,
 * trailing dots/spaces, or reserved DOS device stems.
 */
export function isSafeSkillRelativePath(relativePath: string): boolean {
  if (
    relativePath === ''
    || relativePath.startsWith('/')
    || relativePath.includes('\\')
    || relativePath.includes(':')
    || /[\u0000-\u001f*?"<>|]/u.test(relativePath)
  ) {
    return false
  }
  for (const part of relativePath.split('/')) {
    if (part === '' || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ')) return false
    const stem = part.replace(/\..*$/su, '').toLowerCase()
    if (WINDOWS_RESERVED_SKILL_SLUG.test(stem)) return false
  }
  return true
}

/**
 * Check whether resolved realpath `candidate` lies strictly inside `realRoot` on `platform`,
 * tolerating Windows drive-letter casing and `\\?\` extended-length prefixes when `candidate` exceeds 260 characters.
 * @param realRoot - resolved realpath of the confined skill directory.
 * @param candidate - resolved realpath of the target companion file.
 * @param platform - target host platform (`process.platform` by default).
 * @returns true when `candidate` is strictly inside `realRoot`.
 */
export function isWithinConfinedRoot(
  realRoot: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathMod = platform === 'win32' ? win32Path : posixPath
  const cleanRoot = platform === 'win32' ? stripWin32NamespacePrefix(realRoot) : realRoot
  const cleanCandidate = platform === 'win32' ? stripWin32NamespacePrefix(candidate) : candidate
  const relFromRoot = pathMod.relative(cleanRoot, cleanCandidate)
  return relFromRoot !== ''
    && relFromRoot !== '..'
    && !relFromRoot.startsWith(`..${pathMod.sep}`)
    && !pathMod.isAbsolute(relFromRoot)
}

async function readConfinedUtf8File(
  rootDir: string,
  relativePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  if (!isSafeSkillRelativePath(relativePath)) {
    return undefined
  }
  try {
    const rootStat = await lstat(rootDir)
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return undefined
    let step = rootDir
    for (const part of relativePath.split('/')) {
      step = join(step, part)
      const stepStat = await lstat(step)
      if (stepStat.isSymbolicLink()) return undefined
    }
    const [realRoot, candidate] = await Promise.all([
      realpath(rootDir),
      realpath(step),
    ])
    if (!isWithinConfinedRoot(realRoot, candidate, platform)) {
      return undefined
    }
    const st = await lstat(candidate)
    if (st.isSymbolicLink() || !st.isFile() || st.size > SKILL_BODY_MAX * 2) return undefined
    const bytes = await readFile(candidate)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.slice(0, SKILL_BODY_MAX)
  } catch (_readErr: unknown) {
    return undefined
  }
}

function entityOf(
  ctx: PeopleEnv['ctx'],
  domain: PeopleDomain,
  spaceId: string,
  id: string,
  row: SkillRecord,
  hint?: SkillRuntimeMeta,
): WorkspaceEntity {
  const meta = resolveMetaWithDisk(id, hint)
  const fullBody = resolveFullBody(id, row, meta)
  const category = meta?.category ?? classifyExtensionCategory({
    id,
    name: `${row.name[0]} ${row.name[1]}`,
    desc: `${row.desc[0]} ${row.desc[1]}`,
    target: row.from,
    keywords: [row.scope, ...(meta?.tags ?? [])],
  })
  const tags = meta?.tags !== undefined && meta.tags.length > 0
    ? [...meta.tags]
    : deriveExtensionTags({
      id,
      name: row.name[1],
      category,
      scope: row.scope,
      from: row.from,
      keywords: ['skill'],
    })
  const effectiveAgents = effectiveAgentsForRow(ctx, spaceId, row)
  return {
    id: EntityId(id),
    rev: revOf(domain, spaceId, SKILL_KIND, id) + 1,
    name: row.name,
    desc: row.desc,
    body: fullBody,
    files: listSkillFilesSync(isBuiltinOverride(id, row) ? undefined : canonicalSkillDir(id), fullBody),
    scope: row.scope,
    category,
    tags,
    on: row.on,
    agents: effectiveAgents,
    updatedAt: row.updatedAt,
    by: row.by,
    ...row.from === undefined ? {} : { from: row.from },
    ...row.draft === undefined ? {} : { draft: row.draft },
    ...row.trashed === undefined ? {} : { trashed: row.trashed },
    ...meta?.digest === undefined ? {} : { digest: meta.digest },
    ...meta?.source === undefined ? {} : { source: meta.source },
    ...meta?.version === undefined ? {} : { version: meta.version },
  }
}

function rowOf(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord | undefined {
  return scopedTable(domain.table('skill'), actor.spaceId).get(id)
}

function need(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord {
  const row = rowOf(domain, actor, id)
  if (row === undefined) throw invalid('skill.not-found', { id })
  return row
}

/**
 * Synchronize one skill assignment or unassignment onto a target Resident's charter (`charter.capabilities.skills`),
 * ensuring `@moonweaveai/orsus-tool-skill` is enabled when assigning.
 * @param env - Host services and storage domain.
 * @param actor - actor authorizing or triggering the assignment.
 * @param agentId - target Resident id.
 * @param skillName - kebab-case skill name in `ctx.skills`.
 * @param assign - true to add the skill, false to remove it.
 * @param onAmended - optional callback receiving an undo thunk that reverts the exact charter amendment performed.
 * @returns true when the resident charter was amended.
 */
export async function syncSkillToResidentCharter(
  env: PeopleEnv,
  actor: WorkspaceActor,
  agentId: string,
  skillName: string,
  assign: boolean,
  onAmended?: (undo: () => Promise<void>) => void,
): Promise<boolean> {
  const { ctx, domain, inFlightPersons } = env
  if (typeof ctx.residents.amendCharter !== 'function') return false
  const approverId = approverPrincipalFor(env, actor)
  if (approverId === undefined) return false
  let amended = false
  await withInFlightPerson(inFlightPersons, actor.spaceId, agentId, async () => {
    const current = ctx.residents.get(ResidentId(agentId))
    if (current === undefined || current.state === 'archived' || current.charter.personaPage.spaceId !== actor.spaceId) {
      return
    }
    const caps = current.charter.capabilities
    if (caps === undefined) return
    const hadSkill = caps.skills.includes(skillName)
    const hadSkillPlugin = caps.plugins.includes(SKILL_PLUGIN_ID)
    const hadExplicitSkillPerm = caps.pluginPermissions !== undefined
      && Object.hasOwn(caps.pluginPermissions, SKILL_PLUGIN_ID)
    const priorExplicitSkillPerm = hadExplicitSkillPerm ? caps.pluginPermissions[SKILL_PLUGIN_ID] : undefined
    // Preserve an empty `skills: []` unrestricted charter instead of turning it into a 1-element allowlist that blocks
    // every other skill; only sync explicit non-empty allowlists. Per-agent opt-out is enforced by the SkillGate.
    const nextSkills = caps.skills.length === 0
      ? []
      : assign
        ? [...new Set([...caps.skills, skillName])]
        : caps.skills.filter(existing => existing !== skillName)
    const skillsChanged = nextSkills.length !== caps.skills.length
      || nextSkills.some((item, index) => item !== caps.skills[index])
    const currentPerms = resolvePluginPermissions(caps)
    const needsSkillPlugin = assign && currentPerms[SKILL_PLUGIN_ID] === undefined
    if (!skillsChanged && !needsSkillPlugin) return
    const nextPlugins = needsSkillPlugin ? [...new Set([...caps.plugins, SKILL_PLUGIN_ID])] : [...caps.plugins]
    const nextPluginPermissions: Record<string, PluginPermission> = needsSkillPlugin
      ? { ...currentPerms, [SKILL_PLUGIN_ID]: 'read' }
      : { ...currentPerms }
    await amendWithApproval(ctx, current, actor, {
      capabilities: {
        ...caps,
        skills: nextSkills,
        plugins: nextPlugins,
        pluginPermissions: nextPluginPermissions,
      },
    }, approverId)
    amended = true
    if (onAmended !== undefined) {
      // Register undo immediately after amendCharter commits so a failing bump() still reverts the charter grant.
      onAmended(async () => {
        await withInFlightPerson(inFlightPersons, actor.spaceId, agentId, async () => {
          const latest = ctx.residents.get(ResidentId(agentId))
          if (latest === undefined || latest.state === 'archived' || latest.charter.personaPage.spaceId !== actor.spaceId) {
            return
          }
          const latestCaps = latest.charter.capabilities
          if (latestCaps === undefined) return
          const revertedSkills = assign
            ? (hadSkill ? [...latestCaps.skills] : latestCaps.skills.filter(item => item !== skillName))
            : (hadSkill ? [...new Set([...latestCaps.skills, skillName])] : [...latestCaps.skills])
          const revertedPlugins = [...latestCaps.plugins]
          const revertedPerms: Record<string, PluginPermission> = { ...resolvePluginPermissions(latestCaps) }
          let nextPerms: Record<string, PluginPermission> = revertedPerms
          let pluginsChanged = false
          // Revert SKILL_PLUGIN_ID permission whenever this operation added it, even when pre-existing skills remain.
          if (needsSkillPlugin) {
            if (!hadSkillPlugin) {
              const filtered = revertedPlugins.filter(item => item !== SKILL_PLUGIN_ID)
              if (filtered.length !== revertedPlugins.length) {
                revertedPlugins.length = 0
                revertedPlugins.push(...filtered)
                pluginsChanged = true
              }
            }
            if (hadExplicitSkillPerm && priorExplicitSkillPerm !== undefined) {
              if (revertedPerms[SKILL_PLUGIN_ID] !== priorExplicitSkillPerm) {
                nextPerms = { ...revertedPerms, [SKILL_PLUGIN_ID]: priorExplicitSkillPerm }
                pluginsChanged = true
              }
            } else if (SKILL_PLUGIN_ID in revertedPerms) {
              nextPerms = Object.fromEntries(
                Object.entries(revertedPerms).filter(([key]) => key !== SKILL_PLUGIN_ID),
              )
              pluginsChanged = true
            }
          }
          const revertedSkillsChanged = revertedSkills.length !== latestCaps.skills.length
            || revertedSkills.some((item, index) => item !== latestCaps.skills[index])
          if (!revertedSkillsChanged && !pluginsChanged) return
          await amendWithApproval(ctx, latest, actor, {
            capabilities: {
              ...latestCaps,
              skills: revertedSkills,
              plugins: revertedPlugins,
              pluginPermissions: nextPerms,
            },
          }, approverId)
          await bump(domain, actor.spaceId, PERSON_KIND, latest.id)
        })
      })
    }
    await bump(domain, actor.spaceId, PERSON_KIND, current.id)
  })
  return amended
}

/**
 * Create the shared skill registry synchronizer backed by canonical `$ORSUS_HOME/skills/<slug>/SKILL.md` files.
 * @param env - Host services and storage domain.
 * @returns registrar handle used by both `skills.ts` and `extension-normalizer.ts`.
 */
export function createSkillRegistrar(env: PeopleEnv): SkillRegistrarHandle {
  const { ctx, domain } = env
  const live = new Map<string, { readonly skillName: string; readonly spaceId: string; readonly dispose: () => void }>()
  const registeredByName = new Map<string, string>()
  const gateInvalidators = new Set<() => void>()
  // Holds trashed/override hints only when no disk file exists; active skills always read canonically from disk.
  const transientHints = new Map<string, SkillRuntimeMeta>()
  const invalidateGate = (): void => {
    for (const notify of gateInvalidators) {
      try {
        notify()
      } catch (_notifyErr: unknown) {
        // Gate invalidation listener errors are contained so storage writes remain durable.
      }
    }
  }
  const getMeta = (spaceId: string, id: string): SkillRuntimeMeta | undefined =>
    resolveMetaWithDisk(id, transientHints.get(scopedKey(spaceId, id)))
  const setMeta = (spaceId: string, id: string, meta: SkillRuntimeMeta): void => {
    const key = scopedKey(spaceId, id)
    transientHints.set(key, { ...transientHints.get(key), ...meta })
  }
  const getRawMeta = (spaceId: string, id: string): SkillRuntimeMeta | undefined =>
    cloneSkillRuntimeMeta(transientHints.get(scopedKey(spaceId, id)))
  const restoreMeta = (spaceId: string, id: string, meta: SkillRuntimeMeta | undefined): void => {
    const key = scopedKey(spaceId, id)
    const cloned = cloneSkillRuntimeMeta(meta)
    if (cloned === undefined) transientHints.delete(key)
    else transientHints.set(key, cloned)
  }
  const clearMeta = (spaceId: string, id: string): void => {
    transientHints.delete(scopedKey(spaceId, id))
  }
  const unregister = (spaceId: string, id: string): void => {
    const physicalKey = scopedKey(spaceId, id)
    const prior = live.get(physicalKey)
    if (prior !== undefined) {
      prior.dispose()
      live.delete(physicalKey)
      if (registeredByName.get(prior.skillName) === prior.spaceId) {
        registeredByName.delete(prior.skillName)
      }
    }
    invalidateGate()
  }
  const sync = (spaceId: string, id: string): void => {
    const physicalKey = scopedKey(spaceId, id)
    const prior = live.get(physicalKey)
    if (prior !== undefined) {
      prior.dispose()
      live.delete(physicalKey)
      if (registeredByName.get(prior.skillName) === prior.spaceId) {
        registeredByName.delete(prior.skillName)
      }
    }
    const row = scopedTable(domain.table('skill'), spaceId).get(id)
    const skills = ctx.get('skills')
    if (row === undefined || skills === undefined || row.trashed === true || !row.on || row.draft === true) {
      invalidateGate()
      return
    }
    if (isBuiltinOverride(id, row)) {
      invalidateGate()
      return
    }
    const skillName = registrySkillSlug(domain, spaceId, id, row)
    let disabled: Set<string>
    try {
      disabled = readDisabledSkillOverridesStrict()
    } catch (_disabledReadErr: unknown) {
      // Fail closed when disabled overrides are unreadable or corrupt so quarantined skills cannot republish.
      invalidateGate()
      return
    }
    if (disabled.has(id) || disabled.has(skillName)) {
      invalidateGate()
      return
    }
    const meta = getMeta(spaceId, id)
    // File-backed skills fail closed when their canonical SKILL.md is absent so unresolved rollbacks never serve row.body.
    if (row.requiresManifest === true && readDiskRecordForSkill(id, meta?.filePath) === undefined) {
      invalidateGate()
      return
    }
    // When another Space already holds the global register() slot for this name, the multi-space provider serves it.
    const existingOwner = registeredByName.get(skillName)
    if (existingOwner !== undefined && existingOwner !== spaceId) {
      invalidateGate()
      return
    }
    const fullBody = resolveFullBody(id, row, meta)
    const metadata: Record<string, string> = {
      orsusSpaceId: spaceId,
      ...(meta?.category === undefined ? {} : { category: meta.category }),
      ...(meta?.source === undefined ? {} : { source: meta.source }),
      ...(meta?.version === undefined ? {} : { version: meta.version }),
      ...(meta?.digest === undefined ? {} : { digest: meta.digest }),
    }
    const description = row.desc[1].trim() || row.desc[0].trim() || row.name[1].trim() || row.name[0].trim() || id
    const dispose = skills.register({
      name: skillName,
      description,
      content: fullBody,
      source: PROVIDER,
      provider: PROVIDER,
      metadata,
    })
    registeredByName.set(skillName, spaceId)
    live.set(physicalKey, { skillName, spaceId, dispose })
    invalidateGate()
  }
  return {
    sync,
    setMeta,
    getRawMeta,
    restoreMeta,
    clearMeta,
    unregister,
    getMeta,
    entityOf: (spaceId, id, row) => entityOf(ctx, domain, spaceId, id, row, transientHints.get(scopedKey(spaceId, id))),
    invalidateGate,
    onGateInvalidate: (callback) => {
      gateInvalidators.add(callback)
      return () => { gateInvalidators.delete(callback) }
    },
    registeredSpaceFor: skillName => registeredByName.get(skillName),
    dispose: () => {
      for (const entry of live.values()) entry.dispose()
      live.clear()
      registeredByName.clear()
      transientHints.clear()
      gateInvalidators.clear()
    },
  }
}

/** The skill fields an update changes, as they stand now, so the inverse can write them back. */
function priorOf(
  id: string,
  row: SkillRecord,
  meta: SkillRuntimeMeta | undefined,
  keys: readonly string[],
): Record<string, string | boolean | [string, string] | readonly string[]> {
  const held: Record<string, string | boolean | [string, string] | readonly string[]> = {
    desc: row.desc,
    body: resolveFullBody(id, row, meta),
    scope: row.scope,
    from: row.from ?? '',
    on: row.on,
    draft: row.draft ?? false,
    ...(meta?.category === undefined ? {} : { category: meta.category }),
    ...(meta?.tags === undefined ? {} : { tags: [...meta.tags] }),
  }
  return Object.fromEntries(
    keys
      .filter(key => Object.hasOwn(held, key))
      .map(key => [key, held[key] as string | boolean | [string, string] | readonly string[]]),
  )
}

function bilingualText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (Array.isArray(value)) {
    const en = typeof value[1] === 'string' ? value[1].trim() : ''
    if (en !== '') return en
    const zh = typeof value[0] === 'string' ? value[0].trim() : ''
    if (zh !== '') return zh
  }
  return undefined
}

function summarizeSkill(entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(bilingualText(entity['name']), String(entity.id), 'Skill')
  const subtitle = bilingualText(entity['desc'])
  const scope = typeof entity['scope'] === 'string' ? entity['scope'] : undefined
  const statusTone = entity['trashed'] === true
    ? 'danger'
    : entity['draft'] === true
      ? 'warning'
      : entity['on'] === true
        ? 'success'
        : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(scope === undefined ? {} : { badge: scope }),
    icon: 'skill',
    statusTone,
    href: entityHref(SKILL_KIND, String(entity.id)),
  }
}

function recordFromBuiltinEntity(spaceId: string, entity: WorkspaceEntity): SkillRecord {
  const rawName = entity['name']
  const name: [string, string] = Array.isArray(rawName) && typeof rawName[0] === 'string' && typeof rawName[1] === 'string'
    ? [rawName[0].slice(0, 200), rawName[1].slice(0, 200)]
    : [String(entity.id).slice(0, 200), String(entity.id).slice(0, 200)]
  const rawDesc = entity['desc']
  const desc: [string, string] = Array.isArray(rawDesc) && typeof rawDesc[0] === 'string' && typeof rawDesc[1] === 'string'
    ? [rawDesc[0].slice(0, 200), rawDesc[1].slice(0, 200)]
    : ['', '']
  const rawBody = typeof entity['body'] === 'string' ? entity['body'] : ''
  const rawFrom = typeof entity['from'] === 'string' && entity['from'].trim() !== '' ? entity['from'].slice(0, 200) : undefined
  return {
    spaceId,
    name,
    desc,
    body: rawBody.slice(0, KV_SKILL_BODY_MAX),
    scope: 'plugin',
    ...(rawFrom === undefined ? {} : { from: rawFrom }),
    on: entity['on'] !== false,
    agents: [],
    updatedAt: typeof entity['updatedAt'] === 'number' ? entity['updatedAt'] : 0,
    by: 'system',
  }
}

// A toggle record may predate the current bundle or hold only the KV prefix.
function storedSkillView(
  registrar: SkillRegistrarHandle, catalog: SkillCatalog | undefined, id: string, row: SkillRecord,
): WorkspaceEntity {
  const entity = registrar.entityOf(row.spaceId, id, row)
  if (!isBuiltinOverride(id, row)) return entity
  const bundled = catalog?.rows().find(item => item.id === id && (row.from === undefined || item['from'] === row.from))
    ?? catalog?.rows().find(item => item.id === id)
  const body = bundled?.['body']
  const providerModule = bundled?.['providerModule']
  const files = bundled?.['files']
  return {
    ...entity,
    ...(typeof providerModule === 'string' ? { providerModule } : {}),
    ...(typeof body === 'string' && (body !== '' || typeof providerModule === 'string') ? { body } : {}),
    ...(Array.isArray(files) ? { files } : {}),
  }
}

function registerSkillActions(
  env: PeopleEnv,
  registrar: SkillRegistrarHandle,
  catalog?: SkillCatalog,
): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const skillIdField = sk.entityRef(SKILL_KIND, { aliases: ['skillId'] })
  const sharedFields = {
    desc: sk.optional(bilingualField),
    body: sk.optional(sk.string({ max: SKILL_BODY_MAX, aliases: ['content', 'markdown'] })),
    scope: sk.optional(sk.enum(['space', 'personal', 'plugin'] as const)),
    from: sk.optional(sk.string({ max: 200 })),
    category: sk.optional(sk.enum(EXTENSION_DOMAIN_CATEGORIES)),
    tags: sk.optional(sk.array(sk.string({ max: 64 }), { max: 20 })),
    on: sk.optional(sk.boolean({ aliases: ['enabled'] })),
    draft: sk.optional(sk.boolean()),
  }
  const createInput = sk.object({
    name: skillNameField,
    ...sharedFields,
    agents: sk.optional(sk.array(sk.entityRef(PERSON_KIND))),
  })
  const updateInput = sk.patchEnvelope({ id: skillIdField }, sharedFields)
  const assignInput = sk.object({
    id: skillIdField,
    agent: sk.entityRef(PERSON_KIND, { aliases: ['agentId'] }),
    assign: sk.optional(sk.boolean()),
  })
  const refInput = sk.object({ id: skillIdField })
  const target = (id: string, label: string) => ({ kind: SKILL_KIND, id: EntityId(id), label })

  const write = async (
    id: string,
    row: SkillRecord,
    metaPatch?: SkillRuntimeMeta,
    extraPatches: readonly EntityPatch[] = [],
    options: { readonly builtinOverride?: boolean; readonly assignmentOnly?: boolean } = {},
  ) => {
    const skillNameSlug = registrySkillSlug(domain, row.spaceId, id, row)
    const lockKeys = [
      normalizeSkillLockKey(canonicalSkillDir(id)),
      ...(skillNameSlug === id ? [] : [normalizeSkillLockKey(canonicalSkillDir(skillNameSlug))]),
      scopedKey(row.spaceId, id),
    ]
    return await withSkillWriteLocks(lockKeys, async () => {
      const priorRawMeta = registrar.getRawMeta?.(row.spaceId, id)
      const priorMeta = registrar.getMeta(row.spaceId, id)
      const fullBody = metaPatch?.fullBody
        ?? (row.body.length > KV_SKILL_BODY_MAX ? row.body : undefined)
        ?? priorMeta?.fullBody
        ?? row.body
      const storedRow: SkillRecord = row.body.length > KV_SKILL_BODY_MAX
        ? { ...row, body: row.body.slice(0, KV_SKILL_BODY_MAX) }
        : row
      let persistedRow: SkillRecord = storedRow
      let committedInBranch = false
      const active = storedRow.on && storedRow.draft !== true && storedRow.trashed !== true
      const overrideKey = options.builtinOverride === true ? id : skillNameSlug

      if (options.assignmentOnly === true) {
        // Per-agent assignment updates only workspace DB visibility and the SkillGate; never rewrites SKILL.md or .disabled.json.
      } else if (options.builtinOverride === true) {
        await assertDisabledSkillOverridesReadable()
        await writeDisabledSkillOverride(overrideKey, !active)
        emitSkillFilesystemReload(ctx, disabledOverridesPath())
      } else if (storedRow.trashed === true) {
        // Validate overrides and stage the directory outside skills/ so failed cleanup never rediscovers trashed skills.
        await assertDisabledSkillOverridesReadable()
        const skillDir = canonicalSkillDir(id)
        const disabledFile = disabledOverridesPath()
        const homeDir = resolveOrsusHomeDir()
        const stagingRoot = join(homeDir, TRASH_STAGING_DIRNAME)
        const dirExisted = existsSync(skillDir)
        const stagedEntryName = `${id}-${randomUUID()}`
        const stagedTrashDir = join(stagingRoot, stagedEntryName)
        const stagedKey = normalizeSkillLockKey(stagedTrashDir)
        const overrideUpdates = skillNameSlug === id
          ? [{ slug: id, disabled: false }]
          : [{ slug: id, disabled: false }, { slug: skillNameSlug, disabled: false }]
        let stagedRootId: VerifiedStagingRoot | undefined
        let sourceDirId: { readonly dev: string; readonly ino: string } | undefined
        if (dirExisted) {
          // Capture the original source directory (dev, ino) BEFORE staging or awaiting override writes.
          try {
            const preStat = await lstat(skillDir, { bigint: true })
            if (!preStat.isSymbolicLink() && preStat.isDirectory()) {
              sourceDirId = { dev: preStat.dev.toString(), ino: preStat.ino.toString() }
            }
          } catch (_preStatError: unknown) {
            sourceDirId = undefined
          }
          await mkdir(stagingRoot, { recursive: true })
          stagedRootId = await verifyStagingRoot(homeDir, stagingRoot)
          if (stagedRootId === undefined) {
            throw new Error(`Skill trash staging root "${stagingRoot}" is not a real directory contained within "${homeDir}"; refusing to stage deletion.`)
          }
          activeTrashStagePaths.add(stagedKey)
        }
        try {
          if (dirExisted) {
            await rename(skillDir, stagedTrashDir)
          }
          try {
            await applyDisabledSkillOverrides(overrideUpdates)
          } catch (error: unknown) {
            if (dirExisted) {
              await rename(stagedTrashDir, skillDir)
            }
            throw error
          }
          if (dirExisted && stagedRootId !== undefined && sourceDirId !== undefined) {
            const preMarkerRoot = await verifyStagingRoot(homeDir, stagingRoot)
            if (preMarkerRoot !== undefined && sameRootId(stagedRootId, preMarkerRoot)) {
              const marker = await writeTrashCommittedMarker(stagingRoot, stagedTrashDir, stagedEntryName, sourceDirId)
              if (marker !== undefined) {
                try {
                  const latestRoot = await verifyStagingRoot(homeDir, stagingRoot)
                  if (
                    latestRoot !== undefined
                    && sameRootId(stagedRootId, latestRoot)
                    && await matchesCommittedDirectory(stagedTrashDir, marker.dev, marker.ino)
                  ) {
                    await rm(stagedTrashDir, { recursive: true, force: true })
                    await rm(marker.markerPath, { force: true })
                  }
                } catch (cleanupError: unknown) {
                  ctx.logger.warn(`workspace-people: deferred cleanup for staged trashed skill "${stagedTrashDir}": ${String(cleanupError)}`)
                }
              }
            }
          }
        } finally {
          if (dirExisted) {
            activeTrashStagePaths.delete(stagedKey)
          }
        }
        await sweepTrashStaging(homeDir, stagingRoot)
        registrar.setMeta(row.spaceId, id, {
          ...priorMeta,
          ...metaPatch,
          fullBody,
          enabled: false,
        })
        emitSkillFilesystemReload(ctx, skillDir)
        emitSkillFilesystemReload(ctx, disabledFile)
      } else {
        // Validate overrides before writing SKILL.md so corrupt state cannot produce a partial canonical write.
        await assertDisabledSkillOverridesReadable()
        const category = metaPatch?.category ?? priorMeta?.category ?? classifyExtensionCategory({
          id,
          name: `${storedRow.name[0]} ${storedRow.name[1]}`,
          desc: `${storedRow.desc[0]} ${storedRow.desc[1]}`,
          target: storedRow.from,
          keywords: [storedRow.scope, ...(metaPatch?.tags ?? priorMeta?.tags ?? [])],
        })
        const tags = (metaPatch?.tags !== undefined && metaPatch.tags.length > 0)
          ? [...metaPatch.tags]
          : (priorMeta?.tags !== undefined && priorMeta.tags.length > 0)
            ? [...priorMeta.tags]
            : deriveExtensionTags({
              id,
              name: storedRow.name[1],
              category,
              scope: storedRow.scope,
              from: storedRow.from,
              keywords: ['skill'],
            })
        const frontmatterDesc = storedRow.desc[1].trim() || storedRow.desc[0].trim() || storedRow.name[1].trim() || id
        const skillDir = canonicalSkillDir(id)
        const skillFile = join(skillDir, 'SKILL.md')
        const dirExistedBefore = existsSync(skillDir)
        const priorSkillText = existsSync(skillFile) ? await readFile(skillFile, 'utf8') : undefined
        const disabledFile = disabledOverridesPath()
        const overrideUpdates = skillNameSlug === id
          ? [{ slug: id, disabled: !active }]
          : [{ slug: id, disabled: !active }, { slug: skillNameSlug, disabled: !active }]
        const priorDisabledSlugs = readDisabledSkillOverridesStrict()
        const restoreOverrideUpdates = overrideUpdates.map(entry => ({
          slug: entry.slug,
          disabled: priorDisabledSlugs.has(entry.slug),
        }))
        const written = await writeCanonicalSkillFile({
          slug: id,
          description: frontmatterDesc,
          body: fullBody,
          enabled: active,
          category,
          tags,
          source: metaPatch?.source ?? priorMeta?.source ?? storedRow.from ?? 'workspace',
          version: metaPatch?.version ?? priorMeta?.version ?? '1.0.0',
          approvedBy: storedRow.by,
        })
        const writtenHash = sha256Text(written.markdown)
        try {
          // Atomic single temp+rename commit guarantees .disabled.json is untouched if writing fails.
          await applyDisabledSkillOverrides(overrideUpdates)
        } catch (error: unknown) {
          await rollbackWrittenSkillFile(skillDir, skillFile, dirExistedBefore, priorSkillText, writtenHash)
          emitSkillFilesystemReload(ctx, written.path)
          throw error
        }
        persistedRow = { ...storedRow, requiresManifest: true }
        try {
          await domain.transaction((tx) => { scopedTxTable(tx.table('skill'), persistedRow.spaceId).put(id, persistedRow) })
        } catch (txError: unknown) {
          try {
            await applyDisabledSkillOverrides(restoreOverrideUpdates)
          } catch (_overrideRollbackErr: unknown) {
            // Best-effort restore of .disabled.json when DB transaction aborts; surface txError.
          }
          try {
            await rollbackWrittenSkillFile(skillDir, skillFile, dirExistedBefore, priorSkillText, writtenHash)
          } catch (_fileRollbackErr: unknown) {
            // Best-effort restore of SKILL.md when DB transaction aborts; surface txError.
          }
          registrar.restoreMeta?.(row.spaceId, id, priorRawMeta)
          emitSkillFilesystemReload(ctx, written.path)
          emitSkillFilesystemReload(ctx, disabledFile)
          throw txError
        }
        registrar.setMeta(row.spaceId, id, {
          category,
          tags,
          fullBody,
          digest: written.digest,
          source: metaPatch?.source ?? priorMeta?.source ?? storedRow.from ?? 'workspace',
          version: metaPatch?.version ?? priorMeta?.version ?? '1.0.0',
          filePath: written.path,
          enabled: active,
        })
        emitSkillFilesystemReload(ctx, written.path)
        emitSkillFilesystemReload(ctx, disabledFile)
        committedInBranch = true
      }

      if (!committedInBranch) {
        await domain.transaction((tx) => { scopedTxTable(tx.table('skill'), persistedRow.spaceId).put(id, persistedRow) })
      }
      await bump(domain, persistedRow.spaceId, SKILL_KIND, id)
      registrar.sync(persistedRow.spaceId, id)
      registrar.invalidateGate?.()
      if (catalog !== undefined) await catalog.refresh()
      return {
        value: id,
        patches: [putPatch(SKILL_KIND, storedSkillView(registrar, catalog, id, persistedRow)), ...extraPatches],
      }
    })
  }
  const mutate = (
    id: string,
    row: SkillRecord,
    patch: Partial<SkillRecord>,
    actor: WorkspaceActor,
    metaPatch?: SkillRuntimeMeta,
  ) => write(id, { ...row, ...patch, updatedAt: Date.now(), by: actor.id }, metaPatch)
  return [
    workspace.registerAction('createSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Create a reusable workspace skill for agents.',
      input: createInput,
      plan(input, actor) {
        const label = bi(input.name)
        const wanted = label[1].trim().toLowerCase()
        if (wanted === '') throw invalid('skill.name-empty')
        const skillsTable = scopedTable(domain.table('skill'), actor.spaceId)
        const taken = [...skillsTable.entries()].some(([, row]) => row.trashed !== true
          && row.name[1].toLowerCase() === wanted)
        if (taken) throw invalid('skill.name-taken', { name: label[1] })
        const minted = { id: slug(label[1]) }
        for (let n = 2; skillsTable.get(minted.id) !== undefined; n++) minted.id = `${slug(label[1])}-${n}`
        const fullBody = input.body ?? ''
        const metaPatch: SkillRuntimeMeta = {
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(input.tags === undefined ? {} : { tags: [...input.tags] }),
          fullBody,
        }
        const initialAgents = [...new Set(input.agents ?? [])]
        return {
          get target() { return target(minted.id, label[1]) },
          text: { key: 'people.skill-created', params: { name: label[1] } },
          apply: async () => {
            const createdRow: SkillRecord = {
              spaceId: actor.spaceId,
              name: label,
              desc: input.desc ?? ['', ''],
              body: fullBody,
              scope: input.scope ?? 'space',
              on: input.on ?? true,
              agents: initialAgents,
              registrySlug: minted.id,
              updatedAt: Date.now(),
              by: actor.id,
              ...input.from === undefined || input.from === '' ? {} : { from: input.from },
              ...input.draft === undefined ? {} : { draft: input.draft },
            }
            const result = await write(minted.id, createdRow, metaPatch)
            for (const agentId of initialAgents) {
              await syncSkillToResidentCharter(env, actor, agentId, minted.id, true)
            }
            return result
          },
          inverse: () => ({ action: 'deleteSkill', input: { id: minted.id } }),
        }
      },
    }),
    workspace.registerAction('updateSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Update a workspace skill description, body, scope, category, or toggle any skill on or off.',
      input: updateInput,
      plan({ id, patch }, actor) {
        const existing = rowOf(domain, actor, id)
        const builtinEntity = existing === undefined ? catalog?.rows().find(item => item.id === id) : undefined
        if (existing === undefined && builtinEntity === undefined) {
          throw invalid('skill.not-found', { id })
        }
        const before = existing ?? recordFromBuiltinEntity(actor.spaceId, builtinEntity as WorkspaceEntity)
        const builtinOverride = existing === undefined || isBuiltinOverride(id, before)
        const beforeMeta = registrar.getMeta(actor.spaceId, id)
        const { from, category, tags, ...rest } = patch
        const next: Partial<SkillRecord> = { ...rest }
        const clearsFrom = from === ''
        if (from !== undefined && !clearsFrom) next.from = from
        const keys = Object.keys(patch).filter(key => patch[key as keyof typeof patch] !== undefined)
        const priorInput = priorOf(id, before, beforeMeta, keys)
        const metaPatch: SkillRuntimeMeta | undefined = (
          category !== undefined || tags !== undefined || patch.body !== undefined
        )
          ? {
            ...(category === undefined ? {} : { category }),
            ...(tags === undefined ? {} : { tags: [...tags] }),
            ...(patch.body === undefined ? {} : { fullBody: patch.body }),
          }
          : undefined
        return {
          target: target(id, before.name[1]),
          text: { key: 'people.skill-updated', params: { name: before.name[1] } },
          apply: () => {
            const row = { ...before, ...next }
            if (clearsFrom) delete row.from
            const nextBy = builtinOverride ? 'system' : actor.id
            return write(id, { ...row, updatedAt: Date.now(), by: nextBy }, metaPatch, [], { builtinOverride })
          },
          inverse: () => ({ action: 'updateSkill', input: { id, ...priorInput } }),
        }
      },
    }),
    workspace.registerAction('assignSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Assign or unassign a skill for a specific active agent and synchronize its resident charter.',
      input: assignInput,
      plan(input, actor) {
        const existing = rowOf(domain, actor, input.id)
        const builtinEntity = existing === undefined ? catalog?.rows().find(item => item.id === input.id) : undefined
        if (existing === undefined && builtinEntity === undefined) {
          throw invalid('skill.not-found', { id: input.id })
        }
        const before = existing ?? recordFromBuiltinEntity(actor.spaceId, builtinEntity as WorkspaceEntity)
        const builtinOverride = existing === undefined || isBuiltinOverride(input.id, before)
        const agent = ctx.residents.get(ResidentId(input.agent))
        if (agent === undefined || agent.state === 'archived' || agent.charter.personaPage.spaceId !== actor.spaceId) {
          throw invalid('person.not-found', { id: input.agent })
        }
        const assign = input.assign !== false
        const wasEffective = effectiveAgentsForRow(ctx, actor.spaceId, before).includes(input.agent)
        const skillSlug = builtinOverride ? input.id : registrySkillSlug(domain, actor.spaceId, input.id, before)
        return {
          target: target(input.id, before.name[1]),
          text: { key: assign ? 'people.skill-assigned' : 'people.skill-unassigned', params: { name: before.name[1], agent: agent.name } },
          apply: async () => {
            const currentRow = rowOf(domain, actor, input.id)
            const latest = currentRow ?? before
            const latestBuiltin = currentRow === undefined ? builtinOverride : isBuiltinOverride(input.id, currentRow)
            const priorExcluded = latest.excludedAgents ?? []
            let nextAgents: string[]
            let nextExcluded: string[]
            if (assign) {
              nextExcluded = priorExcluded.filter(id => id !== input.agent)
              nextAgents = latest.agents.length > 0
                ? [...new Set([...latest.agents, input.agent])]
                : []
            } else {
              nextAgents = latest.agents.filter(id => id !== input.agent)
              if (latest.agents.length > 0 && nextAgents.length === 0) {
                const others = activeResidentIdsInSpace(ctx, actor.spaceId).filter(id => !latest.agents.includes(id))
                nextExcluded = [...new Set([...priorExcluded, input.agent, ...others])]
              } else {
                nextExcluded = [...new Set([...priorExcluded, input.agent])]
              }
            }
            const nextBy = latestBuiltin ? 'system' : actor.id
            const nextRow: SkillRecord = {
              ...latest,
              agents: nextAgents,
              updatedAt: Date.now(),
              by: nextBy,
            }
            if (nextExcluded.length > 0) nextRow.excludedAgents = nextExcluded
            else delete nextRow.excludedAgents
            const res = await write(
              input.id,
              nextRow,
              undefined,
              [],
              { builtinOverride: latestBuiltin, assignmentOnly: true },
            )
            await syncSkillToResidentCharter(env, actor, input.agent, skillSlug, assign)
            return res
          },
          inverse: () => ({ action: 'assignSkill', input: { id: input.id, agent: input.agent, assign: wasEffective } }),
        }
      },
    }),
    workspace.registerAction('readSkillFile', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Read SKILL.md or a companion text file belonging to a workspace or bundled skill.',
      input: sk.object({
        id: skillIdField,
        path: sk.string({ max: 260 }),
      }),
      plan(input, actor) {
        const stored = rowOf(domain, actor, input.id)
        const builtin = catalog?.rows().find(item => item.id === input.id)
        if (stored === undefined && builtin === undefined) {
          throw invalid('skill.not-found', { id: input.id })
        }
        const label = stored !== undefined ? stored.name[1] : input.id
        return {
          target: target(input.id, label),
          text: { key: 'people.skill-updated', params: { name: label } },
          apply: async () => {
            const rel = input.path.trim()
            if (!isSafeSkillRelativePath(rel)) throw invalid('skill.not-found', { id: `${input.id}/${rel}` })
            if (rel === 'SKILL.md') {
              const view = stored !== undefined
                ? storedSkillView(registrar, catalog, input.id, stored)
                : builtin
              const content = typeof view?.['body'] === 'string' ? view['body'] : ''
              return { value: content, patches: [] }
            }
            const isBuiltin = stored === undefined || isBuiltinOverride(input.id, stored)
            const text = isBuiltin
              ? await catalog?.readFile?.(input.id, rel)
              : await readConfinedUtf8File(canonicalSkillDir(input.id), rel)
            if (text === undefined) throw invalid('skill.not-found', { id: `${input.id}/${rel}` })
            return { value: text, patches: [] }
          },
        }
      },
    }),
    workspace.registerAction('deleteSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Remove a workspace skill from disk and move its record to trash.',
      input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name[1]),
          text: { key: 'people.skill-deleted', params: { name: before.name[1] } },
          apply: () => mutate(input.id, before, { trashed: true }, actor),
          inverse: () => ({ action: 'restoreSkill', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('restoreSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Restore a trashed workspace skill back to canonical disk storage and the skill registry.',
      input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name[1]),
          text: { key: 'people.skill-restored', params: { name: before.name[1] } },
          apply: async () => {
            const { trashed: _trashed, ...kept } = before
            return await write(input.id, { ...kept, updatedAt: Date.now(), by: actor.id })
          },
          inverse: () => ({ action: 'deleteSkill', input: { id: input.id } }),
        }
      },
    }),
  ]
}

/** Snapshot of built-in and plugin-provided skills from `ctx.skills`. */
export interface SkillCatalog {
  /** Re-read `ctx.skills.list()` and replace the snapshot. */
  refresh(): Promise<void>
  /** Built-in/plugin skills (`scope: 'plugin'`), excluding workspace-people's own stored skills. */
  rows(): readonly WorkspaceEntity[]
  /** Read a companion UTF-8 text file of a catalog skill by relative path. */
  readFile?(id: string, relativePath: string): Promise<string | undefined>
}

async function withOptionalPresetScope<T>(
  ctx: PeopleEnv['ctx'],
  work: (scopeKey?: unknown) => Promise<T>,
): Promise<T> {
  const scoped = await inResidentPresetScope(ctx, work)
  return scoped === undefined ? await work(undefined) : scoped.value
}

/**
 * Load built-in and plugin skills from `ctx.skills` for synchronous merging into `query('skill')`.
 * @param env - Host services and storage domain.
 * @returns the skill catalog snapshot.
 */
export async function loadSkillCatalog({ ctx }: PeopleEnv): Promise<SkillCatalog> {
  let pluginSkills: WorkspaceEntity[] = []
  let resourceDirs = new Map<string, string>()
  let shareableIds = new Set<string>()
  let revision = 0
  // `custom` folders are named in the configuration of the installation, such as the skills shipped with the presets.
  const shareableSources = new Set(['bundled', 'custom', 'user-orsus', 'user-agents'])
  const catalog: SkillCatalog = {
    async refresh() {
      const current = ++revision
      const skills = ctx.get('skills')
      if (skills === undefined || typeof skills.list !== 'function') {
        if (current === revision) {
          pluginSkills = []
          resourceDirs = new Map()
          shareableIds = new Set()
        }
        return
      }
      const nextDirs = new Map<string, string>()
      const nextShareable = new Set<string>()
      const rows = await withOptionalPresetScope(ctx, async (scopeKey) => {
        const viewOpts = scopeKey === undefined ? {} : { scope: scopeKey as never }
        const listed = await skills.list(viewOpts)
        return await Promise.all(listed
          .filter(summary => summary.provider !== PROVIDER && summary.provider !== SPACES_PROVIDER)
          .map(async (summary): Promise<WorkspaceEntity> => {
            // Ephemeral runtime and project-cwd skills are never shared across Spaces.
            const mayShareBody = shareableSources.has(summary.source)
            if (mayShareBody) nextShareable.add(summary.name)
            const definition = mayShareBody
              ? await skills.get(summary.name, viewOpts).catch(() => undefined)
              : undefined
            const loaded = definition !== undefined && definition.provider === summary.provider ? definition : undefined
            const providerModule = summary.source === 'bundled' ? skills.contributingModule(summary) : undefined
            const from = humanizeSkillOrigin(summary.provider, summary.source)
            const dirBase = loaded?.resourceBase?.kind === 'directory'
              ? loaded.resourceBase.path
              : (mayShareBody && summary.resourceBase?.kind === 'directory' ? summary.resourceBase.path : undefined)
            if (dirBase !== undefined) nextDirs.set(summary.name, dirBase)
            const body = loaded?.content ?? ''
            const files = listSkillFilesSync(dirBase, body)
            const rawMetadata = loaded?.metadata ?? ('metadata' in summary && typeof summary.metadata === 'object' && summary.metadata !== null
              ? summary.metadata as Record<string, unknown>
              : undefined)
            const rawCategory = typeof rawMetadata?.['category'] === 'string' ? rawMetadata['category'] : undefined
            const rawTags = typeof rawMetadata?.['tags'] === 'string'
              ? rawMetadata['tags'].split(',').map(tag => tag.trim()).filter(Boolean)
              : []
            const category = normalizeExtensionCategory(rawCategory) ?? classifyExtensionCategory({
              id: summary.name,
              name: summary.name,
              desc: `${summary.description} ${summary.whenToUse ?? ''}`,
              target: summary.provider,
              keywords: rawTags,
            })
            const tags = deriveExtensionTags({
              id: summary.name,
              name: summary.name,
              category,
              scope: 'plugin',
              from,
              keywords: ['skill', ...rawTags],
            })
            return {
              id: EntityId(summary.name),
              rev: 1,
              name: [summary.name, summary.name],
              desc: [summary.description, summary.description],
              body,
              files,
              ...(providerModule === undefined ? {} : { providerModule }),
              scope: 'plugin',
              category,
              tags,
              from,
              on: true,
              agents: [],
              updatedAt: 0,
              by: 'system',
            }
          }))
      })
      if (current === revision) {
        pluginSkills = rows
        resourceDirs = nextDirs
        shareableIds = nextShareable
      }
    },
    rows: () => pluginSkills,
    async readFile(id, relativePath) {
      if (!isSafeSkillRelativePath(relativePath) || !shareableIds.has(id)) return undefined
      const dir = resourceDirs.get(id)
      if (dir !== undefined) {
        return await readConfinedUtf8File(dir, relativePath)
      }
      const skills = ctx.get('skills')
      if (skills !== undefined && typeof skills.readResource === 'function') {
        const viaProvider = await withOptionalPresetScope(ctx, async (scopeKey) => {
          const viewOpts = scopeKey === undefined ? {} : { scope: scopeKey as never }
          return await skills.readResource(id, relativePath, viewOpts).catch(() => undefined)
        })
        if (viaProvider !== undefined) return viaProvider.slice(0, SKILL_BODY_MAX)
      }
      return undefined
    },
  }
  await catalog.refresh()
  return catalog
}

function resolveScopeResident(
  ctx: PeopleEnv['ctx'],
  scope: unknown,
): { readonly id: string; readonly spaceId: string } | undefined {
  if (typeof scope !== 'object' || scope === null) return undefined
  if ('residentId' in scope && typeof scope.residentId === 'string' && scope.residentId !== '') {
    const directResident = ctx.residents.get(ResidentId(scope.residentId))
    if (directResident !== undefined) {
      return { id: directResident.id, spaceId: directResident.charter.personaPage.spaceId }
    }
  }
  const rawSessionId = 'id' in scope && typeof scope.id === 'string'
    ? scope.id
    : ('session' in scope && typeof scope.session === 'object' && scope.session !== null
      && 'id' in scope.session && typeof scope.session.id === 'string'
      ? scope.session.id
      : undefined)
  if (rawSessionId === undefined || rawSessionId === '') return undefined

  const rawBindings: unknown = ctx.get('residentBindings' as string)
  const rawSessions: unknown = ctx.get('sessions' as string)
  const boundResidentId = typeof rawBindings === 'object' && rawBindings !== null
    && 'boundResidentId' in rawBindings && typeof rawBindings.boundResidentId === 'function'
    ? (sessionId: string): string | undefined => {
      const res: unknown = Reflect.apply(rawBindings.boundResidentId as (...args: unknown[]) => unknown, rawBindings, [sessionId])
      return typeof res === 'string' && res !== '' ? res : undefined
    }
    : undefined
  const parentSessionId = typeof rawSessions === 'object' && rawSessions !== null
    && 'get' in rawSessions && typeof rawSessions.get === 'function'
    ? (sessionId: string): string | undefined => {
      const sess: unknown = Reflect.apply(rawSessions.get as (...args: unknown[]) => unknown, rawSessions, [sessionId])
      if (typeof sess !== 'object' || sess === null) return undefined
      const header = 'header' in sess && typeof sess.header === 'object' && sess.header !== null ? sess.header : undefined
      const parent = header !== undefined && 'parentSessionId' in header && typeof header.parentSessionId === 'string'
        ? header.parentSessionId
        : ('parentSessionId' in sess && typeof sess.parentSessionId === 'string' ? sess.parentSessionId : undefined)
      return parent !== undefined && parent !== '' ? parent : undefined
    }
    : undefined

  let cursor: string | undefined = rawSessionId
  const visited = new Set<string>()
  for (let depth = 0; cursor !== undefined && depth < 16 && !visited.has(cursor); depth += 1) {
    visited.add(cursor)
    const directId = boundResidentId?.(cursor)
    if (directId !== undefined) {
      const resident = ctx.residents.get(ResidentId(directId))
      if (resident !== undefined) return { id: resident.id, spaceId: resident.charter.personaPage.spaceId }
    }
    cursor = parentSessionId?.(cursor)
  }

  const residentsSvc: unknown = ctx.get('residents' as string)
  if (typeof residentsSvc === 'object' && residentsSvc !== null
    && 'threads' in residentsSvc && typeof residentsSvc.threads === 'function') {
    for (const resident of ctx.residents.list()) {
      const threads: unknown = Reflect.apply(residentsSvc.threads as (...args: unknown[]) => unknown, residentsSvc, [resident.id])
      if (!Array.isArray(threads)) continue
      const threadEntries: readonly unknown[] = threads
      const matched = threadEntries.some(
        item => typeof item === 'object' && item !== null && 'sessionId' in item && item.sessionId === rawSessionId,
      )
      if (matched) {
        return { id: resident.id, spaceId: resident.charter.personaPage.spaceId }
      }
    }
  }
  return undefined
}

function resolveScopeSpaceId(scope: unknown): string | undefined {
  if (typeof scope !== 'object' || scope === null) return undefined
  if ('spaceId' in scope && typeof scope.spaceId === 'string' && scope.spaceId !== '') return scope.spaceId
  if ('session' in scope && typeof scope.session === 'object' && scope.session !== null) {
    const header = 'header' in scope.session && typeof scope.session.header === 'object' && scope.session.header !== null
      ? scope.session.header
      : undefined
    if (header !== undefined && 'spaceId' in header && typeof header.spaceId === 'string' && header.spaceId !== '') {
      return header.spaceId
    }
  }
  return undefined
}

function findMatchingSkillRow(domain: PeopleDomain, spaceId: string, skillName: string): SkillRecord | undefined {
  const table = scopedTable(domain.table('skill'), spaceId)
  const direct = table.get(skillName)
  if (direct !== undefined && direct.trashed !== true) return direct
  for (const [id, row] of table.entries()) {
    if (row.trashed === true) continue
    if (id === skillName || row.registrySlug === skillName) return row
  }
  return undefined
}

function ownedByAnotherSpace(domain: PeopleDomain, skillName: string, viewingSpaceId: string): boolean {
  let foreignOwned = false
  for (const [physicalKey, row] of domain.table('skill').entries()) {
    if (row.trashed === true) continue
    const id = unscopeKey(row.spaceId, physicalKey) ?? physicalKey
    if (id !== skillName && row.registrySlug !== skillName) continue
    if (isBuiltinOverride(id, row)) continue
    if (row.spaceId === viewingSpaceId) return false
    foreignOwned = true
  }
  return foreignOwned
}

/**
 * Register the `skill` kind with `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, and `restoreSkill`,
 * register the stored skills with the skill registry, and install the authoritative global `SkillGate`.
 * @param env - services and revision counters.
 * @param catalog - optional built-in/plugin skill catalog from {@link loadSkillCatalog}.
 * @param sharedRegistrar - optional pre-created registrar shared with `extension-normalizer.ts`.
 * @returns one disposer that removes the registrations and the registry entries.
 */
export function registerSkills(
  env: PeopleEnv,
  catalog?: SkillCatalog,
  sharedRegistrar?: SkillRegistrarHandle,
): () => void {
  const { ctx, domain } = env
  const registrar = sharedRegistrar ?? createSkillRegistrar(env)
  for (const [physicalKey, row] of domain.table('skill').entries()) {
    const id = unscopeKey(row.spaceId, physicalKey) ?? physicalKey
    registrar.sync(row.spaceId, id)
  }
  let refreshQueued = false
  let disposed = false
  const stopSkillsWatch = catalog === undefined
    ? () => undefined
    : ctx.on('skills/change', () => {
      if (disposed || refreshQueued) return
      refreshQueued = true
      queueMicrotask(() => {
        refreshQueued = false
        if (disposed) return
        void catalog.refresh().catch(() => undefined)
      })
    })
  const gateMount = ctx.inject(['skills'], (skillCtx) => {
    if (typeof skillCtx.skills.registerGate === 'function') {
      skillCtx.skills.registerGate((control) => {
        const stopRegistrar = registrar.onGateInvalidate?.(() => { control.invalidate() }) ?? (() => undefined)
        const stopReload = (skillCtx as { on(name: string, listener: () => void): () => void }).on(
          'skill-filesystem/reload',
          () => { control.invalidate() },
        )
        const stopDisabled = skillCtx.on('skill/disabled-change', () => { control.invalidate() })
        const stopDomain = skillCtx.on('domain/changed', (change) => {
          if (change.domain === 'workspace_people' && change.table === 'skill') control.invalidate()
        })
        control.signal.addEventListener('abort', () => {
          stopRegistrar()
          stopReload()
          stopDisabled()
          stopDomain()
        }, { once: true })
        return {
          name: 'workspace-people-skills',
          admits(candidate: SkillCandidate, options: SkillViewOptions): boolean {
            // 1. Global disable gate for ALL providers (filesystem, bundled, office, render, packs, runtime).
            let disabled: Set<string>
            try {
              disabled = readDisabledSkillOverridesStrict()
            } catch (_err: unknown) {
              return false
            }
            if (disabled.has(candidate.name)) return false

            const scopedResident = resolveScopeResident(ctx, options.scope)
            const scopeSpaceId = scopedResident?.spaceId ?? resolveScopeSpaceId(options.scope)
            const candidateSpaceId = typeof candidate.metadata?.['orsusSpaceId'] === 'string'
              ? candidate.metadata['orsusSpaceId']
              : undefined

            // 2. Multi-Space isolation for Space-owned custom skills.
            if (candidateSpaceId !== undefined && scopeSpaceId !== undefined && candidateSpaceId !== scopeSpaceId) {
              return false
            }
            if (candidate.source === 'user-orsus' && scopeSpaceId !== undefined
              && ownedByAnotherSpace(domain, candidate.name, scopeSpaceId)) {
              return false
            }

            // 3. Per-Resident opt-out / explicit allowlist and Space-level on/off gate.
            if (scopedResident !== undefined) {
              const row = findMatchingSkillRow(domain, scopedResident.spaceId, candidate.name)
              if (row !== undefined) {
                if (!row.on || row.draft === true) return false
                if ((row.excludedAgents ?? []).includes(scopedResident.id)) return false
                if (row.agents.length > 0 && !row.agents.includes(scopedResident.id)) return false
              }
              return true
            }

            if (scopeSpaceId !== undefined) {
              const row = findMatchingSkillRow(domain, scopeSpaceId, candidate.name)
              if (row !== undefined && (!row.on || row.draft === true)) return false
              return true
            }

            if (candidateSpaceId !== undefined) {
              const row = findMatchingSkillRow(domain, candidateSpaceId, candidate.name)
              if (row !== undefined && (!row.on || row.draft === true)) return false
              return true
            }

            const activeSpaces = ctx.spaceRegistry.listSpaces().filter(space => space.deleted == null)
            if (activeSpaces.length === 1) {
              const onlySpace = activeSpaces[0]
              if (onlySpace !== undefined) {
                const row = findMatchingSkillRow(domain, onlySpace.id, candidate.name)
                if (row !== undefined && (!row.on || row.draft === true)) return false
              }
            } else if (activeSpaces.length > 1) {
              let foundAny = false
              let allDisabled = true
              for (const space of activeSpaces) {
                const row = findMatchingSkillRow(domain, space.id, candidate.name)
                if (row === undefined) continue
                foundAny = true
                if (row.on && row.draft !== true) allDisabled = false
              }
              if (foundAny && allDisabled) return false
            }
            return true
          },
        }
      })
    }
    if (typeof skillCtx.skills.registerProvider === 'function') {
      skillCtx.skills.registerProvider((control) => {
        const stopRegistrar = registrar.onGateInvalidate?.(() => { control.invalidate() }) ?? (() => undefined)
        const stopDomain = skillCtx.on('domain/changed', (change) => {
          if (change.domain === 'workspace_people' && change.table === 'skill') control.invalidate()
        })
        control.signal.addEventListener('abort', () => {
          stopRegistrar()
          stopDomain()
        }, { once: true })
        return {
          name: SPACES_PROVIDER,
          list: () => {
            let disabled: Set<string>
            try {
              disabled = readDisabledSkillOverridesStrict()
            } catch (_disabledErr: unknown) {
              return Promise.resolve([])
            }
            const candidates: SkillCandidate[] = []
            for (const [physicalKey, row] of domain.table('skill').entries()) {
              if (row.trashed === true || !row.on || row.draft === true) continue
              const id = unscopeKey(row.spaceId, physicalKey) ?? physicalKey
              if (isBuiltinOverride(id, row)) continue
              const skillName = registrySkillSlug(domain, row.spaceId, id, row)
              if (disabled.has(id) || disabled.has(skillName)) continue
              if (registrar.registeredSpaceFor?.(skillName) === row.spaceId) continue
              const meta = registrar.getMeta(row.spaceId, id)
              if (row.requiresManifest === true && readDiskRecordForSkill(id, meta?.filePath) === undefined) continue
              const description = row.desc[1].trim() || row.desc[0].trim() || row.name[1].trim() || row.name[0].trim() || id
              candidates.push({
                name: skillName,
                description,
                invocation: { modelInvocable: true, userInvocable: true },
                source: PROVIDER,
                provider: SPACES_PROVIDER,
                rank: 250,
                locator: { spaceId: row.spaceId, id },
                metadata: {
                  orsusSpaceId: row.spaceId,
                  ...(meta?.category === undefined ? {} : { category: meta.category }),
                  ...(meta?.source === undefined ? {} : { source: meta.source }),
                  ...(meta?.version === undefined ? {} : { version: meta.version }),
                  ...(meta?.digest === undefined ? {} : { digest: meta.digest }),
                },
              })
            }
            return Promise.resolve(candidates)
          },
          get: (candidate) => {
            const loc = candidate.locator
            if (typeof loc !== 'object' || loc === null || !('spaceId' in loc) || !('id' in loc)) {
              return Promise.resolve(undefined)
            }
            const spaceId = String(loc.spaceId)
            const id = String(loc.id)
            const row = scopedTable(domain.table('skill'), spaceId).get(id)
            if (row === undefined || row.trashed === true || !row.on || row.draft === true) {
              return Promise.resolve(undefined)
            }
            const meta = registrar.getMeta(spaceId, id)
            const fullBody = resolveFullBody(id, row, meta)
            return Promise.resolve({
              name: candidate.name,
              description: candidate.description,
              invocation: candidate.invocation,
              source: candidate.source,
              provider: candidate.provider,
              content: fullBody,
              ...(candidate.metadata === undefined ? {} : { metadata: candidate.metadata }),
            })
          },
        }
      })
    }
  })
  const projectBuiltin = (entity: WorkspaceEntity, spaceId: string): WorkspaceEntity => ({
    ...entity,
    agents: entity['on'] === false ? [] : activeResidentIdsInSpace(ctx, spaceId),
  })
  const disposers = [
    () => { disposed = true },
    stopSkillsWatch,
    () => { void gateMount.dispose() },
    ctx.workspaceDomain.registerKind(SKILL_KIND, {
      descriptor: {
        summary: 'Workspace or plugin skill providing reusable instructions to agents.',
        searchableFields: ['name', 'desc', 'scope', 'category', 'tags'],
        summarize: summarizeSkill,
        resolveRef(query, actor) {
          const stored = [...scopedTable(domain.table('skill'), actor.spaceId).entries()]
            .map(([id, row]) => storedSkillView(registrar, catalog, id, row))
          const storedIds = new Set(stored.map(row => row.id))
          const builtin = (catalog?.rows() ?? [])
            .filter(row => !storedIds.has(row.id))
            .map(row => projectBuiltin(row, actor.spaceId))
          return resolveFromEntities(SKILL_KIND, [...stored, ...builtin], summarizeSkill, query, {
            extraKeys: (entity) => {
              const rawName = entity['name']
              return Array.isArray(rawName)
                ? rawName.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
                : []
            },
          })
        },
      },
      list(filter, actor) {
        const stored = [...scopedTable(domain.table('skill'), actor.spaceId).entries()]
          .map(([id, row]) => storedSkillView(registrar, catalog, id, row))
        const storedIds = new Set(stored.map(row => row.id))
        const builtin = (catalog?.rows() ?? [])
          .filter(row => !storedIds.has(row.id))
          .map(row => projectBuiltin(row, actor.spaceId))
        return pageOf([...stored, ...builtin], filter)
      },
      get(id, actor) {
        const row = rowOf(domain, actor, id)
        if (row !== undefined) return storedSkillView(registrar, catalog, id, row)
        const found = catalog?.rows().find(item => item.id === id)
        return found === undefined ? undefined : projectBuiltin(found, actor.spaceId)
      },
    }),
    ...registerSkillActions(env, registrar, catalog),
    () => { registrar.dispose() },
  ]
  return () => { for (const dispose of disposers) dispose() }
}
