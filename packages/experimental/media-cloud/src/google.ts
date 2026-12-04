/**
 * Google provider for `ctx.media`: Imagen and Gemini image models and Gemini speech, through the Gemini API.
 * @module @moonweaveai/dsh-experimental-media-cloud/google
 */

import type { Context } from '@moonweaveai/cordis'
import { z as zod } from 'zod'
import z from '@moonweaveai/schemastery'
import {
  MediaError, type ProviderEditRequest, type ProviderGenerateRequest,
  type ProviderImageInput, type ProviderImageOutput, type ProviderImages, type ProviderSpeech, type ProviderSpeechRequest,
} from '@moonweaveai/dsh-experimental-media'
import {
  CloudClient, batches, contextDeps, decodeBase64, parseBody, parseErrorBody, providerRefusal, sniffImageType,
  type CloudDeps, type FailureDetail,
} from './http.ts'
import {
  rejectUnknownKeys, selectModels, transportFields, validateHosted, type CatalogModel, type ImageSpeechProvider, type TransportConfig,
} from './config.ts'

/** Cordis plugin name. */
export const name = 'media-cloud-google'

/** Services the plugin needs before it starts. */
export const inject = ['media', 'credentials']

/** Imagen text-to-image model id. */
export const GOOGLE_IMAGEN_MODEL = 'imagen-4.0-generate-001'

/** Gemini image generation and editing model id. */
export const GOOGLE_GEMINI_IMAGE_MODEL = 'gemini-2.5-flash-image'

/** Gemini speech model id. */
export const GOOGLE_GEMINI_SPEECH_MODEL = 'gemini-2.5-flash-preview-tts'

/** Most images one Imagen request returns. */
export const GOOGLE_MAX_IMAGES_PER_REQUEST = 4

/** Default price of one generated image in micros. An estimate; override with `priceMicros`. */
export const GOOGLE_IMAGE_MICROS = 40_000

/** Default price of 1000 characters of Gemini speech in micros. An estimate; override with `priceMicros`. */
export const GOOGLE_SPEECH_MICROS = 15_000

/** Declared sizes and the aspect ratio each asks the API for. The API chooses the pixel size. */
export const GOOGLE_ASPECT_RATIOS: Readonly<Record<string, string>> = {
  '1024x1024': '1:1', '1408x768': '16:9', '768x1408': '9:16', '1280x896': '4:3', '896x1280': '3:4',
}

/** Gemini speech sample rate when the answer names none, in hertz. */
export const GOOGLE_DEFAULT_SAMPLE_RATE = 24_000

/** Models this adapter can offer. */
export const GOOGLE_CATALOG: readonly CatalogModel[] = [
  {
    id: GOOGLE_IMAGEN_MODEL,
    operations: ['generateImage'],
    sizes: Object.keys(GOOGLE_ASPECT_RATIOS),
    formats: ['image/png', 'image/jpeg'],
    voices: [],
    factors: [],
    maxReferences: 0,
    prices: { generateImage: { unit: 'image', micros: GOOGLE_IMAGE_MICROS } },
    moderation: 'filters',
  },
  {
    id: GOOGLE_GEMINI_IMAGE_MODEL,
    operations: ['generateImage', 'editImage'],
    sizes: Object.keys(GOOGLE_ASPECT_RATIOS),
    formats: ['image/png'],
    voices: [],
    factors: [],
    maxReferences: 3,
    prices: { generateImage: { unit: 'image', micros: GOOGLE_IMAGE_MICROS }, editImage: { unit: 'image', micros: GOOGLE_IMAGE_MICROS } },
    moderation: 'refuses',
  },
  {
    id: GOOGLE_GEMINI_SPEECH_MODEL,
    operations: ['synthesizeSpeech'],
    sizes: [],
    formats: ['wav'],
    voices: ['Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir', 'Aoede', 'Leda', 'Orus'],
    factors: [],
    maxReferences: 0,
    prices: { synthesizeSpeech: { unit: 'thousandCharacters', micros: GOOGLE_SPEECH_MICROS } },
    moderation: 'refuses',
  },
]

