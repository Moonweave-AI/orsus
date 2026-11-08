/** Read-only macOS News Saved Stories; local OS ownership does not identify an Apple Account. */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { SyntaxValidator } from 'fast-xml-validator'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { brandString, type Branded } from '@moonweaveai/dsh-brand'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { boundedFetch } from './bounded-fetch.ts'
import type { AppleNewsNativeConnection } from './apple-news-local-types.ts'
import type { ParsedFeedItem } from './types.ts'
export type { AppleNewsNativeConnection } from './apple-news-local-types.ts'

/** A connection grant for one local OS user and its native News store directory. */
export type AppleNewsLocalAccountKey = Branded<'AppleNewsLocalAccountKey'>

/** An Apple News article identifier from the native saved dictionary. */
export type AppleNewsArticleId = Branded<'AppleNewsArticleId'>

/** Resource limits supplied by the owning plugin's validated configuration. */
export interface AppleNewsNativeLimits {
  readonly maxBytes: number
  readonly maxItems: number
  readonly timeoutMs: number
}

/** A saved ID and its native save time, never an article publication time. */
export interface AppleNewsSavedEntry {
  readonly id: AppleNewsArticleId
  readonly savedAt: string
}

/** Native operations implemented by the local macOS carrier; no selected file path crosses this interface. */
export interface AppleNewsNativeSystem {
  /** Report native carrier availability without reading News files.
   * @returns Whether the carrier runs on macOS.
   */
  available(this: void): boolean
  /** Resolve OS-user/store-directory identity after checking owner, path safety and file read permission.
   * @param signal - Cancellation for the OS metadata checks.
   * @returns Local ownership facts used only to derive the private grant scope.
   */
  scope(this: void, signal: AbortSignal): Promise<string>
  /** Read the fixed OS user's native store with bounded, read-only file access.
   * @param signal - Cancellation for the bounded native file read.
   * @returns Native file bytes; ownership/permission changes reject without returning partial data.
   */
  read(this: void, signal: AbortSignal): Promise<Uint8Array>
  /** Convert only the supplied binary plist through macOS's native decoder.
   * @param bytes - Bounded second plist extracted from the native saved file.
   * @param signal - Decoder deadline and cancellation.
   * @returns Native XML output after the subprocess exits; malformed or oversized output rejects.
   */
  decodePlist(this: void, bytes: Uint8Array, signal: AbortSignal): Promise<string>
}

/** Atomic credential record operations used to persist only local authorization, never Apple credentials. */
export type AppleNewsNativeCredentialStore = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>

/** Owner-authorized access to the local OS user's Saved Stories, independently of browser cookies. */
export interface AppleNewsNativeFeedProvider {
  /** Inspect native carrier availability without requesting access.
   * @returns Whether the local native carrier exists.
   */
  available(): boolean
  /** Resolve the durable local connection and its current permission state.
   * @returns Current connection state, including a required macOS permission.
   */
  connection(): Promise<AppleNewsNativeConnection>
  /**
   * @param signal - Owner connection request cancellation.
   * @returns Connection state after validating the native file, without downloading article metadata.
   */
  connect(signal: AbortSignal): Promise<AppleNewsNativeConnection>
  /** Revoke the local connection and abort outstanding reads; retained snapshots must hide its old key.
   * @returns Whether the durable grant is absent after the atomic write; storage failures reject.
   */
  disconnect(): Promise<boolean>
  /** Cancel native work on plugin shutdown without erasing the persisted connection. */
  dispose(): void
  /**
   * @param signal - Scope-check cancellation.
   * @returns Current explicitly granted OS-user/store key, or null after revocation or a scope change.
   */
  accountKey(signal: AbortSignal): Promise<AppleNewsLocalAccountKey | null>
  /**
   * @param limit - Maximum newest-saved stories, within the configured limit.
   * @param signal - Collection cancellation.
   * @param accountKey - Expected grant captured by the owner authorization check.
   * @returns Nonempty saved article metadata, or undefined after revocation/scope change.
   * @throws AppleNewsNativeError for empty, denied, unsupported, malformed, or unavailable data; no partial rows publish.
   */
  read(limit: number, signal: AbortSignal, accountKey: string): Promise<ParsedFeedItem[] | undefined>
}

