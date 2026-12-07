/** Browser-safe views of one owner-driven Douban authorization. Provider credentials stay in Host storage. */
import type { Branded } from '@moonweaveai/cantilune-brand'

/** Opaque local authorization attempt; it is separate from the provider code. */
export type DoubanNativeAuthorizationState = Branded<'DoubanNativeAuthorizationState'>

/** Exact first-party authorization URL and the callback origin observed by the trusted Desktop window. */
export interface DoubanNativeAuthorization {
  state: DoubanNativeAuthorizationState
  url: string
  callbackUrl: string
  expiresAt: string
}

/** Account name and actor returned by the current-account endpoint. */
export interface DoubanNativeConnection {
  account: string
  actor: string
}
