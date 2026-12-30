/** Platform PKCE account provider; browser approval never bypasses local cancellation. */
import { resetPolicy, sendResetMail } from './password-recovery.ts'
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@moonweaveai/orsus-host-webserver'
import { arch, platform, release } from 'node:os'
import { promises as streamPromises } from 'node:stream'
import { Context, Service } from '@moonweaveai/cordis'
import Schema from '@moonweaveai/schemastery'
import { z } from 'zod'
import { OrsusAccount, installAccountTaskCancellation, mergePlatformCookies, platformClientHeaders, platformWireLocale, type AccountAuthIntent, type AccountBonusBatch, type AccountBonusOrderId, type AccountClientMetadata, type AccountCoordinationProbeResult, type AccountCoordinationServerView, type AccountDetails, type AccountOAuthProvider, type AccountProviderCapability, type AccountUserId, type AccountView, type ActiveAccountIdentity, type ConfigureOAuthClientInput, type PlatformSession, type SetCoordinationServerInput, type SignInAttemptId, type SignInAttemptView } from '@moonweaveai/orsus-account'
import { credentialKey } from '@moonweaveai/orsus-credentials'
import type { AuthorizationSession } from '@moonweaveai/orsus-authorization'
import { profile, readAccountDetail, readUnnotifiedBonuses, sendBonusNotified } from './details.ts'
import { revokeAccount, type LogoutRetryPolicy } from './logout.ts'
import { PasswordThrottle, LocalPasswordLimit } from './password-throttle.ts'
import { AccountDirectory, DirectoryError } from './directory.ts'
import { brokerEmailAccount, redeemBrokerSession, type BrokerEmailAccount, type BrokerIdentity } from './auth-broker.ts'
import { authorizationUrl, pollGitHubDeviceToken, redeemOAuth, requestGitHubDeviceCode, verifyProviderToken, type GitHubDeviceCode, type OAuthClient, type OAuthIdentity, type OAuthProvider } from './oauth.ts'
import { pollRelayOAuth, prepareRelayOAuth, RelayOAuthError, type PreparedRelayOAuth } from './oauth-relay.ts'
import { AccountUnauthorizedError, PlatformAuthError, platformHeaders, platformOrigin, browserUrl, requestPlatform, initialization, exchange, loginOrigin } from './protocol.ts'
import {
  StandalonePkceFlow,
  parseStandaloneLocale,
  parseStandaloneMode,
  parseStandaloneOAuthProvider,
  parseStandaloneTheme,
  renderStandaloneAuthorizePage,
} from './standalone-auth.ts'

const KEY = credentialKey('orsus-account-platform', 'default')
const DEVICE = credentialKey('orsus-account-platform', 'device')
const OAUTH_CLIENTS_KEY = credentialKey('orsus-account-platform', 'oauth-clients')
const COORDINATION_SERVER_KEY = credentialKey('orsus-account-platform', 'coordination-server')
const HUB_SESSION_KEY = credentialKey('orsus-account-platform', 'hub-session')
const DEFAULT_OFFICIAL_COORDINATION_HUB_ORIGIN = 'https://auth.moonweaveai.org'
const storedCoordinationServer = z.object({
  version: z.literal(1),
  mode: z.enum(['official', 'self-hosted']),
  customOrigin: z.string(),
})
const storedHubSession = z.object({
  version: z.literal(1),
  origin: z.string().min(1),
  hubToken: z.string().min(1),
  userId: z.string().min(1),
})
const LEGACY_CREDENTIAL_SLOTS = [
  [credentialKey('cantilune-account-platform', 'identity'), credentialKey('orsus-account-platform', 'identity')],
  [credentialKey('cantilune-account-platform', 'default'), KEY],
  [credentialKey('cantilune-account-platform', 'device'), DEVICE],
  [credentialKey('cantilune-account-platform', 'oauth-clients'), OAUTH_CLIENTS_KEY],
] as const
const storedOAuthClient = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().optional(),
})
const storedOAuthClients = z.object({
  version: z.literal(1),
  google: storedOAuthClient.optional(),
  github: storedOAuthClient.optional(),
})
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
  /** Official Coordination Hub origin for account auth and Space sync. Empty keeps local-only defaults in tests. */
  coordinationHubOrigin?: string
  /** HTTPS origin that holds Google and GitHub client secrets. Empty keeps provider proof on this Host. */
  authBrokerOrigin?: string
  /** First-party HTTPS OAuth relay origin for one-click Google and GitHub sign-in. Empty disables the relay. */
  oauthRelayOrigin?: string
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
  platformOrigin: Schema.string().default(''),
  desktopPlatform: Schema.union([Schema.const('darwin'), Schema.const('win32'), Schema.const(null)]).default(null),
  embeddedPageDist: Schema.string().default(''),
  inferenceOrigin: Schema.string().default(''),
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
  coordinationHubOrigin: Schema.string().default(''),
  authBrokerOrigin: Schema.string().default(''),
  oauthRelayOrigin: Schema.string().default(''),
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
  /** Active GitHub device-code authorization polling state. */
  deviceFlow?: { provider: 'github'; clientId: string; code: GitHubDeviceCode; expiresAt: number }
  /** Directory user to activate once the platform grant commits. */
  pendingUserId?: string
}

/** The platform implementation owns login state and its opaque stored grant. */
export class PlatformAccount extends OrsusAccount {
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
  private readonly officialHubOrigin: string
  private readonly authBrokerOrigin: string
  private readonly oauthRelayOrigin: string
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
  private currentPrincipalScope: string | null = null
  private oauthRequest: Attempt['oauth'] | undefined
  private deviceFlowRequest: Attempt['deviceFlow'] | undefined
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
    this.origin = resolved.platformOrigin === '' ? '' : platformOrigin(resolved.platformOrigin, resolved.allowLoopbackHttp)
    if (resolved.inferenceOrigin === '') {
      this.inferenceOrigin = ''
    } else {
      const inference = new URL(resolved.inferenceOrigin)
      if (!['http:', 'https:'].includes(inference.protocol) || inference.username || inference.password
        || inference.pathname !== '/' || inference.search || inference.hash) {
        throw new Error('account: inferenceOrigin must be an HTTP(S) origin without credentials, path, query or fragment')
      }
      this.inferenceOrigin = inference.origin
    }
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
    this.authBrokerOrigin = httpsOrigin(resolved.authBrokerOrigin, 'authBrokerOrigin')
    this.officialHubOrigin = resolved.coordinationHubOrigin !== ''
      ? coordinationOrigin(resolved.coordinationHubOrigin, 'coordinationHubOrigin')
      : this.authBrokerOrigin
    this.oauthRelayOrigin = httpsOrigin(resolved.oauthRelayOrigin, 'oauthRelayOrigin')
    this.logoutPolicy = {
      maxRetries: resolved.logoutMaxRetries, delayMs: resolved.logoutRetryDelayMs, requestTimeoutMs: this.requestTimeout,
    }
    ctx.authorization.registerFlow({
      key: KEY, label: 'Orsus', methods: [{ id: 'browser', label: 'Orsus' }],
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

  private async migrateLegacyCredentialRecords(): Promise<void> {
    for (const [legacyKey, currentKey] of LEGACY_CREDENTIAL_SLOTS) {
      const existing = await this.ctx.credentials.readRecord(currentKey)
      if (existing !== undefined) continue
      const legacy = await this.ctx.credentials.readRecord(legacyKey)
      if (legacy === undefined) continue
      await this.ctx.credentials.modifyRecord(currentKey, current => Promise.resolve(current ?? legacy))
    }
  }

  async [Service.init](): Promise<void> {
    await this.migrateLegacyCredentialRecords()
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record !== undefined) {
      if (record.kind !== 'grant') throw new PlatformAuthError('storage')
      const parsed = grant.safeParse(record.payload)
      if (!parsed.success) throw new PlatformAuthError('storage')
      if (parsed.data.kind !== 'identity' && (this.origin === '' || parsed.data.issuer !== this.origin)) {
        await this.ctx.credentials.deleteRecord(KEY)
      }
    }
    await this.syncPrincipalScope()
  }

  override async getState(): Promise<AccountView> {
    const record = await this.ctx.credentials.readRecord(KEY)
    const parsed = record?.kind === 'grant' ? grant.safeParse(record.payload) : undefined
    if (record !== undefined && (record.kind !== 'grant' || !parsed?.success)) {
      throw new PlatformAuthError('storage')
    }
    const [google, github, apple, coordinationServer] = await Promise.all([
      this.providerCapability('google'),
      this.providerCapability('github'),
      this.providerCapability('apple'),
      this.getCoordinationServerView(),
    ])
    const attempt = this.attempt?.view ?? null
    return {
      status: record === undefined ? 'signed-out' : 'credential-stored',
      ...(record === undefined && this.expired ? { expired: true } : {}),
      ...(parsed?.success && this.inferenceToken(parsed.data) !== undefined ? { hasPlatformGrant: true } : {}),
      providers: { google, github, apple },
      coordinationServer,
      // Credential removal can notify watchers before sign-out finishes clearing the attempt.
      attempt: record === undefined && attempt?.phase === 'succeeded' ? null : attempt,
      links: this.origin === ''
        ? { usageUrl: '', topUpUrl: '' }
        : { usageUrl: new URL('/usage', this.origin).href, topUpUrl: new URL('/top_up', this.origin).href },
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
          handle: person.handle,
          avatarUrl: person.displayAvatar || person.picture || null,
          providers: person.providers,
        },
      }
      if (stored !== null) this.cacheProfile(stored.token, value)
      return value
    }
    if (stored === null || lifetime.signal.aborted || this.origin === '') return null
    const result = await this.getDetail('profile', this.detailHeaders(client), { lifetime, stored })
    if (this.detailsLifetime !== lifetime) return null
    const hadProfile = this.lastProfile?.token === stored.token
    if (result !== null) this.cacheProfile(stored.token, result)
    if (!hadProfile && result?.status === 'ready' && result.value.id !== null) {
      await this.emitIdentityChanged()
    }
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

