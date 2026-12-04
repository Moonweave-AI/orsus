import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { validateProvider, type MediaProvider, type MediaService, type ProviderImageInput } from '@moonweaveai/dsh-experimental-media'
import { solidPng } from '@moonweaveai/dsh-experimental-media/replay'
import {
  Config, OPENAI_CATALOG, OPENAI_IMAGE_MICROS, apply, createOpenAiProvider, inject, name, validateConfig, type ConfigInput,
} from '../src/openai.ts'
import { NEVER, TEST_KEY, failure, harness, hangUntilAborted, jsonResponse, loadFixture, type Harness } from './support.ts'

const BASE = 'https://api.example.test/v1'
const settings = (input: ConfigInput = {}): Config => Config({ baseUrl: BASE, retryDelayMs: 10, ...input })
const png = { bytes: solidPng(2, 2, [1, 2, 3]), mediaType: 'image/png' } as const satisfies ProviderImageInput
const generate = { model: 'gpt-image-1', prompt: 'a lighthouse at dusk', size: '1024x1024', count: 1, format: 'image/png', style: undefined, references: [] } as const

function mount(fixture: string, input: ConfigInput = {}): { provider: ReturnType<typeof createOpenAiProvider>; env: Harness } {
  const env = harness(loadFixture(fixture), BASE)
  return { provider: createOpenAiProvider(settings(input), env.deps), env }
}

describe('config', () => {
  it('has the documented defaults and passes load validation', () => {
    const config = Config({})
    expect(config).toMatchObject({
      id: 'openai', apiKeyRef: 'OPENAI_API_KEY', baseUrl: 'https://api.openai.com/v1', models: ['gpt-image-1', 'gpt-4o-mini-tts'],
      priceMicros: {}, imageQuality: 'medium', timeoutMs: 120_000, maxRetries: 2, retryDelayMs: 1000, maxResponseBytes: 32 * 1024 * 1024,
    })
    expect(() => { validateConfig(config) }).not.toThrow()
    expect(name).toBe('media-cloud-openai')
    expect(inject).toEqual(['media', 'credentials'])
  })

  it('refuses an unknown setting that the schema keeps', () => {
    expect(() => { validateConfig(Object.assign(settings(), { typo: 1 })) }).toThrow('media-cloud/openai: unknown config key "typo".')
  })

  it.each([
    [{ id: ' ' }, '`id` is empty'],
    [{ apiKeyRef: 'sk-secret-value' }, '`apiKeyRef` must name a credential'],
    [{ baseUrl: 'http://api.example.test' }, '`baseUrl` must use https'],
    [{ models: [] }, '`models` is empty'],
    [{ models: ['dall-e-3'] }, 'unknown model "dall-e-3"'],
    [{ priceMicros: { 'gpt-image-1': 1.5 } }, 'whole number'],
  ])('refuses %j at load', (input, message) => {
    expect(() => { validateConfig(settings(input)) }).toThrow(message)
  })

  it.each([
    [{ timeoutMs: 10 }], [{ maxRetries: 9 }], [{ retryDelayMs: -1 }], [{ maxResponseBytes: 1 }], [{ imageQuality: 'ultra' }],
  ])('rejects out-of-range or unknown value %j in the schema', (input) => {
    expect(() => Config(input as ConfigInput)).toThrow()
  })
})

describe('provider declaration', () => {
  it('registers under the seam validation with priced image and speech models', () => {
    const provider = createOpenAiProvider(settings({ priceMicros: { 'gpt-image-1': 77 } }), harness([], BASE).deps)
    expect(() => { validateProvider(provider) }).not.toThrow()
    expect(provider.id).toBe('openai')
    expect(provider.models.map(model => model.id)).toEqual(['gpt-image-1', 'gpt-4o-mini-tts'])
    expect(provider.models[0]?.prices.editImage?.micros).toBe(77)
    expect(OPENAI_CATALOG[0]?.prices.generateImage?.micros).toBe(OPENAI_IMAGE_MICROS)
  })

  it('offers only the enabled models', () => {
    const provider = createOpenAiProvider(settings({ models: ['gpt-4o-mini-tts'] }), harness([], BASE).deps)
    expect(provider.models.map(model => model.id)).toEqual(['gpt-4o-mini-tts'])
  })
})

