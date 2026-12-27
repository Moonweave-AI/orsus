/** Atomic pre-update user-data backup snapshots, retention pruning, and boot-crash auto-rollback. */

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'

/** Default number of pre-update backup snapshots retained under `<orsusHome>/backups/`. */
export const DEFAULT_UPDATE_BACKUP_RETENTION = 5

/** Filename of the backup integrity manifest stored inside each snapshot directory. */
export const UPDATE_BACKUP_MANIFEST_FILE = 'manifest.json'

/** Filename of the pending-update boot verification marker under `<orsusHome>/backups/`. */
export const PENDING_UPDATE_VERIFICATION_FILE = 'pending-update-verification.json'

/** Filename recording the most recent automatic rollback outcome under `<orsusHome>/backups/`. */
export const LAST_UPDATE_ROLLBACK_FILE = 'last-update-rollback.json'

/** Prefix shared by every pre-update snapshot directory. */
export const PRE_UPDATE_BACKUP_PREFIX = 'pre-update-'

/** Relative paths under `<orsusHome>` included in every pre-update snapshot when present. */
export const PRE_UPDATE_BACKUP_TARGETS = [
  'storages/orsus.sqlite',
  'storages/orsus.sqlite-wal',
  'storages/orsus.sqlite-shm',
  'memory/agent-memory.sqlite',
  'memory/agent-memory.sqlite-wal',
  'memory/agent-memory.sqlite-shm',
  'memory/memory.sqlite',
  'memory/memory.sqlite-wal',
  'memory/memory.sqlite-shm',
  'memory.sqlite',
  'memory.sqlite-wal',
  'memory.sqlite-shm',
  '.credentials.yaml',
  'settings.json',
  'cordis.patch.yml',
  'cordis.yml',
  'auth.json',
  'config.json',
  'profiles/desktop/package.json',
  'profiles/desktop/cordis.patch.yml',
] as const

const BACKUP_SKIP_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'lock', 'node_modules', '.git'])
const SKILL_SNAPSHOT_FILE_RE = /^(?:skill\.md|readme\.md|manifest\.json|package\.json|.*\.(?:md|json|ya?ml))$/iu
const SESSION_SNAPSHOT_FILE_RE = /^(?:.*\.(?:json|sqlite|sqlite-wal|sqlite-shm)|.*(?:manifest|index).*)$/iu
const MAX_SNAPSHOT_AUX_FILE_BYTES = 5 * 1024 * 1024

/** One verified file entry recorded inside a backup snapshot's `manifest.json`. */
export interface UpdateBackupFileEntry {
  readonly relativePath: string
  readonly sha256: string
  readonly bytes: number
}

/** Integrity manifest stored alongside every pre-update backup snapshot. */
export interface UpdateBackupManifest {
  readonly schemaVersion: 1
  readonly createdAt: string
  readonly fromVersion: string
  readonly toVersion: string
  readonly files: readonly UpdateBackupFileEntry[]
}

/** Result returned after atomically sealing a pre-update backup snapshot. */
export interface CreatedUpdateBackup {
  readonly backupName: string
  readonly backupDir: string
  readonly manifestPath: string
  readonly markerPath: string
  readonly manifest: UpdateBackupManifest
}

/** Boot verification marker persisted before restarting into a newly installed version. */
export interface PendingUpdateVerification {
  readonly schemaVersion: 1
  readonly backupName: string
  readonly backupDir: string
  readonly fromVersion: string
  readonly toVersion: string
  readonly createdAt: string
  readonly launchAttempts: number
  readonly failed?: boolean
  readonly failureReason?: string
}

/** Outcome of inspecting or recovering from a pending update marker during startup. */
export type PendingUpdateRecoveryOutcome =
  | { readonly status: 'none' }
  | { readonly status: 'verifying'; readonly marker: PendingUpdateVerification }
  | {
    readonly status: 'restored'
    readonly backupDir: string
    readonly fromVersion: string
    readonly toVersion: string
    readonly restoredFiles: readonly string[]
  }