/** A native read failed without publishing a partial saved collection. */
export class AppleNewsNativeError extends Error {
  constructor(readonly code: Exclude<AppleNewsNativeConnection, 'connected' | 'disconnected'> | 'empty' | 'scope-changed' | 'storage' | 'busy',
    options?: ErrorOptions) {
    super(`Apple News saved stories: ${code}`, options)
    this.name = 'AppleNewsNativeError'
  }
}

const storeParts = ['Library', 'Containers', 'com.apple.news', 'Data', 'Library', 'Application Support',
  'com.apple.news', 'com.apple.news.public-com.apple.news.private-production']
const marker = Buffer.from('bplist00')
const appleArticleId = /^A[A-Za-z0-9_-]{22}$/
const nativeCredential = credentialKey('feed-collector', 'apple-news-native-saved')
const grantSchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[a-f0-9]{64}$/),
  scope: z.string().regex(/^[a-f0-9]{64}$/).optional() })
type SavedGrant = z.infer<typeof grantSchema>

function savedGrant(record: CredentialRecord | undefined): SavedGrant | undefined {
  if (!record) return undefined
  const parsed = record.kind === 'grant' && grantSchema.safeParse(record.payload)
  if (!parsed || !parsed.success) throw new AppleNewsNativeError('storage')
  return parsed.data
}

function digest(value: string): string { return createHash('sha256').update(value).digest('hex') }

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function plistText(value: unknown, tag: string): string | undefined {
  const rows = record(value)?.[tag]
  const text = Array.isArray(rows) && rows.length === 1 && record(rows[0])?.['#text']
  return typeof text === 'string' ? text : undefined
}

function plistDictionary(value: unknown): Map<string, unknown> {
  const rows = record(value)?.dict
  if (!Array.isArray(rows) || rows.length % 2) throw new AppleNewsNativeError('invalid-store')
  const result = new Map<string, unknown>()
  for (let index = 0; index < rows.length; index += 2) {
    const key = plistText(rows[index], 'key')
    if (!key || result.has(key)) throw new AppleNewsNativeError('invalid-store')
    result.set(key, rows[index + 1])
  }
  return result
}

/** Decode the observed Saved Stories dictionary; unrelated plists and history schemas reject.
 * @param xml - Native plutil XML for the second embedded bplist.
 * @returns Saved IDs in newest-save-first order; an explicit empty dictionary returns no entries.
 */
export function parseAppleNewsSavedPlist(xml: string): readonly AppleNewsSavedEntry[] {
  const body = xml.replace('<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">', '')
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw new AppleNewsNativeError('invalid-store')
  try { SyntaxValidator.validate(body) }
  catch (error) { throw new AppleNewsNativeError('invalid-store', { cause: error }) }
  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: true, parseTagValue: false, processEntities: false })
  const parsed: unknown = parser.parse(body)
  if (!Array.isArray(parsed) || parsed.some((value) => {
    const node = record(value)
    return !node || Object.keys(node).length !== 1 || !Object.hasOwn(node, 'plist') && !Object.hasOwn(node, '?xml')
  })) throw new AppleNewsNativeError('invalid-store')
  const roots = parsed.filter(value => record(value)?.plist !== undefined)
  const content = roots.length === 1 && record(roots[0])?.plist
  if (!Array.isArray(content) || content.length !== 1) throw new AppleNewsNativeError('invalid-store')
  const items = plistDictionary(content[0])
  const entries: AppleNewsSavedEntry[] = []
  for (const [key, value] of items) {
    const fields = plistDictionary(value)
    const id = plistText(fields.get('articleID'), 'string')
    const savedAt = plistText(fields.get('dateAdded'), 'date')
    const origin = plistText(fields.get('origin'), 'integer')
    if (!id || !appleArticleId.test(id) || key !== `rl-${id}` || !savedAt || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(savedAt)
      || !Number.isFinite(Date.parse(savedAt)) || new Date(savedAt).toISOString().replace('.000Z', 'Z') !== savedAt
      || origin === undefined || !/^-?\d+$/.test(origin)) throw new AppleNewsNativeError('invalid-store')
    entries.push({ id: brandString<AppleNewsArticleId>(id), savedAt })
  }
  return entries.sort((left, right) => right.savedAt.localeCompare(left.savedAt) || left.id.localeCompare(right.id))
}

