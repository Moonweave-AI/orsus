/** Deterministic 16/24/48 kHz PCM resampling, VAD onset/endpointing, monotonic partials, and zero-disk invariant. */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpeechSampleRate, SpeechStreamEvent } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import { LocalStreamingSpeechProvider } from '../src/local-provider.ts'
import { PcmResampler, resamplePcm16, resamplePcm16ToFloat32 } from '../src/resampler.ts'
import {
  createEnergyVadSession,
  VadSpeechStream,
  type StreamingRecognizerBackend,
} from '../src/vad-stream.ts'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function drainEvents(stream: VadSpeechStream): Promise<SpeechStreamEvent[]> {
  const events: SpeechStreamEvent[] = []
  for await (const event of stream.results) events.push(event)
  return events
}

function tonePcm(sampleRate: SpeechSampleRate, durationMs: number, amplitude: number, frequencyHz = 440): Int16Array {
  const count = Math.round((sampleRate * durationMs) / 1000)
  const samples = new Int16Array(count)
  for (let i = 0; i < count; i++) {
    samples[i] = Math.round(Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * amplitude)
  }
  return samples
}

function silencePcm(sampleRate: SpeechSampleRate, durationMs: number): Int16Array {
  return new Int16Array(Math.round((sampleRate * durationMs) / 1000))
}

function concatInt16(chunks: readonly Int16Array[]): Int16Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const merged = new Int16Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