  override workspaceVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>> {
    return this.users.visibleWorkspaces(ids)
  }

  override noteWorkspace(id: string): Promise<void> {
    return this.users.noteWorkspace(id)
  }

  override async getActiveIdentity(): Promise<ActiveAccountIdentity | null> {
    const person = await this.users.active()
    if (person !== undefined) {
      return {
        userId: person.id as AccountUserId,
        email: person.email,
        name: person.displayName || person.name,
        handle: person.handle,
        avatarUrl: person.displayAvatar || person.picture || null,
        providers: person.providers,
        verified: true,
      }
    }
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentGrant(lifetime)
    if (stored === null || lifetime.signal.aborted || this.origin === '') return null
    const prof = this.lastProfile?.token === stored.token
      ? this.lastProfile.profile
      : this.attempt?.initialProfile?.token === stored.token
        ? this.attempt.initialProfile.value
        : undefined
    if (prof?.status !== 'ready' || prof.value.id === null) return null
    return {
      userId: prof.value.id,
      email: prof.value.contact ?? `${prof.value.id}@orsus.account`,
      name: prof.value.name ?? prof.value.contact ?? 'Orsus User',
      avatarUrl: prof.value.avatarUrl ?? null,
      providers: [],
      verified: true,
    }
  }

  override hasRegisteredAccounts(): Promise<boolean> {
    return this.users.hasUsers()
  }

  override principalScope(): string | null {
    return this.currentPrincipalScope
  }

