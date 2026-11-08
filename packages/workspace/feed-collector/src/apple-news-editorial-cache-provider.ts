/** Explicit local consent for native cached editorial Top Stories and configured Trending lists; no active-region claim. */
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@moonweaveai/dsh-brand'
import { credentialKey } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { AppleNewsCacheConsent, type AppleNewsCacheAuthority } from './apple-news-cache-consent.ts'
import { AppleNewsCacheError, type AppleNewsCacheAccountKey, type AppleNewsCacheFailureConnection,
  type AppleNewsEditorialCacheConnection } from './apple-news-cache-types.ts'
import type { AppleNewsArticleId, AppleNewsNativeCredentialStore, AppleNewsNativeLimits } from './apple-news-native-provider.ts'
import { appleNewsShareMetadata } from './apple-news-share-metadata.ts'
import { boundedFetch } from './bounded-fetch.ts'
import type { ParsedFeedItem } from './types.ts'

/** Native editorial arrays selected from a uniquely identifiable cached configuration, without inferring current storefront. */
export type AppleNewsEditorialCacheView = 'top-stories' | 'trending'

/** One exact native record-reference snapshot, with local cache time distinct from article publication. */
export interface AppleNewsEditorialSnapshot {
  readonly configID: string
  readonly listID?: string
  readonly articleIDs: readonly AppleNewsArticleId[]
  /** Oldest contributing native file mtime, distinct from article publication or a network refresh promise. */
  readonly cacheModifiedAt: string
}

/** Fixed-container native operations; neither caller-selected files nor cloud-account credentials are accepted. */
export interface AppleNewsEditorialCacheSystem extends AppleNewsCacheAuthority {
  /** @param view - Explicit editor-curated Top Stories or configured Trending native array.
   * @param limit - Configured maximum output items.
   * @param signal - Bounded snapshot/decode cancellation.
   * @returns Ordered IDs and local cache timestamp; ambiguous cached configurations reject.
   */
  read(this: void, view: AppleNewsEditorialCacheView, limit: number, signal: AbortSignal): Promise<AppleNewsEditorialSnapshot>
}

/** Independent editorial-purpose consent consumed by normal Host refresh, retention and read operations. */
export interface AppleNewsEditorialCacheProvider {
  /** @returns Whether this OS provides the bundled native data codec. */
  available(): boolean
  /** @returns Current durable consent and local store/permission state. */
  connection(): Promise<AppleNewsEditorialCacheConnection>
  /** @param signal - Explicit owner connection cancellation.
   * @returns State after validating the independent editorial-cache grant; storage uncertainty rejects.
   */
  connect(signal: AbortSignal): Promise<AppleNewsEditorialCacheConnection>
  /** @returns Whether only editorial-cache consent was durably revoked. */
  disconnect(): Promise<boolean>
  /** Cancel work while preserving restart consent. */
  dispose(): void
  /** @param signal - Ownership-check cancellation.
   * @returns Independent persisted revision, or null after revocation/store replacement.
   */
  accountKey(signal: AbortSignal): Promise<AppleNewsCacheAccountKey | null>
  /** @param view - Explicit cached editorial view.
   * @param limit - Configured item maximum.
   * @param signal - Collection cancellation.
   * @param expectedKey - Revision captured by the collection owner.
   * @returns Complete summary metadata preserving native order, or undefined after revocation; no partial results publish.
   */
  read(view: AppleNewsEditorialCacheView, limit: number, signal: AbortSignal, expectedKey: string): Promise<ParsedFeedItem[] | undefined>
}

const article = z.string().regex(/^A[A-Za-z0-9_-]{22}$/)
const base = z.object({ identifier: z.string().min(1), record_type: z.number().int(), deleted_from_cloud: z.boolean().optional() })
const configRecord = z.object({ key: z.string().min(1), record: z.object({ base,
  todayFeedTopStoriesArticleIDs: z.array(article).optional(), trendingArticleListID: z.string().min(1).optional() }) })
