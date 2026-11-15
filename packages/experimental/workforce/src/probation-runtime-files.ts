/**
 * Bounded, deterministic workspace-file capture after an evaluation runtime has stopped writing.
 * @module @moonweaveai/dsh-experimental-workforce/probation-runtime-files
 */

import { createHash } from 'node:crypto'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import z from '@moonweaveai/schemastery'
import { ProbationError } from './probation-errors.ts'
import type { ProbationRun } from './probation-schema.ts'

/** File-content capture policy; complete file bytes always contribute to their digest. */
export interface ProbationCaptureConfig {
  /** Largest file whose text is retained; larger files retain only a digest. */
  maxFileContentBytes: number
}

/** Validator for evaluation file capture; the task-record format defaults to 64 KiB of retained content. */
export const ProbationCaptureConfig: z<Partial<ProbationCaptureConfig>, ProbationCaptureConfig> = z.object({
  maxFileContentBytes: z.number().step(1).min(0).default(65536),
})

/**
 * Capture every regular file under an owned workspace, in stable relative-path order.
 * The caller must stop all workspace writers before capture. Symlinks and special files invalidate
 * capture rather than exposing files outside the workspace. Content is UTF-8 text up to the byte cap;
 * larger files have null content and a complete SHA-256 digest. The caller owns the returned records.
 * @param workspace - real task-workspace directory allocated by the evaluation runner.
 * @param config - validated retention limit.
 * @returns observations keyed by `workspace/<relative path>` with slash separators on every platform.
 * @throws ProbationError when files cannot be captured completely and safely.
 */
export async function captureProbationFiles(
  workspace: string,
  config: ProbationCaptureConfig,
): Promise<ProbationRun['files']> {
  const captured: ProbationRun['files'] = {}
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const path = join(directory, entry.name)
      const relative = `${prefix}${entry.name}`
      if (entry.isDirectory()) {
        await walk(path, `${relative}/`)
      } else if (entry.isFile()) {
        captured[`workspace/${relative}`] = await captureFile(path, config.maxFileContentBytes)
      } else {
        throw new Error(`capture refuses non-regular file ${relative}`)
      }
    }
  }
  try {
    await walk(workspace, '')
    return captured
  } catch (error) {
    throw new ProbationError('invalid-run', 'Cannot capture the evaluation workspace; stop writers and remove unsafe file entries.', {
      cause: error,
    })
  }
}

async function captureFile(path: string, maxBytes: number): Promise<ProbationRun['files'][string]> {
  const file = await open(path, 'r')
  try {
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(65536)
    let retained: Buffer[] = []
    let length = 0
    while (true) {
      const { bytesRead } = await file.read(buffer)
      if (bytesRead === 0) break
      const chunk = buffer.subarray(0, bytesRead)
      hash.update(chunk)
      length += bytesRead
      if (length <= maxBytes) retained.push(Buffer.from(chunk))
      else retained = []
    }
    return { digest: hash.digest('hex'), content: length <= maxBytes ? Buffer.concat(retained).toString('utf8') : null }
  } finally {
    await file.close()
  }
}
