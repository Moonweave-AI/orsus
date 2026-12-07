/** Browser-safe views of owner-driven Yangshipin native phone verification. */
import type { Branded } from '@moonweaveai/cantilune-brand'

/** Opaque local phone verification attempt. */
export type YangshipinNativeAuthorizationState = Branded<'YangshipinNativeAuthorizationState'>

/** Tencent verification requested by the native SMS issuer. */
export interface YangshipinNativeChallenge { kind: 'tencent'; captchaId: '2041992472' }

/** Result produced by the official Tencent widget after interactive verification. */
export interface YangshipinNativeChallengeAnswer { kind: 'tencent'; ticket: string; randStr: string }

/** Expiring verification view without phone numbers or provider credentials. */
export interface YangshipinNativeAuthorization {
  state: YangshipinNativeAuthorizationState
  expiresAt: string
  status: 'otp-sent' | 'challenge'
  challenge?: YangshipinNativeChallenge
}

/** Verified account label from the native login response. */
export interface YangshipinNativeConnection { account: string }

/** Additional first-party registration or verification never creates a connected account. */
export type YangshipinNativeCompletion = { kind: 'connected'; connection: YangshipinNativeConnection }
  | { kind: 'registration-required' } | { kind: 'verification-required' }
