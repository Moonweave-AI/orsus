/**
 * Media vocabulary: requests, provider interface, results, and job records.
 * @module @moonweaveai/cantilune-experimental-media/types
 */

import type { FileAttachmentRef, ImageAttachmentRef, ImageMediaType } from '@moonweaveai/cantilune-attachment'
import type { Branded } from '@moonweaveai/cantilune-brand'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { Session, SessionId } from '@moonweaveai/cantilune-session'
import type { MediaErrorCode } from './errors.ts'

/** Identifies one media job across restarts. */
export type MediaJobId = Branded<'MediaJobId'>

/**
 * Brand a media job id.
 * @param value - id minted by the media service.
 * @returns the same string with its compile-time brand.
 */
export function MediaJobId(value: string): MediaJobId {
  return brandString<MediaJobId>(value)
}

/** Every operation of `ctx.media`. */
export const MEDIA_OPERATIONS = ['generateImage', 'editImage', 'upscale', 'synthesizeSpeech'] as const

/** One operation of `ctx.media`. */
export type MediaOperation = (typeof MEDIA_OPERATIONS)[number]

/**
 * How a provider treats requests its own moderation dislikes. `refuses` fails the call with a provider refusal,
 * `filters` returns fewer outputs than requested, and `none` applies no provider moderation.
 */
export type ModerationBehavior = 'refuses' | 'filters' | 'none'

/** Per-unit price of one operation of one model. Amounts are integer millionths of one US dollar. */
export interface MediaPrice {
  /** `image` is one output image; `thousandCharacters` is 1000 input characters, rounded up. */
  readonly unit: 'image' | 'thousandCharacters'
  /** Price of one unit in micros. */
  readonly micros: number
}

/** One model a provider offers, with everything the service needs to validate and price a request. */
export interface MediaModel {
  /** Provider-local model id. */
  readonly id: string
  /** Operations this model serves. */
  readonly operations: readonly MediaOperation[]
  /** Accepted `WIDTHxHEIGHT` sizes for generated images; the first is the default. Empty for speech-only models. */
  readonly sizes: readonly string[]
  /** Output formats; the first is the default. Image media types such as `image/png`, or speech formats such as `wav`. */
  readonly formats: readonly string[]
  /** Accepted speech voices; the first is the default. Empty for image-only models. */
  readonly voices: readonly string[]
  /** Accepted upscale factors. Empty when the model does not upscale. */
  readonly factors: readonly number[]
  /** Most reference images one request may carry. */
  readonly maxReferences: number
  /** Price per operation. A listed operation without a price is a registration error. */
  readonly prices: Readonly<Partial<Record<MediaOperation, MediaPrice>>>
  /** Provider moderation behavior. */
  readonly moderation: ModerationBehavior
}

/** Image bytes handed to a provider. */
export interface ProviderImageInput {
  /** Encoded bytes read from the attachment store. */
  readonly bytes: Uint8Array
  /** Verified media type of `bytes`. */
  readonly mediaType: ImageMediaType
}

/** Fully resolved image generation request. */
export interface ProviderGenerateRequest {
  readonly model: string
  readonly prompt: string
  readonly size: string
  readonly count: number
  readonly format: ImageMediaType
  readonly style: string | undefined
  readonly references: readonly ProviderImageInput[]
}

/** Fully resolved image edit request. */
export interface ProviderEditRequest {
  readonly model: string
  readonly prompt: string
  readonly image: ProviderImageInput
  readonly mask: ProviderImageInput | undefined
  readonly format: ImageMediaType
  readonly references: readonly ProviderImageInput[]
}

/** Fully resolved upscale request. */
export interface ProviderUpscaleRequest {
  readonly model: string
  readonly image: ProviderImageInput
  readonly factor: number
  readonly format: ImageMediaType
}

/** Fully resolved speech request. */
export interface ProviderSpeechRequest {
  readonly model: string
  readonly text: string
  readonly voice: string
  readonly format: string
}

/** One image a provider returned. */
export interface ProviderImageOutput {
  readonly bytes: Uint8Array
  readonly mediaType: ImageMediaType
  /** C2PA manifest store bytes, when the provider supplies them. The service keeps them verbatim. */
  readonly c2pa?: Uint8Array | undefined
}

/** Images a provider returned for one request. */
export interface ProviderImages {
  readonly outputs: readonly ProviderImageOutput[]
}

/** Speech a provider returned for one request. */
export interface ProviderSpeech {
  readonly bytes: Uint8Array
  /** IANA media type of `bytes`, such as `audio/wav`. */
  readonly mediaType: string
  /** C2PA manifest store bytes, when the provider supplies them. The service keeps them verbatim. */
  readonly c2pa?: Uint8Array | undefined
}

