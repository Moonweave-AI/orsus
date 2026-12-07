/**
 * Third-party skill support: directory snapshots and digests, the digest cache, and the authenticated review ledger.
 *
 * @module @moonweaveai/cantilune-skill-filesystem/third-party
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SkillReviewRecord } from '@moonweaveai/cantilune-skill'

/** Limits that keep a digest walk bounded. */
export interface DigestLimits {
  /** Most files a skill directory may hold. */
  readonly maxFiles: number
  /** Most bytes the files of a skill directory may hold in total. */
  readonly maxBytes: number
}

/** The bytes of a skill directory as read once, with the digest computed over exactly those bytes. */
export interface SkillDirectorySnapshot {
  /** `sha256:<hex>` over sorted forward-slash paths, sizes, and bytes. */
  readonly digest: string
  /** File bytes by forward-slash path below the skill directory. */
  readonly files: ReadonlyMap<string, Buffer>
}

function byName(a: { name: string }, b: { name: string }): number {
  return Number(a.name > b.name) - Number(a.name < b.name)
}

/**
 * Visit every file of a skill directory in sorted forward-slash path order.
 * @param directory - absolute skill directory.
 * @param limits - file count cap.
 * @param signal - cancels the walk.
 * @param visit - called with each file's relative and absolute path.
 * @throws when the directory holds a link or special file, or more files than the cap.
 */
