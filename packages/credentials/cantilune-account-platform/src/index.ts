/** Platform PKCE account provider; browser approval never bypasses local cancellation. */
import { resetPolicy, sendResetMail } from './password-recovery.ts'
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@moonweaveai/dsh-host-webserver'
import { arch, platform, release } from 'node:os'
import { promises as streamPromises } from 'node:stream'
import { Context, Service } from '@moonweaveai/cordis'
import Schema from '@moonweaveai/schemastery'
import { z } from 'zod'
import { CantiluneAccount, installAccountTaskCancellation, mergePlatformCookies, platformClientHeaders, platformWireLocale, type AccountAuthIntent, type AccountBonusBatch, type AccountBonusOrderId, type AccountClientMetadata, type AccountDetails, type AccountOAuthProvider, type AccountUserId, type AccountView, type PlatformSession, type SignInAttemptId, type SignInAttemptView } from '@moonweaveai/dsh-cantilune-account'
import { credentialKey } from '@moonweaveai/dsh-credentials'
import type { AuthorizationSession } from '@moonweaveai/dsh-authorization'
import { profile, readAccountDetail, readUnnotifiedBonuses, sendBonusNotified } from './details.ts'
import { revokeAccount, type LogoutRetryPolicy } from './logout.ts'
import { PasswordThrottle, LocalPasswordLimit } from './password-throttle.ts'
import { AccountDirectory, DirectoryError } from './directory.ts'
import { brokerEmailAccount, redeemBrokerTicket, type BrokerIdentity } from './auth-broker.ts'
import { authorizationUrl, redeemOAuth, type OAuthClient, type OAuthProvider } from './oauth.ts'
import { AccountUnauthorizedError, PlatformAuthError, platformHeaders, platformOrigin, browserUrl, requestPlatform, initialization, exchange, loginOrigin } from './protocol.ts'

const KEY = credentialKey('cantilune-account-platform', 'default')
const DEVICE = credentialKey('cantilune-account-platform', 'device')
const grant = z.object({
  version: z.literal(1), token: z.string().min(1), issuer: z.url(),
  kind: z.enum(['platform', 'identity']).optional(),
})
const IDENTITY_ISSUER = 'http://127.0.0.1'
const device = z.object({ id: z.uuid() })

/** Deployment-specific platform and request deadlines. */
export interface Config {
  /** Platform origin serving auth-api and browser pages. */
  platformOrigin?: string
  /** Native desktop identity for Host API and embedded Platform requests; null identifies the client as web. */
  desktopPlatform?: 'darwin' | 'win32' | null
  /** Optional frontend deployment selector for embedded Usage and Top-up pages. */
  embeddedPageDist?: string
  /** Exact HTTP(S) origin allowed to receive account tokens for inference and files. */
  inferenceOrigin?: string
  /** Allow HTTP only on loopback for the development Mock. */
  allowLoopbackHttp?: boolean
  /** Map authorization and completion pages to platformOrigin for private development proxies. */
  rewriteBrowserOrigin?: boolean
  /** Host-only headers sent exclusively to platformOrigin; account authorization cannot be overridden. */
  requestHeaders?: Record<string, string>
  /** Overrides for profile, balance and embedded Platform requests; Cookie pairs merge by name. Logout retains requestHeaders. */
  accountRequestHeaders?: Record<string, string>
  /** Deadline for each platform HTTP request. */
  requestTimeoutMs?: number
  /** Deadline for recharge-wallet queries; timeout returns a failed balance outcome. */
  balanceTimeoutMs?: number
  /** Additional logout attempts after the first request fails, at most five. */
  logoutMaxRetries?: number
  /** Delay before the first logout retry; each later delay doubles. */
  logoutRetryDelayMs?: number
  /** Upper bound for the entire local attempt, even if the server advertises a longer TTL. */
  attemptTimeoutMs?: number
  /** Maximum incorrect passwords per local address before the window closes. */
  passwordMaxFailures?: number
  /** Local password admission window in milliseconds. */
  passwordWindowMs?: number
  /** Maximum addresses tracked by the local password throttle. */
  passwordTrackedAddresses?: number
  /** HTTPS origin that holds Google and GitHub client secrets. Empty keeps provider proof on this Host. */
  authBrokerOrigin?: string
  /** Google OAuth client id. Empty disables that provider when no broker is configured. */
  googleClientId?: string
  /** Optional Google client secret for a confidential client. */
  googleClientSecret?: string
  /** GitHub OAuth client id. Empty disables that provider. */
  githubClientId?: string
  /** GitHub OAuth client secret. Required when the client id is set. */
  githubClientSecret?: string
  /** Apple Services ID. Empty disables that provider. */
  appleClientId?: string
  /** Apple team id used to sign the client secret. */
  appleTeamId?: string
  /** Apple key id used to sign the client secret. */
  appleKeyId?: string
  /** Apple private key, PEM. */
  applePrivateKey?: string
}
/** Validated deployment choices. */
export const Config = Schema.object({
  platformOrigin: Schema.string().default('https://platform.deepseek.com'),
  desktopPlatform: Schema.union([Schema.const('darwin'), Schema.const('win32'), Schema.const(null)]).default(null),
  embeddedPageDist: Schema.string().default(''),
  inferenceOrigin: Schema.string().default('https://api.deepseek.com'),
  allowLoopbackHttp: Schema.boolean().default(false),
  rewriteBrowserOrigin: Schema.boolean().default(false),
  requestHeaders: Schema.dict(Schema.string().role('secret')).default({}),
  accountRequestHeaders: Schema.dict(Schema.string().role('secret')).default({}),
  requestTimeoutMs: Schema.number().min(1).max(120_000).default(30_000),
  balanceTimeoutMs: Schema.number().min(1).max(120_000).default(30_000),
  logoutMaxRetries: Schema.number().min(0).max(5).step(1).default(5),
  logoutRetryDelayMs: Schema.number().min(1).max(60_000).default(1_000),
  attemptTimeoutMs: Schema.number().min(1).max(3_600_000).default(600_000),
  passwordMaxFailures: Schema.number().min(1).max(50).step(1).default(5),
  passwordWindowMs: Schema.number().min(1_000).max(3_600_000).step(1).default(30_000),
  passwordTrackedAddresses: Schema.number().min(1).max(10_000).step(1).default(256),
  authBrokerOrigin: Schema.string().default(''),
  googleClientId: Schema.string().default(''),
  googleClientSecret: Schema.string().role('secret').default(''),
  githubClientId: Schema.string().default(''),
  githubClientSecret: Schema.string().role('secret').default(''),
  appleClientId: Schema.string().default(''),
  appleTeamId: Schema.string().default(''),
  appleKeyId: Schema.string().default(''),
  applePrivateKey: Schema.string().role('secret').default(''),
})

class BrowserProofDenied extends Error {}

class BrowserExchangeTimeout extends PlatformAuthError {
  constructor() { super('no-response') }
}

interface Attempt {
  locale: 'en_US' | 'zh_CN'
  clientHeaders: Record<string, string>
  view: SignInAttemptView
  controller: AbortController
  done: Promise<void>
  running: Promise<void>
  origin: string
  loginSource: 'web' | 'desktop'
  disposeCallback?: () => Promise<void>
  callback?: ServerResponse
  initialProfile?: { token: string; value: AccountDetails['profile'] }
  completionUrl?: string
  /** Provider proof that runs before the platform grant, when this attempt started from OAuth. */
  oauth?: { provider: OAuthProvider; intent: 'login' | 'register' }
  /** Directory user to activate once the platform grant commits. */
  pendingUserId?: string
}

