/** Owner-safe BeReal SMS authorization views; access and refresh tokens remain on the Host. */
import type { Branded } from '@moonweaveai/cantilune-brand'

/** Opaque local attempt, independent of the provider's SMS request identifier. */
export type BeRealNativeAuthorizationState = Branded<'BeRealNativeAuthorizationState'>

/** Pinned Prelude browser SDK configuration associated with one local SMS attempt. */
export interface BeRealNativeChallenge {
  readonly kind: 'prelude'
  readonly sdkKey: string
}

/** Expiring owner view; the challenge answer and provider transaction identifier are never persisted here. */
export interface BeRealNativeAuthorization {
  readonly state: BeRealNativeAuthorizationState
  readonly expiresAt: string
  readonly status: 'challenge' | 'otp-sent'
  readonly challenge?: BeRealNativeChallenge
}

/** Display identity confirmed by the provider's authenticated person/me response. */
export interface BeRealNativeConnection {
  readonly account: string
}

/** A verified existing account, or a first-party registration or identity-verification requirement. */
export type BeRealNativeCompletion = { readonly kind: 'connected'; readonly connection: BeRealNativeConnection }
  | { readonly kind: 'registration-required' }
  | { readonly kind: 'verification-required' }
