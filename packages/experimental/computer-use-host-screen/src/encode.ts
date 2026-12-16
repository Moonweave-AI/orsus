/**
 * Image encoding, `ctx.attachments` admission with `ctx.llm.imageRequestTarget`,
 * bounded in-memory full-resolution frame caching, and zero-recapture zoom crops.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/encode
 */

import { Buffer } from 'node:buffer'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { admitEncodedImages, type ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import type { DisplayBounds, DisplayId } from '@moonweaveai/orsus-experimental-screen-session/types'
import type {} from '@moonweaveai/orsus-llm'
import { assertNever } from '@moonweaveai/orsus-util-values'
import sharp, { type OutputInfo } from 'sharp'
import type { ResolvedConfig } from './config.ts'
import {
  HostScreenDriverError,
  type CropFrameOptions,
  type CropRect,
  type DriverCaptureResult,
  type EncodedCrop,
  type HostScreenImageFormat,
  type HostScreenImageMimeType,
} from './types.ts'

/** Full-resolution captured frame retained in memory for fast zero-recapture zoom crops. */
export interface CachedFullFrame {
  /** Source display identifier. */
  readonly displayId: DisplayId
  /** Full-resolution encoded image bytes. */
  readonly bytes: Uint8Array
  /** Media type of `bytes`. */
  readonly mimeType: HostScreenImageMimeType
  /** Full-resolution pixel width. */
  readonly pixelWidth: number
  /** Full-resolution pixel height. */
  readonly pixelHeight: number
  /** Backing display scale factor. */
  readonly scaleFactor: number
  /** Logical display bounds in OS global points. */
  readonly bounds: DisplayBounds
  /** Epoch milliseconds when captured. */
  readonly capturedAt: number
}

/** Result of encoding an image buffer into a target {@link HostScreenImageFormat}. */
export interface EncodedBufferResult {
  /** Encoded bytes. */
  readonly bytes: Uint8Array
  /** Corresponding MIME type. */
  readonly mimeType: HostScreenImageMimeType
  /** Decoded pixel width. */
  readonly width: number
  /** Decoded pixel height. */
  readonly height: number
}

/** Result of preparing and admitting a display frame for a model `cua` screenshot call. */
export interface PreparedModelFrame {
  /** Stored attachment reference persisted in `ctx.attachments`. */
  readonly attachment: ImageAttachmentRef
  /** Media type delivered to the model after `imageRequestTarget` projection. */
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  /** Base64-encoded bytes delivered to the model. */
  readonly dataBase64: string
  /** Delivered pixel width (used for screenshot-pixel coordinate mapping). */
  readonly pixelWidth: number
  /** Delivered pixel height (used for screenshot-pixel coordinate mapping). */
  readonly pixelHeight: number
}

/**
 * Map a configured {@link HostScreenImageFormat} to its canonical MIME type.
 * @param format - target format (`'webp' | 'jpeg' | 'png'`).
 * @returns canonical MIME type string.
 */
export function mimeTypeForFormat(format: HostScreenImageFormat): HostScreenImageMimeType {
  switch (format) {
    case 'webp':
      return 'image/webp'
    case 'jpeg':
      return 'image/jpeg'
    case 'png':
      return 'image/png'
    default:
      return assertNever(format, 'mimeTypeForFormat')
  }
}

/**
 * Encode image bytes into `webp`, `jpeg`, or `png` using `sharp`.
 * @param input - source image bytes (PNG, JPEG, or WebP).
 * @param format - target output format.
 * @param quality - lossy quality (`1`..`100`) applied to WebP and JPEG.
 * @returns encoded bytes, MIME type, and verified pixel dimensions.
 */
export async function encodeImageBuffer(
  input: Uint8Array,
  format: HostScreenImageFormat,
  quality: number,
): Promise<EncodedBufferResult> {
  const pipeline = sharp(input)
  let output: { data: Buffer; info: OutputInfo }
  switch (format) {
    case 'webp':
      output = await pipeline.webp({ quality }).toBuffer({ resolveWithObject: true })
      break
    case 'jpeg':
      output = await pipeline.jpeg({ quality }).toBuffer({ resolveWithObject: true })
      break
    case 'png':
      output = await pipeline.png().toBuffer({ resolveWithObject: true })
      break
    default:
      return assertNever(format, 'encodeImageBuffer')
  }
  return {
    bytes: new Uint8Array(output.data.buffer, output.data.byteOffset, output.data.byteLength),
    mimeType: mimeTypeForFormat(format),
    width: output.info.width,
    height: output.info.height,
  }
}

/**
 * Admit a captured display frame into `ctx.attachments` and project it to the calling model's
 * `imageRequestTarget` dimensions and media type.
 * @param ctx - Host Cordis context with `attachments` and `llm`.
 * @param agent - executing Agent whose model route determines `imageRequestTarget`.
 * @param capture - captured full-resolution display frame.
 * @param config - resolved host-screen configuration (`captureFormat`, `captureQuality`).
 * @param signal - cancellation signal.
 * @returns persisted attachment reference and projected model-request image payload.
 */
export async function prepareModelScreenshotFrame(
  ctx: Context,
  agent: Agent,
  capture: DriverCaptureResult,
  config: ResolvedConfig,
  signal: AbortSignal,
): Promise<PreparedModelFrame> {
  const attachments = ctx.get('attachments')
  if (attachments === undefined) {
    throw new Error('CUA screenshots require an attachment store')
  }
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new Error('CUA screenshot model route could not be resolved')
  }
  const info = await llm.resolveModelInfo(provider, model, signal)
  signal.throwIfAborted()
  if (!info.inputModalities?.includes('image')) {
    throw new Error(`CUA screenshots require model "${model}" to declare image input`)
  }
  const desiredMime = mimeTypeForFormat(config.captureFormat)
  const encoded = capture.mimeType === desiredMime
    ? { bytes: capture.bytes, mimeType: capture.mimeType, width: capture.pixelWidth, height: capture.pixelHeight }
    : await encodeImageBuffer(capture.bytes, config.captureFormat, config.captureQuality)
  signal.throwIfAborted()

  const refs = await admitEncodedImages(attachments, [{
    data: Buffer.from(encoded.bytes).toString('base64'),
    mediaType: encoded.mimeType,
  }])
  signal.throwIfAborted()
  const attachment = refs[0] as ImageAttachmentRef
  const original = attachment.originalDimensions ?? attachment
  if (original.width !== encoded.width || original.height !== encoded.height) {
    throw new HostScreenDriverError(
      'INVALID_ARGUMENT',
      'Captured screenshot dimensions disagree with decoded attachment dimensions',
    )
  }
  const image = await attachments.readImageRequest(
    attachment,
    llm.imageRequestTarget(provider, model, attachment),
    signal,
  )
  signal.throwIfAborted()
  return {
    attachment,
    mimeType: image.mediaType,
    dataBase64: Buffer.from(image.data).toString('base64'),
    pixelWidth: image.width,
    pixelHeight: image.height,
  }
}