const listRecord = z.object({ key: z.string().min(1), record: z.object({ base, article_IDs: z.array(article).optional() }) })
const records = z.object({ configs: z.array(configRecord), lists: z.array(listRecord) })
const configFilename = 'for-you-config-record-source'
const listFilename = 'article-list-record-source'
const cacheParts = ['Library', 'Containers', 'com.apple.news', 'Data', 'Library', 'Caches']
// Same fixed-container depth fence as native channel cache discovery; links are never followed.
const maximumDiscoveryDepth = 8

/** Verify current protobuf record discriminants, cache keys, references and array order.
 * @param value - Untrusted output from the bundled native record decoder.
 * @param view - Explicit cached editorial array.
 * @param limit - Validated maximum items.
 * @param cacheModifiedAt - Stable local cache file timestamp, never article publication time.
 * @returns Exact native IDs; multiple eligible cached configurations reject rather than imply an active region.
 */
export function parseAppleNewsEditorialRecords(value: unknown, view: AppleNewsEditorialCacheView,
  limit: number, cacheModifiedAt: string): AppleNewsEditorialSnapshot {
  const parsed = records.safeParse(value)
  if (!parsed.success) throw new AppleNewsCacheError('invalid-store')
  const configKeys = new Set<string>(); const listKeys = new Set<string>()
  for (const entry of parsed.data.configs) {
    if (entry.key !== entry.record.base.identifier || entry.record.base.record_type !== 7 || configKeys.has(entry.key)) {
      throw new AppleNewsCacheError('invalid-store')
    }
    configKeys.add(entry.key)
  }
  for (const entry of parsed.data.lists) {
    if (entry.key !== entry.record.base.identifier || entry.record.base.record_type !== 4 || listKeys.has(entry.key)) {
      throw new AppleNewsCacheError('invalid-store')
    }
    listKeys.add(entry.key)
  }
  const eligible = parsed.data.configs.filter(entry => !entry.record.base.deleted_from_cloud
    && (entry.record.todayFeedTopStoriesArticleIDs?.length || entry.record.trendingArticleListID))
  if (eligible.length > 1) throw new AppleNewsCacheError('ambiguous-cache')
  const config = eligible[0]
  if (!config) throw new AppleNewsCacheError('empty')
  const listID = view === 'trending' ? config.record.trendingArticleListID : undefined
  const list = listID ? parsed.data.lists.find(entry => entry.key === listID && !entry.record.base.deleted_from_cloud) : undefined
  const ids = view === 'top-stories' ? config.record.todayFeedTopStoriesArticleIDs : list?.record.article_IDs
  if (!ids?.length) throw new AppleNewsCacheError('empty')
  if (new Set(ids).size !== ids.length) throw new AppleNewsCacheError('invalid-store')
  return { configID: config.key, ...(listID ? { listID } : {}),
    articleIDs: ids.slice(0, limit).map(id => brandString<AppleNewsArticleId>(id)), cacheModifiedAt }
}

// FCRecordSource prewarming uses KVS format7; FCFaultableRecord type5 serializes the exact protobuf record into field7.
const decoder = `ObjC.import('Foundation');ObjC.bindFunction('dlopen',['void *',['char *','int']]);
if (!$.dlopen('/System/Library/PrivateFrameworks/NewsTransport.framework/NewsTransport',2)) throw Error('decoder unavailable');
const input=JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile,$.NSUTF8StringEncoding)));
function read(encoded,version,klass){if(encoded===null)return [];const bytes=$.NSData.alloc.initWithBase64EncodedStringOptions(encoded,0);
const store=$.NSClassFromString('NTPBKeyValueStore').alloc.initWithData(bytes);
if(!store||Number(store.version)!==7||Number(store.clientVersion)!==version)throw Error('unsupported native record store');
const result=[];for(let i=0;i<Number(store.keyValuePairsCount);i++){const pair=store.keyValuePairsAtIndex(i);
if(Number(pair.valueType)!==5)continue;if(!pair.hasRecordData)throw Error('missing record data');
const record=$.NSClassFromString(klass).alloc.initWithData(pair.recordData);if(!record)throw Error('invalid record');
result.push({key:ObjC.unwrap(pair.key),record:ObjC.deepUnwrap(record.dictionaryRepresentation)});}return result;}
JSON.stringify({configs:read(input.config,5,'NTPBForYouConfigRecord'),lists:read(input.list,7,'NTPBArticleListRecord')});`

