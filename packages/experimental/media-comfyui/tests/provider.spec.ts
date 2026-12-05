import { beforeAll, describe, expect, it, vi } from 'vitest'
import { MediaError, validateProvider, type ProviderEditRequest, type ProviderGenerateRequest, type ProviderImageInput } from '@moonweaveai/dsh-experimental-media'
import type { ChannelOpener, ComfyChannel } from '../src/channel.ts'
import { createComfyProvider, type ComfyProvider, type ProviderOptions } from '../src/provider.ts'
import { BUNDLED_TEMPLATE_DIRECTORY, loadTemplates, parseTemplate, type ComfyTemplate } from '../src/template.ts'
import type { ComfyTransport } from '../src/transport.ts'
import { bodyJson, recorded, replay, type Exchange, type Replay } from './support/replay.ts'

const ID = '5a1d7a4e-9c0b-4b1f-8f43-0c2f1e6a7b11'
const PNG: ProviderImageInput = { bytes: Buffer.from('PIXELS'), mediaType: 'image/png' }

let templates: readonly ComfyTemplate[]
beforeAll(async () => { templates = await loadTemplates(BUNDLED_TEMPLATE_DIRECTORY) })

interface Rig {
  readonly comfy: ComfyProvider
  readonly closed: ReturnType<typeof vi.fn>
  readonly opened: ReturnType<typeof vi.fn>
}

function rig(transport: ComfyTransport, overrides: Partial<ProviderOptions> = {}): Rig {
  const closed = vi.fn()
  const opened = vi.fn()
  let ids = 0
  const openChannel: ChannelOpener = (): Promise<ComfyChannel> => {
    opened()
    return Promise.resolve({ transport, close: () => { closed(); return Promise.resolve() } })
  }
  const comfy = createComfyProvider({
    id: 'comfyui', templates, imageMicros: 25_000, maxUploadBytes: 100, openChannel, seed: () => 42,
    client: { pollIntervalMs: 10, jobTimeoutMs: 1000, now: () => 0, wait: () => Promise.resolve(), newId: () => `id${++ids}`, warn: () => {} },
    ...overrides,
  })
  return { comfy, closed, opened }
}

const generate = (overrides: Partial<ProviderGenerateRequest> = {}): ProviderGenerateRequest => ({
  model: 'sd15', prompt: 'a fox', size: '512x768', count: 2, format: 'image/png', style: undefined, references: [], ...overrides,
})
const edit = (overrides: Partial<ProviderEditRequest> = {}): ProviderEditRequest => ({
  model: 'sd15', prompt: 'a fox', image: PNG, mask: undefined, format: 'image/png', references: [], ...overrides,
})
const signal = (): AbortSignal => new AbortController().signal

function submitted(recording: Replay): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  const request = recording.requests.find(candidate => candidate.path === '/prompt')
  return bodyJson(request).prompt as Record<string, { class_type: string; inputs: Record<string, unknown> }>
}

describe('models', () => {
  it('declares one model with both operations, the template sizes, PNG output, and the configured price', () => {
    const { provider } = rig(replay([]).transport).comfy
    expect(provider.id).toBe('comfyui')
    expect(provider.models).toEqual([{
      id: 'sd15', operations: ['generateImage', 'editImage'], sizes: ['512x512', '512x768', '768x512', '768x768'], formats: ['image/png'],
      voices: [], factors: [], maxReferences: 0, moderation: 'none',
      prices: { generateImage: { unit: 'image', micros: 25_000 }, editImage: { unit: 'image', micros: 25_000 } },
    }])
    expect(() => { validateProvider(provider) }).not.toThrow()
  })

  it('serves only the operations whose templates exist', () => {
    const only = (kind: string): ComfyTemplate[] => templates.filter(template => template.kind === kind)
    const generating = rig(replay([]).transport, { templates: only('text-to-image') }).comfy.provider
    expect(generating.models[0]).toMatchObject({ operations: ['generateImage'], prices: { generateImage: { micros: 25_000 } } })
    expect(generating.models[0]?.prices).not.toHaveProperty('editImage')
    const editing = rig(replay([]).transport, { templates: only('inpainting') }).comfy.provider
    expect(editing.models[0]).toMatchObject({ operations: ['editImage'], sizes: [] })
    expect(() => { validateProvider(generating) }).not.toThrow()
  })
})

