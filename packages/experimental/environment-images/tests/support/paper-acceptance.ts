/** Acceptance checks shared by the real image run and its assertion regression tests. */
import assert from 'node:assert/strict'
import type { ParsedDocument, ParsedManifest } from '../../src/index.ts'
import { PAPER } from './pdf-fixtures.ts'

interface FenceState {
  readonly char: '`' | '~'
  readonly length: number
}

function isClosingFence(line: string, fence: FenceState): boolean {
  let index = 0
  while (index < 3 && index < line.length && line[index] === ' ') index += 1
  let count = 0
  while (index < line.length && line[index] === fence.char) {
    count += 1
    index += 1
  }
  if (count < fence.length) return false
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) index += 1
  return index === line.length
}

function stripInlineCodeSpans(text: string): string {
  let result = ''
  let index = 0
  while (index < text.length) {
    if (text[index] === '\\' && index + 1 < text.length) {
      result += text.slice(index, index + 2)
      index += 2
      continue
    }
    if (text[index] === '`') {
      let runEnd = index
      while (runEnd < text.length && text[runEnd] === '`') runEnd += 1
      const runLength = runEnd - index
      let scan = runEnd
      let closeEnd = -1
      while (scan < text.length) {
        if (text[scan] === '`') {
          let end = scan
          while (end < text.length && text[end] === '`') end += 1
          if (end - scan === runLength) {
            closeEnd = end
            break
          }
          scan = end
        } else {
          scan += 1
        }
      }
      if (closeEnd !== -1) {
        result += ' '
        index = closeEnd
        continue
      }
      result += text.slice(index, runEnd)
      index = runEnd
      continue
    }
    result += text[index]!
    index += 1
  }
  return result
}

function stripMarkdownCode(markdown: string): string {
  const lines = markdown.split(/\r?\n/)
  const proseLines: string[] = []
  let fence: FenceState | undefined
  for (const line of lines) {
    if (fence !== undefined) {
      if (isClosingFence(line, fence)) {
        fence = undefined
        proseLines.push('')
      }
      continue
    }
    const backtick = /^ {0,3}(`{3,})[^`]*$/.exec(line)
    if (backtick !== null) {
      fence = { char: '`', length: backtick[1]!.length }
      proseLines.push('')
      continue
    }
    const tilde = /^ {0,3}(~{3,}).*$/.exec(line)
    if (tilde !== null) {
      fence = { char: '~', length: tilde[1]!.length }
      proseLines.push('')
      continue
    }
    proseLines.push(line)
  }
  return proseLines
    .join('\n')
    .split(/\n[ \t]*\n/)
    .map(stripInlineCodeSpans)
    .join('\n\n')
}

/**
 * Compare the fixture's two expressions within their respective Markdown math delimiters, ignoring fenced code blocks
 * (backtick and tilde fences) and inline code spans so code examples never pass as rendered LaTeX math.
 * @param markdown - parsed output from a math-capable engine (`docling`, `mineru`, or `olmocr`).
 */
