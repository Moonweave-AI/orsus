/** Owner-local Kugou Standard account, with short-lived QR attempts and private credentials. */
import { randomBytes } from 'node:crypto'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import qrcode from 'qrcode-generator'
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import { readKugouNativeFeed, type KugouReadLimits } from './kugou-native-feeds.ts'
import { exchangeKugouToken, kugouNativeSessionSchema, pollKugouQr, startKugouQr, verifyKugouProfile } from './kugou-native-protocol.ts'
import type { FeedAccountResult, IssuerAuthorization, IssuerConnection, ParsedFeedItem } from './types.ts'

const KEY = credentialKey('feed-collector', 'kugou-native')
const QR_LIFETIME = 300_000
const POLL_INTERVAL = 2_000
const STATE = /^kugou\.[A-Za-z0-9_-]{43}$/
const revision = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const grantSchema = z.object({ account: z.string().min(1).max(128), session: kugouNativeSessionSchema })
const storedSchema = z.object({ version: z.literal(1), revision, grant: grantSchema.optional() })
type Grant = z.infer<typeof grantSchema>
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>
type Pending = Awaited<ReturnType<typeof startKugouQr>> & {
  view: IssuerAuthorization
  abort: AbortController
  signal: AbortSignal
  previous: string | undefined
  deadline: number
  nextPoll: number
}

function storedOf(record: CredentialRecord | undefined): z.infer<typeof storedSchema> | undefined {
  if (!record) return undefined
  const parsed = record.kind === 'grant' && storedSchema.safeParse(record.payload)
  if (!parsed || !parsed.success) throw new FeedAccountError('storage')
  return parsed.data
}

function newRevision(): string { return randomBytes(32).toString('base64url') }

function failure(error: unknown): FeedAccountResult<never> {
  return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' }
}

function viewOf(grant: Grant): IssuerConnection {
  return { provider: 'kugou', account: grant.account }
}

/** Own the Standard account grant used by native following and listening history. */
export class KugouNativeAccount {
  private beginning: AbortController | undefined
  private pending: Pending | undefined
  private finishing = false
  private disconnecting = false
  private readEpoch = new AbortController()

  constructor(private readonly store: Store, private readonly lifetime: AbortSignal, private readonly requestTimeoutMs: number,
    private readonly fetcher: typeof fetch, private readonly limits: KugouReadLimits) {}

  /** Recognize a local Kugou authorization identifier.
   * @param state - Renderer-visible attempt state.
   * @returns Whether the attempt belongs to Kugou.
   */
  static uses(state: string): boolean { return STATE.test(state) }

  /** Report the connected account without credentials.
   * @returns Owner-visible connection, if present.
   */
  async connection(): Promise<IssuerConnection | undefined> {
    const grant = (await this.stored())?.grant
    return grant && !this.disconnecting ? viewOf(grant) : undefined
  }

  /** Resolve the current account generation for storage and reads.
   * @returns Opaque generation or null if there is no active grant.
   */
  async accountKey(): Promise<string | null> {
    const stored = await this.stored()
    return !this.disconnecting && stored?.grant ? stored.revision : null
  }

  /** Generate and render one provider QR code without starting login polling.
   * @param reconnect - Allow a verified replacement of the existing grant.
   * @returns Short-lived browser-safe QR view or a classified failure.
   */
  async begin(reconnect: boolean): Promise<FeedAccountResult<IssuerAuthorization>> {
    if (this.beginning || this.finishing || this.disconnecting) return { ok: false, code: 'busy' }
    const abort = new AbortController()
    this.beginning = abort
    try {
      const stored = await this.stored()
      const previous = stored?.revision
      abort.signal.throwIfAborted()
      if (stored?.grant && !reconnect) return { ok: false, code: 'already-connected' }
      if (this.pending && this.pending.previous === previous && !this.pending.signal.aborted) return { ok: true, value: this.pending.view }
      this.clear()
      const signal = AbortSignal.any([this.lifetime, abort.signal, AbortSignal.timeout(QR_LIFETIME)])
      const deadline = Date.now() + QR_LIFETIME
      const created = await startKugouQr(this.fetcher, this.timed(signal))
      signal.throwIfAborted()
      if (Date.now() >= deadline) return { ok: false, code: 'expired' }
      const qr = qrcode(0, 'M')
      qr.addData(created.url)
      qr.make()
      const state = `kugou.${newRevision()}`
      const view: IssuerAuthorization = { provider: 'kugou', state, url: created.url, expiresAt: new Date(deadline).toISOString(), qrImage: qr.createDataURL(5, 20) }
      const pending = { ...created, view, abort, signal, previous, deadline, nextPoll: Date.now() }
      this.pending = pending
      signal.addEventListener('abort', () => { if (this.pending === pending) this.pending = undefined }, { once: true })
      return { ok: true, value: view }
    } catch (error) { return failure(error) }
    finally { if (this.beginning === abort) this.beginning = undefined }
  }

