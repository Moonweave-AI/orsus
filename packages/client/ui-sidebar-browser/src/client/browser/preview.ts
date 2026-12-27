/** Web carrier: whether a page may be embedded, with its readable text when it may not. */
import { PAGE_INSPECT_PATH, type PageInspection } from '../../types.ts'

/**
 * What the chrome says about a page. `blocked` and `insecure` replace the page with its text; `unchecked`
 * keeps the embedded page, which the browser may reach by a route the Host does not have.
 */
export interface BrowserPreview {
  readonly reason: 'blocked' | 'insecure' | 'unchecked'
  readonly title: string
  readonly description: string
  readonly text: readonly string[]
}

/** Resolves to a preview when the page must not be embedded. */
export type BrowserInspect = (url: string, secure: boolean) => Promise<BrowserPreview | undefined>

/**
 * Turn a Host report into the embed or preview choice.
 * @param report - parsed response body.
 * @returns the preview to show, or undefined to keep the embedded page.
 */
export function previewFor(report: unknown): BrowserPreview | undefined {
  if (typeof report !== 'object' || report === null) return undefined
  const { embeddable, reachable, insecure, title, description, text } = report as Partial<Record<keyof PageInspection, unknown>>
  if (embeddable !== false && reachable !== false) return undefined
  return {
    reason: insecure === true ? 'insecure' : reachable === false ? 'unchecked' : 'blocked',
    title: typeof title === 'string' ? title : '',
    description: typeof description === 'string' ? description : '',
    text: Array.isArray(text) ? text.filter((line): line is string => typeof line === 'string') : [],
  }
}

/**
 * Ask the Host about one address.
 * @param url - validated HTTP(S) address.
 * @param secure - whether the framing application is HTTPS.
 * @returns a preview, or undefined when the page may be embedded or the Host cannot say.
 */
export const inspectPage: BrowserInspect = async (url, secure) => {
  try {
    const response = await fetch(`${PAGE_INSPECT_PATH.slice(1)}?url=${encodeURIComponent(url)}${secure ? '&secure=1' : ''}`)
    return response.ok ? previewFor(await response.json()) : undefined
  } catch (_hostUnavailable) {
    return undefined
  }
}
