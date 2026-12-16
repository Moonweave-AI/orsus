/**
 * On-demand low-rate framebuffer thumbnail capture (`152×95` default) for visible Desktop Strip previews.
 * Never schedules background polling; captures run only when explicitly requested.
 * @module @moonweaveai/orsus-experimental-computer-use-env/thumbnail
 */

import type { Buffer } from 'node:buffer'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type { ResolvedConfig } from './config.ts'
import type { EnvironmentDesktop } from './desktop.ts'
import { ComputerEnvironmentError } from './errors.ts'
import { pngSize } from './operations.ts'

/** Supported image encoding formats for Desktop Strip thumbnails. */
export type DesktopThumbnailFormat = 'jpeg' | 'png'

/** Optional per-request overrides for {@link resolveDesktopThumbnailRequest}. */
export interface DesktopThumbnailRequest {
  /** Desired thumbnail width in pixels; defaults to `config.thumbnailWidth` (`152`). */
  readonly width?: number | undefined
  /** Desired thumbnail height in pixels; defaults to `config.thumbnailHeight` (`95`). */
  readonly height?: number | undefined
  /** Encoded image format; defaults to `'jpeg'`. */
  readonly format?: DesktopThumbnailFormat | undefined
  /** JPEG quality from `1` to `100`; defaults to `config.thumbnailQuality`. */
  readonly quality?: number | undefined
}

/** Validated, explicit parameters used to capture one framebuffer thumbnail. */
export interface DesktopThumbnailSpec {
  /** Target pixel width. */
  readonly width: number
  /** Target pixel height. */
  readonly height: number
  /** Output encoding format. */
  readonly format: DesktopThumbnailFormat
  /** JPEG quality from `1` to `100`. */
  readonly quality: number
}

/** One encoded Desktop Strip thumbnail frame. */
export interface DesktopThumbnail {
  /** Image MIME type (`image/jpeg` or `image/png`). */
  readonly mimeType: 'image/jpeg' | 'image/png'
  /** Base64-encoded image bytes. */
  readonly data: string
  /** Pixel width of the encoded image. */
  readonly width: number
  /** Pixel height of the encoded image. */
  readonly height: number
  /** Epoch milliseconds when capture completed. */
  readonly capturedAt: number
}

/** Host service exposing on-demand framebuffer thumbnails for running container environments. */
export interface ComputerEnvironmentThumbnails {
  /**
   * Capture a single low-resolution thumbnail of a running environment desktop.
   * @param environmentId - running environment to sample.
   * @param workspace - working directory inside the environment.
   * @param signal - cancels the capture command.
   * @param request - optional target dimensions, format, and quality.
   * @returns encoded thumbnail frame.
   */
  capture(
    environmentId: EnvironmentId,
    workspace: string,
    signal: AbortSignal,
    request?: DesktopThumbnailRequest,
  ): Promise<DesktopThumbnail>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** On-demand container desktop framebuffer thumbnail service (zero background polling). */
    computerEnvironmentThumbnails: ComputerEnvironmentThumbnails
  }
}

function parseJpegSize(bytes: Buffer, fallbackWidth: number, fallbackHeight: number): { readonly width: number; readonly height: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new ComputerEnvironmentError('The thumbnail command did not produce a JPEG image.', 'COMPUTER_ENV_COMMAND')
  }
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) break
    const marker = bytes[offset + 1]
    if (marker === undefined) break
    if (marker === 0xc0 || marker === 0xc2) {
      const height = bytes.readUInt16BE(offset + 5)
      const width = bytes.readUInt16BE(offset + 7)
      if (width > 0 && height > 0) return { width, height }
      break
    }
    const segmentLen = bytes.readUInt16BE(offset + 2)
    if (segmentLen < 2) break
    offset += 2 + segmentLen
  }
  return { width: fallbackWidth, height: fallbackHeight }
}

