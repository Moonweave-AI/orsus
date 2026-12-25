/**
 * Pure Node (`node:zlib`) document preview extractor for Office Open XML (`.docx`, `.xlsx`, `.pptx`),
 * delimited tables (`.csv`, `.tsv`), Markdown (`.md`), JSON (`.json`), and plain text assets.
 * Zero external npm dependencies; enforces strict entry-count and decompressed-byte caps against zip bombs.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/office-preview
 */

import { inflateRawSync } from 'node:zlib'
import { decodeNumericReferences } from './character-references.ts'

const MAX_ZIP_ENTRIES = 512
const MAX_ENTRY_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_DECOMPRESSED_BYTES = 16 * 1024 * 1024
const MAX_PREVIEW_CHARS = 120_000
const MAX_TABLE_ROWS = 200
const MAX_TABLE_COLS = 40

/** Extracted spreadsheet sheet preview. */
export interface PreviewSheet {
  /** Sheet display name. */
  readonly name: string
  /** Grid rows of cell strings. */
  readonly rows: readonly (readonly string[])[]
}

/** Extracted presentation slide preview. */
export interface PreviewSlide {
  /** 1-based slide index. */
  readonly index: number
  /** Ordered text paragraphs found on the slide. */
  readonly lines: readonly string[]
}

/** Source format of a previewed document asset; `unsupported` when no preview could be extracted. */
export type DocumentPreviewFormat = 'docx' | 'xlsx' | 'pptx' | 'csv' | 'markdown' | 'json' | 'text' | 'unsupported'

/** Structured inline preview payload for a document asset. */
export interface DocumentAssetPreview {
  /** Source format, by which a page chooses how to show the sheets, slides, or text; `.tsv` files report `csv`. */
  readonly format: DocumentPreviewFormat
  /** Preview presentation format. */
  readonly kind: 'html' | 'table' | 'markdown' | 'json' | 'text' | 'unsupported'
  /** Safe escaped HTML representation for direct preview rendering when available. */
  readonly html?: string | undefined
  /** Plain text (or raw Markdown / pretty JSON) representation. */
  readonly text?: string | undefined
  /** Parsed sheets for `.xlsx` / `.csv` / `.tsv` assets. */
  readonly sheets?: readonly PreviewSheet[] | undefined
  /** Parsed slides for `.pptx` assets. */
  readonly slides?: readonly PreviewSlide[] | undefined
  /** True when output was clipped to stay within preview bounds. */
  readonly truncated: boolean
}

type ExtractedPreview = Omit<DocumentAssetPreview, 'format'>

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;')
}

function decodeXmlEntities(raw: string): string {
  return decodeNumericReferences(raw)
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
}

/**
 * Extract named UTF-8 entries from a ZIP archive buffer using Node's built-in `zlib.inflateRawSync`.
 * Supports stored (method 0) and deflate (method 8) entries via the Central Directory.
 * @param buf - raw ZIP archive bytes.
 * @param filter - predicate selecting entry paths to decompress.
 * @returns map from archive path to decompressed UTF-8 text.
 */
export function extractZipTextEntries(
  buf: Buffer,
  filter: (path: string) => boolean,
): Map<string, string> {
  const out = new Map<string, string>()
  if (buf.byteLength < 22) return out

  // Locate End of Central Directory (EOCD) signature `0x06054b50`.
  const minPos = Math.max(0, buf.byteLength - 65557)
  let eocdOffset = -1
  for (let i = buf.byteLength - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) return out

  const totalEntries = Math.min(buf.readUInt16LE(eocdOffset + 10), MAX_ZIP_ENTRIES)
  const cdOffset = buf.readUInt32LE(eocdOffset + 16)
  if (cdOffset >= buf.byteLength) return out

  let cursor = cdOffset
  let totalDecompressed = 0

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buf.byteLength) break
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break
    const method = buf.readUInt16LE(cursor + 10)
    const compSize = buf.readUInt32LE(cursor + 20)
    const uncompSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localHeaderOffset = buf.readUInt32LE(cursor + 42)
    const nameStart = cursor + 46
    const nameEnd = nameStart + nameLen
    if (nameEnd > buf.byteLength) break
    const entryName = buf.subarray(nameStart, nameEnd).toString('utf8')
    cursor = nameEnd + extraLen + commentLen

    if (!filter(entryName)) continue
    if (uncompSize > MAX_ENTRY_BYTES || totalDecompressed + uncompSize > MAX_TOTAL_DECOMPRESSED_BYTES) continue
    if (localHeaderOffset + 30 > buf.byteLength) continue
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > buf.byteLength) continue

    const compressed = buf.subarray(dataStart, dataEnd)
    try {
      let inflated: Buffer
      if (method === 0) {
        inflated = compressed
      } else if (method === 8) {
        inflated = inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES })
      } else {
        continue
      }
      totalDecompressed += inflated.byteLength
      if (totalDecompressed > MAX_TOTAL_DECOMPRESSED_BYTES) break
      out.set(entryName, inflated.toString('utf8'))
    } catch (_error: unknown) {
      // Skip corrupt or unsupported compressed entries without failing the entire preview.
      continue
    }
  }
  return out
}

