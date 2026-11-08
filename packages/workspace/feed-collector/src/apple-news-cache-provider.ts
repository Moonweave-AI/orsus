/** Read-only, explicitly authorized macOS News channel-cache collection; no Apple cloud account identity is inferred. */
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, mkdtemp, open, opendir, realpath, rm, writeFile } from 'node:fs/promises'
import { userInfo, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { brandString, type Branded } from '@moonweaveai/dsh-brand'
import { credentialKey } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { boundedFetch } from './bounded-fetch.ts'
import type { AppleNewsNativeConnection } from './apple-news-local-types.ts'
import type { AppleNewsArticleId, AppleNewsNativeCredentialStore, AppleNewsNativeLimits }
  from './apple-news-native-provider.ts'
import type { ParsedFeedItem } from './types.ts'
import { AppleNewsCacheConsent } from './apple-news-cache-consent.ts'
import { AppleNewsCacheError, type AppleNewsCacheAccountKey } from './apple-news-cache-types.ts'
import { appleNewsShareMetadata } from './apple-news-share-metadata.ts'
export { AppleNewsCacheError, type AppleNewsCacheAccountKey } from './apple-news-cache-types.ts'

/** A native channel identifier; publisher names and public website URLs do not identify this feed. */
export type AppleNewsChannelId = Branded<'AppleNewsChannelId'>

/** An observed native feed item, with native order rather than an invented publication time. */
export interface AppleNewsCachedItem {
  readonly articleID: AppleNewsArticleId
  readonly feedID: AppleNewsChannelId
  readonly sourceChannelID: AppleNewsChannelId
  readonly order: string
}

/** Fixed-container native operations; callers cannot select an arbitrary local file. */
export interface AppleNewsCacheSystem {
  /** @returns Whether the bundled carrier supports this operating system. */
  available(this: void): boolean
  /** @param signal - Native metadata cancellation.
   * @returns OS user, container and discovered database identities, excluding changing contents.
   */
  scope(this: void, signal: AbortSignal): Promise<string>
  /** Validate copied databases and the bundled decoder before committing a grant.
   * @param signal - Native validation cancellation.
   */
  validate(this: void, signal: AbortSignal): Promise<void>
  /** @param channelID - Explicit native channel ID.
   * @param limit - Configured item bound.
   * @param signal - Read cancellation.
   * @returns Ordered items from that exact native feed, excluding other publishers.
   */
  read(this: void, channelID: AppleNewsChannelId, limit: number, signal: AbortSignal): Promise<readonly AppleNewsCachedItem[]>
}

/** Local cached-channel provider consumed by the normal Host collection lifecycle. */
export interface AppleNewsCachedChannelProvider {
  /** @returns Whether the bundled native carrier is available. */
  available(): boolean
  /** @returns Durable grant status after current OS ownership and permission checks. */
  connection(): Promise<AppleNewsNativeConnection>
  /** @param signal - Explicit owner connection request cancellation.
   * @returns Native connection state after validating the separate cache grant.
   */
  connect(signal: AbortSignal): Promise<AppleNewsNativeConnection>
  /** @returns Whether the cache grant was durably revoked; storage failures reject. */
  disconnect(): Promise<boolean>
  /** Cancel native work while preserving restart consent. */
  dispose(): void
  /** @param signal - Ownership-check cancellation.
   * @returns Durable cache-grant revision, or null after revocation or OS/store replacement.
   */
  accountKey(signal: AbortSignal): Promise<AppleNewsCacheAccountKey | null>
  /** @param channelID - Exact native T-prefixed channel ID selected by the owner.
   * @param limit - Configured maximum items.
   * @param signal - Collection cancellation.
   * @param expectedKey - Granted revision captured by the collection owner.
   * @returns Nonempty cached-channel metadata, or undefined after grant/scope changes.
   */
  read(channelID: string, limit: number, signal: AbortSignal, expectedKey: string): Promise<ParsedFeedItem[] | undefined>
}

const credential = credentialKey('feed-collector', 'apple-news-native-channel-cache')
const channelPattern = /^T[A-Za-z0-9_-]{22}$/
const articlePattern = /^A[A-Za-z0-9_-]{22}$/
const nativeItem = z.object({ article_ID: z.string().regex(articlePattern), feed_ID: z.string(),
  source_channel_ID: z.string().regex(channelPattern),
  order: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]), is_from_blocked_storefront: z.boolean().optional() })
