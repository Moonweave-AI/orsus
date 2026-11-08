/** Owner-local Douban FM grant and trusted-window OAuth attempt lifecycle. */
import { randomBytes } from 'node:crypto'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@moonweaveai/dsh-credentials'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import { DOUBAN_NATIVE_CALLBACK, doubanNativeAuthorizationUrl, doubanNativeGrantSchema, DoubanNativeProtocol, parseDoubanNativeCallback } from './audio-douban-native-protocol.ts'
import { readDoubanNativeCollection } from './audio-douban-native-collections.ts'
import type { DoubanNativeAuthorization, DoubanNativeAuthorizationState, DoubanNativeConnection } from './audio-douban-native-types.ts'
import type { ParsedFeedItem } from './types.ts'

const key = credentialKey('feed-collector', 'douban-native')
const storedSchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  grant: doubanNativeGrantSchema.optional(), account: z.object({ actor: z.string(), account: z.string() }).optional() })
type Stored = z.infer<typeof storedSchema>
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>
interface Pending {
  view: DoubanNativeAuthorization
  previous: string | undefined
  deadline: number
  abort: AbortController
  signal: AbortSignal
  committing: boolean
}
function revision(): string { return randomBytes(32).toString('base64url') }
function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  if (!record) return undefined
  const parsed = record.kind === 'grant' && storedSchema.safeParse(record.payload)
  if (!parsed || !parsed.success || Boolean(parsed.data.grant) !== Boolean(parsed.data.account)
    || parsed.data.grant && parsed.data.grant.musicid !== parsed.data.account?.actor) throw new FeedAccountError('storage')
  return parsed.data
}

/** One native account. Only a trusted carrier observing the exact first-party callback may complete an attempt. */
export class DoubanNativeAccount {
  private readonly protocol: DoubanNativeProtocol
  private pending: Pending | undefined
  private beginning = false
  private finishing = false
  private disconnecting = false
  private readEpoch = new AbortController()

  constructor(private readonly store: Store, private readonly lifetime: AbortSignal, private readonly requestTimeoutMs: number,
    private readonly attemptTimeoutMs: number, maxResponseBytes: number, fetcher: typeof fetch) {
    if (![requestTimeoutMs, attemptTimeoutMs, maxResponseBytes].every(value => Number.isSafeInteger(value) && value > 0)) throw new FeedAccountError('invalid-input')
    this.protocol = new DoubanNativeProtocol(fetcher, maxResponseBytes)
  }

  /** Read the verified display identity without exposing credentials.
   * @returns Safe connection or undefined while disconnected.
   */
  async connection(): Promise<DoubanNativeConnection | undefined> {
    const epoch = this.readEpoch.signal, stored = await this.stored()
    return !epoch.aborted && !this.lifetime.aborted && !this.disconnecting && !this.pending?.committing ? stored?.account : undefined
  }

  /** Resolve the generation used to isolate collected items and scheduled refresh.
   * @returns Opaque generation, or null without a grant.
   */
  async accountKey(): Promise<string | null> {
    const epoch = this.readEpoch.signal, stored = await this.stored()
    return !epoch.aborted && !this.lifetime.aborted && !this.disconnecting && !this.pending?.committing && stored?.grant
      ? stored.revision : null
  }

  /** Create an explicitly requested login attempt without opening a browser or issuing a code.
   * @param reconnect - Permit replacement after a newly verified login.
   * @returns Expiring first-party login URL for a dedicated trusted Desktop window.
   */
  async begin(reconnect = false): Promise<DoubanNativeAuthorization> {
    if (this.beginning || this.finishing || this.disconnecting) throw new FeedAccountError('busy')
    this.beginning = true
    try {
      const stored = await this.stored()
      if (stored?.grant && !reconnect) throw new FeedAccountError('already-connected')
      this.lifetime.throwIfAborted()
      this.clear()
      const abort = new AbortController(), deadline = Date.now() + this.attemptTimeoutMs
      const view: DoubanNativeAuthorization = { state: `douban.${revision()}` as DoubanNativeAuthorizationState,
        url: doubanNativeAuthorizationUrl(), callbackUrl: DOUBAN_NATIVE_CALLBACK, expiresAt: new Date(deadline).toISOString() }
      this.pending = { view, previous: stored?.revision, deadline, abort, committing: false,
        signal: AbortSignal.any([abort.signal, this.lifetime, AbortSignal.timeout(this.attemptTimeoutMs)]) }
      return structuredClone(view)
    } finally { this.beginning = false }
  }

