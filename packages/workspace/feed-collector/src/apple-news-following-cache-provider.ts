/** Explicitly authorized selected-followed-channel cache reads, independently of Saved Stories and direct channel grants. */
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { credentialKey } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { AppleNewsCacheError, AppleNewsCachedChannelAccount, appleNewsChannelId,
  type AppleNewsCachedChannelProvider, type AppleNewsCacheSystem, type AppleNewsChannelId } from './apple-news-cache-provider.ts'
import type { AppleNewsNativeConnection } from './apple-news-local-types.ts'
import type { AppleNewsNativeCredentialStore, AppleNewsNativeLimits } from './apple-news-native-provider.ts'
import type { ParsedFeedItem } from './types.ts'

/** Same selected-channel operations, with a separate grant and native following-membership checks. */
export type AppleNewsCachedFollowingProvider = AppleNewsCachedChannelProvider

/** Read-only current OS user's native subscription-store operations; no arbitrary file selection is accepted. */
export interface AppleNewsFollowingCacheSystem {
  /** @returns Whether macOS's bundled data codec is supported. */
  available(this: void): boolean
  /** @param signal - Native metadata cancellation.
   * @returns OS user and native store-directory identity, excluding ordinary atomic file updates.
   */
  scope(this: void, signal: AbortSignal): Promise<string>
  /** @param signal - Bounded native store/decode cancellation.
   * @returns Only native TypeTag=0 followed IDs; pending, muted, ignored and suggested sources are excluded.
   */
  read(this: void, signal: AbortSignal): Promise<readonly AppleNewsChannelId[]>
}

/** The selected publisher is absent from the native local following snapshot. */
export class AppleNewsNotFollowedError extends Error {
  /** Stable failure discriminator for native following-membership rejection. */
  readonly code = 'not-followed'
  constructor() { super('Apple News cached following channel: not-followed'); this.name = 'AppleNewsNotFollowedError' }
}

const followingCredential = credentialKey('feed-collector', 'apple-news-native-following-cache')
const storeParts = ['Library', 'Containers', 'com.apple.news', 'Data', 'Library', 'Application Support',
  'com.apple.news', 'com.apple.news.public-com.apple.news.private-production']
const membershipSchema = z.array(z.object({ key: z.string(), tagID: z.string(), type: z.literal(0), order: z.string().regex(/^-?\d+$/) }))

/** Validate native selected-following identity emitted by the bundled dictionary reader.
 * @param value - Untrusted process JSON output.
 * @returns Unique followed channel IDs with the exact current native subscription key.
 */
export function parseAppleNewsFollowingMembership(value: unknown): readonly AppleNewsChannelId[] {
  const parsed = membershipSchema.safeParse(value)
  if (!parsed.success) throw new AppleNewsCacheError('invalid-store')
  const seen = new Set<string>()
  return parsed.data.map((entry) => {
    const id = appleNewsChannelId(entry.tagID)
    if (!id || id !== entry.tagID || entry.key !== `tag-${id}-subscription` || seen.has(id)) throw new AppleNewsCacheError('invalid-store')
    seen.add(id)
    return id
  })
}

// FCKeyValueStore format7/client8 contains a plist sidecar; FCSubscriptionList's dictionaries use native type0 for following.
const followingDecoder = `ObjC.import('Foundation');ObjC.bindFunction('dlopen',['void *',['char *','int']]);
if (!$.dlopen('/System/Library/PrivateFrameworks/NewsTransport.framework/NewsTransport',2)) throw Error('decoder unavailable');
const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const store=$.NSClassFromString('NTPBKeyValueStore').alloc.initWithData(data);
if (!store || Number(store.version)!==7 || Number(store.clientVersion)!==8) throw Error('unsupported subscription store');
let result=[];
if (store.hasPlistSidecar) {
 const root=$.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(store.plistSidecar,0,null,null);
 if (!root || !root.isKindOfClass($.NSDictionary)) throw Error('invalid subscription dictionary');
 const keys=ObjC.deepUnwrap(root.allKeys);
 for (const key of keys) {
  const value=root.objectForKey(key);
  if (!value || !value.isKindOfClass($.NSDictionary)) throw Error('invalid subscription');
  const type=value.objectForKey('subscriptionType');
  if (!type || !type.isKindOfClass($.NSNumber)) throw Error('invalid subscription type');
  const number=Number(type.integerValue);
  if (!Number.isInteger(number) || number<0 || number>5) throw Error('unknown subscription type');
  if (number!==0) continue;
  const tag=value.objectForKey('tagID');const order=value.objectForKey('subscriptionOrder');
  if (!tag || !tag.isKindOfClass($.NSString) || !order || !order.isKindOfClass($.NSNumber)) throw Error('invalid followed identity');
  result.push({key,tagID:ObjC.unwrap(tag),type:0,order:ObjC.unwrap(order.stringValue)});
 }
}
JSON.stringify(result);`

