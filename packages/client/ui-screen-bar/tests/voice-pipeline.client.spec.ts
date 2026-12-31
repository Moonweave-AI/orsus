/**
 * Deterministic Client tests for CU-15 streaming voice capture and speculative state machine:
 * 16 kHz / 20 ms PCM framing, 30 Hz RMS throttling, 600 ms stable-partial speculative start & clean cancellation,
 * mid-run steering, and ⌘D push-to-talk/toggle shortcut.
 */

import { describe, expect, it, vi } from 'vitest'
import { Pcm20msFramer, SCREEN_BAR_AUDIO_WORKLET_SOURCE, ScreenBarVoiceCapture } from '../src/client/audio-worklet.ts'
import { SpeculativeVoiceController, type VoiceClockFacade } from '../src/client/speculative-voice.ts'
import { DEFAULT_STOP_WORDS, matchStopUtterance } from '../src/stop-words.ts'
import type { ResolvedScreenBarConfig } from '../src/types.ts'

const TEST_SCREEN_BAR_CONFIG: ResolvedScreenBarConfig = {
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
  screenReadyWaitMs: 5000,
  agentReadyWaitMs: 20_000,
  stopWords: DEFAULT_STOP_WORDS,
}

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
      config: TEST_SCREEN_BAR_CONFIG,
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
      config: TEST_SCREEN_BAR_CONFIG,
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

  it('pauses immediately on every whole-utterance stop word from a partial, ignores negations/substrings, and works in paused, review, and finished without approving', () => {
    const positiveWords = [
      '停', '停下', '停一下', '停止', '暂停', '等等', '等一下', '等一等',
      'stop', 'wait', 'pause', 'hold on',
      '停！', '等 一 下。', '  Hold   on! ', 'WAIT.',
    ]
    for (const phrase of positiveWords) {
      expect(matchStopUtterance(phrase)).toBeDefined()
    }
    const negativeWords = [
      '别停', '不停', '等价', '停车场', '停用这个账号',
      "don't stop", 'nonstop', 'non-stop', 'stop sign', 'Click Send, wait',
    ]
    for (const phrase of negativeWords) {
      expect(matchStopUtterance(phrase)).toBeUndefined()
    }

    const stopped: string[] = []
    const steered: string[] = []
    const submitted: string[] = []
    const controller = new SpeculativeVoiceController({
      config: TEST_SCREEN_BAR_CONFIG,
      callbacks: {
        onSpeculativeStart: vi.fn(),
        onSpeculativeCancel: vi.fn(),
        onSubmit: (text) => { submitted.push(text) },
        onSteer: (text) => { steered.push(text) },
        onStopWord: (word) => { stopped.push(word) },
      },
    })

    controller.setBarStateKind('working')
    // Partial "停" pauses immediately, and whole-stop final "停" is consumed rather than steered.
    controller.handleVoiceEvent({ kind: 'speech-start' })
    controller.handleVoiceEvent({ kind: 'partial', text: '停' })
    expect(stopped).toEqual(['停'])
    controller.handleVoiceEvent({ kind: 'final', text: '停', startMs: 0, endMs: 300 })
    expect(stopped).toEqual(['停'])
    expect(steered).toEqual([])

    // Partial "停" followed by longer final "停用这个账号" pauses once on partial and still steers the full final.
    controller.handleVoiceEvent({ kind: 'speech-start' })
    controller.handleVoiceEvent({ kind: 'partial', text: '停' })
    controller.handleVoiceEvent({ kind: 'partial', text: '停用这个' })
    controller.handleVoiceEvent({ kind: 'final', text: '停用这个账号', startMs: 400, endMs: 1100 })
    expect(stopped).toEqual(['停', '停'])
    expect(steered).toEqual(['停用这个账号'])

    // Negations never pause.
    for (const phrase of ['别停', '不停', '等价', "don't stop"]) {
      controller.handleVoiceEvent({ kind: 'speech-start' })
      controller.handleVoiceEvent({ kind: 'partial', text: phrase })
      controller.handleVoiceEvent({ kind: 'final', text: phrase, startMs: 0, endMs: 400 })
    }
    expect(stopped).toHaveLength(2)
    expect(steered).toEqual(['停用这个账号', '别停', '不停', '等价', "don't stop"])

    // In review, stop words never fire pin/cancel and spoken text steers without approving or declining.
    controller.setBarStateKind('review')
    controller.handleVoiceEvent({ kind: 'speech-start' })
    controller.handleVoiceEvent({ kind: 'partial', text: 'stop' })
    controller.handleVoiceEvent({ kind: 'final', text: 'stop', startMs: 0, endMs: 300 })
    expect(stopped).toHaveLength(2)
    controller.handleVoiceEvent({ kind: 'speech-start' })
    controller.handleVoiceEvent({ kind: 'final', text: 'Use staging instead', startMs: 300, endMs: 900 })
    expect(steered.at(-1)).toBe('Use staging instead')

    // In paused and finished, voice steers or submits follow-up work.
    controller.setBarStateKind('paused')
    controller.handleVoiceEvent({ kind: 'final', text: 'Skip the attachment', startMs: 0, endMs: 600 })
    expect(steered.at(-1)).toBe('Skip the attachment')

    controller.setBarStateKind('finished')
    controller.handleVoiceEvent({ kind: 'final', text: 'Now send a copy to Alex', startMs: 0, endMs: 800 })
    expect(submitted).toEqual(['Now send a copy to Alex'])
  })

  it('falls back to the default microphone when a saved deviceId disconnects and classifies NotReadableError as device-busy', async () => {
    const originalMediaDevices = navigator.mediaDevices
    const originalAudioContext = globalThis.AudioContext
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const audio = constraints.audio as MediaTrackConstraints
      if (typeof audio === 'object' && audio !== null && 'deviceId' in audio) {
        throw new DOMException('Device gone', 'OverconstrainedError')
      }
      throw new DOMException('Hardware busy', 'NotReadableError')
    })
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    })
    Object.defineProperty(globalThis, 'AudioContext', {
      value: function FakeCtx() { return {} },
      configurable: true,
    })

    try {
      const errors: string[] = []
      const fallbacks: string[] = []
      const capture = new ScreenBarVoiceCapture({
        streamId: 9,
        deviceId: 'usb-mic-missing',
        sink: { send: vi.fn() },
        onDeviceFallback: (id) => { fallbacks.push(id) },
        onError: (code) => { errors.push(code) },
      })
      await capture.start()
      // First tried exact deviceId, then retried default constraints which threw NotReadableError -> device-busy.
      expect(getUserMedia).toHaveBeenCalledTimes(2)
      expect(fallbacks).toEqual([])
      expect(errors).toEqual(['device-busy'])
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', { value: originalMediaDevices, configurable: true })
      Object.defineProperty(globalThis, 'AudioContext', { value: originalAudioContext, configurable: true })
    }
  })
})
