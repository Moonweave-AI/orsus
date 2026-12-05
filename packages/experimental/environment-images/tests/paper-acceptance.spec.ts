import { expect, it, vi } from 'vitest'
import { checkGrobidPaper, checkPaperMath, checkPaperTables, type GrobidReferencesDocument } from './support/paper-acceptance.ts'
import { PAPER } from './support/pdf-fixtures.ts'

it('rejects plain formula text and requires distinct display and inline math', () => {
  expect(() => { checkPaperMath('E = m c^2. Let x^2 denote the squared distance.') }).toThrow(/display equation/)
  expect(() => { checkPaperMath('$$E = m c^{2}$$\n\nLet x^2 denote the squared distance.') }).toThrow(/inline equation/)
  expect(() => { checkPaperMath('$$E = m c^{2}$$\n\n$$x^2$$') }).toThrow(/inline equation/)
  expect(() => { checkPaperMath('$$E = m c^{2}$$\n\nLet $x^{2}$ denote the squared distance.') }).not.toThrow()
})

it('ignores math delimiters inside fenced code blocks and inline code spans', () => {
  const backtickFence = '```latex\n$$E = m c^2$$\n\nLet $x^2$ denote the squared distance.\n```'
  expect(() => { checkPaperMath(backtickFence) }).toThrow(/display equation/)

  const tildeFence = '~~~tex\n$$E = m c^2$$\n\nLet $x^2$ denote the squared distance.\n~~~'
  expect(() => { checkPaperMath(tildeFence) }).toThrow(/display equation/)

  const nestedFence = '````markdown\n```\n$$E = m c^2$$\n```\nLet $x^2$ denote the squared distance.\n````'
  expect(() => { checkPaperMath(nestedFence) }).toThrow(/display equation/)

  const unclosedFence = '```\n$$E = m c^2$$\n$x^2$'
  expect(() => { checkPaperMath(unclosedFence) }).toThrow(/display equation/)

  const inlineCodeDisplay = '`$$E = m c^2$$`\n\nLet $x^2$ denote the squared distance.'
  expect(() => { checkPaperMath(inlineCodeDisplay) }).toThrow(/display equation/)

  const inlineCodeBoth = '$$E = m c^2$$\n\nLet `$x^2$` and `` `\\(x^2\\)` `` denote the squared distance.'
  expect(() => { checkPaperMath(inlineCodeBoth) }).toThrow(/inline equation/)

  const fencedDisplayWithProseInline = '```sh\n$$E = m c^2$$\n```\n\nLet $x^2$ denote the squared distance.'
  expect(() => { checkPaperMath(fencedDisplayWithProseInline) }).toThrow(/display equation/)

  const proseDisplayWithFencedInline = '$$E = m c^2$$\n\n~~~\n$x^2$\n~~~'
  expect(() => { checkPaperMath(proseDisplayWithFencedInline) }).toThrow(/inline equation/)

  const adjacentCodeDoesNotMergeDollars = '$`a`$E = m c^2$`b`$\n\nLet $x^2$ denote the squared distance.'
  expect(() => { checkPaperMath(adjacentCodeDoesNotMergeDollars) }).toThrow(/display equation/)

  const proseMathAlongsideCode = [
    '```sh',
    'echo "$HOME" && echo "\\(not math\\)"',
    '```',
    '',
    '~~~latex',
    '$$a + b = c$$',
    '~~~',
    '',
    'Run `echo $PATH` before computing:',
    '',
    '$$E = m c^{2}$$',
    '',
    'Let $x^{2}$ denote the squared distance (not `$y^2$`).',
  ].join('\n')
  expect(() => { checkPaperMath(proseMathAlongsideCode) }).not.toThrow()

  const escapedAndUnclosedBackticks = '\\`$$E = m c^2$$\\`\n\nAn unclosed `backtick before $x^2$.'
  expect(() => { checkPaperMath(escapedAndUnclosedBackticks) }).not.toThrow()
})

it('enforces metadata, section, bibliography, and citation TEI fidelity for GROBID', () => {
  const markdown = [
    `# ${PAPER.title}`,
    '',
    'Ada Example, Ben Sample',
    '',
    '## Abstract',
    '',
    PAPER.abstract,
    '',
    '## 1 Introduction',
    '',
    PAPER.introduction,
    '',
    `2 Bound ${PAPER.equation} ${PAPER.equationNumber}`,
  ].join('\n')
  const references: GrobidReferencesDocument = {
    references: [{
      id: 'b0',
      title: 'Algebraic connectivity of graphs',
      authors: ['M Fiedler'],
      venue: 'Czechoslovak Mathematical Journal',
      year: 1973,
      volume: '23',
      issue: '2',
      pages: '298-305',
    }],
    citations: [{
      refId: 'b0',
      marker: '[1]',
      context: PAPER.introduction,
      section: 'Introduction',
    }],
  }
  const output = { dir: '/parsed', markdown: '/parsed/document.md', manifest: '/parsed/manifest.json', figures: 0, tables: 1, references: 1, citations: 1 }
  const manifest = {
    files: [
      { role: 'markdown' as const, path: 'document.md', sha256: '0'.repeat(64), bytes: markdown.length },
      { role: 'references' as const, path: 'references.json', sha256: '1'.repeat(64), bytes: 200 },
    ],
  }

  expect(() => { checkGrobidPaper({ engine: 'grobid', output }, manifest, markdown, references) }).not.toThrow()
  expect(() => { checkGrobidPaper({ engine: 'docling', output }, manifest, markdown, references) }).toThrow(/applies only to the grobid engine/)
  expect(() => { checkGrobidPaper({ engine: 'grobid', output }, manifest, markdown.replace('Ada Example, Ben Sample', ''), references) }).toThrow(/authors/)
  expect(() => { checkGrobidPaper({ engine: 'grobid', output }, manifest, markdown.replace('## 1 Introduction', 'Introduction'), references) }).toThrow(/section headings/)
  expect(() => {
    checkGrobidPaper({ engine: 'grobid', output }, manifest, markdown, {
      ...references,
      citations: [{ ...references.citations[0]!, refId: 'b999' }],
    })
  }).toThrow(/link the in-text citation/)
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