/** Deployment settings of the Google provider. */
export interface Config extends TransportConfig {
  /** Provider id that the `media` config selects. */
  id: string
  /** Credential reference holding the Gemini API key; the key itself lives in the credential store. */
  apiKeyRef: string
  /** Gemini API endpoint up to and including the version. */
  baseUrl: string
  /** Model ids offered; at least one of the catalog. */
  models: string[]
  /** Price override in micros per model id: per image, or per 1000 characters for speech. */
  priceMicros: Record<string, number>
}

/** Config as written in cordis.yml. Absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config schema. Defaults: id `google`, key `GEMINI_API_KEY`, the v1beta endpoint, all three models. */
export const Config: z<ConfigInput, Config> = z.object({
  id: z.string().default('google'),
  apiKeyRef: z.string().role('credential-ref').default('GEMINI_API_KEY'),
  baseUrl: z.string().default('https://generativelanguage.googleapis.com/v1beta'),
  models: z.array(z.string()).default(GOOGLE_CATALOG.map(model => model.id)),
  priceMicros: z.dict(z.number()).default({}),
  ...transportFields,
})

/**
 * Refuse settings the schema cannot check.
 * @param config - schema output.
 * @throws Error naming the offending setting.
 */
export function validateConfig(config: Config): void {
  rejectUnknownKeys('media-cloud/google', config, ['id', 'apiKeyRef', 'baseUrl', 'models', 'priceMicros'])
  validateHosted('media-cloud/google', config, GOOGLE_CATALOG)
}

const errorSchema = zod.object({ error: zod.object({ message: zod.string().optional() }).optional() })

const imagenSchema = zod.object({
  predictions: zod.array(zod.object({ bytesBase64Encoded: zod.string() })).optional(),
})

const inlineData = zod.object({ mimeType: zod.string(), data: zod.string() })

const contentSchema = zod.object({
  promptFeedback: zod.object({ blockReason: zod.string().optional() }).optional(),
  candidates: zod.array(zod.object({
    finishReason: zod.string().optional(),
    content: zod.object({ parts: zod.array(zod.object({ inlineData: inlineData.optional() })).optional() }).optional(),
  })).optional(),
})

const BLOCKED_FINISH = /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/u
const BLOCKED_MESSAGE = /\b(safety|policy|blocked|prohibited)\b/iu

function readError(body: Uint8Array): FailureDetail {
  const message = parseErrorBody(errorSchema, body)?.error?.message
  return { message, refused: message !== undefined && BLOCKED_MESSAGE.test(message) }
}

function inlinePart(input: ProviderImageInput): { inlineData: { mimeType: string; data: string } } {
  return { inlineData: { mimeType: input.mediaType, data: Buffer.from(input.bytes).toString('base64') } }
}

/**
 * Wrap 16-bit little-endian mono PCM in a WAV container.
 * @param pcm - raw samples.
 * @param sampleRate - samples per second.
 * @returns WAV bytes.
 */
export function pcmToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const out = Buffer.alloc(44 + pcm.byteLength)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(36 + pcm.byteLength, 4)
  out.write('WAVEfmt ', 8, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * 2, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(pcm.byteLength, 40)
  out.set(pcm, 44)
  return out
}

/**
 * Build the Google provider.
 * @param config - validated settings.
 * @param deps - `fetch`, `sleep` and credential lookup.
 * @returns a provider whose calls read the API key from the credential store each time.
 */
