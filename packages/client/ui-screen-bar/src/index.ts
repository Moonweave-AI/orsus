/**
 * Host facade for `@moonweaveai/orsus-client-ui-screen-bar`: validated configuration,
 * `OAF1` binary audio frame codec, and `ScreenVoiceStreamBridge` connecting bar audio packets to
 * `ctx.speechToText.openStream`. Browser UI lives under the `./client` entrypoint.
 * @module @moonweaveai/orsus-client-ui-screen-bar
 */

import type { Context } from '@moonweaveai/cordis'
import { DEFAULT_SCREEN_BAR_CONFIG, resolveScreenBarConfig, type ScreenBarPluginConfig } from './config.ts'
import { DesktopScreenHostBridge } from './host-ipc-bridge.ts'

export { Config, DEFAULT_SCREEN_BAR_CONFIG, resolveScreenBarConfig, type ScreenBarPluginConfig } from './config.ts'
export {
  DesktopScreenHostBridge,
  type DesktopScreenHostBridgeOptions,
  type HostScreenIpcChannel,
} from './host-ipc-bridge.ts'
export {
  isScreenBarNoticeCode,
  SCREEN_BAR_NOTICES,
  screenBarNotice,
  screenBarNoticeOf,
  type ScreenBarNoticeAction,
  type ScreenBarNoticeCode,
} from './notices.ts'
export {
  decodeOaf1Frame,
  encodeOaf1Frame,
  OAF1_HEADER_BYTES,
  OAF1_MAGIC,
  OAF1_MAX_PAYLOAD_BYTES,
  OAF1_VERSION,
  Oaf1FrameError,
  Oaf1StreamDecoder,
  type Oaf1ErrorCode,
  type Oaf1Frame,
  type Oaf1FrameInput,
} from './oaf1.ts'
export {
  buildApprovalReviewCard,
  buildQuestionReviewCard,
  cleanReviewText,
  type BuildApprovalReviewCardInput,
  type BuildQuestionReviewCardInput,
  type ScreenBarLocale,
  type UserQuestionIntentLike,
  type UserQuestionItemLike,
  type UserQuestionOptionLike,
} from './review-copy.ts'
export {
  DEFAULT_STOP_WORDS,
  isWholeStopUtterance,
  matchStopUtterance,
  normalizeStopCandidate,
} from './stop-words.ts'
export {
  ScreenVoiceStreamBridge,
  type ScreenBarSpeechPreparationSnapshot,
  type ScreenBarSpeechProviderSnapshot,
  type ScreenBarSpeechServiceFacade,
  type ScreenBarSpeechSnapshot,
  type ScreenVoiceStreamBridgeOptions,
} from './voice-bridge.ts'
export type * from './types.ts'

/** Cordis plugin name for the floating screen bar Host marker. */
export const name = 'client-ui-screen-bar'

/**
 * Validate Host-side configuration and mount the Electron Main <-> Host screen IPC bridge
 * when running inside the forked Desktop Host process.
 * Browser presentation and standalone bar mounting live in `./client`.
 * @param ctx - Host Cordis context.
 * @param rawConfig - Optional configuration overrides validated via {@link resolveScreenBarConfig}.
 */
export function apply(ctx: Context, rawConfig: ScreenBarPluginConfig = DEFAULT_SCREEN_BAR_CONFIG): void {
  const resolved = resolveScreenBarConfig(rawConfig)
  ctx.effect(() => {
    const bridge = new DesktopScreenHostBridge(ctx, {
      defaultAgentName: resolved.defaultAgentName,
      liveTextMaxChars: resolved.liveTextMaxChars,
      replyMaxChars: resolved.replyMaxChars,
      replyIntervalMs: resolved.replyIntervalMs,
      speechProviderId: resolved.speechProviderId,
      screenReadyWaitMs: resolved.screenReadyWaitMs,
      agentReadyWaitMs: resolved.agentReadyWaitMs,
    })
    return () => bridge.dispose()
  }, 'screen-bar: desktop host ipc bridge')
}
