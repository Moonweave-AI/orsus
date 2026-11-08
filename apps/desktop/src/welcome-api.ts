/** Operations available to the isolated native welcome renderer. */

import type { AccountAuthIntent, AccountOAuthProvider, AccountView, SignInAttemptId } from '@moonweaveai/dsh-cantilune-account/types'
import type { ProductEventMap } from '@moonweaveai/dsh-client-product-analytics/types'
import type { DesktopLocale } from './locale.ts'

/** Private native welcome channels, installed only while its window exists. */
export const WELCOME_IPC = {
  saveApiKey: 'dsh-welcome:save-api-key',
  register: 'dsh-welcome:register',
  password: 'dsh-welcome:password',
  oauth: 'dsh-welcome:oauth',
  providers: 'dsh-welcome:providers',
  models: 'dsh-welcome:models',
  analytics: 'dsh-welcome:analytics',
  analyticsEnabled: 'dsh-welcome:analytics-enabled',
  skip: 'dsh-welcome:skip',
  start: 'dsh-welcome:start',
  cancel: 'dsh-welcome:cancel',
  copyLink: 'dsh-welcome:copy-link',
  state: 'dsh-welcome:state',
  takeNotice: 'dsh-welcome:take-notice',
} as const

/** Credential writes return a safe outcome without exposing Host diagnostics. */
export type WelcomeSaveResult = { readonly ok: true } | { readonly ok: false }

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
export type WelcomeNotice = 'session-expired'

type WelcomeEventName = 'auth_page_view' | 'auth_page_click' | 'api_key_save_click'

/** Host-owned operations used by the welcome window. */
export interface WelcomeOperations {
  /** @param eventName - allowed welcome event. @param attributes - approved fields without credentials. */
  analytics?<K extends WelcomeEventName>(eventName: K, attributes: ProductEventMap[K]): Promise<void>
  /** @returns the Host's current effective collection policy. */
  analyticsEnabled(): Promise<boolean>
  /** @returns the pending notification, clearing it before another renderer can receive it. */
  takeNotice(): Promise<WelcomeNotice | undefined>
  /** @returns account state after starting a login attempt. */
  startSignIn(): Promise<AccountView>
  /** @param email - new account address. @param password - chosen secret. */
  register(email: string, password: string): Promise<AccountView>
  /** @param email - existing account address. @param password - account secret. */
  signInWithPassword(email: string, password: string): Promise<AccountView>
  /** @param provider - external account provider. @param intent - create an account or enter one. */
  startOAuth(provider: AccountOAuthProvider, intent: AccountAuthIntent): Promise<AccountView>
  /** @param id - attempt to cancel. @returns the settled state. */
  cancelSignIn(id: SignInAttemptId): Promise<AccountView>
  /** @param id - current waiting attempt whose authorization URL is copied to the system clipboard. */
  copySignInLink(id: SignInAttemptId): Promise<void>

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
   * @returns whether the write completed, without private error details.
   */
  saveApiKey(providerId: string, value: string): Promise<WelcomeSaveResult>
  /**
   * Enter the workspace without writing an onboarding-completion setting.
   * @returns completion after the workspace opens.
   */
  skip(): Promise<void>
}

/** The renderer receives localized copy, login operations, and safe account snapshots. */
export type WelcomeApi = DesktopLocale & WelcomeOperations & {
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
