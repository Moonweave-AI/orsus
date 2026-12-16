/**
 * Deterministic Node tests for CU-15 streaming voice pipeline:
 * 16 kHz / 20 ms PCM framing, binary OAF1 -> Host ctx.speechToText.openStream bridge,
 * 600 ms stable-partial speculative start & clean cancellation, mid-run steering,
 * ⌘D push-to-talk/toggle shortcut, and validated config boundaries.
 */

import { describe, expect, it, vi } from 'vitest'
import { FakeSpeechStreamProvider } from '@moonweaveai/orsus-experimental-speech-to-text/fake-stream'
import type { SpeechProviderId, SpeechStreamRequest, SpeechStreamSpec } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { Pcm20msFramer, SCREEN_BAR_AUDIO_WORKLET_SOURCE, ScreenBarVoiceCapture } from '../src/client/audio-worklet.ts'
import { SpeculativeVoiceController, type VoiceClockFacade } from '../src/client/speculative-voice.ts'
import { DEFAULT_SCREEN_BAR_CONFIG, resolveScreenBarConfig } from '../src/config.ts'
import { decodeOaf1Frame, encodeOaf1Frame, Oaf1FrameError, Oaf1StreamDecoder } from '../src/oaf1.ts'
import { ScreenVoiceStreamBridge, type ScreenBarSpeechServiceFacade } from '../src/voice-bridge.ts'
import type { ScreenBarVoiceEvent } from '../src/types.ts'

function createFakeVoiceClock(startMs = 1_000) {
  let nowMs = startMs
  const timers = new Map<ReturnType<typeof setTimeout>, { fireAt: number; callback: () => void }>()
  const clock: VoiceClockFacade = {
    now: () => nowMs,
    setTimeout: (callback, ms) => {
      const handle = {} as ReturnType<typeof setTimeout>
      timers.set(handle, { fireAt: nowMs + ms, callback })
      return handle
    },
    clearTimeout: (handle) => {
      timers.delete(handle)
    },
  }
  return {
    clock,
    advance(ms: number) {
      const target = nowMs + ms
      while (true) {
        let earliestId: ReturnType<typeof setTimeout> | undefined
        let earliestAt = Infinity
        for (const [id, entry] of timers) {
          if (entry.fireAt <= target && entry.fireAt < earliestAt) {
            earliestAt = entry.fireAt
            earliestId = id
          }
        }
        if (earliestId === undefined) break
        const next = timers.get(earliestId)!
        timers.delete(earliestId)
        nowMs = next.fireAt
        next.callback()
      }
      nowMs = target
    },
  }
}

describe('Pcm20msFramer and AudioWorklet capture', () => {
  it('downsamples 48 kHz audio to exact 16 kHz / 20 ms (320-sample) Int16 frames with RMS energy', () => {
    const framer = new Pcm20msFramer(48000, 16000, 20)
    expect(framer.samplesPerFrame).toBe(320)
    expect(SCREEN_BAR_AUDIO_WORKLET_SOURCE).toContain('orsus-pcm-20ms-processor')

    // 48 kHz * 0.04 s = 1920 input samples -> exactly 2 frames of 320 samples at 16 kHz.
    const input = new Float32Array(1920)
    for (let i = 0; i < input.length; i++) {
      input[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000)
    }
    const frames = framer.push(input)
    expect(frames).toHaveLength(2)
    expect(frames[0]!.sampleRate).toBe(16000)
    expect(frames[0]!.channels).toBe(1)
    expect(frames[0]!.pcm.length).toBe(320)
    expect(frames[0]!.pcm.byteLength).toBe(640)
    expect(frames[0]!.sequence).toBe(0)
    expect(frames[1]!.sequence).toBe(1)
    expect(frames[0]!.rms).toBeGreaterThan(0.3)
    expect(frames[0]!.rms).toBeLessThan(0.4)
  })

  it('throttles RMS level notifications to 30 Hz and forwards worklet PCM frames cleanly', () => {
    let clockMs = 0
    const levels: number[] = []
    const sent: { length: number; sequence: number; eos: boolean | undefined }[] = []
    const capture = new ScreenBarVoiceCapture({
      streamId: 7,
      levelFps: 30,
      now: () => clockMs,
      onLevel: (level) => { levels.push(level) },
      sink: {
        send: (frame, meta) => {
          sent.push({ length: frame.byteLength, sequence: meta.sequence, eos: meta.endOfStream })
        },
      },
    })

    capture.handleWorkletMessage({
      type: 'pcm-frame',
      sequence: 0,
      sampleRate: 16000,
      channels: 1,
      rms: 0.2,
      pcm: new Int16Array(320),
    })
    clockMs = 15
    capture.handleWorkletMessage({
      type: 'pcm-frame',
      sequence: 1,
      sampleRate: 16000,
      channels: 1,
      rms: 0.4,
      pcm: new Int16Array(320),
    })
    clockMs = 35
    capture.handleWorkletMessage({
      type: 'pcm-frame',
      sequence: 2,
      sampleRate: 16000,
      channels: 1,
      rms: 0.6,
      pcm: new Int16Array(320),
    })

    // All 3 PCM frames forwarded; level callback throttled to 30 Hz (0 ms and 35 ms).
    expect(sent).toHaveLength(3)
    expect(sent[0]).toEqual({ length: 640, sequence: 0, eos: undefined })
    expect(levels).toEqual([0.2, 0.6])
  })
})

