/** Bounded no-follow mounted-file operations. Final file handles reject symlinks;
 * directory components are checked before and after I/O. Portable Node does not
 * provide directory-relative rename, so external parent replacement remains an
 * observable uncertainty rather than a strict conditional-write guarantee.
 * @module @moonweaveai/orsus-data-files/disk
 */
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import type { FileSystem, FsInfo, FsTarget } from '@moonweaveai/orsus-fs'

/** Expected source failure consumed by the Data Tree adapter. */
export class FileSourceError extends Error {
  constructor(readonly status: 'invalid_request' | 'forbidden' | 'version_unavailable' | 'conflict' | 'not_found' | 'unsupported' | 'source_unavailable', message: string) { super(message) }
}

/**
 * Validate a portable mount-relative name without normalization or path traversal.
 * @param path - empty for the mount root, otherwise slash-separated components.
 * @param privateTrash - allow the adapter's reserved trash components during restoration.
 * @returns the unchanged path.
 */
export function relativeName(path: string, privateTrash = false): string {
  if (isAbsolute(path) || path.includes('\\') || path.includes('\0')
    || path.split('/').some(part => part === '..' || part === '.' || (part === '' && path !== '')
      || (!privateTrash && part.startsWith('.orsus-data-trash-')))) {
    throw new FileSourceError('invalid_request', 'The path must stay within the linked project and avoid reserved trash names.')
  }
  return path
}

/**
 * Inspect a mount-relative path without following any child symlink.
 * @param root - authorized root; its own spelling may be a user-selected alias.
 * @param path - validated relative path.
 * @param allowMissing - allow an absent final component for creation.
 * @param internal - allow the adapter's private trash basename.
 * @returns canonical root, lexical target, and final entry metadata when present.
 */
export async function inspect(root: string, path: string, allowMissing = false, internal = false):
Promise<{ root: string; absolute: string; info?: BigIntStats; parents: readonly { path: string; dev: bigint; ino: bigint }[] }> {
  relativeName(path, internal)
  const canonical = await realpath(root)
  const parts = path === '' ? [] : path.split('/')
  let absolute = canonical
  const parents: { path: string; dev: bigint; ino: bigint }[] = []
  const rootInfo = await lstat(canonical, { bigint: true })
  if (!rootInfo.isDirectory()) throw new FileSourceError('source_unavailable', 'The linked project root is not a directory.')
  parents.push({ path: canonical, dev: rootInfo.dev, ino: rootInfo.ino })
  let info: BigIntStats = rootInfo
  for (const [index, part] of parts.entries()) {
    absolute = join(absolute, part)
    try { info = await lstat(absolute, { bigint: true }) }
    catch (error) {
      if (allowMissing && index === parts.length - 1 && hasCode(error, 'ENOENT')) return { root: canonical, absolute, parents }
      throw error
    }
    if (index < parts.length - 1) {
      if (info.isSymbolicLink() || !info.isDirectory()) throw new FileSourceError('invalid_request', 'A project path parent is not a regular directory.')
      parents.push({ path: absolute, dev: info.dev, ino: info.ino })
    }
  }
  const inside = relative(canonical, absolute)
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new FileSourceError('invalid_request', 'The path leaves the linked project.')
  return { root: canonical, absolute, info, parents }
}

/**
 * Recheck directory identities before publishing or returning file bytes.
 * @param inspected - previously inspected path.
 */
export async function verifyParents(inspected: Awaited<ReturnType<typeof inspect>>): Promise<void> {
  for (const parent of inspected.parents) {
    const info = await lstat(parent.path, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== parent.dev || info.ino !== parent.ino) {
      throw new FileSourceError('conflict', 'A project directory changed during the operation; reconcile the source before retrying.')
    }
  }
}

/**
 * Fingerprint one no-follow observation; this is not a conditional-write primitive.
 * @param info - source entry metadata.
 * @returns identity and freshness metadata in one opaque token.
 */
