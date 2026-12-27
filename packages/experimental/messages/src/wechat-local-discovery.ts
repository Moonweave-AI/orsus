/** Content-free discovery of supported local WeChat account directories. */
import { createHash } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

/** A Host-owned local source; paths never become browser-selected inputs. */
export interface LocalWechatAccount {
  /** Digest of the canonical account root, used to resolve a later explicit selection. */
  readonly id: string
  /** Native account-directory identity required by the WCDB4 reader. */
  readonly account: string
  /** Canonical db_storage directory, retained only by the Host. */
  readonly root: string
}

/** Metadata discovery distinguishes absent accounts from denied directory access. */
export interface LocalWechatDiscovery {
  readonly accounts: readonly LocalWechatAccount[]
  readonly denied: boolean
}

function code(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/**
 * Enumerate only known WCDB4 account locations without opening a database or credential.
 * @param home - OS-owned user home, supplied by the Host rather than tool or browser input.
 * @param signal - Cancels directory enumeration between filesystem operations.
 * @param platform - Operating system whose fixed WeChat locations are searched; defaults to the current one.
 * @returns Canonical accounts and whether any known directory refused metadata access.
 * @throws Unexpected filesystem errors; inaccessible and absent locations remain distinct.
 */
export async function discoverLocalWechatAccounts(
  home: string, signal: AbortSignal, platform: NodeJS.Platform = process.platform,
): Promise<LocalWechatDiscovery> {
  if (!isAbsolute(home)) throw new Error('wechat_discovery_absolute_home_required')
  signal.throwIfAborted()
  const anchor = await realpath(home)
  let denied = false
  const accounts = new Map<string, LocalWechatAccount>()
  const accountName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/
  const versionName = /^4\.\d+(?:\.\d+){0,2}(?:_\d+)?$/
  async function ordinaryDirectory(parts: readonly string[]): Promise<string | undefined> {
    let directory = anchor
    try {
      for (const part of parts) {
        signal.throwIfAborted()
        directory = join(directory, part)
        const metadata = await lstat(directory)
        if (!metadata.isDirectory() || metadata.isSymbolicLink()) return undefined
      }
      const canonical = await realpath(directory)
      const suffix = relative(anchor, canonical)
      return canonical === directory && suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix) ? directory : undefined
    } catch (error) {
      if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return undefined
      if (code(error) === 'EACCES' || code(error) === 'EPERM') { denied = true; return undefined }
      throw error
    }
  }
  async function children(parts: readonly string[]): Promise<string[]> {
    const directory = await ordinaryDirectory(parts)
    if (!directory) return []
    try {
      const entries = await opendir(directory)
      const names: string[] = []
      for await (const entry of entries) {
        signal.throwIfAborted()
        if (entry.isDirectory() && !entry.isSymbolicLink()) names.push(entry.name)
      }
      return names.sort()
    } catch (error) {
      if (code(error) === 'EACCES' || code(error) === 'EPERM') { denied = true; return [] }
      if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return []
      throw error
    }
  }
  async function collect(parts: readonly string[]): Promise<void> {
    for (const account of await children(parts)) {
      if (!accountName.test(account) || account === 'all_users') continue
      const root = await ordinaryDirectory([...parts, account, 'db_storage'])
      if (!root || !await ordinaryDirectory([...parts, account, 'db_storage', 'message'])) continue
      const id = createHash('sha256').update(`wechat-local-account-v1\0${root}`).digest('hex')
      accounts.set(root, { id, account, root })
    }
  }
  if (platform === 'darwin') {
    const container = ['Library', 'Containers', 'com.tencent.xinWeChat', 'Data']
    await collect([...container, 'Documents', 'xwechat_files'])
    await collect(['Documents', 'xwechat_files'])
    for (const support of [[...container, 'Library', 'Application Support', 'com.tencent.xinWeChat'],
      ['Library', 'Application Support', 'com.tencent.xinWeChat']]) {
      for (const version of await children(support)) {
        if (versionName.test(version)) await collect([...support, version])
      }
    }
  } else {
    // The Windows and Linux WeChat 4 clients keep xwechat_files under the user profile.
    await collect(['Documents', 'xwechat_files'])
    await collect(['xwechat_files'])
    if (platform === 'linux') await collect(['.xwechat', 'xwechat_files'])
  }
  signal.throwIfAborted()
  return { accounts: [...accounts.values()], denied }
}
