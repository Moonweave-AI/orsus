/**
 * OpenAI provider for `ctx.media`: `gpt-image-1` image generation and editing and `gpt-4o-mini-tts` speech.
 * @module @moonweaveai/dsh-experimental-media-cloud/openai
 */

import type { Context } from '@moonweaveai/cordis'
import type { ImageMediaType } from '@moonweaveai/dsh-attachment'
import {
  MediaError, type ProviderEditRequest, type ProviderGenerateRequest,
  type ProviderImageInput, type ProviderImages, type ProviderSpeech, type ProviderSpeechRequest,
} from '@moonweaveai/dsh-experimental-media'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import {
  rejectUnknownKeys, selectModels, transportFields, validateHosted, type CatalogModel, type ImageSpeechProvider, type TransportConfig,
} from './config.ts'
import {
  CloudClient, batches, contextDeps, decodeBase64, parseBody, parseErrorBody, sniffImageType, type CloudDeps, type FailureDetail,
} from './http.ts'

/** Cordis plugin name. */
export const name = 'media-cloud-openai'

/** Services the plugin needs before it starts. */
export const inject = ['media', 'credentials']

/** Image model id. */
export const OPENAI_IMAGE_MODEL = 'gpt-image-1'

/** Speech model id. */
export const OPENAI_SPEECH_MODEL = 'gpt-4o-mini-tts'

/** Most images one `images` request returns. */
export const OPENAI_MAX_IMAGES_PER_REQUEST = 10

/** Default price of one `gpt-image-1` image at medium quality, in micros. An estimate; override with `priceMicros`. */
export const OPENAI_IMAGE_MICROS = 40_000

/** Default price of 1000 characters of `gpt-4o-mini-tts` speech, in micros. An estimate; override with `priceMicros`. */
export const OPENAI_SPEECH_MICROS = 15_000

/** Speech formats and the media type of each. */
export const OPENAI_SPEECH_TYPES: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac',
}

/** Models this adapter can offer. */
export const OPENAI_CATALOG: readonly CatalogModel[] = [
  {
    id: OPENAI_IMAGE_MODEL,
    operations: ['generateImage', 'editImage'],
    sizes: ['1024x1024', '1536x1024', '1024x1536'],
    formats: ['image/png', 'image/jpeg', 'image/webp'],
    voices: [],
    factors: [],
    maxReferences: 4,
    prices: { generateImage: { unit: 'image', micros: OPENAI_IMAGE_MICROS }, editImage: { unit: 'image', micros: OPENAI_IMAGE_MICROS } },
    moderation: 'refuses',
  },
  {
    id: OPENAI_SPEECH_MODEL,
    operations: ['synthesizeSpeech'],
    sizes: [],
    formats: Object.keys(OPENAI_SPEECH_TYPES),
    voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'],
    factors: [],
    maxReferences: 0,
    prices: { synthesizeSpeech: { unit: 'thousandCharacters', micros: OPENAI_SPEECH_MICROS } },
    moderation: 'none',
  },
]

/** Image quality tiers `gpt-image-1` accepts; the tier sets the real price. */
export type ImageQuality = 'low' | 'medium' | 'high'

/** Deployment settings of the OpenAI provider. */
export interface Config extends TransportConfig {
  /** Provider id that the `media` config selects. */
  id: string
  /** Credential reference holding the API key; the key itself lives in the credential store. */
  apiKeyRef: string
  /** API endpoint up to and including the version, without a trailing path. */
  baseUrl: string
  /** Model ids offered; at least one of the catalog. */
  models: string[]
  /** Price override in micros per model id: per image, or per 1000 characters for speech. */
  priceMicros: Record<string, number>
  /** Quality tier of generated and edited images. */
  imageQuality: ImageQuality
}

/** Config as written in cordis.yml. Absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config schema. Defaults: id `openai`, key `OPENAI_API_KEY`, `https://api.openai.com/v1`, both models, medium quality. */
export const Config: z<ConfigInput, Config> = z.object({
  id: z.string().default('openai'),
  apiKeyRef: z.string().role('credential-ref').default('OPENAI_API_KEY'),
  baseUrl: z.string().default('https://api.openai.com/v1'),
  models: z.array(z.string()).default(OPENAI_CATALOG.map(model => model.id)),
  priceMicros: z.dict(z.number()).default({}),
  imageQuality: z.union([z.const('low'), z.const('medium'), z.const('high')]).default('medium'),
  ...transportFields,
})

/**
 * Refuse settings the schema cannot check.
 * @param config - schema output.
 * @throws Error naming the offending setting.
 */
export function validateConfig(config: Config): void {
  rejectUnknownKeys('media-cloud/openai', config, ['id', 'apiKeyRef', 'baseUrl', 'models', 'priceMicros', 'imageQuality'])
  validateHosted('media-cloud/openai', config, OPENAI_CATALOG)
}