/** Decode only supplied native following-store bytes through the OS-bundled protobuf and plist codecs.
 * @param bytes - Bounded FCKeyValueStore file snapshot; no News context is loaded.
 * @param limits - Owner-configured process input/output and lifetime bounds.
 * @param signal - Decoder cancellation.
 * @returns Validated actual-followed channel IDs; unsupported versions and malformed data reject.
 */
export async function decodeAppleNewsFollowingStore(bytes: Uint8Array, limits: AppleNewsNativeLimits,
  signal: AbortSignal): Promise<readonly AppleNewsChannelId[]> {
  if (process.platform !== 'darwin') throw new AppleNewsCacheError('unsupported')
  if (bytes.byteLength > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
  return new Promise((resolve, reject) => {
    let error: unknown
    let output = ''
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', followingDecoder], {
      cwd: '/', env: { LANG: 'C' }, maxBuffer: limits.maxBytes, encoding: 'utf8', killSignal: 'SIGKILL',
      signal: AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]),
    }, (caught, stdout) => { error = caught; output = stdout })
    child.stdin?.on('error', (caught) => { error = caught })
    child.stdin?.end(bytes)
    child.once('close', () => {
      if (error) { reject(new AppleNewsCacheError('invalid-store', { cause: error })); return }
      try { const value: unknown = JSON.parse(output); resolve(parseAppleNewsFollowingMembership(value)) }
      catch (caught) { reject(new AppleNewsCacheError('invalid-store', { cause: caught })) }
    })
  })
}

/** Create fixed-file read-only local subscription operations without opening any user's News files.
 * @param limits - Owner-validated file and decoder bounds.
 * @returns Owned native store operations; ordinary atomic subscription-file replacements retain directory scope.
 */
export function createAppleNewsFollowingCacheSystem(limits: AppleNewsNativeLimits): AppleNewsFollowingCacheSystem {
  if (![limits.maxBytes, limits.maxItems, limits.timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Invalid Apple News following limits')
  }
  const inspect = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    if (process.platform !== 'darwin') throw new AppleNewsCacheError('unsupported')
    const user = userInfo()
    if (user.uid !== process.getuid?.() || user.uid !== process.geteuid?.() || await realpath(user.homedir) !== user.homedir) {
      throw new AppleNewsCacheError('scope-changed')
    }
    const facts: string[] = [String(user.uid), user.homedir]
    let directory = user.homedir
    for (const part of ['', ...storeParts]) {
      directory = part ? join(directory, part) : directory
      const info = await lstat(directory, { bigint: true })
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== BigInt(user.uid) || info.mode & 0o022n) {
        throw new AppleNewsCacheError('scope-changed')
      }
      facts.push(`${info.dev}:${info.ino}`)
    }
    return { directory, uid: user.uid, identity: JSON.stringify(facts) }
  }
  const snapshot = async (signal: AbortSignal, read: boolean) => {
    const before = await inspect(signal)
    const path = join(before.directory, 'subscriptions')
    const selectedBefore = await lstat(path, { bigint: true })
    if (!selectedBefore.isFile() || selectedBefore.isSymbolicLink() || selectedBefore.uid !== BigInt(before.uid)
      || selectedBefore.nlink !== 1n || selectedBefore.mode & 0o022n) throw new AppleNewsCacheError('scope-changed')
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat({ bigint: true })
      if (stat.dev !== selectedBefore.dev || stat.ino !== selectedBefore.ino || !stat.isFile()
        || stat.uid !== BigInt(before.uid) || stat.nlink !== 1n || stat.mode & 0o022n) {
        throw new AppleNewsCacheError('scope-changed')
      }
      if (stat.size > BigInt(limits.maxBytes)) throw new AppleNewsCacheError('invalid-store')
      const data = Buffer.alloc(read ? Number(stat.size) : 0)
      let offset = 0
      while (offset < data.length) {
        signal.throwIfAborted()
        const result = await file.read(data, offset, data.length - offset, offset)
        if (!result.bytesRead) throw new AppleNewsCacheError('scope-changed')
        offset += result.bytesRead
      }
      const after = await file.stat({ bigint: true })
      const selected = await lstat(path, { bigint: true })
      const signature = (value: typeof stat) => [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].map(String).join(':')
      if (selected.isSymbolicLink() || signature(stat) !== signature(after) || signature(stat) !== signature(selected)
        || before.identity !== (await inspect(signal)).identity) throw new AppleNewsCacheError('scope-changed')
      signal.throwIfAborted()
      return { identity: before.identity, data }
    } finally { await file.close() }
  }
  return {
    available: () => process.platform === 'darwin',
    scope: async signal => (await snapshot(signal, false)).identity,
    read: async signal => decodeAppleNewsFollowingStore((await snapshot(signal, true)).data, limits, signal),
  }
}

/** Separate local following-cache grant plus selected native channel articles, with membership checked around metadata reads. */
export class AppleNewsCachedFollowingAccount implements AppleNewsCachedFollowingProvider {
  private readonly account: AppleNewsCachedChannelAccount
  private epoch = new AbortController()
  private disposed = false
  private readonly shutdown = () => { this.dispose() }

