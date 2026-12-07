/**
 * Bounded PDF-to-Markdown transcoding for {@link HttpFetchProvider}.
 * Converts fetched `application/pdf` bytes into paginated Markdown using `pdfjs-dist`
 * with coordinate-aware line reconstruction, enforcing page and character caps.
 * @module @moonweaveai/cantilune-web-fetch-http/pdf
 */

import { WebError } from '@moonweaveai/cantilune-web'

/** Default maximum PDF response size accepted for transcoding (25 MiB). */
export const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024

/** Default maximum number of PDF pages extracted per fetch. */
export const DEFAULT_MAX_PDF_PAGES = 40

/** Options bounding one PDF-to-Markdown transcoding pass. */
export interface PdfTranscodeOptions {
  /** Final URL of the fetched PDF, included in header metadata and hook calls. */
  readonly url: string
  /** Maximum pages to extract before truncating. */
  readonly maxPages: number
  /** Maximum Markdown characters to return. */
  readonly maxChars: number
  /** Cancellation / deadline signal. */
  readonly signal: AbortSignal
}

/** Output of one PDF-to-Markdown transcoding pass. */
export interface PdfTranscodeResult {
  /** Extracted paginated Markdown text. */
  readonly markdown: string
  /** True when pages or characters were truncated by configured caps. */
  readonly truncated: boolean
}

/** Optional external PDF transcoder hook (e.g. arXiv HTML or containerized docparse). */
export type PdfTranscoder = (
  bytes: Uint8Array,
  options: PdfTranscodeOptions,
) => Promise<PdfTranscodeResult | undefined>

interface PdfTextItemLike {
  readonly str?: unknown
  readonly hasEOL?: unknown
  readonly transform?: unknown
}

function reconstructPageText(items: readonly unknown[]): string {
  const lines: string[] = []
  let currentLine: string[] = []
  let lastY: number | undefined

  const flush = (): void => {
    const joined = currentLine.join(' ').replace(/\s+/gu, ' ').trim()
    if (joined !== '') lines.push(joined)
    currentLine = []
  }

  for (const rawItem of items) {
    if (typeof rawItem !== 'object' || rawItem === null) continue
    const item = rawItem as PdfTextItemLike
    if (typeof item.str !== 'string') continue
    const text = item.str
    const transform = Array.isArray(item.transform) ? item.transform : undefined
    const y = typeof transform?.[5] === 'number' && Number.isFinite(transform[5]) ? transform[5] : undefined
    if (y !== undefined && lastY !== undefined && Math.abs(y - lastY) > 3) {
      flush()
    }
    if (y !== undefined) lastY = y
    const trimmed = text.trim()
    if (trimmed !== '') currentLine.push(trimmed)
    if (item.hasEOL === true) flush()
  }
  flush()
  return lines.join('\n')
}

/**
 * Extract paginated Markdown from raw PDF bytes using `pdfjs-dist` legacy build.
 * Reconstructs reading-order line breaks from baseline Y coordinates and enforces
 * both page count and output character limits.
 * @param bytes - raw PDF file bytes.
 * @param options - URL, page/char caps, and cancellation signal.
 * @returns extracted Markdown and truncation flag.
 */
export async function extractPdfMarkdown(
  bytes: Uint8Array,
  options: PdfTranscodeOptions,
): Promise<PdfTranscodeResult> {
  options.signal.throwIfAborted()
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  })
  let disposal: Promise<void> | undefined
  const onAbort = (): void => {
    disposal = task.destroy()
    void disposal.catch((error: unknown) => {
      // Destruction after abort is best-effort cleanup; the finally block awaits it.
      void error
    })
  }
  options.signal.addEventListener('abort', onAbort, { once: true })
  try {
    const document = await task.promise
    const pageLimit = Math.min(document.numPages, Math.max(1, Math.trunc(options.maxPages)))
    let truncated = document.numPages > pageLimit
    const sections: string[] = [
      `<!-- pdf-source: ${options.url} | pages: ${document.numPages} -->`,
    ]
    let totalChars = sections[0]?.length ?? 0

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      options.signal.throwIfAborted()
      const page = await document.getPage(pageNumber)
      try {
        const content = await page.getTextContent()
        const pageText = reconstructPageText(content.items)
        const block = `<!-- page: ${pageNumber} -->\n## Page ${pageNumber}\n${pageText || '(No extractable text on this page.)'}`
        if (totalChars + block.length + 2 > options.maxChars) {
          const remaining = Math.max(0, options.maxChars - totalChars - 2)
          if (remaining > 0) sections.push(block.slice(0, remaining))
          truncated = true
          break
        }
        sections.push(block)
        totalChars += block.length + 2
      } finally {
        page.cleanup()
      }
    }

    const markdown = sections.join('\n\n')
    if (markdown.length > options.maxChars) {
      return { markdown: markdown.slice(0, options.maxChars), truncated: true }
    }
    return { markdown, truncated }
  } catch (error: unknown) {
    if (options.signal.aborted) {
      throw new WebError('web fetch PDF transcoding aborted', 'WEB_ABORTED', { cause: error })
    }
    if (error instanceof WebError) throw error
    throw new WebError(`failed to parse PDF response: ${error instanceof Error ? error.message : String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
  } finally {
    options.signal.removeEventListener('abort', onAbort)
    await (disposal ?? task.destroy())
  }
}
