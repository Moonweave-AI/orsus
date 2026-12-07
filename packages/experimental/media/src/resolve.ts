/**
 * Explicit request resolution: provider and model selection, defaults, validation, and price.
 * @module @moonweaveai/cantilune-experimental-media/resolve
 */

import type { ImageAttachmentRef, ImageMediaType } from '@moonweaveai/cantilune-attachment'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { Config } from './config.ts'
import { MediaError } from './errors.ts'
import type {
  EditImageRequest, GenerateImageRequest, MediaModel, MediaOperation, MediaPrice, MediaProvider,
  SynthesizeSpeechRequest, UpscaleRequest,
} from './types.ts'

const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** A request of any operation, tagged by the operation that serves it. */
export type MediaRequest =
  | { readonly operation: 'generateImage'; readonly request: GenerateImageRequest }
  | { readonly operation: 'editImage'; readonly request: EditImageRequest }
  | { readonly operation: 'upscale'; readonly request: UpscaleRequest }
  | { readonly operation: 'synthesizeSpeech'; readonly request: SynthesizeSpeechRequest }

/** Request fields after defaults and validation, without image bytes. */
export type ResolvedSpec =
  | {
    readonly operation: 'generateImage'
    readonly prompt: string
    readonly size: string
    readonly count: number
    readonly format: ImageMediaType
    readonly style: string | undefined
    readonly references: readonly ImageAttachmentRef[]
  }
  | {
    readonly operation: 'editImage'
    readonly prompt: string
    readonly image: ImageAttachmentRef
    readonly mask: ImageAttachmentRef | undefined
    readonly format: ImageMediaType
    readonly references: readonly ImageAttachmentRef[]
  }
  | {
    readonly operation: 'upscale'
    readonly image: ImageAttachmentRef
    readonly factor: number
    readonly format: ImageMediaType
  }
  | {
    readonly operation: 'synthesizeSpeech'
    readonly text: string
    readonly voice: string
    readonly format: string
  }

/** A request bound to one provider and model, with its estimated price. */
export interface ResolvedMedia {
  readonly provider: MediaProvider
  readonly model: MediaModel
  readonly price: MediaPrice
  /** Units the request will bill if the provider returns everything asked for. */
  readonly units: number
  /** Cost of those units in micros. */
  readonly costMicros: number
  readonly spec: ResolvedSpec
}

/**
 * Pick the provider that the config names.
 * @param providers - registered providers by id.
 * @param config - validated settings.
 * @returns the configured provider.
 * @throws MediaError `MEDIA_PROVIDER_NOT_CONFIGURED` when no registered provider has that id.
 */
export function selectProvider(providers: ReadonlyMap<string, MediaProvider>, config: Pick<Config, 'provider'>): MediaProvider {
  const provider = providers.get(config.provider)
  if (provider !== undefined) return provider
  const registered = [...providers.keys()]
  throw new MediaError(
    'MEDIA_PROVIDER_NOT_CONFIGURED',
    `Media provider "${config.provider}" is not registered. Registered providers: ${registered.length === 0 ? 'none' : registered.join(', ')}.`,
  )
}

/**
 * Pick the model for one operation: the configured one, else the first the provider offers for it.
 * @param provider - selected provider.
 * @param operation - operation to serve.
 * @param config - validated settings.
 * @returns the model.
 * @throws MediaError `MEDIA_PROVIDER_NOT_CONFIGURED` when the configured model is unknown,
 *   `MEDIA_UNSUPPORTED` when none serves the operation.
 */
export function selectModel(provider: MediaProvider, operation: MediaOperation, config: Pick<Config, 'models'>): MediaModel {
  const chosen = config.models[operation]
  if (chosen !== undefined) {
    const model = provider.models.find(candidate => candidate.id === chosen)
    if (model === undefined) {
      throw new MediaError('MEDIA_PROVIDER_NOT_CONFIGURED', `Provider "${provider.id}" offers no model "${chosen}" for ${operation}.`)
    }
    if (!model.operations.includes(operation)) {
      throw new MediaError('MEDIA_UNSUPPORTED', `Model "${chosen}" does not serve ${operation}.`)
    }
    return model
  }
  const model = provider.models.find(candidate => candidate.operations.includes(operation))
  if (model === undefined) throw new MediaError('MEDIA_UNSUPPORTED', `Provider "${provider.id}" does not serve ${operation}.`)
  return model
}

function text(value: string, label: string, config: Pick<Config, 'maxTextChars'>): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new MediaError('MEDIA_INVALID_REQUEST', `${label} must not be empty.`)
  if (trimmed.length > config.maxTextChars) {
    throw new MediaError('MEDIA_INVALID_REQUEST', `${label} is longer than the ${config.maxTextChars}-character limit.`)
  }
  return trimmed
}