const cacheRoot = ['Library', 'Containers', 'com.apple.news', 'Data', 'Library', 'Caches']
// Discovery stays inside News's own cache tree and never follows links into another user's files.
const maximumDiscoveryDepth = 8
const schema = {
  metadata: [['last_feed_lookup_id', 'INTEGER'], ['last_feed_item_id', 'INTEGER']],
  feed: [['feed_id', 'STRING'], ['lookup_id', 'INTEGER'], ['refreshed_from_order', 'INTEGER'], ['refreshed_to_order', 'INTEGER'], ['fetched_ranges', 'BLOB']],
  feed_item_lookup: [['feed_lookup_id', 'INTEGER'], ['feed_item_order', 'INTEGER'], ['feature', 'INTEGER']],
  feed_item: [['id', 'INTEGER'], ['encoded', 'BLOB']],
}

/** Validate selected native channel input without accepting article IDs or publisher-name substitutions.
 * @param input - Owner selection from the connection form.
 * @returns Native channel ID, or undefined for an unsupported selection.
 */
export function appleNewsChannelId(input: string): AppleNewsChannelId | undefined {
  if (channelPattern.test(input)) return brandString<AppleNewsChannelId>(input)
  try {
    const url = new URL(input)
    return url.origin === 'https://apple.news' && !url.username && !url.password && !url.search && !url.hash && channelPattern.test(url.pathname.slice(1))
      ? brandString<AppleNewsChannelId>(url.pathname.slice(1)) : undefined
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return undefined
  }
}

/** Decode the bundled NewsTransport dictionary fields and fence each article to its selected native channel.
 * @param values - Untrusted JSON output from macOS's bundled protobuf decoder.
 * @param channelID - Exact selected channel.
 * @param orders - SQLite producer order for each encoded row, in descending order.
 * @returns Same-channel native entries; a mismatch rejects the complete read.
 */
export function parseAppleNewsCachedItems(values: unknown, channelID: AppleNewsChannelId,
  orders: readonly string[]): readonly AppleNewsCachedItem[] {
  if (!Array.isArray(values) || values.length !== orders.length) throw new AppleNewsCacheError('invalid-store')
  const seen = new Set<string>()
  return values.map((value, index) => {
    const parsed = nativeItem.safeParse(value)
    if (!parsed.success) throw new AppleNewsCacheError('invalid-store')
    const item = parsed.data
    if (item.feed_ID !== channelID || item.source_channel_ID !== channelID || String(item.order) !== orders[index]
      || item.is_from_blocked_storefront === true || seen.has(item.article_ID)) throw new AppleNewsCacheError('invalid-store')
    seen.add(item.article_ID)
    return { articleID: brandString<AppleNewsArticleId>(item.article_ID), feedID: channelID,
      sourceChannelID: channelID, order: String(item.order) }
  })
}

function validateSchema(db: DatabaseSync): void {
  db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;')
  for (const [table, columns] of Object.entries(schema)) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all()
    const primary = table === 'feed' ? 'feed_id' : table === 'feed_item' ? 'id' : undefined
    if (info.some(row => row.pk !== (row.name === primary ? 1 : 0))
      || JSON.stringify(info.map(row => [row.name, row.type])) !== JSON.stringify(columns)) throw new AppleNewsCacheError('invalid-store')
    const kind = db.prepare('SELECT type FROM sqlite_master WHERE name = ?').get(table)
    if (kind?.type !== 'table') throw new AppleNewsCacheError('invalid-store')
  }
  const index = db.prepare('PRAGMA index_list(feed_item_lookup)').all().find(row => row.name === 'index_feed_item_lookup')
  const columns = db.prepare('PRAGMA index_info(index_feed_item_lookup)').all().map(row => row.name)
  if (index?.unique !== 1 || JSON.stringify(columns) !== JSON.stringify(['feed_lookup_id', 'feed_item_order', 'feature'])) {
    throw new AppleNewsCacheError('invalid-store')
  }
}

const decoderScript = `ObjC.import('Foundation');ObjC.bindFunction('dlopen',['void *',['char *','int']]);
if (!$.dlopen('/System/Library/PrivateFrameworks/NewsTransport.framework/NewsTransport',2)) throw Error('decoder unavailable');
const klass=$.NSClassFromString('NTPBFeedItem');if (!klass) throw Error('decoder unavailable');
const input=JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile,$.NSUTF8StringEncoding)));
JSON.stringify(input.map(value=>{const data=$.NSData.alloc.initWithBase64EncodedStringOptions(value,0);const item=klass.alloc.initWithData(data);
const dictionary=item.dictionaryRepresentation;const fields=ObjC.deepUnwrap(dictionary);
if (fields && Object.prototype.hasOwnProperty.call(fields,'order')) fields.order=ObjC.unwrap(dictionary.objectForKey('order').stringValue);return fields;}));`