export function checkPaperMath(markdown: string): void {
  const prose = stripMarkdownCode(markdown)
  const display = /(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g
  const inline = /(?<![\\$])\$(?!\$)([^$\n]+?)(?<!\\)\$(?!\$)/g
  const normalize = (expression: string): string => expression
    .replace(/\\(?:cdot|times)/g, '')
    .replace(/\\(?:mathrm|mathit|text)\b/g, '')
    .replace(/[\s{}]/g, '')
  const displayMath = [...prose.matchAll(display)].map(match => normalize(match[1]!))
  const inlineMath = [...prose.replace(display, '').matchAll(inline)].map(match => normalize(match[1]!))
  assert(displayMath.includes(normalize(PAPER.equation)), 'the display equation must occur inside $$ delimiters')
  assert(inlineMath.includes(normalize(PAPER.inlineEquation)), 'the inline equation must occur inside single $ delimiters')
}

/** Bibliographic reference fields written to `references.json` by the GROBID adapter. */
export interface GrobidReference {
  readonly id: string | null
  readonly title: string | null
  readonly authors: readonly string[]
  readonly venue: string | null
  readonly year: number | null
  readonly volume: string | null
  readonly issue: string | null
  readonly pages: string | null
}

/** In-text citation fields written to `references.json` by the GROBID adapter. */
export interface GrobidCitation {
  readonly refId: string
  readonly marker: string
  readonly context: string
  readonly section: string | null
}

/** Structured bibliography payload written to `references.json` by the GROBID adapter. */
export interface GrobidReferencesDocument {
  readonly references: readonly GrobidReference[]
  readonly citations: readonly GrobidCitation[]
}

/**
 * Verify GROBID's metadata, section, bibliography, citation, and TEI-fidelity acceptance checks on the born-digital
 * fixture. GROBID is metadata/citation/TEI-first and emits formulas as plain text rather than LaTeX math delimiters.
 * @param parsed - the tool summary returned by `parse_document`.
 * @param manifest - the published file inventory.
 * @param markdown - parsed `document.md` text.
 * @param references - parsed `references.json` payload.
 */
export function checkGrobidPaper(
  parsed: Pick<ParsedDocument, 'engine' | 'output'>,
  manifest: Pick<ParsedManifest, 'files'>,
  markdown: string,
  references: GrobidReferencesDocument,
): void {
  assert.equal(parsed.engine, 'grobid', 'checkGrobidPaper applies only to the grobid engine')
  assert(markdown.includes(`# ${PAPER.title}`), 'GROBID must emit the paper title as a level-1 heading')
  assert(markdown.includes('Ada Example, Ben Sample'), 'GROBID must preserve the paper authors from TEI header metadata')
  assert(markdown.includes('## Abstract'), 'GROBID must emit an Abstract heading')
  assert(markdown.includes(PAPER.abstract), 'GROBID must preserve the abstract text')
  assert(markdown.includes('## 1 Introduction'), 'GROBID must preserve numbered TEI section headings')
  assert(markdown.includes(PAPER.introduction), 'GROBID must preserve the introduction paragraph')
  const squash = (text: string): string => text.replace(/[\s\\{}]+/g, '')
  assert(squash(markdown).includes(squash(PAPER.equation)), 'GROBID must retain the plain-text equation')
  const refFile = manifest.files.find(file => file.role === 'references')
  assert(refFile !== undefined && refFile.path === 'references.json', 'GROBID manifest must publish references.json with role references')
  assert.equal(parsed.output.references, references.references.length, 'reference count must match references.json')
  assert.equal(parsed.output.citations, references.citations.length, 'citation count must match references.json')
  assert(references.references.length >= 1, 'GROBID must extract at least one bibliographic reference')
  const fiedler = references.references.find(entry => entry.title === 'Algebraic connectivity of graphs')
  assert(fiedler !== undefined, 'GROBID must extract the reference title')
  assert(fiedler.id !== null && fiedler.id.length > 0, 'GROBID reference must carry a TEI xml:id')
  assert(fiedler.authors.some(author => author.includes('Fiedler')), 'GROBID must extract the reference author')
  assert.equal(fiedler.year, 1973, 'GROBID must extract the reference publication year')
  assert(fiedler.venue !== null && squash(fiedler.venue).includes('CzechoslovakMathematicalJournal'), 'GROBID must extract the reference venue')
  assert.equal(fiedler.volume, '23', 'GROBID must extract the reference volume')
  assert.equal(fiedler.issue, '2', 'GROBID must extract the reference issue')
  assert.equal(fiedler.pages, '298-305', 'GROBID must extract the reference page range')
  assert(references.citations.length >= 1, 'GROBID must extract at least one in-text citation')
  const linked = references.citations.find(citation => citation.refId === fiedler.id)
  assert(linked !== undefined, 'GROBID must link the in-text citation refId to the bibliography entry')
  assert.equal(linked.marker, '[1]', 'GROBID must preserve the citation marker')
  assert(linked.context.includes('graph partitioning'), 'GROBID must preserve the citation sentence context')
  assert.equal(linked.section, 'Introduction', 'GROBID must attribute the citation to its TEI section')
}

/**
 * Check the table files promised by this engine and compare the extracted table to the fixture.
 * @param parsed - the tool summary.
 * @param manifest - the published file inventory.
 * @param readTable - reads a CSV by its manifest-relative path.
 */
export async function checkPaperTables(
  parsed: Pick<ParsedDocument, 'engine' | 'output'>,
  manifest: Pick<ParsedManifest, 'files'>,
  readTable: (path: string) => Promise<string>,
): Promise<void> {
  const csv = manifest.files.filter(file => file.role === 'table')
  assert.equal(parsed.output.tables, csv.length, 'table count must match the manifest')
  if (parsed.engine === 'olmocr') {
    assert.equal(csv.length, 0, 'olmOCR only publishes Markdown')
    return
  }
  const first = csv[0]
  assert(first !== undefined, 'the engine must publish a table CSV')
  const table = (await readTable(first.path)).replace(/[\s\\{}]+/g, '')
  for (const row of [PAPER.tableHeader, ...PAPER.tableRows]) {
    assert(table.includes(row.join(',')), `table CSV must contain ${row.join(',')}`)
  }
}
