import { describe, expect, it } from 'vitest'
import { newBlockId, parseBlocks, parseInline, parseTable, serializeBlocks } from '../src/client/markdown.ts'
import { backlinksOf, buildTree, flatten } from '../src/client/tree.ts'
import type { DocEntity } from '../src/client/types.ts'

const doc = (id: string, over: Partial<DocEntity> = {}): DocEntity => ({
  id, rev: 1, title: id, kind: 'page', parent: null, order: 0, updated: 0, headRevisionId: null,
  mentions: { tasks: [], files: [], docs: [] }, shares: [], ...over,
} as DocEntity)

describe('markdown blocks', () => {
  const source = '# Title\n\nText line\n- item\n1. one\n- [x] done\n- [ ] open\n> quoted\n---\n```\ncode\nmore\n```\n## Two\n### Three\n'
  it('parses every supported block with stable ids', () => {
    const blocks = parseBlocks(source)
    expect(blocks.map(b => b.type)).toEqual(['h1', 'p', 'bullet', 'num', 'todo', 'todo', 'quote', 'divider', 'code', 'h2', 'h3'])
    expect(blocks[8]?.text).toBe('code\nmore')
    expect(blocks[4]?.checked).toBe(true)
    expect(blocks[5]?.checked).toBe(false)
    expect(blocks[0]?.id).toBe('b0')
  })
  it('round trips text', () => {
    expect(serializeBlocks(parseBlocks(source))).toBe(source.replace('\n\n', '\n'))
  })
  it('writes callouts as note quotes and an empty page as nothing', () => {
    expect(serializeBlocks([{ id: 'a', type: 'callout', text: 'x' }, { id: 'b', type: 'toggle', text: 'y' }])).toBe('> [!note] x\ny\n')
    expect(serializeBlocks([])).toBe('')
  })
  it('reads callouts, tables, and linked paragraphs and writes them back unchanged', () => {
    const rich = '[Atlas](mention:atlas) and [plan](page:p1) and [file.md](dsh-file:f1)'
    const markdown = `> [!note] Heads up\n> plain quote\n| A | B |\n| --- | --- |\n| 1 | 2 |\n${rich}\nno link here\n`
    const blocks = parseBlocks(markdown)
    expect(blocks.map(b => b.type)).toEqual(['callout', 'quote', 'table', 'rich', 'p'])
    expect(blocks[0]?.text).toBe('Heads up')
    expect(blocks[2]?.text).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |')
    expect(serializeBlocks(blocks)).toBe(markdown)
  })
  it('splits a paragraph into text and typed references', () => {
    expect(parseInline('a [Atlas](mention:atlas) b [n](page:p1) [f.md](dsh-file:f1) [w](https://x.test) c')).toEqual([
      { kind: 'text', text: 'a ' }, { kind: 'mention', label: 'Atlas', target: 'atlas' }, { kind: 'text', text: ' b ' },
      { kind: 'doc', label: 'n', target: 'p1' }, { kind: 'text', text: ' ' }, { kind: 'file', label: 'f.md', target: 'f1' },
      { kind: 'text', text: ' ' }, { kind: 'link', label: 'w', target: 'https://x.test' }, { kind: 'text', text: ' c' },
    ])
    expect(parseInline('plain')).toEqual([{ kind: 'text', text: 'plain' }])
  })
  it('splits a table into cells without its separator row', () => {
    expect(parseTable('| A | B |\n|---|:--:|\n| 1 | 2 |')).toEqual([['A', 'B'], ['1', '2']])
  })
  it('creates distinct ids', () => {
    expect(newBlockId()).not.toBe(newBlockId())
  })
})

describe('doc tree', () => {
  const docs = [doc('a', { order: 1 }), doc('b', { order: 0 }), doc('c', { parent: 'a' }), doc('d', { parent: 'gone' }), doc('e', { parent: 'a', trashed: true }),
    doc('f', { mentions: { tasks: [], files: [], docs: ['c'] } })]
  it('orders siblings, hoists orphans and hides trash', () => {
    const tree = buildTree(docs)
    expect(tree.map(n => n.doc.id)).toEqual(['b', 'd', 'f', 'a'])
    expect(flatten(tree).map(r => `${r.depth}:${r.node.doc.id}`)).toEqual(['0:b', '0:d', '0:f', '0:a', '1:c'])
    expect(flatten(tree).find(r => r.node.doc.id === 'c')?.parents.map(p => p.doc.id)).toEqual(['a'])
  })
  it('lists backlinks of live docs only', () => {
    expect(backlinksOf(docs, 'c').map(d => d.id)).toEqual(['f'])
  })
})