/** The platform implementation owns login state and its opaque stored grant. */
export class PlatformAccount extends CantiluneAccount {
  static inject = ['credentials', 'authorization']
  static Config = Config
  private readonly origin: string
  private readonly embeddedPageDist: string
  private readonly inferenceOrigin: string
  private readonly rewriteBrowserOrigin: boolean
  private readonly platform: 'darwin' | 'win32' | null
  private readonly requestHeaders: Record<string, string>
  private readonly accountRequestHeaders: Record<string, string>
  private readonly requestTimeout: number
  private readonly balanceTimeout: number
  private readonly attemptTimeout: number
  private readonly authBrokerOrigin: string
  private readonly logoutPolicy: LogoutRetryPolicy
  private readonly logoutLifetime = new AbortController()
  private readonly revocations = new Set<Promise<void>>()
  private attempt: Attempt | undefined
  private readonly listeners = new Set<(identityOnly: boolean) => void>()
  /**
   * Latest ready profile read and the grant token it was read with. Binding the token keeps a
   * cached identity from answering for a credential that has since changed.
   */
  private lastProfile: { readonly token: string; readonly profile: Extract<AccountDetails['profile'], { status: 'ready' }> } | undefined
  private detailsLifetime = new AbortController()
  private closed = false
  private removing: Promise<AccountView> | undefined
  private expired = false
  private oauthRequest: Attempt['oauth'] | undefined
  private readonly users: AccountDirectory
  private readonly passwordThrottle: PasswordThrottle
  private readonly oauthClients: Record<OAuthProvider, OAuthClient>

