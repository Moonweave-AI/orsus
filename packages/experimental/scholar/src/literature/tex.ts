/**
 * Reading of an arXiv source archive: gzip and tar unpacking within configured bounds, `\input` inlining, and TeX
 * structure extraction (sections, display equations, figure and table captions).
 * @module @moonweaveai/cantilune-experimental-scholar/literature/tex
 */

import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { LiteratureError } from './errors.ts'
import type { ExtractedFloat, ExtractedPaper, ExtractedSection } from './types.ts'

/** Bounds applied while unpacking. */
export interface ArchiveLimits {
  /** Most inflated bytes. */
  readonly maxBytes: number
  /** Most tar entries. */
  readonly maxEntries: number
}

const BLOCK = 512

function invalid(message: string, cause?: unknown): LiteratureError {
  return new LiteratureError(message, 'LITERATURE_ARCHIVE_INVALID', cause === undefined ? undefined : { cause })
}

function field(block: Uint8Array, start: number, length: number): string {
  const raw = block.subarray(start, start + length)
  const end = raw.indexOf(0)
  return new TextDecoder().decode(end === -1 ? raw : raw.subarray(0, end))
}

function inflate(bytes: Uint8Array, maxBytes: number): Uint8Array {
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw invalid('the archive is not gzip data; the paper may have been submitted as PDF only')
  try {
    return gunzipSync(bytes, { maxOutputLength: maxBytes })
  } catch (error: unknown) {
    throw invalid('the archive could not be inflated within the configured size bound', error)
  }
}

function isTar(data: Uint8Array): boolean {
  return data.length >= BLOCK && field(data, 257, 5) === 'ustar'
}

function untar(data: Uint8Array, limits: ArchiveLimits): Map<string, string> {
  const files = new Map<string, string>()
  let offset = 0
  let entries = 0
  while (offset + BLOCK <= data.length && data[offset] !== 0) {
    const header = data.subarray(offset, offset + BLOCK)
    const size = Number.parseInt(field(header, 124, 12).trim() || '0', 8)
    if (Number.isNaN(size) || size < 0) throw invalid('the archive holds a malformed entry size')
    entries += 1
    if (entries > limits.maxEntries) throw invalid('the archive holds more entries than the configured bound')
    const name = (field(header, 345, 155) === '' ? '' : `${field(header, 345, 155)}/`) + field(header, 0, 100)
    const body = offset + BLOCK
    if (body + size > data.length) throw invalid('the archive is truncated')
    const type = field(header, 156, 1)
    if ((type === '0' || type === '') && name.toLowerCase().endsWith('.tex')) {
      files.set(name.replace(/^\.\//u, ''), new TextDecoder().decode(data.subarray(body, body + size)))
    }
    offset = body + Math.ceil(size / BLOCK) * BLOCK
  }
  return files
}

/**
 * Unpack the TeX files of an archive.
 * @param bytes - archive as arXiv serves it: gzip of a tar, or gzip of one TeX file.
 * @param limits - size and entry bounds.
 * @returns TeX file text by path.
 * @throws {LiteratureError} `LITERATURE_ARCHIVE_INVALID` when the bytes are not gzip, exceed a bound, are malformed, or hold no TeX.
 */
export function readArchive(bytes: Uint8Array, limits: ArchiveLimits): Map<string, string> {
  const data = inflate(bytes, limits.maxBytes)
  const files = isTar(data) ? untar(data, limits) : new Map([['main.tex', new TextDecoder().decode(data)]])
  if (![...files.values()].some(text => text.includes('\\begin{document}'))) throw invalid('the archive holds no TeX document')
  return files
}

const INPUT = /\\(?:input|include)\{([^}]+)\}/gu

function stripComments(source: string): string {
  return source.replace(/(^|[^\\])%.*$/gmu, '$1')
}

/**
 * Pick the main TeX file and inline the files it `\input`s, to a depth of five.
 * @param files - TeX files by path.
 * @returns the document source.
 * @throws {LiteratureError} `LITERATURE_ARCHIVE_INVALID` when no file holds `\begin{document}`.
 */
export function mainSource(files: ReadonlyMap<string, string>): string {
  const roots = [...files.entries()].filter(([, text]) => text.includes('\\begin{document}')).sort((a, b) => b[1].length - a[1].length)
  const root = roots[0]
  if (root === undefined) throw invalid('the archive holds no TeX document')
  const inline = (text: string, depth: number): string => stripComments(text).replace(INPUT, (_whole, name: string) => {
    const wanted = name.endsWith('.tex') ? name : `${name}.tex`
    const target = files.get(wanted)
    return target === undefined || depth >= 5 ? '' : inline(target, depth + 1)
  })
  return inline(root[1], 0)
}

/** Return the text inside the balanced braces that start at `open`, and the index after the closing brace. */
function balanced(source: string, open: number): { readonly text: string; readonly end: number } | undefined {
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\\') index += 1
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return { text: source.slice(open + 1, index), end: index + 1 }
    }
  }
  return undefined
}