describe('generateImage', () => {
  it('replays a recorded generation with the bearer key and the configured quality', async () => {
    const { provider, env } = mount('openai-generate.json', { imageQuality: 'medium' })
    const result = await provider.generateImage({ ...generate, count: 2 }, NEVER)
    expect(result.outputs.map(output => output.mediaType)).toEqual(['image/png', 'image/png'])
    expect(result.outputs[0]?.bytes).not.toEqual(result.outputs[1]?.bytes)
    expect(env.calls[0]?.headers).toEqual({ authorization: `Bearer ${TEST_KEY}`, 'content-type': 'application/json' })
    expect(env.lookups).toEqual(['OPENAI_API_KEY'])
    env.done()
  })

  it('appends the style to the prompt', async () => {
    const env = harness([{
      request: { method: 'POST', path: '/images/generations', json: { prompt: 'a fox\n\nStyle: ink wash' } },
      response: { status: 200, json: { data: [{ b64_json: Buffer.from(png.bytes).toString('base64') }] } },
    }], BASE)
    await createOpenAiProvider(settings(), env.deps).generateImage({ ...generate, prompt: 'a fox', style: 'ink wash' }, NEVER)
    env.done()
  })

  it('splits a large count into requests of ten', async () => {
    const data = [{ b64_json: Buffer.from(png.bytes).toString('base64') }]
    const env = harness([
      { request: { method: 'POST', path: '/images/generations', json: { n: 10 } }, response: { status: 200, json: { data: Array(10).fill(data[0]) } } },
      { request: { method: 'POST', path: '/images/generations', json: { n: 2 } }, response: { status: 200, json: { data: Array(2).fill(data[0]) } } },
    ], BASE)
    const result = await createOpenAiProvider(settings(), env.deps).generateImage({ ...generate, count: 12 }, NEVER)
    expect(result.outputs).toHaveLength(12)
    env.done()
  })

  it('sends references to the edits endpoint as multipart images', async () => {
    const env = harness([{
      request: { method: 'POST', path: '/images/edits' },
      response: { status: 200, json: { data: [{ b64_json: Buffer.from(png.bytes).toString('base64') }] } },
    }], BASE)
    await createOpenAiProvider(settings(), env.deps).generateImage({ ...generate, format: 'image/webp', references: [png, png] }, NEVER)
    const [call] = env.calls
    expect(call?.headers).toEqual({ authorization: `Bearer ${TEST_KEY}` })
    const form = call?.body as FormData
    expect(form.get('model')).toBe('gpt-image-1')
    expect(form.get('output_format')).toBe('webp')
    expect(form.get('n')).toBe('1')
    expect(form.getAll('image[]').map(file => (file as File).name)).toEqual(['image-0.png', 'image-1.png'])
  })
})

describe('editImage', () => {
  it('posts the image, references and mask as multipart parts', async () => {
    const env = harness([{
      request: { method: 'POST', path: '/images/edits' },
      response: { status: 200, json: { data: [{ b64_json: Buffer.from(png.bytes).toString('base64') }] } },
    }], BASE)
    const mask = { bytes: png.bytes, mediaType: 'image/png' } as const
    const result = await createOpenAiProvider(settings(), env.deps).editImage({
      model: 'gpt-image-1', prompt: 'add a boat', image: png, mask, format: 'image/jpeg', references: [png],
    }, NEVER)
    expect(result.outputs).toHaveLength(1)
    const form = env.calls[0]?.body as FormData
    expect(form.get('prompt')).toBe('add a boat')
    expect(form.get('output_format')).toBe('jpeg')
    expect(form.getAll('image[]')).toHaveLength(2)
    expect((form.get('mask') as File).name).toBe('mask.png')
    env.done()
  })

  it('omits the mask part when there is none', async () => {
    const env = harness([{
      request: { method: 'POST', path: '/images/edits' },
      response: { status: 200, json: { data: [{ b64_json: Buffer.from(png.bytes).toString('base64') }] } },
    }], BASE)
    await createOpenAiProvider(settings(), env.deps).editImage({
      model: 'gpt-image-1', prompt: 'add a boat', image: png, mask: undefined, format: 'image/png', references: [],
    }, NEVER)
    expect((env.calls[0]?.body as FormData).has('mask')).toBe(false)
  })
})

describe('synthesizeSpeech', () => {
  it('returns the audio bytes with the media type of the format', async () => {
    const { provider, env } = mount('openai-speech.json')
    const speech = await provider.synthesizeSpeech({ model: 'gpt-4o-mini-tts', text: 'Hello there', voice: 'alloy', format: 'mp3' }, NEVER)
    expect(speech.mediaType).toBe('audio/mpeg')
    expect(speech.bytes).toHaveLength(480)
    env.done()
  })

  it('fails when the answer carries no audio', async () => {
    const env = harness([{ request: { method: 'POST', path: '/audio/speech' }, response: { status: 200, text: '' } }], BASE)
    await expect(createOpenAiProvider(settings(), env.deps).synthesizeSpeech(
      { model: 'gpt-4o-mini-tts', text: 'x', voice: 'alloy', format: 'wav' }, NEVER,
    )).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED', message: 'openai returned no audio.' })
  })
})