  /** @param ctx - Host with authorization and credentials services. @param config - deployment options. */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx)
    installAccountTaskCancellation(ctx)
    this.users = new AccountDirectory(ctx.credentials)
    const resolved = Config(config)
    this.passwordThrottle = new PasswordThrottle(resolved.passwordMaxFailures, resolved.passwordWindowMs, resolved.passwordTrackedAddresses)
    this.oauthClients = {
      google: { clientId: resolved.googleClientId, clientSecret: resolved.googleClientSecret, teamId: '', keyId: '', privateKey: '' },
      github: { clientId: resolved.githubClientId, clientSecret: resolved.githubClientSecret, teamId: '', keyId: '', privateKey: '' },
      apple: {
        clientId: resolved.appleClientId, clientSecret: '', teamId: resolved.appleTeamId,
        keyId: resolved.appleKeyId, privateKey: resolved.applePrivateKey,
      },
    }
    this.embeddedPageDist = resolved.embeddedPageDist
    this.origin = platformOrigin(resolved.platformOrigin, resolved.allowLoopbackHttp)
    const inference = new URL(resolved.inferenceOrigin)
    if (!['http:', 'https:'].includes(inference.protocol) || inference.username || inference.password
      || inference.pathname !== '/' || inference.search || inference.hash) {
      throw new Error('account: inferenceOrigin must be an HTTP(S) origin without credentials, path, query or fragment')
    }
    this.inferenceOrigin = inference.origin
    this.rewriteBrowserOrigin = resolved.rewriteBrowserOrigin
    this.platform = resolved.desktopPlatform
    this.requestHeaders = platformHeaders(resolved.requestHeaders)
    const accountHeaders = platformHeaders(resolved.accountRequestHeaders)
    this.accountRequestHeaders = { ...this.requestHeaders, ...accountHeaders }
    if (accountHeaders.cookie !== undefined) {
      this.accountRequestHeaders.cookie = mergePlatformCookies(this.requestHeaders.cookie ?? '', accountHeaders.cookie)
    }
    this.requestTimeout = resolved.requestTimeoutMs
    this.balanceTimeout = resolved.balanceTimeoutMs
    this.attemptTimeout = resolved.attemptTimeoutMs
    this.authBrokerOrigin = httpsOrigin(resolved.authBrokerOrigin)
    this.logoutPolicy = {
      maxRetries: resolved.logoutMaxRetries, delayMs: resolved.logoutRetryDelayMs, requestTimeoutMs: this.requestTimeout,
    }
    ctx.authorization.registerFlow({
      key: KEY, label: 'Cantilune', methods: [{ id: 'browser', label: 'Cantilune' }],
      run: (session) => {
        const attempt = this.attempt
        if (attempt === undefined) return Promise.reject(new PlatformAuthError('protocol'))
        attempt.running = this.run(session, attempt)
        return attempt.running
      },
    })
    ctx.on('credentials/record-updated', (key) => {
      if (key !== KEY) return
      this.invalidateDetails()
      this.changed()
    })
    ctx.effect(() => async () => {
      this.closed = true
      this.logoutLifetime.abort()
      this.invalidateDetails()
      const active = this.attempt
      if (active !== undefined) {
        if (active.view.phase !== 'committing') active.controller.abort()
        await active.done
      }
      await this.removing
      await Promise.all(this.revocations)
      this.changed()
    }, 'account: active attempt lifetime')
  }

  async [Service.init](): Promise<void> {
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record === undefined) return
    if (record.kind !== 'grant') throw new PlatformAuthError('storage')
    const parsed = grant.safeParse(record.payload)
    if (!parsed.success) throw new PlatformAuthError('storage')
    if (parsed.data.kind === 'identity' || parsed.data.issuer === this.origin) return
    await this.ctx.credentials.deleteRecord(KEY)
  }

  override async getState(): Promise<AccountView> {
    const record = await this.ctx.credentials.readRecord(KEY)
    const parsed = record?.kind === 'grant' ? grant.safeParse(record.payload) : undefined
    if (record !== undefined && (record.kind !== 'grant' || !parsed?.success)) {
      throw new PlatformAuthError('storage')
    }
    const attempt = this.attempt?.view ?? null
    return {
      status: record === undefined ? 'signed-out' : 'credential-stored',
      ...(record === undefined && this.expired ? { expired: true } : {}),
      ...(parsed?.success && this.inferenceToken(parsed.data) !== undefined ? { hasPlatformGrant: true } : {}),
      // Credential removal can notify watchers before sign-out finishes clearing the attempt.
      attempt: record === undefined && attempt?.phase === 'succeeded' ? null : attempt,
      links: { usageUrl: new URL('/usage', this.origin).href, topUpUrl: new URL('/top_up', this.origin).href },
    }
  }

  override async getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentGrant(lifetime)
    const person = await this.users.active()
    if (person !== undefined && this.detailsLifetime === lifetime) {
      const value: AccountDetails['profile'] = {
        status: 'ready', value: {
          id: person.id as AccountUserId,
          name: person.displayName || person.name,
          contact: person.email,
          avatarUrl: person.displayAvatar || person.picture || null,
        },
      }
      if (stored !== null) this.cacheProfile(stored.token, value)
      return value
    }
    if (stored === null || lifetime.signal.aborted) return null
    const result = await this.getDetail('profile', this.detailHeaders(client), { lifetime, stored })
    if (this.detailsLifetime !== lifetime) return null
    if (result !== null) this.cacheProfile(stored.token, result)
    if (result?.status !== 'failed') return result
    // Only this same grant's last ready read may stand in for a failed refresh.
    const cached = this.lastProfile?.token === stored.token ? this.lastProfile.profile : undefined
    return cached ?? result
  }

  override sessionVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>> {
    return this.users.visibleSessions(ids)
  }

  override noteSession(id: string): Promise<void> {
    return this.users.noteSession(id)
  }

  override async updateLocalProfile(name: string | null | undefined, avatar: string | null | undefined): Promise<AccountDetails['profile'] | null> {
    const person = await this.users.active()
    if (person === undefined) return null
    const updated = await this.users.updateLocalProfile(person.id, name, avatar)
    this.invalidateDetails()
    this.changed()
    return {
      status: 'ready', value: {
        id: updated.id as AccountUserId,
        name: updated.displayName || updated.name,
        contact: updated.email,
        avatarUrl: updated.displayAvatar || updated.picture,
      },
    }
  }

  override async getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentCredential(lifetime)
    if (lifetime.signal.aborted) return null
    if (stored?.kind === 'identity') return { status: 'not-provided' }
    if (stored === null) return await this.users.active() === undefined ? null : { status: 'failed' }
    return this.getDetail('balance', this.detailHeaders(client), { lifetime, stored })
  }

  override async getUnnotifiedBonuses(client: AccountClientMetadata): Promise<AccountBonusBatch | null> {
    const lifetime = this.detailsLifetime
    const headers = this.detailHeaders(client)
    const stored = await this.readCurrentGrant(lifetime)
    if (stored === null) return null
    const accountId = await this.currentAccountId(lifetime, stored, headers)
    if (accountId === null) return null
    try {
      const bonuses = await readUnnotifiedBonuses(this.origin, stored.token,
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(this.requestTimeout)]), headers)
      return { accountId, bonuses }
    } catch (error) {
      if (error instanceof AccountUnauthorizedError) {
        if (this.detailsLifetime === lifetime) await this.expireCredential(stored.token, lifetime)
        return null
      }
      throw error
    }
  }

  override async ackBonusNotified(accountId: AccountUserId, orderId: AccountBonusOrderId, client: AccountClientMetadata): Promise<boolean> {
    const lifetime = this.detailsLifetime
    const headers = this.detailHeaders(client)
    const stored = await this.readCurrentGrant(lifetime)
    if (stored === null) return false
    const current = await this.currentAccountId(lifetime, stored, headers)
    if (current === null || current !== accountId) return false
    try {
      await sendBonusNotified(this.origin, stored.token, orderId,
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(this.requestTimeout)]), headers)
      return true
    } catch (error) {
      if (error instanceof AccountUnauthorizedError) {
        if (this.detailsLifetime === lifetime) await this.expireCredential(stored.token, lifetime)
        return false
      }
      throw error
    }
  }

  /**
   * Resolve the profile identity bound to one captured grant, within that grant's credential lifetime.
   * @param lifetime - credential lifetime the grant was captured under; a change discards the result.
   * @param stored - captured grant; the identity query never re-reads a newer credential.
   * @param headers - client identity headers of the calling operation.
   * @returns the account identity, or null while signed out or after the credential changed.
   */
  private async currentAccountId(lifetime: AbortController, stored: z.infer<typeof grant>,
    headers: Record<string, string>): Promise<AccountUserId | null> {
    // A profile already read for this same captured grant names the account, so a bonus read or
    // acknowledgement reuses it instead of issuing another current query.
    if (this.lastProfile?.token === stored.token) return this.identityOf(this.lastProfile.profile)
    const details = await this.getDetail('profile', headers, { lifetime, stored })
    if (details === null) return null
    if (details.status === 'failed') {
      // The query named no identity, and the cache is empty or belongs to another grant.
      throw new PlatformAuthError('network')
    }
    this.cacheProfile(stored.token, details)
    return this.identityOf(details)
  }

  /**
   * Cache one ready profile against the grant token it was read with, so identity reuse cannot cross
   * a credential change. A stable ID that first appears or changes notifies identity-enabled watch consumers, so
   * identity consumers re-read getPlatformSession; repeated IDs stay silent.
   * @param token - grant the profile was read with.
   * @param profile - profile outcome to record when it carries account data.
   */
  private cacheProfile(token: string, profile: AccountDetails['profile']): void {
    if (profile.status !== 'ready') return
    // Identity publishers re-read the session snapshot; wake them only when the stable ID changes.
    const previous = this.lastProfile?.profile.value.id || null
    this.lastProfile = { token, profile }
    if (previous !== (profile.value.id || null)) this.changed(true)
  }

  /**
   * @param profile - ready profile projected for the UI.
   * @returns the account identity it names.
   * @throws PlatformAuthError when the profile carries no stable Platform id, which cannot isolate notices.
   */
  private identityOf(profile: Extract<AccountDetails['profile'], { status: 'ready' }>): AccountUserId {
    if (profile.value.id === null) throw new PlatformAuthError('protocol')
    return profile.value.id
  }

  private async getDetail<K extends keyof AccountDetails>(field: K, headers: Record<string, string>,
    captured: { lifetime: AbortController; stored: z.infer<typeof grant> }): Promise<AccountDetails[K] | null> {
    const { lifetime, stored } = captured
    // The caller captured the grant before this query; a disposed credential cannot use it.
    /* v8 ignore next */
    if (lifetime.signal.aborted) return null
    if (field === 'profile' && this.attempt?.initialProfile?.token === stored.token) {
      const initial = this.attempt.initialProfile.value
      delete this.attempt.initialProfile
      return initial as AccountDetails[K]
    }
    try {
      const details = await readAccountDetail(field, this.origin, stored.token,
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(field === 'balance' ? this.balanceTimeout : this.requestTimeout)]), headers)
      return this.detailsLifetime !== lifetime ? null : details
    } catch (_unauthorized) {
      // readAccountDetail exposes only authenticated credential rejection failures.
      if (this.detailsLifetime === lifetime) await this.expireCredential(stored.token, lifetime)
      return null
    }
  }

  /** Deployment account headers plus the client identity headers derived from one call's metadata. */
  private detailHeaders(client: AccountClientMetadata): Record<string, string> {
    return { ...this.accountRequestHeaders, ...platformClientHeaders(this.platform, client) }
  }

  override async rejectToken(token: string): Promise<void> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentGrant(lifetime)
    if (stored?.token !== token || this.detailsLifetime !== lifetime) return
    await this.expireCredential(token, lifetime)
  }

  private async expireCredential(token: string, lifetime: AbortController): Promise<void> {
    this.removing ??= (async () => {
      if (this.attempt !== undefined) await this.cancelSignIn(this.attempt.view.id)
      const record = await this.ctx.credentials.readRecord(KEY)
      if (this.closed || this.detailsLifetime !== lifetime || record?.kind !== 'grant') return this.getState()
      const current = grant.parse(record.payload)
      if (current.token !== token || current.issuer !== this.origin) return this.getState()
      this.expired = true
      try { await this.ctx.credentials.deleteRecord(KEY) }
      catch (error) { this.expired = false; throw error }
      this.ctx.emit('cantilune-account/session-expired')
      this.attempt = undefined
      this.ctx.emit('cantilune-account/signed-out')
      this.changed()
      return this.getState()
    })().finally(() => { this.removing = undefined })
    await this.removing
  }

  override async getDeviceIdentity(): Promise<{ deviceId?: string; userId?: AccountUserId; osVersion: string }> {
    const [record, session] = await Promise.all([
      this.ctx.credentials.readRecord(DEVICE),
      this.getPlatformSession(),
    ])
    const parsed = record?.kind === 'grant' ? device.safeParse(record.payload) : undefined
    return {
      ...parsed?.success ? { deviceId: parsed.data.id } : {},
      ...session?.userId == null ? {} : { userId: session.userId },
      osVersion: deviceOsVersion(),
    }
  }

  override async getPlatformSession(): Promise<PlatformSession | null> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentGrant(lifetime)
    if (stored === null || lifetime.signal.aborted) return null
    // Deployment headers only; the consuming client adds the identity of its own UI.
    const requestHeaders = { ...this.accountRequestHeaders }
    // Identity comes from the profile read for this same grant; an unknown ID requires disposable
    // browser storage. A replaced credential never publishes the account its predecessor named.
    return { origin: this.origin, token: stored.token,
      userId: this.lastProfile?.token === stored.token ? this.lastProfile.profile.value.id || null : null,
      ...(this.embeddedPageDist ? { embeddedPageDist: this.embeddedPageDist } : {}),
      requestHeaders }
  }

  private async readCurrentGrant(lifetime: AbortController): Promise<z.infer<typeof grant> | null> {
    const credential = await this.readCurrentCredential(lifetime)
    return credential?.kind === 'identity' ? null : credential
  }

  private async readCurrentCredential(lifetime: AbortController): Promise<z.infer<typeof grant> | null> {
    if (this.closed) return null
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record === undefined || lifetime.signal.aborted) return null
    if (record.kind !== 'grant') throw new PlatformAuthError('storage')
    const parsed = grant.safeParse(record.payload)
    if (!parsed.success) throw new PlatformAuthError('storage')
    // A private origin override must never forward a grant issued by another environment.
    if (parsed.data.kind !== 'identity' && parsed.data.issuer !== this.origin) throw new PlatformAuthError('protocol')
    return parsed.data
  }

  override async resolveToken(url: string): Promise<string | undefined> {
    if (this.closed || this.removing !== undefined) return undefined
    const destination = new URL(url)
    if (destination.origin !== this.inferenceOrigin || destination.username || destination.password) return undefined
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record === undefined) return undefined
    if (record.kind !== 'grant') throw new PlatformAuthError('storage')
    const result = grant.safeParse(record.payload)
    if (!result.success) throw new PlatformAuthError('storage')
    return this.inferenceToken(result.data)
  }

  private inferenceToken(credential: z.infer<typeof grant>): string | undefined {
    if (this.closed || this.removing !== undefined || credential.kind === 'identity' || credential.token.startsWith('dsh_identity_')) return undefined
    // Development grants cannot authenticate production model or file requests.
    const issuer = new URL(credential.issuer)
    if (credential.token.startsWith('dsh_mock_')) return undefined
    if (this.inferenceOrigin === 'https://api.deepseek.com') {
      if (['localhost', '127.0.0.1', '[::1]'].includes(issuer.hostname)) return undefined
    } else if (issuer.origin !== this.origin) return undefined
    return credential.token
  }

  override async register(_client: AccountClientMetadata, _callbackOrigin: string, _loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    if (this.authBrokerOrigin !== '') return this.commitIdentity((await this.remoteAccount('register', email, password)).id)
    const user = await this.directoryUser(() => this.users.register(email, password))
    return this.commitIdentity(user.id)
  }

  override async requestPasswordReset(email: string): Promise<{ readonly sent: true; readonly cooldownSeconds: number }> {
    if (this.authBrokerOrigin) {
      await this.brokerReset('/email/request-reset', { email })
    } else {
      const key = process.env.CANTILUNE_RESET_EMAIL_API_KEY, from = process.env.CANTILUNE_RESET_EMAIL_FROM
      if (!key || !from) throw new Error('Password recovery email is not configured.')
      const code = await this.users.issueReset(email)
      if (code) {
        try { await sendResetMail(key, from, email.trim().toLowerCase(), code) }
        catch (error) { await this.users.cancelReset(code); throw error }
      }
    }
    return { sent: true, cooldownSeconds: resetPolicy.cooldown / 1000 }
  }

  override async resetPassword(token: string, password: string): Promise<{ readonly reset: true }> {
    if (this.authBrokerOrigin) await this.brokerReset('/email/reset', { token: token.trim(), password })
    else await this.users.resetPassword(token, password)
    return { reset: true }
  }

  private async brokerReset(path: '/email/request-reset' | '/email/reset', body: Record<string, string>): Promise<void> {
    const response = await fetch(new URL(path, this.authBrokerOrigin), { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(this.requestTimeout), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!response.ok) throw new Error(response.status === 400 ? 'Invalid address, code or password.' : 'Password recovery is unavailable.')
    const receipt: unknown = await response.json()
    const key = path === '/email/reset' ? 'reset' : 'sent'
    if (!receipt || typeof receipt !== 'object' || Reflect.get(receipt, key) !== true) throw new Error('Invalid recovery receipt.')
  }

  override async signInWithPassword(_client: AccountClientMetadata, _callbackOrigin: string, _loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    if (this.authBrokerOrigin !== '') return this.commitIdentity((await this.remoteAccount('login', email, password)).id)
    try {
      const user = await this.directoryUser(() => this.localPassword(email, () => this.users.login(email, password)))
      return await this.commitIdentity(user.id)
    } catch (error) {
      if (!(error instanceof LocalPasswordLimit)) throw error
      return { ...await this.getState(), passwordRetryAfterSeconds: error.retryAfterSeconds }
    }
  }

  override async startOAuth(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', provider: AccountOAuthProvider, intent: AccountAuthIntent): Promise<AccountView> {
    this.oauthRequest = { provider, intent }
    try { return await this.startSignIn(client, callbackOrigin, loginSource) }
    catch (error) {
      this.oauthRequest = undefined
      throw error
    }
  }

  override async startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView> {
    const oauth = this.oauthRequest
    this.oauthRequest = undefined
    if (this.removing !== undefined) await this.removing
    const origin = loginOrigin(callbackOrigin)
    if (this.closed) throw new PlatformAuthError('protocol')
    if (this.attempt !== undefined && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(this.attempt.view.phase)) {
      return this.getState()
    }
    const previous = this.attempt
    if (previous !== undefined) {
      await previous.done
      // Disposal can close the provider while the previous attempt settles.
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- close can run during the await.
      if (this.closed) throw new PlatformAuthError('protocol')
      if (this.attempt !== previous) return this.getState()
    }
    const attempt: Attempt = {
      origin, loginSource,
      ...oauth === undefined ? {} : { oauth },
      locale: platformWireLocale(client.locale),
      clientHeaders: platformClientHeaders(this.platform, client),
      view: { id: randomUUID() as SignInAttemptId, phase: 'initializing' },
      controller: new AbortController(), done: Promise.resolve(), running: Promise.resolve(),
    }
    this.attempt = attempt
    attempt.done = this.ctx.authorization.begin({
      key: KEY, signal: attempt.controller.signal,
      interaction: { notify: () => undefined, prompt: () => Promise.reject(new PlatformAuthError('protocol')) },
    }).then((outcome) => {
      this.update(attempt, { phase: outcome.status === 'authorized' ? 'succeeded' : 'cancelled' })
      if (outcome.status === 'authorized' && attempt.completionUrl !== undefined) {
        attempt.callback?.writeHead(302, { location: attempt.completionUrl, 'cache-control': 'no-store' }).end()
      } else endWithResult(attempt.callback, attempt.locale, outcome.status === 'authorized' ? 'done' : 'denied')
    }).catch((error: unknown) => {
      if (error instanceof BrowserProofDenied) {
        this.update(attempt, { phase: 'cancelled' })
        endWithResult(attempt.callback, attempt.locale, 'denied')
        return
      }
      const code = error instanceof PlatformAuthError ? error.code : 'protocol'
      console.error('[cantilune-account] sign-in failed', { errorCode: code })
      this.update(attempt, { phase: code === 'expired' ? 'expired' : 'failed', errorCode: code })
      this.finishFailedCallback(attempt, code === 'expired' ? 'expired' : error instanceof BrowserExchangeTimeout ? 'timeout' : 'failed')
    }).then(async () => {
      // begin() may report cancellation before the HTTP work observes its signal.
      await attempt.running.catch(() => undefined)
      if (attempt.callback !== undefined) {
        await streamPromises.finished(attempt.callback, { cleanup: true }).catch(() => undefined)
      }
      await attempt.disposeCallback?.()
    })
    this.changed()
    return this.getState()
  }

  override async cancelSignIn(id: SignInAttemptId): Promise<AccountView> {
    const attempt = this.attempt
    if (attempt?.view.id === id) {
      if (attempt.view.phase !== 'committing') {
        attempt.controller.abort()
        this.ctx.authorization.cancel(KEY)
      }
      await attempt.done
    }
    return this.getState()
  }

  override signOut(client: AccountClientMetadata): Promise<AccountView> {
    this.removing ??= (async () => {
      if (this.closed) throw new PlatformAuthError('protocol')
      await this.users.clearActive()
      if (this.attempt !== undefined) await this.cancelSignIn(this.attempt.view.id)
      const record = await this.ctx.credentials.readRecord(KEY)
      if (record !== undefined) {
        if (record.kind !== 'grant') throw new PlatformAuthError('storage')
        const parsed = grant.safeParse(record.payload)
        if (!parsed.success) throw new PlatformAuthError('storage')
        const local = parsed.data.kind === 'identity'
        if (!local && parsed.data.issuer !== this.origin) throw new PlatformAuthError('protocol')
        await this.ctx.credentials.deleteRecord(KEY)
        if (!local) this.revoke(parsed.data.token, platformClientHeaders(this.platform, client))
      }
      this.attempt = undefined
      this.expired = false
      this.ctx.emit('cantilune-account/signed-out')
      this.changed()
      return this.getState()
    })().finally(() => { this.removing = undefined })
    return this.removing
  }

  override async *watch(signal: AbortSignal, includeIdentityChanges = false): AsyncIterable<AccountView> {
    let dirty = true
    let wake: (() => void) | undefined
    const wakeUp = (): void => { dirty = true; wake?.() }
    const changed = (identityOnly: boolean): void => { if (!identityOnly || includeIdentityChanges) wakeUp() }
    this.listeners.add(changed)
    signal.addEventListener('abort', wakeUp, { once: true })
    try {
      while (!this.closed && !signal.aborted) {
        if (dirty) { dirty = false; yield await this.getState(); continue }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      this.listeners.delete(changed)
      signal.removeEventListener('abort', wakeUp)
    }
  }

  private revoke(token: string, headers: Record<string, string>): void {
    if (this.closed) return
    const revocation = revokeAccount(this.origin, token, this.logoutPolicy,
      this.logoutLifetime.signal, { ...this.requestHeaders, ...headers }).finally(() => { this.revocations.delete(revocation) })
    this.revocations.add(revocation)
  }

  private invalidateDetails(): void {
    this.lastProfile = undefined
    this.detailsLifetime.abort()
    this.detailsLifetime = new AbortController()
  }

  private changed(identityOnly = false): void { for (const listener of this.listeners) listener(identityOnly) }

  private update(attempt: Attempt, value: Partial<SignInAttemptView>): void {
    const { authorizeUrl: _url, ...rest } = attempt.view
    attempt.view = { ...rest, ...value }
    this.changed()
  }

  private async run(session: AuthorizationSession, attempt: Attempt): Promise<void> {
    const webServer = this.ctx.get('webServer')
    if (webServer === undefined) throw new PlatformAuthError('protocol')
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    let authorizeId: string | undefined
    const gate: { state: string; code: ReturnType<typeof Promise.withResolvers<string>>; hold: boolean } = {
      state, code: Promise.withResolvers<string>(), hold: true,
    }
    // Callback requests may precede initialization settlement; the rejection is observed immediately.
    const observe = (promised: Promise<string>): void => { void promised.catch(() => undefined) }
    observe(gate.code.promise)
    const deadline = new AbortController()
    let expiresAt = Date.now() + this.attemptTimeout
    const signal = AbortSignal.any([session.signal, deadline.signal])
    let timer = setTimeout(() =>{  deadline.abort() }, this.attemptTimeout)
    const abort = (): void => { gate.code.reject(new PlatformAuthError('expired')) }
    signal.addEventListener('abort', abort, { once: true })
    let claimed = false
    let browserDenied = false
    const acceptCallback = (fields: URLSearchParams, res: ServerResponse): void => {
      const receivedState = fields.get('state') ?? ''
      const code = fields.get('code')
      const error = fields.get('error')
      const denied = error === 'access_denied' && fields.getAll('error').length === 1 && code === null
      const accepted = code !== null && code !== '' && fields.getAll('code').length === 1 && error === null
      if (fields.getAll('state').length !== 1 || !sameState(receivedState, gate.state) || (!accepted && !denied)) {
        res.writeHead(400, { 'cache-control': 'no-store' }).end(); return
      }
      if (signal.aborted || attempt.view.phase !== 'waiting-browser' || claimed || attempt.callback !== undefined) {
        res.writeHead(410, { 'cache-control': 'no-store' }).end(); return
      }
      claimed = true
      if (!accepted) {
        browserDenied = true
        attempt.callback = res
        gate.code.reject(new BrowserProofDenied())
        return
      }
      if (gate.hold) attempt.callback = res
      else res.writeHead(204, { 'cache-control': 'no-store' }).end()
      gate.code.resolve(code)
    }
    try {
      attempt.disposeCallback = this.ctx.effect(() => webServer.register({
        kind: 'exact', path: '/oauth/callback', handler: (req, res) => {
          let url: URL
          try { url = new URL(req.url ?? '/', 'http://127.0.0.1') }
          catch { res.writeHead(400, { 'cache-control': 'no-store' }).end(); return }
          if (url.pathname !== '/oauth/callback') { res.writeHead(400, { 'cache-control': 'no-store' }).end(); return }
          if (req.method === 'GET') {
            acceptCallback(url.searchParams, res)
            return
          }
          if (req.method !== 'POST') { res.writeHead(400, { 'cache-control': 'no-store' }).end(); return }
          void readForm(req).then((form) => {
            acceptCallback(form, res)
          }).catch(() => {
            // The form reader fails before any response bytes are written.
            res.writeHead(400, { 'cache-control': 'no-store' }).end()
          })
        },
      }), 'account: browser callback')
      signal.throwIfAborted()
      if (attempt.oauth !== undefined) {
        const oauth = attempt.oauth
        if (this.brokerProvider(oauth.provider)) await this.proveBroker(attempt, oauth, gate, signal)
        else if (this.oauthConfigured(oauth.provider)) await this.proveProvider(attempt, oauth, gate, signal, observe)
        else await this.proveLocal(attempt, oauth, gate.state, signal)
        // Both proofs assign the directory user before they return.
        /* v8 ignore next */
        if (attempt.pendingUserId === undefined) throw new PlatformAuthError('protocol')
        await this.users.activate(attempt.pendingUserId)
        const existing = await this.ctx.credentials.readRecord(KEY)
        const parsed = existing?.kind === 'grant' ? grant.safeParse(existing.payload) : undefined
        const keepPlatform = parsed?.success === true && parsed.data.kind !== 'identity' && parsed.data.issuer === this.origin
        await session.commit(keepPlatform && existing !== undefined ? existing : {
          kind: 'grant',
          payload: { version: 1, token: `dsh_identity_${randomUUID()}`, issuer: IDENTITY_ISSUER, kind: 'identity' },
        })
        this.expired = false
        return
      }
      const redirectUri = `${attempt.origin}/oauth/callback`
      const init = initialization.safeParse(await this.request('auth_init', {
        code_challenge: challenge, code_challenge_method: 'S256', state, redirect_uri: redirectUri, locale: attempt.locale,
        login_source: attempt.loginSource,
      }, signal, attempt.clientHeaders), { reportInput: true })
      if (!init.success) this.rejectPayload('auth_init', init.error)
      const authorizeUrl = browserUrl(init.data.authorize_url, this.origin, '/dsh/authorize', this.rewriteBrowserOrigin)
      authorizeId = init.data.authorize_id
      signal.throwIfAborted()
      const now = Date.now()
      expiresAt = Math.min(expiresAt, now + init.data.expires_in * 1000)
      const remaining = expiresAt - now
      if (remaining <= 0) { deadline.abort(); signal.throwIfAborted() }
      clearTimeout(timer)
      timer = setTimeout(() =>{  deadline.abort() }, remaining)
      this.update(attempt, { phase: 'waiting-browser', authorizeUrl, expiresAt })
      const receivedCode = await gate.code.promise
      signal.throwIfAborted()
      this.update(attempt, { phase: 'exchanging' })
      const deviceRecord = await this.ctx.credentials.modifyRecord(DEVICE, current => Promise.resolve(current === undefined
        ? { kind: 'grant', payload: { id: randomUUID() } } : undefined))
      if (deviceRecord?.kind !== 'grant') throw new PlatformAuthError('storage')
      const identity = device.parse(deviceRecord.payload)
      const result = exchange.safeParse(await this.request('auth_exchange', {
        code: receivedCode, code_verifier: verifier, redirect_uri: redirectUri,
        device_id: identity.id, device_model: `${platform()}-${arch()}`, os_version: deviceOsVersion(),
      }, signal, attempt.clientHeaders), { reportInput: true })
      if (!result.success) this.rejectPayload('auth_exchange', result.error)
      const completionUrl = new URL(browserUrl(result.data.authorized_url, this.origin, '/dsh/authorized', this.rewriteBrowserOrigin))
      completionUrl.searchParams.set('login_source', attempt.loginSource)
      attempt.completionUrl = completionUrl.href
      if (Date.now() >= expiresAt) deadline.abort()
      signal.throwIfAborted()
      if (result.data.user != null) {
        try { attempt.initialProfile = { token: result.data.token, value: { status: 'ready', value: profile(result.data.user) } } }
        catch {
          // Invalid optional user data falls back to current without discarding a valid authorization.
        }
      }
      this.update(attempt, { phase: 'committing' })
      clearTimeout(timer)
      try { await session.commit({ kind: 'grant', payload: { version: 1, token: result.data.token, issuer: this.origin } }) }
      catch { throw new PlatformAuthError('storage') }
      this.expired = false
    } catch (error) {
      if (deadline.signal.aborted) throw new PlatformAuthError('expired')
      throw error
    } finally {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- abort and browser denial arrive while sign-in is awaited.
      if ((signal.aborted || browserDenied) && authorizeId !== undefined) this.cancelRequest(authorizeId, verifier, attempt.clientHeaders)
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      // begin() settles the browser response and removes only this attempt’s route.
    }
  }

  private localPassword<T>(email: string, check: () => Promise<T>): Promise<T> {
    const address = email.trim().toLowerCase()
    if (address.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(address)) return check()
    return this.passwordThrottle.run(address, check, error => error instanceof DirectoryError && error.code === 'rejected')
  }

  private async directoryUser(load: () => Promise<{ id: string }>): Promise<{ id: string }> {
    try { return await load() }
    catch (error) {
      if (error instanceof LocalPasswordLimit) throw error
      if (error instanceof DirectoryError) throw new PlatformAuthError(error.code === 'storage' ? 'storage' : 'protocol')
      throw new PlatformAuthError('protocol')
    }
  }

  private async commitIdentity(userId: string): Promise<AccountView> {
    if (this.attempt !== undefined && ['succeeded', 'failed', 'expired', 'cancelled'].includes(this.attempt.view.phase)) {
      this.attempt = undefined
    }
    await this.users.activate(userId)
    const existing = await this.ctx.credentials.readRecord(KEY)
    const parsed = existing?.kind === 'grant' ? grant.safeParse(existing.payload) : undefined
    const keepPlatform = parsed?.success === true && parsed.data.kind !== 'identity' && parsed.data.issuer === this.origin
    if (!keepPlatform) {
      await this.ctx.credentials.modifyRecord(KEY, () => Promise.resolve({
        kind: 'grant',
        payload: { version: 1, token: `dsh_identity_${randomUUID()}`, issuer: IDENTITY_ISSUER, kind: 'identity' },
      }))
    }
    this.expired = false
    this.invalidateDetails()
    this.changed()
    return this.getState()
  }

  private async remoteAccount(action: 'register' | 'login', email: string, password: string): Promise<{ id: string }> {
    let proved: { id: string; email: string; name: string }
    try { proved = await brokerEmailAccount(this.authBrokerOrigin, action, email, password, AbortSignal.timeout(this.requestTimeout)) }
    catch (error) { throw new PlatformAuthError(error instanceof Error && error.message === 'oauth: storage' ? 'storage' : 'protocol') }
    return this.directoryUser(() => this.users.admitRemote(proved.id, proved.email, proved.name))
  }

  private brokerProvider(provider: AccountOAuthProvider): boolean {
    return this.authBrokerOrigin !== '' && provider !== 'apple'
  }

  private async proveBroker(attempt: Attempt, oauth: NonNullable<Attempt['oauth']>,
    gate: { state: string; code: ReturnType<typeof Promise.withResolvers<string>>; hold: boolean },
    signal: AbortSignal): Promise<void> {
    const url = new URL('/oauth/start', this.authBrokerOrigin)
    url.searchParams.set('provider', oauth.provider)
    url.searchParams.set('state', gate.state)
    url.searchParams.set('return_origin', attempt.origin)
    this.update(attempt, { phase: 'waiting-browser', authorizeUrl: url.href })
    const ticket = await gate.code.promise
    signal.throwIfAborted()
    let identity: BrokerIdentity
    try { identity = await redeemBrokerTicket(this.authBrokerOrigin, ticket, gate.state, signal) }
    catch { throw new PlatformAuthError('protocol') }
    if (identity.provider !== oauth.provider) throw new PlatformAuthError('protocol')
    const user = await this.directoryUser(() => this.users.admitProvider(oauth.provider, identity.subject, identity.email, identity.name, identity.picture ?? ''))
    attempt.pendingUserId = user.id
  }

  private oauthConfigured(provider: AccountOAuthProvider): boolean {
    const client = this.oauthClients[provider]
    if (client.clientId === '') return false
    if (provider === 'github' && client.clientSecret === '') return false
    if (provider === 'apple' && (client.teamId === '' || client.keyId === '' || client.privateKey === '')) return false
    return true
  }

  private async proveLocal(attempt: Attempt, oauth: NonNullable<Attempt['oauth']>, state: string, signal: AbortSignal): Promise<void> {
    const url = new URL('/oauth/local', attempt.origin)
    url.searchParams.set('provider', oauth.provider)
    url.searchParams.set('state', state)
    const posted = Promise.withResolvers<string>()
    const abort = (): void => { posted.reject(new PlatformAuthError('expired')) }
    /* v8 ignore next -- proveLocal is only entered while the attempt is still running */
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    let processing = false
    const remove = this.ctx.get('webServer')?.register({
      kind: 'exact', path: '/oauth/local', handler: (req, res) => {
        if (req.method === 'POST' && (processing || attempt.callback !== undefined || signal.aborted)) {
          res.writeHead(409, { 'cache-control': 'no-store' }).end()
          return
        }
        if (req.method === 'POST') processing = true
        void this.handleLocalSignIn(req, res, attempt, oauth.provider, state, posted, signal).catch(() => {
          // A form read that fails before a response still needs a status line.
          /* v8 ignore next -- a handler that already wrote its status cannot write another */
          if (!res.headersSent) res.writeHead(400, { 'cache-control': 'no-store' }).end()
        }).finally(() => { if (req.method === 'POST') processing = false })
      },
    })
    const previous = attempt.disposeCallback
    attempt.disposeCallback = async () => {
      signal.removeEventListener('abort', abort)
      /* v8 ignore next -- the loopback route exists whenever this attempt started */
      remove?.()
      await previous?.()
    }
    this.update(attempt, { phase: 'waiting-browser', authorizeUrl: url.href })
    attempt.pendingUserId = await posted.promise
  }

  private async handleLocalSignIn(req: IncomingMessage, res: ServerResponse, attempt: Attempt, provider: OAuthProvider,
    state: string, posted: ReturnType<typeof Promise.withResolvers<string>>, signal: AbortSignal): Promise<void> {
    /* v8 ignore next -- the web server supplies the request URL */
    const url = new URL(req.url === undefined ? '/' : req.url, 'http://127.0.0.1')
    const locale = attempt.locale
    if (req.method === 'GET') {
      if (url.searchParams.get('provider') !== provider || !sameState(url.searchParams.get('state'), state)) {
        res.writeHead(400, { 'cache-control': 'no-store' }).end(); return
      }
      const nonce = randomBytes(16).toString('base64url')
      res.writeHead(200, localFormHeaders(nonce)).end(localSignInPage(provider, state, locale, nonce))
      return
    }
    if (req.method !== 'POST') { res.writeHead(400, { 'cache-control': 'no-store' }).end(); return }
    const form = await readForm(req)
    if (!sameState(form.get('state'), state) || form.get('provider') !== provider) {
      res.writeHead(400, { 'cache-control': 'no-store' }).end(); return
    }
    try {
      const email = form.get('email')
      const password = form.get('password')
      const address = email ?? ''
      const user = await this.localPassword(address, () => this.users.admitPassword(provider, address, password ?? ''))
      if (signal.aborted) { endWithResult(res, locale, 'expired'); return }
      attempt.callback = res
      posted.resolve(user.id)
    } catch (error) {
      if (error instanceof LocalPasswordLimit) {
        const nonce = randomBytes(16).toString('base64url')
        res.writeHead(429, localFormHeaders(nonce, { 'retry-after': String(error.retryAfterSeconds) }))
          .end(localSignInPage(provider, state, locale, nonce, 'limited'))
        return
      }
      const code = error instanceof DirectoryError ? error.code : 'storage'
      const nonce = randomBytes(16).toString('base64url')
      res.writeHead(400, localFormHeaders(nonce)).end(localSignInPage(provider, state, locale, nonce, code))
    }
  }

  private oauthClient(provider: AccountOAuthProvider): OAuthClient {
    return this.oauthClients[provider]
  }

  private async proveProvider(attempt: Attempt, oauth: NonNullable<Attempt['oauth']>,
    gate: { state: string; code: ReturnType<typeof Promise.withResolvers<string>>; hold: boolean },
    signal: AbortSignal, observe: (promised: Promise<string>) => void): Promise<void> {
    const client = this.oauthClient(oauth.provider)
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const platformState = gate.state
    gate.state = randomBytes(32).toString('base64url')
    gate.hold = false
    const redirectUri = `${attempt.origin}/oauth/callback`
    this.update(attempt, { phase: 'waiting-browser', authorizeUrl: authorizationUrl(oauth.provider, client, redirectUri, gate.state, challenge) })
    const providerCode = await gate.code.promise
    signal.throwIfAborted()
    let identity: { subject: string; email: string; name: string }
    try { identity = await redeemOAuth(oauth.provider, client, redirectUri, providerCode, verifier, signal) }
    catch { throw new PlatformAuthError('protocol') }
    const user = await this.directoryUser(() => this.users.admitProvider(oauth.provider, identity.subject, identity.email, identity.name))
    attempt.pendingUserId = user.id
    gate.state = platformState
    gate.hold = true
    gate.code = Promise.withResolvers<string>()
    observe(gate.code.promise)
  }

  private rejectPayload(stage: string, error: z.ZodError): never {
    console.error('[cantilune-account] payload rejected', {
      stage, issues: error.issues.map(issue => ({
        path: issue.path, code: issue.code,
        receivedType: issue.input === null ? 'null' : Array.isArray(issue.input) ? 'array' : typeof issue.input,
      })),
    })
    throw new PlatformAuthError('protocol')
  }

  private cancelRequest(authorizeId: string, verifier: string, headers: Record<string, string>): void {
    if (this.closed) return
    const cancellation = this.request('auth_cancel', { authorize_id: authorizeId, code_verifier: verifier },
      this.logoutLifetime.signal, headers).then(() => undefined, () => {
      // Remote cancellation failures never reverse local cancellation or expose verifier diagnostics.
    }).finally(() => { this.revocations.delete(cancellation) })
    this.revocations.add(cancellation)
  }

  private async request(method: string, body: unknown, signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.requestTimeout)
    try {
      return await requestPlatform(this.origin, method, body, AbortSignal.any([signal, timeout]), { ...this.requestHeaders, ...headers })
    } catch (error) {
      if (method === 'auth_exchange' && error instanceof PlatformAuthError && timeout.aborted && !signal.aborted) {
        throw new BrowserExchangeTimeout()
      }
      throw error
    }
  }

  private finishFailedCallback(attempt: Attempt, reason: LocalResult): void {
    endWithResult(attempt.callback, attempt.locale, attempt.loginSource === 'web' && reason === 'failed' ? 'web-failed' : reason)
  }
}
export default PlatformAccount