/**
 * Bounded in-memory LRU cache of full-resolution display frames supporting zero-recapture zoom crops
 * keyed by either display id or session/agent alias.
 */
export class HostScreenFrameCache {
  private readonly frames = new Map<string, CachedFullFrame>()
  private readonly order: string[] = []
  private readonly aliases = new Map<string, string>()

  /**
   * @param maxCachedFrames - maximum distinct full-resolution frames retained in memory.
   * @param defaultFormat - default output encoding format for crops.
   * @param defaultQuality - default lossy output quality (`1`..`100`) for crops.
   */
  constructor(
    private readonly maxCachedFrames: number,
    private readonly defaultFormat: HostScreenImageFormat,
    private readonly defaultQuality: number,
  ) {}

  /**
   * Store a full-resolution frame under its display id and optional session/agent alias keys.
   * @param frame - full-resolution frame to cache.
   * @param aliasKeys - optional secondary lookup keys (such as session or agent ids).
   */
  put(frame: CachedFullFrame, aliasKeys: readonly string[] = []): void {
    const primaryKey = String(frame.displayId)
    this.frames.set(primaryKey, frame)
    const existingIdx = this.order.indexOf(primaryKey)
    if (existingIdx >= 0) this.order.splice(existingIdx, 1)
    this.order.push(primaryKey)
    for (const alias of aliasKeys) {
      if (alias.length > 0 && alias !== primaryKey) {
        this.aliases.set(alias, primaryKey)
      }
    }
    while (this.order.length > this.maxCachedFrames) {
      const evicted = this.order.shift()
      if (evicted !== undefined) {
        this.frames.delete(evicted)
        for (const [alias, target] of this.aliases) {
          if (target === evicted) this.aliases.delete(alias)
        }
      }
    }
  }