/** Provider method of each operation. A provider implements the methods of the operations its models declare. */
export interface MediaProviderMethods {
  /**
   * Generate images.
   * @param request - resolved request.
   * @param signal - cancellation.
   * @returns the images, at most `request.count`.
   * @throws MediaError `MEDIA_PROVIDER_REFUSED` with reason `provider` when the provider refuses the request.
   */
  generateImage(request: ProviderGenerateRequest, signal: AbortSignal): Promise<ProviderImages>
  /**
   * Edit one image.
   * @param request - resolved request.
   * @param signal - cancellation.
   * @returns the edited images; one unless the model returns variants.
   * @throws MediaError `MEDIA_PROVIDER_REFUSED` with reason `provider` when the provider refuses the request.
   */
  editImage(request: ProviderEditRequest, signal: AbortSignal): Promise<ProviderImages>
  /**
   * Upscale one image.
   * @param request - resolved request.
   * @param signal - cancellation.
   * @returns the upscaled image.
   */
  upscale(request: ProviderUpscaleRequest, signal: AbortSignal): Promise<ProviderImages>
  /**
   * Synthesize speech.
   * @param request - resolved request.
   * @param signal - cancellation.
   * @returns the audio bytes.
   */
  synthesizeSpeech(request: ProviderSpeechRequest, signal: AbortSignal): Promise<ProviderSpeech>
}

/** A media provider: declared models plus the methods of the operations they serve. */
export type MediaProvider = {
  /** Provider id that `provider` in the `media` config selects. */
  readonly id: string
  /** Models and their declared sizes, formats, prices, and moderation. */
  readonly models: readonly MediaModel[]
} & Partial<MediaProviderMethods>

/** Request to generate images. Absent fields take the selected model's defaults in `resolve()`. */
export interface GenerateImageRequest {
  readonly prompt: string
  /** `WIDTHxHEIGHT`. */
  readonly size?: string
  /** Number of images. */
  readonly count?: number
  /** Free-text style hint passed to the provider. */
  readonly style?: string
  /** Existing images that guide the result. */
  readonly references?: readonly ImageAttachmentRef[]
  /** Output media type. */
  readonly format?: ImageMediaType
}

/** Request to edit one image. */
export interface EditImageRequest {
  readonly image: ImageAttachmentRef
  /** Mask whose transparent area marks the edit region. */
  readonly mask?: ImageAttachmentRef
  readonly prompt: string
  readonly references?: readonly ImageAttachmentRef[]
  readonly format?: ImageMediaType
}

/** Request to upscale one image. */
export interface UpscaleRequest {
  readonly image: ImageAttachmentRef
  /** Linear scale factor the model declares. */
  readonly factor: number
  readonly format?: ImageMediaType
}

/** Request to synthesize speech. */
export interface SynthesizeSpeechRequest {
  readonly text: string
  /** Voice the model declares. */
  readonly voice?: string
  /** Output format the model declares. */
  readonly format?: string
}

/** Where a call runs: its cancellation and, when available, the Session that pays and records it. */
export interface MediaCall {
  readonly signal: AbortSignal
  /** Session of the calling agent. Absent for a call outside a Session; such a call is not charged to a budget. */
  readonly session?: Session | undefined
}

/** One stored image of a job. */
export interface MediaImageOutput {
  readonly attachment: ImageAttachmentRef
  /** Verbatim C2PA manifest store, kept when the provider supplied one. */
  readonly c2pa?: FileAttachmentRef | undefined
}

/** Fields every job result carries. */
export interface MediaJobSummary {
  readonly jobId: MediaJobId
  readonly provider: string
  readonly model: string
  /** Billed units: images, or thousands of characters. */
  readonly units: number
  /** Cost in micros of one US dollar. */
  readonly costMicros: number
}

/** Result of `generateImage`, `editImage`, or `upscale`. */
export interface ImageJobResult extends MediaJobSummary {
  readonly images: readonly MediaImageOutput[]
}

/** Result of `synthesizeSpeech`. */
export interface SpeechJobResult extends MediaJobSummary {
  readonly audio: FileAttachmentRef
  readonly mediaType: string
  readonly format: string
  /** Verbatim C2PA manifest store, kept when the provider supplied one. */
  readonly c2pa?: FileAttachmentRef | undefined
}

/** Final state of a stored job. */
export type MediaJobStatus = 'succeeded' | 'refused' | 'failed'

/** The fields of an image reference that a job record keeps; a display name is not kept. */
export type StoredImageRef = Pick<ImageAttachmentRef, 'attachmentId' | 'mediaType' | 'bytes' | 'width' | 'height'>

/** Durable record of one job, written whether it succeeded or not. Amounts are integer micros. */
export interface MediaJobRecord {
  readonly id: MediaJobId
  readonly operation: MediaOperation
  readonly status: MediaJobStatus
  readonly provider: string
  readonly model: string
  /** Epoch milliseconds when the job finished. */
  readonly at: number
  /** Session of the caller, when there was one. */
  readonly sessionId?: SessionId | undefined
  readonly units: number
  readonly costMicros: number
  /** Budget ledger turn the cost was recorded under. Absent when nothing was charged. */
  readonly ledgerTurn?: number | undefined
  /** Stored images, in output order. */
  readonly images: readonly StoredImageRef[]
  /** Stored audio and C2PA files, in output order. */
  readonly files: readonly FileAttachmentRef[]
  /** Failure code of a `refused` or `failed` job. */
  readonly code?: MediaErrorCode | undefined
}