/** Options for {@link createPreUpdateBackup}. */
export interface CreatePreUpdateBackupOptions {
  readonly orsusHome: string
  readonly fromVersion: string
  readonly toVersion: string
  readonly now?: Date
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._+-]/gu, '_')
  return cleaned === '' ? 'unknown' : cleaned
}

function formatTimestamp(date: Date): string {
  return date.toISOString().replaceAll(':', '').replaceAll('-', '').replaceAll('.', '')
}

function isSafeRelativePath(value: string): boolean {
  if (value === '' || isAbsolute(value) || value.includes('\\') || value.includes(':')) return false
  return value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

async function checksumFile(path: string): Promise<Pick<UpdateBackupFileEntry, 'bytes' | 'sha256'>> {
  const input = createReadStream(path)
  const chunks: AsyncIterable<Buffer> = input
  const hash = createHash('sha256')
  for await (const chunk of chunks) hash.update(chunk)
  return { bytes: input.bytesRead, sha256: hash.digest('hex') }
}

function digestsEqual(expected: string, actual: string): boolean {
  const hexRe = /^[a-f0-9]{64}$/iu
  if (!hexRe.test(expected) || !hexRe.test(actual)) return false
  const left = Buffer.from(expected.toLowerCase(), 'hex')
  const right = Buffer.from(actual.toLowerCase(), 'hex')
  return left.byteLength === right.byteLength && timingSafeEqual(left, right)
}

async function writeJsonAtomically(filePath: string, payload: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.tmp-${String(process.pid)}-${randomUUID()}`
  try {
    await writeFile(tempPath, `${JSON.stringify(payload, undefined, 2)}\n`, { mode: 0o600 })
    await renameWithRetry(tempPath, filePath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

async function copyFileAtomically(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const tempPath = `${destination}.tmp-${String(process.pid)}-${randomUUID()}`
  try {
    await copyFile(source, tempPath)
    if (process.platform !== 'win32') await chmod(tempPath, 0o600)
    await renameWithRetry(tempPath, destination)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch (_error) {
    // Missing or inaccessible file is treated as absent.
    return false
  }
}

async function collectMatchingFiles(
  home: string,
  relDir: string,
  matcher: (name: string) => boolean,
  remainingDepth: number,
  maxBytes: number,
): Promise<string[]> {
  const collected: string[] = []
  const dirPath = join(home, ...relDir.split('/'))
  let entries
  try {
    entries = await readdir(dirPath, { withFileTypes: true })
  } catch (_error) {
    // Missing optional directory contributes no snapshot entries.
    return collected
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (BACKUP_SKIP_NAMES.has(entry.name) || entry.isSymbolicLink()) continue
    const nextRel = `${relDir}/${entry.name}`
    if (!isSafeRelativePath(nextRel)) continue
    if (entry.isFile()) {
      if (!matcher(entry.name)) continue
      try {
        const info = await stat(join(dirPath, entry.name))
        if (info.isFile() && info.size <= maxBytes) collected.push(nextRel)
      } catch (_error) {
        // Skip files that disappeared or cannot be stat'd while snapshotting.
      }
    } else if (entry.isDirectory() && remainingDepth > 0) {
      const nested = await collectMatchingFiles(home, nextRel, matcher, remainingDepth - 1, maxBytes)
      collected.push(...nested)
    }
  }
  return collected
}

async function collectPreUpdateBackupPaths(home: string): Promise<string[]> {
  const seen = new Set<string>()
  const ordered: string[] = []
  const pushUnique = (rel: string): void => {
    if (seen.has(rel)) return
    seen.add(rel)
    ordered.push(rel)
  }

  for (const rel of PRE_UPDATE_BACKUP_TARGETS) {
    if (await fileExists(join(home, ...rel.split('/')))) pushUnique(rel)
  }

  const storageJson = await collectMatchingFiles(
    home,
    'storages',
    name => name.toLowerCase().endsWith('.json'),
    0,
    MAX_SNAPSHOT_AUX_FILE_BYTES,
  )
  for (const rel of storageJson) pushUnique(rel)

  const skillFiles = await collectMatchingFiles(
    home,
    'skills',
    name => SKILL_SNAPSHOT_FILE_RE.test(name),
    4,
    MAX_SNAPSHOT_AUX_FILE_BYTES,
  )
  for (const rel of skillFiles) pushUnique(rel)

  const sessionManifests = await collectMatchingFiles(
    home,
    'sessions',
    name => SESSION_SNAPSHOT_FILE_RE.test(name),
    2,
    MAX_SNAPSHOT_AUX_FILE_BYTES,
  )
  for (const rel of sessionManifests) pushUnique(rel)

  return ordered
}

function parseManifest(raw: unknown): UpdateBackupManifest {
  if (typeof raw !== 'object' || raw === null) throw new Error('update backup: invalid manifest object')
  const record = raw as Record<string, unknown>
  if (record.schemaVersion !== 1 || typeof record.createdAt !== 'string'
    || typeof record.fromVersion !== 'string' || typeof record.toVersion !== 'string'
    || !Array.isArray(record.files)) {
    throw new Error('update backup: malformed manifest fields')
  }
  const files: UpdateBackupFileEntry[] = []
  for (const item of record.files) {
    if (typeof item !== 'object' || item === null) throw new Error('update backup: malformed manifest file entry')
    const entry = item as Record<string, unknown>
    if (typeof entry.relativePath !== 'string' || !isSafeRelativePath(entry.relativePath)
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(entry.sha256)
      || typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
      throw new Error('update backup: invalid manifest checksum entry')
    }
    files.push({
      relativePath: entry.relativePath,
      sha256: entry.sha256.toLowerCase(),
      bytes: entry.bytes,
    })
  }
  return {
    schemaVersion: 1,
    createdAt: record.createdAt,
    fromVersion: record.fromVersion,
    toVersion: record.toVersion,
    files,
  }
}

function parseMarker(raw: unknown): PendingUpdateVerification | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  if (record.schemaVersion !== 1
    || typeof record.backupName !== 'string' || record.backupName === ''
    || typeof record.backupDir !== 'string' || record.backupDir === ''
    || typeof record.fromVersion !== 'string'
    || typeof record.toVersion !== 'string'
    || typeof record.createdAt !== 'string'
    || typeof record.launchAttempts !== 'number' || !Number.isSafeInteger(record.launchAttempts) || record.launchAttempts < 0) {
    return undefined
  }
  return {
    schemaVersion: 1,
    backupName: record.backupName,
    backupDir: record.backupDir,
    fromVersion: record.fromVersion,
    toVersion: record.toVersion,
    createdAt: record.createdAt,
    launchAttempts: record.launchAttempts,
    ...(record.failed === true ? { failed: true } : {}),
    ...(typeof record.failureReason === 'string' ? { failureReason: record.failureReason } : {}),
  }
}

/**
 * Resolve the backups root directory under `orsusHome`.
 * @param orsusHome - Resolved Orsus user-data home directory.
 * @returns Absolute `<orsusHome>/backups` directory path.
 */
export function updateBackupsRoot(orsusHome: string): string {
  return join(resolve(orsusHome), 'backups')
}

/**
 * Create an atomic timestamped pre-update backup snapshot of critical SQLite
 * databases, memory stores, and Desktop profile configuration, sealed with a
 * SHA-256 `manifest.json`, and record `pending-update-verification.json`.
 * @param options - Backup source home and release version transition details.
 * @returns Paths and verified manifest for the created snapshot.
 */
export async function createPreUpdateBackup(options: CreatePreUpdateBackupOptions): Promise<CreatedUpdateBackup> {
  const home = resolve(options.orsusHome)
  const backupsRoot = updateBackupsRoot(home)
  await mkdir(backupsRoot, { recursive: true, mode: 0o700 })

  const now = options.now ?? new Date()
  const fromPart = sanitizeSegment(options.fromVersion)
  const toPart = sanitizeSegment(options.toVersion)
  const baseName = `${PRE_UPDATE_BACKUP_PREFIX}${fromPart}-to-${toPart}-${formatTimestamp(now)}`
  let backupName = baseName
  let backupDir = join(backupsRoot, backupName)
  try {
    await stat(backupDir)
    backupName = `${baseName}-${randomUUID().slice(0, 8)}`
    backupDir = join(backupsRoot, backupName)
  } catch (_error) {
    // Target snapshot directory does not exist yet.
  }

  const stagingDir = join(backupsRoot, `.${backupName}.staging-${randomUUID()}`)
  await mkdir(stagingDir, { recursive: true, mode: 0o700 })

  try {
    const files: UpdateBackupFileEntry[] = []
    const backupPaths = await collectPreUpdateBackupPaths(home)
    for (const rel of backupPaths) {
      const sourcePath = join(home, ...rel.split('/'))
      const stagedTarget = join(stagingDir, ...rel.split('/'))
      await mkdir(dirname(stagedTarget), { recursive: true, mode: 0o700 })
      await copyFile(sourcePath, stagedTarget)
      if (process.platform !== 'win32') await chmod(stagedTarget, 0o600)
      files.push({ relativePath: rel, ...await checksumFile(stagedTarget) })
    }

    const manifest: UpdateBackupManifest = {
      schemaVersion: 1,
      createdAt: now.toISOString(),
      fromVersion: options.fromVersion,
      toVersion: options.toVersion,
      files,
    }
    await writeJsonAtomically(join(stagingDir, UPDATE_BACKUP_MANIFEST_FILE), manifest)
    await renameWithRetry(stagingDir, backupDir)

    const markerPath = join(backupsRoot, PENDING_UPDATE_VERIFICATION_FILE)
    const marker: PendingUpdateVerification = {
      schemaVersion: 1,
      backupName,
      backupDir,
      fromVersion: options.fromVersion,
      toVersion: options.toVersion,
      createdAt: now.toISOString(),
      launchAttempts: 0,
    }
    await writeJsonAtomically(markerPath, marker)

    return {
      backupName,
      backupDir,
      manifestPath: join(backupDir, UPDATE_BACKUP_MANIFEST_FILE),
      markerPath,
      manifest,
    }
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * Verify every file in a backup snapshot against its `manifest.json` SHA-256
 * checksums before any restore operation touches user data.
 * @param backupDir - Snapshot directory containing `manifest.json`.
 * @returns Validated manifest when every checksum matches.
 */
export async function verifyUpdateBackupSnapshot(backupDir: string): Promise<UpdateBackupManifest> {
  const manifestPath = join(resolve(backupDir), UPDATE_BACKUP_MANIFEST_FILE)
  const raw: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
  const manifest = parseManifest(raw)
  for (const entry of manifest.files) {
    const filePath = join(resolve(backupDir), ...entry.relativePath.split('/'))
    const contents = await checksumFile(filePath)
    if (contents.bytes !== entry.bytes || !digestsEqual(entry.sha256, contents.sha256)) {
      throw new Error(`update backup: checksum mismatch while verifying ${entry.relativePath}`)
    }
  }
  return manifest
}

/**
 * Restore all files recorded in a verified backup snapshot atomically into
 * `orsusHome`, clearing stale SQLite `-wal`/`-shm` sidecars that were not part
 * of the snapshot so post-crash journal frames cannot replay over restored data.
 * @param backupDir - Snapshot directory to restore from.
 * @param orsusHome - Target Orsus user-data home directory.
 * @returns List of restored relative file paths.
 */
export async function restorePreUpdateBackup(backupDir: string, orsusHome: string): Promise<readonly string[]> {
  const resolvedBackup = resolve(backupDir)
  const home = resolve(orsusHome)
  const manifest = await verifyUpdateBackupSnapshot(resolvedBackup)
  const restoredSet = new Set(manifest.files.map(entry => entry.relativePath))

  for (const entry of manifest.files) {
    const sourcePath = join(resolvedBackup, ...entry.relativePath.split('/'))
    const targetPath = join(home, ...entry.relativePath.split('/'))
    await copyFileAtomically(sourcePath, targetPath)
  }

  for (const rel of restoredSet) {
    if (!rel.endsWith('.sqlite')) continue
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${rel}${suffix}`
      if (!restoredSet.has(sidecar)) {
        await rm(join(home, ...sidecar.split('/')), { force: true })
      }
    }
  }

  return manifest.files.map(entry => entry.relativePath)
}

