import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { validateProvider, type MediaProvider, type MediaService, type ProviderImageInput } from '@moonweaveai/cantilune-experimental-media'
import { solidPng } from '@moonweaveai/cantilune-experimental-media/replay'
import {
  Config, GOOGLE_DEFAULT_SAMPLE_RATE, apply, createGoogleProvider, inject, name, pcmToWav, validateConfig, type ConfigInput,
} from '../src/google.ts'
import { NEVER, TEST_KEY, failure, harness, hangUntilAborted, jsonResponse, loadFixture, type Harness } from './support.ts'

const BASE = 'https://gemini.example.test/v1beta'
const settings = (input: ConfigInput = {}): Config => Config({ baseUrl: BASE, retryDelayMs: 10, ...input })
const png = { bytes: solidPng(2, 2, [1, 2, 3]), mediaType: 'image/png' } as const satisfies ProviderImageInput
const b64 = Buffer.from(png.bytes).toString('base64')
const imagen = { model: 'imagen-4.0-generate-001', prompt: 'a lighthouse at dusk', size: '1408x768', count: 1, format: 'image/png', style: undefined, references: [] } as const
const gemini = { ...imagen, model: 'gemini-2.5-flash-image', prompt: 'paint it blue', size: '1024x1024' } as const

function mount(fixture: string, input: ConfigInput = {}): { provider: ReturnType<typeof createGoogleProvider>; env: Harness } {
  const env = harness(loadFixture(fixture), BASE)
  return { provider: createGoogleProvider(settings(input), env.deps), env }
}

const candidate = (parts: unknown[], finishReason = 'STOP') => ({ candidates: [{ finishReason, content: { parts } }] })

describe('config', () => {
  it('has the documented defaults and passes load validation', () => {
    const config = Config({})
    expect(config).toMatchObject({
      id: 'google', apiKeyRef: 'GEMINI_API_KEY', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      models: ['imagen-4.0-generate-001', 'gemini-2.5-flash-image', 'gemini-2.5-flash-preview-tts'], priceMicros: {},
    })
    expect(() => { validateConfig(config) }).not.toThrow()
    expect(name).toBe('media-cloud-google')
    expect(inject).toEqual(['media', 'credentials'])
  })

  it('refuses an unknown setting that the schema keeps', () => {
    expect(() => { validateConfig(Object.assign(settings(), { typo: 1 })) }).toThrow('media-cloud/google: unknown config key "typo".')
  })

  it.each([
    [{ id: '' }, '`id` is empty'],
    [{ apiKeyRef: 'AIza-secret' }, '`apiKeyRef` must name a credential'],
    [{ baseUrl: 'https://u:p@gemini.example.test' }, '`baseUrl` must not carry credentials'],
    [{ models: ['imagen-3'] }, 'unknown model "imagen-3"'],
    [{ priceMicros: { 'gemini-2.5-flash-image': -5 } }, 'non-negative'],
  ])('refuses %j at load', (input, message) => {
    expect(() => { validateConfig(settings(input)) }).toThrow(message)
  })
})

describe('provider declaration', () => {
  it('passes the seam validation and prices every operation', () => {
    const provider = createGoogleProvider(settings(), harness([], BASE).deps)
    expect(() => { validateProvider(provider) }).not.toThrow()
    expect(provider.models.map(model => model.moderation)).toEqual(['filters', 'refuses', 'refuses'])
  })
})

describe('Imagen', () => {
  it('replays a recorded prediction with the key header and the aspect ratio of the size', async () => {
    const { provider, env } = mount('google-imagen.json')
    const result = await provider.generateImage({ ...imagen, count: 2 }, NEVER)
    expect(result.outputs).toHaveLength(2)
    expect(env.calls[0]?.headers).toEqual({ 'x-goog-api-key': TEST_KEY, 'content-type': 'application/json' })
    env.done()
  })

  it('appends the style and splits a count of five into requests of four and one', async () => {
    const prediction = { bytesBase64Encoded: b64 }
    const env = harness([
      { request: { method: 'POST', path: '/models/imagen-4.0-generate-001:predict', json: { instances: [{ prompt: 'a fox\n\nStyle: ink' }], parameters: { sampleCount: 4 } } }, response: { status: 200, json: { predictions: Array(4).fill(prediction) } } },
      { request: { method: 'POST', path: '/models/imagen-4.0-generate-001:predict', json: { parameters: { sampleCount: 1 } } }, response: { status: 200, json: { predictions: [prediction] } } },
    ], BASE)
    const result = await createGoogleProvider(settings(), env.deps).generateImage({ ...imagen, prompt: 'a fox', style: 'ink', count: 5 }, NEVER)
    expect(result.outputs).toHaveLength(5)
    env.done()
  })

  it('returns no outputs when its filters remove every sample', async () => {
    const { provider } = mount('google-imagen-filtered.json')
    expect((await provider.generateImage(imagen, NEVER)).outputs).toEqual([])
  })

  it('treats an answer without a predictions field as filtered', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(200, {})) })
    expect((await createGoogleProvider(settings(), env.deps).generateImage(imagen, NEVER)).outputs).toEqual([])
  })

  it('maps a safety message on an invalid argument to MEDIA_PROVIDER_REFUSED', async () => {
    const { provider } = mount('google-invalid.json')
    await expect(provider.generateImage(imagen, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
  })
})

