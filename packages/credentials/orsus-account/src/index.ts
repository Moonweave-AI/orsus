/** Account Service Definition shared by platform, API, and model consumers. */
import { Context, Service } from '@moonweaveai/cordis'
import type { AccountBonusBatch, AccountBonusOrderId, AccountClientMetadata, AccountCoordinationProbeResult, AccountDetails, AccountUserId, AccountView, ActiveAccountIdentity, ConfigureOAuthClientInput, SetCoordinationServerInput, SignInAttemptId } from './types.ts'
export type { AccountAttemptView, AccountAuthIntent, AccountAuthProvider, AccountBonusBatch, AccountBonusNotification, AccountBonusOrderId, AccountClientMetadata, AccountCoordinationProbeResult, AccountCoordinationServerMode, AccountCoordinationServerView, AccountDetails, AccountOAuthProvider, AccountProfile, AccountProviderAuthMode, AccountProviderCapability, AccountUserId, AccountWallet, AccountLinks, AccountView, ActiveAccountIdentity, ConfigureOAuthClientInput, DeviceCodePrompt, SetCoordinationServerInput, SignInAttemptId, SignInAttemptView, SignInErrorCode } from './types.ts'
export { isRunningAccountTask, installAccountTaskCancellation } from './account-tasks.ts'

declare module '@moonweaveai/cordis' {
  interface Events {
    /** Local grant removal has completed.
     * @mode emit
     */
    'orsus-account/signed-out'(): void
  }
  interface Context {
    orsusAccount: OrsusAccount
  }
}

/** Host-only credentials for an embedded Platform document; never expose through account RPC. */
export interface PlatformSession {
  readonly origin: string
  readonly token: string
  /** Stable issuer account ID from the last successful profile read; null requires disposable browser storage. */
  readonly userId: AccountUserId | null
  /** Optional dist query value selecting the embedded frontend deployment. */
  readonly embeddedPageDist?: string
  /** Host-only deployment request headers; the consuming client adds its own dynamic identity, and neither reaches renderer bootstrap. */
  readonly requestHeaders?: Readonly<Record<string, string>>
}

/** Account operations; only Host consumers can obtain a request credential. */
export abstract class OrsusAccount extends Service {
  /** @param ctx - context owning this account implementation. */
  constructor(ctx: Context) { super(ctx, 'orsusAccount') }
  /**
   * Read stored-account presence and the latest login attempt.
   * @returns a snapshot without credentials or PKCE secrets.
   */
  abstract getState(): Promise<AccountView>
  /**
   * Query Platform profile independently of wallet balances.
   * A ready result whose stable profile ID first becomes available or changes notifies identity-enabled watch
   * consumers, so they re-read getPlatformSession; repeated IDs stay silent.
   * @param client - identity of the requesting UI for this call.
   * @returns profile outcome, or null if signed out or the grant changed during the query.
   */
  abstract getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null>
  /**
   * Query Platform recharge and bonus wallet balances independently of profile data.
   * @param client - identity of the requesting UI for this call.
   * @returns balance outcome, including not-provided for identity-only accounts, or null after sign-out or grant replacement.
   */
  abstract getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null>
  /**
   * Query the granted bonuses Platform has not yet recorded as displayed.
   * @param client - identity of the requesting UI for this call; its language selects the server-authored message.
   * @returns bonuses with their account, or null if signed out or the grant changed during the query.
   */
  abstract getUnnotifiedBonuses(client: AccountClientMetadata): Promise<AccountBonusBatch | null>
  /**
   * Record one displayed bonus as notified for the account it belongs to.
   * @param accountId - account the notification was read for; a different current account is never acknowledged.
   * @param orderId - granted bonus order the user saw.
   * @param client - identity of the requesting UI for this call.
   * @returns true once Platform records the acknowledgement; false if signed out or the account changed.
   */
  abstract ackBonusNotified(accountId: AccountUserId, orderId: AccountBonusOrderId, client: AccountClientMetadata): Promise<boolean>
  /**
   * Join an active attempt or start browser authorization.
   * @param client - identity of the requesting UI; a new attempt captures it, and joining retains the original attempt's identity.
   * @param callbackOrigin - browser-accessible loopback HTTP origin, including any SSH local port.
   * @param loginSource - initiating UI, used to return from a failed exchange.
   * @returns the initial snapshot without waiting for browser approval.
   */
  abstract startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView>
  /**
   * Create an email account, then continue with the same browser grant used by {@link startSignIn}.
   * Product features keep using that grant.
   * @param client - identity of the requesting UI.
   * @param callbackOrigin - browser-accessible loopback HTTP origin.
   * @param loginSource - initiating UI.
   * @param email - address for the new account.
   * @param password - secret chosen for the new account.
   * @returns the login snapshot or the retry delay for a temporarily limited password check. The default service rejects the call.
   */
  register(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    void client; void callbackOrigin; void loginSource; void email; void password
    return Promise.reject(new Error('account: registration is unavailable'))
  }
  /**
   * Check an email and password, then continue with the same browser grant used by {@link startSignIn}.
   * @param client - identity of the requesting UI.
   * @param callbackOrigin - browser-accessible loopback HTTP origin.
   * @param loginSource - initiating UI.
   * @param email - address of an existing account.
   * @param password - secret for that account.
   * @returns the login snapshot. The default service has no directory and rejects the call.
   */
  signInWithPassword(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', email: string, password: string): Promise<AccountView> {
    void client; void callbackOrigin; void loginSource; void email; void password
    return Promise.reject(new Error('account: password sign-in is unavailable'))
  }
  /** Send a private recovery code through the account provider.
   * @param _email - account address.
   * @returns the delay before requesting another code.
   */
  requestPasswordReset(_email: string): Promise<{ readonly sent: true; readonly cooldownSeconds: number }> {
    return Promise.reject(new Error('Password recovery is unavailable.'))
  }

