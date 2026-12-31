/** Native account commands and Gateway state stream; no renderer receives credentials. */
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { parseRemoteStreamServerMessage, REMOTE_STREAM_MUX_PATH } from '@moonweaveai/orsus-api-gateway/stream-protocol'
import type { AccountAuthIntent, AccountClientMetadata, AccountOAuthProvider, AccountProviderCapability, AccountView, ConfigureOAuthClientInput, DeviceCodePrompt, SignInAttemptId } from '@moonweaveai/orsus-account/types'

/** Authenticated unary caller shared with native onboarding. */
export type AccountInvoke = (request: { namespace: string; method: string; args: Record<string, unknown> }) => Promise<unknown>

/** Decode the UI-safe state received across HTTP or WebSocket. @param value - wire value. @returns account projection. */
export function accountView(value: unknown): AccountView {
  if (typeof value !== 'object' || value === null || !('status' in value)
    || !['signed-out', 'credential-stored'].includes(String(value.status)) || !('attempt' in value)) {
    throw new Error('desktop account: invalid state')
  }
  if (!('links' in value) || typeof value.links !== 'object' || value.links === null
    || !('usageUrl' in value.links) || typeof value.links.usageUrl !== 'string'
    || !('topUpUrl' in value.links) || typeof value.links.topUpUrl !== 'string') {
    throw new Error('desktop account: invalid platform links')
  }
  if (value.links.usageUrl !== '') validateBrowserDestination(value.links.usageUrl)
  if (value.links.topUpUrl !== '') validateBrowserDestination(value.links.topUpUrl)
  const attempt = value.attempt
  if (attempt !== null && (typeof attempt !== 'object' || !('id' in attempt) || typeof attempt.id !== 'string'
    || !('phase' in attempt) || !['initializing', 'waiting-browser', 'exchanging', 'committing', 'succeeded', 'cancelled', 'expired', 'failed'].includes(String(attempt.phase))
    || ('provider' in attempt && !['google', 'github', 'apple'].includes(String(attempt.provider)))
    || ('authorizeUrl' in attempt && typeof attempt.authorizeUrl !== 'string')
    || ('expiresAt' in attempt && (typeof attempt.expiresAt !== 'number' || !Number.isFinite(attempt.expiresAt)))
    || ('errorCode' in attempt && !['no-response', 'network', 'protocol', 'expired', 'storage', 'oauth-not-configured'].includes(String(attempt.errorCode))))) {
    throw new Error('desktop account: invalid attempt')
  }
  if (attempt !== null && 'authorizeUrl' in attempt) {
    validateBrowserDestination(String(attempt.authorizeUrl))
  }
  const deviceCode = attempt !== null && 'deviceCode' in attempt ? parseDeviceCode(attempt.deviceCode) : undefined
  const providers = 'providers' in value ? parseProviders(value.providers) : undefined
  const retry = 'passwordRetryAfterSeconds' in value ? value.passwordRetryAfterSeconds : undefined
  if (retry !== undefined && (typeof retry !== 'number' || !Number.isSafeInteger(retry) || retry < 1 || retry > 3600)) {
    throw new Error('desktop account: invalid password retry delay')
  }
  const parsed = value as AccountView
  if ('expired' in value && (value.expired !== true || parsed.status !== 'signed-out')) {
    throw new Error('desktop account: invalid expiry state')
  }
  return {
    status: parsed.status,
    ...(parsed.expired === true ? { expired: true } : {}),
    ...(retry === undefined ? {} : { passwordRetryAfterSeconds: retry }),
    ...(providers === undefined ? {} : { providers }),
    links: { usageUrl: parsed.links.usageUrl, topUpUrl: parsed.links.topUpUrl },
    attempt: parsed.attempt === null ? null : {
      id: parsed.attempt.id, phase: parsed.attempt.phase,
      ...parsed.attempt.provider === undefined ? {} : { provider: parsed.attempt.provider },
      ...parsed.attempt.authorizeUrl === undefined ? {} : { authorizeUrl: parsed.attempt.authorizeUrl },
      ...parsed.attempt.expiresAt === undefined ? {} : { expiresAt: parsed.attempt.expiresAt },
      ...parsed.attempt.errorCode === undefined ? {} : { errorCode: parsed.attempt.errorCode },
      ...deviceCode === undefined ? {} : { deviceCode },
      ...parsed.attempt.created === true ? { created: true } : {},
    },
  }
}

function parseDeviceCode(value: unknown): DeviceCodePrompt | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null
    || !('userCode' in value) || typeof value.userCode !== 'string' || value.userCode.length === 0
    || !('verificationUri' in value) || typeof value.verificationUri !== 'string'
    || !('expiresAt' in value) || typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) {
    throw new Error('desktop account: invalid device code')
  }
  validateBrowserDestination(value.verificationUri)
  return { userCode: value.userCode, verificationUri: value.verificationUri, expiresAt: value.expiresAt }
}