describe('Gemini images', () => {
  it('replays a recorded image answer', async () => {
    const { provider, env } = mount('google-gemini-image.json')
    const result = await provider.generateImage(gemini, NEVER)
    expect(result.outputs).toHaveLength(1)
    expect(result.outputs[0]?.mediaType).toBe('image/png')
    env.done()
  })

  it('makes one request per image and passes references as inline data', async () => {
    const answer = candidate([{ inlineData: { mimeType: 'image/png', data: b64 } }])
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(200, answer)) })
    const result = await createGoogleProvider(settings(), env.deps).generateImage({ ...gemini, count: 2, style: 'ink', references: [png] }, NEVER)
    expect(result.outputs).toHaveLength(2)
    expect(env.calls).toHaveLength(2)
    type Part = { text?: string; inlineData?: { mimeType: string } }
    const body = JSON.parse(env.calls[0]?.body as string) as { contents: { parts: Part[] }[] }
    expect(body.contents[0]?.parts[0]?.text).toBe('paint it blue\n\nStyle: ink')
    expect(body.contents[0]?.parts[1]?.inlineData?.mimeType).toBe('image/png')
  })

  it('edits one image without an aspect ratio', async () => {
    const answer = candidate([{ inlineData: { mimeType: 'image/png', data: b64 } }])
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(200, answer)) })
    const result = await createGoogleProvider(settings(), env.deps).editImage({
      model: 'gemini-2.5-flash-image', prompt: 'add a boat', image: png, mask: undefined, format: 'image/png', references: [png],
    }, NEVER)
    expect(result.outputs).toHaveLength(1)
    const body = JSON.parse(env.calls[0]?.body as string) as { generationConfig: Record<string, unknown>; contents: { parts: unknown[] }[] }
    expect(body.generationConfig).toEqual({ responseModalities: ['IMAGE'] })
    expect(body.contents[0]?.parts).toHaveLength(3)
  })

  it('refuses a mask before any request or credential read', async () => {
    const env = harness([], BASE)
    await expect(createGoogleProvider(settings(), env.deps).editImage({
      model: 'gemini-2.5-flash-image', prompt: 'x', image: png, mask: png, format: 'image/png', references: [],
    }, NEVER)).rejects.toMatchObject({ code: 'MEDIA_UNSUPPORTED' })
    expect(env.lookups).toEqual([])
  })

  it('maps a blocked prompt to MEDIA_PROVIDER_REFUSED', async () => {
    const { provider, env } = mount('google-gemini-blocked.json')
    await expect(provider.generateImage(gemini, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
    env.done()
  })

  it('maps a safety finish without an image to MEDIA_PROVIDER_REFUSED', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(200, candidate([], 'IMAGE_SAFETY'))) })
    await expect(createGoogleProvider(settings(), env.deps).generateImage(gemini, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED' })
  })

  it.each(['prompt block', 'safety finish'])('refuses a %s even with inline image bytes', async (blocked) => {
    const parts = [{ inlineData: { mimeType: 'image/png', data: Buffer.from(png.bytes).toString('base64') } }]
    const response = blocked === 'prompt block'
      ? { ...candidate(parts), promptFeedback: { blockReason: 'SAFETY' } }
      : candidate(parts, 'IMAGE_SAFETY')
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(200, response)) })
    await expect(createGoogleProvider(settings(), env.deps).generateImage(gemini, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider',
    })
  })

  it.each([
    ['text only', jsonResponse(200, candidate([{ text: 'I cannot draw that.' }])), 'returned no image'],
    ['no candidates', jsonResponse(200, {}), 'returned no image'],
    ['no content', jsonResponse(200, { candidates: [{ finishReason: 'STOP' }] }), 'returned no image'],
    ['a candidate without a finish reason', jsonResponse(200, { candidates: [{ content: { parts: [] } }] }), 'returned no image'],
    ['bad bytes', jsonResponse(200, candidate([{ inlineData: { mimeType: 'image/png', data: Buffer.from('nope').toString('base64') } }])), 'not a supported image'],
    ['not JSON', new Response('oops', { status: 200 }), 'not JSON'],
  ])('fails on %s', async (_label, response, message) => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(response) })
    const error = await failure(createGoogleProvider(settings(), env.deps).generateImage(gemini, NEVER))
    expect(error.code).toBe('MEDIA_PROVIDER_FAILED')
    expect(error.message).toContain(message)
  })
})

