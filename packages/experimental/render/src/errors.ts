/**
 * Typed structured errors raised by `ctx.render`.
 * @module @moonweaveai/dsh-experimental-render/errors
 */

import { HarnessError } from '@moonweaveai/dsh-llm'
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

/** Structured diagnostic context attached to a {@link RenderError}. */
export interface RenderErrorOptions extends ErrorOptions {
  /** Source language of the failed request. */
  readonly kind?: RenderKind | undefined
  /** 1-based source line reported by the renderer. */
  readonly line?: number | undefined
  /** 1-based source column reported by the renderer. */
  readonly column?: number | undefined
  /** The offending source line, trimmed, when `line` is known. */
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
  /** The offending source line, or `undefined` when `line` is unknown. */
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
