import { describe, expect, it } from 'vitest'
import { parseMarkdownTable, serializeMarkdownTable } from '../src/client/markdown-table.ts'

describe('math-aware Markdown tables', () => {
  it('retains literal math pipes and Markdown formatting at original Unicode source offsets', () => {
    const source = '| 📐 Quantity | $|AB|$ and **length** |\n| --- | --- |\n| 中文 | $\\left|x\\right| + |y|$ |'
    const table = parseMarkdownTable(source)
    expect(table).toEqual({ rows: [['📐 Quantity', '$|AB|$ and **length**'], ['中文', '$\\left|x\\right| + |y|$']],
      endLine: 3, endOffset: source.length })
    expect(parseMarkdownTable(serializeMarkdownTable(table!.rows))?.rows).toEqual(table?.rows)
  })

  it('does not treat unmatched dollars, escaped dollars or math-looking code as mathematics', () => {
    expect(parseMarkdownTable('| Name | $|AB| |\n| --- | --- |')).toBeNull()
    expect(parseMarkdownTable('| Name | \\$|AB|\\$ |\n| --- | --- |')).toBeNull()
    expect(parseMarkdownTable('| Name | `$|AB|$` |\n| --- | --- |')).toBeNull()
    expect(parseMarkdownTable('| Name | `$\\|AB\\|$` |\n| --- | --- |')?.rows)
      .toEqual([['Name', '`$\\|AB\\|$`']])
  })

  it('escapes only nonmath cell delimiters without accumulating escapes on repeated round trips', () => {
    const rows = [['Math', 'Literal'], ['$$|x|$$', 'A \\| B']]
    const markdown = serializeMarkdownTable(rows)
    expect(markdown).toContain('$$|x|$$')
    expect(markdown).toContain('A \\| B')
    expect(serializeMarkdownTable(parseMarkdownTable(markdown)!.rows)).toBe(markdown)
    expect(parseMarkdownTable(serializeMarkdownTable([['Name', 'A | B']]))?.rows).toEqual([['Name', 'A \\| B']])
  })
})
