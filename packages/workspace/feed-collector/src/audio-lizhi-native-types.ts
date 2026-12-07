/** Owner-safe views for the native Lizhi password-login attempt. Credentials remain Host-only. */
import type { Branded } from '@moonweaveai/cantilune-brand'

/** Opaque local attempt; it is never a provider credential. */
export type LizhiNativeAuthorizationState = Branded<'LizhiNativeAuthorizationState'>

/** Explicitly requested local password-login attempt. */
export interface LizhiNativeAuthorization {
  state: LizhiNativeAuthorizationState
  expiresAt: string
}

/** Actor issued by the native login endpoint, without phone or service credentials. */
export interface LizhiNativeConnection {
  actor: string
  account: string
}