function nativeError(error: unknown): AppleNewsNativeError {
  if (error instanceof AppleNewsNativeError) return error
  const code = record(error)?.code
  return new AppleNewsNativeError(code === 'EACCES' || code === 'EPERM' ? 'permission-required' : code === 'ENOENT' ? 'missing' : 'failed', { cause: error })
}

/** Create the macOS carrier without opening the user's News store.
 * @param limits - Bounds for file bytes, decoder output, and subprocess lifetime.
 * @returns Fixed-path native operations; unsupported platforms reject before file access.
 */
export function createAppleNewsNativeSystem(limits: AppleNewsNativeLimits): AppleNewsNativeSystem {
  if (![limits.maxBytes, limits.maxItems, limits.timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid Apple News reader limits')
  const inspect = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    if (process.platform !== 'darwin') throw new AppleNewsNativeError('unsupported')
    const identity = userInfo()
    if (identity.uid !== process.getuid?.() || identity.uid !== process.geteuid?.()) throw new AppleNewsNativeError('scope-changed')
    const home = await realpath(identity.homedir)
    if (home !== identity.homedir) throw new AppleNewsNativeError('scope-changed')
    let directory = home
    const homeStat = await lstat(home)
    if (!homeStat.isDirectory() || homeStat.uid !== identity.uid || homeStat.mode & 0o022) throw new AppleNewsNativeError('scope-changed')
    for (const part of storeParts) {
      directory = join(directory, part)
      const stat = await lstat(directory)
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== identity.uid || stat.mode & 0o022) throw new AppleNewsNativeError('scope-changed')
    }
    const stat = await lstat(directory)
    signal.throwIfAborted()
    return { uid: identity.uid, directory, identity: JSON.stringify([identity.uid, home, homeStat.dev, homeStat.ino, stat.dev, stat.ino]) }
  }
  return {
    available: () => process.platform === 'darwin',
    scope: async (signal) => {
      const current = await inspect(signal)
      const file = await open(join(current.directory, 'reading-list'), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.uid !== current.uid || stat.nlink !== 1 || stat.mode & 0o022) throw new AppleNewsNativeError('invalid-store')
      } finally { await file.close() }
      return current.identity
    },
    async read(signal) {
      const before = await inspect(signal)
      const file = await open(join(before.directory, 'reading-list'), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.uid !== before.uid || stat.nlink !== 1 || stat.mode & 0o022 || stat.size > limits.maxBytes) throw new AppleNewsNativeError('invalid-store')
        const buffer = Buffer.alloc(stat.size + 1)
        let length = 0
        for (;;) {
          signal.throwIfAborted()
          const part = await file.read(buffer, length, buffer.length - length, null)
          if (!part.bytesRead) break
          length += part.bytesRead
          if (length > stat.size) throw new AppleNewsNativeError('scope-changed')
        }
        const after = await file.stat()
        const selected = await lstat(join(before.directory, 'reading-list'))
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || length !== stat.size
          || selected.ino !== stat.ino || selected.dev !== stat.dev || selected.isSymbolicLink()
          || (await inspect(signal)).identity !== before.identity) throw new AppleNewsNativeError('scope-changed')
        return buffer.subarray(0, length)
      } finally { await file.close() }
    },
    decodePlist(bytes, signal) {
      return new Promise((resolve, reject) => {
        let failure: unknown
        let output = ''
        const child = execFile('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '-'], {
          cwd: '/', env: { LANG: 'C' }, maxBuffer: limits.maxBytes, encoding: 'utf8',
          signal, killSignal: 'SIGKILL',
        }, (error, stdout) => { failure = error; output = stdout })
        child.once('close', () => {
          if (signal.aborted) reject(signal.reason instanceof Error ? signal.reason : new Error('Apple News decoder cancelled'))
          else if (failure) reject(new AppleNewsNativeError('invalid-store', { cause: failure }))
          else resolve(output)
        })
        child.stdin?.on('error', (error) => { failure = error })
        child.stdin?.end(bytes)
      })
    },
  }
}

