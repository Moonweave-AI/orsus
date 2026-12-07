/**
 * Artifact keeping: copies a task's Session log and declared files out of the environment into a Host directory
 * before the environment is destroyed. Locators are relative to that directory; a Host path never reaches a caller.
 * @module @moonweaveai/cantilune-experimental-bench/artifacts
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, posix } from 'node:path'
import type { EnvironmentLease } from '@moonweaveai/cantilune-experimental-environment'
import { z } from 'zod'
import { BenchError } from './errors.ts'
import type { BenchRunId } from './ids.ts'
import type { BenchArtifact } from './types.ts'

/** Locator segment: percent-encoded, with a leading or trailing dot escaped, so an id never names a parent directory. */
function segment(value: string): string {
  return encodeURIComponent(value).replace(/^\./u, '%2E').replace(/\.$/u, '%2E')
}

/** Keeps artifacts of tasks under one directory. */
export class ArtifactStore {
  /**
   * @param directory - absolute Host directory that holds every kept artifact; it exists.
   */
  constructor(private readonly directory: string) {}

  /**
   * Write one artifact of a task; an existing file is never overwritten.
   * @param runId - run that executed the task.
   * @param taskId - task id.
   * @param label - label recorded with the artifact.
   * @param name - file name inside the task's folder.
   * @param content - bytes or text to keep.
   * @returns the artifact with its store-relative locator.
   * @throws BenchError `BENCH_ARTIFACT_FAILED` when the file cannot be written.
   */
  async keep(runId: BenchRunId, taskId: string, label: string, name: string, content: string | Uint8Array): Promise<BenchArtifact> {
    const locator = `${segment(runId)}/${segment(taskId)}/${segment(name)}`
    const target = join(this.directory, ...locator.split('/'))
    try {
      await mkdir(join(target, '..'), { recursive: true })
      await writeFile(target, content, { flag: 'wx', mode: 0o600 })
    } catch (cause: unknown) {
      throw new BenchError(`Artifact ${label} of task ${taskId} could not be kept.`, 'BENCH_ARTIFACT_FAILED', { runId, cause })
    }
    return { label, locator }
  }
}

/**
 * Check that a directory exists or can be created, and that it is a directory.
 * @param directory - configured artifact directory.
 * @returns resolution once the directory exists.
 * @throws Error when the path is relative, cannot be created, or is not a directory.
 */
export async function prepareArtifactDirectory(directory: string): Promise<void> {
  if (!isAbsolute(directory)) throw new Error('bench: artifactDirectory must be an absolute path.')
  try {
    await mkdir(directory, { recursive: true })
  } catch (cause: unknown) {
    throw new Error('bench: artifactDirectory cannot be used as a directory.', { cause })
  }
}

const infoSchema = z.looseObject({ type: z.string(), size: z.number() }).nullable()

/**
 * Read one file out of the leased environment through its helper connection.
 * @param lease - the task lease.
 * @param path - absolute POSIX path in the environment.
 * @param maxBytes - largest accepted size.
 * @param signal - cancels the read.
 * @returns the bytes, or `undefined` when the file does not exist.
 * @throws BenchError `BENCH_ARTIFACT_FAILED` when the path is not a regular file within the limit or the read fails.
 */
export async function readEnvironmentFile(
  lease: EnvironmentLease, path: string, maxBytes: number, signal: AbortSignal,
): Promise<Uint8Array | undefined> {
  const connection = lease.requireConnection()
  if (connection.kind !== 'remote-helper') {
    throw new BenchError('Declared artifacts are read only from an isolated environment.', 'BENCH_ARTIFACT_FAILED')
  }
  const target = { targetKey: path, displayPath: path }
  try {
    const info = await connection.connection.request('fs.stat', { target }, infoSchema, signal)
    if (info === null) return undefined
    if (info.type !== 'file' || info.size > maxBytes) {
      throw new BenchError(`Declared artifact ${path} is not a regular file of at most ${maxBytes} bytes.`, 'BENCH_ARTIFACT_FAILED')
    }
    return Buffer.from(await connection.connection.request('fs.readBytes', { target, maxBytes }, z.base64(), signal), 'base64')
  } catch (cause: unknown) {
    if (cause instanceof BenchError) throw cause
    throw new BenchError(`Declared artifact ${path} could not be read.`, 'BENCH_ARTIFACT_FAILED', { cause })
  }
}

/**
 * Resolve a declared artifact path against the task workspace.
 * @param workspacePath - absolute POSIX workspace path.
 * @param declared - absolute or workspace-relative POSIX path.
 * @returns the normalized absolute path.
 */
export function resolveDeclared(workspacePath: string, declared: string): string {
  return posix.resolve(workspacePath, declared)
}
