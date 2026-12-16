/**
 * Browser entrypoint for `@moonweaveai/orsus-experimental-client-ui-screen-bar`.
 * Registers the typed EN/ZH `screen-bar` locale dictionaries on `ctx.locale` and exports the
 * floating bar components, standalone mount helper, streaming voice pipeline, and Settings
 * `"Show again"` preferences store factory.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/client
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { en, NS, zh } from './locales.ts'

export {
  Pcm20msFramer,
  SCREEN_BAR_AUDIO_WORKLET_SOURCE,
  SCREEN_BAR_PCM_FRAME_MS,
  SCREEN_BAR_PCM_SAMPLE_RATE,
  ScreenBarVoiceCapture,
  type FramedPcmPacket,
  type ScreenBarAudioSink,
  type ScreenBarVoiceCaptureOptions,
  type WorkletPcmFrameMessage,
} from './audio-worklet.ts'
export { mountScreenBarApp, type MountScreenBarAppOptions } from './bar-entry.tsx'
export { FirstUseSheet, hasRequiredScreenPermissions, type FirstUseSheetProps } from './FirstUseSheet.tsx'
export {
  createScreenBarTranslator,
  en,
  NS,
  zh,
  type ScreenBarKey,
  type ScreenBarLocaleId,
  type ScreenBarTranslate,
  type ScreenBarTranslateParams,
} from './locales.ts'
export { ReviewCard, type ReviewCardProps } from './ReviewCard.tsx'
export { ScreenBar, type ScreenBarProps, type ScreenBarVoiceStatus } from './ScreenBar.tsx'
export {
  CLIENT_DEFAULT_SCREEN_BAR_CONFIG,
  resolveClientScreenBarConfig,
  ScreenBarApp,
  type ScreenBarAppProps,
} from './ScreenBarApp.tsx'
export {
  SpeculativeVoiceController,
  type SpeculativeVoiceCallbacks,
  type SpeculativeVoiceOptions,
  type SpeculativeVoiceSnapshot,
  type VoiceClockFacade,
} from './speculative-voice.ts'
export {
  createScreenBarPreferencesStore,
  type ScreenBarPreferencesSnapshot,
  type ScreenBarPreferencesStore,
  type ScreenBarPreferencesStoreOptions,
  type ScreenBarStorageLike,
} from './store.ts'
export { VoiceWaveform, type VoiceWaveformProps } from './VoiceWaveform.tsx'
export type * from '../types.ts'

/** Cordis services required by the browser plugin entrypoint. */
export const inject = ['locale'] as const

/**
 * Register the `screen-bar` EN and ZH locale dictionaries on the client `locale` service.
 * Standalone bar windows mount directly via {@link mountScreenBarApp} without the full client store.
 * @param ctx - Client Cordis context owning `locale`.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
}