function oneOf(value: string | undefined, allowed: readonly string[], label: string): string {
  if (value === undefined) {
    // registration guarantees a model that serves an operation lists at least one value for each field it uses.
    return allowed[0] as string
  }
  if (!allowed.includes(value)) {
    throw new MediaError('MEDIA_UNSUPPORTED', `${label} "${value}" is not supported. Choose one of: ${allowed.join(', ')}.`)
  }
  return value
}

function imageFormat(value: ImageMediaType | undefined, model: MediaModel): ImageMediaType {
  const format = oneOf(value, model.formats, 'Format')
  // registration guarantees image models list image media types only.
  return format as ImageMediaType
}

function references(list: readonly ImageAttachmentRef[] | undefined, model: MediaModel): readonly ImageAttachmentRef[] {
  const refs = list ?? []
  if (refs.length > model.maxReferences) {
    throw new MediaError('MEDIA_UNSUPPORTED', `Model "${model.id}" accepts at most ${model.maxReferences} reference images.`)
  }
  return refs
}

function priced(model: MediaModel, operation: MediaOperation): MediaPrice {
  // registration guarantees a price for every operation the model lists.
  return model.prices[operation] as MediaPrice
}

/**
 * Validate a request against its model and fill every default.
 * @param model - selected model.
 * @param input - request tagged by operation.
 * @param config - validated settings.
 * @returns resolved fields and the units the request bills.
 * @throws MediaError `MEDIA_INVALID_REQUEST` or `MEDIA_UNSUPPORTED` for a value the model or settings do not allow.
 */
export function resolveSpec(
  model: MediaModel,
  input: MediaRequest,
  config: Pick<Config, 'maxCount' | 'maxTextChars'>,
): { readonly spec: ResolvedSpec; readonly units: number } {
  switch (input.operation) {
    case 'generateImage': {
      const { request } = input
      const count = request.count ?? 1
      if (!Number.isInteger(count) || count < 1 || count > config.maxCount) {
        throw new MediaError('MEDIA_INVALID_REQUEST', `count must be a whole number from 1 to ${config.maxCount}.`)
      }
      const style = request.style === undefined ? undefined : text(request.style, 'style', config)
      return {
        units: count,
        spec: {
          operation: 'generateImage',
          prompt: text(request.prompt, 'prompt', config),
          size: oneOf(request.size, model.sizes, 'Size'),
          count,
          format: imageFormat(request.format, model),
          style,
          references: references(request.references, model),
        },
      }
    }
    case 'editImage': {
      const { request } = input
      return {
        units: 1,
        spec: {
          operation: 'editImage',
          prompt: text(request.prompt, 'prompt', config),
          image: request.image,
          mask: request.mask,
          format: imageFormat(request.format, model),
          references: references(request.references, model),
        },
      }
    }
    case 'upscale': {
      const { request } = input
      if (!model.factors.includes(request.factor)) {
        throw new MediaError('MEDIA_UNSUPPORTED', `Upscale factor ${request.factor} is not supported. Choose one of: ${model.factors.join(', ')}.`)
      }
      return {
        units: 1,
        spec: { operation: 'upscale', image: request.image, factor: request.factor, format: imageFormat(request.format, model) },
      }
    }
    case 'synthesizeSpeech': {
      const { request } = input
      const body = text(request.text, 'text', config)
      return {
        units: Math.ceil(body.length / 1000),
        spec: {
          operation: 'synthesizeSpeech',
          text: body,
          voice: oneOf(request.voice, model.voices, 'Voice'),
          format: oneOf(request.format, model.formats, 'Format'),
        },
      }
    }
    /* v8 ignore start -- the union is closed; this default only ends the switch. */
    default:
      return assertNever(input)
    /* v8 ignore stop */
  }
}

/**
 * Bind a request to the configured provider and model, validate it, and price it.
 * @param providers - registered providers by id.
 * @param config - validated settings.
 * @param input - request tagged by operation.
 * @returns the resolved request.
 * @throws MediaError for an unregistered provider, an unserved operation, or an invalid request.
 */
export function resolveMedia(
  providers: ReadonlyMap<string, MediaProvider>,
  config: Pick<Config, 'provider' | 'models' | 'maxCount' | 'maxTextChars'>,
  input: MediaRequest,
): ResolvedMedia {
  const provider = selectProvider(providers, config)
  const model = selectModel(provider, input.operation, config)
  const { spec, units } = resolveSpec(model, input, config)
  const price = priced(model, input.operation)
  return { provider, model, price, units, costMicros: units * price.micros, spec }
}

/**
 * Whether a string names an attachment image type.
 * @param value - candidate media type.
 * @returns true for PNG, JPEG, WebP, and GIF.
 */
export function isImageMediaType(value: string): value is ImageMediaType {
  return IMAGE_TYPES.includes(value)
}
