/** Browser-safe views for owner-driven Maimai phone verification; provider grants remain Host-only. */
import type { Branded } from '@moonweaveai/cantilune-brand'

/** Opaque local OTP transaction identifier returned to the owner. */
export type MaimaiNativeAuthorizationState = Branded<'MaimaiNativeAuthorizationState'>

/** Provider challenge shown before OTP delivery; its transaction token remains Host-only. */
export type MaimaiNativeChallenge = { kind: 'image'; image: string; placeholder?: string } | { kind: 'yidun'; captchaId: string }

/** Owner-completed challenge. Widget results must come from the provider's official verification UI. */
export type MaimaiNativeChallengeAnswer = { kind: 'image'; answer: string } | { kind: 'yidun'; validation: string }

/** Expiring OTP attempt without mobile numbers, transaction tokens or access tokens. */
export interface MaimaiNativeAuthorization {
  state: MaimaiNativeAuthorizationState
  expiresAt: string
  status: 'otp-sent' | 'challenge'
  challenge?: MaimaiNativeChallenge
}

/** Display name from the successfully verified native login response. */
export interface MaimaiNativeConnection {
  account: string
}

/** First-party registration and additional verification never create a connected account. */
export type MaimaiNativeCompletion = { kind: 'connected'; connection: MaimaiNativeConnection }
  | { kind: 'registration-required' } | { kind: 'verification-required' }