/** Decode only supplied feed-item blobs with the OS-bundled, data-only NewsTransport protobuf codec.
 * @param blobs - Bounded native encoded rows; no News context or account service is created.
 * @param limits - Owner-configured process input/output and lifetime bounds.
 * @param signal - Process cancellation.
 * @returns Dictionary JSON; callers verify feed/channel/order identity before publishing.
 */
export async function decodeAppleNewsCacheBlobs(blobs: readonly Uint8Array[], limits: AppleNewsNativeLimits,
  signal: AbortSignal): Promise<unknown> {
  if (process.platform !== 'darwin') throw new AppleNewsCacheError('unsupported')
  const input = JSON.stringify(blobs.map(bytes => Buffer.from(bytes).toString('base64')))
  if (Buffer.byteLength(input) > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
  return new Promise((resolve, reject) => {
    let error: unknown
    let output = ''
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', decoderScript], {
      cwd: '/', env: { LANG: 'C' }, maxBuffer: limits.maxBytes, encoding: 'utf8',
      signal: AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]), killSignal: 'SIGKILL',
    }, (caught, stdout) => { error = caught; output = stdout })
    child.stdin?.on('error', (caught) => { error = caught })
    child.stdin?.end(input)
    child.once('close', () => {
      if (error) { reject(new AppleNewsCacheError('invalid-store', { cause: error })); return }
      try {
        const parsed: unknown = JSON.parse(output)
        if (!Array.isArray(parsed) || parsed.length !== blobs.length || parsed.some(value => value === null || typeof value !== 'object' || Array.isArray(value))) {
          throw new AppleNewsCacheError('invalid-store')
        }
        resolve(parsed)
      }
      catch (caught) { reject(new AppleNewsCacheError('invalid-store', { cause: caught })) }
    })
  })
}

/** Create the read-only fixed-container carrier without touching any user's News files.
 * @param limits - Validated bounds for discovery, copied database bytes, selected rows and native process lifetime.
 * @returns Native operations that copy only stable OS-owned databases/WALs and open SQLite exclusively on temporary copies.
 */
