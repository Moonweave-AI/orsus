/** Cordis plugin registration, config validation, and zero-network boot inspection. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SpeechToText from '@moonweaveai/orsus-experimental-speech-to-text'
import type { SpeechProviderId } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as SpeechStreamPlugin from '../src/index.ts'
import { resolveConfig } from '../src/config.ts'

const contexts: Context[] = []
const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('speech-to-text-stream plugin', () => {
  it('validates configuration explicitly and fails loud on bad paths, protocols, or duplicate ids', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-cfg-'))
    tempDirs.push(root)

    const resolved = resolveConfig({ dataRoot: root })
    expect(resolved.localProviderId).toBe('sherpa-streaming-local')
    expect(resolved.cloudProviderId).toBe('cloud-realtime-stream')
    expect(resolved.endpointSilenceMs).toBe(600)
    expect(resolved.minSpeechDurationMs).toBe(120)
    expect(resolved.partialEmitIntervalMs).toBe(60)
    expect(resolved.maxFrameSamples).toBe(4800)

    expect(() => resolveConfig({ dataRoot: 'relative/path' })).toThrow('must be absolute')
    expect(() => resolveConfig({ dataRoot: root, cloudRealtimeUrl: 'https://api.openai.com/v1/realtime' }))
      .toThrow('must use ws or wss')
    expect(() => resolveConfig({ dataRoot: root, cloudCredentialName: 'bad-ref!' }))
      .toThrow('Invalid cloud credential reference')
    expect(() => resolveConfig({ dataRoot: root, localProviderId: 'same', cloudProviderId: 'same' }))
      .toThrow('must differ')
  })

  it('registers local and opt-in cloud streaming providers via ctx.effect() with zero network calls on boot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-plugin-'))
    tempDirs.push(root)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SpeechToText, { defaultProvider: 'sherpa-streaming-local', language: 'auto' })
    const fiber = ctx.plugin(SpeechStreamPlugin, { dataRoot: root })
    await fiber

    const speech = ctx.get('speechToText')!
    const providers = speech.listProviders()
    expect(providers.map(provider => provider.id)).toEqual(['sherpa-streaming-local', 'cloud-realtime-stream'])
    expect(providers.every(provider => provider.streaming === true)).toBe(true)

    await vi.waitFor(() => {
      const localView = speech.snapshot().providers.find(provider => provider.id === ('sherpa-streaming-local' as SpeechProviderId))
      expect(localView?.preparation.phase).toBe('unprepared')
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    await fiber.dispose()
    expect(speech.listProviders()).toEqual([])
  })

  it('omits the cloud provider when enableCloudProvider is false', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-local-only-'))
    tempDirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SpeechToText, { defaultProvider: 'sherpa-streaming-local', language: 'auto' })
    const fiber = ctx.plugin(SpeechStreamPlugin, { dataRoot: root, enableCloudProvider: false })
    await fiber

    const speech = ctx.get('speechToText')!
    expect(speech.listProviders().map(provider => provider.id)).toEqual(['sherpa-streaming-local'])
    await fiber.dispose()
  })
})
