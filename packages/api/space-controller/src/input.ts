/** Text projections of explicitly authorized document inputs; original bytes remain in their revision. */
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { math } from 'micromark-extension-math'
import type { SpaceBodyValue } from './types.ts'
import type { ProseBlock, RunRecord } from '@moonweaveai/cantilune-space/types'

/**
 * Collect immutable resources embedded in a complete, already authorized prose revision.
 * Text-only selection ranges never authorize neighboring binary blocks or referenced pages.
 * @param blocks - blocks from the pinned revision, including nested callouts and toggles.
 * @param range - selected text range, or null when the person selected the complete page.
 * @returns embedded blob identities and their authored attachment names.
 */
export function embeddedInputResources(blocks: readonly ProseBlock[], range: RunRecord['inputPins'][number]['anchor']):
readonly { blobId: string; name: string }[] {
  if (range !== null) return []
  const resources: { blobId: string; name: string }[] = []
  const visit = (items: readonly ProseBlock[]): void => {
    for (const block of items) {
      if ((block.type === 'image' || block.type === 'file') && block.uri.startsWith('space-blob:')) {
        resources.push({ blobId: block.uri.slice('space-blob:'.length), name: block.title })
      } else if (block.type === 'toggle' || block.type === 'callout') visit(block.children ?? [])
    }
  }
  visit(blocks)
  return resources
}

/**
 * Decode supported document bytes using the same maintained parsers as document preview.
 * @param body - immutable bytes already authorized and loaded by the space controller.
 * @param maxBytes - maximum UTF-8 size admitted as document text.
 * @param signal - cancellation and parsing deadline.
 * @returns extracted text, or null for formats without a text projection.
 */
export async function documentInputText(body: Extract<SpaceBodyValue, { kind: 'bytes' }>, maxBytes: number,
  signal: AbortSignal): Promise<string | null> {
  signal.throwIfAborted()
  const pdf = body.mediaType === 'application/pdf' ? body.data
    : body.preview?.mediaType === 'application/pdf' ? body.preview.data : null
  if (pdf !== null) {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: Uint8Array.from(Buffer.from(pdf, 'base64')), useSystemFonts: false,
      disableFontFace: true })
    let disposal: Promise<void> | undefined
    const abort = (): void => {
      disposal = task.destroy()
      // The finally block observes this same cleanup promise after cancelling the parser.
      void disposal.catch((error: unknown) => { void error })
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const document = await task.promise
      const pages: string[] = []
      let bytes = 0
      for (let index = 1; index <= document.numPages; index++) {
        signal.throwIfAborted()
        const page = await document.getPage(index)
        const content = await page.getTextContent()
        const text = content.items.flatMap(item => 'str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []).join('')
        bytes += Buffer.byteLength(text, 'utf8')
        if (bytes > maxBytes) throw new Error('document text exceeds the configured space input limit')
        pages.push(`Page ${index}\n${text}`)
        page.cleanup()
      }
      return pages.join('\n\n')
    } finally {
      signal.removeEventListener('abort', abort)
      await (disposal ?? task.destroy())
    }
  }
  if (body.mediaType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    || body.mediaType === 'application/vnd.ms-excel') {
    const { read, utils } = await import('xlsx')
    const workbook = read(Buffer.from(body.data, 'base64'), { type: 'buffer', cellFormula: false, cellHTML: false })
    const sheets = workbook.SheetNames.map((name) => {
      signal.throwIfAborted()
      const sheet = workbook.Sheets[name]
      if (sheet === undefined) throw new Error('the spreadsheet names a missing worksheet')
      return `Sheet ${name}\n${utils.sheet_to_csv(sheet)}`
    })
    const text = sheets.join('\n\n')
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('spreadsheet text exceeds the configured space input limit')
    return text
  }
  if (body.previewError !== undefined) throw new Error(body.previewError)
  return null
}

/**
 * Project Markdown inline formatting to the plain text used by editor selections.
 * Math delimiters remain literal text, matching the editor equation node's text content.
 * @param markdown - a stored prose block's Markdown text.
 * @returns visible characters before applying a block-relative selection range.
 */
export function proseSelectionText(markdown: string): string {
  const tree = fromMarkdown(markdown, { extensions: [gfm(), math()], mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()] })
  type MarkdownTextNode = {
    type: string
    value?: string | undefined
    alt?: string | null | undefined
    children?: readonly MarkdownTextNode[] | undefined
  }
  const text = (node: MarkdownTextNode): string => {
    if (node.type === 'inlineMath') return `$${node.value ?? ''}$`
    if (node.type === 'math') return `$$${node.value ?? ''}$$`
    if (node.type === 'break') return '\n'
    if (node.children !== undefined) return node.children.map(text).join('')
    return node.value ?? node.alt ?? ''
  }
  return text(tree)
}
