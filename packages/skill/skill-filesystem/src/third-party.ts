/**
 * Third-party skill support: directory digests and the append-only human review ledger.
 *
 * @module @moonweaveai/dsh-skill-filesystem/third-party
 */

import { createHash } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SkillReviewRecord } from '@moonweaveai/dsh-skill'

/** Limits that keep a digest walk bounded. */
export interface DigestLimits {
  /** Most files a skill directory may hold. */
  readonly maxFiles: number
  /** Most bytes the files of a skill directory may hold in total. */
  readonly maxBytes: number
}

/**
 * Compute `sha256:<hex>` over every file of a skill directory: sorted forward-slash paths, sizes, and bytes.
 * A symbolic link, a special file, or a directory over the limits makes the skill unreviewable.
 * @param directory - absolute skill directory.
 * @param limits - file count and byte caps.
 * @param signal - cancels the walk.
 * @returns the digest string.
 * @throws when the directory holds a link or special file, or exceeds a limit.
 */
export async function digestSkillDirectory(directory: string, limits: DigestLimits, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  let files = 0
  let bytes = 0
  const walk = async (current: string, prefix: string): Promise<void> => {
    signal?.throwIfAborted()
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) => Number(a.name > b.name) - Number(a.name < b.name))
    for (const entry of entries) {
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      const full = `${current}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(full, relativePath)
        continue
      }
      if (!entry.isFile()) throw new Error(`third-party skill entry "${relativePath}" is a link or special file`)
      files += 1
      if (files > limits.maxFiles) throw new Error(`third-party skill holds more than ${limits.maxFiles} files`)
      const content = await readFile(full, { signal })
      bytes += content.length
      if (bytes > limits.maxBytes) throw new Error(`third-party skill holds more than ${limits.maxBytes} bytes`)
      hash.update(`${relativePath}\0${content.length}\0`)
      hash.update(content)
    }
  }
  await walk(directory, '')
  return `sha256:${hash.digest('hex')}`
}

/** Approved digest per skill name, folded from the ledger. */
export type ApprovedDigests = ReadonlyMap<string, string>

/** Append-only JSONL ledger of review decisions; the newest record of a name decides its state. */
export class ReviewLedger {
  /** @param path - absolute ledger file path. */
  constructor(private readonly path: string) {}

  /**
   * Fold the ledger into the approved digest of each skill.
   * @returns approved digests; a missing ledger is empty.
   * @throws when a line is not a review record, so a damaged ledger refuses every third-party skill.
   */
  async approved(): Promise<ApprovedDigests> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return new Map()
      throw error
    }
    const approved = new Map<string, string>()
    for (const line of text.split('\n')) {
      if (line === '') continue
      const record = parseRecord(line, this.path)
      if (record.action === 'approve') approved.set(record.name, record.digest)
      else approved.delete(record.name)
    }
    return approved
  }

  /**
   * Append one decision.
   * @param record - the durable record.
   */
  async append(record: SkillReviewRecord): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    await appendFile(this.path, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
  }
}

function parseRecord(line: string, path: string): SkillReviewRecord {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch (error) {
    throw new Error(`skill review ledger ${path} holds a malformed line: ${String(error)}`)
  }
  const record = value as Partial<SkillReviewRecord> | null
  const valid = typeof record === 'object' && record !== null
    && (record.action === 'approve' || record.action === 'revoke')
    && typeof record.name === 'string' && typeof record.digest === 'string'
  if (!valid) throw new Error(`skill review ledger ${path} holds a line that is not a review record`)
  return record as SkillReviewRecord
}