/**
 * Read the pending update verification marker if one exists.
 * @param orsusHome - Orsus user-data home directory.
 * @returns Parsed marker or `undefined` when no update verification is pending.
 */
export async function readPendingUpdateVerification(orsusHome: string): Promise<PendingUpdateVerification | undefined> {
  const markerPath = join(updateBackupsRoot(orsusHome), PENDING_UPDATE_VERIFICATION_FILE)
  try {
    const raw: unknown = JSON.parse(await readFile(markerPath, 'utf8'))
    return parseMarker(raw)
  } catch (_error) {
    // Absent or unreadable marker means no active pending verification.
    return undefined
  }
}

/**
 * Inspect `pending-update-verification.json` at application startup before
 * launching the Host. On the first launch after an update (`launchAttempts === 0`
 * and not marked failed), increments `launchAttempts` to `1` so a hard crash
 * during startup migration is detectable on the next boot. When a prior launch
 * crashed (`launchAttempts >= 1` or `failed === true`), verifies and restores
 * the pre-update backup snapshot automatically before clearing the marker.
 * @param orsusHome - Orsus user-data home directory.
 * @returns Whether startup is normal, verifying a fresh update, or restored after a crash.
 */
export async function beginPendingUpdateVerification(orsusHome: string): Promise<PendingUpdateRecoveryOutcome> {
  const marker = await readPendingUpdateVerification(orsusHome)
  if (marker === undefined) return { status: 'none' }
  const backupsRoot = updateBackupsRoot(orsusHome)
  const markerPath = join(backupsRoot, PENDING_UPDATE_VERIFICATION_FILE)

  if (marker.failed === true || marker.launchAttempts >= 1) {
    const restoredFiles = await restorePreUpdateBackup(marker.backupDir, orsusHome)
    await writeJsonAtomically(join(backupsRoot, LAST_UPDATE_ROLLBACK_FILE), {
      schemaVersion: 1,
      restoredAt: new Date().toISOString(),
      fromVersion: marker.fromVersion,
      toVersion: marker.toVersion,
      backupDir: marker.backupDir,
      restoredFiles,
      ...(marker.failureReason === undefined ? {} : { failureReason: marker.failureReason }),
    })
    await rm(markerPath, { force: true })
    return {
      status: 'restored',
      backupDir: marker.backupDir,
      fromVersion: marker.fromVersion,
      toVersion: marker.toVersion,
      restoredFiles,
    }
  }

  const nextMarker: PendingUpdateVerification = {
    ...marker,
    launchAttempts: marker.launchAttempts + 1,
  }
  await writeJsonAtomically(markerPath, nextMarker)
  return { status: 'verifying', marker: nextMarker }
}