export function createAppleNewsCacheSystem(limits: AppleNewsNativeLimits): AppleNewsCacheSystem {
  if (![limits.maxBytes, limits.maxItems, limits.timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid Apple News cache limits')
  const inspect = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    if (process.platform !== 'darwin') throw new AppleNewsCacheError('unsupported')
    const user = userInfo()
    if (user.uid !== process.getuid?.() || user.uid !== process.geteuid?.() || await realpath(user.homedir) !== user.homedir) throw new AppleNewsCacheError('scope-changed')
    const identities: string[] = [String(user.uid), user.homedir]
    const checkDirectory = async (path: string) => {
      const stat = await lstat(path, { bigint: true })
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== BigInt(user.uid) || stat.mode & 0o022n) throw new AppleNewsCacheError('scope-changed')
      return stat
    }
    let root = user.homedir
    let stat = await checkDirectory(root)
    identities.push(`${stat.dev}:${stat.ino}`)
    for (const part of cacheRoot) {
      root = join(root, part); stat = await checkDirectory(root)
      identities.push(`${stat.dev}:${stat.ino}`)
    }
    const paths: string[] = []
    let nameBytes = 0
    const walk = async (directory: string, depth: number, ancestors: readonly string[]): Promise<void> => {
      signal.throwIfAborted()
      const directoryStat = await checkDirectory(directory)
      const parents = [...ancestors, JSON.stringify([directory, String(directoryStat.dev), String(directoryStat.ino)])]
      const stream = await opendir(directory)
      for await (const entry of stream) {
        signal.throwIfAborted()
        nameBytes += Buffer.byteLength(entry.name)
        if (nameBytes > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
        const path = join(directory, entry.name)
        if (entry.isSymbolicLink()) {
          if (entry.name === 'feeddatabase') throw new AppleNewsCacheError('scope-changed')
          continue
        }
        if (entry.isDirectory() && depth < maximumDiscoveryDepth) await walk(path, depth + 1, parents)
        else if (entry.name === 'feeddatabase' && entry.isFile()) {
          const file = await lstat(path, { bigint: true })
          if (file.uid !== BigInt(user.uid) || file.mode & 0o022n || file.nlink !== 1n || file.size > BigInt(limits.maxBytes)) throw new AppleNewsCacheError('scope-changed')
          const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
          try {
            const opened = await handle.stat({ bigint: true })
            if (opened.dev !== file.dev || opened.ino !== file.ino) throw new AppleNewsCacheError('scope-changed')
          } finally { await handle.close() }
          paths.push(path)
          identities.push(...parents, JSON.stringify([path, String(file.dev), String(file.ino)]))
        }
      }
    }
    await walk(root, 0, [])
    if (!paths.length) throw new AppleNewsCacheError('missing')
    return { uid: user.uid, paths: paths.sort(), identity: JSON.stringify([...new Set(identities)].sort()) }
  }
  const withSnapshots = async <T>(signal: AbortSignal, read: (db: DatabaseSync) => T): Promise<T[]> => {
    const original = await inspect(signal)
    const temporary = await mkdtemp(join(tmpdir(), 'cantilune-apple-news-cache-'))
    let totalBytes = 0
    try {
      const results: T[] = []
      for (const [index, path] of original.paths.entries()) {
        const destination = join(temporary, `feed-${index}`)
        const originals: { path: string; signature: string }[] = []
        let absentWal = false
        for (const suffix of ['', '-wal']) {
          signal.throwIfAborted()
          let handle
          try { handle = await open(path + suffix, constants.O_RDONLY | constants.O_NOFOLLOW) }
          catch (error) {
            if (suffix && error instanceof Error && 'code' in error && error.code === 'ENOENT') { absentWal = true; continue }
            throw error
          }
          try {
            const before = await handle.stat({ bigint: true })
            if (!before.isFile() || before.uid !== BigInt(original.uid) || before.nlink !== 1n || before.mode & 0o022n) throw new AppleNewsCacheError('scope-changed')
            totalBytes += Number(before.size)
            if (!Number.isSafeInteger(totalBytes) || totalBytes > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
            const bytes = Buffer.alloc(Number(before.size))
            let offset = 0
            while (offset < bytes.length) {
              signal.throwIfAborted()
              const chunk = await handle.read(bytes, offset, bytes.length - offset, offset)
              if (!chunk.bytesRead) throw new AppleNewsCacheError('scope-changed')
              offset += chunk.bytesRead
            }
            const signature = JSON.stringify([before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs].map(String))
            const after = await handle.stat({ bigint: true })
            if (JSON.stringify([after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].map(String)) !== signature) throw new AppleNewsCacheError('scope-changed')
            originals.push({ path: path + suffix, signature })
            await writeFile(destination + suffix, bytes, { mode: 0o600, flag: 'wx' })
          } finally { await handle.close() }
        }
        for (const file of originals) {
          const current = await lstat(file.path, { bigint: true })
          if (current.isSymbolicLink() || JSON.stringify([current.dev, current.ino, current.size, current.mtimeNs, current.ctimeNs].map(String)) !== file.signature) throw new AppleNewsCacheError('scope-changed')
        }
        if (absentWal) {
          try {
            await lstat(path + '-wal')
          } catch (error) {
            if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
            absentWal = false
          }
          if (absentWal) throw new AppleNewsCacheError('scope-changed')
        }
        // SQLite may create/recover WAL bookkeeping only in this private temporary directory.
        const db = new DatabaseSync(destination)
        try { validateSchema(db); results.push(read(db)) }
        finally { db.close() }
      }
      if ((await inspect(signal)).identity !== original.identity) throw new AppleNewsCacheError('scope-changed')
      return results
    } finally { await rm(temporary, { recursive: true, force: true }) }
  }
  return {
    available: () => process.platform === 'darwin',
    scope: async signal => (await inspect(signal)).identity,
    async validate(signal) {
      await withSnapshots(signal, () => undefined)
      const output = await decodeAppleNewsCacheBlobs([], limits, signal)
      if (!Array.isArray(output) || output.length) throw new AppleNewsCacheError('invalid-store')
    },
    async read(channelID, limit, signal) {
      const rows = await withSnapshots(signal, (db) => {
        // News 12.1 FCFDBConnection selects and inserts id = lookup_id | (feed_item_order << 20).
        const feed = db.prepare('SELECT lookup_id FROM feed WHERE feed_id = ?').get(channelID)
        if (feed && (typeof feed.lookup_id !== 'number' || !Number.isSafeInteger(feed.lookup_id)
          || feed.lookup_id < 0 || feed.lookup_id >= 2 ** 20)) throw new AppleNewsCacheError('invalid-store')
        const statement = db.prepare(`SELECT CAST(l.feed_item_order AS TEXT) AS item_order, i.encoded FROM feed f
          JOIN feed_item_lookup l ON l.feed_lookup_id = f.lookup_id
          LEFT JOIN feed_item i ON i.id = (l.feed_lookup_id | (l.feed_item_order << 20))
          WHERE f.feed_id = ? AND l.feature = 0 ORDER BY l.feed_item_order DESC LIMIT ?`)
        return statement.all(channelID, limit)
      })
      const nonempty = rows.filter(values => values.length > 0)
      if (nonempty.length > 1) throw new AppleNewsCacheError('invalid-store')
      const selected = nonempty[0] ?? []
      const orders: string[] = []
      const blobs: Uint8Array[] = []
      for (const row of selected) {
        if (typeof row.item_order !== 'string' || !/^\d+$/.test(row.item_order) || !(row.encoded instanceof Uint8Array)) throw new AppleNewsCacheError('invalid-store')
        orders.push(row.item_order); blobs.push(row.encoded)
      }
      return parseAppleNewsCachedItems(await decodeAppleNewsCacheBlobs(blobs, limits, signal), channelID, orders)
    },
  }
}

/** Durable, revocable channel-cache consent, independently of Saved Stories and other cache purposes. */
export class AppleNewsCachedChannelAccount implements AppleNewsCachedChannelProvider {
  private readonly consent: AppleNewsCacheConsent<Exclude<AppleNewsNativeConnection, 'connected' | 'disconnected'>>
  /** @param store - Atomic private purpose-specific grant records.
   * @param lifetime - Plugin shutdown; persisted consent survives restart.
   * @param limits - Validated native and metadata bounds.
   * @param system - Fixed-container channel carrier.
   * @param fetcher - Guarded credential-free public metadata transport.
   */
  constructor(store: AppleNewsNativeCredentialStore, lifetime: AbortSignal,
    private readonly limits: AppleNewsNativeLimits, private readonly system: AppleNewsCacheSystem, private readonly fetcher: typeof fetch) {
    this.consent = new AppleNewsCacheConsent(store, lifetime, limits, system, credential, error =>
      error.code === 'permission-required' || error.code === 'missing' || error.code === 'invalid-store' || error.code === 'unsupported' ? error.code : 'failed')
  }
  /** @returns Whether the native carrier supports this OS. */
  available(): boolean { return this.consent.available() }
  /** @returns Authoritative durable channel-cache connection status. */
  connection(): Promise<AppleNewsNativeConnection> { return this.consent.connection() }
  /** @param signal - Explicit owner authorization cancellation.
   * @returns Connection state; storage uncertainty rejects without replacing the old grant.
   */
  connect(signal: AbortSignal): Promise<AppleNewsNativeConnection> { return this.consent.connect(signal) }
  /** @returns Whether channel-cache consent was durably revoked. */
  disconnect(): Promise<boolean> { return this.consent.disconnect() }
  /** Cancel work on shutdown while preserving persisted consent. */
  dispose(): void { this.consent.dispose() }
  /** @param signal - Ownership-check cancellation.
   * @returns Current purpose-specific durable revision, or null after revocation/replacement.
   */
  accountKey(signal: AbortSignal): Promise<AppleNewsCacheAccountKey | null> { return this.consent.accountKey(signal) }
  /** Read the exact selected native channel under its own revocable consent.
   * @param channelID - Native T-ID or exact channel share URL.
   * @param limit - Configured item maximum.
   * @param signal - Collection cancellation.
   * @param expectedKey - Durable channel-cache revision.
   * @returns Complete summary metadata, or undefined after revocation; partial results never publish.
   */
  read(channelID: string, limit: number, signal: AbortSignal, expectedKey: string): Promise<ParsedFeedItem[] | undefined> {
    const channel = appleNewsChannelId(channelID)
    if (!channel || !Number.isSafeInteger(limit) || limit < 1 || limit > this.limits.maxItems) throw new AppleNewsCacheError('invalid-store')
    return this.consent.readAuthorized(expectedKey, signal, async (combined, authorize) => {
      const entries = await this.system.read(channel, limit, combined)
      if (!entries.length) throw new AppleNewsCacheError('empty')
      const result: ParsedFeedItem[] = []
      for (const entry of entries) {
        combined.throwIfAborted()
        if (!await authorize()) return []
        combined.throwIfAborted()
        const response = await boundedFetch(`https://apple.news/${entry.articleID}`, undefined, combined, this.limits.maxBytes, this.fetcher)
        result.push(appleNewsShareMetadata(await response.text(), entry.articleID, `Apple News cached channel · ${entry.sourceChannelID}`))
      }
      return result
    })
  }
}
