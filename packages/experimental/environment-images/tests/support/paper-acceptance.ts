/** Acceptance checks shared by the real image run and its assertion regression tests. */
import assert from 'node:assert/strict'
import type { ParsedDocument, ParsedManifest } from '../../src/index.ts'
import { PAPER } from './pdf-fixtures.ts'

/**
 * Compare the fixture's two expressions within their respective Markdown math delimiters.
 * @param markdown - parsed output from the engine.
 */
export function checkPaperMath(markdown: string): void {
  const display = /(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g
  const inline = /(?<![\\$])\$(?!\$)([^$\n]+?)(?<!\\)\$(?!\$)/g
  const normalize = (expression: string): string => expression
    .replace(/\\(?:cdot|times)/g, '')
    .replace(/\\(?:mathrm|mathit|text)\b/g, '')
    .replace(/[\s{}]/g, '')
  const displayMath = [...markdown.matchAll(display)].map(match => normalize(match[1]!))
  const inlineMath = [...markdown.replace(display, '').matchAll(inline)].map(match => normalize(match[1]!))
  assert(displayMath.includes(normalize(PAPER.equation)), 'the display equation must occur inside $$ delimiters')
  assert(inlineMath.includes(normalize(PAPER.inlineEquation)), 'the inline equation must occur inside single $ delimiters')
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