/**
 * Resolve optional thumbnail parameters against validated plugin config into an explicit spec.
 * @param request - caller overrides, if any.
 * @param config - resolved computer-use-env configuration.
 * @returns explicit thumbnail specification.
 * @throws ComputerEnvironmentError `COMPUTER_ENV_UNSUPPORTED` when dimensions or quality are out of range.
 */
export function resolveDesktopThumbnailRequest(
  request: DesktopThumbnailRequest | undefined,
  config: ResolvedConfig,
): DesktopThumbnailSpec {
  const width = request?.width ?? config.thumbnailWidth
  const height = request?.height ?? config.thumbnailHeight
  const format: DesktopThumbnailFormat = request?.format ?? 'jpeg'
  const quality = request?.quality ?? config.thumbnailQuality
  if (!Number.isInteger(width) || width < 1 || width > 1024) {
    throw new ComputerEnvironmentError('Thumbnail width must be an integer between 1 and 1024.', 'COMPUTER_ENV_UNSUPPORTED')
  }
  if (!Number.isInteger(height) || height < 1 || height > 1024) {
    throw new ComputerEnvironmentError('Thumbnail height must be an integer between 1 and 1024.', 'COMPUTER_ENV_UNSUPPORTED')
  }
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new ComputerEnvironmentError('Thumbnail quality must be an integer between 1 and 100.', 'COMPUTER_ENV_UNSUPPORTED')
  }
  return { width, height, format, quality }
}

/**
 * Build the X11 or Wayland command argv that captures and downscales the root display framebuffer.
 * @param config - resolved display stack configuration.
 * @param spec - explicit thumbnail dimensions and encoding.
 * @returns executable and arguments writing encoded image bytes to stdout.
 */
export function buildThumbnailArgv(config: ResolvedConfig, spec: DesktopThumbnailSpec): readonly string[] {
  if (config.display === 'x11') {
    const geometry = `${spec.width}x${spec.height}!`
    return spec.format === 'jpeg'
      ? [config.captureCommand, '-window', 'root', '-resize', geometry, '-quality', String(spec.quality), 'jpeg:-']
      : [config.captureCommand, '-window', 'root', '-resize', geometry, 'png:-']
  }
  const scale = Math.min(1, Math.max(0.05, spec.width / config.width)).toFixed(3)
  return spec.format === 'jpeg'
    ? [config.grimCommand, '-t', 'jpeg', '-q', String(spec.quality), '-s', scale, '-']
    : [config.grimCommand, '-t', 'png', '-s', scale, '-']
}

/**
 * Capture one downscaled framebuffer thumbnail from a running {@link EnvironmentDesktop}.
 * @param desktop - live container display stack.
 * @param config - resolved display stack configuration.
 * @param spec - explicit thumbnail dimensions and encoding.
 * @param clock - clock stamping capture time.
 * @param signal - cancels the capture command.
 * @returns base64-encoded thumbnail frame with verified dimensions.
 * @throws ComputerEnvironmentError `COMPUTER_ENV_COMMAND` when capture fails or outputs invalid image bytes.
 */
export async function captureDesktopThumbnail(
  desktop: Pick<EnvironmentDesktop, 'execChecked'>,
  config: ResolvedConfig,
  spec: DesktopThumbnailSpec,
  clock: Clock,
  signal: AbortSignal,
): Promise<DesktopThumbnail> {
  const output = await desktop.execChecked(buildThumbnailArgv(config, spec), signal)
  if (spec.format === 'png') {
    const dims = pngSize(output.stdout)
    return {
      mimeType: 'image/png',
      data: output.stdout.toString('base64'),
      width: dims.width,
      height: dims.height,
      capturedAt: clock.now().getTime(),
    }
  }
  const dims = parseJpegSize(output.stdout, spec.width, spec.height)
  return {
    mimeType: 'image/jpeg',
    data: output.stdout.toString('base64'),
    width: dims.width,
    height: dims.height,
    capturedAt: clock.now().getTime(),
  }
}