function parseProviders(value: unknown): AccountView['providers'] {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || !('google' in value) || !('github' in value)) {
    throw new Error('desktop account: invalid provider capabilities')
  }
  const apple = 'apple' in value && value.apple !== undefined ? parseProviderCapability(value.apple) : undefined
  return {
    google: parseProviderCapability(value.google),
    github: parseProviderCapability(value.github),
    ...(apple === undefined ? {} : { apple }),
  }
}

function parseProviderCapability(value: unknown): AccountProviderCapability {
  if (typeof value !== 'object' || value === null
    || !('mode' in value) || !['broker', 'oauth-pkce', 'device-flow', 'unconfigured'].includes(String(value.mode))
    || !('configured' in value) || typeof value.configured !== 'boolean') {
    throw new Error('desktop account: invalid provider capability')
  }
  const supportsDeviceFlow = 'supportsDeviceFlow' in value && typeof value.supportsDeviceFlow === 'boolean'
    ? value.supportsDeviceFlow
    : undefined
  return {
    mode: value.mode as AccountProviderCapability['mode'],
    configured: value.configured,
    ...(supportsDeviceFlow === undefined ? {} : { supportsDeviceFlow }),
  }
}

/** Only HTTP loopback or HTTPS destinations can leave the native app. */
function validateBrowserDestination(value: string): void {
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || !(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) {
    throw new Error('desktop account: invalid browser destination')
  }
}

/** Native account operations and explicitly owned stream lifetime. */
export interface DesktopAccountBackend {
  /** @returns current account snapshot. */
  state(): Promise<AccountView>
  /** @param client - this window's identity and current language. @returns new or already-running login attempt. */
  start(client: AccountClientMetadata): Promise<AccountView>
  /**
   * @param client - this window's identity.
   * @param email - new account address.
   * @param password - chosen secret.
   */
  register(client: AccountClientMetadata, email: string, password: string): Promise<AccountView>
  /**
   * @param client - this window's identity.
   * @param email - existing account address.
   * @param password - account secret.
   */
  signInWithPassword(client: AccountClientMetadata, email: string, password: string): Promise<AccountView>
  /** @param email - account address. @returns resend cooldown seconds. */
  requestPasswordReset(email: string): Promise<number>
  /** @param token - emailed code. @param newPassword - replacement secret. */
  resetPassword(token: string, newPassword: string): Promise<void>
  /**
   * @param client - this window's identity.
   * @param provider - external account provider.
   * @param intent - create an account or enter one.
   */
  startOAuth(client: AccountClientMetadata, provider: AccountOAuthProvider, intent: AccountAuthIntent): Promise<AccountView>
  /** @param input - runtime OAuth client credentials to persist on this Host. @returns updated account view. */
  configureOAuthProvider(input: ConfigureOAuthClientInput): Promise<AccountView>
  /** @param provider - token issuer. @param token - live access token to verify. @returns updated account view. */
  signInWithVerifiedToken(provider: 'google' | 'github', token: string): Promise<AccountView>
  /**
   * @param provider - provider supporting device authorization.
   * @param clientId - optional GitHub client id.
   * @returns updated account view.
   */
  startDeviceFlow(provider: 'github', clientId?: string): Promise<AccountView>
  /** @param client - the welcome window identity. @returns the name shown in Orsus and the address of the sign-in account's own picture. */
  profile(client: AccountClientMetadata): Promise<{ readonly name: string; readonly accountPicture: string | null }>
  /** @param change - display name and optional avatar to save. */
  saveProfile(change: { name?: string | null; avatar?: string | null }): Promise<void>
  /** @param id - attempt to cancel. @returns cancellation or completed commit state. */
  cancel(id: SignInAttemptId): Promise<AccountView>
  /** @param client - this window's identity. @returns state after local sign-out. */
  signOut(client: AccountClientMetadata): Promise<AccountView>
  /**
   * @param listener - state recipient.
   * @param failed - stream failure recipient.
   * @param expired - optional live credential-expiry recipient.
   * @param onAnalyticsEnabledChanged - optional Desktop collection-policy recipient; disconnected streams publish false.
   * @returns stream disposer.
   */
  watch(
    listener: (state: AccountView) => void, failed: () => void, expired?: () => void,
    onAnalyticsEnabledChanged?: (enabled: boolean) => void,
  ): () => void
}

/**
 * Connect native account operations to the standard authenticated Web backend.
 * @param origin - Host Web origin.
 * @param invoke - validated unary RPC caller.
 * @param cookies - Electron session cookie reader.
 * @returns account operations; watch callers own their subscriptions.
 */
