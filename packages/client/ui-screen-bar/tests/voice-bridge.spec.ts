/**
 * Deterministic Host tests for CU-15 streaming voice bridge:
 * binary OAF1 framing -> Host `ctx.speechToText.openStream` bridge, cloud provider reporting,
 * malformed packet rejection, and validated config boundaries.
 */

import { describe, expect, it, vi } from 'vitest'
import { resolveScreenBarConfig } from '../src/config.ts'
import { decodeOaf1Frame, encodeOaf1Frame, Oaf1FrameError, Oaf1StreamDecoder } from '../src/oaf1.ts'
import { ScreenVoiceStreamBridge, type ScreenBarSpeechServiceFacade } from '../src/voice-bridge.ts'
import type {
  ScreenBarSpeechProviderMeta,
  ScreenBarSpeechStream,
  ScreenBarSpeechStreamEvent,
  ScreenBarSpeechStreamRequest,
  ScreenBarSpeechStreamSpec,
  ScreenBarVoiceEvent,
} from '../src/types.ts'

interface ScriptStep {
  readonly afterFrames?: number
  readonly onFinish?: boolean
  readonly event: ScreenBarSpeechStreamEvent
}

function createFakeSpeechProvider(info: ScreenBarSpeechProviderMeta, script: readonly ScriptStep[]) {
  const pushedFrames: Int16Array[] = []
  let activeCount = 0
  return {
    info,
    pushedFrames,
    get activeCount(): number { return activeCount },
    openStream(): ScreenBarSpeechStream {
      activeCount++
      const queue: ScreenBarSpeechStreamEvent[] = []
      const waiters: Array<() => void> = []
      let closed = false
      let disposed = false
      const wake = (): void => {
        while (waiters.length > 0) waiters.shift()?.()
      }
      const emit = (event: ScreenBarSpeechStreamEvent): void => {
        queue.push(event)
        wake()
      }
      return {
        push(frame: Int16Array): void {
          pushedFrames.push(frame.slice())
          for (const step of script) {
            if (step.afterFrames === pushedFrames.length) emit(step.event)
          }
        },
        finish(): void {
          for (const step of script) {
            if (step.onFinish) emit(step.event)
          }
          closed = true
          wake()
        },
        results: {
          async *[Symbol.asyncIterator](): AsyncIterator<ScreenBarSpeechStreamEvent> {
            while (true) {
              if (queue.length > 0) {
                yield queue.shift()!
                continue
              }
              if (closed || disposed) return
              await new Promise<void>((resolve) => { waiters.push(resolve) })
            }
          },
        },
        async [Symbol.asyncDispose](): Promise<void> {
          if (disposed) return
          disposed = true
          closed = true
          activeCount--
          wake()
        },
      }
    },
  }
}

describe('Host ScreenVoiceStreamBridge over OAF1 binary audio -> ctx.speechToText.openStream', () => {
  it('decodes fragmented OAF1 frames, streams to openStream, reports cloud provider location, and flushes final', async () => {
    const fakeProvider = createFakeSpeechProvider(
      { id: 'openai-realtime', name: 'OpenAI Realtime', location: 'cloud' },
      [
        { afterFrames: 1, event: { kind: 'speech-start' } },
        { afterFrames: 1, event: { kind: 'partial', text: 'Export Q4' } },
        { onFinish: true, event: { kind: 'speech-end' } },
        { onFinish: true, event: { kind: 'final', text: 'Export Q4 deck', startMs: 0, endMs: 40 } },
      ],
    )

    const speechToText: ScreenBarSpeechServiceFacade = {
      resolveStream: (request: ScreenBarSpeechStreamRequest): ScreenBarSpeechStreamSpec => ({
        provider: fakeProvider,
        language: request.language ?? 'auto',
        sampleRate: request.sampleRate,
      }),
      openStream: () => fakeProvider.openStream(),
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
    expect(() => resolveScreenBarConfig({ speechProviderId: '   ' })).toThrow(/speechProviderId/)
    expect(resolveScreenBarConfig({}).speechProviderId).toBeUndefined()
    expect(resolveScreenBarConfig({ speechProviderId: ' sherpa-streaming-local ' }).speechProviderId)
      .toBe('sherpa-streaming-local')
    expect(resolveScreenBarConfig({}).liveTextMaxChars).toBe(280)
    expect(resolveScreenBarConfig({ liveTextMaxChars: 40 }).liveTextMaxChars).toBe(40)
    expect(() => resolveScreenBarConfig({ liveTextMaxChars: 39 })).toThrow(/liveTextMaxChars/)
    expect(() => resolveScreenBarConfig({ liveTextMaxChars: 2001 })).toThrow(/liveTextMaxChars/)
    expect(resolveScreenBarConfig({}).stopWords).toContain('停')
    expect(resolveScreenBarConfig({}).stopWords).toContain('hold on')
    expect(() => resolveScreenBarConfig({ stopWords: ['stop', '   '] })).toThrow(/stopWords/)
  })

  it('emits speech-stream-unavailable once per failed streamId instead of spamming every 20 ms frame, and retries on the next streamId', async () => {
    let modelReady = false
    let openAttempts = 0
    const fakeProvider = createFakeSpeechProvider(
      { id: 'sherpa-streaming-local', name: 'Sherpa Local', location: 'host-local' },
      [{ onFinish: true, event: { kind: 'final', text: 'ready now', startMs: 0, endMs: 100 } }],
    )
    const speechToText: ScreenBarSpeechServiceFacade = {
      resolveStream: (request: ScreenBarSpeechStreamRequest): ScreenBarSpeechStreamSpec => ({
        provider: fakeProvider,
        language: request.language ?? 'auto',
        sampleRate: request.sampleRate,
      }),
      openStream: () => {
        openAttempts++
        if (!modelReady) throw new Error('Speech model is not prepared')
        return fakeProvider.openStream()
      },
    }

    const events: ScreenBarVoiceEvent[] = []
    const bridge = new ScreenVoiceStreamBridge({
      speechToText,
      onVoiceEvent: (event) => { events.push(event) },
    })

    for (let seq = 0; seq < 25; seq++) {
      bridge.pushPacket(encodeOaf1Frame({
        streamId: 1,
        sequence: seq,
        sampleRate: 16000,
        channels: 1,
        endOfStream: seq === 24,
        pcm: new Int16Array(160),
      }))
    }
    expect(openAttempts).toBe(1)
    expect(events.filter(event => event.kind === 'error')).toHaveLength(1)

    modelReady = true
    bridge.pushPacket(encodeOaf1Frame({
      streamId: 2,
      sequence: 0,
      sampleRate: 16000,
      channels: 1,
      endOfStream: true,
      pcm: new Int16Array(160),
    }))
    await vi.waitFor(() => {
      expect(events.some(event => event.kind === 'final')).toBe(true)
    })
    expect(openAttempts).toBe(2)
    await bridge.dispose()
  })
})
