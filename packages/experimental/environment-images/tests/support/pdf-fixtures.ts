/**
 * Author-written PDF fixtures: a born-digital paper with an equation, a table, and a reference list, and an
 * image-only page whose text exists only as pixels. Both are generated from this file, so no third-party document
 * is redistributed.
 */

import { deflateSync } from 'node:zlib'

/** Text the born-digital fixture is built from; tests compare parser output against these values. */
export const PAPER = {
  title: 'Spectral Gap Bounds for Sparse Graphs',
  authors: 'Ada Example and Ben Sample',
  abstract: 'We bound the spectral gap of sparse random graphs and report the bound for four graph families.',
  introduction: 'Spectral methods are standard tools for graph partitioning [1]. We state the bound below.',
  equation: 'E = m c^2',
  inlineEquation: 'x^2',
  equationNumber: '(1)',
  tableCaption: 'Table 1: Measured gap by family.',
  tableHeader: ['Family', 'Nodes', 'Gap'],
  tableRows: [['ring', '64', '0.0096'], ['grid', '64', '0.1522'], ['tree', '63', '0.0480'], ['clique', '64', '64.0000']],
  reference: 'Fiedler, M. (1973). Algebraic connectivity of graphs. Czechoslovak Mathematical Journal, 23(2), 298-305.',
} as const

interface TextLine {
  readonly x: number
  readonly y: number
  readonly text: string
  readonly font?: 'F1' | 'F2'
  readonly size?: number
  readonly math?: string
  readonly afterMath?: string
}

function escapePdfText(text: string): string {
  return text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')
}

function contentOf(lines: readonly TextLine[]): string {
  return lines
    .map(line => `BT /${line.font ?? 'F1'} ${line.size ?? 11} Tf ${line.x} ${line.y} Td (${escapePdfText(line.text)}) Tj${line.math === undefined ? '' : ` (${escapePdfText(line.math)}) Tj /F1 8 Tf 5 Ts (2) Tj 0 Ts /F1 ${line.size ?? 11} Tf (${escapePdfText(line.afterMath ?? '')}) Tj`} ET`)
    .join('\n')
}

/** Assemble numbered objects into a PDF 1.4 file with a classic cross-reference table. */
function assemble(objects: readonly (string | Buffer)[]): Uint8Array {
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')]
  const offsets: number[] = []
  let length = chunks[0]!.length
  objects.forEach((object, index) => {
    offsets.push(length)
    const body = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, 'latin1'),
      typeof object === 'string' ? Buffer.from(object, 'latin1') : object,
      Buffer.from('\nendobj\n', 'latin1'),
    ])
    chunks.push(body)
    length += body.length
  })
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`)].join('')
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`, 'latin1'))
  return Buffer.concat(chunks)
}

function streamObject(dictionary: string, data: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')])
}

/**
 * Build the born-digital fixture: one US Letter page of selectable Helvetica text.
 * @param typesetMath - draw the exponents as raised glyphs and include an inline variable.
 * @returns the PDF bytes.
 */
export function bornDigitalPaper(typesetMath = false): Uint8Array {
  const lines: TextLine[] = [
    { x: 72, y: 720, text: PAPER.title, font: 'F2', size: 16 },
    { x: 72, y: 698, text: PAPER.authors, size: 11 },
    { x: 72, y: 664, text: 'Abstract', font: 'F2', size: 11 },
    { x: 72, y: 648, text: PAPER.abstract.slice(0, 70) },
    { x: 72, y: 634, text: PAPER.abstract.slice(70) },
    { x: 72, y: 600, text: '1 Introduction', font: 'F2', size: 12 },
    { x: 72, y: 582, text: PAPER.introduction.slice(0, 66) },
    { x: 72, y: 568, text: PAPER.introduction.slice(66) },
    { x: 72, y: 540, text: '2 Bound', font: 'F2', size: 12 },
    ...(typesetMath
      ? [{ x: 72, y: 525, text: 'Let ', math: 'x', afterMath: ' denote the squared distance.' },
        { x: 200, y: 505, text: 'E = m ', math: 'c', size: 12 }]
      : [{ x: 200, y: 518, text: PAPER.equation, size: 12 }]),
    { x: 440, y: typesetMath ? 505 : 518, text: PAPER.equationNumber },
    { x: 72, y: 480, text: PAPER.tableCaption },
    ...[PAPER.tableHeader, ...PAPER.tableRows].flatMap((row, rowIndex) =>
      row.map((cell, column) => ({ x: 90 + column * 100, y: 462 - rowIndex * 14, text: cell, ...(rowIndex === 0 ? { font: 'F2' as const } : {}) }))),
    { x: 72, y: 340, text: 'References', font: 'F2', size: 12 },
    { x: 72, y: 322, text: `[1] ${PAPER.reference.slice(0, 70)}`, size: 10 },
    { x: 90, y: 310, text: PAPER.reference.slice(70), size: 10 },
  ]
  const content = Buffer.from(contentOf(lines), 'latin1')
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    streamObject('', content),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ])
}

/** Text the scanned fixture shows; it exists only as pixels. */
export const SCANNED_TEXT = 'SCANNED PAGE 2026'

// 5x7 glyphs of the characters of SCANNED_TEXT; each row is a 5-bit pattern.
const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '0': [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  '2': [0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b11111],
  '6': [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  G: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01111],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  S: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
}

const SCALE = 6

/** Rasterize {@link SCANNED_TEXT} as 8-bit grayscale, black glyphs on white, with a one-glyph margin. */
function rasterize(): { readonly width: number; readonly height: number; readonly pixels: Buffer } {
  const advance = 6 * SCALE
  const width = (SCANNED_TEXT.length + 2) * advance
  const height = 9 * SCALE
  const pixels = Buffer.alloc(width * height, 255)
  for (const [index, char] of SCANNED_TEXT.split('').entries()) {
    const glyph = GLYPHS[char]
    if (glyph === undefined) throw new Error(`no glyph for ${char}`)
    glyph.forEach((bits, row) => {
      for (let column = 0; column < 5; column += 1) {
        if ((bits & (1 << (4 - column))) === 0) continue
        for (let dy = 0; dy < SCALE; dy += 1) {
          for (let dx = 0; dx < SCALE; dx += 1) {
            pixels[(SCALE + row * SCALE + dy) * width + advance + index * advance + column * SCALE + dx] = 0
          }
        }
      }
    })
  }
  return { width, height, pixels }
}

/**
 * Build the scanned fixture: one page holding a single grayscale image of text and no text layer.
 * @returns the PDF bytes.
 */
export function scannedPage(): Uint8Array {
  const { width, height, pixels } = rasterize()
  const content = Buffer.from(`q ${width} 0 0 ${height} 72 600 cm /Im0 Do Q`, 'latin1')
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>',
    streamObject('', content),
    streamObject(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(pixels)),
  ])
}
