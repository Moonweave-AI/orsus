/**
 * Request resolution: validates a {@link RenderRequest} against a kind's command lines and limits and fills every omitted option.
 * @module @moonweaveai/cantilune-experimental-render/request
 */

import { createHash } from 'node:crypto'
import { RenderError } from './errors.ts'
import type { RenderFormat, RenderKind, RenderOptions, RenderRequest, RenderSettings, RenderSpec } from './types.ts'

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const FORMAT_ORDER: readonly RenderFormat[] = ['png', 'svg']

/** Options that only matter when a command line uses the matching placeholder. */
const OPTION_PLACEHOLDERS = [
  ['width', 'width'], ['height', 'height'], ['scale', 'scale'], ['dpi', 'dpi'], ['background', 'background'], ['pages', 'page'],
] as const

function invalid(kind: RenderKind, message: string): RenderError {
  return new RenderError(message, 'RENDER_INPUT_INVALID', { kind })
}

function checkNumber(kind: RenderKind, field: string, value: number, max: number, integer: boolean): void {
  if (!Number.isFinite(value) || value <= 0 || value > max || (integer && !Number.isInteger(value))) {
    throw invalid(kind, `options.${field} must be ${integer ? 'an integer' : 'a number'} above 0 and at most ${max}`)
  }
}

/**
 * Resolve a request into the specification a render executes.
 * @param settings - settings from `resolveSettings()`.
 * @param request - kind, source, and optional options.
 * @returns the fully specified request.
 * @throws RenderError `RENDER_INPUT_INVALID` for an empty source or an option the kind's command lines do not use or the limits refuse;
 *   `RENDER_TOO_LARGE` for an oversized source.
 */
export function resolveRequest(settings: RenderSettings, request: RenderRequest): RenderSpec {
  const { kind, source } = request
  const options: RenderOptions = request.options ?? {}
  const renderer = settings.renderers[kind]
  if (source.trim() === '') throw invalid(kind, kind === 'pdf-page' ? 'source must be the workspace path of a PDF' : 'source must not be empty')
  const sourceBytes = Buffer.byteLength(source)
  if (kind !== 'pdf-page' && sourceBytes > renderer.maxSourceBytes) {
    throw new RenderError(`source is ${sourceBytes} bytes; the ${kind} renderer accepts at most ${renderer.maxSourceBytes}`, 'RENDER_TOO_LARGE', { kind })
  }

  const supported = FORMAT_ORDER.filter(format => renderer.commands[format] !== undefined)
  let format: RenderFormat
  if (options.format === undefined) {
    format = supported.includes(settings.defaults.format) ? settings.defaults.format : supported[0] as RenderFormat
  } else {
    if (!supported.includes(options.format)) throw invalid(kind, `${kind} cannot produce ${options.format}; it supports ${supported.join(', ')}`)
    format = options.format
  }

  const steps = renderer.commands[format] as readonly (readonly string[])[]
  const used = steps.flat().join('\n')
  for (const [option, placeholder] of OPTION_PLACEHOLDERS) {
    if (options[option] !== undefined && !used.includes(`{${placeholder}}`)) {
      throw invalid(kind, `options.${option} has no effect on ${kind} ${format} output; omit it`)
    }
  }
  if (options.width !== undefined) checkNumber(kind, 'width', options.width, settings.limits.maxDimension, true)
  if (options.height !== undefined) checkNumber(kind, 'height', options.height, settings.limits.maxDimension, true)
  if (options.scale !== undefined) checkNumber(kind, 'scale', options.scale, settings.limits.maxScale, false)
  if (options.dpi !== undefined) checkNumber(kind, 'dpi', options.dpi, settings.limits.maxDpi, true)
  if (options.name !== undefined && !NAME_PATTERN.test(options.name)) {
    throw invalid(kind, 'options.name must start with a letter or digit and contain only letters, digits, ".", "_" and "-" (at most 64 characters)')
  }
  const pages = options.pages ?? [1]
  if (pages.length === 0 || pages.length > settings.limits.maxPages) {
    throw invalid(kind, `options.pages must list 1 to ${settings.limits.maxPages} pages`)
  }
  if (pages.some(page => !Number.isInteger(page) || page < 1) || new Set(pages).size !== pages.length) {
    throw invalid(kind, 'options.pages must list distinct 1-based page numbers')
  }

  const resolved = {
    width: options.width ?? settings.defaults.width,
    height: options.height ?? settings.defaults.height,
    scale: options.scale ?? settings.defaults.scale,
    dpi: options.dpi ?? settings.defaults.dpi,
    background: options.background ?? settings.defaults.background,
  }
  if (!/^[#A-Za-z0-9(),.%\s-]{1,64}$/u.test(resolved.background)) {
    throw invalid(kind, 'options.background must be a CSS color of at most 64 plain characters')
  }
  const digest = createHash('sha256').update(JSON.stringify([kind, source, format, resolved, pages])).digest('hex').slice(0, 12)
  return { kind, format, source, stem: options.name ?? `${kind}-${digest}`, ...resolved, pages, renderer }
}