  override async configureOAuthProvider(input: ConfigureOAuthClientInput): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (input.provider !== 'google' && input.provider !== 'github') throw new PlatformAuthError('protocol')
    const clientId = input.clientId.trim()
    const clientSecret = input.clientSecret?.trim() ?? ''
    await this.ctx.credentials.modifyRecord(OAUTH_CLIENTS_KEY, (current) => {
      const parsed = current?.kind === 'grant' ? storedOAuthClients.safeParse(current.payload) : undefined
      const base = parsed?.success ? { ...parsed.data } : { version: 1 as const }
      if (clientId === '') {
        Reflect.deleteProperty(base, input.provider)
      } else {
        base[input.provider] = {
          clientId,
          ...(clientSecret === '' ? {} : { clientSecret }),
        }
      }
      return Promise.resolve({ kind: 'grant', payload: base })
    })
    this.changed()
    return this.getState()
  }

  override async signInWithVerifiedToken(provider: 'google' | 'github', token: string): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (provider !== 'google' && provider !== 'github') throw new PlatformAuthError('protocol')
    if (token.trim() === '') throw new PlatformAuthError('protocol')
    let identity: OAuthIdentity
    try {
      identity = await verifyProviderToken(provider, token, AbortSignal.timeout(this.requestTimeout))
    } catch {
      throw new PlatformAuthError('protocol')
    }
    const user = await this.directoryUser(() =>
      this.users.admitProvider(provider, identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? ''),
    )
    return this.commitIdentity(user.id)
  }

  override async startDeviceFlow(provider: 'github', clientId?: string): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (provider !== 'github') throw new PlatformAuthError('protocol')
    if (this.removing !== undefined) await this.removing
    if (this.closed) throw new PlatformAuthError('protocol')
    const effectiveClientId = clientId?.trim() || (await this.resolveOAuthClient('github')).clientId
    if (effectiveClientId === '') throw new PlatformAuthError('oauth-not-configured')
    let code: GitHubDeviceCode
    try {
      code = await requestGitHubDeviceCode(effectiveClientId, AbortSignal.timeout(this.requestTimeout))
    } catch {
      throw new PlatformAuthError('network')
    }
    const expiresAt = Math.min(Date.now() + this.attemptTimeout, Date.now() + code.expiresIn * 1000)
    this.deviceFlowRequest = { provider: 'github', clientId: effectiveClientId, code, expiresAt }
    try {
      return await this.startSignIn(
        { version: '0.0.0', locale: 'en', timezoneOffsetSeconds: 0 },
        'http://127.0.0.1:1',
        'web',
      )
    } catch (error) {
      this.deviceFlowRequest = undefined
      throw error
    }
  }

  override async updateLocalProfile(name: string | null | undefined, avatar: string | null | undefined): Promise<AccountDetails['profile'] | null> {
    const person = await this.users.active()
    if (person === undefined) return null
    const updated = await this.users.updateLocalProfile(person.id, name, avatar)
    this.invalidateDetails()
    await this.emitIdentityChanged()
    this.changed()
    return {
      status: 'ready', value: {
        id: updated.id as AccountUserId,
        name: updated.displayName || updated.name,
        contact: updated.email,
        handle: updated.handle,
        avatarUrl: updated.displayAvatar || updated.picture,
        providers: updated.providers,
      },
    }
  }

  override async setCoordinationServer(input: SetCoordinationServerInput): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (input.mode !== 'official' && input.mode !== 'self-hosted') throw new PlatformAuthError('protocol')
    const existing = await this.readCoordinationServer()
    const rawCustom = input.customOrigin !== undefined ? input.customOrigin.trim() : (existing?.customOrigin ?? '')
    let normalizedCustom = ''
    if (rawCustom !== '') {
      try {
        normalizedCustom = coordinationOrigin(rawCustom, 'customOrigin')
      } catch {
        throw new PlatformAuthError('protocol')
      }
    }
    if (input.mode === 'self-hosted' && normalizedCustom === '') {
      throw new PlatformAuthError('protocol')
    }
    await this.ctx.credentials.modifyRecord(COORDINATION_SERVER_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1 as const, mode: input.mode, customOrigin: normalizedCustom },
    }))
    this.changed()
    return this.getState()
  }

  override async probeCoordinationServer(origin?: string): Promise<AccountCoordinationProbeResult> {
    let targetOrigin: string
    if (origin !== undefined && origin.trim() !== '') {
      try {
        targetOrigin = coordinationOrigin(origin.trim(), 'origin')
      } catch {
        return { ok: false, origin: origin.trim(), error: 'Invalid coordination server URL' }
      }
    } else {
      targetOrigin = (await this.getCoordinationServerView()).effectiveOrigin
    }
    const timeoutMs = Math.min(this.requestTimeout, 3_500)
    const probeUrls = [
      new URL('/.well-known/orsus-coordination', targetOrigin).href,
      new URL('/health', targetOrigin).href,
    ]
    let lastError = 'Unreachable'
    for (const probeUrl of probeUrls) {
      try {
        const response = await fetch(probeUrl, {
          method: 'GET',
          redirect: 'error',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (response.status === 404) {
          lastError = 'HTTP 404'
          continue
        }
        if (!response.ok) {
          return { ok: false, origin: targetOrigin, error: `HTTP ${response.status}` }
        }
        const payload: unknown = await response.json().catch(() => undefined)
        if (typeof payload === 'object' && payload !== null && Reflect.get(payload, 'ok') === true) {
          const version: unknown = Reflect.get(payload, 'version')
          const rawFeatures: unknown = Reflect.get(payload, 'features')
          const features = Array.isArray(rawFeatures)
            ? rawFeatures.filter((item): item is string => typeof item === 'string')
            : undefined
          return {
            ok: true,
            origin: targetOrigin,
            ...(typeof version === 'number' ? { version } : {}),
            ...(features !== undefined ? { features } : {}),
          }
        }
        return { ok: false, origin: targetOrigin, error: 'Invalid coordination hub response' }
      } catch (error) {
        lastError = error instanceof Error ? error.message : 'Network error'
        break
      }
    }
    return { ok: false, origin: targetOrigin, error: lastError }
  }

  override async getCoordinationSession(): Promise<{ readonly origin: string; readonly hubToken: string } | null> {
    if (this.closed) return null
    try {
      const record = await this.ctx.credentials.readRecord(HUB_SESSION_KEY)
      if (record?.kind !== 'grant') return null
      const parsed = storedHubSession.safeParse(record.payload)
      if (!parsed.success) return null
      const active = await this.users.active()
      if (active !== undefined && parsed.data.userId !== active.id) return null
      return { origin: parsed.data.origin, hubToken: parsed.data.hubToken }
    } catch {
      return null
    }
  }

  override async getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentCredential(lifetime)
    if (lifetime.signal.aborted) return null
    if (stored?.kind === 'identity') return { status: 'not-provided' }
    if (stored === null) return await this.users.active() === undefined ? null : { status: 'failed' }
    if (this.origin === '') return { status: 'not-provided' }
    return this.getDetail('balance', this.detailHeaders(client), { lifetime, stored })
  }

  override async getUnnotifiedBonuses(client: AccountClientMetadata): Promise<AccountBonusBatch | null> {
    const lifetime = this.detailsLifetime
    const headers = this.detailHeaders(client)
    const stored = await this.readCurrentGrant(lifetime)
    if (stored === null || this.origin === '') return null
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
    if (stored === null || this.origin === '') return false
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
      this.ctx.emit('orsus-account/session-expired')
      this.attempt = undefined
      await this.syncPrincipalScope()
      this.ctx.emit('orsus-account/signed-out')
      await this.emitIdentityChanged()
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
    if (stored === null || lifetime.signal.aborted || this.origin === '') return null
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
    if (parsed.data.kind !== 'identity' && (this.origin === '' || parsed.data.issuer !== this.origin)) throw new PlatformAuthError('protocol')
    return parsed.data
  }

  override async resolveToken(url: string): Promise<string | undefined> {
    if (this.closed || this.removing !== undefined || this.inferenceOrigin === '') return undefined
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
    if (this.closed || this.removing !== undefined || this.inferenceOrigin === '' || credential.kind === 'identity'
      || credential.token.startsWith('orsus_identity_') || credential.token.startsWith('dsh_identity_')) return undefined
    // Development grants cannot authenticate production model or file requests.
    const issuer = new URL(credential.issuer)
    if (credential.token.startsWith('dsh_mock_')) return undefined
    if (this.inferenceOrigin === 'https://api.deepseek.com') {
      if (['localhost', '127.0.0.1', '[::1]'].includes(issuer.hostname)) return undefined
    } else if (issuer.origin !== this.origin) return undefined
    return credential.token
  }

  override async register(_client: AccountClientMetadata, _callbackOrigin: string, _loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    const broker = await this.activeBrokerOrigin()
    if (broker !== '') return this.commitIdentity((await this.remoteAccount(broker, 'register', email, password)).id)
    const user = await this.directoryUser(() => this.users.register(email, password))
    return this.commitIdentity(user.id)
  }

  override async requestPasswordReset(email: string): Promise<{ readonly sent: true; readonly cooldownSeconds: number }> {
    const broker = await this.activeBrokerOrigin()
    if (broker !== '') {
      await this.brokerReset(broker, '/email/request-reset', { email })
    } else {
      const key = process.env.ORSUS_RESET_EMAIL_API_KEY, from = process.env.ORSUS_RESET_EMAIL_FROM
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
    const broker = await this.activeBrokerOrigin()
    if (broker !== '') await this.brokerReset(broker, '/email/reset', { token: token.trim(), password })
    else await this.users.resetPassword(token, password)
    return { reset: true }
  }

  private async brokerReset(brokerOrigin: string, path: '/email/request-reset' | '/email/reset', body: Record<string, string>): Promise<void> {
    const response = await fetch(new URL(path, brokerOrigin), { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(this.requestTimeout), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!response.ok) throw new Error(response.status === 400 ? 'Invalid address, code or password.' : 'Password recovery is unavailable.')
    const receipt: unknown = await response.json()
    const key = path === '/email/reset' ? 'reset' : 'sent'
    if (!receipt || typeof receipt !== 'object' || Reflect.get(receipt, key) !== true) throw new Error('Invalid recovery receipt.')
  }

  override async signInWithPassword(_client: AccountClientMetadata, _callbackOrigin: string, _loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    const broker = await this.activeBrokerOrigin()
    if (broker !== '') return this.commitIdentity((await this.remoteAccount(broker, 'login', email, password)).id)
    try {
      const user = await this.directoryUser(() => this.localPassword(email, () => this.users.login(email, password)))
      return await this.commitIdentity(user.id)
    } catch (error) {
      if (!(error instanceof LocalPasswordLimit)) throw error
      return { ...await this.getState(), passwordRetryAfterSeconds: error.retryAfterSeconds }
    }
  }

  override async startOAuth(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', provider: AccountOAuthProvider, intent: AccountAuthIntent): Promise<AccountView> {
    loginOrigin(callbackOrigin)
    if (!(await this.brokerProvider(provider)) && !this.relayProvider(provider) && !(await this.oauthConfigured(provider))) {
      if (provider === 'github' && (await this.resolveOAuthClient('github')).clientId !== '') {
        return this.startDeviceFlow('github')
      }
      throw new PlatformAuthError('oauth-not-configured')
    }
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
    const deviceFlow = this.deviceFlowRequest
    this.deviceFlowRequest = undefined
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
    const initialView: SignInAttemptView = deviceFlow !== undefined
      ? {
        id: randomUUID() as SignInAttemptId,
        phase: 'waiting-browser',
        provider: deviceFlow.provider,
        authorizeUrl: deviceFlow.code.verificationUri,
        expiresAt: deviceFlow.expiresAt,
        deviceCode: {
          userCode: deviceFlow.code.userCode,
          verificationUri: deviceFlow.code.verificationUri,
          expiresAt: deviceFlow.expiresAt,
        },
      }
      : {
        id: randomUUID() as SignInAttemptId,
        phase: 'initializing',
        ...(oauth === undefined ? {} : { provider: oauth.provider }),
      }
    const attempt: Attempt = {
      origin, loginSource,
      ...oauth === undefined ? {} : { oauth },
      ...deviceFlow === undefined ? {} : { deviceFlow },
      locale: platformWireLocale(client.locale),
      clientHeaders: platformClientHeaders(this.platform, client),
      view: initialView,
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
      console.error('[orsus-account] sign-in failed', { errorCode: code })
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
        const local = parsed.data.kind === 'identity' || this.origin === ''
        if (!local && parsed.data.issuer !== this.origin) throw new PlatformAuthError('protocol')
        await this.ctx.credentials.deleteRecord(KEY)
        if (!local) this.revoke(parsed.data.token, platformClientHeaders(this.platform, client))
      }
      await this.clearHubSession()
      this.attempt = undefined
      this.expired = false
      await this.syncPrincipalScope()
      this.ctx.emit('orsus-account/signed-out')
      await this.emitIdentityChanged()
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
    const { authorizeUrl: _url, deviceCode: _code, ...rest } = attempt.view
    attempt.view = { ...rest, ...value }
    this.changed()
  }

  private async run(session: AuthorizationSession, attempt: Attempt): Promise<void> {
    if (attempt.deviceFlow !== undefined) {
      await this.runDeviceFlow(session, attempt, attempt.deviceFlow)
      return
    }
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
    let pendingStandaloneOAuth:
      | {
        readonly kind: 'direct'
        readonly provider: 'google' | 'github'
        readonly client: OAuthClient
        readonly redirectUri: string
        readonly verifier: string
        readonly state: string
      }
      | {
        readonly kind: 'broker'
        readonly provider: 'google' | 'github'
        readonly state: string
      }
      | {
        readonly kind: 'relay'
        readonly provider: 'google' | 'github'
        readonly state: string
      }
      | undefined
    let standaloneRelayPoll: AbortController | undefined
    let matchedCallback: 'standalone' | 'oauth' | undefined
    const acceptCallback = (fields: URLSearchParams, res: ServerResponse): void => {
      const receivedState = fields.get('state') ?? ''
      const code = fields.get('code')
      const error = fields.get('error')
      const denied = error === 'access_denied' && fields.getAll('error').length === 1 && code === null
      const accepted = code !== null && code !== '' && fields.getAll('code').length === 1 && error === null
      const isStandaloneOAuth = pendingStandaloneOAuth !== undefined
        && pendingStandaloneOAuth.kind !== 'relay'
        && sameState(receivedState, pendingStandaloneOAuth.state)
      const isPrimaryState = sameState(receivedState, gate.state)
      if (fields.getAll('state').length !== 1 || (!isPrimaryState && !isStandaloneOAuth) || (!accepted && !denied)) {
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
      matchedCallback = isStandaloneOAuth ? 'oauth' : 'standalone'
      if (gate.hold) attempt.callback = res
      else res.writeHead(204, { 'cache-control': 'no-store' }).end()
      gate.code.resolve(code)
    }
    const handleCallbackRequest = (req: IncomingMessage, res: ServerResponse): void => {
      let url: URL
      try { url = new URL(req.url ?? '/', 'http://127.0.0.1') }
      catch { res.writeHead(400, { 'cache-control': 'no-store' }).end(); return }
      if (url.pathname !== '/api/auth/oauth/callback' && url.pathname !== '/oauth/callback') {
        res.writeHead(400, { 'cache-control': 'no-store' }).end(); return
      }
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
    }
    const redirectUri = `${attempt.origin}/oauth/callback`
    const standalone = this.origin === '' && attempt.oauth === undefined
      ? new StandalonePkceFlow({
        state,
        codeChallenge: challenge,
        redirectUri,
        nonce: randomBytes(24).toString('base64url'),
        expiresAt,
      })
      : undefined
    const oauthCallbackUrl = `${attempt.origin}/api/auth/oauth/callback`
    const buildAuthorizeLangUrl = (
      lang: 'en' | 'zh',
      opts: { theme?: 'light' | 'dark'; mode?: 'login' | 'register'; oauthSetupProvider?: 'google' | 'github' },
    ): string => {
      if (standalone === undefined) return '/auth/authorize'
      const params = new URLSearchParams({
        state: standalone.params.state,
        code_challenge: standalone.params.codeChallenge,
        code_challenge_method: 'S256',
        redirect_uri: standalone.params.redirectUri,
        nonce: standalone.params.nonce,
        lang,
      })
      if (opts.theme !== undefined) params.set('theme', opts.theme)
      if (opts.mode === 'register') params.set('mode', 'register')
      if (opts.oauthSetupProvider !== undefined) params.set('oauth_setup', opts.oauthSetupProvider)
      return `/auth/authorize?${params.toString()}`
    }
    const sendStandaloneAuthorizePage = async (
      res: ServerResponse,
      status: number,
      options: {
        locale?: 'en_US' | 'zh_CN'
        theme?: 'light' | 'dark'
        mode?: 'login' | 'register'
        oauthSetupProvider?: 'google' | 'github'
        oauthClientId?: string
        email?: string
        name?: string
        error?: string
        oauthNotice?: string
        extraHeaders?: Record<string, string>
      } = {},
    ): Promise<void> => {
      if (standalone === undefined) { res.writeHead(404, { 'cache-control': 'no-store' }).end(); return }
      const [googleCap, githubCap, googleClient, githubClient] = await Promise.all([
        this.providerCapability('google'),
        this.providerCapability('github'),
        this.resolveOAuthClient('google'),
        this.resolveOAuthClient('github'),
      ])
      const cspNonce = randomBytes(16).toString('base64url')
      const resolvedLocale = options.locale ?? attempt.locale
      const page = renderStandaloneAuthorizePage({
        locale: resolvedLocale,
        state: standalone.params.state,
        nonce: standalone.params.nonce,
        cspNonce,
        callbackUrl: oauthCallbackUrl,
        providers: {
          google: {
            redirectReady: googleCap.mode === 'oauth-pkce' || googleCap.mode === 'broker',
            mode: googleCap.mode,
            ...(googleClient.clientId === '' ? {} : { clientId: googleClient.clientId }),
          },
          github: {
            redirectReady: githubCap.mode === 'oauth-pkce' || githubCap.mode === 'broker',
            mode: githubCap.mode,
            ...(githubClient.clientId === '' ? {} : { clientId: githubClient.clientId }),
          },
        },
        languageUrls: {
          en: buildAuthorizeLangUrl('en', options),
          zh: buildAuthorizeLangUrl('zh', options),
        },
        ...(options.theme === undefined ? {} : { theme: options.theme }),
        ...(options.mode === undefined ? {} : { mode: options.mode }),
        ...(options.oauthSetupProvider === undefined ? {} : { oauthSetupProvider: options.oauthSetupProvider }),
        ...(options.oauthClientId === undefined ? {} : { oauthClientId: options.oauthClientId }),
        ...(options.email === undefined ? {} : { email: options.email }),
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(options.error === undefined ? {} : { error: options.error }),
        ...(options.oauthNotice === undefined ? {} : { oauthNotice: options.oauthNotice }),
      })
      res.writeHead(status, {
        ...localPageHeaders(),
        ...options.extraHeaders,
        'content-security-policy': `default-src 'none'; script-src 'nonce-${cspNonce}'; style-src 'nonce-${cspNonce}'; frame-ancestors 'none'`,
      }).end(page)
    }
    const startStandaloneOAuthRedirect = async (provider: 'google' | 'github', res: ServerResponse): Promise<boolean> => {
      if (await this.oauthConfigured(provider)) {
        const client = await this.resolveOAuthClient(provider)
        const oauthVerifier = randomBytes(32).toString('base64url')
        const oauthChallenge = createHash('sha256').update(oauthVerifier).digest('base64url')
        const oauthState = randomBytes(32).toString('base64url')
        pendingStandaloneOAuth = {
          kind: 'direct',
          provider,
          client,
          redirectUri: oauthCallbackUrl,
          verifier: oauthVerifier,
          state: oauthState,
        }
        const location = authorizationUrl(provider, client, oauthCallbackUrl, oauthState, oauthChallenge)
        res.writeHead(302, { location, 'cache-control': 'no-store' }).end()
        return true
      }
      if (await this.brokerProvider(provider)) {
        const brokerOrigin = await this.activeBrokerOrigin()
        const brokerState = randomBytes(32).toString('base64url')
        pendingStandaloneOAuth = { kind: 'broker', provider, state: brokerState }
        const location = new URL('/oauth/start', brokerOrigin)
        location.searchParams.set('provider', provider)
        location.searchParams.set('state', brokerState)
        location.searchParams.set('return_origin', attempt.origin)
        res.writeHead(302, { location: location.href, 'cache-control': 'no-store' }).end()
        return true
      }
      if (this.relayProvider(provider)) {
        let prepared: PreparedRelayOAuth
        try {
          prepared = await prepareRelayOAuth(
            this.oauthRelayOrigin,
            provider,
            AbortSignal.any([signal, AbortSignal.timeout(this.requestTimeout)]),
          )
        } catch {
          return false
        }
        pendingStandaloneOAuth = { kind: 'relay', provider, state: prepared.state }
        standaloneRelayPoll?.abort()
        const relayPoll = new AbortController()
        standaloneRelayPoll = relayPoll
        const pollSignal = AbortSignal.any([signal, relayPoll.signal])
        void pollRelayOAuth(this.oauthRelayOrigin, provider, prepared.state, prepared.proof, pollSignal)
          .then(async (identity) => {
            if (pollSignal.aborted || claimed || standalone === undefined) return
            const user = await this.directoryUser(() =>
              this.users.admitProvider(provider, identity.subject, identity.email, identity.name, identity.picture ?? ''),
            )
            // oxlint-disable-next-line typescript/no-unnecessary-condition -- abort or callback claim can arrive during admission.
            if (pollSignal.aborted || claimed) return
            claimed = true
            matchedCallback = 'standalone'
            gate.code.resolve(standalone.issueCode(user.id))
          })
          .catch((error: unknown) => {
            if (pollSignal.aborted || claimed) return
            claimed = true
            if (error instanceof RelayOAuthError && error.code === 'denied') {
              browserDenied = true
              gate.code.reject(new BrowserProofDenied())
              return
            }
            const code = error instanceof RelayOAuthError && error.code === 'expired' ? 'expired' : 'protocol'
            gate.code.reject(new PlatformAuthError(code))
          })
        res.writeHead(302, { location: prepared.authorizeUrl, 'cache-control': 'no-store' }).end()
        return true
      }
      return false
    }
    const handleStandaloneAuthorize = (req: IncomingMessage, res: ServerResponse): void => {
      if (standalone === undefined) { res.writeHead(404, { 'cache-control': 'no-store' }).end(); return }
      if (req.method !== 'GET') { res.writeHead(405, { 'cache-control': 'no-store' }).end(); return }
      let url: URL
      try { url = new URL(req.url ?? '/', 'http://127.0.0.1') }
      catch { res.writeHead(400, { 'cache-control': 'no-store' }).end(); return }
      if (url.pathname !== '/auth/authorize' || !standalone.matchesAuthorizeQuery(url.searchParams)) {
        res.writeHead(400, { 'cache-control': 'no-store' }).end(); return
      }
      if (signal.aborted || attempt.view.phase !== 'waiting-browser') {
        res.writeHead(410, { 'cache-control': 'no-store' }).end(); return
      }
      const theme = parseStandaloneTheme(url.searchParams.get('theme'))
      const locale = parseStandaloneLocale(url.searchParams.get('lang'), attempt.locale)
      const mode = parseStandaloneMode(url.searchParams.get('mode'))
      const oauthSetupProvider = parseStandaloneOAuthProvider(url.searchParams.get('oauth_setup'))
      void sendStandaloneAuthorizePage(res, 200, {
        locale,
        mode,
        ...(theme === undefined ? {} : { theme }),
        ...(oauthSetupProvider === undefined ? {} : { oauthSetupProvider }),
      }).catch(() => {
        if (!res.headersSent) res.writeHead(500, { 'cache-control': 'no-store' }).end()
      })
    }
    const handleStandaloneComplete = (req: IncomingMessage, res: ServerResponse): void => {
      if (standalone === undefined) { res.writeHead(404, { 'cache-control': 'no-store' }).end(); return }
      if (req.method !== 'POST') { res.writeHead(405, { 'cache-control': 'no-store' }).end(); return }
      void readForm(req).then(async (form) => {
        if (!standalone.matchesCompleteForm(form)) {
          res.writeHead(400, { 'cache-control': 'no-store' }).end(); return
        }
        if (signal.aborted || attempt.view.phase !== 'waiting-browser') {
          res.writeHead(410, { 'cache-control': 'no-store' }).end(); return
        }
        const action = form.get('action') ?? ''
        const theme = parseStandaloneTheme(form.get('theme'))
        const locale = parseStandaloneLocale(form.get('lang'), attempt.locale)
        const zh = locale === 'zh_CN'
        const baseRender = { locale, ...(theme === undefined ? {} : { theme }) }
        if (action === 'cancel') {
          const callback = new URL(redirectUri)
          callback.searchParams.set('error', 'access_denied')
          callback.searchParams.set('state', standalone.params.state)
          res.writeHead(302, { location: callback.href, 'cache-control': 'no-store' }).end()
          return
        }
        if (action === 'oauth') {
          const provider = parseStandaloneOAuthProvider(form.get('provider'))
          if (provider === undefined) {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              error: zh ? '不支持的 OAuth 提供方。' : 'Unsupported OAuth provider.',
            })
            return
          }
          if (await startStandaloneOAuthRedirect(provider, res)) return
          const googleNotice = zh
            ? '此本地实例尚未配置 Google OAuth Client ID。请填写下方信息并保存后发起真实 Google 授权。'
            : 'Google OAuth Client ID is not configured on this local instance yet. Save your Client ID below to redirect to Google.'
          const githubNotice = zh
            ? '此本地实例尚未配置 GitHub OAuth 应用凭证。请填写 Client ID 与 Client Secret 并保存后发起真实 GitHub 授权。'
            : 'GitHub OAuth credentials are not configured on this local instance yet. Save your Client ID and Client Secret below to redirect to GitHub.'
          await sendStandaloneAuthorizePage(res, 400, {
            ...baseRender,
            oauthSetupProvider: provider,
            oauthNotice: provider === 'google' ? googleNotice : githubNotice,
          })
          return
        }
        if (action === 'configure-oauth') {
          const provider = parseStandaloneOAuthProvider(form.get('provider'))
          const clientId = form.get('client_id')?.trim() ?? ''
          const clientSecret = form.get('client_secret')?.trim() ?? ''
          if (provider === undefined || clientId === '') {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              ...(provider === undefined ? {} : { oauthSetupProvider: provider }),
              error: zh ? '请填写有效的 OAuth Client ID。' : 'Enter a valid OAuth Client ID.',
            })
            return
          }
          if (provider === 'github' && clientSecret === '') {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              oauthSetupProvider: 'github',
              oauthClientId: clientId,
              error: zh
                ? 'GitHub 浏览器 OAuth 回调需要同时填写 Client ID 与 Client Secret。'
                : 'GitHub browser OAuth redirect requires both Client ID and Client Secret.',
            })
            return
          }
          await this.configureOAuthProvider({
            provider,
            clientId,
            ...(clientSecret === '' ? {} : { clientSecret }),
          })
          if (await startStandaloneOAuthRedirect(provider, res)) return
          await sendStandaloneAuthorizePage(res, 400, {
            ...baseRender,
            oauthSetupProvider: provider,
            oauthClientId: clientId,
            error: zh ? 'OAuth 配置尚未生效，请重试。' : 'OAuth configuration is incomplete. Check your credentials and try again.',
          })
          return
        }
        let userId: string
        if (action === 'register') {
          const email = form.get('email') ?? ''
          const trimmedEmail = email.trim()
          const password = form.get('password') ?? ''
          const confirmPassword = form.get('confirm_password') ?? ''
          const displayName = form.get('name') ?? form.get('display_name') ?? ''
          if (trimmedEmail.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(trimmedEmail)) {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              mode: 'register',
              email,
              name: displayName,
              error: zh ? '请输入有效的邮箱地址。' : 'Enter a valid email address.',
            })
            return
          }
          if (password.length < 8 || password.length > 128) {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              mode: 'register',
              email,
              name: displayName,
              error: zh ? '密码长度需为 8 至 128 个字符。' : 'Password must be between 8 and 128 characters.',
            })
            return
          }
          if (confirmPassword !== password) {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              mode: 'register',
              email,
              name: displayName,
              error: zh ? '两次输入的密码不一致。' : 'Passwords do not match.',
            })
            return
          }
          try {
            const broker = await this.activeBrokerOrigin()
            const user = broker !== ''
              ? await this.remoteAccount(broker, 'register', trimmedEmail, password)
              : await this.users.register(trimmedEmail, password, displayName)
            userId = user.id
          } catch (error) {
            if (error instanceof DirectoryError && error.code === 'conflict') {
              await sendStandaloneAuthorizePage(res, 409, {
                ...baseRender,
                mode: 'register',
                email,
                name: displayName,
                error: zh ? '该邮箱已注册，请直接登录。' : 'An account with this email already exists. Sign in instead.',
              })
              return
            }
            const status = error instanceof DirectoryError && error.code === 'invalid' ? 400 : 500
            await sendStandaloneAuthorizePage(res, status, {
              ...baseRender,
              mode: 'register',
              email,
              name: displayName,
              error: zh ? '无法创建账号，请稍后重试。' : 'Could not create your account. Try again.',
            })
            return
          }
        } else if (action === 'login') {
          const email = form.get('email') ?? ''
          const trimmedEmail = email.trim()
          const password = form.get('password') ?? ''
          if (trimmedEmail.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(trimmedEmail)) {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              mode: 'login',
              email,
              error: zh ? '请输入有效的邮箱地址。' : 'Enter a valid email address.',
            })
            return
          }
          if (password === '') {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              mode: 'login',
              email,
              error: zh ? '请输入密码。' : 'Enter your password.',
            })
            return
          }
          try {
            const broker = await this.activeBrokerOrigin()
            const user = broker !== ''
              ? await this.remoteAccount(broker, 'login', trimmedEmail, password)
              : await this.localPassword(trimmedEmail, () => this.users.login(trimmedEmail, password))
            userId = user.id
          } catch (error) {
            if (error instanceof LocalPasswordLimit) {
              await sendStandaloneAuthorizePage(res, 429, {
                ...baseRender,
                mode: 'login',
                email,
                extraHeaders: { 'retry-after': String(error.retryAfterSeconds) },
                error: zh
                  ? `尝试次数过多，请在 ${error.retryAfterSeconds} 秒后重试。`
                  : `Too many sign-in attempts. Try again in ${error.retryAfterSeconds} seconds.`,
              })
              return
            }
            if ((error instanceof DirectoryError && (error.code === 'rejected' || error.code === 'invalid'))
              || error instanceof PlatformAuthError) {
              await sendStandaloneAuthorizePage(res, 401, {
                ...baseRender,
                mode: 'login',
                email,
                error: zh ? '邮箱或密码错误。' : 'Invalid email or password.',
              })
              return
            }
            await sendStandaloneAuthorizePage(res, 500, {
              ...baseRender,
              mode: 'login',
              email,
              error: zh ? '登录失败，请稍后重试。' : 'Could not sign in right now. Try again.',
            })
            return
          }
        } else if (action === 'token') {
          const provider = parseStandaloneOAuthProvider(form.get('provider'))
          const token = form.get('token')?.trim() ?? ''
          if (provider === undefined || token === '') {
            await sendStandaloneAuthorizePage(res, 400, {
              ...baseRender,
              oauthSetupProvider: provider ?? 'google',
              error: zh ? '请选择提供方并输入有效的访问令牌。' : 'Choose a provider and enter a valid access token.',
            })
            return
          }
          try {
            const identity = await verifyProviderToken(provider, token, AbortSignal.any([signal, AbortSignal.timeout(this.requestTimeout)]))
            const user = await this.users.admitProvider(provider, identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? '')
            userId = user.id
          } catch {
            await sendStandaloneAuthorizePage(res, 401, {
              ...baseRender,
              oauthSetupProvider: provider,
              error: zh ? '令牌验证失败，请检查后重试。' : 'Could not verify that token. Check the token and try again.',
            })
            return
          }
        } else {
          await sendStandaloneAuthorizePage(res, 400, {
            ...baseRender,
            error: zh ? '无效的登录操作，请使用邮箱密码或 OAuth 授权。' : 'Unsupported sign-in action. Use email and password or OAuth.',
          })
          return
        }
        const issuedCode = standalone.issueCode(userId)
        const callback = new URL(redirectUri)
        callback.searchParams.set('code', issuedCode)
        callback.searchParams.set('state', standalone.params.state)
        res.writeHead(302, { location: callback.href, 'cache-control': 'no-store' }).end()
      }).catch(() => {
        if (!res.headersSent) res.writeHead(400, { 'cache-control': 'no-store' }).end()
      })
    }
    try {
      attempt.disposeCallback = this.ctx.effect(() => {
        const removeApi = webServer.register({ kind: 'exact', path: '/api/auth/oauth/callback', handler: handleCallbackRequest })
        const removeAlias = webServer.register({ kind: 'exact', path: '/oauth/callback', handler: handleCallbackRequest })
        if (standalone === undefined) return () => { removeApi(); removeAlias() }
        const removeAuthorize = webServer.register({ kind: 'exact', path: '/auth/authorize', handler: handleStandaloneAuthorize })
        const removeComplete = webServer.register({ kind: 'exact', path: '/auth/complete', handler: handleStandaloneComplete })
        return () => { removeAuthorize(); removeComplete(); removeApi(); removeAlias() }
      }, 'account: browser callback')
      signal.throwIfAborted()
      if (attempt.oauth !== undefined) {
        const oauth = attempt.oauth
        if (await this.oauthConfigured(oauth.provider)) await this.proveProvider(attempt, oauth, gate, signal)
        else if (await this.brokerProvider(oauth.provider)) await this.proveBroker(attempt, oauth, gate, signal)
        else if (this.relayProvider(oauth.provider)) await this.proveRelay(attempt, oauth, signal)
        else throw new PlatformAuthError('oauth-not-configured')
        // All proof paths assign the directory user before they return.
        /* v8 ignore next */
        if (attempt.pendingUserId === undefined) throw new PlatformAuthError('protocol')
        await this.users.activate(attempt.pendingUserId)
        await this.commitSessionGrant(session)
        return
      }
      if (standalone !== undefined) {
        const authorize = new URL('/auth/authorize', attempt.origin)
        authorize.searchParams.set('state', standalone.params.state)
        authorize.searchParams.set('code_challenge', standalone.params.codeChallenge)
        authorize.searchParams.set('code_challenge_method', 'S256')
        authorize.searchParams.set('redirect_uri', redirectUri)
        authorize.searchParams.set('nonce', standalone.params.nonce)
        this.update(attempt, { phase: 'waiting-browser', authorizeUrl: authorize.href, expiresAt })
        const receivedCode = await gate.code.promise
        signal.throwIfAborted()
        this.update(attempt, { phase: 'exchanging' })
        let userId: string
        if (matchedCallback === 'oauth' && pendingStandaloneOAuth !== undefined) {
          const oauthFlow = pendingStandaloneOAuth
          if (oauthFlow.kind === 'direct') {
            let identity: OAuthIdentity
            try {
              identity = await redeemOAuth(
                oauthFlow.provider, oauthFlow.client, oauthFlow.redirectUri, receivedCode, oauthFlow.verifier, signal,
              )
            } catch {
              throw new PlatformAuthError('protocol')
            }
            const user = await this.directoryUser(() =>
              this.users.admitProvider(oauthFlow.provider, identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? ''),
            )
            userId = user.id
          } else if (oauthFlow.kind === 'broker') {
            const brokerOrigin = await this.activeBrokerOrigin()
            let identity: BrokerIdentity
            try { identity = await redeemBrokerSession(brokerOrigin, receivedCode, oauthFlow.state, signal) }
            catch { throw new PlatformAuthError('protocol') }
            if (identity.provider !== oauthFlow.provider) throw new PlatformAuthError('protocol')
            const user = await this.directoryUser(() =>
              this.users.admitProvider(oauthFlow.provider, identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? ''),
            )
            if (identity.hubToken !== undefined) await this.saveHubSession(brokerOrigin, identity.hubToken, user.id)
            userId = user.id
          } else {
            throw new PlatformAuthError('protocol')
          }
        } else {
          const redeemed = standalone.redeemCode(receivedCode, verifier)
          if (!redeemed.ok) {
            throw new PlatformAuthError(redeemed.reason === 'expired' ? 'expired' : 'protocol')
          }
          userId = redeemed.userId
        }
        this.update(attempt, { phase: 'committing' })
        clearTimeout(timer)
        await this.users.activate(userId)
        try {
          await session.commit({
            kind: 'grant',
            payload: { version: 1, token: `orsus_identity_${randomUUID()}`, issuer: IDENTITY_ISSUER, kind: 'identity' },
          })
        } catch {
          throw new PlatformAuthError('storage')
        }
        this.expired = false
        await this.emitIdentityChanged()
        return
      }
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
        try {
          attempt.initialProfile = { token: result.data.token, value: { status: 'ready', value: profile(result.data.user) } }
        }
        catch {
          // Invalid optional user data falls back to current without discarding a valid authorization.
        }
      }
      this.update(attempt, { phase: 'committing' })
      clearTimeout(timer)
      try { await session.commit({ kind: 'grant', payload: { version: 1, token: result.data.token, issuer: this.origin } }) }
      catch { throw new PlatformAuthError('storage') }
      this.expired = false
      if (attempt.initialProfile?.value.status === 'ready') {
        this.cacheProfile(result.data.token, attempt.initialProfile.value)
      }
      await this.users.clearActive()
      await this.emitIdentityChanged()
    } catch (error) {
      if (deadline.signal.aborted) throw new PlatformAuthError('expired')
      throw error
    } finally {
      standaloneRelayPoll?.abort()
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
    const keepPlatform = this.origin !== '' && parsed?.success === true && parsed.data.kind !== 'identity' && parsed.data.issuer === this.origin
    if (!keepPlatform) {
      await this.ctx.credentials.modifyRecord(KEY, () => Promise.resolve({
        kind: 'grant',
        payload: { version: 1, token: `orsus_identity_${randomUUID()}`, issuer: IDENTITY_ISSUER, kind: 'identity' },
      }))
    }
    this.expired = false
    this.invalidateDetails()
    await this.emitIdentityChanged()
    this.changed()
    return this.getState()
  }

  /** Commit the sign-in grant, keeping a still-valid platform grant, then announce the identity change. */
  private async commitSessionGrant(session: AuthorizationSession): Promise<void> {
    const existing = await this.ctx.credentials.readRecord(KEY)
    const parsed = existing?.kind === 'grant' ? grant.safeParse(existing.payload) : undefined
    const keepPlatform = this.origin !== '' && parsed?.success === true && parsed.data.kind !== 'identity' && parsed.data.issuer === this.origin
    await session.commit(keepPlatform && existing !== undefined ? existing : {
      kind: 'grant',
      payload: { version: 1, token: `orsus_identity_${randomUUID()}`, issuer: IDENTITY_ISSUER, kind: 'identity' },
    })
    this.expired = false
    await this.emitIdentityChanged()
  }

  /** Point credential reads at the signed-in account, at `signed-out`, or at no scope before any account exists. */
  private async applyPrincipalScope() {
    const identity = await this.getActiveIdentity()
    const next = identity !== null
      ? `account-${identity.userId}`
      : (await this.users.hasUsers()) ? 'signed-out' : null
    this.currentPrincipalScope = next
    this.ctx.credentials.setPrincipalScope(next)
    return identity
  }

  private async syncPrincipalScope(): Promise<void> {
    if (this.closed) return
    try {
      await this.applyPrincipalScope()
    } catch {
      // Directory read failure during shutdown does not interrupt state cleanup.
    }
  }

  private async emitIdentityChanged(): Promise<void> {
    if (this.closed) return
    try {
      const identity = await this.applyPrincipalScope()
      this.ctx.emit('orsus-account/identity-changed', identity)
    } catch {
      // Directory read failure during shutdown does not interrupt state cleanup.
    }
  }

  private async runDeviceFlow(
    session: AuthorizationSession,
    attempt: Attempt,
    deviceFlow: NonNullable<Attempt['deviceFlow']>,
  ): Promise<void> {
    const deadline = new AbortController()
    const remaining = Math.max(1, deviceFlow.expiresAt - Date.now())
    const timer = setTimeout(() => { deadline.abort() }, remaining)
    const signal = AbortSignal.any([session.signal, deadline.signal])
    try {
      let accessToken: string
      try {
        accessToken = await pollGitHubDeviceToken(
          deviceFlow.clientId,
          deviceFlow.code.deviceCode,
          deviceFlow.code.interval,
          deviceFlow.expiresAt,
          signal,
        )
      } catch (error) {
        if (deadline.signal.aborted || (error instanceof Error && error.message === 'oauth: expired')) {
          throw new PlatformAuthError('expired')
        }
        if (error instanceof Error && error.message === 'oauth: access_denied') {
          throw new BrowserProofDenied()
        }
        if (session.signal.aborted) throw error
        throw new PlatformAuthError('protocol')
      }
      signal.throwIfAborted()
      this.update(attempt, { phase: 'exchanging', provider: 'github' })
      let identity: OAuthIdentity
      try { identity = await verifyProviderToken('github', accessToken, signal) }
      catch { throw new PlatformAuthError('protocol') }
      const user = await this.directoryUser(() =>
        this.users.admitProvider('github', identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? ''),
      )
      this.update(attempt, { phase: 'committing', provider: 'github' })
      clearTimeout(timer)
      await this.users.activate(user.id)
      await this.commitSessionGrant(session)
    } finally {
      clearTimeout(timer)
    }
  }

  private async remoteAccount(brokerOrigin: string, action: 'register' | 'login', email: string, password: string): Promise<{ id: string }> {
    let proved: BrokerEmailAccount
    try { proved = await brokerEmailAccount(brokerOrigin, action, email, password, AbortSignal.timeout(this.requestTimeout)) }
    catch (error) { throw new PlatformAuthError(error instanceof Error && error.message === 'oauth: storage' ? 'storage' : 'protocol') }
    const user = await this.directoryUser(() =>
      this.users.admitRemote(proved.id, proved.email, proved.name, proved.handle ?? '', proved.avatarUrl ?? ''),
    )
    if (proved.hubToken !== undefined) await this.saveHubSession(brokerOrigin, proved.hubToken, user.id)
    return user
  }

  private async readCoordinationServer(): Promise<z.infer<typeof storedCoordinationServer> | undefined> {
    try {
      const record = await this.ctx.credentials.readRecord(COORDINATION_SERVER_KEY)
      if (record?.kind !== 'grant') return undefined
      const parsed = storedCoordinationServer.safeParse(record.payload)
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  private async getCoordinationServerView(): Promise<AccountCoordinationServerView> {
    const stored = await this.readCoordinationServer()
    const officialOrigin = this.officialHubOrigin || DEFAULT_OFFICIAL_COORDINATION_HUB_ORIGIN
    const mode = stored?.mode ?? 'official'
    const customOrigin = stored?.customOrigin ?? ''
    const effectiveOrigin = mode === 'self-hosted' && customOrigin !== '' ? customOrigin : officialOrigin
    return { mode, effectiveOrigin, officialOrigin, customOrigin }
  }

  private async activeBrokerOrigin(): Promise<string> {
    const stored = await this.readCoordinationServer()
    if (stored?.mode === 'self-hosted' && stored.customOrigin !== '') return stored.customOrigin
    if (this.authBrokerOrigin !== '') return this.authBrokerOrigin
    if (this.officialHubOrigin !== '' && this.officialHubOrigin !== DEFAULT_OFFICIAL_COORDINATION_HUB_ORIGIN) {
      return this.officialHubOrigin
    }
    return ''
  }

  private async saveHubSession(origin: string, hubToken: string, userId: string): Promise<void> {
    try {
      await this.ctx.credentials.modifyRecord(HUB_SESSION_KEY, () => Promise.resolve({
        kind: 'grant',
        payload: { version: 1 as const, origin, hubToken, userId },
      }))
    } catch {
      // Hub session storage failure must not block sign-in completion.
    }
  }

  private async clearHubSession(): Promise<void> {
    try {
      const existing = await this.ctx.credentials.readRecord(HUB_SESSION_KEY)
      if (existing !== undefined) await this.ctx.credentials.deleteRecord(HUB_SESSION_KEY)
    } catch {
      // Ignore absent or unreadable hub session records during sign-out.
    }
  }

  private async brokerProvider(provider: AccountOAuthProvider): Promise<boolean> {
    if (provider === 'apple') return false
    return (await this.activeBrokerOrigin()) !== ''
  }

  private relayProvider(provider: AccountOAuthProvider): boolean {
    return this.oauthRelayOrigin !== '' && (provider === 'google' || provider === 'github')
  }

  private async readRuntimeOAuthClients(): Promise<z.infer<typeof storedOAuthClients> | undefined> {
    try {
      const record = await this.ctx.credentials.readRecord(OAUTH_CLIENTS_KEY)
      if (record?.kind !== 'grant') return undefined
      const parsed = storedOAuthClients.safeParse(record.payload)
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  private async resolveOAuthClient(provider: AccountOAuthProvider): Promise<OAuthClient> {
    const fallback = this.oauthClients[provider]
    if (provider !== 'google' && provider !== 'github') return fallback
    const stored = await this.readRuntimeOAuthClients()
    const override = stored?.[provider]
    if (override === undefined || override.clientId === '') return fallback
    return {
      clientId: override.clientId,
      clientSecret: override.clientSecret ?? '',
      teamId: '',
      keyId: '',
      privateKey: '',
    }
  }

  private async providerCapability(provider: 'google' | 'github' | 'apple'): Promise<AccountProviderCapability> {
    if (provider === 'apple') {
      return (await this.oauthConfigured('apple'))
        ? { mode: 'oauth-pkce', configured: true }
        : { mode: 'unconfigured', configured: false }
    }
    const client = await this.resolveOAuthClient(provider)
    if (provider === 'google') {
      if (client.clientId !== '') return { mode: 'oauth-pkce', configured: true }
      if ((await this.brokerProvider(provider)) || this.relayProvider(provider)) return { mode: 'broker', configured: true }
      return { mode: 'unconfigured', configured: false }
    }
    if (client.clientId !== '' && client.clientSecret !== '') {
      return { mode: 'oauth-pkce', configured: true, supportsDeviceFlow: true }
    }
    if ((await this.brokerProvider(provider)) || this.relayProvider(provider)) return { mode: 'broker', configured: true, supportsDeviceFlow: true }
    if (client.clientId !== '') {
      return { mode: 'device-flow', configured: true, supportsDeviceFlow: true }
    }
    return { mode: 'unconfigured', configured: false, supportsDeviceFlow: true }
  }

  private async proveBroker(attempt: Attempt, oauth: NonNullable<Attempt['oauth']>,
    gate: { state: string; code: ReturnType<typeof Promise.withResolvers<string>>; hold: boolean },
    signal: AbortSignal): Promise<void> {
    const brokerOrigin = await this.activeBrokerOrigin()
    const url = new URL('/oauth/start', brokerOrigin)
    url.searchParams.set('provider', oauth.provider)
    url.searchParams.set('state', gate.state)
    url.searchParams.set('return_origin', attempt.origin)
    this.update(attempt, { phase: 'waiting-browser', provider: oauth.provider, authorizeUrl: url.href })
    const ticket = await gate.code.promise
    signal.throwIfAborted()
    let identity: BrokerIdentity
    try { identity = await redeemBrokerSession(brokerOrigin, ticket, gate.state, signal) }
    catch { throw new PlatformAuthError('protocol') }
    if (identity.provider !== oauth.provider) throw new PlatformAuthError('protocol')
    const user = await this.directoryUser(() => this.users.admitProvider(oauth.provider, identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? ''))
    if (identity.hubToken !== undefined) await this.saveHubSession(brokerOrigin, identity.hubToken, user.id)
    attempt.pendingUserId = user.id
  }

  private async proveRelay(attempt: Attempt, oauth: NonNullable<Attempt['oauth']>, signal: AbortSignal): Promise<void> {
    if (oauth.provider !== 'google' && oauth.provider !== 'github') throw new PlatformAuthError('oauth-not-configured')
    const provider = oauth.provider
    let prepared: PreparedRelayOAuth
    try {
      prepared = await prepareRelayOAuth(
        this.oauthRelayOrigin,
        provider,
        AbortSignal.any([signal, AbortSignal.timeout(this.requestTimeout)]),
      )
    } catch (error) {
      if (signal.aborted) throw error
      throw new PlatformAuthError('protocol')
    }
    signal.throwIfAborted()
    this.update(attempt, { phase: 'waiting-browser', provider, authorizeUrl: prepared.authorizeUrl })
    let identity: OAuthIdentity
    try {
      identity = await pollRelayOAuth(this.oauthRelayOrigin, provider, prepared.state, prepared.proof, signal)
    } catch (error) {
      if (error instanceof RelayOAuthError) {
        if (error.code === 'denied') throw new BrowserProofDenied()
        if (error.code === 'expired') throw new PlatformAuthError('expired')
        throw new PlatformAuthError('protocol')
      }
      if (signal.aborted) throw error
      throw new PlatformAuthError('protocol')
    }
    signal.throwIfAborted()
    this.update(attempt, { phase: 'exchanging', provider })
    const user = await this.directoryUser(() =>
      this.users.admitProvider(provider, identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? ''),
    )
    attempt.pendingUserId = user.id
  }

  private async oauthConfigured(provider: AccountOAuthProvider): Promise<boolean> {
    const client = await this.resolveOAuthClient(provider)
    if (client.clientId === '') return false
    if (provider === 'github' && client.clientSecret === '') return false
    if (provider === 'apple' && (client.teamId === '' || client.keyId === '' || client.privateKey === '')) return false
    return true
  }

  private async proveProvider(attempt: Attempt, oauth: NonNullable<Attempt['oauth']>,
    gate: { state: string; code: ReturnType<typeof Promise.withResolvers<string>>; hold: boolean },
    signal: AbortSignal): Promise<void> {
    const client = await this.resolveOAuthClient(oauth.provider)
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    gate.state = randomBytes(32).toString('base64url')
    gate.hold = true
    const redirectUri = `${attempt.origin}/api/auth/oauth/callback`
    this.update(attempt, {
      phase: 'waiting-browser',
      provider: oauth.provider,
      authorizeUrl: authorizationUrl(oauth.provider, client, redirectUri, gate.state, challenge),
    })
    const providerCode = await gate.code.promise
    signal.throwIfAborted()
    this.update(attempt, { phase: 'exchanging', provider: oauth.provider })
    let identity: OAuthIdentity
    try { identity = await redeemOAuth(oauth.provider, client, redirectUri, providerCode, verifier, signal) }
    catch { throw new PlatformAuthError('protocol') }
    const user = await this.directoryUser(() =>
      this.users.admitProvider(oauth.provider, identity.subject, identity.email, identity.name, identity.picture ?? '', identity.handle ?? ''),
    )
    attempt.pendingUserId = user.id
  }

  private rejectPayload(stage: string, error: z.ZodError): never {
    console.error('[orsus-account] payload rejected', {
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

function httpsOrigin(value: string, field = 'authBrokerOrigin'): string {
  if (value === '') return ''
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`account: ${field} must be an HTTPS origin`) }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`account: ${field} must be an HTTPS origin`)
  }
  return url.origin
}

function coordinationOrigin(value: string, field = 'coordinationHubOrigin'): string {
  if (value === '') return ''
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`account: ${field} must be an HTTP(S) origin`) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`account: ${field} must be an HTTP(S) origin`)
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
 * Page chrome shared by the loopback sign-in form and result pages: the theme token palette in both color schemes,
 * a centered card, 13px type, 32px pill controls, and accent-filled primary buttons.
 */
const LOCAL_PAGE_STYLE = `
    :root { color-scheme: light dark; --bg: #f6f6f8; --card: #ffffff; --raised: #f9fafc; --ink: #222227; --ink-2: #47484d; --ink-3: #5c5d62; --line: rgb(34 34 39 / 9%);
      --accent: #5b66d6; --accent-hover: #5059c8; --on-accent: #ffffff; --danger: #a33635; --danger-bg: #fdeae8; --ok: #09693b; --ok-bg: #e0f2e5;
      --hover: rgb(34 34 39 / 5%); --field: #f7f7f9; --field-hover: #f0f1f2; }
    @media (prefers-color-scheme: dark) { :root { --bg: #0b0b0d; --card: #131316; --raised: #222227; --ink: #f2f2f6; --ink-2: #b9b9bd; --ink-3: #9c9da1; --line: rgb(242 242 246 / 8%);
      --danger: #fc867e; --danger-bg: #4a2220; --ok: #68ba86; --ok-bg: #183422; --hover: rgb(242 242 246 / 6%); --field: #19191c; --field-hover: #232327; } }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--ink);
      font: 13px/20px "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; -webkit-font-smoothing: antialiased; }
    main { width: min(100%, 380px); padding: 32px 28px 28px; border-radius: 16px; background: var(--card); box-shadow: 0 0 0 1px var(--line), 0 24px 48px -16px rgb(0 0 0 / 0.18); }
    .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; font-size: 15px; line-height: 24px; font-weight: 600; }
    .mark { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--accent); color: var(--on-accent); font-size: 14px; font-weight: 600; }
    h1 { margin: 0; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -0.014em; }
    p { margin: 8px 0 0; color: var(--ink-2); font-size: 14px; line-height: 22px; }
    p.problem { padding: 8px 12px; border-radius: 8px; background: var(--danger-bg); color: var(--danger); font-size: 13px; line-height: 20px; }
    form { display: flex; flex-direction: column; gap: 14px; margin-top: 20px; }
    label { display: flex; flex-direction: column; gap: 6px; font-weight: 500; }
    input { height: 36px; padding: 0 12px; border: 0; border-radius: 8px; background: var(--field); color: var(--ink); font: inherit; font-size: 14px; font-weight: 400; }
    input:hover { background: var(--field-hover); }
    input:focus { outline: 0; box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent); }
    button, .action { display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 16px; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent);
      font: inherit; font-size: 13px; font-weight: 500; text-decoration: none; cursor: pointer; }
    button:hover, .action:hover { background: var(--accent-hover); }
    button:focus-visible, .action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    button.secondary, .action.secondary { background: var(--raised); color: var(--ink); box-shadow: 0 0 0 1px var(--line); }
    button.secondary:hover, .action.secondary:hover { background: var(--hover); }
    @media (prefers-reduced-motion: no-preference) { input, button { transition: background 100ms, box-shadow 100ms; } }`

/** Brand row shared by the loopback pages. */
const LOCAL_PAGE_BRAND = '<div class="brand"><span class="mark" aria-hidden="true">C</span>Orsus</div>'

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
  const body = result === 'expired' ? (zh ? '登录链接已过期，请回到 Orsus 重新登录。' : 'This sign-in link expired. Return to Orsus to start again.')
    : result === 'denied' ? (zh ? '登录已取消。' : 'Sign-in was cancelled.')
      : result === 'timeout' ? (zh ? '登录请求超时，请回到 Orsus 重试。' : 'Sign-in timed out. Return to Orsus to retry.')
        : result === 'web-failed'
          ? (zh ? '登录失败，请关闭此标签页并在原页面重试。' : 'Sign-in failed. Close this tab and try again in the original tab.')
          : ok ? (zh ? 'Orsus 已经准备好了。' : 'Orsus is ready.')
            : (zh ? '请回到 Orsus 重试，或添加 API Key。' : 'Return to Orsus to try again or add an API Key.')
  const hint = zh ? '现在可以关闭此窗口并返回 Orsus。' : 'You can close this window and return to Orsus.'
  const close = zh ? '关闭窗口' : 'Close window'
  const template = process.env.ORSUS_DESKTOP_AUTH_RETURN_TEMPLATE
  if (template && result !== 'web-failed') {
    const variables = {
      lang: zh ? 'zh-CN' : 'en', title: ok ? zh ? '登录成功' : 'Signed in' : title, body: ok ? hint : body,
      hint: ok ? '' : hint, close, return: zh ? '回到 Orsus' : 'Return to Orsus', nonce, outcome: ok ? 'success' : result,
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
