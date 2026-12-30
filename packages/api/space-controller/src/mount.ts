/**
 * Project-file reads and creation for mounted pages.
 * The host that serves the directory is the writer. Callers pass a relative path.
 * @module @moonweaveai/orsus-api-space-controller/src/mount
 */

import { createHash, randomBytes } from 'node:crypto'
import { link, lstat, open, readdir, readFile, realpath, stat, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { lookup } from 'mime-types'
import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { SpaceProjectDirectoryValue, SpaceProjectReadFailure } from './types.ts'
import { namesRepositoryMetadata } from '@moonweaveai/orsus-workspace'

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
 * @param fs - optional resolved remote filesystem for non-host Workspaces.
 * @returns the absolute path.
 */
export async function resolveInside(root: string, relativePath: string, fs?: FileSystem): Promise<string> {
  if (relativePath.length === 0 || isAbsolute(relativePath) || posix.isAbsolute(relativePath) || relativePath.includes('\0')) {
    throw new Error('path must stay inside the project')
  }
  if (fs !== undefined) {
    const rootTarget = await fs.resolve(root)
    const target = await fs.resolve(relativePath, { cwd: fs.processPath(rootTarget) })
    if (!fs.contains(rootTarget, target)) {
      throw new Error('path must stay inside the project')
    }
    return fs.processPath(target)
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
 * Whether a write must be refused because the requested path, or the file it resolves to through
 * in-project links, is Git metadata.
 * @param root - project directory.
 * @param relativePath - path the caller requested.
 * @param absolute - resolved destination from {@link resolveInside}.
 * @returns true for Git metadata.
 */
export async function isProtectedProjectPath(root: string, relativePath: string, absolute: string): Promise<boolean> {
  return namesRepositoryMetadata(relativePath) || namesRepositoryMetadata(relative(await realpath(root), absolute))
}

/**
 * List project files, skipping dependency and VCS directories. A folder inside the project that cannot be read is
 * reported and the others are listed; a root that cannot be read fails.
 * @param root - project directory.
 * @param limit - maximum files to return.
 * @param fs - optional resolved remote filesystem for non-host Workspaces.
 * @returns relative paths using `/`, and the folders left out.
 */
export async function listProjectFiles(root: string, limit: number, fs?: FileSystem): Promise<{
  paths: string[]
  unreadable: { relativePath: string; problem: SpaceProjectReadFailure }[]
}> {
  if (fs !== undefined) {
    const rootTarget = await fs.resolve(root)
    const rootPath = fs.processPath(rootTarget)
    const found: string[] = []
    const unreadable: { relativePath: string; problem: SpaceProjectReadFailure }[] = []
    const walkRemote = async (dirPath: string, relPrefix: string): Promise<void> => {
      if (found.length >= limit) return
      let entries
      try {
        entries = await fs.listDir(await fs.resolve(dirPath))
      } catch (error) {
        const problem = projectReadFailure(error)
        if (problem === undefined || dirPath === rootPath) throw error
        unreadable.push({ relativePath: relPrefix, problem })
        return
      }
      for (const entry of entries) {
        if (found.length >= limit) return
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        const childRel = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`
        const childPath = posix.join(dirPath, entry.name)
        if (entry.type === 'directory') await walkRemote(childPath, childRel)
        else if (entry.type === 'file') found.push(childRel)
      }
    }
    await walkRemote(rootPath, '')
    return { paths: found, unreadable }
  }
  const rootReal = await realpath(root)
  const found: string[] = []
  const unreadable: { relativePath: string; problem: SpaceProjectReadFailure }[] = []
  const relativeName = (absolute: string): string => relative(rootReal, absolute).split(sep).join('/')
  async function walk(directory: string): Promise<void> {
    if (found.length >= limit) return
    let entries
    try { entries = await readdir(directory, { withFileTypes: true }) }
    catch (error) {
      const problem = projectReadFailure(error)
      if (problem === undefined || directory === rootReal) throw error
      unreadable.push({ relativePath: relativeName(directory), problem })
      return
    }
    for (const entry of entries) {
      if (found.length >= limit) return
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const absolute = resolve(directory, entry.name)
      if (entry.isDirectory()) await walk(absolute)
      else if (entry.isFile()) found.push(relativeName(absolute))
    }
  }
  await walk(rootReal)
  return { paths: found, unreadable }
}

/**
 * Read one project file for a page renderer.
 * @param absolute - file inside the project.
 * @param mediaType - type chosen for the page.
 * @param maxInlineBytes - caller's response byte budget.
 * @param fs - optional resolved remote filesystem for non-host Workspaces.
 * @returns text, bytes, or a reason the renderer should not inline it.
 */
export async function readProjectFile(
  absolute: string,
  mediaType: string,
  maxInlineBytes: number,
  fs?: FileSystem,
): Promise<ProjectBody> {
  if (fs !== undefined) {
    const target = await fs.resolve(absolute)
    const info = await fs.stat(target)
    if (info?.type !== 'file') return { kind: 'unavailable', reason: 'binary' }
    if ((info.size ?? 0) > maxInlineBytes) return { kind: 'unavailable', reason: 'too-large' }
    const content = Buffer.from(await fs.readBytes(target, undefined, maxInlineBytes))
    const text = projectText(content, mediaType)
    if (text !== null) return { kind: 'text', text, mediaType }
    return { kind: 'bytes', mediaType, data: content.toString('base64') }
  }
  const file = await open(absolute, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile()) return { kind: 'unavailable', reason: 'binary' }
    if ((info.size ?? 0) > maxInlineBytes) return { kind: 'unavailable', reason: 'too-large' }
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
 * Digest of the bytes currently on disk.
 * @param absolute - file inside the project.
 * @param fs - optional resolved remote filesystem for non-host Workspaces.
 * @returns sha256 hex.
 */
export async function digestProjectFile(absolute: string, fs?: FileSystem): Promise<string> {
  if (fs !== undefined) {
    const target = await fs.resolve(absolute)
    const info = await fs.stat(target)
    const raw = await fs.readBytes(target, undefined, Math.max(info?.size ?? 0, 1))
    return digestOf(Buffer.from(raw))
  }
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


/** Entries of one folder examined at once; a slow drive answers them together. */
const ENTRY_BATCH = 32

/**
 * Name the filesystem failure behind a refused read.
 * @param error - the failure.
 * @returns the reason, or undefined when the failure did not come from the filesystem.
 */
export function projectReadFailure(error: unknown): SpaceProjectReadFailure | undefined {
  if (!(error instanceof Error && 'code' in error && typeof error.code === 'string')) return undefined
  if (error.code === 'EACCES' || error.code === 'EPERM') return 'denied'
  if (error.code === 'EBUSY') return 'busy'
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 'missing'
  return error.code === 'ENAMETOOLONG' ? 'too-long' : 'unreadable'
}

/**
 * List only one project's direct directory entries without adopting its files.
 * @param root - explicitly authorized linked project root.
 * @param relativePath - directory relative to that root; empty selects the root itself.
 * @param limit - maximum direct entries returned.
 * @param fs - optional resolved remote filesystem for non-host Workspaces.
 * @returns direct children and an explicit truncation flag.
 */
export async function browseProjectDirectory(
  root: string,
  relativePath: string,
  limit: number,
  fs?: FileSystem,
): Promise<SpaceProjectDirectoryValue> {
  if (fs !== undefined) {
    const directory = await resolveInside(root, relativePath === '' ? '.' : relativePath, fs)
    const children = await fs.listDir(await fs.resolve(directory))
    const sorted = [...children].sort((left, right) => left.name.localeCompare(right.name))
    const shown = sorted.slice(0, limit)
    const entries: SpaceProjectDirectoryValue['entries'][number][] = shown.map((entry) => {
      const child = relativePath === '' ? entry.name : `${relativePath}/${entry.name}`
      const kind = entry.type === 'directory' ? 'directory' : entry.type === 'file' ? 'file' : 'other'
      return {
        name: entry.name,
        relativePath: child,
        kind,
        byteSize: kind === 'file' ? (entry.size ?? null) : null,
        mediaType: kind === 'file' ? mediaTypeFor(child) : null,
      }
    })
    return { relativePath, entries, truncated: sorted.length > limit }
  }
  const directory = await resolveInside(root, relativePath === '' ? '.' : relativePath)
  const names = await readdir(directory, { withFileTypes: true })
  names.sort((left, right) => left.name.localeCompare(right.name))
  const examine = async (entry: (typeof names)[number]): Promise<SpaceProjectDirectoryValue['entries'][number]> => {
    const child = relativePath === '' ? entry.name : `${relativePath}/${entry.name}`
    const kind = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'
    const listed = { name: entry.name, relativePath: child, kind, byteSize: null, mediaType: kind === 'file' ? mediaTypeFor(child) : null } as const
    if (kind !== 'file') return listed
    try {
      return { ...listed, byteSize: (await stat(await resolveInside(root, child))).size }
    } catch (error) {
      const problem = projectReadFailure(error)
      if (problem === undefined) throw error
      // A name that is not valid Unicode is listed with a replacement character and then not found.
      return { ...listed, problem: problem === 'missing' && entry.name.includes('\uFFFD') ? 'bad-name' : problem }
    }
  }
  const entries: SpaceProjectDirectoryValue['entries'][number][] = []
  const shown = names.slice(0, limit)
  for (let start = 0; start < shown.length; start += ENTRY_BATCH) {
    entries.push(...await Promise.all(shown.slice(start, start + ENTRY_BATCH).map(examine)))
  }
  return { relativePath, entries, truncated: names.length > limit }
}

/**
 * Read and digest the same file handle, bounding retained content while hashing the complete file.
 * @param absolute - authorized regular file.
 * @param mediaType - type selected from the source name.
 * @param maxInlineBytes - maximum content retained for display.
 * @param fs - optional resolved remote filesystem for non-host Workspaces.
 * @returns exact source digest and size with a bounded body.
 */
export async function readProjectSnapshot(
  absolute: string,
  mediaType: string,
  maxInlineBytes: number,
  fs?: FileSystem,
): Promise<{ body: ProjectBody; digest: string; byteSize: number }> {
  if (fs !== undefined) {
    const target = await fs.resolve(absolute)
    const info = await fs.stat(target)
    if (info?.type !== 'file') throw new Error('project source must be a regular file')
    const byteSize = info.size ?? 0
    if (byteSize > maxInlineBytes) {
      const raw = Buffer.from(await fs.readBytes(target, undefined, byteSize))
      return { body: { kind: 'unavailable', reason: 'too-large' }, digest: digestOf(raw), byteSize }
    }
    const bytes = Buffer.from(await fs.readBytes(target, undefined, maxInlineBytes))
    const text = projectText(bytes, mediaType)
    const body: ProjectBody = text === null
      ? { kind: 'bytes', mediaType, data: bytes.toString('base64') }
      : { kind: 'text', mediaType, text }
    return { body, digest: digestOf(bytes), byteSize }
  }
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

/**
 * Why a project file was not reported as created. `unknown` means the file may exist, possibly outside
 * the linked root; every other reason means no file was published at the requested path.
 */
export type ProjectCreateFailure = 'invalid-path' | 'missing-parent' | 'exists' | 'failed' | 'unknown'

/** A creation refusal with a stable reason; `cause` retains the filesystem error. */
export class ProjectCreateError extends Error {
  /** Stable refusal discriminant. */
  readonly reason: ProjectCreateFailure

  constructor(reason: ProjectCreateFailure, options?: ErrorOptions) {
    super(`project file creation was refused: ${reason}`, options)
    this.name = 'ProjectCreateError'
    this.reason = reason
  }
}

/** A lexically admitted new-file path under the canonical project root. */
export interface ProjectCreateTarget {
  readonly root: string
  /** Parent directory names from the root, outermost first. */
  readonly parents: readonly string[]
  readonly absolute: string
}

/** Caller decisions taken while a file is being created. */
export interface ProjectCreateHooks {
  /**
   * Recheck the caller's grant. It runs synchronously immediately before publication;
   * a thrown value propagates unchanged and publishes nothing.
   */
  readonly authorize: () => void
  /** Report a staged sibling that could not be removed from its original location. */
  readonly leftover: (stagedPath: string) => void
}

// Encoding replaces an unpaired surrogate with U+FFFD, which would change the requested name or content.
const unpairedSurrogate = /\p{Surrogate}/u

/**
 * Admit a relative path for a new file. Every segment must name an entry literally, so `.`, `..`,
 * empty segments, backslashes, absolute paths, NUL, unpaired surrogates, and `.git` entries, including
 * their Windows and HFS+ aliases, are refused.
 * @param root - project directory.
 * @param relativePath - `/`-separated path from the project root.
 * @returns the canonical root and the unresolved target below it.
 */
export async function projectCreateTarget(root: string, relativePath: string): Promise<ProjectCreateTarget> {
  const names = relativePath.split('/')
  if (isAbsolute(relativePath) || relativePath.includes('\0') || relativePath.includes('\\') || unpairedSurrogate.test(relativePath)
    || names.some(name => name === '' || name === '.' || name === '..' || namesRepositoryMetadata(name))) {
    throw new ProjectCreateError('invalid-path')
  }
  let rootReal: string
  try { rootReal = await realpath(root) }
  catch (cause) { throw new ProjectCreateError('invalid-path', { cause }) }
  return { root: rootReal, parents: names.slice(0, -1), absolute: join(rootReal, ...names) }
}

/**
 * Whether new content is stored unchanged and read back as editable project text.
 * @param text - requested file content.
 * @param mediaType - type selected from the new file name.
 * @returns false for unpaired surrogates, for control characters below U+0020 other than tab, line
 * feed, form feed, and carriage return, and for media types rendered from original bytes.
 */
export function isProjectText(text: string, mediaType: string): boolean {
  return !unpairedSurrogate.test(text) && projectText(Buffer.from(text), mediaType) !== null
}

function creationError(cause: unknown): unknown {
  // Only system errors are classified; refusals and defects, which may also carry a code, pass through.
  if (!(cause instanceof Error && 'code' in cause && 'syscall' in cause)) return cause
  switch (cause.code) {
    case 'EEXIST': return new ProjectCreateError('exists', { cause })
    case 'ENOENT': return new ProjectCreateError('missing-parent', { cause })
    case 'ENOTDIR': case 'ELOOP': case 'ENAMETOOLONG': case 'EINVAL': case 'EILSEQ':
      return new ProjectCreateError('invalid-path', { cause })
    default: return new ProjectCreateError('failed', { cause })
  }
}

async function entryIdentity(path: string): Promise<{ id: string; directory: boolean }> {
  const info = await lstat(path, { bigint: true })
  return { id: `${info.dev}:${info.ino}`, directory: info.isDirectory() }
}

/**
 * Directory identities from the project root to the target's parent. A linked root or parent is refused, because lstat
 * reports a link as a non-directory.
 * @param target - admitted target from {@link projectCreateTarget}.
 * @returns one string that changes when any directory on the path is replaced.
 */
export async function parentChain(target: ProjectCreateTarget): Promise<string> {
  const identities: string[] = []
  let path = target.root
  for (const name of ['', ...target.parents]) {
    path = join(path, name)
    const entry = await entryIdentity(path)
    if (!entry.directory) throw new ProjectCreateError('invalid-path')
    identities.push(entry.id)
  }
  return identities.join('/')
}

async function requireUnchanged(target: ProjectCreateTarget, chain: string, path: string, identity: string): Promise<void> {
  if (await parentChain(target) !== chain || (await entryIdentity(path)).id !== identity) {
    throw new ProjectCreateError('invalid-path')
  }
}

// Remove a path only while it still names the file this call created.
async function removeOwned(path: string, identity: string): Promise<boolean> {
  try {
    if ((await entryIdentity(path)).id !== identity) return false
    await unlink(path)
    return true
  } catch (error) {
    // The entry moved or cannot be removed; the caller reports the result.
    void error
    return false
  }
}

/**
 * Create one new file without replacing any existing entry. Complete bytes are staged in a sibling
 * opened with exclusive create and published with `link`, which fails if the target name exists in
 * any form, so concurrent writers in any process cannot replace each other and readers never see
 * partial content. Parent directories must already exist and none may be a symbolic link.
 *
 * Node exposes no directory-relative system calls, so directory identities are rechecked around the
 * staging open, before content is written, before publication, and after it. A process that can
 * rewrite the project tree can still swap a directory between a recheck and the following call: an
 * empty or complete staged sibling can then remain in a moved directory, and a publication that is
 * detected but cannot be located reports `unknown`. Such a process can also change the staged file
 * in place before publication; the returned digest describes the requested bytes, so the file on disk
 * can then differ from it.
 * @param target - admitted target from {@link projectCreateTarget}.
 * @param bytes - complete content.
 * @param hooks - final authorization and leftover reporting.
 * @returns sha256 hex of the published bytes.
 * @throws {ProjectCreateError} when the file is refused or its outcome is unknown.
 */
export async function createProjectText(target: ProjectCreateTarget, bytes: Buffer, hooks: ProjectCreateHooks): Promise<string> {
  const directory = dirname(target.absolute)
  // The staged name does not extend the target name, which may already be at the filesystem limit.
  const staged = join(directory, `.orsus-create-${randomBytes(12).toString('hex')}.tmp`)
  let chain: string
  let file: Awaited<ReturnType<typeof open>>
  try {
    chain = await parentChain(target)
    // The default mode leaves permissions to the host umask.
    file = await open(staged, 'wx')
  } catch (error) { throw creationError(error) }
  let identity: string | undefined
  try {
    const info = await file.stat({ bigint: true })
    identity = `${info.dev}:${info.ino}`
    await requireUnchanged(target, chain, staged, identity)
    await file.writeFile(bytes)
    // Closing surfaces delayed write failures while nothing is published.
    await file.close()
    await requireUnchanged(target, chain, staged, identity)
    hooks.authorize()
    await link(staged, target.absolute)
    try { await requireUnchanged(target, chain, target.absolute, identity) }
    catch (cause) {
      throw new ProjectCreateError(await removeOwned(target.absolute, identity) ? 'invalid-path' : 'unknown', { cause })
    }
    return digestOf(bytes)
  } catch (error) {
    throw creationError(error)
  } finally {
    // Success has already closed the handle. On a failure path a close error is ignored because the
    // primary failure is propagating, and the staged file must still be removed or reported.
    await file.close().catch((error: unknown) => { void error })
    if (identity === undefined || !await removeOwned(staged, identity)) hooks.leftover(staged)
  }
}