/** Decode supplied current record-source bytes with bundled NewsTransport, without loading NewsCore or any account context.
 * @param config - Bounded ForYouConfig KVS snapshot, format7/client5.
 * @param list - Optional same-directory ArticleList snapshot, format7/client7.
 * @param limits - Validated total file/process bounds.
 * @param signal - Native decoder cancellation.
 * @returns Untrusted dictionary JSON for the record/key/reference validator.
 */
export async function decodeAppleNewsEditorialStores(config: Uint8Array, list: Uint8Array | undefined,
  limits: AppleNewsNativeLimits, signal: AbortSignal): Promise<unknown> {
  if (process.platform !== 'darwin') throw new AppleNewsCacheError('unsupported')
  if (config.byteLength + (list?.byteLength ?? 0) > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
  const input = JSON.stringify({ config: Buffer.from(config).toString('base64'), list: list ? Buffer.from(list).toString('base64') : null })
  if (Buffer.byteLength(input) > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
  return new Promise((resolve, reject) => {
    let error: unknown
    let output = ''
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', decoder], {
      cwd: '/', env: { LANG: 'C' }, maxBuffer: limits.maxBytes, encoding: 'utf8', killSignal: 'SIGKILL',
      signal: AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]),
    }, (caught, stdout) => { error = caught; output = stdout })
    child.stdin?.on('error', (caught) => { error = caught }); child.stdin?.end(input)
    child.once('close', () => {
      if (error) { reject(new AppleNewsCacheError('invalid-store', { cause: error })); return }
      try { const parsed: unknown = JSON.parse(output); resolve(parsed) }
      catch (caught) { reject(new AppleNewsCacheError('invalid-store', { cause: caught })) }
    })
  })
}

/** Create bounded discovery and read-only snapshots of exact native record-source files, without opening any user store now.
 * @param limits - Validated native file, directory inventory and process bounds.
 * @returns Current OS-user/container-scoped cache carrier; ambiguity is a visible failure, never current-region inference.
 */