  /**
   * Look up a cached full-resolution frame by display id or session alias.
   * @param key - display id, session/agent alias, or empty string for most recent frame.
   * @returns cached frame or `undefined`.
   */
  get(key: string): CachedFullFrame | undefined {
    const resolvedKey = this.aliases.get(key) ?? key
    const direct = this.frames.get(resolvedKey)
    if (direct !== undefined) return direct
    if (key.length === 0) {
      const latest = this.order.at(-1)
      return latest === undefined ? undefined : this.frames.get(latest)
    }
    return undefined
  }

  /** Number of distinct full-resolution frames currently retained in memory. */
  get size(): number {
    return this.frames.size
  }

  /** Discard all cached frames and aliases (for example after display reconfiguration or disposal). */
  clear(): void {
    this.frames.clear()
    this.order.length = 0
    this.aliases.clear()
  }

  /**
   * Produce an encoded zoom crop directly from the cached full-resolution frame using `sharp`
   * without issuing a new OS screen capture.
   * @param key - display id or session/agent alias.
   * @param rect - requested crop rectangle in pixels or display points.
   * @param options - optional format, quality, and cancellation signal.
   * @returns encoded zoom crop with applied pixel geometry.
   */
  async crop(key: string, rect: CropRect, options: CropFrameOptions = {}): Promise<EncodedCrop> {
    options.signal?.throwIfAborted()
    const cached = this.get(key)
    if (cached === undefined) {
      throw new HostScreenDriverError(
        'FRAME_NOT_CACHED',
        `No cached full-resolution frame found for key "${key}"; capture a frame before cropping.`,
      )
    }
    if (
      !Number.isFinite(rect.x) || !Number.isFinite(rect.y)
      || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)
      || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0
    ) {
      throw new HostScreenDriverError(
        'INVALID_ARGUMENT',
        'Crop rectangle requires finite non-negative origin and positive width and height.',
      )
    }
    const scale = rect.coordinateSpace === 'display-points' ? cached.scaleFactor : 1
    const left = Math.floor(rect.x * scale)
    const top = Math.floor(rect.y * scale)
    const right = Math.min(cached.pixelWidth, Math.ceil((rect.x + rect.width) * scale))
    const bottom = Math.min(cached.pixelHeight, Math.ceil((rect.y + rect.height) * scale))
    const width = right - left
    const height = bottom - top
    if (left >= cached.pixelWidth || top >= cached.pixelHeight || width < 1 || height < 1) {
      throw new HostScreenDriverError(
        'INVALID_ARGUMENT',
        `Crop rectangle (${left},${top} ${width}x${height}) falls outside cached frame (${cached.pixelWidth}x${cached.pixelHeight}).`,
      )
    }
    const format = options.format ?? this.defaultFormat
    const quality = options.quality ?? this.defaultQuality
    const extracted = await sharp(cached.bytes)
      .extract({ left, top, width, height })
      .toBuffer()
    options.signal?.throwIfAborted()
    const encoded = await encodeImageBuffer(extracted, format, quality)
    options.signal?.throwIfAborted()
    return {
      displayId: cached.displayId,
      mimeType: encoded.mimeType,
      dataBase64: Buffer.from(encoded.bytes).toString('base64'),
      bytes: encoded.bytes,
      pixelWidth: encoded.width,
      pixelHeight: encoded.height,
      scaleFactor: cached.scaleFactor,
      cropRect: { x: left, y: top, width: encoded.width, height: encoded.height },
    }
  }
}