describe('generateImage', () => {
  it('fills the text-to-image template and returns the downloaded images', async () => {
    const recording = replay(recorded('text-to-image.json'))
    const { comfy, closed } = rig(recording.transport)
    const result = await comfy.provider.generateImage(generate({ style: 'oil painting' }), signal())
    expect(result.outputs).toHaveLength(2)
    expect(result.outputs.every(output => output.mediaType === 'image/png')).toBe(true)
    const workflow = submitted(recording)
    expect(workflow['6']?.inputs.text).toBe('a fox, oil painting')
    expect(workflow['5']?.inputs).toEqual({ width: 512, height: 768, batch_size: 2 })
    expect(workflow['3']?.inputs.seed).toBe(42)
    expect(closed).toHaveBeenCalledOnce()
    expect(recording.remaining()).toBe(0)
  })

  it('sends the prompt unchanged without a style', async () => {
    const recording = replay(recorded('text-to-image.json'))
    await rig(recording.transport).comfy.provider.generateImage(generate(), signal())
    expect(submitted(recording)['6']?.inputs.text).toBe('a fox')
  })

  it('releases the channel when the job fails', async () => {
    const { comfy, closed } = rig(replay(recorded('rejected-workflow.json')).transport)
    await expect(comfy.provider.generateImage(generate(), signal())).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
    expect(closed).toHaveBeenCalledOnce()
  })

  it('fails when ComfyUI returns an image type other than the requested one', async () => {
    const jpeg: Exchange[] = [
      { request: { method: 'POST', path: '/prompt' }, response: { status: 200, json: { prompt_id: ID } } },
      { request: { method: 'GET', path: `/history/${ID}` }, response: { status: 200, json: { [ID]: { outputs: { 9: { images: [{ filename: 'a.jpg', subfolder: '', type: 'output' }] } } } } } },
      { request: { method: 'GET', path: '/view?filename=a.jpg&subfolder=&type=output' }, response: { status: 200, base64: 'AAAA' } },
    ]
    await expect(rig(replay(jpeg).transport).comfy.provider.generateImage(generate(), signal())).rejects.toThrow('image type other than the requested image/png')
  })
})

describe('editImage', () => {
  it('runs image-to-image without a mask after uploading the image', async () => {
    const recording = replay(recorded('image-to-image.json'))
    const { comfy } = rig(recording.transport)
    const result = await comfy.provider.editImage(edit(), signal())
    expect(result.outputs).toHaveLength(1)
    expect(recording.requests.map(request => request.path)).toEqual(['/upload/image', '/prompt', `/history/${ID}`, '/view?filename=cantilune_00003_.png&subfolder=&type=output'])
    expect(Buffer.from(recording.requests[0]?.body as Uint8Array).toString('latin1')).toContain('filename="id2-image.png"')
    const workflow = submitted(recording)
    expect(workflow['11']?.inputs.image).toBe('input-image.png')
    expect(workflow['3']?.inputs.denoise).toBe(0.6)
  })

  it('runs inpainting with a mask and uploads image then mask', async () => {
    const recording = replay(recorded('inpainting.json'))
    const { comfy } = rig(recording.transport)
    await comfy.provider.editImage(edit({ mask: PNG, image: { bytes: Buffer.from('IMG'), mediaType: 'image/jpeg' } }), signal())
    const bodies = recording.requests.slice(0, 2).map(request => Buffer.from(request.body as Uint8Array).toString('latin1'))
    expect(bodies[0]).toContain('filename="id2-image.jpg"')
    expect(bodies[1]).toContain('filename="id4-mask.png"')
    const workflow = submitted(recording)
    expect(workflow['11']?.inputs.image).toBe('input-image.png')
    expect(workflow['12']?.inputs.image).toBe('masks/input-mask.png')
    expect(workflow['4']?.inputs.ckpt_name).toBe('sd-v1-5-inpainting.ckpt')
  })

  it('refuses an input larger than the upload limit before any request', async () => {
    const recording = replay([])
    const { comfy, closed } = rig(recording.transport)
    await expect(comfy.provider.editImage(edit({ image: { bytes: Buffer.alloc(101), mediaType: 'image/png' } }), signal()))
      .rejects.toMatchObject({ code: 'MEDIA_INVALID_REQUEST', message: 'The image image is larger than the 100-byte upload limit.' })
    expect(recording.requests).toEqual([])
    expect(closed).toHaveBeenCalledOnce()
  })

  it('names the missing template when a model has only one edit kind', async () => {
    const derived = (kind: 'image-to-image' | 'inpainting'): ComfyTemplate[] => [templates.find(template => template.kind === kind) as ComfyTemplate]
    const maskOnly = rig(replay([]).transport, { templates: derived('inpainting') }).comfy.provider
    await expect(maskOnly.editImage(edit(), signal())).rejects.toMatchObject({ code: 'MEDIA_UNSUPPORTED', message: expect.stringContaining('only with a mask') as string })
    const noMask = rig(replay([]).transport, { templates: derived('image-to-image') }).comfy.provider
    await expect(noMask.editImage(edit({ mask: PNG }), signal())).rejects.toMatchObject({ code: 'MEDIA_UNSUPPORTED', message: expect.stringContaining('no inpainting template') as string })
  })

  it('serves two models from templates that share an id per model', () => {
    const second = parseTemplate({
      version: 1, model: 'other', kind: 'image-to-image', output: '1',
      workflow: { 1: { class_type: 'SaveImage', inputs: { text: { $param: 'prompt' }, image: { $param: 'image' } } } },
    }, 'other.json')
    const { provider } = rig(replay([]).transport, { templates: [...templates, second] }).comfy
    expect(provider.models.map(model => model.id)).toEqual(['sd15', 'other'])
  })
})