describe('SpeculativeVoiceController (CU-15)', () => {
  it('triggers 600 ms stable-partial speculative start once energy settles and cancels cleanly if user continues speaking', () => {
    const fake = createFakeVoiceClock()
    const started: string[] = []
    const cancelled: string[] = []
    const submitted: string[] = []
    const steered: string[] = []

    const controller = new SpeculativeVoiceController({
      config: DEFAULT_SCREEN_BAR_CONFIG,
      clock: fake.clock,
      callbacks: {
        onSpeculativeStart: (text) => { started.push(text) },
        onSpeculativeCancel: (text) => { cancelled.push(text) },
        onSubmit: (text) => { submitted.push(text) },
        onSteer: (text) => { steered.push(text) },
      },
    })

    // Active speech energy prevents premature speculative start while user is mid-phrase.
    controller.updateAudioEnergy(0.2)
    controller.handleVoiceEvent({ kind: 'partial', text: 'Open Keynote' })
    fake.advance(600)
    expect(started).toEqual([])

    // Energy settles below ceiling -> 600 ms stability triggers speculative start.
    controller.updateAudioEnergy(0.01)
    fake.advance(600)
    expect(started).toEqual(['Open Keynote'])
    expect(controller.getSnapshot().speculativeText).toBe('Open Keynote')

    // User continues speaking with a longer utterance -> cancels previous speculative start cleanly.
    controller.handleVoiceEvent({ kind: 'partial', text: 'Open Keynote and export PDF' })
    expect(cancelled).toEqual(['Open Keynote'])
    expect(controller.getSnapshot().speculativeText).toBeUndefined()

    // New partial stabilizes for 600 ms -> starts again; materially different final steers instead of restarting.
    fake.advance(600)
    expect(started).toEqual(['Open Keynote', 'Open Keynote and export PDF'])
    controller.handleVoiceEvent({ kind: 'final', text: 'Open Keynote and export PDF to Desktop', startMs: 0, endMs: 2000 })
    expect(steered).toEqual(['Open Keynote and export PDF to Desktop'])
    expect(submitted).toEqual([])
  })

  it('supports mid-run voice steering during working and ⌘D push-to-talk hold vs quick toggle', () => {
    const fake = createFakeVoiceClock()
    const started: string[] = []
    const steered: string[] = []

    const controller = new SpeculativeVoiceController({
      config: DEFAULT_SCREEN_BAR_CONFIG,
      clock: fake.clock,
      initialInputMode: 'text',
      callbacks: {
        onSpeculativeStart: (text) => { started.push(text) },
        onSpeculativeCancel: vi.fn(),
        onSubmit: vi.fn(),
        onSteer: (text) => { steered.push(text) },
      },
    })

    // Hold ⌘D >= pushToTalkHoldMs from text -> switches to voice while held, returns to text on release.
    controller.handleVoiceShortcutDown(false)
    expect(controller.getSnapshot().inputMode).toBe('voice')
    expect(controller.getSnapshot().pushToTalkActive).toBe(true)
    fake.advance(400)
    controller.handleVoiceShortcutUp()
    expect(controller.getSnapshot().inputMode).toBe('text')
    expect(controller.getSnapshot().pushToTalkActive).toBe(false)

    // Short tap < pushToTalkHoldMs toggles cleanly from text -> voice.
    controller.handleVoiceShortcutDown(false)
    fake.advance(80)
    controller.handleVoiceShortcutUp()
    expect(controller.getSnapshot().inputMode).toBe('voice')

    // Speaking while working never triggers speculative start; final streams as steering.
    controller.setBarStateKind('working')
    controller.handleVoiceEvent({ kind: 'partial', text: 'Also cc Sam' })
    fake.advance(700)
    expect(started).toEqual([])
    controller.handleVoiceEvent({ kind: 'final', text: 'Also cc Sam', startMs: 100, endMs: 800 })
    expect(steered).toEqual(['Also cc Sam'])
  })
})