async function walkFiles(
  directory: string,
  limits: DigestLimits,
  signal: AbortSignal | undefined,
  visit: (relativePath: string, full: string) => Promise<void>,
): Promise<void> {
  let count = 0
  const walk = async (current: string, prefix: string): Promise<void> => {
    signal?.throwIfAborted()
    const entries = (await readdir(current, { withFileTypes: true })).sort(byName)
    for (const entry of entries) {
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      const full = `${current}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(full, relativePath)
        continue
      }
      if (!entry.isFile()) throw new Error(`third-party skill entry "${relativePath}" is a link or special file`)
      count += 1
      if (count > limits.maxFiles) throw new Error(`third-party skill holds more than ${limits.maxFiles} files`)
      await visit(relativePath, full)
    }
  }
  await walk(directory, '')
}

/**
 * Read every file of a skill directory once and digest those bytes. A symbolic link, a special file, or a directory
 * over the limits makes the skill unreviewable. Callers serve the returned bytes, so a file replaced after the
 * digest cannot change what the caller uses.
 * @param directory - absolute skill directory.
 * @param limits - file count and byte caps.
 * @param signal - cancels the walk.
 * @returns the digest and the exact bytes it covers.
 * @throws when the directory holds a link or special file, or exceeds a limit.
 */
export async function snapshotSkillDirectory(
  directory: string,
  limits: DigestLimits,
  signal?: AbortSignal,
): Promise<SkillDirectorySnapshot> {
  const hash = createHash('sha256')
  const files = new Map<string, Buffer>()
  let bytes = 0
  await walkFiles(directory, limits, signal, async (relativePath, full) => {
    const content = await readFile(full, { signal })
    bytes += content.length
    if (bytes > limits.maxBytes) throw new Error(`third-party skill holds more than ${limits.maxBytes} bytes`)
    files.set(relativePath, content)
    hash.update(`${relativePath}\0${content.length}\0`)
    hash.update(content)
  })
  return { digest: `sha256:${hash.digest('hex')}`, files }
}

/**
 * Compute `sha256:<hex>` over every file of a skill directory: sorted forward-slash paths, sizes, and bytes.
 * @param directory - absolute skill directory.
 * @param limits - file count and byte caps.
 * @param signal - cancels the walk.
 * @returns the digest string.
 * @throws when the directory holds a link or special file, or exceeds a limit.
 */
export async function digestSkillDirectory(directory: string, limits: DigestLimits, signal?: AbortSignal): Promise<string> {
  return (await snapshotSkillDirectory(directory, limits, signal)).digest
}

/**
 * Per-directory file metadata that changes whenever a file is written, replaced, added, or removed. Checking it
 * costs one `lstat` per file instead of reading every byte.
 */
async function directorySignature(directory: string, limits: DigestLimits, signal: AbortSignal | undefined): Promise<string> {
  const parts: string[] = []
  await walkFiles(directory, limits, signal, async (relativePath, full) => {
    const stat = await lstat(full, { bigint: true })
    parts.push(`${relativePath}\0${stat.size}\0${stat.mtimeNs}\0${stat.ctimeNs}\0${stat.ino}`)
  })
  return parts.join('\n')
}

/**
 * Discovery-time digests, reused while a directory's file metadata is unchanged so listing a catalog does not
 * re-read every third-party file. Use-time checks still read and hash the bytes they serve
 * ({@link snapshotSkillDirectory}).
 */
export class DigestCache {
  private readonly entries = new Map<string, { signature: string; digest: string }>()
  /** Full reads performed so far; a metadata-unchanged lookup does not add one. */
  hashed = 0

  /**
   * Digest a skill directory, hashing its bytes only when its file metadata changed since the last call.
   * @param directory - absolute skill directory.
   * @param limits - file count and byte caps.
   * @param signal - cancels the walk.
   * @returns the digest string.
   * @throws when the directory holds a link or special file, or exceeds a limit.
   */
  async digest(directory: string, limits: DigestLimits, signal?: AbortSignal): Promise<string> {
    let signature: string
    try {
      signature = await directorySignature(directory, limits, signal)
    } catch (error) {
      this.entries.delete(directory)
      throw error
    }
    const cached = this.entries.get(directory)
    if (cached?.signature === signature) return cached.digest
    this.hashed += 1
    const digest = await digestSkillDirectory(directory, limits, signal)
    this.entries.set(directory, { signature, digest })
    return digest
  }
}

/** Approved digest per skill name, folded from the ledger. */
export type ApprovedDigests = ReadonlyMap<string, string>

/** The ledger folded to its authentic records. */
export interface LedgerFold {
  /** Approved digest of each skill after the authentic records. */
  readonly approved: ApprovedDigests
  /** Lines skipped because they are malformed or fail authentication. */
  readonly ignored: number
  /** Authentication code of the last authentic record; the next record chains from it. */
  readonly head: string
}

const KEY_BYTES = 32

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function authenticate(key: Buffer, previous: string, record: SkillReviewRecord): string {
  return createHmac('sha256', key).update(`${previous}\n${JSON.stringify(record)}`).digest('hex')
}

/**
 * Append-only JSONL ledger of review decisions; the newest authentic record of a name decides its state. Every
 * line carries an HMAC-SHA256 over its record and the previous authentic line's code, keyed by a secret file the
 * agent's file tools cannot read (it lives under the Harness home, which the Session read denial covers). A line
 * written without the key, copied from earlier in the ledger, or edited fails authentication and is ignored, so a
 * workspace write cannot approve a skill.
 */
export class ReviewLedger {
  private writes: Promise<unknown> = Promise.resolve()

  /**
   * @param path - absolute ledger file path.
   * @param keyPath - absolute path of the authentication key; created with owner-only access on the first append.
   */
  constructor(private readonly path: string, private readonly keyPath: string) {}

  private async key(create: boolean): Promise<Buffer | undefined> {
    try {
      return this.checkedKey(await readFile(this.keyPath))
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    if (!create) return undefined
    await mkdir(dirname(this.keyPath), { recursive: true, mode: 0o700 })
    const created = randomBytes(KEY_BYTES)
    // `wx` never replaces an existing key, so a concurrent creator makes this call fail instead of invalidating the ledger.
    await writeFile(this.keyPath, created, { flag: 'wx', mode: 0o600 })
    return created
  }

  private checkedKey(key: Buffer): Buffer {
    if (key.length !== KEY_BYTES) throw new Error(`skill review key ${this.keyPath} must hold ${KEY_BYTES} bytes`)
    return key
  }

  /**
   * Fold the ledger into the approved digest of each skill, keeping only authentic records.
   * @returns the fold; a missing ledger is empty, and a missing key authenticates nothing.
   * @throws when the ledger or key cannot be read, or the key has the wrong size.
   */
  async fold(): Promise<LedgerFold> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if (isMissing(error)) return { approved: new Map(), ignored: 0, head: '' }
      throw error
    }
    const key = await this.key(false)
    const approved = new Map<string, string>()
    let ignored = 0
    let head = ''
    for (const line of text.split('\n')) {
      if (line === '') continue
      const entry = key === undefined ? undefined : parseLine(line)
      const expected = entry === undefined || key === undefined ? undefined : authenticate(key, head, entry.record)
      if (entry === undefined || expected === undefined || !sameCode(expected, entry.mac)) {
        ignored += 1
        continue
      }
      head = expected
      if (entry.record.action === 'approve') approved.set(entry.record.name, entry.record.digest)
      else approved.delete(entry.record.name)
    }
    return { approved, ignored, head }
  }

  /**
   * Append one authenticated decision.
   * @param record - the durable record.
   * @throws when the ledger or key cannot be read or written.
   */
  append(record: SkillReviewRecord): Promise<void> {
    const write = this.writes.then(async () => {
      const key = await this.key(true) as Buffer
      const { head } = await this.fold()
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      const line = JSON.stringify({ record, mac: authenticate(key, head, record) })
      await appendFile(this.path, `${line}\n`, { encoding: 'utf8', mode: 0o600 })
    })
    this.writes = write.catch(() => {})
    return write
  }
}

function sameCode(expected: string, actual: string): boolean {
  const left = Buffer.from(expected)
  const right = Buffer.from(actual)
  return left.length === right.length && timingSafeEqual(left, right)
}

function isReviewer(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const reviewer = value as Record<string, unknown>
  return reviewer.kind === 'human' && reviewer.via === 'command'
    && typeof reviewer.sessionId === 'string' && typeof reviewer.commandId === 'string'
}

function parseLine(line: string): { record: SkillReviewRecord; mac: string } | undefined {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch (_malformed) {
    // A line that is not JSON cannot carry a code, so it is unauthenticated input.
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const { record, mac } = value as { record?: Partial<SkillReviewRecord> | null; mac?: unknown }
  const valid = typeof mac === 'string' && typeof record === 'object' && record !== null
    && (record.action === 'approve' || record.action === 'revoke')
    && typeof record.name === 'string' && typeof record.digest === 'string'
    && typeof record.publisher === 'string' && typeof record.version === 'string' && typeof record.at === 'string'
    && isReviewer(record.reviewer)
  return valid ? { record: record as SkillReviewRecord, mac } : undefined
}
