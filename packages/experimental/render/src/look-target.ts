/**
 * `look` target grammar: classifies the target string into a closed set of kinds before any service is consulted.
 * @module @moonweaveai/cantilune-experimental-render/look-target
 */

import { RenderError } from './errors.ts'
import type { RenderFormat } from './types.ts'

/** Extensions of image files `look` decodes directly. */
const RASTER_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'] as const
const STEM_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]+:/u
const DRIVE_PATH = /^[A-Za-z]:[\\/]/u
const PAGE_FRAGMENT = /^(.*)#page=([0-9]+)$/u
const WINDOW_PATTERN = /^window:(.+)#([0-9]+)$/u

/** A classified `look` target. */
export type ParsedLookTarget =
  | { readonly kind: 'file'; readonly path: string; readonly format: 'raster' | 'svg' | 'html' }
  | { readonly kind: 'pdf-page'; readonly path: string; readonly page: number }
  | { readonly kind: 'render'; readonly stem: string; readonly page: number | undefined; readonly format?: RenderFormat; readonly literalStem?: string }
  | { readonly kind: 'url'; readonly url: URL }
  | { readonly kind: 'window'; readonly appHandle: string; readonly windowId: number }

function invalid(message: string): RenderError {
  return new RenderError(message, 'LOOK_TARGET_INVALID')
}

function pageOf(text: string): number {
  const page = Number(text)
  if (!Number.isSafeInteger(page) || page < 1) throw invalid('#page=N needs a page number from 1')
  return page
}

function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

/**
 * Classify a target string. A render filename with a supported extension can also be a literal stem.
 * @param target - the caller's `target` argument.
 * @returns the classified target.
 * @throws RenderError `LOOK_TARGET_INVALID` for an empty or malformed target, a URL with credentials, or an unsupported scheme;
 *   `LOOK_UNSUPPORTED_TYPE` for a path that is not an image, SVG, HTML, or PDF.
 */
export function parseLookTarget(target: string): ParsedLookTarget {
  const text = target.trim()
  if (text === '' || text.includes('\0')) throw invalid('target must be a workspace file path, an http(s) URL, render:<name>, or window:<appHandle>#<windowId>')
  if (/^https?:\/\//iu.test(text)) {
    let url: URL
    try {
      url = new URL(text)
    } catch (error: unknown) {
      throw new RenderError('the URL is not valid', 'LOOK_TARGET_INVALID', { cause: error })
    }
    if (url.username !== '' || url.password !== '') throw invalid('a URL with embedded credentials is refused; open the page without them')
    return { kind: 'url', url }
  }
  const window = WINDOW_PATTERN.exec(text)
  if (window !== null) {
    const windowId = Number(window[2])
    if (!Number.isSafeInteger(windowId) || windowId < 1) throw invalid('window:<appHandle>#<windowId> needs a window id from 1')
    return { kind: 'window', appHandle: window[1] as string, windowId }
  }
  if (text.startsWith('window:')) throw invalid('a window target is window:<appHandle>#<windowId>')
  if (text.startsWith('render:')) {
    const fragment = PAGE_FRAGMENT.exec(text)
    const name = (fragment === null ? text : fragment[1] as string).slice('render:'.length)
    const format = name.endsWith('.png') ? 'png' : name.endsWith('.svg') ? 'svg' : undefined
    const stem = format === undefined ? name : name.slice(0, -4)
    if (!STEM_PATTERN.test(stem)) throw invalid('render:<name> takes the file stem of a render result, such as mermaid-0123456789ab')
    const page = fragment === null ? undefined : pageOf(fragment[2] as string)
    if (format === undefined) return { kind: 'render', stem, page }
    return { kind: 'render', stem, page, format, ...STEM_PATTERN.test(name) ? { literalStem: name } : {} }
  }
  if (!DRIVE_PATH.test(text) && SCHEME_PATTERN.test(text)) throw invalid('only http and https URLs are supported; use a workspace path for files')
  const fragment = PAGE_FRAGMENT.exec(text)
  const path = fragment === null ? text : fragment[1] as string
  const extension = extensionOf(path)
  if (extension === '.pdf') return { kind: 'pdf-page', path, page: fragment === null ? 1 : pageOf(fragment[2] as string) }
  if (fragment !== null) throw invalid('#page=N applies only to a PDF path or a render result')
  if ((RASTER_EXTENSIONS as readonly string[]).includes(extension)) return { kind: 'file', path, format: 'raster' }
  if (extension === '.svg') return { kind: 'file', path, format: 'svg' }
  if (extension === '.html' || extension === '.htm') return { kind: 'file', path, format: 'html' }
  throw new RenderError(`"${path}" is not an image, SVG, HTML, or PDF file; supported extensions are png, jpg, jpeg, webp, gif, svg, html, htm, and pdf`, 'LOOK_UNSUPPORTED_TYPE')
}

/**
 * The target as shown in results and cards: a URL loses its query and fragment, which can carry tokens.
 * @param parsed - a classified target.
 * @param target - the caller's original string.
 * @returns the display form.
 */
export function displayLookTarget(parsed: ParsedLookTarget, target: string): string {
  return parsed.kind === 'url' ? `${parsed.url.origin}${parsed.url.pathname}` : target.trim()
}