function httpsOrigin(value: string): string {
  if (value === '') return ''
  let url: URL
  try { url = new URL(value) } catch { throw new Error('account: authBrokerOrigin must be an HTTPS origin') }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('account: authBrokerOrigin must be an HTTPS origin')
  }
  return url.origin
}

/** OS identification shared by login and credential-free identity reads. */
function deviceOsVersion(): string {
  return `${platform()} ${release()}`
}

function sameState(received: string | null, expected: string): boolean {
  if (received === null || Buffer.byteLength(received) !== Buffer.byteLength(expected)) return false
  return timingSafeEqual(Buffer.from(received), Buffer.from(expected))
}

function localPageHeaders(): Record<string, string> {
  return { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => {
    if (char === '&') return '&amp;'
    if (char === '<') return '&lt;'
    if (char === '>') return '&gt;'
    return '&quot;'
  })
}

/**
 * Page chrome shared by the loopback sign-in form and result pages: the design lab's palette in both color schemes,
 * a centered card, 13px type, 32px controls, and accent-filled primary buttons.
 */
const LOCAL_PAGE_STYLE = `
    :root { color-scheme: light dark; --bg: #fafaff; --card: #ffffff; --ink: #171b27; --ink-2: #3f465c; --ink-3: #575e74; --line: #d5dcf7; --line-soft: #e2e7ff;
      --accent: #9157d4; --accent-hover: #8147c3; --on-accent: #fffbff; --danger: #a80710; --danger-bg: #ffedea; --ok: #005f39; --ok-bg: #c1ffd5;
      --field: color-mix(in srgb, var(--ink) 6%, transparent); --field-hover: color-mix(in srgb, var(--ink) 9%, transparent); }
    @media (prefers-color-scheme: dark) { :root { --bg: #131723; --card: #191d29; --ink: #eef0ff; --ink-2: #bfc6e0; --ink-3: #99a0b9; --line: #3f465c; --line-soft: #293044;
      --accent-hover: #a167e5; --danger: #ffb4ab; --danger-bg: #690005; --ok: #77daa1; --ok-bg: #003920; } }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--ink);
      font: 13px/20px "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; -webkit-font-smoothing: antialiased; }
    main { width: min(100%, 380px); padding: 32px 28px 28px; border-radius: 16px; background: var(--card); box-shadow: 0 0 0 1px var(--line-soft), 0 24px 48px -16px rgb(0 0 0 / 0.18); }
    .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; font-size: 15px; line-height: 24px; font-weight: 600; letter-spacing: -0.005em; }
    .mark { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--accent); color: var(--on-accent); font-size: 14px; font-weight: 600; }
    h1 { margin: 0; font-size: 22px; line-height: 30px; font-weight: 600; letter-spacing: -0.015em; }
    p { margin: 8px 0 0; color: var(--ink-2); font-size: 14px; line-height: 22px; }
    p.problem { padding: 8px 12px; border-radius: 8px; background: var(--danger-bg); color: var(--danger); font-size: 13px; line-height: 20px; }
    form { display: flex; flex-direction: column; gap: 14px; margin-top: 20px; }
    label { display: flex; flex-direction: column; gap: 6px; font-weight: 500; }
    input { height: 36px; padding: 0 12px; border: 0; border-radius: 8px; background: var(--field); color: var(--ink); font: inherit; font-size: 14px; font-weight: 400; }
    input:hover { background: var(--field-hover); }
    input:focus { outline: 0; box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent); }
    button, .action { display: inline-flex; align-items: center; justify-content: center; height: 36px; padding: 0 16px; border: 0; border-radius: 8px; background: var(--accent); color: var(--on-accent);
      font: inherit; font-size: 14px; font-weight: 500; text-decoration: none; cursor: pointer; box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.18); }
    button:hover, .action:hover { background: var(--accent-hover); }
    button:focus-visible, .action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    button.secondary, .action.secondary { background: transparent; color: var(--ink); box-shadow: 0 0 0 1px var(--line); }
    button.secondary:hover, .action.secondary:hover { background: var(--field); }
    @media (prefers-reduced-motion: no-preference) { input, button { transition: background 100ms, box-shadow 100ms; } }`

