/** Owner-local Douban FM grant and trusted-window OAuth attempt lifecycle. */
import { credentialKey, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import { DOUBAN_NATIVE_CALLBACK, doubanNativeAuthorizationUrl, doubanNativeGrantSchema, DoubanNativeProtocol, parseDoubanNativeCallback } from './audio-douban-native-protocol.ts'
import { readDoubanNativeCollection } from './audio-douban-native-collections.ts'
import type { DoubanNativeAuthorization, DoubanNativeAuthorizationState, DoubanNativeConnection } from './audio-douban-native-types.ts'
import { AudioNativeAccount, type AudioAttemptBase } from './audio-native-account.ts'
import { nativeRevision, parseStoredGrant, type NativeGrantRecords } from './native-grant-account.ts'
import type { ParsedFeedItem } from './types.ts'

const key = credentialKey('feed-collector', 'douban-native')
const storedSchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  grant: doubanNativeGrantSchema.optional(), account: z.object({ actor: z.string(), account: z.string() }).optional() })
type Stored = z.infer<typeof storedSchema>
type Grant = z.infer<typeof doubanNativeGrantSchema>
interface Pending extends AudioAttemptBase {
  view: DoubanNativeAuthorization
}
function storedOf(record: CredentialRecord | undefined): Stored | undefined {
  return parseStoredGrant(record, storedSchema, value => Boolean(value.grant) === Boolean(value.account)
    && (!value.grant || value.grant.musicid === value.account?.actor))
}

/** One native account. Only a trusted carrier observing the exact first-party callback may complete an attempt. */
export class DoubanNativeAccount extends AudioNativeAccount<DoubanNativeConnection, Grant, Stored, Pending> {
  private readonly protocol: DoubanNativeProtocol

  constructor(records: NativeGrantRecords, lifetime: AbortSignal, requestTimeoutMs: number,
    attemptTimeoutMs: number, maxResponseBytes: number, fetcher: typeof fetch) {
    super({ records, key, parse: storedOf }, lifetime, { requestTimeoutMs, attemptTimeoutMs }, maxResponseBytes)
    this.protocol = new DoubanNativeProtocol(fetcher, maxResponseBytes)
  }

  /** Create an explicitly requested login attempt without opening a browser or issuing a code.
   * @param reconnect - Permit replacement after a newly verified login.
   * @returns Expiring first-party login URL for a dedicated trusted Desktop window.
   */
  async begin(reconnect = false): Promise<DoubanNativeAuthorization> {
    return this.beginAttempt(reconnect, (_stored, attempt) => ({ ...attempt, view: {
      state: `douban.${nativeRevision()}` as DoubanNativeAuthorizationState,
      url: doubanNativeAuthorizationUrl(), callbackUrl: DOUBAN_NATIVE_CALLBACK,
      expiresAt: new Date(attempt.deadline).toISOString() } }))
  }

  /** Exchange a callback navigation from the same trusted window and atomically commit its verified actor.
   * @param state - Local attempt bound to the carrier's dedicated login window.
   * @param callback - Navigation URL observed by that window. This method must not be exposed as an arbitrary renderer code submission.
   * @returns Verified account. Failed exchange, identity mismatch and cancellation retain the previous grant.
   */
  async finish(state: DoubanNativeAuthorizationState, callback: string): Promise<DoubanNativeConnection> {
    const pending = this.idleAttempt(state)
    const code = parseDoubanNativeCallback(callback)
    if (!code) throw new FeedAccountError('invalid-input')
    return this.commitAttempt(pending, signal => this.protocol.exchange(code, signal),
      (verified, revision) => ({ version: 1, revision, ...verified }))
  }

  /** Read the current private radio queue, followed-update page or complete native saved-song list.
   * @param flow - Native producer selection.
   * @param signal - Caller cancellation.
   * @param expectedKey - Caller-selected credential generation.
   * @returns Native records or null after grant replacement/disconnection; application errors reject without empty-feed success.
   */
  async collect(flow: 'F1' | 'F2' | 'F6', signal: AbortSignal, expectedKey: string): Promise<readonly ParsedFeedItem[] | null> {
    return this.readGrant(signal, expectedKey, async (_stored, initial, abort, epoch) => {
      let grant = initial
      try { await this.protocol.currentActor(grant, abort) }
      catch (error) {
        if (!(error instanceof FeedAccountError) || error.code !== 'reconnect-required') throw error
        const verified = await this.protocol.refresh(grant, abort)
        abort.throwIfAborted()
        const saved = storedOf(await this.modifySync((current) => {
          const latest = storedOf(current)
          if (abort.aborted || this.disconnecting || latest?.revision !== expectedKey
            || latest.grant?.musickey !== grant.musickey) return undefined
          return { kind: 'grant', payload: { version: 1, revision: expectedKey, ...verified } }
        }))
        if (saved?.revision !== expectedKey || !saved.grant || this.readCancelled(epoch)) return null
        grant = saved.grant
      }
      return readDoubanNativeCollection(this.protocol, flow, grant, abort)
    })
  }

  /** Cancel pending work and erase the local grant without contacting a speculative revocation endpoint.
   * @returns Whether the native grant is absent; a failed durable write rejects.
   */
  async disconnect(): Promise<boolean> {
    return this.disconnectGrant(() => ({ version: 1, revision: nativeRevision() }))
  }
}
