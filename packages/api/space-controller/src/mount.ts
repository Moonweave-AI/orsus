/**
 * Project-file reads and writes for mounted pages.
 * The host that serves the directory is the writer. Callers pass a relative path.
 * @module @moonweaveai/dsh-api-space-controller/src/mount
 */

import { createHash } from 'node:crypto'
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { lookup } from 'mime-types'
import type { SpaceProjectDirectoryValue } from './types.ts'
import { writeFileAtomic } from '@moonweaveai/dsh-atomic-write'

/** A project file the page renderer can show. */
export type ProjectBody =
  | { readonly kind: 'text'; readonly text: string; readonly mediaType: string }
  | { readonly kind: 'bytes'; readonly mediaType: string; readonly data: string }
  | { readonly kind: 'unavailable'; readonly reason: 'too-large' | 'binary' }

/**
 * Media type from a relative path. Unknown types stay binary.
 * @param relativePath - project-relative path.
 * @returns a media type.
 */
export function mediaTypeFor(relativePath: string): string {
  // MIME databases use .ts for MPEG transport streams; project source files
  // retain the editor's TypeScript media type.
  if (/\.tsx?$/i.test(relativePath)) return 'text/typescript'
  return lookup(relativePath) || 'application/octet-stream'
}

/**
 * Resolve a relative path and refuse one that leaves the project root.
 * @param root - project directory.
 * @param relativePath - path from the project root.
 * @returns the absolute path.
 */
export async function resolveInside(root: string, relativePath: string): Promise<string> {
  if (relativePath.length === 0 || isAbsolute(relativePath) || relativePath.includes('\0')) {
    throw new Error('path must stay inside the project')
  }
  const rootReal = await realpath(root)
  const lexical = resolve(rootReal, relativePath)
  let target = lexical
  try {
    target = await realpath(lexical)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    // Creation is allowed only below an existing, resolved parent directory.
    target = resolve(await realpath(dirname(lexical)), basename(lexical))
  }
  const fromRoot = relative(rootReal, target)
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error('path must stay inside the project')
  }
  return target
}

/**
 * List project files, skipping dependency and VCS directories.
 * @param root - project directory.
 * @param limit - maximum files to return.
 * @returns relative paths using `/`.
 */
export async function listProjectFiles(root: string, limit: number): Promise<string[]> {
  const rootReal = await realpath(root)
  const found: string[] = []
  async function walk(directory: string): Promise<void> {
    if (found.length >= limit) return
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (found.length >= limit) return
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const absolute = resolve(directory, entry.name)
      if (entry.isDirectory()) await walk(absolute)
      else if (entry.isFile()) found.push(relative(rootReal, absolute).split(sep).join('/'))
    }
  }
  await walk(rootReal)
  return found
}

/**
 * Read one project file for a page renderer.
 * @param absolute - file inside the project.
 * @param mediaType - type chosen for the page.
 * @param maxInlineBytes - caller's response byte budget.
 * @returns text, bytes, or a reason the renderer should not inline it.
 */
export async function readProjectFile(absolute: string, mediaType: string, maxInlineBytes: number): Promise<ProjectBody> {
  const file = await open(absolute, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile()) return { kind: 'unavailable', reason: 'binary' }
    if (info.size > maxInlineBytes) return { kind: 'unavailable', reason: 'too-large' }
    // A bounded read also protects against a file growing after stat.
    const bytes = Buffer.alloc(maxInlineBytes + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null)
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > maxInlineBytes) return { kind: 'unavailable', reason: 'too-large' }
    const content = bytes.subarray(0, length)
    const text = projectText(content, mediaType)
    if (text !== null) return { kind: 'text', text, mediaType }
    return { kind: 'bytes', mediaType, data: content.toString('base64') }
  } finally {
    await file.close()
  }
}

/**
 * Write text into a project file and return its digest.
 * @param absolute - destination inside the project.
 * @param text - next file text.
 * @returns sha256 hex of the bytes just written.
 */