/** Brand row shared by the loopback pages. */
const LOCAL_PAGE_BRAND = '<div class="brand"><span class="mark" aria-hidden="true">C</span>Cantilune</div>'

function localSignInPage(provider: OAuthProvider, state: string, locale: 'en_US' | 'zh_CN', nonce: string, error?: DirectoryError['code'] | 'limited'): string {
  escapeHtml('&<>"')
  const zh = locale === 'zh_CN'
  const title = zh ? `使用 ${providerName(provider)} 继续` : `Continue with ${providerName(provider)}`
  const problem = error === 'limited' ? (zh ? '尝试次数过多，请稍后重试。' : 'Too many attempts. Try again later.')
    : error === 'rejected' ? (zh ? '邮箱或密码不正确。' : 'That email or password is incorrect.')
      : error === 'invalid' ? (zh ? '请填写有效的邮箱，密码至少 8 位。' : 'Enter a valid email and a password of at least 8 characters.')
        : error === 'conflict' ? (zh ? '这个邮箱已经绑定了另一个账号。' : 'That email is already linked to another account.')
          : error === undefined ? '' : (zh ? '暂时无法保存，请重试。' : 'Could not save the account. Try again.')
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)}</title><style nonce="${nonce}">${LOCAL_PAGE_STYLE}</style></head>`
    + `<body><main>${LOCAL_PAGE_BRAND}<h1>${escapeHtml(title)}</h1>${problem === '' ? '' : `<p class="problem" role="alert">${escapeHtml(problem)}</p>`}`
    + `<form method="post"><label>${zh ? '邮箱' : 'Email'} <input name="email" type="email" autocomplete="username" required></label>`
    + `<label>${zh ? '密码' : 'Password'} <input name="password" type="password" autocomplete="current-password" required minlength="8"></label>`
    + `<input type="hidden" name="state" value="${escapeHtml(state)}">`
    + `<input type="hidden" name="provider" value="${escapeHtml(provider)}">`
    + `<button type="submit">${zh ? '继续' : 'Continue'}</button></form></main></body></html>`
}

/** Headers for a sign-in form page: no scripts, one nonce-bound style, and posts only back to the loopback origin. */
function localFormHeaders(nonce: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...localPageHeaders(),
    ...extra,
    'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'`,
  }
}

