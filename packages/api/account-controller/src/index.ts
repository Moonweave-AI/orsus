/** Authenticated Remote operations for account UI consumers. */
import { Context } from '@moonweaveai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import { isRunningAccountTask } from '@moonweaveai/orsus-account'
import type {} from '@moonweaveai/orsus-agent'
import type { AccountBonusBatch, AccountBonusOrderId, AccountClientMetadata, AccountCoordinationProbeResult, AccountDetails, AccountUserId, ConfigureOAuthClientInput, SetCoordinationServerInput } from '@moonweaveai/orsus-account/types'
import type { AccountView, SignInAttemptId } from './types.ts'

/** Account commands and reconnect-safe state stream. */
export class AccountController extends TypertRemoteService {
  static inject = ['orsusAccount', 'agents']
  /** @param ctx - Host with the account provider mounted. */
  constructor(ctx: Context) { super(ctx, 'accountController', { namespace: 'account' }) }
  /**
   * Read the safe account projection.
   * @returns current account and attempt state.
   */
  @Remote
  getState(): Promise<AccountView> { return this.ctx.orsusAccount.getState() }
  /**
   * Change the name or picture shown in Orsus. The bound provider account is left unchanged.
   * @param change - name and picture edits. A null name or picture restores the provider value. An omitted picture is left as it is.
   * @returns the profile after the change, or null when nobody is signed in.
   */
  @Remote('updateLocalProfile')
  updateLocalProfile(change: { readonly name?: string | null; readonly avatar?: string | null }): Promise<AccountDetails['profile'] | null> {
    return this.ctx.orsusAccount.updateLocalProfile(change.name, change.avatar)
  }