/**
 * Take back the launch attempt of a start that failed for a reason outside the update, for example another program
 * using the data folder. Without this the next start would restore the pre-update backup over the current data.
 * @param orsusHome - Orsus user-data home directory.
 * @returns Updated marker, or `undefined` if no update verification was pending.
 */
export async function deferPendingUpdateVerification(
  orsusHome: string,
): Promise<PendingUpdateVerification | undefined> {
  const marker = await readPendingUpdateVerification(orsusHome)
  if (marker === undefined) return undefined
  const updated: PendingUpdateVerification = { ...marker, launchAttempts: Math.max(0, marker.launchAttempts - 1) }
  await writeJsonAtomically(join(updateBackupsRoot(orsusHome), PENDING_UPDATE_VERIFICATION_FILE), updated)
  return updated
}

/**
 * Mark an active pending update verification as failed after a caught startup
 * or migration error so the next launch triggers automatic rollback.
 * @param orsusHome - Orsus user-data home directory.
 * @param reason - Short diagnostic summary of the startup failure.
 * @returns Updated marker, or `undefined` if no update verification was pending.
 */
export async function markPendingUpdateFailed(
  orsusHome: string,
  reason: string,
): Promise<PendingUpdateVerification | undefined> {
  const marker = await readPendingUpdateVerification(orsusHome)
  if (marker === undefined) return undefined
  const updated: PendingUpdateVerification = {
    ...marker,
    failed: true,
    failureReason: reason.slice(0, 1_000),
  }
  await writeJsonAtomically(join(updateBackupsRoot(orsusHome), PENDING_UPDATE_VERIFICATION_FILE), updated)
  return updated
}