  /** Consume a recovery code and replace the account password.
   * @param _token - privately delivered code.
   * @param _password - new credential.
   * @returns a committed reset receipt.
   */
  resetPassword(_token: string, _password: string): Promise<{ readonly reset: true }> {
    return Promise.reject(new Error('Password recovery is unavailable.'))
  }

  /**
   * Prove an account with Google, GitHub, or Apple, then continue with the same browser grant.
   * @param client - identity of the requesting UI.
   * @param callbackOrigin - browser-accessible loopback HTTP origin.
   * @param loginSource - initiating UI.
   * @param provider - external account provider.
   * @param intent - create an account, or enter an existing one.
   * @returns the login snapshot. The default service has no provider clients and rejects the call.
   */
  startOAuth(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop', provider: 'google' | 'github' | 'apple', intent: 'login' | 'register'): Promise<AccountView> {
    void client; void callbackOrigin; void loginSource; void provider; void intent
    return Promise.reject(new Error('account: provider sign-in is unavailable'))
  }
  /**
   * Cancel only the named attempt; committing attempts settle before returning.
   * @param id - attempt identity from this Host.
   * @returns state after cancellation or an already-started commit.
   */
  abstract cancelSignIn(id: SignInAttemptId): Promise<AccountView>
  /**
   * Remove the local grant while retaining API keys; the provider revokes it in the background.
   * @param client - identity of the requesting UI, captured for the background revocation retries.
   * @returns the signed-out state after local removal; remote failures never restore the grant.
   */
  abstract signOut(client: AccountClientMetadata): Promise<AccountView>
  /**
   * Subscribe to snapshots including a complete initial state.
   * @param signal - subscription lifetime; ending it never cancels login.
   * @param includeIdentityChanges - also notify when cached Platform identity changes; defaults to false.
   * @returns complete snapshots as account state changes.
   */
  abstract watch(signal: AbortSignal, includeIdentityChanges?: boolean): AsyncIterable<AccountView>
  /**
   * Resolve a credential only for the inference origin allowed by the provider.
   * @param url - actual request destination or API base URL.
   * @returns stored token, or undefined for other origins or a signed-out account.
   */
  abstract resolveToken(url: string): Promise<string | undefined>
  /**
   * Remove an inference-rejected token only while it still matches the stored login.
   * @param token - token captured by the rejected inference request.
   * @returns after matching credentials are removed and the expiry notification is emitted.
   */
  abstract rejectToken(token: string): Promise<void>
  /**
   * Read credentials for the configured Platform origin, bound to their issuing environment, and
   * pair them with the account ID from the last successful profile read; no profile request is made.
   * @returns a Host-only snapshot, or null while signed out or when the credential changed during the read.
   */
  abstract getPlatformSession(): Promise<PlatformSession | null>
  /**
   * Read existing login identity without creating a device or returning credentials.
   * @returns optional device/account identifiers and the provider's OS version string.
   */
  abstract getDeviceIdentity(): Promise<{ deviceId?: string; userId?: AccountUserId; osVersion: string }>
  /**
   * Persist or clear a runtime OAuth client registration for Google or GitHub.
   * @param input - provider and OAuth client credentials.
   * @returns updated client-safe account state reflecting provider readiness.
   */
  configureOAuthProvider(input: ConfigureOAuthClientInput): Promise<AccountView> {
    void input
    return Promise.reject(new Error('account: oauth configuration is unavailable'))
  }

  /**
   * Verify a Google or GitHub access token live against the provider API and sign in the verified identity.
   * @param provider - external provider that issued the token.
   * @param token - live access token or personal access token to verify.
   * @returns updated account state after admitting the verified identity.
   */
  signInWithVerifiedToken(provider: 'google' | 'github', token: string): Promise<AccountView> {
    void provider; void token
    return Promise.reject(new Error('account: verified token sign-in is unavailable'))
  }

  /**
   * Start GitHub OAuth Device Authorization Flow and poll until approval, denial, or expiry.
   * @param provider - external provider supporting device authorization.
   * @param clientId - optional GitHub OAuth app client id override.
   * @returns account state carrying the active device code prompt.
   */
  startDeviceFlow(provider: 'github', clientId?: string): Promise<AccountView> {
    void provider; void clientId
    return Promise.reject(new Error('account: device flow is unavailable'))
  }

