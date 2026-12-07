/** Atomic purpose-specific local News cache consent shared by concrete channel and editorial consumers. */
import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { userInfo, type UserInfo } from 'node:os'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { CredentialKey, CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { z } from 'zod'
import { AppleNewsCacheError, appleNewsCacheFailure, type AppleNewsCacheAccountKey, type AppleNewsCacheFailureConnection } from './apple-news-cache-types.ts'
import type { AppleNewsNativeCredentialStore, AppleNewsNativeLimits } from './apple-news-native-provider.ts'

/** Native ownership/permission operations used to authorize one explicit cache purpose. */
export interface AppleNewsCacheAuthority {
  /** @returns Whether this OS provides the bundled native carrier. */
  available(this: void): boolean
  /** @param signal - Ownership-check cancellation.
   * @returns Stable OS-user/container/store identity, excluding ordinary file content updates.
   */
  scope(this: void, signal: AbortSignal): Promise<string>
  /** @param signal - Read-only parser validation cancellation. */
  validate(this: void, signal: AbortSignal): Promise<void>
}
const grantSchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[a-f0-9]{64}$/),
  scope: z.string().regex(/^[a-f0-9]{64}$/).optional() })
type Grant = z.infer<typeof grantSchema>
function digest(value: string): string { return createHash('sha256').update(value).digest('hex') }
function grant(record: CredentialRecord | undefined): Grant | undefined {
  if (!record) return undefined
  const value = record.kind === 'grant' && grantSchema.safeParse(record.payload)
  if (!value || !value.success) throw new AppleNewsCacheError('storage')
  return value.data
}

/** Durable, revocable local-cache consent, independently of Saved Stories and Apple cloud credentials. */
export class AppleNewsCacheConsent<C extends AppleNewsCacheFailureConnection> {
  private pending: AbortController | undefined
  private epoch = new AbortController()
  private disconnecting = false
  private disposed = false
  private state: 'connected' | 'disconnected' | C = 'disconnected'
  private readonly shutdown = () => { this.dispose() }

