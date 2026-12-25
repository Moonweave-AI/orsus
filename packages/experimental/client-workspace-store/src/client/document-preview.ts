/**
 * Reader of the Office and text preview a `previewDocAsset` action returns, for the pages that show one.
 * @module @moonweaveai/orsus-experimental-client-workspace-store/client/document-preview
 */

const PREVIEW_FORMATS = ['docx', 'xlsx', 'pptx', 'csv', 'markdown', 'json', 'text', 'unsupported'] as const

/** Source format of a previewed document. */
export type DocumentPreviewFormat = (typeof PREVIEW_FORMATS)[number]

/** One spreadsheet sheet of cell texts. */
export interface DocumentPreviewSheet {
  readonly name: string
  readonly rows: readonly (readonly string[])[]
}

/** One presentation slide's text paragraphs. */
export interface DocumentPreviewSlide {
  readonly index: number
  readonly lines: readonly string[]
}

/** A document preview as a page renders it. */
export interface DocumentPreviewView {
  readonly format: DocumentPreviewFormat
  readonly html?: string
  readonly text?: string
  readonly sheets?: readonly DocumentPreviewSheet[]
  readonly slides?: readonly DocumentPreviewSlide[]
  readonly truncated?: boolean
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function cellText(cell: unknown): string {
  if (typeof cell === 'string') return cell
  if (typeof cell === 'number' || typeof cell === 'boolean') return String(cell)
  if (cell === null || cell === undefined) return ''
  return JSON.stringify(cell)
}

/**
 * Read an action value as a document preview, dropping sheets, rows, slides, and lines of an unexpected type.
 * @param raw - untrusted action value.
 * @returns the preview, or undefined when the value names no known format.
 */
export function readDocumentPreview(raw: unknown): DocumentPreviewView | undefined {
  const rec = recordOf(raw)
  const format = PREVIEW_FORMATS.find(known => known === rec?.['format'])
  if (rec === undefined || format === undefined) return undefined
  const sheets = Array.isArray(rec['sheets'])
    ? rec['sheets'].flatMap((entry) => {
      const sheet = recordOf(entry)
      if (sheet === undefined || typeof sheet['name'] !== 'string' || !Array.isArray(sheet['rows'])) return []
      const rows = sheet['rows'].filter((row): row is unknown[] => Array.isArray(row)).map(row => row.map(cellText))
      return [{ name: sheet['name'], rows }]
    })
    : []
  const slides = Array.isArray(rec['slides'])
    ? rec['slides'].flatMap((entry) => {
      const slide = recordOf(entry)
      if (slide === undefined || typeof slide['index'] !== 'number' || !Array.isArray(slide['lines'])) return []
      return [{ index: slide['index'], lines: slide['lines'].filter((line): line is string => typeof line === 'string') }]
    })
    : []
  return {
    format,
    ...(typeof rec['html'] === 'string' ? { html: rec['html'] } : {}),
    ...(typeof rec['text'] === 'string' ? { text: rec['text'] } : {}),
    ...(sheets.length > 0 ? { sheets } : {}),
    ...(slides.length > 0 ? { slides } : {}),
    ...(rec['truncated'] === true ? { truncated: true } : {}),
  }
}
