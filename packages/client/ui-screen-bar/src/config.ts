/**
 * Validated configuration schema and explicit resolver for `@moonweaveai/orsus-client-ui-screen-bar`.
 * Every timing threshold, sample rate, and cadence is configurable rather than hardcoded.
 * @module @moonweaveai/orsus-client-ui-screen-bar/config
 */

import z from '@moonweaveai/schemastery'
import { DEFAULT_STOP_WORDS } from './stop-words.ts'
import type { ResolvedScreenBarConfig, ScreenBarConfigInput } from './types.ts'

/** Validated configuration object accepted by Cordis loader entries for this package. */
export type ScreenBarPluginConfig = ResolvedScreenBarConfig

/** Default configuration values matching design budgets and voice endpointing specs. */
export const DEFAULT_SCREEN_BAR_CONFIG: ResolvedScreenBarConfig = {
  speculativeStableMs: 600,
  speculativeMinChars: 6,
  speculativeEnergyCeiling: 0.045,
  waveformFps: 30,
  pauseResumeMs: 2500,
  stopChordMs: 1000,
  pushToTalkHoldMs: 280,
  heardEchoMs: 2000,
  permissionsPollMs: 1000,
  audioSampleRate: 16000,
  audioFrameMs: 20,
  defaultAgentName: 'Orsus',
  liveTextMaxChars: 280,
  replyMaxChars: 16_000,
  replyIntervalMs: 80,
  screenReadyWaitMs: 30_000,
  agentReadyWaitMs: 20_000,
  stopWords: DEFAULT_STOP_WORDS,
}

/** Schemastery schema validating deployment overrides from `cordis.yml`. */
export const Config: z<ScreenBarPluginConfig> = z.object({
  speculativeStableMs: z.number().min(100).max(5000).default(DEFAULT_SCREEN_BAR_CONFIG.speculativeStableMs),
  speculativeMinChars: z.number().min(1).max(120).default(DEFAULT_SCREEN_BAR_CONFIG.speculativeMinChars),
  speculativeEnergyCeiling: z.number().min(0.001).max(1).default(DEFAULT_SCREEN_BAR_CONFIG.speculativeEnergyCeiling),
  waveformFps: z.number().min(5).max(60).default(DEFAULT_SCREEN_BAR_CONFIG.waveformFps),
  pauseResumeMs: z.number().min(500).max(30000).default(DEFAULT_SCREEN_BAR_CONFIG.pauseResumeMs),
  stopChordMs: z.number().min(200).max(5000).default(DEFAULT_SCREEN_BAR_CONFIG.stopChordMs),
  pushToTalkHoldMs: z.number().min(80).max(2000).default(DEFAULT_SCREEN_BAR_CONFIG.pushToTalkHoldMs),
  heardEchoMs: z.number().min(300).max(10000).default(DEFAULT_SCREEN_BAR_CONFIG.heardEchoMs),
  permissionsPollMs: z.number().min(250).max(15000).default(DEFAULT_SCREEN_BAR_CONFIG.permissionsPollMs),
  audioSampleRate: z.union([z.const(16000), z.const(24000), z.const(48000)]).default(DEFAULT_SCREEN_BAR_CONFIG.audioSampleRate),
  audioFrameMs: z.number().min(10).max(100).default(DEFAULT_SCREEN_BAR_CONFIG.audioFrameMs),
  defaultAgentName: z.string().min(1).default(DEFAULT_SCREEN_BAR_CONFIG.defaultAgentName),
  liveTextMaxChars: z.natural().min(40).max(2000).default(DEFAULT_SCREEN_BAR_CONFIG.liveTextMaxChars),
  replyMaxChars: z.natural().min(200).max(100_000).default(DEFAULT_SCREEN_BAR_CONFIG.replyMaxChars),
  replyIntervalMs: z.natural().min(16).max(2000).default(DEFAULT_SCREEN_BAR_CONFIG.replyIntervalMs),
  speechProviderId: z.string().min(1).required(false),
  screenReadyWaitMs: z.natural().max(600_000).default(DEFAULT_SCREEN_BAR_CONFIG.screenReadyWaitMs),
  agentReadyWaitMs: z.natural().min(100).max(600_000).default(DEFAULT_SCREEN_BAR_CONFIG.agentReadyWaitMs),
  stopWords: (z.array(z.string().min(1)) as z<readonly string[]>).default(DEFAULT_STOP_WORDS),
})

const VALID_SAMPLE_RATES = new Set<number>([16000, 24000, 48000])

function assertRange(value: number, min: number, max: number, name: string): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`client-ui-screen-bar config: ${name} must be between ${min} and ${max}`)
  }
  return value
}

/**
 * Resolve and validate screen bar timing and audio parameters explicitly at the boundary.
 * Rejects out-of-range values loudly instead of silently clamping or applying hidden defaults inside loops.
 * @param input - Optional configuration overrides.
 * @returns Complete validated configuration object.
 */