  /** @param store - Atomic private grant store; each consumer supplies a separate purpose key.
   * @param lifetime - Plugin shutdown cancellation, preserving restart consent.
   * @param limits - Validated native and metadata resource bounds.
   * @param system - Fixed-container native carrier.
   * @param credential - Purpose-specific durable grant key.
   * @param connectionFailure - Purpose-owned mapping to actionable connection failures.
   */
  constructor(private readonly store: AppleNewsNativeCredentialStore, private readonly lifetime: AbortSignal,
    private readonly limits: AppleNewsNativeLimits, private readonly system: AppleNewsCacheAuthority,
    private readonly credential: CredentialKey,
    private readonly connectionFailure: (error: AppleNewsCacheError) => C) {
    if (![limits.maxBytes, limits.maxItems, limits.timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid Apple News cache limits')
    lifetime.addEventListener('abort', this.shutdown, { once: true })
    if (lifetime.aborted) this.dispose()
  }

  /** Check OS support without accessing native files.
   * @returns Whether the native carrier supports this OS.
   */
  available(): boolean { return this.system.available() }
  /** Read persisted consent and recheck the local scope.
   * @returns Authoritative durable connection status.
   */
  async connection(): Promise<'connected' | 'disconnected' | C> {
    if (this.stopped()) return 'disconnected'
    if (!this.available()) return this.connectionFailure(new AppleNewsCacheError('unsupported'))
    return await this.accountKey(this.lifetime) === null ? this.state : 'connected'
  }
  /** Validate native cache access before atomically committing the independent grant.
   * @param signal - Owner request cancellation.
   * @returns Connection state; credential-storage uncertainty rejects instead of claiming a replacement.
   */
  async connect(signal: AbortSignal): Promise<'connected' | 'disconnected' | C> {
    if (this.pending || this.disconnecting) throw new AppleNewsCacheError('busy')
    if (this.stopped()) return 'disconnected'
    if (!this.available()) return this.state = this.connectionFailure(new AppleNewsCacheError('unsupported'))
    const abort = new AbortController(); this.pending = abort
    const combined = this.timed(AbortSignal.any([signal, abort.signal]))
    try {
      const previous = await this.stored()
      const scope = digest(await this.system.scope(combined))
      await this.system.validate(combined)
      if (scope !== digest(await this.system.scope(combined))) throw new AppleNewsCacheError('scope-changed')
      combined.throwIfAborted()
      const revision = previous?.scope === scope ? previous.revision : digest(randomUUID())
      const saved = grant(await this.modify((current) => {
        const existing = grant(current)
        if (combined.aborted || this.pending !== abort || this.disconnecting || existing?.revision !== previous?.revision) {
          return Promise.resolve(undefined)
        }
        return Promise.resolve(existing?.scope === scope ? undefined : { kind: 'grant', payload: { version: 1, revision, scope } })
      }))
      if (saved?.scope !== scope || saved.revision !== revision) throw new AppleNewsCacheError('scope-changed')
      if (this.stopped()) return 'disconnected'
      const current = await this.stored()
      if (this.revoking()) throw new AppleNewsCacheError('busy')
      if (!current?.scope) return this.state = 'disconnected'
      if (current.scope !== scope || current.revision !== revision || abort.signal.aborted) throw new AppleNewsCacheError('scope-changed')
      this.cancelReads()
      return this.state = 'connected'
    } catch (error) {
      const caught = appleNewsCacheFailure(error)
      if (caught.code === 'storage' || caught.code === 'busy') throw caught
      if (this.stopped()) return 'disconnected'
      if (abort.signal.aborted) return await this.connection()
      return this.state = this.connectionFailure(caught)
    } finally { if (this.pending === abort) this.pending = undefined; abort.abort() }
  }
  /** Revoke only this purpose's grant and immediately fence pending reads.
   * @returns Whether the authoritative record is a revoked grant.
   */
  async disconnect(): Promise<boolean> {
    if (this.revoking()) throw new AppleNewsCacheError('busy')
    this.disconnecting = true; this.pending?.abort(); this.cancelReads()
    try {
      const saved = grant(await this.modify(() => Promise.resolve({ kind: 'grant', payload: { version: 1, revision: digest(randomUUID()) } })))
      if (saved?.scope !== undefined || (await this.stored())?.scope !== undefined) throw new AppleNewsCacheError('storage')
      this.state = 'disconnected'; return true
    } finally { this.disconnecting = false }
  }
  /** Cancel native work on shutdown without revoking persisted consent. */
  dispose(): void {
    if (this.stopped()) return
    this.disposed = true; this.lifetime.removeEventListener('abort', this.shutdown); this.pending?.abort(); this.cancelReads()
  }
  /** Resolve the current purpose revision with revocation fencing.
   * @param signal - Ownership check cancellation.
   * @returns Cache-grant revision while OS and database identities match.
   */
  async accountKey(signal: AbortSignal): Promise<AppleNewsCacheAccountKey | null> {
    const epoch = this.epoch.signal
    if (this.readCancelled(epoch, signal)) return null
    const saved = await this.stored()
    if (this.readCancelled(epoch, signal)) return null
    if (!saved?.scope) { this.state = 'disconnected'; return null }
    if (!this.available()) { this.state = this.connectionFailure(new AppleNewsCacheError('unsupported')); return null }
    try {
      const scope = digest(await this.system.scope(this.timed(AbortSignal.any([signal, epoch]))))
      const current = await this.stored()
      if (this.readCancelled(epoch, signal)) return null
      if (scope === saved.scope && current?.scope === scope && current.revision === saved.revision
        && !this.readsStopped()) {
        this.state = 'connected'; return brandString<AppleNewsCacheAccountKey>(saved.revision)
      }
      this.state = this.connectionFailure(new AppleNewsCacheError('failed'))
    } catch (error) {
      const caught = appleNewsCacheFailure(error)
      if (caught.code === 'storage') throw caught
      if (this.readCancelled(epoch, signal)) return null
      this.state = this.connectionFailure(caught)
    }
    return null
  }
  /** Run a complete read under one revocable grant revision; callbacks authorize before each metadata request.
   * @param expectedKey - Durable revision captured by the collection owner.
   * @param signal - Collection cancellation.
   * @param read - Bounded native/metadata read with a fresh per-egress authorization check.
   * @returns Complete result, or undefined after cancellation, revocation or scope replacement.
   */
  async readAuthorized<T>(expectedKey: string, signal: AbortSignal,
    read: (signal: AbortSignal, authorize: () => Promise<boolean>) => Promise<T>): Promise<T | undefined> {
    const epoch = this.epoch.signal
    const combined = this.timed(AbortSignal.any([signal, epoch]))
    let authorized = true
    const authorize = async () => {
      if (!authorized) return false
      const current = await this.accountKey(combined)
      authorized = !this.readCancelled(epoch, combined) && expectedKey === current
      return authorized
    }
    if (!await authorize() || this.readCancelled(epoch, combined)) return undefined
    try {
      const result = await read(combined, authorize)
      const valid = await authorize()
      return valid && !this.readCancelled(epoch, combined) ? result : undefined
    } catch (error) {
      if (this.readCancelled(epoch, combined)) return undefined
      throw appleNewsCacheFailure(error)
    }
  }
  private stopped(): boolean { return this.disposed }
  private revoking(): boolean { return this.disconnecting }
  private readsStopped(): boolean { return this.disposed || this.disconnecting }
  private readCancelled(epoch: AbortSignal, signal: AbortSignal): boolean {
    return epoch.aborted || signal.aborted || this.readsStopped()
  }
  private timed(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.lifetime, AbortSignal.timeout(this.limits.timeoutMs)])
  }
  private cancelReads(): void { this.epoch.abort(); this.epoch = new AbortController() }
  private async stored(): Promise<Grant | undefined> {
    try { return grant(await this.store.readRecord(this.credential)) }
    catch (error) { throw new AppleNewsCacheError('storage', { cause: error }) }
  }
  private async modify(update: (record: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>)
    : Promise<CredentialRecord | undefined> {
    try { return await this.store.modifyRecord(this.credential, update) }
    catch (error) { throw new AppleNewsCacheError('storage', { cause: error }) }
  }
}

/**
 * Resolve the OS user that owns the local News stores.
 * @param signal - Ownership-check cancellation.
 * @returns The current user; an unsupported platform or a changed user or home identity throws.
 */
export async function currentAppleNewsUser(signal: AbortSignal): Promise<UserInfo<string>> {
  signal.throwIfAborted()
  if (process.platform !== 'darwin') throw new AppleNewsCacheError('unsupported')
  const user = userInfo()
  if (user.uid !== process.getuid?.() || user.uid !== process.geteuid?.() || await realpath(user.homedir) !== user.homedir) {
    throw new AppleNewsCacheError('scope-changed')
  }
  return user
}

/** The consent operations every purpose-specific cache account exposes. */
export abstract class AppleNewsConsentAccount<C extends AppleNewsCacheFailureConnection> {
  constructor(protected readonly consent: AppleNewsCacheConsent<C>) {}
  /** Report platform support.
   * @returns Whether the OS supports the bundled data carrier.
   */
  available(): boolean { return this.consent.available() }
  /** Read the consent state of this purpose.
   * @returns Authoritative durable consent state for this purpose.
   */
  connection(): Promise<'connected' | 'disconnected' | C> { return this.consent.connection() }
  /** Request the owner's consent for this purpose.
   * @param signal - Explicit owner authorization cancellation.
   * @returns Connection state; storage uncertainty rejects without replacing the old grant.
   */
  connect(signal: AbortSignal): Promise<'connected' | 'disconnected' | C> { return this.consent.connect(signal) }
  /** Revoke the consent of this purpose.
   * @returns Whether only this purpose's consent was durably revoked.
   */
  disconnect(): Promise<boolean> { return this.consent.disconnect() }
  /** Cancel work on shutdown while preserving persisted consent. */
  dispose(): void { this.consent.dispose() }
  /** Resolve the grant generation that scopes collected data.
   * @param signal - Ownership-check cancellation.
   * @returns Current purpose-specific durable revision, or null after revocation/replacement.
   */
  accountKey(signal: AbortSignal): Promise<AppleNewsCacheAccountKey | null> { return this.consent.accountKey(signal) }
}
