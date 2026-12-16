/** Streaming routing, sample-rate validation, abort/unload cleanup, and FakeSpeechStreamProvider. */
import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SpeechToText, { FakeSpeechStreamProvider, type FakeSpeechStreamController } from '../src/index.ts'
import type {
  SpeechProvider,
  SpeechProviderId,
  SpeechSampleRate,
  SpeechStreamEvent,
} from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function createService(defaultProvider = 'fake-stream', language = 'auto'): Promise<SpeechToText> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SpeechToText, { defaultProvider, language })
  return ctx.get('speechToText')!
}

function batchOnlyProvider(id: string): SpeechProvider {
  return {
    info: { id: id as SpeechProviderId, name: id, location: 'host-local', languages: ['auto', 'zh', 'en'] },
    transcribe: async () => ({ text: 'batch', audioSeconds: 1, inferenceSeconds: 0.05 }),
  }
}

describe('SpeechToText streaming', () => {
  it('resolves defaults, validates sample rates, and rejects non-streaming providers', async () => {
    const speech = await createService('fake-stream', 'zh')
    const fake = new FakeSpeechStreamProvider({ id: 'fake-stream' as SpeechProviderId, languages: ['auto', 'zh', 'en'] })
    const batch = batchOnlyProvider('batch-only')
    speech.register(fake)
    speech.register(batch)

    expect(speech.listProviders().find(item => item.id === fake.info.id)?.streaming).toBe(true)
    expect(speech.listProviders().find(item => item.id === batch.info.id)?.streaming).toBeUndefined()

    const defaultSpec = speech.resolveStream({ sampleRate: 16000 })
    expect(defaultSpec).toEqual({ provider: fake, language: 'zh', sampleRate: 16000 })
    expect(speech.resolveStream({ sampleRate: 24000, language: 'en' })).toEqual({ provider: fake, language: 'en', sampleRate: 24000 })
    expect(speech.resolveStream({ sampleRate: 48000, providerId: fake.info.id })).toEqual({ provider: fake, language: 'zh', sampleRate: 48000 })

    expect(() => speech.resolveStream({ sampleRate: 8000 as never })).toThrow('Unsupported speech stream sample rate')
    expect(() => speech.resolveStream({ sampleRate: 44100 as SpeechSampleRate })).toThrow('Unsupported speech stream sample rate')
    expect(() => speech.resolveStream({ sampleRate: 16000, providerId: 'missing' as SpeechProviderId })).toThrow('unavailable')
    expect(() => speech.resolveStream({ sampleRate: 16000, language: 'fr' })).toThrow('does not support language')
    expect(() => speech.resolveStream({ sampleRate: 16000, providerId: batch.info.id })).toThrow('does not support streaming')
  })

  it('streams scripted events through openStream for both spec and raw request forms', async () => {
    const speech = await createService('fake-stream', 'auto')
    const fake = new FakeSpeechStreamProvider({
      id: 'fake-stream' as SpeechProviderId,
      script: [
        { afterFrames: 1, event: { kind: 'speech-start' } },
        { afterFrames: 2, event: { kind: 'partial', text: 'ni hao' } },
        { afterAudioMs: 80, event: { kind: 'partial', text: 'ni hao world' } },
        { onFinish: true, event: { kind: 'speech-end' } },
        { onFinish: true, event: { kind: 'final', text: 'ni hao world', startMs: 0, endMs: 80 } },
      ],
    })
    speech.register(fake)

    const stream = speech.openStream({ sampleRate: 16000 })
    const frame20ms = new Int16Array(320)
    stream.push(frame20ms)
    stream.push(frame20ms)
    stream.push(frame20ms)
    stream.push(frame20ms)
    stream.finish()

    const events: SpeechStreamEvent[] = []
    for await (const event of stream.results) {
      events.push(event)
    }

    expect(events).toEqual([
      { kind: 'speech-start' },
      { kind: 'partial', text: 'ni hao' },
      { kind: 'partial', text: 'ni hao world' },
      { kind: 'speech-end' },
      { kind: 'final', text: 'ni hao world', startMs: 0, endMs: 80 },
    ])
    expect(fake.activeCount).toBe(0)
    expect(fake.disposedCount).toBe(1)
    expect(fake.openedInputs).toEqual([{ language: 'auto', sampleRate: 16000 }])
    expect(await speech.transcribe(speech.resolve({ audio: new Uint8Array([1]) }), new AbortController().signal))
      .toEqual({ text: 'ni hao world', audioSeconds: 0, inferenceSeconds: 0 })
  })

  it('aborts and awaits live stream disposal when a provider is unloaded or service disposes', async () => {
    const speech = await createService('fake-stream', 'auto')
    let releaseDispose!: () => void
    let disposeStarted = false
    const disposeGate = new Promise<void>((resolve) => { releaseDispose = resolve })
    let capturedController: FakeSpeechStreamController | undefined

    const fake = new FakeSpeechStreamProvider({
      id: 'fake-stream' as SpeechProviderId,
      onStreamOpen: (controller) => { capturedController = controller },
      onDispose: async () => {
        disposeStarted = true
        await disposeGate
      },
    })
    const unregister = speech.register(fake)
    const spec = speech.resolveStream({ sampleRate: 16000 })
    const stream = speech.openStream(spec)

    const iter = stream.results[Symbol.asyncIterator]()
    const pendingRead = iter.next()
    const readError = pendingRead.catch((error: unknown) => error)

    let unloadDone = false
    const unloading = unregister().then(() => { unloadDone = true })
    await vi.waitFor(() => { expect(disposeStarted).toBe(true) })
    expect(capturedController?.signal.aborted).toBe(true)
    expect(unloadDone).toBe(false)
    expect(() => speech.openStream(spec)).toThrow('no longer registered')

    releaseDispose()
    await unloading
    expect(unloadDone).toBe(true)
    expect(fake.activeCount).toBe(0)
    expect(fake.disposedCount).toBe(1)
    expect(await readError).toBeInstanceOf(Error)
  })

  it('honors caller abort signals and pre-aborted openStream rejection', async () => {
    const speech = await createService('fake-stream', 'auto')
    let controllerRef: FakeSpeechStreamController | undefined
    const fake = new FakeSpeechStreamProvider({
      id: 'fake-stream' as SpeechProviderId,
      onStreamOpen: (controller) => { controllerRef = controller },
    })
    speech.register(fake)

    expect(() => speech.openStream({ sampleRate: 16000 }, AbortSignal.abort(new Error('already aborted'))))
      .toThrow('already aborted')

    const caller = new AbortController()
    const stream = speech.openStream({ sampleRate: 24000 }, caller.signal)
    controllerRef?.emit({ kind: 'speech-start' })

    const iterator = stream.results[Symbol.asyncIterator]()
    expect(await iterator.next()).toEqual({ done: false, value: { kind: 'speech-start' } })

    const nextRead = iterator.next()
    caller.abort(new Error('user cancelled'))
    await expect(nextRead).rejects.toThrow('user cancelled')
    expect(() => { stream.push(new Int16Array(480)) }).toThrow('user cancelled')
    expect(fake.activeCount).toBe(0)
  })

  it('supports timer-driven cues and early iterator exit cleanup in FakeSpeechStreamProvider', async () => {
    const speech = await createService('fake-stream', 'en')
    const fake = new FakeSpeechStreamProvider({
      id: 'fake-stream' as SpeechProviderId,
      script: [
        { afterDelayMs: 5, event: { kind: 'speech-start' } },
        { afterDelayMs: 10, event: { kind: 'partial', text: 'hello' } },
        { afterDelayMs: 500, event: { kind: 'final', text: 'never reached', startMs: 0, endMs: 500 } },
      ],
    })
    speech.register(fake)

    const stream = speech.openStream({ sampleRate: 16000 })
    const seen: SpeechStreamEvent[] = []
    for await (const event of stream.results) {
      seen.push(event)
      if (event.kind === 'partial') break
    }
    expect(seen).toEqual([
      { kind: 'speech-start' },
      { kind: 'partial', text: 'hello' },
    ])
    expect(fake.activeCount).toBe(0)
    expect(fake.disposedCount).toBe(1)
  })
})
