import { describe, expect, it } from 'vitest'
import { AttachmentId, type ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'
import {
  Config, isImageMediaType, resolveMedia, selectModel, selectProvider,
  type MediaModel, type MediaProvider,
} from '../src/index.ts'
import { REPLAY_MODELS, createReplayProvider, Config as ReplayConfig } from '../src/replay.ts'

const image: ImageAttachmentRef = { attachmentId: AttachmentId('a'), mediaType: 'image/png', bytes: 1, width: 2, height: 2 }
const replay = createReplayProvider(ReplayConfig({}))
const providers = new Map<string, MediaProvider>([['replay', replay]])
const config = Config({ provider: 'replay' })

function expectCode(run: () => unknown, code: string, text?: string | RegExp): void {
  let caught: unknown
  try { run() } catch (error) { caught = error }
  expect(caught).toMatchObject({ code })
  if (text !== undefined) expect((caught as Error).message).toMatch(text)
}

describe('provider and model selection', () => {
  it('names the registered providers when the configured one is missing', () => {
    expectCode(() => selectProvider(providers, { provider: 'other' }), 'MEDIA_PROVIDER_NOT_CONFIGURED', 'Registered providers: replay')
    expectCode(() => selectProvider(new Map(), { provider: 'other' }), 'MEDIA_PROVIDER_NOT_CONFIGURED', 'Registered providers: none')
    expect(selectProvider(providers, config)).toBe(replay)
  })

  it('takes the first model that serves the operation, or the configured one', () => {
    expect(selectModel(replay, 'generateImage', config).id).toBe('replay-image-1')
    expect(selectModel(replay, 'synthesizeSpeech', config).id).toBe('replay-speech-1')
    expect(selectModel(replay, 'upscale', { models: { upscale: 'replay-image-1' } }).id).toBe('replay-image-1')
    expectCode(() => selectModel(replay, 'upscale', { models: { upscale: 'nope' } }), 'MEDIA_PROVIDER_NOT_CONFIGURED', 'offers no model "nope"')
    expectCode(() => selectModel(replay, 'upscale', { models: { upscale: 'replay-speech-1' } }), 'MEDIA_UNSUPPORTED', 'does not serve upscale')
    const speechOnly: MediaProvider = { id: 's', models: [REPLAY_MODELS[1] as MediaModel] }
    expectCode(() => selectModel(speechOnly, 'generateImage', config), 'MEDIA_UNSUPPORTED', 'does not serve generateImage')
  })
})

describe('request resolution', () => {
  it('fills model defaults and prices an image request', () => {
    const resolved = resolveMedia(providers, config, { operation: 'generateImage', request: { prompt: '  a fox  ' } })
    expect(resolved.spec).toEqual({
      operation: 'generateImage', prompt: 'a fox', size: '64x64', count: 1, format: 'image/png', style: undefined, references: [],
    })
    expect([resolved.units, resolved.costMicros, resolved.price.unit]).toEqual([1, 40_000, 'image'])
    const several = resolveMedia(providers, config, {
      operation: 'generateImage', request: { prompt: 'p', size: '128x96', count: 3, style: ' ink ', references: [image] },
    })
    expect(several.spec).toMatchObject({ size: '128x96', count: 3, style: 'ink', references: [image] })
    expect(several.costMicros).toBe(120_000)
  })

  it('rejects invalid image requests with a code', () => {
    const run = (request: Parameters<typeof resolveMedia>[2]) => () => resolveMedia(providers, config, request)
    expectCode(run({ operation: 'generateImage', request: { prompt: '  ' } }), 'MEDIA_INVALID_REQUEST', 'prompt must not be empty')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'x'.repeat(4001) } }), 'MEDIA_INVALID_REQUEST', '4000-character')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'p', count: 0 } }), 'MEDIA_INVALID_REQUEST', 'from 1 to 4')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'p', count: 1.5 } }), 'MEDIA_INVALID_REQUEST')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'p', count: 5 } }), 'MEDIA_INVALID_REQUEST')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'p', style: ' ' } }), 'MEDIA_INVALID_REQUEST', 'style must not be empty')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'p', size: '9x9' } }), 'MEDIA_UNSUPPORTED', 'Size "9x9" is not supported. Choose one of: 64x64, 128x96')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'p', format: 'image/gif' } }), 'MEDIA_UNSUPPORTED', 'Format')
    expectCode(run({ operation: 'generateImage', request: { prompt: 'p', references: [image, image, image] } }), 'MEDIA_UNSUPPORTED', 'at most 2 reference')
  })

  it('resolves edit, upscale, and speech requests', () => {
    const edit = resolveMedia(providers, config, { operation: 'editImage', request: { image, prompt: 'bluer', mask: image } })
    expect(edit.spec).toMatchObject({ operation: 'editImage', image, mask: image, format: 'image/png' })
    expect(edit.costMicros).toBe(40_000)
    const up = resolveMedia(providers, config, { operation: 'upscale', request: { image, factor: 2 } })
    expect([up.spec.operation, up.costMicros]).toEqual(['upscale', 20_000])
    expectCode(() => resolveMedia(providers, config, { operation: 'upscale', request: { image, factor: 3 } }), 'MEDIA_UNSUPPORTED', 'factor 3')
    const speech = resolveMedia(providers, config, { operation: 'synthesizeSpeech', request: { text: 'x'.repeat(1001) } })
    expect(speech.spec).toEqual({ operation: 'synthesizeSpeech', text: 'x'.repeat(1001), voice: 'alloy', format: 'wav' })
    expect([speech.units, speech.costMicros]).toEqual([2, 30_000])
    expectCode(() => resolveMedia(providers, config, { operation: 'synthesizeSpeech', request: { text: 't', voice: 'zed' } }), 'MEDIA_UNSUPPORTED', 'Voice "zed"')
  })

  it('recognizes attachment image types', () => {
    expect(isImageMediaType('image/webp')).toBe(true)
    expect(isImageMediaType('audio/wav')).toBe(false)
  })
})
