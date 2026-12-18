/** Native stream framing preserves words at each end of a command and separates consecutive utterances. */
import { tmpdir } from 'node:os'
import type { SpeechStreamEvent } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { expect, it, vi } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import { createSherpaStreamingBackend } from '../src/local-provider.ts'
import { VadSpeechStream } from '../src/vad-stream.ts'

const native = vi.hoisted(() => ({
  active: false,
  configs: [] as object[],
  recognizers: [] as object[],
  language: vi.fn(),
  streams: [] as Float32Array[][],
}))

vi.mock('node:module', () => ({
  createRequire: () => () => ({
    OnlineRecognizer: class {
      constructor(config: object) { native.recognizers.push(config) }
      createStream() {
        const frames: Float32Array[] = []
        native.streams.push(frames)
        return {
          acceptWaveform: ({ samples }: { samples: Float32Array }) => { frames.push(samples.slice()) },
          inputFinished() {},
          setOption: native.language,
        }
      }
      isReady() { return false }
      isEndpoint() { return false }
      getResult() { return { text: 'voice' } }
    },
    Vad: class {
      constructor(config: object) { native.configs.push(config) }
      acceptWaveform() {}
      isDetected() { return native.active }
      isEmpty() { return true }
      reset() {}
    },
  }),
}))

it('defaults to greedy decoding and bounds the optional beam width', () => {
  const paths = { encoder: 'encoder', decoder: 'decoder', joiner: 'joiner', tokens: 'tokens', vad: 'vad' }
  for (const [options, decodingMethod, maxActivePaths] of [
    [{}, 'greedy_search', 1],
    [{ decoderPaths: 4 }, 'modified_beam_search', 4],
    [{ decoderPaths: 8 }, 'modified_beam_search', 8],
  ] as const) {
    createSherpaStreamingBackend(paths, resolveConfig({ dataRoot: tmpdir(), ...options }))
    expect(native.recognizers.at(-1)).toMatchObject({ decodingMethod, maxActivePaths })
  }
})

it.each([0, 1.5, 9])('rejects unsupported local decoder path counts (%s)', (decoderPaths) => {
  expect(() => resolveConfig({ dataRoot: tmpdir(), decoderPaths })).toThrow()
})

it('gives the decoder bounded onset context and fresh padded input for each spoken command', async () => {
  const config = resolveConfig({ dataRoot: tmpdir(), minSpeechDurationMs: 64, endpointSilenceMs: 64 })
  const backend = createSherpaStreamingBackend({
    encoder: 'encoder', decoder: 'decoder', joiner: 'joiner', tokens: 'tokens', vad: 'vad',
  }, config)
  const stream = new VadSpeechStream({ language: 'zh', sampleRate: 16000 }, config, backend, new AbortController().signal)
  function push(active: boolean, count: number, value: number) {
    native.active = active
    for (let frame = 0; frame < count; frame++) stream.push(new Int16Array(512).fill(value))
  }
  try {
    push(false, 5, 400)
    push(false, 10, 800)
    expect(native.streams).toHaveLength(0)
    push(true, 2, 1600)
    push(false, 2, 0)
    push(false, 1, 2000)
    push(true, 2, 3200)
    stream.finish()
    const events: SpeechStreamEvent[] = []
    for await (const event of stream.results) events.push(event)
    expect(events.filter(event => event.kind === 'final')).toEqual([
      { kind: 'final', text: 'voice', startMs: 480, endMs: 544 },
      { kind: 'final', text: 'voice', startMs: 640, endMs: 704 },
    ])
    expect(native.configs).toMatchObject([{
      sileroVad: { minSpeechDuration: 0.032, minSilenceDuration: 0.032 },
    }])
    expect(native.language).toHaveBeenCalledTimes(2)
    expect(native.language).toHaveBeenLastCalledWith('language', 'zh')
    expect(native.streams.map(chunks => chunks.map(samples => [samples.length, (samples[0] ?? 0) * 32768]))).toEqual([
      [[5120, 0], [5120, 800], [512, 1600], [512, 1600], [512, 0], [512, 0], [5120, 0], [5120, 0]],
      [[5120, 0], [512, 2000], [512, 3200], [512, 3200], [5120, 0], [5120, 0]],
    ])
  } finally {
    await stream[Symbol.asyncDispose]()
  }
})
