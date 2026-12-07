import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { validateProvider, type MediaProvider, type MediaService, type ProviderImageInput } from '@moonweaveai/cantilune-experimental-media'
import { timerSleep } from '../src/http.ts'
import { solidPng } from '@moonweaveai/cantilune-experimental-media/replay'
import { BFL_MODELS, BFL_ROUTES, Config, apply, createBflProvider, inject, name, resolveRoute, validateConfig, type ConfigInput } from '../src/bfl.ts'
import { NEVER, TEST_KEY, failure, harness, hangUntilAborted, jsonResponse, loadFixture, type Exchange, type Harness } from './support.ts'

const DIRECT = 'https://api.bfl.ai/v1'
const FAL = 'https://queue.fal.run'
const settings = (input: ConfigInput = {}): Config => Config({ retryDelayMs: 10, pollIntervalMs: 100, pollTimeoutMs: 1000, ...input })
const png = { bytes: solidPng(2, 2, [1, 2, 3]), mediaType: 'image/png' } as const satisfies ProviderImageInput
const b64 = Buffer.from(png.bytes).toString('base64')
const generate = { model: 'flux-pro-1.1', prompt: 'a lighthouse at dusk', size: '1024x1024', count: 1, format: 'image/png', style: undefined, references: [] } as const
const edit = { model: 'flux-kontext-pro', prompt: 'add a boat', image: png, mask: undefined, format: 'image/png', references: [] } as const

function mount(fixture: string, input: ConfigInput = {}, base = DIRECT): { provider: ReturnType<typeof createBflProvider>; env: Harness } {
  const env = harness(loadFixture(fixture), base)
  return { provider: createBflProvider(settings(input), env.deps), env }
}

/** Exchanges of a direct job that is ready on the first poll and downloads `url`. */
function directJob(id: string, sample: string | undefined, extra: Partial<Exchange['request']> = {}): Exchange[] {
  const poll = `${DIRECT}/get_result?id=${id}`
  return [
    { request: { method: 'POST', path: '/flux-pro-1.1', ...extra }, response: { status: 200, json: { id, polling_url: poll } } },
    { request: { method: 'GET', path: poll }, response: { status: 200, json: { status: 'Ready', result: sample === undefined ? {} : { sample } } } },
  ]
}

describe('config and routes', () => {
  it('has the documented defaults and resolves the route endpoint and credential explicitly', () => {
    const config = Config({})
    expect(config).toMatchObject({ id: 'bfl', route: 'direct', safetyTolerance: 2, pollIntervalMs: 1000, pollTimeoutMs: 120_000, priceMicros: {} })
    expect(config.baseUrl).toBeUndefined()
    expect(resolveRoute(config)).toEqual({ route: 'direct', baseUrl: BFL_ROUTES.direct.baseUrl, apiKeyRef: 'BFL_API_KEY' })
    expect(resolveRoute(Config({ route: 'fal' }))).toEqual({ route: 'fal', baseUrl: FAL, apiKeyRef: 'FAL_KEY' })
    expect(resolveRoute(Config({ baseUrl: 'https://gw.example.test', apiKeyRef: 'MY_KEY' }))).toMatchObject({ baseUrl: 'https://gw.example.test', apiKeyRef: 'MY_KEY' })
    expect(() => { validateConfig(config) }).not.toThrow()
    expect(name).toBe('media-cloud-bfl')
    expect(inject).toEqual(['media', 'credentials'])
  })

  it('refuses an unknown setting that the schema keeps', () => {
    expect(() => { validateConfig(Object.assign(settings(), { typo: 1 })) }).toThrow('media-cloud/bfl: unknown config key "typo".')
  })

  it.each([
    [{ id: '' }, '`id` is empty'],
    [{ apiKeyRef: 'key with spaces' }, '`apiKeyRef` must name a credential'],
    [{ baseUrl: 'http://api.bfl.ai/v1' }, '`baseUrl` must use https'],
    [{ models: ['flux-dev'] }, 'unknown model "flux-dev"'],
    [{ priceMicros: { 'flux-pro-1.1': -1 } }, 'non-negative'],
  ])('refuses %j at load', (input, message) => {
    expect(() => { validateConfig(settings(input)) }).toThrow(message)
  })

  it.each([[{ safetyTolerance: 7 }], [{ pollIntervalMs: 5 }], [{ pollTimeoutMs: 10 }], [{ route: 'other' }]])('rejects %j in the schema', (input) => {
    expect(() => Config(input as ConfigInput)).toThrow()
  })

  it('declares models that pass the seam validation', () => {
    const provider = createBflProvider(settings(), harness([], DIRECT).deps)
    expect(() => { validateProvider(provider) }).not.toThrow()
    expect(provider.models.map(model => model.id)).toEqual(BFL_MODELS.map(model => model.catalog.id))
    expect(provider.models.find(model => model.id === 'flux-pro-1.0-fill')?.prices.editImage?.micros).toBe(50_000)
  })
})

