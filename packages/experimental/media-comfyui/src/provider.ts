/**
 * The ComfyUI media provider: models derived from workflow templates, served by a ComfyUI server in an environment.
 * @module @moonweaveai/cantilune-experimental-media-comfyui/provider
 */

import {
  MediaError,
  type MediaModel, type MediaProvider, type MediaProviderMethods, type ProviderEditRequest, type ProviderGenerateRequest,
  type ProviderImageInput, type ProviderImages,
} from '@moonweaveai/cantilune-experimental-media'
import type { ChannelOpener } from './channel.ts'
import { ComfyClient, type ComfyClientOptions, type ComfyUpload } from './client.ts'
import { groupByModel, instantiate, type ComfyTemplate, type ModelTemplates, type TemplateValues } from './template.ts'

/** Provider fields that a job needs from the deployment settings. */
export interface ProviderOptions {
  /** Provider id that the `media` config selects. */
  readonly id: string
  /** Validated templates; each model id becomes one media model. */
  readonly templates: readonly ComfyTemplate[]
  /** Price of one generated image in micros. */
  readonly imageMicros: number
  /** Largest input image uploaded, in bytes. */
  readonly maxUploadBytes: number
  /** Opens the channel to the server for one job. */
  readonly openChannel: ChannelOpener
  /** Client timing and reporting; the transport comes from the channel. */
  readonly client: Omit<ComfyClientOptions, 'transport'>
  /** Mints one sampler seed per job. */
  readonly seed: () => number
}

/** The provider plus the call that ends its jobs. */
export interface ComfyProvider {
  readonly provider: MediaProvider & Pick<MediaProviderMethods, 'generateImage' | 'editImage'>
  /**
   * Abort active jobs and wait for cancellation requests and channel release. Later calls fail.
   * @returns resolution once all job channels have closed.
   */
  close(): Promise<void>
}

const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }

function modelOf(id: string, group: ModelTemplates, imageMicros: number): MediaModel {
  const operations: MediaModel['operations'][number][] = []
  if (group['text-to-image'] !== undefined) operations.push('generateImage')
  if (group['image-to-image'] !== undefined || group.inpainting !== undefined) operations.push('editImage')
  const price = { unit: 'image', micros: imageMicros } as const
  return {
    id,
    operations,
    sizes: group['text-to-image']?.sizes ?? [],
    formats: ['image/png'],
    voices: [],
    factors: [],
    maxReferences: 0,
    prices: {
      ...operations.includes('generateImage') ? { generateImage: price } : {},
      ...operations.includes('editImage') ? { editImage: price } : {},
    },
    moderation: 'none',
  }
}

/**
 * Build the provider over validated templates.
 * @param options - templates, prices, limits, and the channel opener.
 * @returns the provider to register and the call that ends its jobs.
 */
export function createComfyProvider(options: ProviderOptions): ComfyProvider {
  const groups = groupByModel(options.templates)
  const models = [...groups].map(([id, group]) => modelOf(id, group, options.imageMicros))
  const shutdown = new AbortController()
  const active = new Set<Promise<unknown>>()

  const job = async <T>(signal: AbortSignal, run: (client: ComfyClient, guard: AbortSignal) => Promise<T>): Promise<T> => {
    const guard = AbortSignal.any([signal, shutdown.signal])
    guard.throwIfAborted()
    const task = (async () => {
      const channel = await options.openChannel(guard)
      try {
        return await run(new ComfyClient({ ...options.client, transport: channel.transport }), guard)
      } finally {
        await channel.close()
      }
    })()
    active.add(task)
    try {
      return await task
    } finally {
      active.delete(task)
    }
  }

  const upload = (client: ComfyClient, input: ProviderImageInput, role: string, guard: AbortSignal): Promise<string> => {
    if (input.bytes.byteLength > options.maxUploadBytes) {
      throw new MediaError('MEDIA_INVALID_REQUEST', `The ${role} image is larger than the ${options.maxUploadBytes}-byte upload limit.`)
    }
    const file: ComfyUpload = { name: `${options.client.newId()}-${role}.${IMAGE_EXTENSIONS[input.mediaType]}`, bytes: input.bytes, mediaType: input.mediaType }
    return client.upload(file, guard)
  }

  const run = async (
    client: ComfyClient, template: ComfyTemplate, values: TemplateValues, maxImages: number, format: string, guard: AbortSignal,
  ): Promise<ProviderImages> => {
    const images = await client.execute(instantiate(template, { ...values, seed: options.seed() }), template.output, maxImages, guard)
    if (images.some(image => image.mediaType !== format)) {
      throw new MediaError('MEDIA_PROVIDER_FAILED', `ComfyUI returned an image type other than the requested ${format}.`)
    }
    return { outputs: images }
  }

  const provider: ComfyProvider['provider'] = {
    id: options.id,
    models,
    generateImage: (request: ProviderGenerateRequest, signal) => job(signal, (client, guard) => {
      // The media service only routes generateImage to a model that has a text-to-image template.
      const template = (groups.get(request.model) as ModelTemplates)['text-to-image'] as ComfyTemplate
      const [width, height] = request.size.split('x').map(Number) as [number, number]
      const prompt = request.style === undefined ? request.prompt : `${request.prompt}, ${request.style}`
      return run(client, template, { prompt, width, height, count: request.count }, request.count, request.format, guard)
    }),
    editImage: (request: ProviderEditRequest, signal) => job(signal, async (client, guard) => {
      const group = groups.get(request.model) as ModelTemplates
      const template = request.mask === undefined ? group['image-to-image'] : group.inpainting
      if (template === undefined) {
        throw new MediaError(
          'MEDIA_UNSUPPORTED',
          request.mask === undefined
            ? `Model "${request.model}" edits only with a mask. Pass a mask or choose another model.`
            : `Model "${request.model}" has no inpainting template, so it cannot use a mask.`,
        )
      }
      const image = await upload(client, request.image, 'image', guard)
      const mask = request.mask === undefined ? undefined : await upload(client, request.mask, 'mask', guard)
      return await run(client, template, { prompt: request.prompt, image, ...mask === undefined ? {} : { mask } }, 1, request.format, guard)
    }),
  }

  return {
    provider,
    close: async () => {
      shutdown.abort(new MediaError('MEDIA_PROVIDER_FAILED', 'The ComfyUI provider is shutting down.'))
      await Promise.allSettled([...active])
    },
  }
}
