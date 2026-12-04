import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MediaError, type MediaProvider, type MediaService } from '../src/index.ts'
import {
  Config, apply, createReplayProvider, inject, name, silentWav, solidPng, REPLAY_MODELS,
} from '../src/replay.ts'

const signal = new AbortController().signal
const config = (fields: Partial<Config> = {}) => Config(fields)

describe('replay provider', () => {
  it('encodes decodable PNG and WAV bytes', () => {
    const png = solidPng(3, 2, [10, 20, 30])
    expect(Buffer.from(png.subarray(0, 8)).toString('hex')).toBe('89504e470d0a1a0a')
    const view = new DataView(png.buffer, png.byteOffset)
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([3, 2])
    const wav = silentWav(4)
    expect(Buffer.from(wav.subarray(0, 4)).toString('ascii')).toBe('RIFF')
    expect(wav.byteLength).toBe(52)
  })

  it('declares models, defaults, and plugin identity', () => {
    expect(Config({})).toEqual({ id: 'replay', refusePrompts: [], c2pa: false })
    expect(name).toBe('media-replay')
    expect(inject).toEqual(['media'])
    expect(REPLAY_MODELS.map(model => model.id)).toEqual(['replay-image-1', 'replay-speech-1'])
  })

  it('returns the same bytes for the same request and different bytes for different images', async () => {
    const provider = createReplayProvider(config())
    const request = {
      model: 'replay-image-1', prompt: 'a red fox', size: '64x64', count: 2, format: 'image/png' as const, style: undefined, references: [],
    }
    const first = await provider.generateImage?.(request, signal)
    const second = await provider.generateImage?.(request, signal)
    expect(first?.outputs).toHaveLength(2)
    expect(first?.outputs[0]?.bytes).toEqual(second?.outputs[0]?.bytes)
    expect(first?.outputs[0]?.bytes).not.toEqual(first?.outputs[1]?.bytes)
    expect(first?.outputs[0]?.c2pa).toBeUndefined()
  })

  it('edits, upscales, and speaks deterministically', async () => {
    const provider = createReplayProvider(config({ c2pa: true }))
    const image = { bytes: solidPng(2, 2, [1, 2, 3]), mediaType: 'image/png' as const }
    const edited = await provider.editImage?.({
      model: 'm', prompt: 'make it blue', image, mask: image, format: 'image/png', references: [],
    }, signal)
    const plain = await provider.editImage?.({
      model: 'm', prompt: 'make it blue', image, mask: undefined, format: 'image/png', references: [],
    }, signal)
    expect(edited?.outputs[0]?.c2pa).toBeDefined()
    expect(edited?.outputs[0]?.bytes).not.toEqual(plain?.outputs[0]?.bytes)
    const up = await provider.upscale?.({ model: 'm', image, factor: 2, format: 'image/png' }, signal)
    const upView = new DataView(up?.outputs[0]?.bytes.buffer as ArrayBuffer, up?.outputs[0]?.bytes.byteOffset)
    expect(upView.getUint32(16)).toBe(128)
    const speech = await provider.synthesizeSpeech?.({ model: 'm', text: 'hello', voice: 'alloy', format: 'wav' }, signal)
    expect(speech?.mediaType).toBe('audio/wav')
    expect(Buffer.from(speech?.c2pa ?? []).toString('ascii')).toMatch(/^replay-c2pa:[0-9a-f]{16}$/)
  })

  it('refuses a prompt that contains a configured fragment', async () => {
    const provider = createReplayProvider(config({ refusePrompts: ['Forbidden'] }))
    const image = { bytes: solidPng(1, 1, [0, 0, 0]), mediaType: 'image/png' as const }
    const calls = [
      () => provider.generateImage?.({ model: 'm', prompt: 'a FORBIDDEN scene', size: '64x64', count: 1, format: 'image/png', style: undefined, references: [] }, signal),
      () => provider.editImage?.({ model: 'm', prompt: 'forbidden', image, mask: undefined, format: 'image/png', references: [] }, signal),
      () => provider.synthesizeSpeech?.({ model: 'm', text: 'forbidden words', voice: 'alloy', format: 'wav' }, signal),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
      await expect(call()).rejects.toBeInstanceOf(MediaError)
    }
  })

  it('registers itself with ctx.media and unregisters on dispose', async () => {
    const registered: string[] = []
    const ctx = new Context()
    const fake: Partial<MediaService> = {
      registerProvider: (provider: MediaProvider) => { registered.push(provider.id); return () => { registered.pop() } },
    }
    ctx.provide('media', fake as MediaService)
    await ctx.plugin({ name: 'media-replay', apply: (inner: Context) => { apply(inner, config({ id: 'r2' })) } })
    expect(registered).toEqual(['r2'])
    await ctx.fiber.dispose()
    expect(registered).toEqual([])
  })
})