describe('direct route', () => {
  it('polls the regional BFL API and accepts a pending response with a null result', async () => {
    const { provider, env } = mount('bfl-direct.json')
    const result = await provider.generateImage(generate, NEVER)
    expect(result.outputs).toHaveLength(1)
    expect(result.outputs[0]?.mediaType).toBe('image/png')
    expect(env.calls.map(call => call.headers['x-key'])).toEqual([TEST_KEY, TEST_KEY, TEST_KEY, undefined])
    expect(env.calls[1]?.url).toBe('https://api.eu.bfl.ai/v1/get_result?id=job-1')
    expect(env.calls[3]?.headers).toEqual({})
    expect(env.sleeps).toEqual([100])
    env.done()
  })

  it('downloads a signed result from a dotted BFL regional delivery host without credentials', async () => {
    const url = 'https://delivery.eu1.bfl.ai/sample.png?signature=fixture'
    const env = harness([
      ...directJob('regional-delivery', url),
      { request: { method: 'GET', path: url }, response: { status: 200, bodyBase64: b64 } },
    ], DIRECT)

    const result = await createBflProvider(settings(), env.deps).generateImage(generate, NEVER)

    expect(result.outputs).toEqual([png])
    expect(env.calls.at(-1)?.headers).toEqual({})
    env.done()
  })

  it('handles a terminal BFL status with a null result', async () => {
    const poll = `${DIRECT}/get_result?id=blocked`
    const env = harness([
      { request: { method: 'POST', path: '/flux-pro-1.1' }, response: { status: 200, json: { polling_url: poll } } },
      { request: { method: 'GET', path: poll }, response: { status: 200, json: { status: 'Content Moderated', result: null } } },
    ], DIRECT)
    await expect(createBflProvider(settings(), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider',
    })
    env.done()
  })

  it('makes one job per image and appends the style', async () => {
    const env = harness([
      ...directJob('a', 'https://delivery-eu1.bfl.ai/a.png', { json: { prompt: 'a fox\n\nStyle: ink', output_format: 'jpeg' } }),
      { request: { method: 'GET', path: 'https://delivery-eu1.bfl.ai/a.png' }, response: { status: 200, bodyBase64: b64 } },
      ...directJob('b', 'https://delivery-eu1.bfl.ai/b.png'),
      { request: { method: 'GET', path: 'https://delivery-eu1.bfl.ai/b.png' }, response: { status: 200, bodyBase64: b64 } },
    ], DIRECT)
    const result = await createBflProvider(settings(), env.deps).generateImage({ ...generate, prompt: 'a fox', style: 'ink', count: 2, format: 'image/jpeg' }, NEVER)
    expect(result.outputs).toHaveLength(2)
    env.done()
  })

  it('edits with Kontext by sending the image as base64', async () => {
    const poll = `${DIRECT}/get_result?id=k`
    const env = harness([
      { request: { method: 'POST', path: '/flux-kontext-pro', json: { prompt: 'add a boat', input_image: b64, output_format: 'png' } }, response: { status: 200, json: { polling_url: poll } } },
      { request: { method: 'GET', path: poll }, response: { status: 200, json: { status: 'Ready', result: { sample: 'https://delivery-eu1.bfl.ai/k.png' } } } },
      { request: { method: 'GET', path: 'https://delivery-eu1.bfl.ai/k.png' }, response: { status: 200, bodyBase64: b64 } },
    ], DIRECT)
    expect((await createBflProvider(settings(), env.deps).editImage(edit, NEVER)).outputs).toHaveLength(1)
    env.done()
  })

  it('inpaints with the fill model and a mask, and refuses a missing mask', async () => {
    const poll = `${DIRECT}/get_result?id=f`
    const env = harness([
      { request: { method: 'POST', path: '/flux-pro-1.0-fill', json: { image: b64, mask: b64 } }, response: { status: 200, json: { polling_url: poll } } },
      { request: { method: 'GET', path: poll }, response: { status: 200, json: { status: 'Ready', result: { sample: 'https://delivery-eu1.bfl.ai/f.png' } } } },
      { request: { method: 'GET', path: 'https://delivery-eu1.bfl.ai/f.png' }, response: { status: 200, bodyBase64: b64 } },
    ], DIRECT)
    const provider = createBflProvider(settings(), env.deps)
    await provider.editImage({ ...edit, model: 'flux-pro-1.0-fill', mask: png }, NEVER)
    env.done()
    await expect(provider.editImage({ ...edit, model: 'flux-pro-1.0-fill' }, NEVER)).rejects.toMatchObject({ code: 'MEDIA_INVALID_REQUEST' })
  })

  it('refuses a mask for Kontext before any request', async () => {
    const env = harness([], DIRECT)
    await expect(createBflProvider(settings(), env.deps).editImage({ ...edit, mask: png }, NEVER)).rejects.toMatchObject({ code: 'MEDIA_UNSUPPORTED' })
    expect(env.lookups).toEqual([])
  })

  it('maps a moderated job to MEDIA_PROVIDER_REFUSED', async () => {
    const { provider, env } = mount('bfl-direct-moderated.json')
    await expect(provider.generateImage(generate, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
    env.done()
  })

  it.each([
    ['Error', 'could not finish the job (Error)'],
    ['Task not found', 'could not finish the job (Task not found)'],
  ])('maps the status %s to MEDIA_PROVIDER_FAILED', async (status, message) => {
    const poll = `${DIRECT}/get_result?id=x`
    const env = harness([
      { request: { method: 'POST', path: '/flux-pro-1.1' }, response: { status: 200, json: { polling_url: poll } } },
      { request: { method: 'GET', path: poll }, response: { status: 200, json: { status } } },
    ], DIRECT)
    const error = await failure(createBflProvider(settings(), env.deps).generateImage(generate, NEVER))
    expect(error.code).toBe('MEDIA_PROVIDER_FAILED')
    expect(error.message).toContain(message)
  })

  it.each(['poll in flight', 'poll interval', 'retry backoff'])('enforces the poll deadline during a %s', async (phase) => {
    vi.useFakeTimers()
    try {
      const poll = `${DIRECT}/get_result?id=slow`
      const env = harness([], DIRECT, {
        fetch: (url, init) => {
          if (init.method === 'POST') return Promise.resolve(jsonResponse(200, { polling_url: poll }))
          if (phase === 'poll in flight') return hangUntilAborted(url, init)
          return Promise.resolve(phase === 'retry backoff' ? jsonResponse(503, {}) : jsonResponse(200, { status: 'Pending' }))
        },
      })
      const provider = createBflProvider(settings({
        timeoutMs: 120_000, retryDelayMs: 60_000, pollIntervalMs: 60_000, pollTimeoutMs: 1000,
      }), { ...env.deps, sleep: timerSleep })
      const settled = vi.fn()
      const pending = provider.generateImage(generate, NEVER).catch((error: unknown) => { settled(error) })
      await vi.advanceTimersByTimeAsync(999)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({
        code: 'MEDIA_PROVIDER_FAILED', message: 'bfl did not finish the job within 1000 ms.',
      }))
      await pending
      expect(env.calls).toHaveLength(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails when a ready job has no result URL', async () => {
    const env = harness(directJob('n', undefined), DIRECT)
    await expect(createBflProvider(settings(), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({ message: 'bfl finished the job without an image URL.' })
  })

  it.each([
    ['a status URL on another host', 'https://evil.example.test/get_result'],
    ['a malformed status URL', 'not a url'],
    ['a lookalike API host', 'https://api.eu.bfl.ai.example.test/get_result'],
    ['a regional API on an alternate port', 'https://api.eu.bfl.ai:8443/get_result'],
  ])('refuses %s so the key never leaves the endpoint', async (_label, pollingUrl) => {
    const env = harness([{ request: { method: 'POST', path: '/flux-pro-1.1' }, response: { status: 200, json: { polling_url: pollingUrl } } }], DIRECT)
    await expect(createBflProvider(settings(), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_FAILED', message: 'bfl returned a status URL outside the configured endpoint.',
    })
    expect(env.calls).toHaveLength(1)
  })

  it.each([
    'http://127.0.0.1:9/private.png',
    'https://[::1]/private.png',
    'https://10.0.0.1/private.png',
    'https://internal.example.test/private.png',
    'https://delivery-eu1.bfl.ai.other.example.test/private.png',
    'https://delivery-eu1.bfl.ai:8443/private.png',
    'https://user:pass@delivery-eu1.bfl.ai/private.png',
  ])('blocks a result outside the delivery policy before fetching it (%s)', async (url) => {
    const env = harness([
      ...directJob('q', url),
      { request: { method: 'GET', path: url }, response: { status: 200, bodyBase64: b64 } },
    ], DIRECT)
    await expect(createBflProvider(settings(), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_FAILED', message: 'bfl returned an image URL outside its trusted delivery hosts.',
    })
    expect(env.calls).toHaveLength(2)
  })

  it('keeps a configured gateway credential on its own origin', async () => {
    const gateway = 'https://gateway.example.test/v1'
    const env = harness([{
      request: { method: 'POST', path: '/flux-pro-1.1' },
      response: { status: 200, json: { polling_url: 'https://api.eu.bfl.ai/v1/get_result?id=x' } },
    }], gateway)
    await expect(createBflProvider(settings({ baseUrl: gateway }), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_FAILED', message: 'bfl returned a status URL outside the configured endpoint.',
    })
    expect(env.calls).toHaveLength(1)
    env.done()
  })

  it('retries a failed status poll because polling is repeatable, but not the submit', async () => {
    const poll = `${DIRECT}/get_result?id=r`
    const answers: Response[] = [
      jsonResponse(200, { polling_url: poll }), jsonResponse(502, {}),
      jsonResponse(200, { status: 'Ready', result: { sample: 'https://delivery-eu1.bfl.ai/r.png' } }),
      new Response(Buffer.from(png.bytes), { status: 200 }),
    ]
    const env = harness([], DIRECT, { fetch: () => Promise.resolve(answers.shift() as Response) })
    expect((await createBflProvider(settings(), env.deps).generateImage(generate, NEVER)).outputs).toHaveLength(1)
    expect(env.sleeps).toEqual([10])
  })

  it('maps a rejected key and an invalid request', async () => {
    const answers = [jsonResponse(403, { detail: 'Not authenticated' }), jsonResponse(422, { detail: [{ msg: 'width must be a multiple of 32', type: 'value_error' }] }), jsonResponse(400, { detail: 'bad request' })]
    const env = harness([], DIRECT, { fetch: () => Promise.resolve(answers.shift() as Response) })
    const provider = createBflProvider(settings(), env.deps)
    const rejected = await failure(provider.generateImage(generate, NEVER))
    expect([rejected.code, rejected.message.includes('BFL_API_KEY')]).toEqual(['MEDIA_PROVIDER_NOT_CONFIGURED', true])
    const invalid = await failure(provider.generateImage(generate, NEVER))
    expect(invalid).toMatchObject({ code: 'MEDIA_INVALID_REQUEST', message: 'bfl rejected the request (HTTP 422). Check the requested media settings.' })
    const bare = await failure(provider.generateImage(generate, NEVER))
    expect(bare).toMatchObject({ code: 'MEDIA_INVALID_REQUEST', message: 'bfl rejected the request (HTTP 400). Check the requested media settings.' })
  })

  it('maps an empty validation list and an unreadable error body to a bare status failure', async () => {
    const answers = [jsonResponse(500, { detail: [] }), new Response('<html>', { status: 500 })]
    const env = harness([], DIRECT, { fetch: () => Promise.resolve(answers.shift() as Response) })
    const provider = createBflProvider(settings(), env.deps)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(provider.generateImage(generate, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED', message: 'bfl failed to complete the request (HTTP 500)' })
    }
  })

  it('fails without a stored key and honors cancellation', async () => {
    const env = harness([], DIRECT)
    env.key = undefined
    await expect(createBflProvider(settings(), env.deps).generateImage(generate, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED' })
    const controller = new AbortController()
    const hanging = harness([], DIRECT, {
      fetch: hangUntilAborted,
    })
    const pending = createBflProvider(settings(), hanging.deps).generateImage(generate, controller.signal).catch((error: unknown) => error)
    await vi.waitFor(() => { expect(hanging.calls).toHaveLength(1) })
    controller.abort(new Error('user cancelled'))
    expect(await pending).toMatchObject({ message: 'user cancelled' })
  })
})

describe('fal route', () => {
  it('replays the queue: submit, status, result, download, with the Key authorization', async () => {
    const { provider, env } = mount('bfl-fal.json', { route: 'fal' }, FAL)
    const result = await provider.generateImage(generate, NEVER)
    expect(result.outputs).toHaveLength(1)
    expect(env.calls.map(call => call.headers.authorization)).toEqual([`Key ${TEST_KEY}`, `Key ${TEST_KEY}`, `Key ${TEST_KEY}`, `Key ${TEST_KEY}`, undefined])
    expect(env.lookups).toEqual(['FAL_KEY'])
    env.done()
  })

  it('sends edit images as data URIs', async () => {
    const dataUri = `data:image/png;base64,${b64}`
    const env = harness([
      { request: { method: 'POST', path: '/fal-ai/flux-pro/v1/fill', json: { image_url: dataUri, mask_url: dataUri } }, response: { status: 200, json: { status_url: `${FAL}/s`, response_url: `${FAL}/r` } } },
      { request: { method: 'GET', path: `${FAL}/s` }, response: { status: 200, json: { status: 'COMPLETED' } } },
      { request: { method: 'GET', path: `${FAL}/r` }, response: { status: 200, json: { images: [{ url: 'https://v3.fal.media/f.png' }] } } },
      { request: { method: 'GET', path: 'https://v3.fal.media/f.png' }, response: { status: 200, bodyBase64: b64 } },
    ], FAL)
    await createBflProvider(settings({ route: 'fal' }), env.deps).editImage({ ...edit, model: 'flux-pro-1.0-fill', mask: png }, NEVER)
    env.done()
  })

  it('uses the Kontext path for a plain edit', async () => {
    const env = harness([
      { request: { method: 'POST', path: '/fal-ai/flux-pro/kontext', json: { image_url: `data:image/png;base64,${b64}` } }, response: { status: 200, json: { status_url: `${FAL}/s`, response_url: `${FAL}/r` } } },
      { request: { method: 'GET', path: `${FAL}/s` }, response: { status: 200, json: { status: 'COMPLETED' } } },
      { request: { method: 'GET', path: `${FAL}/r` }, response: { status: 200, json: { images: [{ url: 'https://v3.fal.media/k.png' }] } } },
      { request: { method: 'GET', path: 'https://v3.fal.media/k.png' }, response: { status: 200, bodyBase64: b64 } },
    ], FAL)
    await createBflProvider(settings({ route: 'fal' }), env.deps).editImage(edit, NEVER)
    env.done()
  })

  it('maps a content policy violation on the result to MEDIA_PROVIDER_REFUSED', async () => {
    const { provider, env } = mount('bfl-fal-policy.json', { route: 'fal' }, FAL)
    await expect(provider.generateImage(generate, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
    env.done()
  })

  it('fails when the finished result has no images or points outside the endpoint', async () => {
    const empty = harness([
      { request: { method: 'POST', path: '/fal-ai/flux-pro/v1.1' }, response: { status: 200, json: { status_url: `${FAL}/s`, response_url: `${FAL}/r` } } },
      { request: { method: 'GET', path: `${FAL}/s` }, response: { status: 200, json: { status: 'COMPLETED' } } },
      { request: { method: 'GET', path: `${FAL}/r` }, response: { status: 200, json: { images: [] } } },
    ], FAL)
    await expect(createBflProvider(settings({ route: 'fal' }), empty.deps).generateImage(generate, NEVER)).rejects.toMatchObject({ message: 'bfl finished the job without an image.' })
    const elsewhere = harness([
      { request: { method: 'POST', path: '/fal-ai/flux-pro/v1.1' }, response: { status: 200, json: { status_url: `${FAL}/s`, response_url: 'https://evil.example.test/r' } } },
    ], FAL)
    await expect(createBflProvider(settings({ route: 'fal' }), elsewhere.deps).generateImage(generate, NEVER)).rejects.toMatchObject({ message: 'bfl returned a status URL outside the configured endpoint.' })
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
    expect(() => { apply(ctx, settings({ apiKeyRef: '1bad' })) }).toThrow('`apiKeyRef` must name a credential')
    expect(registered).toEqual([])
    ctx.plugin({ apply, name }, settings({ route: 'fal' }))
    await vi.waitFor(() => { expect(registered).toEqual(['bfl']) })
  })
})