  /** Exchange a callback navigation from the same trusted window and atomically commit its verified actor.
   * @param state - Local attempt bound to the carrier's dedicated login window.
   * @param callback - Navigation URL observed by that window. This method must not be exposed as an arbitrary renderer code submission.
   * @returns Verified account. Failed exchange, identity mismatch and cancellation retain the previous grant.
   */
  async finish(state: DoubanNativeAuthorizationState, callback: string): Promise<DoubanNativeConnection> {
    const pending = this.attempt(state)
    if (this.finishing || this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    const code = parseDoubanNativeCallback(callback)
    if (!code) throw new FeedAccountError('invalid-input')
    this.finishing = true
    try {
      const verified = await this.protocol.exchange(code, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      const nextRevision = revision()
      pending.committing = true
      this.cancelReads()
      const saved = await this.modify((current) => {
        if (pending.signal.aborted || this.disconnecting || Date.now() >= pending.deadline
          || storedOf(current)?.revision !== pending.previous) return undefined
        return { kind: 'grant', payload: { version: 1, revision: nextRevision, ...verified } }
      })
      if (storedOf(saved)?.revision !== nextRevision || (await this.stored())?.revision !== nextRevision || this.isDisconnecting()) throw new FeedAccountError('expired')
      return verified.account
    } finally { pending.committing = false; this.finishing = false; if (this.pending === pending) this.clear() }
  }

  /** Cancel only the matching uncommitted login window.
   * @param state - Exact local attempt identifier.
   * @returns Whether the matching attempt was cancelled. A credential write must settle before cancellation.
   */
  cancelAttempt(state: DoubanNativeAuthorizationState): boolean {
    if (!this.pending || this.pending.view.state !== state || this.pending.committing) return false
    this.clear()
    return true
  }

  /** Read the current private radio queue, followed-update page or complete native saved-song list.
   * @param flow - Native producer selection.
   * @param signal - Caller cancellation.
   * @param expectedKey - Caller-selected credential generation.
   * @returns Native records or null after grant replacement/disconnection; application errors reject without empty-feed success.
   */
  async collect(flow: 'F1' | 'F2' | 'F6', signal: AbortSignal, expectedKey: string): Promise<readonly ParsedFeedItem[] | null> {
    const epoch = this.readEpoch.signal, stored = await this.stored()
    if (!stored?.grant || epoch.aborted || this.disconnecting || this.pending?.committing || stored.revision !== expectedKey) return null
    const abort = this.timed(AbortSignal.any([signal, epoch]))
    try {
      let grant = stored.grant
      try { await this.protocol.currentActor(grant, abort) }
      catch (error) {
        if (!(error instanceof FeedAccountError) || error.code !== 'reconnect-required') throw error
        const verified = await this.protocol.refresh(grant, abort)
        abort.throwIfAborted()
        const saved = storedOf(await this.modify((current) => {
          const latest = storedOf(current)
          if (abort.aborted || this.disconnecting || latest?.revision !== expectedKey
            || latest.grant?.musickey !== grant.musickey) return undefined
          return { kind: 'grant', payload: { version: 1, revision: expectedKey, ...verified } }
        }))
        if (saved?.revision !== expectedKey || !saved.grant || this.readCancelled(epoch)) return null
        grant = saved.grant
      }
      const items = await readDoubanNativeCollection(this.protocol, flow, grant, abort)
      if (await this.accountKey() !== expectedKey) return null
      abort.throwIfAborted()
      return items
    } catch (error) {
      if (this.readCancelled(epoch)) return null
      throw error
    }
  }

  /** Cancel pending work and erase the local grant without contacting a speculative revocation endpoint.
   * @returns Whether the native grant is absent; a failed durable write rejects.
   */
  async disconnect(): Promise<boolean> {
    if (this.disconnecting || this.beginning) throw new FeedAccountError('busy')
    this.disconnecting = true
    this.clear()
    this.cancelReads()
    try {
      return !storedOf(await this.modify(() => ({ kind: 'grant', payload: { version: 1, revision: revision() } })))?.grant
    } finally { this.disconnecting = false }
  }

  private async stored(): Promise<Stored | undefined> {
    try { return storedOf(await this.store.readRecord(key)) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }
  private async modify(update: (record: CredentialRecord | undefined) => CredentialRecord | undefined,
  ): Promise<CredentialRecord | undefined> {
    try { return await this.store.modifyRecord(key, current => Promise.resolve(update(current))) }
    catch (error) { void error; throw new FeedAccountError('storage') }
  }
  private timed(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.lifetime, AbortSignal.timeout(this.requestTimeoutMs)])
  }
  private isDisconnecting(): boolean { return this.disconnecting }
  private readCancelled(epoch: AbortSignal): boolean { return epoch.aborted || this.disconnecting }
  private attempt(state: DoubanNativeAuthorizationState): Pending {
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.signal.aborted || Date.now() >= pending.deadline) throw new FeedAccountError('expired')
    return pending
  }
  private clear(): void { this.pending?.abort.abort(); this.pending = undefined }
  private cancelReads(): void { this.readEpoch.abort(); this.readEpoch = new AbortController() }
}