  /** Poll the exact code and commit only a same-account verified grant.
   * @param state - State identifying the active local attempt.
   * @returns Pending, connected, or an actionable account failure.
   */
  async finish(state: string): Promise<FeedAccountResult<IssuerConnection>> {
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.signal.aborted || pending.deadline <= Date.now()) return { ok: false, code: 'expired' }
    if (this.disconnecting || this.finishing || Date.now() < pending.nextPoll) return { ok: false, code: 'pending' }
    pending.nextPoll = Date.now() + POLL_INTERVAL
    this.finishing = true
    let consumed = false
    try {
      const response = await pollKugouQr(pending, this.fetcher, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      if (response.kind === 'pending') return { ok: false, code: 'pending' }
      consumed = true
      if (response.kind === 'expired' || pending.deadline <= Date.now()) return { ok: false, code: 'expired' }
      const session = await exchangeKugouToken(response.session, this.fetcher, this.timed(pending.signal))
      const account = await verifyKugouProfile(session, this.fetcher, this.timed(pending.signal))
      pending.signal.throwIfAborted()
      const grant = { session, account }
      const revision = newRevision()
      const saved = await this.store.modifyRecord(KEY, (current) => {
        if (pending.signal.aborted || pending.deadline <= Date.now() || this.isDisconnecting()
          || storedOf(current)?.revision !== pending.previous) return Promise.resolve(undefined)
        return Promise.resolve({ kind: 'grant', payload: { version: 1, revision, grant } })
      })
      if (this.isDisconnecting()) return { ok: false, code: 'expired' }
      if (storedOf(saved)?.revision !== revision) {
        return { ok: false, code: this.isAborted(pending.signal) || pending.deadline <= Date.now() ? 'expired' : 'already-connected' }
      }
      this.cancelReads()
      return { ok: true, value: viewOf(grant) }
    } catch (error) {
      if (this.isAborted(pending.signal)) return { ok: false, code: 'expired' }
      if (error instanceof FeedAccountError && error.code === 'rate-limited' && !consumed) {
        pending.nextPoll = Date.now() + 10_000
        return { ok: false, code: 'pending' }
      }
      consumed = true
      return failure(error)
    } finally {
      if (consumed && this.pending === pending) this.clear()
      this.finishing = false
    }
  }

  /** Cancel local QR attempts and erase the active native credential.
   * @returns Whether no local native grant remains.
   */
  async disconnect(): Promise<boolean> {
    if (this.disconnecting) return false
    this.disconnecting = true
    this.beginning?.abort()
    this.clear()
    this.cancelReads()
    try {
      const stored = await this.store.modifyRecord(KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 1, revision: newRevision() } }))
      return !storedOf(stored)?.grant
    } catch (error) { void error; return false }
    finally { this.disconnecting = false }
  }

  /** Read one private flow and fence it against account replacement or revocation.
   * @param flow - Native Kugou collection.
   * @param signal - Caller cancellation.
   * @param expectedKey - Exact caller-authorized generation, if already chosen.
   * @returns Verified items or null after a change of grant.
   */
  async read(flow: 'F2' | 'F6', signal?: AbortSignal, expectedKey?: string): Promise<readonly ParsedFeedItem[] | null> {
    const epoch = this.readEpoch.signal
    const stored = await this.stored()
    if (!stored?.grant || this.disconnecting || (expectedKey !== undefined && stored.revision !== expectedKey)) return null
    const { grant, revision } = stored
    const abort = this.timed(AbortSignal.any([epoch, ...(signal ? [signal] : [])]))
    try {
      abort.throwIfAborted()
      await verifyKugouProfile(grant.session, this.fetcher, abort)
      const items = await readKugouNativeFeed(flow, grant.session, this.fetcher, abort, this.limits)
      if (revision !== await this.accountKey()) return null
      abort.throwIfAborted()
      await verifyKugouProfile(grant.session, this.fetcher, abort)
      const current = await this.accountKey()
      abort.throwIfAborted()
      return revision === current ? items : null
    } catch (error) {
      if (error instanceof FeedAccountError && error.code === 'reconnect-required') await this.store.modifyRecord(KEY, current => Promise.resolve(
        storedOf(current)?.revision === revision ? { kind: 'grant', payload: { version: 1, revision: newRevision() } } : undefined))
      throw error
    }
  }

  private isAborted(signal: AbortSignal): boolean { return signal.aborted }

  private isDisconnecting(): boolean { return this.disconnecting }

  private stored(): Promise<z.infer<typeof storedSchema> | undefined> { return this.store.readRecord(KEY).then(storedOf) }

  private timed(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.lifetime, AbortSignal.timeout(this.requestTimeoutMs)])
  }

  private cancelReads(): void {
    this.readEpoch.abort()
    this.readEpoch = new AbortController()
  }

  private clear(): void {
    const pending = this.pending
    this.pending = undefined
    pending?.abort.abort()
  }
}
