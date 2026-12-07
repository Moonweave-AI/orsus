/**
 * Typed structured errors raised by `ctx.render`.
 * @module @moonweaveai/cantilune-experimental-render/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { RenderKind } from './types.ts'

/**
 * Stable machine-routable failure codes for the render subsystem.
 *
 * - `RENDER_SYNTAX_ERROR`: the renderer rejected the source and reported a diagnostic;
 *   `line` and `column` are set when its output names them.
 * - `RENDER_FAILED`: the renderer exited non-zero without a recognizable diagnostic.
 * - `RENDER_TIMEOUT`: the renderer outlived `timeoutMs` and was terminated.
 * - `RENDER_TOO_LARGE`: the source or the output exceeded its configured byte limit.
 * - `RENDER_RENDERER_MISSING`: a renderer executable is not installed in the execution world.
 * - `RENDER_OUTPUT_MISSING`: the renderer exited zero without producing a fresh output file.
 * - `RENDER_INPUT_INVALID`: an option or source is not valid for the kind.
 * - `RENDER_ENVIRONMENT_UNAVAILABLE`: no execution world is registered; the renderer never runs on the Host.
 * - `RENDER_CLOSED`: the service disposed while the render was running or before it started.
 * - `LOOK_TARGET_INVALID`: the `look` target is empty, malformed, or names an unsupported scheme.
 * - `LOOK_TARGET_NOT_FOUND`: the workspace file or render result the target names does not exist.
 * - `LOOK_TARGET_OUTSIDE_WORKSPACE`: the target path resolves outside the Session workspace.
 * - `LOOK_UNSUPPORTED_TYPE`: the file is not an image, SVG, HTML, or PDF.
 * - `LOOK_INPUT_INVALID`: `size` or `crop` is not a valid value within the configured bounds.
 * - `LOOK_CROP_INVALID`: the crop region does not lie inside the image.
 * - `LOOK_SERVICE_UNAVAILABLE`: the service a target kind needs (browser or computer-use) is not mounted or not usable for the caller.
 * - `LOOK_CAPTURE_FAILED`: the capture failed, the browser tab closure is unconfirmed, or the image could not be decoded.
 * - `LOOK_IMAGE_TOO_LARGE`: the source file exceeds `look.maxSourceBytes` or the image cannot be encoded within `look.maxBytes`.
 */
export type RenderErrorCode =
  | 'RENDER_SYNTAX_ERROR'
  | 'RENDER_FAILED'
  | 'RENDER_TIMEOUT'
  | 'RENDER_TOO_LARGE'
  | 'RENDER_RENDERER_MISSING'
  | 'RENDER_OUTPUT_MISSING'
  | 'RENDER_INPUT_INVALID'
  | 'RENDER_ENVIRONMENT_UNAVAILABLE'
  | 'RENDER_CLOSED'
  | 'LOOK_TARGET_INVALID'
  | 'LOOK_TARGET_NOT_FOUND'
  | 'LOOK_TARGET_OUTSIDE_WORKSPACE'
  | 'LOOK_UNSUPPORTED_TYPE'
  | 'LOOK_INPUT_INVALID'
  | 'LOOK_CROP_INVALID'
  | 'LOOK_SERVICE_UNAVAILABLE'
  | 'LOOK_CAPTURE_FAILED'
  | 'LOOK_IMAGE_TOO_LARGE'

/** Structured diagnostic context attached to a {@link RenderError}. */
export interface RenderErrorOptions extends ErrorOptions {
  /** Source language of the failed request. */
  readonly kind?: RenderKind | undefined
  /** 1-based source line reported by the renderer. */
  readonly line?: number | undefined
  /** 1-based source column reported by the renderer. */
  readonly column?: number | undefined
  /** An optional source excerpt supplied by the error's creator. */
  readonly excerpt?: string | undefined
}

/** Structured failure raised by `ctx.render`. */
export class RenderError extends HarnessError {
  declare readonly code: RenderErrorCode
  /** Source language of the failed request, or `undefined` when not scoped to one. */
  readonly kind: RenderKind | undefined
  /** 1-based source line, or `undefined` when the renderer named none. */
  readonly line: number | undefined
  /** 1-based source column, or `undefined` when the renderer named none. */
  readonly column: number | undefined
  /** Optional source excerpt. The render service omits excerpts from execution errors. */
  readonly excerpt: string | undefined

  /**
   * @param message - actionable description of what failed.
   * @param code - stable failure code.
   * @param options - optional structured diagnostic fields and causal error.
   */
  constructor(message: string, code: RenderErrorCode, options?: RenderErrorOptions) {
    super(message, code, options)
    this.name = 'RenderError'
    this.kind = options?.kind
    this.line = options?.line
    this.column = options?.column
    this.excerpt = options?.excerpt
  }
}