describe('Host ScreenVoiceStreamBridge over OAF1 binary audio -> ctx.speechToText.openStream', () => {
  it('decodes fragmented OAF1 frames, streams to openStream, reports cloud provider location, and flushes final', async () => {
    const fakeProvider = new FakeSpeechStreamProvider({
      id: 'openai-realtime' as SpeechProviderId,
      name: 'OpenAI Realtime',
      location: 'cloud',
      script: [
        { afterFrames: 1, event: { kind: 'speech-start' } },
        { afterFrames: 1, event: { kind: 'partial', text: 'Export Q4' } },
        { onFinish: true, event: { kind: 'speech-end' } },
        { onFinish: true, event: { kind: 'final', text: 'Export Q4 deck', startMs: 0, endMs: 40 } },
      ],
    })

    const speechToText: ScreenBarSpeechServiceFacade = {
      resolveStream: (request: SpeechStreamRequest): SpeechStreamSpec => ({
        provider: fakeProvider,
        language: request.language ?? 'auto',
        sampleRate: request.sampleRate,
      }),
      openStream: (specOrRequest, signal) => {
        const spec = 'provider' in specOrRequest
          ? specOrRequest
          : speechToText.resolveStream(specOrRequest)
        return fakeProvider.openStream({ language: spec.language, sampleRate: spec.sampleRate }, signal ?? new AbortController().signal)
      },
    }

    const events: ScreenBarVoiceEvent[] = []
    const bridge = new ScreenVoiceStreamBridge({
      speechToText,
      onVoiceEvent: (event) => { events.push(event) },
    })

    const frame0 = encodeOaf1Frame({
      streamId: 11,
      sequence: 0,
      sampleRate: 16000,
      channels: 1,
      pcm: new Int16Array(320).fill(512),
    })
    const frame1 = encodeOaf1Frame({
      streamId: 11,
      sequence: 1,
      sampleRate: 16000,
      channels: 1,
      endOfStream: true,
      pcm: new Int16Array(0),
    })

    // Split packet across two transport chunks to verify incremental OAF1 decoding.
    bridge.pushPacket(frame0.subarray(0, 12))
    bridge.pushPacket(frame0.subarray(12))
    bridge.pushPacket(frame1)

    await vi.waitFor(() => {
      expect(events.some(event => event.kind === 'final')).toBe(true)
    })

    expect(events).toEqual([
      { kind: 'provider', provider: { id: 'openai-realtime', name: 'OpenAI Realtime', location: 'cloud' } },
      { kind: 'speech-start' },
      { kind: 'partial', text: 'Export Q4' },
      { kind: 'speech-end' },
      { kind: 'final', text: 'Export Q4 deck', startMs: 0, endMs: 40 },
    ])
    expect(fakeProvider.pushedFrames).toHaveLength(1)
    expect(fakeProvider.pushedFrames[0]!.length).toBe(320)

    await bridge.dispose()
    expect(fakeProvider.activeCount).toBe(0)
  })

  it('rejects malformed OAF1 headers and invalid config values loudly', () => {
    const valid = encodeOaf1Frame({
      streamId: 1,
      sequence: 0,
      sampleRate: 16000,
      channels: 1,
      pcm: new Int16Array([10, -20]),
    })
    expect(Array.from(decodeOaf1Frame(valid).pcm)).toEqual([10, -20])

    const decoder = new Oaf1StreamDecoder()
    const bad = valid.slice()
    bad[0] = 0x00
    expect(() => decoder.push(bad)).toThrow(Oaf1FrameError)
    expect(decoder.bufferedBytes).toBe(0)

    expect(() => resolveScreenBarConfig({ speculativeStableMs: 10 })).toThrow(/speculativeStableMs/)
    expect(() => resolveScreenBarConfig({ defaultAgentName: '   ' })).toThrow(/defaultAgentName/)
  })
})
