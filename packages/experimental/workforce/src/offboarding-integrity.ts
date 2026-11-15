/**
 * Read-only verification of every committed JSONL generation during resident offboarding.
 * @module @moonweaveai/dsh-experimental-workforce/offboarding-integrity
 */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseSessionFormatLogFilename } from '@moonweaveai/dsh-session-format'
import type { SessionId } from '@moonweaveai/dsh-session'
import { WorkforceError } from './errors.ts'

/** A backend-resolved Session directory; obtain it without opening the Session for writing. */
export interface OffboardingSessionDirectory {
  readonly sessionId: SessionId
  readonly directory: string
}

/** Digests keyed by Session id and canonical generation filename, including both physical encodings. */
export type OffboardingGenerationSnapshot = Readonly<Record<SessionId, Readonly<Record<string, string>>>>

/** Generation verification failed. Leave admissions frozen and investigate the Session artifacts before resuming. */
export class OffboardingIntegrityFailed extends WorkforceError {
  readonly code = 'offboarding-integrity-failed'

  /**
   * @param reason - unreadable, concurrently modified, or changed generations.
   * @param cause - underlying filesystem failure when present; absent for a digest mismatch.
   */
  constructor(readonly reason: 'unreadable' | 'unstable' | 'changed', cause?: unknown) {
    super(`Offboarding Session integrity check failed (${reason}); keep admissions frozen and inspect the artifacts.`, { cause })
  }
}

function isGeneration(filename: string): boolean {
  const plain = filename.endsWith('.zstd') ? filename.slice(0, -5) : filename
  return parseSessionFormatLogFilename(plain) !== undefined
}

async function digest(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = await file.stat()
    if (!before.isFile()) throw new OffboardingIntegrityFailed('unreadable')
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk)
    const after = await file.stat()
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new OffboardingIntegrityFailed('unstable')
    }
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}

/**
 * Hash all canonical generations after writers have drained. Does not open Sessions, migrate logs, or change files.
 * The caller owns writer exclusion throughout capture, offboarding effects, and verification.
 * Missing directories and unreadable files fail closed; they never count as an empty Session.
 * @param sessions - all resident Session directories, resolved by the persistence provider.
 * @returns byte digests for every committed generation, including historical and compressed files.
 * @throws OffboardingIntegrityFailed when any generation cannot be read consistently.
 */
export async function captureOffboardingGenerations(
  sessions: readonly OffboardingSessionDirectory[],
): Promise<OffboardingGenerationSnapshot> {
  try {
    const result: [SessionId, Record<string, string>][] = []
    const seenSessions = new Set<SessionId>()
    const seenDirectories = new Set<string>()
    for (const session of sessions) {
      if (seenSessions.has(session.sessionId) || seenDirectories.has(session.directory)) {
        throw new OffboardingIntegrityFailed('unreadable')
      }
      seenSessions.add(session.sessionId)
      seenDirectories.add(session.directory)
      const generations: [string, string][] = []
      for (const filename of (await readdir(session.directory)).filter(isGeneration).sort()) {
        generations.push([filename, await digest(join(session.directory, filename))])
      }
      if (generations.length === 0) throw new OffboardingIntegrityFailed('changed')
      result.push([session.sessionId, Object.fromEntries(generations)])
    }
    return Object.fromEntries(result)
  } catch (cause) {
    if (cause instanceof OffboardingIntegrityFailed) throw cause
    throw new OffboardingIntegrityFailed('unreadable', cause)
  }
}

/**
 * Recompute digests and reject changed bytes, additions, or removals before archival is committed.
 * Retain the original snapshot durably for retries; never replace it with a post-failure baseline.
 * @param sessions - the same complete Session-directory inventory captured before offboarding.
 * @param before - retained original byte digests.
 * @throws OffboardingIntegrityFailed when the inventory or any committed generation differs.
 */
export async function verifyOffboardingGenerations(
  sessions: readonly OffboardingSessionDirectory[], before: OffboardingGenerationSnapshot,
): Promise<void> {
  const after = await captureOffboardingGenerations(sessions)
  const canonical = (snapshot: OffboardingGenerationSnapshot): string => JSON.stringify(
    Object.entries(snapshot).sort(([a], [b]) => a.localeCompare(b))
      .map(([id, files]) => [id, Object.entries(files).sort(([a], [b]) => a.localeCompare(b))]),
  )
  if (canonical(before) !== canonical(after)) throw new OffboardingIntegrityFailed('changed')
}