/** Outcome shown by the loopback result page; both outcomes tell the user the tab is finished. */
type LocalResult = 'done' | 'failed' | 'web-failed' | 'expired' | 'denied' | 'timeout'

/**
 * Loopback result page. It tries `window.close()` once on load (browsers allow it only for script-opened tabs),
 * and keeps a visible "close this tab" instruction for tabs that refuse.
 * @param locale - Platform wire locale.
 * @param result - sign-in outcome to describe.
 * @param nonce - CSP nonce for the inline script and style.
 * @returns complete HTML document.
 */
function localResultPage(locale: 'en_US' | 'zh_CN', result: LocalResult, nonce: string): string {
  const zh = locale === 'zh_CN'
  const ok = result === 'done'
  const title = ok ? (zh ? '登录完成' : 'Sign-in is complete')
    : result === 'expired' ? (zh ? '登录链接已过期' : 'Sign-in link expired')
      : result === 'denied' ? (zh ? '登录已取消' : 'Sign-in was cancelled')
        : result === 'timeout' ? (zh ? '登录超时' : 'Sign-in timed out')
          : (zh ? '登录未完成' : 'Sign-in did not finish')
  const body = result === 'expired' ? (zh ? '登录链接已过期，请回到 Cantilune 重新登录。' : 'This sign-in link expired. Return to Cantilune to start again.')
    : result === 'denied' ? (zh ? '登录已取消。' : 'Sign-in was cancelled.')
      : result === 'timeout' ? (zh ? '登录请求超时，请回到 Cantilune 重试。' : 'Sign-in timed out. Return to Cantilune to retry.')
        : result === 'web-failed'
          ? (zh ? '登录失败，请关闭此标签页并在原页面重试。' : 'Sign-in failed. Close this tab and try again in the original tab.')
          : ok ? (zh ? 'Cantilune 已经准备好了。' : 'Cantilune is ready.')
            : (zh ? '请回到 Cantilune 重试，或添加 API Key。' : 'Return to Cantilune to try again or add an API Key.')
  const hint = zh ? '现在可以关闭此窗口并返回 Cantilune。' : 'You can close this window and return to Cantilune.'
  const close = zh ? '关闭窗口' : 'Close window'
  const template = process.env.DSH_DESKTOP_AUTH_RETURN_TEMPLATE
  if (template && result !== 'web-failed') {
    const variables = {
      lang: zh ? 'zh-CN' : 'en', title: ok ? zh ? '登录成功' : 'Signed in' : title, body: ok ? hint : body,
      hint: ok ? '' : hint, close, return: zh ? '回到 Cantilune' : 'Return to Cantilune', nonce, outcome: ok ? 'success' : result,
    }
    return readFileSync(template, 'utf8').replace(/\{\{(lang|title|body|hint|close|return|nonce|outcome)\}\}/gu,
      (_, key: keyof typeof variables) => escapeHtml(variables[key]))
  }
  const mark = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ok ? 'm5 12 4 4 10-10' : 'm7 7 10 10m0-10L7 17'}"/></svg>`
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)}</title><style nonce="${nonce}">${LOCAL_PAGE_STYLE}
    main { text-align: center; } .brand { justify-content: center; } .result { display: grid; place-items: center; width: 52px; height: 52px; margin: 0 auto 16px; border-radius: 16px; color: ${ok ? 'var(--ok)' : 'var(--danger)'}; background: ${ok ? 'var(--ok-bg)' : 'var(--danger-bg)'}; }
    p.hint { color: var(--ink-3); font-size: 13px; line-height: 20px; } button { margin-top: 20px; }
  </style></head><body><main role="status">${LOCAL_PAGE_BRAND}<div class="result">${mark}</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>
    <p class="hint">${escapeHtml(hint)}</p><button type="button" id="close" class="secondary">${escapeHtml(close)}</button></main>
    <script nonce="${nonce}">window.close();document.getElementById('close').onclick=function(){window.close()}</script></body></html>`
}

/** @param locale - Platform wire locale. @param result - sign-in outcome. @returns the page and its headers with a fresh CSP nonce. */
function localResponse(locale: 'en_US' | 'zh_CN', result: LocalResult): { headers: Record<string, string>; page: string } {
  const nonce = randomBytes(16).toString('base64url')
  return {
    headers: {
      ...localPageHeaders(),
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'`,
    },
    page: localResultPage(locale, result, nonce),
  }
}

/** Write the loopback result page to a held callback. @param res - callback, if any. @param locale - locale. @param result - outcome. */
function endWithResult(res: ServerResponse | undefined, locale: 'en_US' | 'zh_CN', result: LocalResult): void {
  if (res === undefined) return
  const { headers, page } = localResponse(locale, result)
  res.writeHead(200, headers).end(page)
}

function providerName(provider: OAuthProvider): string {
  if (provider === 'github') return 'GitHub'
  if (provider === 'apple') return 'Apple'
  return 'Google'
}

/** Read one small form body from an OAuth provider that posts the callback. */
async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of req) {
    const value: unknown = chunk
    if (typeof value !== 'string' && !(value instanceof Uint8Array)) throw new Error('account: callback')
    const bytes = typeof value === 'string' ? Buffer.from(value) : value
    size += bytes.byteLength
    if (size > 8_192) throw new Error('account: callback')
    chunks.push(bytes)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}
