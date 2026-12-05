import { expect, it, vi } from 'vitest'
import { checkPaperMath, checkPaperTables } from './support/paper-acceptance.ts'
import { PAPER } from './support/pdf-fixtures.ts'

it('rejects plain formula text and requires distinct display and inline math', () => {
  expect(() =>{  checkPaperMath('E = m c^2. Let x^2 denote the squared distance.') }).toThrow(/display equation/)
  expect(() =>{  checkPaperMath('$$E = m c^{2}$$\n\nLet x^2 denote the squared distance.') }).toThrow(/inline equation/)
  expect(() =>{  checkPaperMath('$$E = m c^{2}$$\n\n$$x^2$$') }).toThrow(/inline equation/)
  expect(() =>{  checkPaperMath('$$E = m c^{2}$$\n\nLet $x^{2}$ denote the squared distance.') }).not.toThrow()
})

it('accepts olmOCR Markdown without a table and still requires CPU parser CSVs', async () => {
  const output = { dir: '/parsed', markdown: '/parsed/document.md', manifest: '/parsed/manifest.json', figures: 0, tables: 0, references: null, citations: null }
  const manifest = {
    files: [{ role: 'markdown' as const, path: 'document.md', sha256: '0'.repeat(64), bytes: 95 }],
  }
  const readTable = vi.fn()
  await checkPaperTables({ engine: 'olmocr', output }, manifest, readTable)
  expect(readTable).not.toHaveBeenCalled()
  await expect(checkPaperTables({ engine: 'docling', output }, manifest, readTable)).rejects.toThrow(/must publish a table CSV/)
  const withTable = { files: [...manifest.files, { role: 'table' as const, path: 'tables/table-0001.csv', sha256: 'a'.repeat(64), bytes: 95 }] }
  readTable.mockResolvedValue([PAPER.tableHeader, ...PAPER.tableRows].map(row => row.join(',')).join('\n'))
  await checkPaperTables({ engine: 'docling', output: { ...output, tables: 1 } }, withTable, readTable)
  expect(readTable).toHaveBeenCalledExactlyOnceWith('tables/table-0001.csv')
})