function encodeCanonicalWav16k(pcm16: Int16Array): Uint8Array {
  const dataBytes = pcm16.length * 2
  const buffer = Buffer.alloc(44 + dataBytes)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVEfmt ', 8, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16000, 24)
  buffer.writeUInt32LE(32000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < pcm16.length; i++) {
    buffer.writeInt16LE(pcm16[i] ?? 0, 44 + i * 2)
  }
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

function createScriptedTranscriptBackend(words: readonly string[], msPerWord = 140): StreamingRecognizerBackend {
  return {
    createSession() {
      let decodedSamples = 0
      return {
        vad: createEnergyVadSession(0.08),
        decoder: {
          acceptWaveform(samples: Float32Array): void {
            decodedSamples += samples.length
          },
          inputFinished(): void {},
          decode(): { readonly text: string; readonly isEndpoint: boolean } {
            const elapsedMs = (decodedSamples * 1000) / 16000
            const count = Math.min(words.length, Math.max(1, Math.floor(elapsedMs / msPerWord)))
            return { text: words.slice(0, count).join(' '), isEndpoint: false }
          },
          reset(): void {
            decodedSamples = 0
          },
        },
      }
    },
  }
}

describe('PcmResampler', () => {
  it('resamples 16 kHz, 24 kHz, and 48 kHz frames continuously with exact sample counts', () => {
    const f16 = tonePcm(16000, 20, 16384)
    expect(resamplePcm16ToFloat32(f16, 16000)).toHaveLength(320)

    const r24 = new PcmResampler(24000, 16000)
    const frame24 = tonePcm(24000, 20, 16384)
    expect(r24.pushToFloat32(frame24)).toHaveLength(320)
    expect(r24.pushToFloat32(frame24)).toHaveLength(320)

    // Odd frame boundaries (479 + 481 = 960 at 24 kHz -> exact 640 at 16 kHz) preserve phase continuity.
    const rOdd = new PcmResampler(24000, 16000)
    const ramp = Int16Array.from({ length: 960 }, (_, i) => i * 20)
    const a = rOdd.pushToFloat32(ramp.subarray(0, 479))
    const b = rOdd.pushToFloat32(ramp.subarray(479))
    expect(a.length + b.length).toBe(640)
    expect(b[0]).toBeGreaterThan(a[a.length - 1]!)

    const r48 = new PcmResampler(48000, 16000)
    expect(r48.pushToFloat32(tonePcm(48000, 20, 16384))).toHaveLength(320)

    // Zero-copy passthrough when input and output Int16 rates match.
    const sameRate = new PcmResampler(24000, 24000)
    expect(sameRate.pushToInt16(frame24)).toBe(frame24)
    expect(resamplePcm16(f16, 16000, 24000)).toHaveLength(480)
  })
})

describe('VadSpeechStream', () => {
  function openTwoPass(signal: AbortSignal, recognize: () => Promise<string>): VadSpeechStream {
    const config = resolveConfig({ dataRoot: tmpdir(), minSpeechDurationMs: 80, endpointSilenceMs: 200 })
    const input = { sampleRate: 16000, language: 'auto' } as const
    const { vad, decoder } = createScriptedTranscriptBackend(['partial']).createSession(input)
    return new VadSpeechStream(input, config, {
      createSession: () => ({ vad, decoder: { ...decoder, finalPass: () => recognize } }),
    }, signal)
  }

  it('keeps final utterances in order and preserves streaming text when the second pass is empty', async () => {
    const outputs = [' updated ', ' ']
    const stream = openTwoPass(new AbortController().signal, () => Promise.resolve(outputs.shift() ?? ''))
    for (let i = 0; i < 2; i++) {
      for (let frame = 0; frame < 12; frame++) stream.push(tonePcm(16000, 20, 10000))
      for (let frame = 0; frame < 14; frame++) stream.push(silencePcm(16000, 20))
    }
    stream.finish()
    const events = await drainEvents(stream)
    expect(events.filter(e => e.kind === 'final').map(e => e.text)).toEqual(['updated', 'partial'])
    expect(events.some(e => 'refine' in e)).toBe(false)
    await stream[Symbol.asyncDispose]()
  })

  it('discards a second pass completed after cancellation', async () => {
    const abort = new AbortController()
    const completion = Promise.withResolvers<string>()
    const started = Promise.withResolvers<undefined>()
    const stream = openTwoPass(abort.signal, () => {
      started.resolve(undefined)
      return completion.promise
    })
    for (let frame = 0; frame < 12; frame++) stream.push(tonePcm(16000, 20, 10000))
    stream.finish()
    const result = drainEvents(stream)
    await started.promise
    abort.abort(new Error('cancel recognition'))
    completion.resolve('discarded')
    await expect(result).rejects.toThrow('cancel recognition')
    await stream[Symbol.asyncDispose]()
  })

  it.each([16000, 24000, 48000] as const)(
    'emits speech-start, progressive partials, speech-end, and final after 600ms silence at %d Hz without writing disk files',
    async (sampleRate) => {
      const root = await mkdtemp(join(tmpdir(), 'orsus-stt-stream-pcm-'))
      tempDirs.push(root)
      const config = resolveConfig({
        dataRoot: root,
        endpointSilenceMs: 600,
        minSpeechDurationMs: 120,
        partialEmitIntervalMs: 60,
      })
      const backend = createScriptedTranscriptBackend(['你好', 'open', 'the', 'browser', 'tab'])
      const provider = new LocalStreamingSpeechProvider(config, { prebuiltBackend: backend })

      // Fixture: 200 ms silence + 800 ms speech + 600 ms trailing silence = 1600 ms total.
      const pcm = concatInt16([
        silencePcm(sampleRate, 200),
        tonePcm(sampleRate, 800, 12000),
        silencePcm(sampleRate, 600),
      ])
      const frameSamples = Math.round((sampleRate * 20) / 1000)
      const stream = provider.openStream({ language: 'auto', sampleRate }, new AbortController().signal)

      for (let offset = 0; offset < pcm.length; offset += frameSamples) {
        stream.push(pcm.subarray(offset, Math.min(offset + frameSamples, pcm.length)))
      }
      stream.finish()

      const events: SpeechStreamEvent[] = []
      for await (const event of stream.results) {
        events.push(event)
      }
      await stream[Symbol.asyncDispose]()

      expect(events[0]).toEqual({ kind: 'speech-start' })
      const partials = events.filter((event): event is Extract<SpeechStreamEvent, { kind: 'partial' }> => event.kind === 'partial')
      expect(partials.length).toBeGreaterThanOrEqual(3)
      for (let i = 1; i < partials.length; i++) {
        expect(partials[i]!.text.length).toBeGreaterThanOrEqual(partials[i - 1]!.text.length)
      }
      expect(events[events.length - 2]).toEqual({ kind: 'speech-end' })
      expect(events[events.length - 1]).toEqual({
        kind: 'final',
        text: '你好 open the browser tab',
        startMs: 200,
        endMs: 1000,
      })

      // Zero audio files may be written to disk during streaming.
      expect(await readdir(root)).toEqual([])
      await provider.dispose()
    },
  )

  it('filters clicks shorter than minSpeechDurationMs, bridges short pauses, and flushes active speech on finish()', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-stream-edge-'))
    tempDirs.push(root)
    const config = resolveConfig({
      dataRoot: root,
      endpointSilenceMs: 600,
      minSpeechDurationMs: 120,
      partialEmitIntervalMs: 60,
    })
    const backend = createScriptedTranscriptBackend(['quick', 'test', 'utterance'], 120)
    const stream = new VadSpeechStream({ language: 'en', sampleRate: 16000 }, config, backend, new AbortController().signal)

    // 60 ms click (< 120 ms) + 100 ms silence -> must NOT trigger speech-start.
    // Then 200 ms speech + 200 ms brief pause (< 600 ms) + 200 ms speech -> single utterance flushed on finish().
    const pcm = concatInt16([
      tonePcm(16000, 60, 12000),
      silencePcm(16000, 100),
      tonePcm(16000, 200, 12000),
      silencePcm(16000, 200),
      tonePcm(16000, 200, 12000),
    ])
    for (let offset = 0; offset < pcm.length; offset += 320) {
      stream.push(pcm.subarray(offset, offset + 320))
    }
    stream.finish()

    const events: SpeechStreamEvent[] = []
    for await (const event of stream.results) events.push(event)

    expect(events.filter(event => event.kind === 'speech-start')).toHaveLength(1)
    expect(events.filter(event => event.kind === 'speech-end')).toHaveLength(1)
    const finals = events.filter((event): event is Extract<SpeechStreamEvent, { kind: 'final' }> => event.kind === 'final')
    expect(finals).toEqual([{ kind: 'final', text: 'quick test utterance', startMs: 160, endMs: 760 }])
  })

  it('keeps the local stream slot available after a native session fails to open', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-stream-session-'))
    tempDirs.push(root)
    const backend = createScriptedTranscriptBackend(['retry'])
    let fail = true
    const provider = new LocalStreamingSpeechProvider(resolveConfig({ dataRoot: root, maxLocalStreams: 1 }), {
      prebuiltBackend: {
        createSession(input) {
          if (fail) throw new Error('session allocation failed')
          return backend.createSession(input)
        },
      },
    })
    const open = () => provider.openStream({ language: 'auto', sampleRate: 16000 }, new AbortController().signal)
    try {
      expect(open).toThrow('session allocation failed')
      fail = false
      const stream = open()
      expect(open).toThrow('concurrency limit')
      await stream[Symbol.asyncDispose]()
      await open()[Symbol.asyncDispose]()
    } finally {
      await provider.dispose()
    }
  })

  it('rejects oversized frames and supports batch transcribe() over canonical 16 kHz WAV with zero disk writes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-stream-batch-'))
    tempDirs.push(root)
    const config = resolveConfig({ dataRoot: root, maxFrameSamples: 640 })
    const backend = createScriptedTranscriptBackend(['hello', 'local', 'batch'], 150)
    const provider = new LocalStreamingSpeechProvider(config, { prebuiltBackend: backend })

    const stream = provider.openStream({ language: 'en', sampleRate: 16000 }, new AbortController().signal)
    expect(() => { stream.push(new Int16Array(641)) }).toThrow('maxFrameSamples')
    await stream[Symbol.asyncDispose]()

    const wav = encodeCanonicalWav16k(concatInt16([silencePcm(16000, 100), tonePcm(16000, 500, 12000)]))
    const transcript = await provider.transcribe({ audio: wav, language: 'en' }, new AbortController().signal)
    expect(transcript.text).toBe('hello local batch')
    expect(transcript.audioSeconds).toBeCloseTo(0.6, 2)
    expect(await readdir(root)).toEqual([])
    await provider.dispose()
  })
})