export function tokenOf(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

/**
 * Read complete bounded bytes from the same no-follow handle, verifying freshness.
 * @param inspected - authorized and inspected regular source file.
 * @param maxBytes - inclusive full-content budget.
 * @returns exact bytes and their observed source token.
 */
export async function readExact(inspected: Awaited<ReturnType<typeof inspect>>, maxBytes: number):
Promise<{ bytes: Buffer; token: string }> {
  if (!inspected.info?.isFile()) throw new FileSourceError('unsupported', 'Only regular project files have readable bytes.')
  if (inspected.info.size > BigInt(maxBytes)) throw new FileSourceError('unsupported', 'The project file exceeds the configured content budget.')
  const file = await open(inspected.absolute, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = await file.stat({ bigint: true })
    if (!before.isFile() || tokenOf(before) !== tokenOf(inspected.info)) throw new FileSourceError('conflict', 'The project file changed before reading.')
    const bytes = Buffer.alloc(Math.min(Number(before.size) + 1, maxBytes + 1))
    let count = 0
    while (count < bytes.length) {
      const read = await file.read(bytes, count, bytes.length - count, null)
      if (read.bytesRead === 0) break
      count += read.bytesRead
    }
    const after = await file.stat({ bigint: true })
    if (count > maxBytes || count !== Number(before.size) || tokenOf(before) !== tokenOf(after)) throw new FileSourceError('conflict', 'The project file changed while reading.')
    await verifyParents(inspected)
    const current = await lstat(inspected.absolute, { bigint: true })
    if (tokenOf(current) !== tokenOf(after)) throw new FileSourceError('conflict', 'The project file changed after reading.')
    return { bytes: bytes.subarray(0, count), token: tokenOf(after) }
  } finally { await file.close() }
}

/**
 * SHA-256 for exact bytes or canonical mutation parameters.
 * @param bytes - complete digest input.
 * @returns hexadecimal digest.
 */
export function digest(bytes: Uint8Array | string): string { return createHash('sha256').update(bytes).digest('hex') }

/**
 * Match a Node filesystem error without interpreting diagnostic prose.
 * @param error - thrown value.
 * @param code - expected system code.
 * @returns whether the value carries that code.
 */
export function hasCode(error: unknown, code: string): boolean { return error instanceof Error && 'code' in error && error.code === code }

/** Result of inspecting a mount-relative path over a remote {@link FileSystem}. */
export interface RemoteInspectedPath {
  readonly root: FsTarget
  readonly target: FsTarget
  readonly absolute: string
  readonly info?: FsInfo
}

/**
 * Inspect a mount-relative path through a resolved remote {@link FileSystem} without touching Host disk.
 * @param fs - resolved remote filesystem for a non-host WorkspaceLocation.
 * @param root - remote workspace root path.
 * @param path - validated relative path.
 * @param allowMissing - allow an absent final component for creation.
 * @param internal - allow the adapter's private trash basename.
 * @param signal - optional cancellation signal.
 * @returns resolved remote root/target handles and optional metadata.
 */
export async function inspectRemote(
  fs: FileSystem,
  root: string,
  path: string,
  allowMissing = false,
  internal = false,
  signal?: AbortSignal,
): Promise<RemoteInspectedPath> {
  relativeName(path, internal)
  const rootTarget = await fs.resolve(root, signal === undefined ? undefined : { signal })
  const rootInfo = await fs.stat(rootTarget, signal)
  if (rootInfo?.type !== 'directory') {
    throw new FileSourceError('source_unavailable', 'The linked remote project root is not a directory.')
  }
  const targetPath = path === '' ? fs.processPath(rootTarget) : posix.join(fs.processPath(rootTarget), path)
  const target = await fs.resolve(
    targetPath,
    signal === undefined ? { cwd: fs.processPath(rootTarget) } : { cwd: fs.processPath(rootTarget), signal },
  )
  if (!fs.contains(rootTarget, target)) {
    throw new FileSourceError('invalid_request', 'The path leaves the linked project.')
  }
  const info = await fs.stat(target, signal)
  if (info === undefined && !allowMissing) {
    throw new FileSourceError('not_found', `The remote project path "${path}" was not found.`)
  }
  return { root: rootTarget, target, absolute: fs.processPath(target), ...(info === undefined ? {} : { info }) }
}

/**
 * Read complete bounded bytes from a remote {@link FileSystem} target.
 * @param fs - resolved remote filesystem.
 * @param inspected - inspected remote file target from {@link inspectRemote}.
 * @param maxBytes - inclusive full-content budget.
 * @param signal - optional cancellation signal.
 * @returns exact bytes and their observed version token.
 */
export async function readExactRemote(
  fs: FileSystem,
  inspected: RemoteInspectedPath,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; token: string }> {
  if (inspected.info?.type !== 'file') {
    throw new FileSourceError('unsupported', 'Only regular project files have readable bytes.')
  }
  if ((inspected.info.size ?? 0) > maxBytes) {
    throw new FileSourceError('unsupported', 'The project file exceeds the configured content budget.')
  }
  const raw = await fs.readBytes(inspected.target, signal, maxBytes)
  const after = await fs.stat(inspected.target, signal)
  if (after === undefined || after.version !== inspected.info.version) {
    throw new FileSourceError('conflict', 'The remote project file changed while reading.')
  }
  return { bytes: Buffer.from(raw), token: String(after.version) }
}