describe('output count', () => {
  it.each(['generation', 'editing'] as const)('rejects excess %s outputs before the first download', async (operation) => {
    const images = Array.from({ length: 200 }, (_value, index) => ({ filename: `out_${index}.png`, subfolder: '', type: 'output' }))
    const recording = replay([
      ...operation === 'editing' ? recorded('image-to-image.json').slice(0, 1) : [],
      { request: { method: 'POST', path: '/prompt' }, response: { status: 200, json: { prompt_id: ID } } },
      { request: { method: 'GET', path: `/history/${ID}` }, response: { status: 200, json: { [ID]: { outputs: { 9: { images } } } } } },
    ])
    const { provider } = rig(recording.transport).comfy
    const result = operation === 'editing' ? provider.editImage(edit(), signal()) : provider.generateImage(generate({ count: 1 }), signal())
    await expect(result).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED', message: 'ComfyUI returned more images than requested.' })
    expect(recording.requests.some(request => request.path.startsWith('/view?'))).toBe(false)
    expect(recording.remaining()).toBe(0)
  })
})

describe('shutdown and cancellation', () => {
  it('stops a job that is opening its channel and refuses later jobs', async () => {
    const opening = Promise.withResolvers<undefined>()
    const openChannel: ChannelOpener = guard => new Promise<ComfyChannel>((_resolve, reject) => {
      opening.resolve(undefined)
      guard.addEventListener('abort', () => { reject(guard.reason as Error) }, { once: true })
    })
    const { comfy } = rig(replay([]).transport, { openChannel })
    const running = comfy.provider.generateImage(generate(), signal())
    const caught = running.then(() => undefined, (error: unknown) => error)
    await opening.promise
    await comfy.close()
    expect(await caught).toMatchObject({ code: 'MEDIA_PROVIDER_FAILED', message: 'The ComfyUI provider is shutting down.' })
    await expect(comfy.provider.editImage(edit(), signal())).rejects.toBeInstanceOf(MediaError)
  })

  it('cancels the server job when a running job is stopped by shutdown', async () => {
    const waiting = Promise.withResolvers<undefined>()
    const requests: string[] = []
    const transport: ComfyTransport = (request) => {
      requests.push(`${request.method} ${request.path}`)
      if (request.path === '/prompt') return Promise.resolve({ status: 200, body: Buffer.from(JSON.stringify({ prompt_id: ID })) })
      if (request.path === '/queue' && request.method === 'GET') {
        const running = requests.includes('POST /interrupt') ? [] : [[1, ID]]
        return Promise.resolve({ status: 200, body: Buffer.from(JSON.stringify({ queue_running: running, queue_pending: [] })) })
      }
      if (request.path === '/interrupt') return Promise.resolve({ status: 200, body: Buffer.from('{}') })
      return Promise.resolve({ status: 200, body: Buffer.from('{}') })
    }
    const { comfy, closed } = rig(transport, {
      client: {
        pollIntervalMs: 10, jobTimeoutMs: 100_000, now: () => 0, newId: () => 'id', warn: () => {},
        wait: (_ms, guard) => new Promise((_resolve, reject) => { waiting.resolve(undefined); guard.addEventListener('abort', () => { reject(guard.reason as Error) }, { once: true }) }),
      },
    })
    const running = comfy.provider.generateImage(generate(), signal())
    const caught = running.then(() => undefined, (error: unknown) => error)
    await waiting.promise
    await comfy.close()
    expect(await caught).toMatchObject({ message: 'The ComfyUI provider is shutting down.' })
    expect(requests).toContain('POST /interrupt')
    expect(closed).toHaveBeenCalledOnce()
  })

  it('stops immediately when the caller signal is already aborted', async () => {
    const { comfy, opened } = rig(replay([]).transport)
    const aborted = new AbortController()
    aborted.abort(new Error('before'))
    await expect(comfy.provider.generateImage(generate(), aborted.signal)).rejects.toThrow('before')
    expect(opened).not.toHaveBeenCalled()
  })
})