export async function writeProjectText(absolute: string, text: string): Promise<string> {
  const bytes = Buffer.from(text, 'utf8')
  let mode = 0o600
  try {
    mode = (await stat(absolute)).mode & 0o777
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  await writeFileAtomic(absolute, bytes, { mode })
  return digestOf(bytes)
}

/**
 * Digest of the bytes currently on disk.
 * @param absolute - file inside the project.
 * @returns sha256 hex.
 */
export async function digestProjectFile(absolute: string): Promise<string> {
  return digestOf(await readFile(absolute))
}

function digestOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function projectText(bytes: Buffer, mediaType: string): string | null {
  // Browser media and document renderers consume original bytes, including textual SVG/PDF files.
  if (/^(?:image|audio|video|font)\//u.test(mediaType) || mediaType === 'application/pdf'
    || mediaType === 'application/msword' || /^(?:application\/vnd\.(?:ms-|openxmlformats-officedocument|oasis\.opendocument))/u.test(mediaType)
    || bytes.some(byte => byte < 32 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13)) return null
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch (error) {
    if (!(error instanceof TypeError)) throw error
    return null
  }
}


/**
 * List only one project's direct directory entries without adopting its files.
 * @param root - explicitly authorized linked project root.
 * @param relativePath - directory relative to that root; empty selects the root itself.
 * @param limit - maximum direct entries returned.
 * @returns direct children and an explicit truncation flag.
 */
export async function browseProjectDirectory(root: string, relativePath: string, limit: number): Promise<SpaceProjectDirectoryValue> {
  const directory = await resolveInside(root, relativePath === '' ? '.' : relativePath)
  const names = await readdir(directory, { withFileTypes: true })
  names.sort((left, right) => left.name.localeCompare(right.name))
  const entries: SpaceProjectDirectoryValue['entries'][number][] = []
  for (const entry of names.slice(0, limit)) {
    const child = relativePath === '' ? entry.name : `${relativePath}/${entry.name}`
    let kind: 'file' | 'directory' | 'other' = 'other'
    let byteSize: number | null = null
    if (entry.isDirectory()) kind = 'directory'
    else if (entry.isFile()) { kind = 'file'; byteSize = (await stat(await resolveInside(root, child))).size }
    entries.push({ name: entry.name, relativePath: child, kind, byteSize, mediaType: kind === 'file' ? mediaTypeFor(child) : null })
  }
  return { relativePath, entries, truncated: names.length > limit }
}

/**
 * Read and digest the same file handle, bounding retained content while hashing the complete file.
 * @param absolute - authorized regular file.
 * @param mediaType - type selected from the source name.
 * @param maxInlineBytes - maximum content retained for display.
 * @returns exact source digest and size with a bounded body.
 */
export async function readProjectSnapshot(absolute: string, mediaType: string, maxInlineBytes: number):
Promise<{ body: ProjectBody; digest: string; byteSize: number }> {
  const file = await open(absolute, 'r')
  try {
    const before = await file.stat()
    if (!before.isFile()) throw new Error('project source must be a regular file')
    const hash = createHash('sha256')
    const chunk = Buffer.alloc(maxInlineBytes + 1)
    const retained: Buffer[] = []
    let byteSize = 0
    while (true) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) break
      const bytes = chunk.subarray(0, bytesRead)
      hash.update(bytes)
      byteSize += bytesRead
      if (byteSize <= maxInlineBytes) retained.push(Buffer.from(bytes))
      else retained.length = 0
    }
    const after = await file.stat()
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error('project source changed while it was being read')
    }
    const digest = hash.digest('hex')
    if (byteSize > maxInlineBytes) return { body: { kind: 'unavailable', reason: 'too-large' }, digest, byteSize }
    const bytes = Buffer.concat(retained)
    const text = projectText(bytes, mediaType)
    const body: ProjectBody = text === null ? { kind: 'bytes', mediaType, data: bytes.toString('base64') }
      : { kind: 'text', mediaType, text }
    return { body, digest, byteSize }
  } finally { await file.close() }
}
