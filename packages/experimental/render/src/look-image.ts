/**
 * Image shaping for `look`: decode, crop, scale to the size bound, and encode as PNG within the byte bound.
 * @module @moonweaveai/cantilune-experimental-render/look-image
 */

import { createLazyRequire } from '@moonweaveai/cantilune-lazy-require'
import type sharp from 'sharp'
import type { OutputInfo } from 'sharp'
import { RenderError } from './errors.ts'
import type { LookCrop } from './types.ts'

const requireSharp = createLazyRequire<typeof sharp>('sharp', import.meta.url)

/** Smallest edge the byte-bound reduction scales down to before giving up. */
const MIN_EDGE = 64
/** Factor applied to the edge on each reduction step. */
const SHRINK = 0.75

/** Inputs of {@link shapeImage}. */
export interface ShapeSpec {
  /** Largest edge in pixels of the result. */
  readonly maxEdge: number
  /** Largest encoded size in bytes of the result. */
  readonly maxBytes: number
  /** Most pixels the decoder accepts. */
  readonly maxPixels: number
  /** Region of the full-size image to keep. */
  readonly crop?: LookCrop | undefined
}

/** A shaped image. */
export interface ShapedImage {
  /** PNG bytes. */
  readonly data: Uint8Array
  /** Width in pixels of the encoded image. */
  readonly width: number
  /** Height in pixels of the encoded image. */
  readonly height: number
  /** Width in pixels of the full-size image before cropping and scaling. */
  readonly fullWidth: number
  /** Height in pixels of the full-size image before cropping and scaling. */
  readonly fullHeight: number
}

/**
 * Decode an image, apply its orientation, crop, scale, and encode.
 * @param input - encoded PNG, JPEG, WebP, or GIF bytes.
 * @param spec - bounds and optional crop.
 * @returns the PNG and the full-size dimensions.
 * @throws RenderError `LOOK_CAPTURE_FAILED` when the bytes are not a decodable image, `LOOK_CROP_INVALID` when the crop leaves the image,
 *   `LOOK_IMAGE_TOO_LARGE` when no scale of the image fits `maxBytes`.
 */
export async function shapeImage(input: Uint8Array, spec: ShapeSpec): Promise<ShapedImage> {
  const load = requireSharp()
  let full: { data: Buffer; info: OutputInfo }
  try {
    full = await load(input, { limitInputPixels: spec.maxPixels }).rotate().png().toBuffer({ resolveWithObject: true })
  } catch (error: unknown) {
    throw new RenderError('the file is not an image look can decode, or it has more pixels than this deployment accepts', 'LOOK_CAPTURE_FAILED', { cause: error })
  }
  const fullWidth = full.info.width
  const fullHeight = full.info.height
  const { crop } = spec
  if (crop !== undefined && (crop.x + crop.width > fullWidth || crop.y + crop.height > fullHeight)) {
    throw new RenderError(
      `crop x ${crop.x}, y ${crop.y}, width ${crop.width}, height ${crop.height} leaves the ${fullWidth}x${fullHeight} px image; keep x + width within ${fullWidth} and y + height within ${fullHeight}`,
      'LOOK_CROP_INVALID',
    )
  }
  const region = crop === undefined
    ? full.data
    : await load(full.data).extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height }).toBuffer()
  for (let edge = spec.maxEdge; ; edge = Math.floor(edge * SHRINK)) {
    const out = await load(region).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
    if (out.data.byteLength <= spec.maxBytes) {
      return { data: out.data, width: out.info.width, height: out.info.height, fullWidth, fullHeight }
    }
    if (Math.floor(edge * SHRINK) < MIN_EDGE) {
      throw new RenderError(`the image is ${out.data.byteLength} bytes at ${out.info.width}x${out.info.height} px, above the ${spec.maxBytes} byte limit; crop a smaller region or lower size`, 'LOOK_IMAGE_TOO_LARGE')
    }
  }
}
