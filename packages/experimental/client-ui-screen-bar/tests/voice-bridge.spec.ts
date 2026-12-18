/**
 * Deterministic Host tests for CU-15 streaming voice bridge:
 * binary OAF1 framing -> Host `ctx.speechToText.openStream` bridge, cloud provider reporting,
 * malformed packet rejection, and validated config boundaries.
 */

import { describe, expect, it, vi } from 'vitest'
import { FakeSpeechStreamProvider } from '@moonweaveai/orsus-experimental-speech-to-text/fake-stream'
import type { SpeechProviderId, SpeechStreamRequest, SpeechStreamSpec } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { resolveScreenBarConfig } from '../src/config.ts'
import { decodeOaf1Frame, encodeOaf1Frame, Oaf1FrameError, Oaf1StreamDecoder } from '../src/oaf1.ts'
import { ScreenVoiceStreamBridge, type ScreenBarSpeechServiceFacade } from '../src/voice-bridge.ts'
import type { ScreenBarVoiceEvent } from '../src/types.ts'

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
    expect(resolveScreenBarConfig({}).liveTextMaxChars).toBe(280)
    expect(resolveScreenBarConfig({ liveTextMaxChars: 40 }).liveTextMaxChars).toBe(40)
    expect(() => resolveScreenBarConfig({ liveTextMaxChars: 39 })).toThrow(/liveTextMaxChars/)
    expect(() => resolveScreenBarConfig({ liveTextMaxChars: 2001 })).toThrow(/liveTextMaxChars/)
  })
})