function articleMetadata(html: string, entry: AppleNewsSavedEntry): ParsedFeedItem {
  const metas = new Map<string, string>()
  const visit = (node: DefaultTreeAdapterTypes.Document) => {
    const pending: DefaultTreeAdapterTypes.Node[] = [node]
    while (pending.length) {
      const current = pending.pop()
      if (!current) continue
      if (defaultTreeAdapter.isElementNode(current) && current.tagName === 'meta') {
        const attrs = new Map(current.attrs.map(value => [value.name, value.value]))
        const key = attrs.get('property') ?? attrs.get('name')
        const content = attrs.get('content')
        if (key && content) metas.set(key, content)
      }
      if ('childNodes' in current) pending.push(...current.childNodes)
    }
  }
  visit(parse(html))
  const url = `https://apple.news/${entry.id}`
  const title = metas.get('og:title')?.trim()
  const app = metas.get('apple-itunes-app')?.split(',').map(value => value.trim()).find(value => value.startsWith('app-argument='))?.slice(13)
  if (app !== url || metas.get('og:type') !== 'article' || !title || title === 'Apple News') throw new AppleNewsNativeError('failed')
  const description = metas.get('og:description')?.trim()
  return { id: entry.id, url, title, summary: `Apple News saved · ${entry.savedAt}${description ? `\n${description}` : ''}` }
}

/** Persisted owner consent to local Saved Stories, with revocable reads and stable restart revisions. */
export class AppleNewsNativeSavedProvider implements AppleNewsNativeFeedProvider {
  private pending: AbortController | undefined
  private readEpoch = new AbortController()
  private disconnecting = false
  private disposed = false
  private state: AppleNewsNativeConnection = 'disconnected'
  private readonly onShutdown = () => { this.dispose() }