function extractDocxParagraphText(xml: string): string {
  const runs: string[] = []
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/giu
  for (let m = tokenRe.exec(xml); m !== null; m = tokenRe.exec(xml)) {
    if (m[1] !== undefined) runs.push(decodeXmlEntities(m[1]))
    else if (m[0].toLowerCase().startsWith('<w:tab')) runs.push('\t')
    else runs.push('\n')
  }
  return runs.join('').trim()
}

function extractDocxPreview(bytes: Buffer): ExtractedPreview {
  const entries = extractZipTextEntries(bytes, path => path === 'word/document.xml')
  const docXml = entries.get('word/document.xml')
  if (docXml === undefined) return { kind: 'unsupported', truncated: false }

  const htmlParts: string[] = []
  const textParts: string[] = []

  // Extract body tables and paragraphs in document order.
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/iu.exec(docXml)
  const bodyXml = bodyMatch?.[1] ?? docXml
  const blockRe = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/giu

  for (let m = blockRe.exec(bodyXml); m !== null; m = blockRe.exec(bodyXml)) {
    const block = m[0]
    if (block.startsWith('<w:tbl')) {
      const rowsHtml: string[] = []
      const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/giu
      let rowCount = 0
      for (let rm = rowRe.exec(block); rm !== null && rowCount < MAX_TABLE_ROWS; rm = rowRe.exec(block)) {
        const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/giu
        const cells: string[] = []
        for (let cm = cellRe.exec(rm[1] ?? ''); cm !== null && cells.length < MAX_TABLE_COLS; cm = cellRe.exec(rm[1] ?? '')) {
          const pTexts: string[] = []
          const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/giu
          for (let pm = pRe.exec(cm[1] ?? ''); pm !== null; pm = pRe.exec(cm[1] ?? '')) {
            const t = extractDocxParagraphText(pm[0])
            if (t !== '') pTexts.push(t)
          }
          cells.push(pTexts.join(' '))
        }
        if (cells.length > 0) {
          const tag = rowCount === 0 ? 'th' : 'td'
          rowsHtml.push(`<tr>${cells.map(c => `<${tag}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`)
          textParts.push(cells.join(' | '))
          rowCount += 1
        }
      }
      if (rowsHtml.length > 0) htmlParts.push(`<table>${rowsHtml.join('')}</table>`)
      continue
    }

    const text = extractDocxParagraphText(block)
    if (text === '') continue
    const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/iu.exec(block)
    const styleVal = (styleMatch?.[1] ?? '').toLowerCase()
    textParts.push(text)
    if (styleVal.includes('heading1') || styleVal === 'title') {
      htmlParts.push(`<h1>${escapeHtml(text)}</h1>`)
    } else if (styleVal.includes('heading2') || styleVal === 'subtitle') {
      htmlParts.push(`<h2>${escapeHtml(text)}</h2>`)
    } else if (styleVal.includes('heading3') || styleVal.includes('heading')) {
      htmlParts.push(`<h3>${escapeHtml(text)}</h3>`)
    } else {
      htmlParts.push(`<p>${escapeHtml(text).replace(/\n/gu, '<br/>')}</p>`)
    }
  }

  const rawText = textParts.join('\n\n')
  const truncated = rawText.length > MAX_PREVIEW_CHARS
  const text = truncated ? rawText.slice(0, MAX_PREVIEW_CHARS) : rawText
  const html = htmlParts.join('\n').slice(0, MAX_PREVIEW_CHARS * 2)
  return { kind: 'html', html, text, truncated }
}

function colRefToIndex(ref: string): number {
  const letters = /^[A-Z]+/u.exec(ref.toUpperCase())?.[0] ?? ''
  let col = 0
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64)
  }
  return Math.max(0, col - 1)
}

function renderSheetsHtml(sheets: readonly PreviewSheet[]): string {
  const parts: string[] = []
  for (const sheet of sheets) {
    if (sheets.length > 1) parts.push(`<h3>${escapeHtml(sheet.name)}</h3>`)
    if (sheet.rows.length === 0) continue
    const rowsHtml = sheet.rows.map((row, idx) => {
      const tag = idx === 0 ? 'th' : 'td'
      return `<tr>${row.map(cell => `<${tag}>${escapeHtml(cell)}</${tag}>`).join('')}</tr>`
    })
    parts.push(`<table>${rowsHtml.join('')}</table>`)
  }
  return parts.join('\n')
}

function extractXlsxPreview(bytes: Buffer): ExtractedPreview {
  const entries = extractZipTextEntries(
    bytes,
    path => path === 'xl/sharedStrings.xml' || path === 'xl/workbook.xml' || /^xl\/worksheets\/sheet\d+\.xml$/iu.test(path),
  )
  const sharedStrings: string[] = []
  const sstXml = entries.get('xl/sharedStrings.xml')
  if (sstXml !== undefined) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/giu
    for (let m = siRe.exec(sstXml); m !== null; m = siRe.exec(sstXml)) {
      const tParts: string[] = []
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/giu
      for (let tm = tRe.exec(m[1] ?? ''); tm !== null; tm = tRe.exec(m[1] ?? '')) {
        tParts.push(decodeXmlEntities(tm[1] ?? ''))
      }
      sharedStrings.push(tParts.join(''))
    }
  }

  const sheetNames: string[] = []
  const wbXml = entries.get('xl/workbook.xml')
  if (wbXml !== undefined) {
    const shRe = /<sheet\b[^>]*name="([^"]+)"/giu
    for (let m = shRe.exec(wbXml); m !== null; m = shRe.exec(wbXml)) {
      sheetNames.push(decodeXmlEntities(m[1] ?? ''))
    }
  }

  const sheetPaths = [...entries.keys()]
    .filter(p => /^xl\/worksheets\/sheet\d+\.xml$/iu.test(p))
    .sort((a, b) => {
      const na = Number.parseInt(/sheet(\d+)\.xml$/iu.exec(a)?.[1] ?? '0', 10)
      const nb = Number.parseInt(/sheet(\d+)\.xml$/iu.exec(b)?.[1] ?? '0', 10)
      return na - nb
    })

  if (sheetPaths.length === 0) return { kind: 'unsupported', truncated: false }

  const sheets: PreviewSheet[] = []
  let truncated = false

  for (const [sIdx, sheetPath] of sheetPaths.entries()) {
    const xml = entries.get(sheetPath) ?? ''
    const rows: string[][] = []
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/giu
    for (let rm = rowRe.exec(xml); rm !== null; rm = rowRe.exec(xml)) {
      if (rows.length >= MAX_TABLE_ROWS) { truncated = true; break }
      const rowCells: string[] = []
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/giu
      for (let cm = cellRe.exec(rm[1] ?? ''); cm !== null; cm = cellRe.exec(rm[1] ?? '')) {
        const attrs = cm[1] ?? ''
        const inner = cm[2] ?? ''
        const refMatch = /\br="([A-Z]+\d+)"/iu.exec(attrs)
        const colIdx = refMatch?.[1] !== undefined ? colRefToIndex(refMatch[1]) : rowCells.length
        if (colIdx >= MAX_TABLE_COLS) { truncated = true; continue }
        const typeMatch = /\bt="([^"]+)"/iu.exec(attrs)
        const cellType = typeMatch?.[1] ?? ''
        let value = ''
        if (cellType === 's') {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/iu.exec(inner)
          const idx = Number.parseInt(vMatch?.[1]?.trim() ?? '', 10)
          value = Number.isInteger(idx) ? (sharedStrings[idx] ?? '') : ''
        } else if (cellType === 'inlineStr') {
          const tParts: string[] = []
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/giu
          for (let tm = tRe.exec(inner); tm !== null; tm = tRe.exec(inner)) {
            tParts.push(decodeXmlEntities(tm[1] ?? ''))
          }
          value = tParts.join('')
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/iu.exec(inner)
          value = vMatch?.[1] === undefined ? '' : decodeXmlEntities(vMatch[1].trim())
        }
        while (rowCells.length < colIdx) rowCells.push('')
        rowCells[colIdx] = value
      }
      if (rowCells.some(c => c !== '')) rows.push(rowCells)
    }
    const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0)
    const normalized = rows.map(r => (r.length < maxCols ? [...r, ...Array<string>(maxCols - r.length).fill('')] : r))
    sheets.push({ name: sheetNames[sIdx] ?? `Sheet ${sIdx + 1}`, rows: normalized })
  }

  const text = sheets.map(s => `${s.name}\n${s.rows.map(r => r.join('\t')).join('\n')}`).join('\n\n')
  return {
    kind: 'table',
    sheets,
    html: renderSheetsHtml(sheets),
    text: text.slice(0, MAX_PREVIEW_CHARS),
    truncated: truncated || text.length > MAX_PREVIEW_CHARS,
  }
}

function extractPptxPreview(bytes: Buffer): ExtractedPreview {
  const entries = extractZipTextEntries(bytes, path => /^ppt\/slides\/slide\d+\.xml$/iu.test(path))
  const slidePaths = [...entries.keys()].sort((a, b) => {
    const na = Number.parseInt(/slide(\d+)\.xml$/iu.exec(a)?.[1] ?? '0', 10)
    const nb = Number.parseInt(/slide(\d+)\.xml$/iu.exec(b)?.[1] ?? '0', 10)
    return na - nb
  })
  if (slidePaths.length === 0) return { kind: 'unsupported', truncated: false }

  const slides: PreviewSlide[] = []
  const htmlParts: string[] = []
  for (const [i, slidePath] of slidePaths.entries()) {
    const xml = entries.get(slidePath) ?? ''
    const lines: string[] = []
    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/giu
    for (let pm = pRe.exec(xml); pm !== null; pm = pRe.exec(xml)) {
      const texts: string[] = []
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/giu
      for (let tm = tRe.exec(pm[1] ?? ''); tm !== null; tm = tRe.exec(pm[1] ?? '')) {
        texts.push(decodeXmlEntities(tm[1] ?? ''))
      }
      const line = texts.join('').trim()
      if (line !== '') lines.push(line)
    }
    slides.push({ index: i + 1, lines })
    const body = lines.map((line, idx) => (idx === 0 ? `<h3>${escapeHtml(line)}</h3>` : `<p>${escapeHtml(line)}</p>`)).join('')
    htmlParts.push(`<section data-slide="${i + 1}">${body}</section>`)
  }
  const rawText = slides.map(s => `Slide ${s.index}\n${s.lines.join('\n')}`).join('\n\n')
  const truncated = rawText.length > MAX_PREVIEW_CHARS
  return {
    kind: 'html',
    slides,
    html: htmlParts.join('\n'),
    text: truncated ? rawText.slice(0, MAX_PREVIEW_CHARS) : rawText,
    truncated,
  }
}

function parseDelimitedRows(source: string, delimiter: ',' | '\t'): { readonly rows: string[][]; readonly truncated: boolean } {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  let truncated = false

  for (let i = 0; i < source.length; i += 1) {
    const ch = source.charAt(i)
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i += 1 }
      else if (ch === '"') inQuotes = false
      else cell += ch
      continue
    }
    if (ch === '"') { inQuotes = true; continue }
    if (ch === delimiter) {
      if (row.length < MAX_TABLE_COLS) row.push(cell.trim())
      else truncated = true
      cell = ''
      continue
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1
      if (row.length < MAX_TABLE_COLS) row.push(cell.trim())
      if (row.some(c => c !== '')) rows.push(row)
      row = []
      cell = ''
      if (rows.length >= MAX_TABLE_ROWS) { truncated = true; break }
      continue
    }
    cell += ch
  }
  if (!truncated && (cell !== '' || row.length > 0)) {
    if (row.length < MAX_TABLE_COLS) row.push(cell.trim())
    if (row.some(c => c !== '')) rows.push(row)
  }
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  return {
    rows: rows.map(r => (r.length < maxCols ? [...r, ...Array<string>(maxCols - r.length).fill('')] : r)),
    truncated,
  }
}

function officePreview(format: 'docx' | 'xlsx' | 'pptx', extracted: ExtractedPreview): DocumentAssetPreview {
  return { format: extracted.kind === 'unsupported' ? 'unsupported' : format, ...extracted }
}

/**
 * Extract an inline readable preview (HTML/tables/text) from a binary or text document asset.
 * Supports `.docx`, `.xlsx`, `.pptx`, `.csv`, `.tsv`, `.md`, `.json`, and `.txt`.
 * @param name - original file name (used for extension detection).
 * @param mediaType - MIME media type.
 * @param bytes - raw file bytes.
 * @returns structured {@link DocumentAssetPreview}.
 */
export function extractDocumentPreview(name: string, mediaType: string, bytes: Buffer): DocumentAssetPreview {
  const lowerName = name.trim().toLowerCase()
  const lowerMime = mediaType.trim().toLowerCase()

  if (lowerName.endsWith('.docx') || lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return officePreview('docx', extractDocxPreview(bytes))
  }
  if (lowerName.endsWith('.xlsx') || lowerMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return officePreview('xlsx', extractXlsxPreview(bytes))
  }
  if (lowerName.endsWith('.pptx') || lowerMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
    return officePreview('pptx', extractPptxPreview(bytes))
  }
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerMime === 'text/csv' || lowerMime === 'text/tab-separated-values') {
    const raw = bytes.toString('utf8')
    const delim: ',' | '\t' = lowerName.endsWith('.tsv') || lowerMime === 'text/tab-separated-values' ? '\t' : ','
    const { rows, truncated } = parseDelimitedRows(raw, delim)
    const sheets: PreviewSheet[] = [{ name, rows }]
    return {
      format: 'csv',
      kind: 'table',
      sheets,
      html: renderSheetsHtml(sheets),
      text: raw.slice(0, MAX_PREVIEW_CHARS),
      truncated: truncated || raw.length > MAX_PREVIEW_CHARS,
    }
  }
  if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown') || lowerMime === 'text/markdown') {
    const raw = bytes.toString('utf8')
    const truncated = raw.length > MAX_PREVIEW_CHARS
    return { format: 'markdown', kind: 'markdown', text: truncated ? raw.slice(0, MAX_PREVIEW_CHARS) : raw, truncated }
  }
  if (lowerName.endsWith('.json') || lowerMime === 'application/json') {
    const raw = bytes.toString('utf8')
    let formatted = raw
    try { formatted = JSON.stringify(JSON.parse(raw), null, 2) } catch (_err: unknown) { /* Keep raw invalid JSON text. */ }
    const truncated = formatted.length > MAX_PREVIEW_CHARS
    const text = truncated ? formatted.slice(0, MAX_PREVIEW_CHARS) : formatted
    return { format: 'json', kind: 'json', text, html: `<pre><code>${escapeHtml(text)}</code></pre>`, truncated }
  }
  if (lowerName.endsWith('.txt') || lowerName.endsWith('.log') || lowerName.endsWith('.yaml') || lowerName.endsWith('.yml') || lowerName.endsWith('.xml') || lowerMime.startsWith('text/')) {
    const raw = bytes.toString('utf8')
    const truncated = raw.length > MAX_PREVIEW_CHARS
    const text = truncated ? raw.slice(0, MAX_PREVIEW_CHARS) : raw
    return { format: 'text', kind: 'text', text, html: `<pre>${escapeHtml(text)}</pre>`, truncated }
  }
  return { format: 'unsupported', kind: 'unsupported', truncated: false }
}