/**
 * Prune older `pre-update-*` snapshots under `<orsusHome>/backups/`, keeping the
 * newest `maxBackups` directories (default 5) and never removing a snapshot
 * referenced by an active pending-update marker.
 * @param orsusHome - Orsus user-data home directory.
 * @param maxBackups - Maximum number of backup directories to keep (defaults to 5).
 * @returns Names of backup directories deleted during pruning.
 */
export async function pruneUpdateBackups(
  orsusHome: string,
  maxBackups: number = DEFAULT_UPDATE_BACKUP_RETENTION,
): Promise<readonly string[]> {
  if (!Number.isSafeInteger(maxBackups) || maxBackups < 1) {
    throw new Error(`update backup: retention count must be a positive integer, got ${String(maxBackups)}`)
  }
  const backupsRoot = updateBackupsRoot(orsusHome)
  let entries
  try {
    entries = await readdir(backupsRoot, { withFileTypes: true })
  } catch (_error) {
    // Missing backups root has nothing to prune.
    return []
  }

  const pending = await readPendingUpdateVerification(orsusHome)
  const candidates: Array<{ readonly name: string; readonly path: string; readonly createdAt: string }> = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(PRE_UPDATE_BACKUP_PREFIX)) continue
    const fullPath = join(backupsRoot, entry.name)
    let createdAt = ''
    try {
      const raw: unknown = JSON.parse(await readFile(join(fullPath, UPDATE_BACKUP_MANIFEST_FILE), 'utf8'))
      const parsed = parseManifest(raw)
      createdAt = parsed.createdAt
    } catch (_error) {
      // Fall back to directory mtime for ordering snapshots without a readable manifest.
      const info = await stat(fullPath)
      createdAt = info.mtime.toISOString()
    }
    candidates.push({ name: entry.name, path: fullPath, createdAt })
  }

  candidates.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.name.localeCompare(left.name))
  const removed: string[] = []
  let kept = 0
  for (const candidate of candidates) {
    const protectedByMarker = pending !== undefined
      && (pending.backupName === candidate.name || resolve(pending.backupDir) === resolve(candidate.path))
    if (kept < maxBackups || protectedByMarker) {
      kept++
      continue
    }
    await rm(candidate.path, { recursive: true, force: true })
    removed.push(candidate.name)
  }
  return removed
}

/**
 * Mark a newly booted updated version as healthy by removing
 * `pending-update-verification.json` and pruning excess older backups.
 * @param orsusHome - Orsus user-data home directory.
 * @param maxBackups - Maximum number of backup snapshots to retain (defaults to 5).
 * @returns Names of older backups removed after clearing the verification marker.
 */
export async function completePendingUpdateVerification(
  orsusHome: string,
  maxBackups: number = DEFAULT_UPDATE_BACKUP_RETENTION,
): Promise<readonly string[]> {
  const markerPath = join(updateBackupsRoot(orsusHome), PENDING_UPDATE_VERIFICATION_FILE)
  await rm(markerPath, { force: true })
  return pruneUpdateBackups(orsusHome, maxBackups)
}