/**
 * Reduce TeX text to readable prose: citations, labels, and footnotes vanish, text-formatting commands keep their argument,
 * and inline math stays as written.
 * @param source - TeX fragment.
 * @returns text with collapsed whitespace.
 */
export function plainTex(source: string): string {
  let text = source
    .replace(/\\(?:label|cite[a-z]*|footnote|vspace|hspace|centering|noindent)\*?(?:\[[^\]]*\])*(?:\{[^{}]*\})?/gu, '')
    .replace(/\\(?:eq|auto|c|C)?ref\{([^}]*)\}/gu, '$1')
  for (let pass = 0; pass < 4; pass += 1) {
    text = text.replace(/\\(?:textbf|textit|emph|texttt|textsc|textrm|underline|mbox|text)\{([^{}]*)\}/gu, '$1')
  }
  return text.replace(/~/gu, ' ').replace(/\s+/gu, ' ').replace(/ ([.,;:])/gu, '$1').trim()
}

function captionOf(body: string): string | undefined {
  const at = body.indexOf('\\caption')
  if (at === -1) return undefined
  const open = body.indexOf('{', at)
  const caption = open === -1 ? undefined : balanced(body, open)
  return caption === undefined ? undefined : plainTex(caption.text)
}

interface Environment {
  readonly name: string
  readonly body: string
  readonly start: number
  readonly end: number
}

function environments(source: string, names: readonly string[]): Environment[] {
  const pattern = new RegExp(String.raw`\\begin\{(${names.join('|')})(\*?)\}([\s\S]*?)\\end\{\1\2\}`, 'gu')
  /* v8 ignore next -- the pattern's groups always participate. */
  return [...source.matchAll(pattern)].map(match => ({ name: match[1] ?? '', body: match[3] ?? '', start: match.index, end: match.index + match[0].length }))
}

function blank(source: string, ranges: readonly { readonly start: number; readonly end: number }[], marker: string): string {
  let out = ''
  let cursor = 0
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    out += source.slice(cursor, range.start) + marker
    cursor = range.end
  }
  return out + source.slice(cursor)
}

/**
 * Extract the structure of a TeX document.
 * @param source - inlined document source from {@link mainSource}.
 * @returns the extracted paper; figures and tables are numbered in order of appearance.
 */
export function parseTex(source: string): ExtractedPaper {
  const start = source.indexOf('\\begin{document}')
  const body = start === -1 ? source : source.slice(start + '\\begin{document}'.length)
  const abstractBlock = environments(body, ['abstract'])[0]
  const floatBlocks = environments(body, ['figure', 'table'])
  const equationBlocks = environments(body, ['equation', 'align', 'gather', 'multline', 'eqnarray'])
  const counts = { figure: 0, table: 0 }
  const floats: ExtractedFloat[] = []
  for (const block of floatBlocks) {
    const kind = block.name === 'table' ? 'table' : 'figure'
    counts[kind] += 1
    const caption = captionOf(block.body)
    if (caption !== undefined) floats.push({ label: `${kind === 'table' ? 'Table' : 'Figure'} ${counts[kind]}`, caption })
  }
  const equations = [
    ...equationBlocks.map(block => block.body.replace(/\\label\{[^}]*\}/gu, '').trim()),
    ...[...body.matchAll(/\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/gu)].map(match => match.slice(1).join('').trim()),
  ].filter(equation => equation !== '')
  const withoutFloats = blank(body, [...floatBlocks, ...equationBlocks, ...abstractBlock === undefined ? [] : [abstractBlock]], ' ')
  const text = withoutFloats.replace(/\\end\{document\}[\s\S]*$/u, '').replace(/\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/gu, ' ')
  const sections: ExtractedSection[] = []
  const heading = /\\(?:sub)*section\*?\s*(?:\[[^\]]*\])?\{/gu
  const marks = [...text.matchAll(heading)]
  const intro = plainTex(text.slice(0, marks[0]?.index ?? text.length))
  if (intro !== '') sections.push({ title: 'Front matter', text: intro })
  marks.forEach((mark, index) => {
    const open = mark.index + mark[0].length - 1
    const title = balanced(text, open)
    if (title === undefined) return
    const next = marks[index + 1]?.index ?? text.length
    sections.push({ title: plainTex(title.text), text: plainTex(text.slice(title.end, next)) })
  })
  return {
    format: 'tex',
    abstract: abstractBlock === undefined ? undefined : plainTex(abstractBlock.body),
    sections,
    equations,
    floats,
    contentHash: createHash('sha256').update(source).digest('hex'),
  }
}

/**
 * Read an archive end to end.
 * @param bytes - archive bytes.
 * @param limits - size and entry bounds.
 * @returns the extracted paper whose `contentHash` is the SHA-256 of the archive bytes.
 * @throws {LiteratureError} `LITERATURE_ARCHIVE_INVALID` per {@link readArchive} and {@link mainSource}.
 */
export function extractArchive(bytes: Uint8Array, limits: ArchiveLimits): ExtractedPaper {
  const paper = parseTex(mainSource(readArchive(bytes, limits)))
  return { ...paper, contentHash: createHash('sha256').update(bytes).digest('hex') }
}