export function createAppleNewsEditorialCacheSystem(limits: AppleNewsNativeLimits): AppleNewsEditorialCacheSystem {
  if (![limits.maxBytes, limits.maxItems, limits.timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Invalid Apple News editorial cache limits')
  }
  const inspect = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    if (process.platform !== 'darwin') throw new AppleNewsCacheError('unsupported')
    const user = userInfo()
    if (user.uid !== process.getuid?.() || user.uid !== process.geteuid?.() || await realpath(user.homedir) !== user.homedir) {
      throw new AppleNewsCacheError('scope-changed')
    }
    const facts = [String(user.uid), user.homedir]
    const directoryIdentity = async (path: string) => {
      const stat = await lstat(path, { bigint: true })
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== BigInt(user.uid) || stat.mode & 0o022n) throw new AppleNewsCacheError('scope-changed')
      return `${path}:${stat.dev}:${stat.ino}`
    }
    let root = user.homedir
    facts.push(await directoryIdentity(root))
    for (const part of cacheParts) { root = join(root, part); facts.push(await directoryIdentity(root)) }
    const candidates: { directory: string; list: boolean }[] = []
    let inventoryBytes = 0
    const walk = async (directory: string, depth: number, ancestors: readonly string[]): Promise<void> => {
      const identity = await directoryIdentity(directory)
      const entries = await opendir(directory)
      let hasConfig = false; let hasList = false
      const children: string[] = []
      for await (const entry of entries) {
        signal.throwIfAborted()
        inventoryBytes += Buffer.byteLength(entry.name) + 1
        if (inventoryBytes > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
        if (entry.name === configFilename || entry.name === listFilename) {
          const stat = await lstat(join(directory, entry.name), { bigint: true })
          if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== BigInt(user.uid)
            || stat.nlink !== 1n || stat.mode & 0o022n) {
            throw new AppleNewsCacheError('scope-changed')
          }
          if (entry.name === configFilename) hasConfig = true
          else hasList = true
        } else if (entry.isDirectory() && depth < maximumDiscoveryDepth) children.push(entry.name)
      }
      if (hasConfig) { candidates.push({ directory, list: hasList }); facts.push(...ancestors, identity, hasList ? listFilename : '') }
      for (const child of children.sort()) await walk(join(directory, child), depth + 1, [...ancestors, identity])
    }
    await walk(root, 0, [])
    if (!candidates.length) throw new AppleNewsCacheError('missing')
    if (candidates.length > 1) throw new AppleNewsCacheError('ambiguous-cache')
    const selected = candidates[0]
    if (!selected) throw new AppleNewsCacheError('missing')
    return { ...selected, uid: user.uid, identity: JSON.stringify(facts) }
  }
  const snapshot = async (signal: AbortSignal, readBytes: boolean) => {
    const before = await inspect(signal)
    let bytes = 0
    const recheck: (() => Promise<void>)[] = []
    const read = async (name: string) => {
      const path = join(before.directory, name)
      const selected = await lstat(path, { bigint: true })
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat({ bigint: true })
        const signature = (value: typeof stat) => [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].map(String).join(':')
        if (!stat.isFile() || selected.isSymbolicLink() || stat.uid !== BigInt(before.uid) || stat.nlink !== 1n
          || stat.mode & 0o022n || signature(stat) !== signature(selected)) throw new AppleNewsCacheError('scope-changed')
        bytes += Number(stat.size)
        if (bytes > limits.maxBytes) throw new AppleNewsCacheError('invalid-store')
        const data = Buffer.alloc(readBytes ? Number(stat.size) : 0); let offset = 0
        while (offset < data.length) {
          signal.throwIfAborted()
          const result = await file.read(data, offset, data.length - offset, offset)
          if (!result.bytesRead) throw new AppleNewsCacheError('scope-changed')
          offset += result.bytesRead
        }
        if (signature(stat) !== signature(await file.stat({ bigint: true }))
          || signature(stat) !== signature(await lstat(path, { bigint: true }))) {
          throw new AppleNewsCacheError('scope-changed')
        }
        recheck.push(async () => {
          if (signature(stat) !== signature(await lstat(path, { bigint: true }))) throw new AppleNewsCacheError('scope-changed')
        })
        return { data, modifiedAt: new Date(Number(stat.mtimeMs)).toISOString() }
      } finally { await file.close() }
    }
    const config = await read(configFilename)
    const list = before.list ? await read(listFilename) : undefined
    for (const check of recheck) await check()
    if (before.identity !== (await inspect(signal)).identity) throw new AppleNewsCacheError('scope-changed')
    signal.throwIfAborted()
    return { config, list, identity: before.identity }
  }
  const read = async (view: AppleNewsEditorialCacheView, limit: number, signal: AbortSignal) => {
    const files = await snapshot(signal, true)
    const decoded = await decodeAppleNewsEditorialStores(files.config.data, files.list?.data, limits, signal)
    return parseAppleNewsEditorialRecords(decoded, view, limit,
      view === 'trending' && files.list ? [files.config.modifiedAt, files.list.modifiedAt].sort()[0] ?? files.config.modifiedAt : files.config.modifiedAt)
  }
  return {
    available: () => process.platform === 'darwin',
    scope: async signal => (await snapshot(signal, false)).identity,
    async validate(signal) {
      const files = await snapshot(signal, true)
      const decoded = await decodeAppleNewsEditorialStores(files.config.data, files.list?.data, limits, signal)
      // Validate the complete cached reference pair without requiring both arrays to be nonempty.
      try { parseAppleNewsEditorialRecords(decoded, 'top-stories', limits.maxItems, files.config.modifiedAt) }
      catch (error) {
        if (!(error instanceof AppleNewsCacheError) || error.code !== 'empty') throw error
        parseAppleNewsEditorialRecords(decoded, 'trending', limits.maxItems, files.config.modifiedAt)
      }
    },
    read,
  }
}