  /**
   * Query display-safe Platform profile data.
   * @param client - identity of the requesting UI; the Host derives Platform request headers from it.
   * @returns profile outcome, or null when the account grant is absent or changed.
   */
  @Remote
  getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null> {
    return this.ctx.orsusAccount.getProfile(client)
  }
  /**
   * Query Platform recharge-wallet balances.
   * @param client - identity of the requesting UI; the Host derives Platform request headers from it.
   * @returns balance outcome, or null when the account grant is absent or changed.
   */
  @Remote
  getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null> {
    return this.ctx.orsusAccount.getBalance(client)
  }
  /**
   * Query the granted bonuses Platform has not yet recorded as displayed.
   * @param client - identity of the requesting UI; its language selects the server-authored message.
   * @returns bonuses with their account, or null when the account grant is absent or changed.
   */
  @Remote
  getUnnotifiedBonuses(client: AccountClientMetadata): Promise<AccountBonusBatch | null> {
    return this.ctx.orsusAccount.getUnnotifiedBonuses(client)
  }
  /**
   * Record one displayed bonus as notified for the account it belongs to.
   * @param accountId - account the notification was read for.
   * @param orderId - granted bonus order the user saw.
   * @param client - identity of the requesting UI; the Host derives Platform request headers from it.
   * @returns true once Platform records the acknowledgement; false when the account is absent or changed.
   */
  @Remote
  ackBonusNotified(accountId: AccountUserId, orderId: AccountBonusOrderId, client: AccountClientMetadata): Promise<boolean> {
    return this.ctx.orsusAccount.ackBonusNotified(accountId, orderId, client)
  }
  /**
   * Begin browser sign-in.
   * @param client - identity of the requesting UI, captured by a new attempt.
   * @param callbackOrigin - browser-accessible loopback HTTP origin.
   * @param loginSource - initiating UI, used to return from a failed exchange.
   * @returns a new or already-active login attempt.
   */
  @Remote
  startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView> {
    return this.ctx.orsusAccount.startSignIn(client, callbackOrigin, loginSource)
  }
  /**
   * Create an email account and continue with browser authorization for the service grant.
   * @param client - identity of the requesting UI.
   * @param callbackOrigin - browser-accessible loopback HTTP origin.
   * @param loginSource - initiating UI.
   * @param email - address for the new account.
   * @param password - secret chosen for the new account.
   * @returns the login snapshot.
   */
  @Remote
  register(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    return this.ctx.orsusAccount.register(client, callbackOrigin, loginSource, email, password)
  }
  /**
   * Check an email and password and continue with browser authorization for the service grant.
   * @param client - identity of the requesting UI.
   * @param callbackOrigin - browser-accessible loopback HTTP origin.
   * @param loginSource - initiating UI.
   * @param email - address of an existing account.
   * @param password - secret for that account.
   * @returns the login snapshot.
   */
  @Remote
  signInWithPassword(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    return this.ctx.orsusAccount.signInWithPassword(client, callbackOrigin, loginSource, email, password)
  }
  /**
   * Request a password reset challenge for an email address.
   * @param email - account email address to send reset instructions to.
   * @returns confirmation timestamp and retry cooldown seconds.
   */
  @Remote
  async requestPasswordReset(email: string): Promise<{ readonly sent: true; readonly cooldownSeconds: number }> {
    const trimmed = email.trim().toLowerCase()
    if (!trimmed.includes('@') || trimmed.length < 5) {
      throw new RemoteError('gateway/bad-request', 'A valid email address is required.', {})
    }
    return this.ctx.orsusAccount.requestPasswordReset(trimmed)
  }
  /**
   * Complete a password reset using a reset token and a new password.
   * @param token - reset token received by the account holder.
   * @param newPassword - replacement password (minimum 8 characters).
   * @returns confirmation that the password was updated.
   */
  @Remote
  async resetPassword(token: string, newPassword: string): Promise<{ readonly reset: true }> {
    if (token.trim().length === 0 || newPassword.length < 8) {
      throw new RemoteError('gateway/bad-request', 'A valid reset token and a password of at least 8 characters are required.', {})
    }
    return this.ctx.orsusAccount.resetPassword(token, newPassword)
  }
  /**
   * Start Google, GitHub, or Apple proof, then the same service-grant authorization.
   * @param client - identity of the requesting UI.
   * @param callbackOrigin - browser-accessible loopback HTTP origin.
   * @param loginSource - initiating UI.
   * @param provider - external account provider.
   * @param intent - create an account, or enter an existing one.
   * @returns the login snapshot.
   */
  @Remote
  startOAuth(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', provider: 'google' | 'github' | 'apple', intent: 'login' | 'register'): Promise<AccountView> {
    return this.ctx.orsusAccount.startOAuth(client, callbackOrigin, loginSource, provider, intent)
  }
  /**
   * Persist or clear runtime OAuth client credentials for Google or GitHub on this Host.
   * @param input - provider and client registration values.
   * @returns updated account snapshot including provider readiness.
   */
  @Remote
  async configureOAuthProvider(input: ConfigureOAuthClientInput): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (input.provider !== 'google' && input.provider !== 'github') {
      throw new RemoteError('gateway/bad-request', 'OAuth provider must be google or github.', {})
    }
    return this.ctx.orsusAccount.configureOAuthProvider(input)
  }
  /**
   * Verify a live Google or GitHub token directly with the provider API and sign in the verified identity.
   * @param provider - provider that issued the token.
   * @param token - access token or personal access token.
   * @returns updated account snapshot after sign-in.
   */
  @Remote
  async signInWithVerifiedToken(provider: 'google' | 'github', token: string): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (provider !== 'google' && provider !== 'github') {
      throw new RemoteError('gateway/bad-request', 'Token provider must be google or github.', {})
    }
    if (token.trim().length === 0) {
      throw new RemoteError('gateway/bad-request', 'A non-empty provider token is required.', {})
    }
    return this.ctx.orsusAccount.signInWithVerifiedToken(provider, token)
  }
  /**
   * Start GitHub OAuth Device Authorization Flow and return the active device-code prompt.
   * @param provider - provider supporting device authorization.
   * @param clientId - optional GitHub OAuth app client id override.
   * @returns account snapshot carrying the active device code.
   */
  @Remote
  async startDeviceFlow(provider: 'github', clientId?: string): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (provider !== 'github') {
      throw new RemoteError('gateway/bad-request', 'Device flow is supported only for github.', {})
    }
    return this.ctx.orsusAccount.startDeviceFlow(provider, clientId)
  }
  /**
   * Persist the Coordination Hub mode (`official` or `self-hosted`) and optional custom server URL.
   * @param input - coordination server mode and optional custom origin.
   * @returns updated account snapshot reflecting the active coordination server.
   */
  @Remote
  async setCoordinationServer(input: SetCoordinationServerInput): Promise<AccountView> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote arguments come from the wire, not the static type.
    if (input.mode !== 'official' && input.mode !== 'self-hosted') {
      throw new RemoteError('gateway/bad-request', 'Coordination server mode must be official or self-hosted.', {})
    }
    if (input.mode === 'self-hosted') {
      const raw = typeof input.customOrigin === 'string' ? input.customOrigin.trim() : ''
      if (raw === '' || !isValidCoordinationOrigin(raw)) {
        throw new RemoteError('gateway/bad-request', 'A valid HTTP(S) coordination server URL is required for self-hosted mode.', {})
      }
    } else if (input.customOrigin !== undefined && input.customOrigin.trim() !== '' && !isValidCoordinationOrigin(input.customOrigin.trim())) {
      throw new RemoteError('gateway/bad-request', 'Custom coordination server URL must be a valid HTTP(S) origin.', {})
    }
    return this.ctx.orsusAccount.setCoordinationServer(input)
  }
  /**
   * Probe a Coordination Hub server URL for health and advertised capabilities.
   * @param origin - optional server URL to probe; omits to probe the active coordination server.
   * @returns reachability status, normalized origin, version, and advertised features.
   */
  @Remote
  async probeCoordinationServer(origin?: string): Promise<AccountCoordinationProbeResult> {
    if (origin !== undefined && origin.trim() !== '' && !isValidCoordinationOrigin(origin.trim())) {
      throw new RemoteError('gateway/bad-request', 'Probe origin must be a valid HTTP(S) origin.', {})
    }
    return this.ctx.orsusAccount.probeCoordinationServer(origin)
  }
  /**
   * Cancel the named local attempt.
   * @param attemptId - attempt to cancel.
   * @returns settled cancellation or commit state.
   */
  @Remote
  cancelSignIn(attemptId: SignInAttemptId): Promise<AccountView> { return this.ctx.orsusAccount.cancelSignIn(attemptId) }
  /**
   * Inspect the latest logged request providers of running tasks, including tools and retries.
   * @returns whether running work has a latest request context on the account route.
   */
  @Remote
  hasRunningAccountTasks(): boolean {
    return this.ctx.agents.list().some(isRunningAccountTask)
  }
  /**
   * Remove the local account grant and revoke it through Platform in the background, without deleting API keys.
   * @param client - identity of the requesting UI, captured for the background revocation retries.
   * @returns state after removing the local account grant.
   */
  @Remote
  signOut(client: AccountClientMetadata): Promise<AccountView> { return this.ctx.orsusAccount.signOut(client) }
  /**
   * Subscribe to credential expiry without replaying prior notifications.
   * @param signal - stream lifetime.
   * @returns notifications emitted while subscribed.
   */
  @Remote({ mode: 'stream' })
  async *watchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'> {
    let pending = 0
    let wake: (() => void) | undefined
    const stop = this.ctx.on('orsus-account/session-expired', () => { pending++; wake?.() })
    const abort = (): void => { wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted) {
        if (pending > 0) { pending--; yield 'session-expired'; continue }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      stop()
      signal.removeEventListener('abort', abort)
    }
  }
  /**
   * Stream the safe account projection.
   * @param signal - stream lifetime.
   * @returns initial snapshot and subsequent changes.
   */
  @Remote({ mode: 'stream' })
  watch(signal: AbortSignal): AsyncIterable<AccountView> { return this.ctx.orsusAccount.watch(signal) }
}
export default AccountController

function isValidCoordinationOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:')
      && url.username === '' && url.password === ''
      && (url.pathname === '/' || url.pathname === '')
      && url.search === '' && url.hash === ''
  } catch {
    return false
  }
}
