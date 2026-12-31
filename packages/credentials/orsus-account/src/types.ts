/** Client-supplied request identity and client-safe account state; credentials never cross this projection. */
import type {} from '@moonweaveai/cordis'
import type { Branded } from '@moonweaveai/orsus-brand'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** Identity of the requesting UI for one account operation; the Host derives Platform request headers from it. */
export interface AccountClientMetadata {
  readonly version: string
  /** Active UI language; only its primary subtag selects the Platform wire locale. */
  readonly locale: string
  /** Offset from UTC in seconds, positive east of Greenwich. */
  readonly timezoneOffsetSeconds: number
}

/** Identity of one local login attempt, unrelated to the platform request ID. */
export type SignInAttemptId = Branded<'SignInAttemptId'>
/** External provider that can register or sign in a person. */
export type AccountOAuthProvider = 'google' | 'github' | 'apple'
/** Authentication provider that verified or created an account. */
export type AccountAuthProvider = AccountOAuthProvider | 'email'
/** Coordination Hub connection mode: official hosted hub or a self-hosted server URL. */
export type AccountCoordinationServerMode = 'official' | 'self-hosted'
/** Client-safe view of the active Coordination Hub server configuration. */
export interface AccountCoordinationServerView {
  readonly mode: AccountCoordinationServerMode
  readonly effectiveOrigin: string
  readonly officialOrigin: string
  readonly customOrigin: string
}
/** Connectivity probe result returned when testing a Coordination Hub server URL. */
export interface AccountCoordinationProbeResult {
  readonly ok: boolean
  readonly origin: string
  readonly version?: number
  readonly features?: readonly string[]
  readonly error?: string
}
/** Runtime Coordination Hub mode and optional self-hosted URL persisted by the Host. */
export interface SetCoordinationServerInput {
  readonly mode: AccountCoordinationServerMode
  readonly customOrigin?: string
}
/** Whether the person is creating an account or entering an existing one. */
export type AccountAuthIntent = 'login' | 'register'
/**
 * Safe failure codes rendered through the caller's locale dictionary.
 * `no-response`: fetch returned no Response; `network`: HTTP or account-detail retrieval failure.
 * `protocol`: invalid response or authorization data; `expired`: authorization expired;
 * `storage`: local credential access or commit failed;
 * `oauth-not-configured`: OAuth provider client credentials are not configured on this Host.
 */
export type SignInErrorCode = 'no-response' | 'network' | 'protocol' | 'expired' | 'storage' | 'oauth-not-configured'
/** Effective sign-in path available for one OAuth provider on this Host. */
export type AccountProviderAuthMode = 'broker' | 'oauth-pkce' | 'device-flow' | 'unconfigured'
/** Client-safe capability summary for one OAuth provider; secrets never cross this projection. */
export interface AccountProviderCapability {
  readonly mode: AccountProviderAuthMode
  readonly configured: boolean
  readonly supportsDeviceFlow?: boolean
}
/** Runtime OAuth client registration persisted by the Host credential store. */
export interface ConfigureOAuthClientInput {
  readonly provider: 'google' | 'github'
  readonly clientId: string
  readonly clientSecret?: string | null
}
/** Active device-code authorization instructions for polling-based sign-in. */
export interface DeviceCodePrompt {
  readonly userCode: string
  readonly verificationUri: string
  readonly expiresAt: number
}
/** Latest login attempt, including terminal outcomes until the next attempt. */
export interface SignInAttemptView {
  readonly id: SignInAttemptId
  readonly phase: 'initializing' | 'waiting-browser' | 'exchanging' | 'committing' | 'succeeded' | 'cancelled' | 'expired' | 'failed'
  readonly provider?: AccountOAuthProvider
  readonly authorizeUrl?: string
  readonly expiresAt?: number
  readonly errorCode?: SignInErrorCode
  readonly deviceCode?: DeviceCodePrompt
  /** This sign-in added the person to this device, so a client may offer to complete their profile once. */
  readonly created?: true
}
/** Alias for the latest login attempt projection. */
export type AccountAttemptView = SignInAttemptView
/** Browser destinations derived from the Host's platform configuration; never carry tokens. */
export interface AccountLinks {
  readonly usageUrl: string
  readonly topUpUrl: string
}
/** Stored-account presence is not a claim that the server has validated its token. */
export interface AccountView {
  readonly status: 'signed-out' | 'credential-stored'
  /** This Host removed the stored Platform grant after the provider rejected it. */
  readonly expired?: true
  /** Whether the current credential can authorize this deployment’s configured inference endpoint. */
  readonly hasPlatformGrant?: boolean
  /** Retry delay returned only when password sign-in is temporarily limited. */
  readonly passwordRetryAfterSeconds?: number
  /** Client-safe OAuth provider readiness for Google, GitHub, and optional Apple. */
  readonly providers?: {
    readonly google: AccountProviderCapability
    readonly github: AccountProviderCapability
    readonly apple?: AccountProviderCapability
  }
  /** Active Coordination Hub mode and URL configuration. */
  readonly coordinationServer?: AccountCoordinationServerView
  readonly links: AccountLinks
  readonly attempt: SignInAttemptView | null
}