  /**
   * @param store - Atomic private grant records; writes settle before a new revision is published.
   * @param lifetime - Plugin shutdown; cancellation preserves the persisted grant.
   * @param limits - Validated owner-configured file/network/process bounds.
   * @param system - Local native operations; selected file paths never cross the wire API.
   * @param fetcher - Credential-free, public-address-guarded transport for fixed apple.news metadata URLs.
   */
  constructor(private readonly store: AppleNewsNativeCredentialStore, private readonly lifetime: AbortSignal,
    private readonly limits: AppleNewsNativeLimits, private readonly system: AppleNewsNativeSystem,
    private readonly fetcher: typeof fetch) {
    if (![limits.maxBytes, limits.maxItems, limits.timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) {
      throw new Error('Invalid Apple News reader limits')
    }
    lifetime.addEventListener('abort', this.onShutdown, { once: true })
    if (lifetime.aborted) this.dispose()
  }

  /** Inspect native carrier support without reading a store.
   * @returns Whether the native carrier supports macOS.
   */
  available(): boolean { return this.system.available() }

  /** Resolve durable consent for the current local OS user.
   * @returns Persisted connection status after checking OS scope and read permission.
   */
  async connection(): Promise<AppleNewsNativeConnection> {
    if (this.stopped()) return 'disconnected'
    if (!this.available()) return 'unsupported'
    if (await this.accountKey(this.lifetime) !== null) return 'connected'
    return this.state
  }

  /** Validate the selected local store and atomically retain owner consent; failed replacement preserves prior consent.
   * @param signal - Owner connection request cancellation.
   * @returns Connected or an explicit native access/format failure. Storage failures throw and require a connection reread.
   */
  async connect(signal: AbortSignal): Promise<AppleNewsNativeConnection> {
    if (this.connectionBusy()) throw new AppleNewsNativeError('busy')
    if (!this.available()) return this.state = 'unsupported'
    if (this.stopped()) throw new AppleNewsNativeError('failed')
    const abort = new AbortController()
    this.pending = abort
    const combined = this.timed(AbortSignal.any([signal, abort.signal]))
    try {
      const previous = await this.stored()
      const scope = digest(await this.system.scope(combined))
      await this.entries(combined)
      if (scope !== digest(await this.system.scope(combined))) throw new AppleNewsNativeError('scope-changed')
      combined.throwIfAborted()
      const revision = previous?.scope === scope ? previous.revision : digest(randomUUID())
      const saved = savedGrant(await this.modify((current) => {
        const existing = savedGrant(current)
        if (combined.aborted || this.pending !== abort || this.disconnecting || existing?.revision !== previous?.revision) {
          return Promise.resolve(undefined)
        }
        if (existing?.scope === scope && existing.revision === revision) return Promise.resolve(undefined)
        return Promise.resolve({ kind: 'grant', payload: { version: 1, revision, scope } })
      }))
      if (saved?.scope !== scope || saved.revision !== revision) throw new AppleNewsNativeError('scope-changed')
      // The credential write is the commit point; cancellation after it cannot report an uncommitted connection.
      if (this.stopped()) return 'disconnected'
      const current = await this.stored()
      if (this.disconnecting) throw new AppleNewsNativeError('busy')
      if (current?.scope === undefined) return this.state = 'disconnected'
      if (current.revision !== revision || current.scope !== scope || abort.signal.aborted) {
        throw new AppleNewsNativeError('scope-changed')
      }
      this.cancelReads()
      return this.state = 'connected'
    } catch (error) {
      const failure = nativeError(error)
      if (failure.code === 'storage' || failure.code === 'busy') throw failure
      if (this.stopped()) return 'disconnected'
      if (abort.signal.aborted) {
        if (this.disconnecting) throw new AppleNewsNativeError('busy')
        return await this.connection()
      }
      switch (failure.code) {
        case 'permission-required': case 'missing': case 'invalid-store': case 'unsupported': return this.state = failure.code
        default: return this.state = 'failed'
      }
    } finally {
      if (this.pending === abort) this.pending = undefined
      abort.abort()
    }
  }

  /** Explicitly erase consent with an atomic tombstone; storage failures do not claim disconnection.
   * @returns Whether the authoritative saved grant is absent after the write.
   */
  async disconnect(): Promise<boolean> {
    if (this.disconnecting) throw new AppleNewsNativeError('busy')
    this.disconnecting = true
    this.pending?.abort()
    this.cancelReads()
    try {
      const saved = savedGrant(await this.modify(() => Promise.resolve({ kind: 'grant', payload: {
        version: 1, revision: digest(randomUUID()) } })))
      if (saved?.scope !== undefined) throw new AppleNewsNativeError('storage')
      this.state = 'disconnected'
      return true
    } finally { this.disconnecting = false }
  }

  /** Cancel pending work on plugin shutdown while preserving consent for restart recovery. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.removeEventListener('abort', this.onShutdown)
    this.pending?.abort()
    this.cancelReads()
  }

  /** Reload the durable revision and verify the OS-user/store identity and read permission.
   * @param signal - Scope check cancellation.
   * @returns The same granted key across restart/reconnect, or null while denied, switched, disabled or disposed.
   * @throws AppleNewsNativeError when the credential store is unreadable or malformed; unknown storage state is not sign-out.
   */
  async accountKey(signal: AbortSignal): Promise<AppleNewsLocalAccountKey | null> {
    const epoch = this.readEpoch.signal
    if (this.readCancelled(epoch, signal)) return null
    const saved = await this.stored()
    if (this.readCancelled(epoch, signal)) return null
    if (!saved?.scope) { this.state = 'disconnected'; return null }
    if (!this.available()) { this.state = 'unsupported'; return null }
    try {
      const scope = digest(await this.system.scope(this.timed(AbortSignal.any([signal, epoch]))))
      const current = await this.stored()
      if (this.readCancelled(epoch, signal)) return null
      if (scope === saved.scope && current?.revision === saved.revision && current.scope === scope
        && !this.readsStopped()) {
        this.state = 'connected'
        return brandString<AppleNewsLocalAccountKey>(saved.revision)
      }
      this.state = 'failed'
    } catch (error) {
      const failure = nativeError(error)
      if (failure.code === 'storage') throw failure
      if (this.readCancelled(epoch, signal)) return null
      this.state = failure.code === 'permission-required' ? 'permission-required'
        : failure.code === 'missing' ? 'missing' : failure.code === 'invalid-store' ? 'invalid-store' : 'failed'
    }
    return null
  }

  /** Collect only saved IDs in the expected durable local grant; Apple cloud identity and History remain unclaimed.
   * @param limit - Maximum newest-saved items, bounded by the owner's configured maximum.
   * @param signal - Collection cancellation.
   * @param accountKey - Durable grant revision captured by the collector's owner authorization check.
   * @returns Nonempty matching items, or undefined after revocation/scope change/shutdown.
   * @throws AppleNewsNativeError for permission, storage, format, empty collection or metadata failure; partial rows never publish.
   */
  async read(limit: number, signal: AbortSignal, accountKey: string): Promise<ParsedFeedItem[] | undefined> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.limits.maxItems) throw new Error('Invalid Apple News item limit')
    const epoch = this.readEpoch.signal
    const combined = this.timed(AbortSignal.any([signal, epoch]))
    if (accountKey !== await this.accountKey(combined) || this.readCancelled(epoch, combined)) return undefined
    try {
      const entries = await this.entries(combined)
      if (!entries.length) throw new AppleNewsNativeError('empty')
      if (accountKey !== await this.accountKey(combined)) return undefined
      const items: ParsedFeedItem[] = []
      for (const entry of entries.slice(0, limit)) {
        combined.throwIfAborted()
        if (accountKey !== await this.accountKey(combined)) return undefined
        const response = await boundedFetch(`https://apple.news/${entry.id}`, undefined, combined, this.limits.maxBytes, this.fetcher)
        items.push(articleMetadata(await response.text(), entry))
      }
      const currentKey = await this.accountKey(combined)
      return !this.readCancelled(epoch, combined) && accountKey === currentKey ? items : undefined
    } catch (error) {
      if (this.readCancelled(epoch, combined)) return undefined
      const failure = nativeError(error)
      if (failure.code === 'permission-required' || failure.code === 'invalid-store') this.state = failure.code
      throw failure
    }
  }

  private timed(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.lifetime, AbortSignal.timeout(this.limits.timeoutMs)])
  }

  private stopped(): boolean { return this.disposed }
  private readsStopped(): boolean { return this.disposed || this.disconnecting }
  private readCancelled(epoch: AbortSignal, signal: AbortSignal): boolean {
    return epoch.aborted || signal.aborted || this.readsStopped()
  }
  private connectionBusy(): boolean { return this.pending !== undefined || this.disconnecting }

  private async stored(): Promise<SavedGrant | undefined> {
    try { return savedGrant(await this.store.readRecord(nativeCredential)) }
    catch (error) { throw new AppleNewsNativeError('storage', { cause: error }) }
  }

  private async modify(update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) {
    try { return await this.store.modifyRecord(nativeCredential, update) }
    catch (error) { throw new AppleNewsNativeError('storage', { cause: error }) }
  }

  private cancelReads(): void { this.readEpoch.abort(); this.readEpoch = new AbortController() }

  private async entries(signal: AbortSignal): Promise<readonly AppleNewsSavedEntry[]> {
    const data = Buffer.from(await this.system.read(signal))
    if (data.length > this.limits.maxBytes) throw new AppleNewsNativeError('invalid-store')
    const first = data.indexOf(marker)
    const second = first >= 0 ? data.indexOf(marker, first + marker.length) : -1
    if (second < 0 || data.indexOf(marker, second + marker.length) !== -1) throw new AppleNewsNativeError('invalid-store')
    return parseAppleNewsSavedPlist(await this.system.decodePlist(data.subarray(second), signal))
  }
}