describe('Gemini speech', () => {
  it('wraps recorded PCM in a WAV container at the sample rate of the answer', async () => {
    const { provider, env } = mount('google-gemini-speech.json')
    const speech = await provider.synthesizeSpeech({ model: 'gemini-2.5-flash-preview-tts', text: 'Hello there', voice: 'Kore', format: 'wav' }, NEVER)
    expect(speech.mediaType).toBe('audio/wav')
    expect(speech.bytes).toHaveLength(44 + 480)
    expect(Buffer.from(speech.bytes).readUInt32LE(24)).toBe(24_000)
    env.done()
  })

  it('uses the default rate when the answer names none and fails without audio', async () => {
    const pcm = Buffer.from(new Uint8Array(10)).toString('base64')
    const answers = [jsonResponse(200, candidate([{ inlineData: { mimeType: 'audio/L16', data: pcm } }])), jsonResponse(200, candidate([]))]
    const env = harness([], BASE, { fetch: () => Promise.resolve(answers.shift() as Response) })
    const provider = createGoogleProvider(settings(), env.deps)
    const request = { model: 'gemini-2.5-flash-preview-tts', text: 'x', voice: 'Kore', format: 'wav' }
    expect(Buffer.from((await provider.synthesizeSpeech(request, NEVER)).bytes).readUInt32LE(24)).toBe(GOOGLE_DEFAULT_SAMPLE_RATE)
    await expect(provider.synthesizeSpeech(request, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED', message: 'google returned no audio.' })
  })

  it('writes a WAV header for the samples', () => {
    const wav = Buffer.from(pcmToWav(Uint8Array.from([1, 2, 3, 4]), 8000))
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(40)
    expect(wav.readUInt32LE(28)).toBe(16_000)
    expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4])
  })
})

describe('errors, credentials and cancellation', () => {
  it('maps a rejected key without repeating the body', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(403, { error: { message: `API key not valid ${TEST_KEY}` } })) })
    const error = await createGoogleProvider(settings(), env.deps).generateImage(imagen, NEVER).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED', message: 'google rejected the credential (HTTP 403). Check the key stored under GEMINI_API_KEY.' })
  })

  it('maps other invalid requests with the provider message', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(400, { error: { message: 'aspect ratio unsupported' } })) })
    await expect(createGoogleProvider(settings(), env.deps).generateImage(imagen, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_INVALID_REQUEST', message: 'google rejected the request (HTTP 400). Check the requested media settings.',
    })
  })

  it('maps an error body without a message to a bare status failure', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(500, { error: {} })) })
    await expect(createGoogleProvider(settings(), env.deps).generateImage(imagen, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_FAILED', message: 'google failed to complete the request (HTTP 500)',
    })
  })

  it('fails before any request when no key is stored', async () => {
    const env = harness([], BASE)
    env.key = undefined
    await expect(createGoogleProvider(settings(), env.deps).generateImage(imagen, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED' })
    expect(env.calls).toHaveLength(0)
  })

  it('rejects with the abort reason when the caller cancels', async () => {
    const controller = new AbortController()
    const env = harness([], BASE, {
      fetch: hangUntilAborted,
    })
    const pending = createGoogleProvider(settings(), env.deps).generateImage(imagen, controller.signal).catch((error: unknown) => error)
    await vi.waitFor(() => { expect(env.calls).toHaveLength(1) })
    controller.abort(new Error('user cancelled'))
    expect(await pending).toMatchObject({ message: 'user cancelled' })
  })
})

describe('plugin', () => {
  it('registers the provider with ctx.media and refuses bad settings', async () => {
    const registered: string[] = []
    const ctx = new Context()
    const media: Partial<MediaService> = {
      registerProvider: (provider: MediaProvider) => { registered.push(provider.id); return () => { registered.pop() } },
    }
    ctx.provide('media', media as MediaService)
    expect(() => { apply(ctx, settings({ models: [] })) }).toThrow('`models` is empty')
    expect(registered).toEqual([])
    ctx.plugin({ apply, name }, settings())
    await vi.waitFor(() => { expect(registered).toEqual(['google']) })
  })
})
