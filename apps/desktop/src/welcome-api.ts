/** Operations available to the isolated native welcome renderer. */

import type { AccountAuthIntent, AccountOAuthProvider, AccountView, ConfigureOAuthClientInput, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { ProductEventMap } from '@moonweaveai/orsus-client-product-analytics/types'
import type { DesktopLocale } from './locale.ts'

/** Private native welcome channels, installed only while its window exists. */
export const WELCOME_IPC = {
  saveApiKey: 'orsus-welcome:save-api-key',
  register: 'orsus-welcome:register',
  password: 'orsus-welcome:password',
  oauth: 'orsus-welcome:oauth',
  configureOAuth: 'orsus-welcome:configure-oauth',
  verifyToken: 'orsus-welcome:verify-token',
  startDeviceFlow: 'orsus-welcome:start-device-flow',
  requestReset: 'orsus-welcome:request-password-reset',
  resetPassword: 'orsus-welcome:reset-password',
  providers: 'orsus-welcome:providers',
  models: 'orsus-welcome:models',
  analytics: 'orsus-welcome:analytics',
  analyticsEnabled: 'orsus-welcome:analytics-enabled',
  skip: 'orsus-welcome:skip',
  start: 'orsus-welcome:start',
  cancel: 'orsus-welcome:cancel',
  copyLink: 'orsus-welcome:copy-link',
  reopenLink: 'orsus-welcome:reopen-link',
  readProfile: 'orsus-welcome:read-profile',
  readAccountPicture: 'orsus-welcome:read-account-picture',
  finishProfile: 'orsus-welcome:finish-profile',
  getState: 'orsus-welcome:get-state',
  state: 'orsus-welcome:state',
  takeNotice: 'orsus-welcome:take-notice',
} as const

/** Credential writes return a safe outcome without exposing Host diagnostics. */
export type WelcomeSaveResult = { readonly ok: true } | {
  readonly ok: false
  /** The key was saved and the requested default model could not be applied. */
  readonly reason?: 'default-model'
}

/** Account that just signed in on this device for the first time. */
export interface WelcomeProfileStart {
  /** Name of the account. */
  readonly name: string
  /** Service it signed in with, absent for an email account. */
  readonly provider?: 'google' | 'github'
  /** Whether {@link WelcomeApi.readAccountPicture} has a picture to load. */
  readonly picture: boolean
}

/** Name and picture shown in Orsus; null shows that of the account. */
export interface WelcomeProfileChange {
  readonly name: string | null
  /** PNG or JPEG as a `data:` address. */
  readonly avatar: string | null
}

/** One provider the welcome form can store a key for. */
export interface WelcomeProvider {
  /** Route id used by model requests. */
  readonly id: string
  /** Name shown in the provider list. */
  readonly name: string
}

/** One model a selected provider can call. */
export interface WelcomeModel {
  /** Model id sent in requests. */
  readonly id: string
  /** Name shown beside the id. */
  readonly name: string
}

/** One-time notification retained by the main process until Welcome receives it. */
export type WelcomeNotice = 'session-expired' | 'signed-out'

type WelcomeEventName = 'auth_page_view' | 'auth_page_click' | 'api_key_save_click'

/** Host-owned operations used by the welcome window. */
export interface WelcomeOperations {
  /** @param eventName - allowed welcome event. @param attributes - approved fields without credentials. */
  analytics?<K extends WelcomeEventName>(eventName: K, attributes: ProductEventMap[K]): Promise<void>
  /** @returns the Host's current effective collection policy. */
  analyticsEnabled(): Promise<boolean>
  /** @returns the pending notification, clearing it before another renderer can receive it. */
  takeNotice(): Promise<WelcomeNotice | undefined>
  /** @returns current account snapshot without waiting for the next watch emission. */
  getAccountState?(): Promise<AccountView>
  /** @returns account state after starting a login attempt. */
  startSignIn(): Promise<AccountView>
  /** @param email - new account address. @param password - chosen secret. */
  register(email: string, password: string): Promise<AccountView>
  /** @param email - existing account address. @param password - account secret. */
  signInWithPassword(email: string, password: string): Promise<AccountView>
  /** @param email - account address. @returns server-provided resend cooldown seconds. */
  requestPasswordReset(email: string): Promise<number>
  /** @param token - emailed code. @param newPassword - replacement secret. */
  resetPassword(token: string, newPassword: string): Promise<void>
  /** @param provider - external account provider. @param intent - create an account or enter one. */
  startOAuth(provider: AccountOAuthProvider, intent: AccountAuthIntent): Promise<AccountView>
  /** @param input - runtime OAuth client credentials to persist on this Host. @returns updated account state. */
  configureOAuthProvider?(input: ConfigureOAuthClientInput): Promise<AccountView>
  /**
   * @param provider - external provider that issued the token.
   * @param token - live access token to verify.
   * @returns updated account state.
   */
  signInWithVerifiedToken?(provider: 'google' | 'github', token: string): Promise<AccountView>
  /**
   * @param provider - external provider supporting device flow.
   * @param clientId - optional GitHub OAuth client id.
   * @returns updated account state.
   */
  startDeviceFlow?(provider: 'github', clientId?: string): Promise<AccountView>
  /** @param id - attempt to cancel. @returns the settled state. */
  cancelSignIn(id: SignInAttemptId): Promise<AccountView>
  /** @param id - current waiting attempt whose authorization URL is copied to the system clipboard. */
  copySignInLink(id: SignInAttemptId): Promise<void>
  /** @param id - current waiting attempt to reopen in the system browser. */
  reopenSignInLink(id: SignInAttemptId): Promise<void>
  /** @returns name of the account that just signed in for the first time, and whether it has a picture. */
  readProfile(): Promise<WelcomeProfileStart>
  /** @returns the picture of that account as an embedded image, or null when it cannot be loaded. */
  readAccountPicture(): Promise<string | null>
  /** @param change - name and picture shown in Orsus, each null to show that of the account; null as a whole changes nothing. */
  finishProfile(change: WelcomeProfileChange | null): Promise<void>

  /**
   * Providers the welcome form can configure, in display order.
   * @returns directory rows without credentials.
   */
  listProviders(): Promise<readonly WelcomeProvider[]>
  /**
   * Models the selected provider can call.
   * @param providerId - route chosen in the form.
   * @param apiKey - key typed for this lookup; it is not stored.
   * @returns advertised models, or an empty list when the provider lists none.
   */
  listModels(providerId: string, apiKey: string): Promise<readonly WelcomeModel[]>
  /**
   * Store the chosen provider's key before entering the workspace.
   * @param providerId - route chosen in the form.
   * @param value - validated, trimmed API key.
   * @param modelId - optional model selected from this provider's live catalogue.
   * @returns whether the write completed, without private error details.
   */
  saveApiKey(providerId: string, value: string, modelId?: string): Promise<WelcomeSaveResult>
  /**
   * Enter the workspace without writing an onboarding-completion setting.
   * @returns completion after the workspace opens.
   */
  skip(): Promise<void>
}

/** The renderer receives localized copy, login operations, and safe account snapshots. */
export type WelcomeApi = DesktopLocale & WelcomeOperations & {
  /** Version embedded in the running Desktop build. */
  readonly buildVersion: string
  /** @param listener - safe account snapshot recipient. @returns subscription disposer. */
  onAccountState(listener: (state: AccountView) => void): () => void
}

/** Authentication facts supplied at cold start or after a completed sign-out. */
export interface WelcomeAuthentication {
  readonly loggedIn: boolean
  readonly hasApiKey: boolean
}

/**
 * Decide whether a startup or sign-out requires the welcome entry.
 * @param authentication - current account and independently stored API-key facts.
 * @returns true only when neither authentication route is configured.
 */
export function needsWelcome(authentication: WelcomeAuthentication): boolean {
  return !authentication.loggedIn && !authentication.hasApiKey
}
