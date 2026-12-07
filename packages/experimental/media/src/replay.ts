/**
 * Test-only replay provider: deterministic images and speech, no network and no model. Load it only in tests and
 * keyless snapshot sessions; it is not a vendor adapter.
 * @module @moonweaveai/cantilune-experimental-media/replay
 */

import { createHash } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { MediaError } from './errors.ts'
import type {
  MediaModel, MediaProvider, MediaProviderMethods, ProviderGenerateRequest, ProviderImageOutput, ProviderImages, ProviderEditRequest,
  ProviderSpeech, ProviderSpeechRequest, ProviderUpscaleRequest,
} from './types.ts'

/** Cordis plugin name. */
export const name = 'media-replay'

/** Services the plugin needs before it starts. */
export const inject = ['media']

/** Settings of the replay provider. */
export interface Config {
  /** Provider id that the `media` config selects. */
  id: string
  /** A prompt or text containing any of these case-insensitive fragments makes the provider refuse. */
  refusePrompts: string[]
  /** Return a deterministic C2PA manifest store with every output. */
  c2pa: boolean
}

/** Config as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config schema. Defaults: id `replay`, no refusals, no C2PA. */
export const Config: z<ConfigInput, Config> = z.object({
  id: z.string().default('replay'),
  refusePrompts: z.array(z.string()).default([]),
  c2pa: z.boolean().default(false),
})

/** Per-image price of the replay image model, in micros. */
export const REPLAY_IMAGE_MICROS = 40_000

/** Per-image price of the replay upscale operation, in micros. */
export const REPLAY_UPSCALE_MICROS = 20_000

/** Per-1000-character price of the replay speech model, in micros. */
export const REPLAY_SPEECH_MICROS = 15_000

/** Models of the replay provider. */
export const REPLAY_MODELS: readonly MediaModel[] = [
  {
    id: 'replay-image-1',
    operations: ['generateImage', 'editImage', 'upscale'],
    sizes: ['64x64', '128x96'],
    formats: ['image/png'],
    voices: [],
    factors: [2],
    maxReferences: 2,
    prices: {
      generateImage: { unit: 'image', micros: REPLAY_IMAGE_MICROS },
      editImage: { unit: 'image', micros: REPLAY_IMAGE_MICROS },
      upscale: { unit: 'image', micros: REPLAY_UPSCALE_MICROS },
    },
    moderation: 'refuses',
  },
  {
    id: 'replay-speech-1',
    operations: ['synthesizeSpeech'],
    sizes: [],
    formats: ['wav'],
    voices: ['alloy', 'echo'],
    factors: [],
    maxReferences: 0,
    prices: { synthesizeSpeech: { unit: 'thousandCharacters', micros: REPLAY_SPEECH_MICROS } },
    moderation: 'refuses',
  },
]

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}

/**
 * Encode a solid-color PNG.
 * @param width - pixel width, at least 1.
 * @param height - pixel height, at least 1.
 * @param rgb - red, green, and blue bytes.
 * @returns PNG bytes that an image decoder accepts.
 */
export function solidPng(width: number, height: number, rgb: readonly [number, number, number]): Uint8Array {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x += 1) row.set(rgb, 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * Encode silent 8 kHz mono 16-bit PCM audio as WAV.
 * @param samples - number of samples.
 * @returns WAV bytes.
 */
export function silentWav(samples: number): Uint8Array {
  const data = samples * 2
  const out = Buffer.alloc(44 + data)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(36 + data, 4)
  out.write('WAVEfmt ', 8, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(8000, 24)
  out.writeUInt32LE(16000, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(data, 40)
  return out
}

function digest(parts: readonly (string | number)[]): Buffer {
  return createHash('sha256').update(parts.join('\u0000')).digest()
}

function manifestFor(seed: Buffer): Uint8Array {
  return Buffer.from(`replay-c2pa:${seed.toString('hex').slice(0, 16)}`, 'ascii')
}

function dimensions(size: string): [number, number] {
  const [width, height] = size.split('x').map(Number)
  return [width as number, height as number]
}

/**
 * Build the replay provider.
 * @param options - provider id, refusal fragments, and whether outputs carry a C2PA manifest.
 * @returns a provider whose outputs depend only on its request.
 */
export function createReplayProvider(options: Config): MediaProvider & MediaProviderMethods {
  const refuses = (text: string): void => {
    const lower = text.toLocaleLowerCase()
    if (options.refusePrompts.some(fragment => lower.includes(fragment.toLocaleLowerCase()))) {
      throw new MediaError('MEDIA_PROVIDER_REFUSED', 'The replay provider refused this prompt.', 'provider')
    }
  }
  const image = (seed: Buffer, width: number, height: number): ProviderImageOutput => ({
    bytes: solidPng(width, height, [seed[0] as number, seed[1] as number, seed[2] as number]),
    mediaType: 'image/png',
    ...options.c2pa ? { c2pa: manifestFor(seed) } : {},
  })
  return {
    id: options.id,
    models: REPLAY_MODELS,
    generateImage(request: ProviderGenerateRequest): Promise<ProviderImages> {
      return settle(() => {
        refuses(request.prompt)
        const [width, height] = dimensions(request.size)
        return {
          outputs: Array.from({ length: request.count }, (_unused, index) => image(
            digest([request.prompt, request.size, request.style ?? '', index]), width, height,
          )),
        }
      })
    },
    editImage(request: ProviderEditRequest): Promise<ProviderImages> {
      return settle(() => {
        refuses(request.prompt)
        const seed = digest([request.prompt, request.image.bytes.byteLength, request.mask === undefined ? 'nomask' : 'mask'])
        return { outputs: [image(seed, 64, 64)] }
      })
    },
    upscale(request: ProviderUpscaleRequest): Promise<ProviderImages> {
      return settle(() => {
        const seed = digest(['upscale', request.factor, request.image.bytes.byteLength])
        return { outputs: [image(seed, 64 * request.factor, 64 * request.factor)] }
      })
    },
    synthesizeSpeech(request: ProviderSpeechRequest): Promise<ProviderSpeech> {
      return settle(() => {
        refuses(request.text)
        const seed = digest([request.text, request.voice])
        return {
          bytes: silentWav(Math.min(8000, request.text.length * 80)),
          mediaType: 'audio/wav',
          ...options.c2pa ? { c2pa: manifestFor(seed) } : {},
        }
      })
    },
  }
}

/**
 * Run a synchronous provider body so its throw becomes a rejection.
 * @param run - body that returns the value or throws.
 * @returns a promise of the body's value.
 */
function settle<T>(run: () => T): Promise<T> {
  return new Promise((resolve) => { resolve(run()) })
}

/**
 * Register the replay provider with `ctx.media`.
 * @param ctx - host context with the media service.
 * @param config - validated settings.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => ctx.media.registerProvider(createReplayProvider(config)), 'media-replay.provider')
}