/** Platform account identifier supplied by the current-user endpoint. */
export type AccountUserId = Branded<'AccountUserId'>
/** Active verified account identity shared with Host controllers and events. */
export interface ActiveAccountIdentity {
  readonly userId: AccountUserId
  readonly email: string
  readonly name: string
  readonly handle?: string | null
  readonly avatarUrl: string | null
  readonly providers: readonly AccountAuthProvider[]
  readonly verified: true
}
/** Display identity; contacts retain Platform masking. */
export interface AccountProfile {
  readonly id: AccountUserId | null
  readonly name: string | null
  readonly contact: string | null
  /** Account handle (such as GitHub login or email local-part) when available. */
  readonly handle?: string | null
  /** Profile image URL supplied by Platform, absent when no picture is configured. */
  readonly avatarUrl?: string | null
  /** Picture of the linked Google or GitHub account, also while an Orsus picture replaces it. */
  readonly accountAvatarUrl?: string | null
  /** Linked authentication providers for this account. */
  readonly providers?: readonly AccountAuthProvider[]
}
/** Platform recharge or bonus wallet balance; decimal strings retain server precision. */
export interface AccountWallet {
  readonly currency: 'CNY' | 'USD'
  readonly balance: string
}
/** Independent query outcomes allow profile and balance failures to render separately. */
export interface AccountDetails {
  readonly profile: { readonly status: 'ready'; readonly value: AccountProfile } | { readonly status: 'failed' }
  readonly balance: { readonly status: 'ready'; readonly value: readonly AccountWallet[]; readonly bonusWallets: readonly AccountWallet[] } | { readonly status: 'failed' } | { readonly status: 'not-provided' }
}

/** Identity of one granted bonus order; stable across devices and sign-ins. */
export type AccountBonusOrderId = Branded<'AccountBonusOrderId'>
/** One granted bonus Platform has not yet recorded as displayed; copy is server-authored. */
export interface AccountBonusNotification {
  /** Server-localized plain-text title; absent responses use the localized bonus title. */
  readonly title?: string
  readonly orderId: AccountBonusOrderId
  /** Optional Platform metadata, forwarded without validation. */
  readonly campaign?: JsonValue
  readonly amount?: JsonValue
  readonly currency?: JsonValue
  readonly grantedAt?: JsonValue
  /** Platform expiry timestamp; an empty string means the notice never expires. */
  readonly expiresAt: string
  /** Server-localized plain text ready for display. */
  readonly message: string
}
/** Unnotified bonuses with the account they belong to, in Platform order. */
export interface AccountBonusBatch {
  readonly accountId: AccountUserId
  readonly bonuses: readonly AccountBonusNotification[]
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /** Server rejection removed the current account credential; this notification is not replayed.
     * @mode emit
     */
    'orsus-account/session-expired'(): void
    /** An account model request requires the user to sign in.
     * @mode emit
     */
    'orsus-account/model-sign-in-required'(): void
    /** Active verified account identity changed after sign-in, switch, profile edit, or sign-out.
     * @mode emit
     * @param identity - active verified account identity, or null when signed out.
     */
    'orsus-account/identity-changed'(identity: ActiveAccountIdentity | null): void
  }
}
