/** Owner-safe discovery and authorization for the bundled local WeChat article provider. */
import type { Branded } from '@moonweaveai/cantilune-brand'

/** Opaque candidate from one current OS-account discovery; local paths never cross the UI API. */
export type WechatSetupCandidateId = Branded<'WechatSetupCandidateId'>

/** One discovered local WeChat account, without storage paths or credentials. */
export interface WechatSetupCandidate {
  id: WechatSetupCandidateId
  label: string
}

/** Why a local account cannot yet provide subscription articles. */
export type WechatSetupUnavailableReason = 'unsupported-host' | 'native-runtime-missing' | 'permission-required'
  | 'no-local-account' | 'setup-failed' | 'authorization-required' | 'provider-disabled' | 'restart-required'
  | 'profile-read-only' | 'profile-conflict' | 'needs-supported-authorization' | 'configured-not-connected'

/** Discovery readiness never implies login; connected is present only after the actual reader and account key are verified. */
export type WechatSetupState = { status: 'ready'; candidates: readonly WechatSetupCandidate[]; connected?: WechatSetupCandidateId }
  | { status: 'unavailable'; reason: WechatSetupUnavailableReason }

/** Bundled provider's host-only management. The implementation owns OS discovery, grants and configuration transactions. */
export interface WechatFeedOnboarding {
  /** Discover fixed-location OS accounts without accepting caller-supplied paths.
   * @param signal - Cancellation of account discovery.
   * @returns Safe candidates, current verified selection, or an actionable unavailable state.
   */
  discover(signal: AbortSignal): Promise<WechatSetupState>
  /** Verify supported authorization, then persist the selected article source without disabling other captures or clearing grants.
   * @param candidate - Opaque identifier from current discovery.
   * @param signal - Cancellation before the configuration commit; a committed selection is retained.
   * @returns Connected only with a matching runtime key; failures preserve settings before commit or report configured-not-connected.
   */
  connect(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState>
}
