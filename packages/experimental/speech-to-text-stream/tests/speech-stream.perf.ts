/** Timing diagnostic measuring streaming first-partial and post-silence finalization latency. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { SpeechSampleRate, SpeechStreamEvent } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { resolveConfig } from '../src/config.ts'
import {
  createEnergyVadSession,
  VadSpeechStream,
  type StreamingRecognizerBackend,
} from '../src/vad-stream.ts'

interface LatencyMeasurement {
  readonly sampleRate: SpeechSampleRate
  readonly firstPartialLatencyMs: number
  readonly finalAfterSilenceLatencyMs: number
  readonly partialCount: number
  readonly finalText: string
}

function makeTone(sampleRate: SpeechSampleRate, durationMs: number): Int16Array {
  const length = Math.round((sampleRate * durationMs) / 1000)
  const samples = new Int16Array(length)
  for (let i = 0; i < length; i++) {
    samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 14000)
  }
  return samples
}

function makeBackend(): StreamingRecognizerBackend {
  const words = ['skydive', 'low', 'latency', 'streaming', 'voice']
  return {
    createSession() {
      let samplesSeen = 0
      return {
        vad: createEnergyVadSession(0.08),
        decoder: {
          acceptWaveform(samples: Float32Array): void {
            samplesSeen += samples.length
          },
          inputFinished(): void {},
          decode(): { readonly text: string; readonly isEndpoint: boolean } {
            const count = Math.min(words.length, Math.max(1, Math.floor((samplesSeen * 1000) / (16000 * 100))))
            return { text: words.slice(0, count).join(' '), isEndpoint: false }
          },
          reset(): void {
            samplesSeen = 0
          },
        },
      }
    },
  }
}

async function measureSampleRate(sampleRate: SpeechSampleRate, root: string): Promise<LatencyMeasurement> {
  const config = resolveConfig({
    dataRoot: root,
    endpointSilenceMs: 600,
    minSpeechDurationMs: 120,
    partialEmitIntervalMs: 60,
  })
  const stream = new VadSpeechStream({ language: 'auto', sampleRate }, config, makeBackend(), new AbortController().signal)
  const frame20ms = Math.round((sampleRate * 20) / 1000)
  const voice = makeTone(sampleRate, 600)
  const silence = new Int16Array(Math.round((sampleRate * 600) / 1000))
  const iterator = stream.results[Symbol.asyncIterator]()

  let firstPartialPushAt = 0
  for (let i = 0; i < 6; i++) {
    if (i === 5) firstPartialPushAt = performance.now()
    stream.push(voice.subarray(i * frame20ms, (i + 1) * frame20ms))
  }
  const startEvent = await iterator.next()
  if (startEvent.done || startEvent.value.kind !== 'speech-start') {
    throw new Error(`Expected speech-start event at ${sampleRate} Hz`)
  }
  const firstPartial = await iterator.next()
  const firstPartialLatencyMs = performance.now() - firstPartialPushAt
  if (firstPartial.done || firstPartial.value.kind !== 'partial') {
    throw new Error(`Expected partial event at ${sampleRate} Hz`)
  }

  for (let i = 6; i * frame20ms < voice.length; i++) {
    stream.push(voice.subarray(i * frame20ms, Math.min((i + 1) * frame20ms, voice.length)))
  }

  const totalSilenceFrames = Math.ceil(silence.length / frame20ms)
  let finalSilencePushAt = 0
  for (let i = 0; i < totalSilenceFrames; i++) {
    if (i === totalSilenceFrames - 1) finalSilencePushAt = performance.now()
    stream.push(silence.subarray(i * frame20ms, Math.min((i + 1) * frame20ms, silence.length)))
  }

  let partialCount = 1
  let finalText = ''
  let finalAfterSilenceLatencyMs = -1
  const tailEvents: SpeechStreamEvent[] = []
  while (true) {
    const step = await iterator.next()
    if (step.done) break
    tailEvents.push(step.value)
    if (step.value.kind === 'partial') partialCount++
    if (step.value.kind === 'final') {
      finalAfterSilenceLatencyMs = performance.now() - finalSilencePushAt
      finalText = step.value.text
      break
    }
  }

  stream.finish()
  await stream[Symbol.asyncDispose]()

  if (finalAfterSilenceLatencyMs < 0 || !tailEvents.some(event => event.kind === 'speech-end')) {
    throw new Error(`Expected speech-end and final events at ${sampleRate} Hz`)
  }
  return {
    sampleRate,
    firstPartialLatencyMs: Number(firstPartialLatencyMs.toFixed(3)),
    finalAfterSilenceLatencyMs: Number(finalAfterSilenceLatencyMs.toFixed(3)),
    partialCount,
    finalText,
  }
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'orsus-stt-perf-'))
  try {
    const results: LatencyMeasurement[] = []
    for (const rate of [16000, 24000, 48000] as const) {
      results.push(await measureSampleRate(rate, root))
    }
    process.stdout.write(`${JSON.stringify({ measurements: results }, null, 2)}\n`)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

void main()