  /**
   * Read the currently active verified account identity for Host-side isolation.
   * @returns active verified identity, or null when signed out.
   */
  getActiveIdentity(): Promise<ActiveAccountIdentity | null> {
    return Promise.resolve(null)
  }

  /**
   * Check whether at least one account has been registered on this Host.
   * @returns true when the local account directory holds any registered account.
   */
  hasRegisteredAccounts(): Promise<boolean> {
    return Promise.resolve(false)
  }

  /**
   * Read the active principal scope for credential and settings isolation.
   * @returns `'account-<userId>'` while signed in, `'signed-out'` when accounts exist
   *   with none active, or `null` in legacy local-owner mode.
   */
  principalScope?(): string | null

  /**
   * Sessions the signed-in person may see. The default keeps every session.
   * @param ids - session ids being listed.
   * @returns the visible subset.
   */
  sessionVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set(ids))
  }

  /**
   * Remember which account created a session. The default records nothing.
   * @param _id - new session id.
   */
  noteSession(_id: string): Promise<void> {
    return Promise.resolve()
  }

  /**
   * Workspaces the signed-in person may see. The default keeps every workspace.
   * @param ids - workspace ids being listed.
   * @returns the visible subset.
   */
  workspaceVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set(ids))
  }

  /**
   * Remember which account created or attached a workspace. The default records nothing.
   * @param _id - workspace id.
   */
  noteWorkspace(_id: string): Promise<void> {
    return Promise.resolve()
  }

  /**
   * Change the Orsus display name or picture without changing the bound provider account.
   * @param _name - replacement name, or null to show the provider name again.
   * @param _avatar - data URL, null to show the provider picture, or undefined to leave the picture.
   * @returns the profile after the change, or null when nobody is signed in.
   */
  updateLocalProfile(_name: string | null | undefined, _avatar: string | null | undefined): Promise<AccountDetails['profile'] | null> {
    return Promise.resolve(null)
  }

  /**
   * Persist the Coordination Hub mode (`official` or `self-hosted`) and optional self-hosted URL.
   * @param input - coordination server mode and optional custom origin.
   * @returns updated client-safe account state reflecting the active coordination server.
   */
  setCoordinationServer(input: SetCoordinationServerInput): Promise<AccountView> {
    void input
    return Promise.reject(new Error('account: coordination server configuration is unavailable'))
  }

  /**
   * Probe a Coordination Hub server URL for health and advertised capabilities.
   * @param origin - optional server URL to probe; defaults to the currently active coordination server.
   * @returns reachability status, normalized origin, version, and advertised features.
   */
  probeCoordinationServer(origin?: string): Promise<AccountCoordinationProbeResult> {
    void origin
    return Promise.reject(new Error('account: coordination server probe is unavailable'))
  }

  /**
   * Read the active Coordination Hub origin and signed bearer token for Host-side Space sync.
   * @returns hub origin and signed bearer token, or null when no hub session is stored.
   */
  getCoordinationSession?(): Promise<{ readonly origin: string; readonly hubToken: string } | null>
}
export default OrsusAccount


/** Merge Cookie header pairs by case-sensitive name, retaining unrelated cookies.
 * @param base - existing request cookies.
 * @param override - deployment cookies whose values take precedence.
 * @returns one Cookie header with at most one pair per name.
 */
export function mergePlatformCookies(base: string, override: string): string {
  const cookies = new Map<string, string>()
  for (const header of [base, override]) {
    for (const pair of header.split(';')) {
      const separator = pair.indexOf('=')
      if (separator < 1) continue
      cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim())
    }
  }
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
}

/**
 * Identify native desktop API requests; null leaves non-desktop requests unchanged.
 * @param platform - Operating system supplied by the desktop composition.
 * @returns Platform request headers shared by account and update-policy clients.
 */
export function desktopClientHeaders(platform: 'darwin' | 'win32' | null): Record<string, string> {
  if (platform === null) return {}
  return { 'x-client-platform': platform === 'win32' ? 'desktop-win' : 'desktop-mac' }
}

/**
 * Build the Platform client identity headers for one call.
 * @param platform - Operating system supplied by the desktop composition; null identifies the client as web.
 * @param client - identity of the requesting UI for this call.
 * @returns the five client headers; the bundle ID is intentionally empty.
 */
export function platformClientHeaders(platform: 'darwin' | 'win32' | null, client: AccountClientMetadata): Record<string, string> {
  return {
    'x-client-bundle-id': '',
    'x-client-platform': 'web',
    ...desktopClientHeaders(platform),
    'x-client-version': client.version,
    'x-client-locale': platformWireLocale(client.locale),
    'x-client-timezone-offset': String(client.timezoneOffsetSeconds),
  }
}

/**
 * Reduce a caller's UI language to the region-tagged Platform locale.
 * Shares one normalization with the header and with request body locale fields.
 * @param locale - active UI language such as `zh-CN`, `zh_TW`, or `en-US`.
 * @returns the region-tagged Platform locale for that language, `zh_CN` or `en_US`.
 */
export function platformWireLocale(locale: string): 'zh_CN' | 'en_US' {
  return locale.toLowerCase().split(/[-_]/)[0] === 'zh' ? 'zh_CN' : 'en_US'
}