  /** @param store - Atomic private consent records; Saved and direct-channel grant keys are never read.
   * @param lifetime - Plugin shutdown; consent survives restart.
   * @param limits - Validated native file, item, metadata and process bounds.
   * @param cache - Fixed-container cached article stream operations.
   * @param following - Fixed native subscription membership operations.
   * @param fetcher - Guarded, credential-free public share metadata transport.
   */
  constructor(store: AppleNewsNativeCredentialStore, private readonly lifetime: AbortSignal,
    private readonly limits: AppleNewsNativeLimits, cache: AppleNewsCacheSystem,
    private readonly following: AppleNewsFollowingCacheSystem, fetcher: typeof fetch) {
    const scopedStore: AppleNewsNativeCredentialStore = {
      readRecord: () => store.readRecord(followingCredential),
      modifyRecord: (_key, update) => store.modifyRecord(followingCredential, update),
    }
    const native: AppleNewsCacheSystem = {
      available: () => cache.available() && following.available(),
      scope: async signal => JSON.stringify([await cache.scope(signal), await following.scope(signal)]),
      async validate(signal) { await cache.validate(signal); await following.read(signal) },
      read: (channel, limit, signal) => cache.read(channel, limit, signal),
    }
    this.account = new AppleNewsCachedChannelAccount(scopedStore, lifetime, limits, native, fetcher)
    lifetime.addEventListener('abort', this.shutdown, { once: true })
    if (lifetime.aborted) this.dispose()
  }
  /** @returns Whether both native carriers support this OS. */
  available(): boolean { return this.account.available() }
  /** @returns Persisted following-cache authorization and current system permission state. */
  connection(): Promise<AppleNewsNativeConnection> { return this.account.connection() }
  /** @param signal - Explicit owner authorization cancellation.
   * @returns Connection state after both native stores validate, without treating another purpose's consent as authorization.
   */
  connect(signal: AbortSignal): Promise<AppleNewsNativeConnection> { return this.account.connect(signal) }
  /** @returns Whether following-cache consent was durably revoked. */
  disconnect(): Promise<boolean> { this.cancelReads(); return this.account.disconnect() }
  /** Cancel work while preserving the independent persisted following-cache consent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true; this.lifetime.removeEventListener('abort', this.shutdown); this.cancelReads(); this.account.dispose()
  }
  /** @param signal - Local ownership-check cancellation.
   * @returns Current independent following-cache grant revision, or null after revoke/replacement.
   */
  accountKey(signal: AbortSignal): ReturnType<AppleNewsCachedChannelAccount['accountKey']> { return this.account.accountKey(signal) }
  /** Read cached updates only for a selected channel currently present in the native following snapshot.
   * @param channelID - Native T-ID or exact first-party channel share URL.
   * @param limit - Configured item maximum for this one selected channel.
   * @param signal - Collection cancellation.
   * @param expectedKey - Independent following-cache authorization revision.
   * @returns Cached metadata with explicit following scope, or undefined after revocation; unfollowed channels reject.
   */
  async read(channelID: string, limit: number, signal: AbortSignal, expectedKey: string): Promise<ParsedFeedItem[] | undefined> {
    const channel = appleNewsChannelId(channelID)
    if (!channel || !Number.isSafeInteger(limit) || limit < 1 || limit > this.limits.maxItems) throw new AppleNewsCacheError('invalid-store')
    const epoch = this.epoch.signal
    const combined = AbortSignal.any([signal, epoch, this.lifetime, AbortSignal.timeout(this.limits.timeoutMs)])
    try {
      if (expectedKey !== await this.account.accountKey(combined) || this.cancelled(epoch, combined)) return undefined
      if (!(await this.following.read(combined)).includes(channel)) throw new AppleNewsNotFollowedError()
      const rows = await this.account.read(channel, limit, combined, expectedKey)
      if (!rows || this.cancelled(epoch, combined)) return undefined
      if (!(await this.following.read(combined)).includes(channel)) throw new AppleNewsNotFollowedError()
      const currentKey = await this.account.accountKey(combined)
      if (this.cancelled(epoch, combined) || expectedKey !== currentKey) return undefined
      return rows.map(row => ({ ...row, ...(row.summary !== undefined
        ? { summary: row.summary.replace('Apple News cached channel · ', 'Apple News cached following channel · ') } : {}) }))
    } catch (error) {
      if (this.cancelled(epoch, combined)) return undefined
      if (error instanceof AppleNewsCacheError || error instanceof AppleNewsNotFollowedError) throw error
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      throw new AppleNewsCacheError(code === 'EACCES' || code === 'EPERM' ? 'permission-required'
        : code === 'ENOENT' ? 'missing' : 'failed', { cause: error })
    }
  }
  private cancelled(epoch: AbortSignal, signal: AbortSignal): boolean { return epoch.aborted || signal.aborted || this.disposed }
  private cancelReads(): void { this.epoch.abort(); this.epoch = new AbortController() }
}