export function desktopAccountBackend(origin: string, invoke: AccountInvoke, cookies: () => Promise<string>): DesktopAccountBackend {
  const call = async (method: string, args: Record<string, unknown> = {}): Promise<AccountView> =>
    accountView(await invoke({ namespace: 'account', method, args }))
  return {
    state: () => call('getState'),
    start: client => call('startSignIn', { client, callbackOrigin: new URL(origin).origin, loginSource: 'desktop' }),
    register: (client, email, password) => call('register', { client, callbackOrigin: new URL(origin).origin, loginSource: 'desktop', email, password }),
    signInWithPassword: (client, email, password) => call('signInWithPassword', { client, callbackOrigin: new URL(origin).origin, loginSource: 'desktop', email, password }),
    async requestPasswordReset(email) {
      const result = await invoke({ namespace: 'account', method: 'requestPasswordReset', args: { email } })
      if (typeof result !== 'object' || result === null || !('sent' in result) || result.sent !== true
        || !('cooldownSeconds' in result) || typeof result.cooldownSeconds !== 'number' || !Number.isSafeInteger(result.cooldownSeconds)
        || result.cooldownSeconds < 0) throw new Error('desktop account: invalid password recovery result')
      return result.cooldownSeconds
    },
    async resetPassword(token, newPassword) {
      const result = await invoke({ namespace: 'account', method: 'resetPassword', args: { token, newPassword } })
      if (typeof result !== 'object' || result === null || !('reset' in result) || result.reset !== true) {
        throw new Error('desktop account: password reset was not confirmed')
      }
    },
    startOAuth: (client, provider, intent) => call('startOAuth', { client, callbackOrigin: new URL(origin).origin, loginSource: 'desktop', provider, intent }),
    configureOAuthProvider: input => call('configureOAuthProvider', { input }),
    signInWithVerifiedToken: (provider, token) => call('signInWithVerifiedToken', { provider, token }),
    startDeviceFlow: (provider, clientId) => call('startDeviceFlow', { provider, ...(clientId === undefined ? {} : { clientId }) }),
    async profile(client) {
      const result = await invoke({ namespace: 'account', method: 'getProfile', args: { client } })
      if (typeof result !== 'object' || result === null || !('status' in result) || result.status !== 'ready'
        || !('value' in result) || typeof result.value !== 'object' || result.value === null
        || !('name' in result.value) || typeof result.value.name !== 'string') {
        throw new Error('desktop account: profile name is unavailable')
      }
      const picture = 'accountAvatarUrl' in result.value ? result.value.accountAvatarUrl : null
      return { name: result.value.name, accountPicture: typeof picture === 'string' && picture !== '' ? picture : null }
    },
    async saveProfile(change) {
      const result = await invoke({ namespace: 'account', method: 'updateLocalProfile', args: { change } })
      if (typeof result !== 'object' || result === null || !('status' in result) || result.status !== 'ready') {
        throw new Error('desktop account: profile update was not confirmed')
      }
    },
    cancel: attemptId => call('cancelSignIn', { attemptId }), signOut: client => call('signOut', { client }),
    watch(listener, failed, expired, onAnalyticsEnabledChanged) {
      let closed = false
      let socket: WebSocket | undefined
      let retry: ReturnType<typeof setTimeout> | undefined
      const connect = (): void => {
        const streamId = randomUUID()
        const expiryStreamId = randomUUID()
        const analyticsPolicyStreamId = randomUUID()
        void cookies().then((cookie) => {
          if (closed) return
          const url = new URL(REMOTE_STREAM_MUX_PATH, origin)
          url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
          socket = new WebSocket(url, { headers: { cookie, origin }, maxPayload: 65_536 })
          socket.on('open', () => {
            if (onAnalyticsEnabledChanged !== undefined) socket?.send(JSON.stringify({ type: 'open', streamId: analyticsPolicyStreamId, endpoint: 'productAnalytics/watchPolicy', payload: { args: {} } }))
            if (expired !== undefined) socket?.send(JSON.stringify({ type: 'open', streamId: expiryStreamId, endpoint: 'account/watchExpiry', payload: { args: {} } }))
            socket?.send(JSON.stringify({ type: 'open', streamId, endpoint: 'account/watch', payload: { args: {} } }))
          })
          socket.on('message', (data) => {
            try {
              const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
              const frame = parseRemoteStreamServerMessage(bytes.toString('utf8'))
              if (frame.streamId === analyticsPolicyStreamId) {
                if (frame.type === 'item' && typeof frame.value === 'boolean') onAnalyticsEnabledChanged?.(frame.value)
                else onAnalyticsEnabledChanged?.(false)
                return
              }
              if (frame.streamId === expiryStreamId && frame.type === 'item' && frame.value === 'session-expired') { expired?.(); return }
              if (frame.streamId !== streamId) throw new Error('desktop account: unexpected stream')
              if (frame.type === 'item') listener(accountView(frame.value))
              else socket?.close()
            } catch { socket?.close() }
          })
          socket.on('error', () => { socket?.close() })
          socket.on('close', () => { if (!closed) { onAnalyticsEnabledChanged?.(false); failed(); retry = setTimeout(connect, 1000) } })
        }).catch(() => { if (!closed) { onAnalyticsEnabledChanged?.(false); failed(); retry = setTimeout(connect, 1000) } })
      }
      connect()
      return () => { closed = true; onAnalyticsEnabledChanged?.(false); clearTimeout(retry); socket?.close() }
    },
  }
}