export function resolveScreenBarConfig(input: ScreenBarConfigInput = {}): ResolvedScreenBarConfig {
  const sampleRate = input.audioSampleRate ?? DEFAULT_SCREEN_BAR_CONFIG.audioSampleRate
  if (!VALID_SAMPLE_RATES.has(sampleRate)) {
    throw new Error(`client-ui-screen-bar config: unsupported audioSampleRate ${String(sampleRate)}`)
  }
  const defaultAgentName = (input.defaultAgentName ?? DEFAULT_SCREEN_BAR_CONFIG.defaultAgentName).trim()
  if (defaultAgentName.length === 0) {
    throw new Error('client-ui-screen-bar config: defaultAgentName must not be empty')
  }
  let speechProviderId: string | undefined
  if (input.speechProviderId !== undefined) {
    speechProviderId = input.speechProviderId.trim()
    if (speechProviderId.length === 0) {
      throw new Error('client-ui-screen-bar config: speechProviderId must not be empty')
    }
  }
  const rawStopWords = input.stopWords ?? DEFAULT_SCREEN_BAR_CONFIG.stopWords
  const stopWords = rawStopWords.map((word) => {
    const trimmed = word.trim()
    if (trimmed.length === 0) {
      throw new Error('client-ui-screen-bar config: stopWords entries must not be empty')
    }
    return trimmed
  })
  return {
    speculativeStableMs: assertRange(
      input.speculativeStableMs ?? DEFAULT_SCREEN_BAR_CONFIG.speculativeStableMs,
      100,
      5000,
      'speculativeStableMs',
    ),
    speculativeMinChars: Math.round(assertRange(
      input.speculativeMinChars ?? DEFAULT_SCREEN_BAR_CONFIG.speculativeMinChars,
      1,
      120,
      'speculativeMinChars',
    )),
    speculativeEnergyCeiling: assertRange(
      input.speculativeEnergyCeiling ?? DEFAULT_SCREEN_BAR_CONFIG.speculativeEnergyCeiling,
      0.001,
      1,
      'speculativeEnergyCeiling',
    ),
    waveformFps: Math.round(assertRange(
      input.waveformFps ?? DEFAULT_SCREEN_BAR_CONFIG.waveformFps,
      5,
      60,
      'waveformFps',
    )),
    pauseResumeMs: assertRange(
      input.pauseResumeMs ?? DEFAULT_SCREEN_BAR_CONFIG.pauseResumeMs,
      500,
      30000,
      'pauseResumeMs',
    ),
    stopChordMs: assertRange(
      input.stopChordMs ?? DEFAULT_SCREEN_BAR_CONFIG.stopChordMs,
      200,
      5000,
      'stopChordMs',
    ),
    pushToTalkHoldMs: assertRange(
      input.pushToTalkHoldMs ?? DEFAULT_SCREEN_BAR_CONFIG.pushToTalkHoldMs,
      80,
      2000,
      'pushToTalkHoldMs',
    ),
    heardEchoMs: assertRange(
      input.heardEchoMs ?? DEFAULT_SCREEN_BAR_CONFIG.heardEchoMs,
      300,
      10000,
      'heardEchoMs',
    ),
    permissionsPollMs: assertRange(
      input.permissionsPollMs ?? DEFAULT_SCREEN_BAR_CONFIG.permissionsPollMs,
      250,
      15000,
      'permissionsPollMs',
    ),
    audioSampleRate: sampleRate,
    audioFrameMs: assertRange(
      input.audioFrameMs ?? DEFAULT_SCREEN_BAR_CONFIG.audioFrameMs,
      10,
      100,
      'audioFrameMs',
    ),
    defaultAgentName,
    liveTextMaxChars: Math.round(assertRange(
      input.liveTextMaxChars ?? DEFAULT_SCREEN_BAR_CONFIG.liveTextMaxChars,
      40,
      2000,
      'liveTextMaxChars',
    )),
    replyMaxChars: Math.round(assertRange(
      input.replyMaxChars ?? DEFAULT_SCREEN_BAR_CONFIG.replyMaxChars,
      200,
      100_000,
      'replyMaxChars',
    )),
    replyIntervalMs: Math.round(assertRange(
      input.replyIntervalMs ?? DEFAULT_SCREEN_BAR_CONFIG.replyIntervalMs,
      16,
      2000,
      'replyIntervalMs',
    )),
    screenReadyWaitMs: Math.round(assertRange(
      input.screenReadyWaitMs ?? DEFAULT_SCREEN_BAR_CONFIG.screenReadyWaitMs,
      0,
      600_000,
      'screenReadyWaitMs',
    )),
    agentReadyWaitMs: Math.round(assertRange(
      input.agentReadyWaitMs ?? DEFAULT_SCREEN_BAR_CONFIG.agentReadyWaitMs,
      100,
      600_000,
      'agentReadyWaitMs',
    )),
    stopWords,
    ...(speechProviderId === undefined ? {} : { speechProviderId }),
  }
}