/** Separate persisted editorial-cache purpose, with per-egress authorization and native list order. */
export class AppleNewsEditorialCacheAccount implements AppleNewsEditorialCacheProvider {
  private readonly consent: AppleNewsCacheConsent<AppleNewsCacheFailureConnection>
  /** @param store - Atomic private consent records; other News purpose grants are not read.
   * @param lifetime - Plugin shutdown preserving restart consent.
   * @param limits - Validated native, item and public metadata bounds.
   * @param system - Fixed-container record-source carrier.
   * @param fetcher - Guarded credential-free public share metadata transport.
   */
  constructor(store: AppleNewsNativeCredentialStore, lifetime: AbortSignal, private readonly limits: AppleNewsNativeLimits,
    private readonly system: AppleNewsEditorialCacheSystem, private readonly fetcher: typeof fetch) {
    this.consent = new AppleNewsCacheConsent(store, lifetime, limits, system,
      credentialKey('feed-collector', 'apple-news-native-editorial-cache'), error =>
        error.code === 'permission-required' || error.code === 'missing' || error.code === 'invalid-store'
        || error.code === 'unsupported' || error.code === 'ambiguous-cache' ? error.code : 'failed')
  }
  /** @returns Whether the OS supports the bundled data carrier. */
  available(): boolean { return this.consent.available() }
  /** @returns Current independent consent state; cached configuration ambiguity stays visible. */
  connection(): Promise<AppleNewsEditorialCacheConnection> { return this.consent.connection() }
  /** @param signal - Explicit owner authorization cancellation.
   * @returns Validated purpose connection state; storage failures reject.
   */
  connect(signal: AbortSignal): Promise<AppleNewsEditorialCacheConnection> { return this.consent.connect(signal) }
  /** @returns Whether only editorial-cache consent was durably revoked. */
  disconnect(): Promise<boolean> { return this.consent.disconnect() }
  /** Cancel work without erasing persisted consent. */
  dispose(): void { this.consent.dispose() }
  /** @param signal - Ownership-check cancellation.
   * @returns Current independent revision, or null after revoke/replacement.
   */
  accountKey(signal: AbortSignal): Promise<AppleNewsCacheAccountKey | null> { return this.consent.accountKey(signal) }
  /** Read summary metadata in the selected native cached array order, with local cache timestamp.
   * @param view - Editor Top Stories or cached configuration's Trending list.
   * @param limit - Configured maximum items.
   * @param signal - Collection cancellation.
   * @param expectedKey - Editorial-purpose durable revision.
   * @returns Complete summary rows, or undefined after revocation; publication times and full bodies are not invented.
   */
  read(view: AppleNewsEditorialCacheView, limit: number, signal: AbortSignal, expectedKey: string): Promise<ParsedFeedItem[] | undefined> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.limits.maxItems) throw new AppleNewsCacheError('invalid-store')
    return this.consent.readAuthorized(expectedKey, signal, async (combined, authorize) => {
      const snapshot = await this.system.read(view, limit, combined)
      if (!snapshot.articleIDs.length) throw new AppleNewsCacheError('empty')
      const label = view === 'top-stories' ? 'editorial Top Stories' : 'configured Trending'
      const scope = `Apple News cached ${label} · local cache ${snapshot.cacheModifiedAt} (oldest input file) · cached configuration; active region unverified`
      const result: ParsedFeedItem[] = []
      for (const id of snapshot.articleIDs) {
        if (!await authorize()) return []
        combined.throwIfAborted()
        const response = await boundedFetch(`https://apple.news/${id}`, undefined, combined, this.limits.maxBytes, this.fetcher)
        result.push(appleNewsShareMetadata(await response.text(), id, scope))
      }
      return result
    })
  }
}