export function createGoogleProvider(config: Config, deps: CloudDeps): ImageSpeechProvider {
  const client = new CloudClient(config.id, config.apiKeyRef, config, deps, readError)
  const base = config.baseUrl.replace(/\/+$/u, '')

  const post = (key: string, model: string, method: string, body: unknown, signal: AbortSignal): Promise<Uint8Array> => client.fetchOk(
    key,
    `${base}/models/${model}:${method}`,
    { method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) },
    signal,
  )

  /** Run `generateContent` and return its inline parts, or throw a refusal or failure. */
  const content = async (key: string, model: string, body: unknown, signal: AbortSignal): Promise<{ mimeType: string; data: string }[]> => {
    const parsed = parseBody(config.id, contentSchema, await post(key, model, 'generateContent', body, signal))
    const [candidate] = parsed.candidates ?? []
    const blocked = parsed.promptFeedback?.blockReason !== undefined || BLOCKED_FINISH.test(candidate?.finishReason ?? '')
    const parts = (candidate?.content?.parts ?? []).flatMap(part => part.inlineData === undefined ? [] : [part.inlineData])
    if (blocked && parts.length === 0) throw providerRefusal(config.id)
    return parts
  }

  const image = (data: string): ProviderImageOutput => {
    const bytes = decodeBase64(config.id, data)
    return { bytes, mediaType: sniffImageType(config.id, bytes) }
  }

  const geminiImage = async (
    key: string, model: string, prompt: string, inputs: readonly ProviderImageInput[], size: string | undefined, signal: AbortSignal,
  ): Promise<ProviderImageOutput> => {
    const generationConfig = {
      responseModalities: ['IMAGE'],
      ...size === undefined ? {} : { imageConfig: { aspectRatio: GOOGLE_ASPECT_RATIOS[size] as string } },
    }
    const contents = [{ parts: [{ text: prompt }, ...inputs.map(inlinePart)] }]
    const parts = await content(key, model, { contents, generationConfig }, signal)
    const [first] = parts
    if (first === undefined) throw new MediaError('MEDIA_PROVIDER_FAILED', `${config.id} returned no image.`)
    return image(first.data)
  }

  return {
    id: config.id,
    models: selectModels(GOOGLE_CATALOG, config.models, config.priceMicros),
    async generateImage(request: ProviderGenerateRequest, signal: AbortSignal): Promise<ProviderImages> {
      const key = await client.key()
      const prompt = request.style === undefined ? request.prompt : `${request.prompt}\n\nStyle: ${request.style}`
      if (request.model === GOOGLE_GEMINI_IMAGE_MODEL) {
        const outputs: ProviderImageOutput[] = []
        for (let index = 0; index < request.count; index += 1) {
          outputs.push(await geminiImage(key, request.model, prompt, request.references, request.size, signal))
        }
        return { outputs }
      }
      const outputs: ProviderImageOutput[] = []
      for (const sampleCount of batches(request.count, GOOGLE_MAX_IMAGES_PER_REQUEST)) {
        const aspectRatio = GOOGLE_ASPECT_RATIOS[request.size] as string
        const body = { instances: [{ prompt }], parameters: { sampleCount, aspectRatio, outputOptions: { mimeType: request.format } } }
        const parsed = parseBody(config.id, imagenSchema, await post(key, request.model, 'predict', body, signal))
        outputs.push(...(parsed.predictions ?? []).map(prediction => image(prediction.bytesBase64Encoded)))
      }
      return { outputs }
    },
    async editImage(request: ProviderEditRequest, signal: AbortSignal): Promise<ProviderImages> {
      if (request.mask !== undefined) {
        throw new MediaError('MEDIA_UNSUPPORTED', `${config.id} editing does not accept a mask. Describe the region in the prompt instead.`)
      }
      const key = await client.key()
      return { outputs: [await geminiImage(key, request.model, request.prompt, [request.image, ...request.references], undefined, signal)] }
    },
    async synthesizeSpeech(request: ProviderSpeechRequest, signal: AbortSignal): Promise<ProviderSpeech> {
      const key = await client.key()
      const parts = await content(key, request.model, {
        contents: [{ parts: [{ text: request.text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: request.voice } } },
        },
      }, signal)
      const [first] = parts
      if (first === undefined) throw new MediaError('MEDIA_PROVIDER_FAILED', `${config.id} returned no audio.`)
      const rate = /rate=(\d+)/u.exec(first.mimeType)?.[1]
      return {
        bytes: pcmToWav(decodeBase64(config.id, first.data), rate === undefined ? GOOGLE_DEFAULT_SAMPLE_RATE : Number(rate)),
        mediaType: 'audio/wav',
      }
    },
  }
}

/**
 * Register the Google provider with `ctx.media`.
 * @param ctx - host context with `media` and `credentials`.
 * @param config - validated settings.
 * @throws Error when a setting is unusable, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  validateConfig(config)
  const provider = createGoogleProvider(config, contextDeps(ctx))
  ctx.effect(() => ctx.media.registerProvider(provider), 'media-cloud-google.provider')
}