describe('error mapping', () => {
  it('maps a moderation block to MEDIA_PROVIDER_REFUSED', async () => {
    const { provider, env } = mount('openai-moderation.json')
    await expect(provider.generateImage(generate, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
    env.done()
  })

  it('maps a rejected key to MEDIA_PROVIDER_NOT_CONFIGURED without repeating the body', async () => {
    const { provider, env } = mount('openai-unauthorized.json', { maxRetries: 0 })
    const error = await provider.generateImage(generate, NEVER).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED', message: 'openai rejected the credential (HTTP 401). Check the key stored under OPENAI_API_KEY.' })
    env.done()
  })

  it('maps an invalid request and redacts a key echoed by the provider', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(400, { error: { message: `bad size for ${TEST_KEY}`, code: null } })) })
    const error = await createOpenAiProvider(settings(), env.deps).generateImage(generate, NEVER).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'MEDIA_INVALID_REQUEST', message: 'openai rejected the request (HTTP 400): bad size for [redacted]' })
  })

  it('maps an error body that is not the provider format to a bare status failure', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(new Response('<html>bad gateway</html>', { status: 502 })) })
    await expect(createOpenAiProvider(settings(), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_FAILED', message: 'openai failed to complete the request (HTTP 502)',
    })
  })

  it('retries a rate limit with doubling delays and then succeeds', async () => {
    const answers = [jsonResponse(429, { error: { message: 'slow down' } }), jsonResponse(503, {}), jsonResponse(200, { data: [{ b64_json: Buffer.from(png.bytes).toString('base64') }] })]
    const env = harness([], BASE, { fetch: () => Promise.resolve(answers.shift() as Response) })
    const result = await createOpenAiProvider(settings(), env.deps).generateImage(generate, NEVER)
    expect(result.outputs).toHaveLength(1)
    expect(env.sleeps).toEqual([10, 20])
  })

  it('reports rate limiting after the retries are spent', async () => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(jsonResponse(429, {})) })
    await expect(createOpenAiProvider(settings({ maxRetries: 1 }), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_FAILED', message: 'openai is rate limiting requests (HTTP 429). Try again later.',
    })
    expect(env.sleeps).toEqual([10])
  })

  it.each([
    ['not json', new Response('hello', { status: 200 }), 'not JSON'],
    ['missing fields', jsonResponse(200, { items: [] }), 'without the expected fields'],
    ['an empty image', jsonResponse(200, { data: [{ b64_json: '' }] }), 'empty image'],
    ['non-image bytes', jsonResponse(200, { data: [{ b64_json: Buffer.from('plain text').toString('base64') }] }), 'not a supported image'],
  ])('fails on a success answer with %s', async (_label, response, message) => {
    const env = harness([], BASE, { fetch: () => Promise.resolve(response) })
    const error = await failure(createOpenAiProvider(settings(), env.deps).generateImage(generate, NEVER))
    expect(error.code).toBe('MEDIA_PROVIDER_FAILED')
    expect(error.message).toContain(message)
  })
})

describe('credentials and cancellation', () => {
  it('fails before any request when no key is stored', async () => {
    const env = harness([], BASE)
    env.key = undefined
    await expect(createOpenAiProvider(settings(), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_NOT_CONFIGURED', message: 'openai has no credential. Store a key under OPENAI_API_KEY in the credential store.',
    })
    expect(env.calls).toHaveLength(0)
  })

  it('reads the key again on every call so a rotated key applies at once', async () => {
    const body = jsonResponse(200, { data: [{ b64_json: Buffer.from(png.bytes).toString('base64') }] })
    const env = harness([], BASE, { fetch: () => Promise.resolve(body.clone()) })
    const provider = createOpenAiProvider(settings(), env.deps)
    await provider.generateImage(generate, NEVER)
    env.key = 'rotated-key-value'
    await provider.generateImage(generate, NEVER)
    expect(env.calls.map(call => call.headers.authorization)).toEqual([`Bearer ${TEST_KEY}`, 'Bearer rotated-key-value'])
  })

  it('rejects with the abort reason when the caller cancels an in-flight request', async () => {
    const controller = new AbortController()
    const env = harness([], BASE, {
      fetch: hangUntilAborted,
    })
    const pending = createOpenAiProvider(settings(), env.deps).generateImage(generate, controller.signal).catch((error: unknown) => error)
    await vi.waitFor(() => { expect(env.calls).toHaveLength(1) })
    controller.abort(new Error('user cancelled'))
    expect(await pending).toMatchObject({ message: 'user cancelled' })
  })
})

describe('plugin', () => {
  function context(): { ctx: Context; registered: MediaProvider[]; disposed: string[] } {
    const registered: MediaProvider[] = []
    const disposed: string[] = []
    const ctx = new Context()
    const media: Partial<MediaService> = {
      registerProvider: (provider: MediaProvider) => { registered.push(provider); return () => { disposed.push(provider.id) } },
    }
    ctx.provide('media', media as MediaService)
    return { ctx, registered, disposed }
  }

  it('registers the provider with ctx.media and removes it with the plugin', async () => {
    const { ctx, registered, disposed } = context()
    const scope = ctx.plugin({ apply, name }, settings())
    await vi.waitFor(() => { expect(registered.map(provider => provider.id)).toEqual(['openai']) })
    await scope.dispose()
    await vi.waitFor(() => { expect(disposed).toEqual(['openai']) })
  })

  it('refuses a bad setting before registering anything', () => {
    const { ctx, registered } = context()
    expect(() => { apply(ctx, settings({ apiKeyRef: 'bad key' })) }).toThrow('`apiKeyRef` must name a credential')
    expect(registered).toHaveLength(0)
  })
})