const errorSchema = zod.object({
  error: zod.object({ message: zod.string().optional(), code: zod.string().nullish() }).optional(),
})

const imagesSchema = zod.object({ data: zod.array(zod.object({ b64_json: zod.string() })) })

const REFUSAL_CODES: readonly string[] = ['moderation_blocked', 'content_policy_violation']

function readError(body: Uint8Array): FailureDetail {
  const error = parseErrorBody(errorSchema, body)?.error
  return { message: error?.message, refused: error?.code != null && REFUSAL_CODES.includes(error.code) }
}

function extension(mediaType: ImageMediaType): string {
  return mediaType.slice('image/'.length)
}

function blobOf(input: ProviderImageInput): Blob {
  return new Blob([Uint8Array.from(input.bytes)], { type: input.mediaType })
}

function appendImages(form: FormData, images: readonly ProviderImageInput[]): void {
  for (const [index, image] of images.entries()) form.append('image[]', blobOf(image), `image-${index}.${extension(image.mediaType)}`)
}

/**
 * Build the OpenAI provider.
 * @param config - validated settings.
 * @param deps - `fetch`, `sleep` and credential lookup.
 * @returns a provider whose calls read the API key from the credential store each time.
 */
export function createOpenAiProvider(config: Config, deps: CloudDeps): ImageSpeechProvider {
  const client = new CloudClient(config.id, config.apiKeyRef, config, deps, readError)
  const base = config.baseUrl.replace(/\/+$/u, '')
  const quality = config.imageQuality

  const toImages = (body: Uint8Array): ProviderImages => ({
    outputs: parseBody(config.id, imagesSchema, body).data.map((entry) => {
      const bytes = decodeBase64(config.id, entry.b64_json)
      return { bytes, mediaType: sniffImageType(config.id, bytes) }
    }),
  })

  const post = (key: string, path: string, body: string | FormData, signal: AbortSignal): Promise<Uint8Array> => client.fetchOk(
    key,
    `${base}${path}`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, ...typeof body === 'string' ? { 'content-type': 'application/json' } : {} },
      body,
    },
    signal,
  )

  return {
    id: config.id,
    models: selectModels(OPENAI_CATALOG, config.models, config.priceMicros),
    async generateImage(request: ProviderGenerateRequest, signal: AbortSignal): Promise<ProviderImages> {
      const key = await client.key()
      const prompt = request.style === undefined ? request.prompt : `${request.prompt}\n\nStyle: ${request.style}`
      const outputs = []
      for (const n of batches(request.count, OPENAI_MAX_IMAGES_PER_REQUEST)) {
        const fields = { model: request.model, prompt, n, size: request.size, quality, output_format: extension(request.format) }
        if (request.references.length === 0) {
          outputs.push(...toImages(await post(key, '/images/generations', JSON.stringify(fields), signal)).outputs)
          continue
        }
        const form = new FormData()
        for (const [field, value] of Object.entries(fields)) form.append(field, String(value))
        appendImages(form, request.references)
        outputs.push(...toImages(await post(key, '/images/edits', form, signal)).outputs)
      }
      return { outputs }
    },
    async editImage(request: ProviderEditRequest, signal: AbortSignal): Promise<ProviderImages> {
      const key = await client.key()
      const form = new FormData()
      form.append('model', request.model)
      form.append('prompt', request.prompt)
      form.append('quality', quality)
      form.append('output_format', extension(request.format))
      appendImages(form, [request.image, ...request.references])
      if (request.mask !== undefined) form.append('mask', blobOf(request.mask), `mask.${extension(request.mask.mediaType)}`)
      return toImages(await post(key, '/images/edits', form, signal))
    },
    async synthesizeSpeech(request: ProviderSpeechRequest, signal: AbortSignal): Promise<ProviderSpeech> {
      const key = await client.key()
      const body = JSON.stringify({ model: request.model, input: request.text, voice: request.voice, response_format: request.format })
      const bytes = await post(key, '/audio/speech', body, signal)
      if (bytes.byteLength === 0) throw new MediaError('MEDIA_PROVIDER_FAILED', `${config.id} returned no audio.`)
      // `resolve()` limits the format to the declared speech formats, each of which has a media type.
      return { bytes, mediaType: OPENAI_SPEECH_TYPES[request.format] as string }
    },
  }
}

/**
 * Register the OpenAI provider with `ctx.media`.
 * @param ctx - host context with `media` and `credentials`.
 * @param config - validated settings.
 * @throws Error when a setting is unusable, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  validateConfig(config)
  const provider = createOpenAiProvider(config, contextDeps(ctx))
  ctx.effect(() => ctx.media.registerProvider(provider), 'media-cloud-openai.provider')
}
