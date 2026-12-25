import { parseCsvRows } from '../src/client/database-csv.ts'
import { describe, expect, it } from 'vitest'
import { isValidElement } from 'react'
import { newBlockId, parseBlocks, parseInline, parseTable, serializeBlocks, serializeTable } from '../src/client/markdown.ts'
import { backlinksOf, buildTree, docIcon, flatten } from '../src/client/tree.ts'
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
  it('preserves empty paragraph blocks across serialize/parse round-trips', () => {
    const blocks = [
      { id: 'b0', type: 'p' as const, text: 'First line' },
      { id: 'b1', type: 'p' as const, text: '' },
      { id: 'b2', type: 'p' as const, text: '' },
      { id: 'b3', type: 'p' as const, text: 'After gaps' },
    ]
    const serialized = serializeBlocks(blocks)
    const reparsed = parseBlocks(serialized)
    expect(reparsed.map(b => [b.type, b.text])).toEqual([
      ['p', 'First line'],
      ['p', ''],
      ['p', ''],
      ['p', 'After gaps'],
    ])
  })
  it('writes callouts and toggles losslessly, preserves code fence lang and callout tone, and writes empty as nothing', () => {
    expect(serializeBlocks([{ id: 'a', type: 'callout', text: 'x' }, { id: 'b', type: 'toggle', text: 'y' }])).toBe('> [!note] x\n> [!toggle] y\n')
    expect(serializeBlocks(parseBlocks('> [!warning] Watch out\n> [!toggle] Details\n```ts\nconst x = 1\n```\n'))).toBe('> [!warning] Watch out\n> [!toggle] Details\n```ts\nconst x = 1\n```\n')
    expect(serializeBlocks([])).toBe('')
  })
  it('keeps every line of a callout inside it, apart from the quote that follows', () => {
    const text = 'First\n- point\n```ts\nconst x = 1\n```'
    const written = serializeBlocks([{ id: 'a', type: 'callout', text, tone: 'tip' }, { id: 'b', type: 'quote', text: 'said' }])
    expect(parseBlocks(written)).toEqual([
      { id: 'b0', type: 'callout', text, tone: 'tip' }, { id: 'b1', type: 'quote', text: 'said' },
    ])
  })
  it('reads callouts, tables, and linked paragraphs as editable blocks and writes them back unchanged', () => {
    const rich = '[Atlas](mention:atlas) and [plan](page:p1) and [file.md](dsh-file:f1)'
    const markdown = `> [!note] Heads up\n> plain quote\n| A | B |\n| --- | --- |\n| 1 | 2 |\n${rich}\nno link here\n`
    const blocks = parseBlocks(markdown)
    expect(blocks.map(b => b.type)).toEqual(['callout', 'quote', 'table', 'p', 'p'])
    expect(blocks[0]?.text).toBe('Heads up')
    expect(blocks[2]?.text).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |')
    expect(serializeBlocks(blocks)).toBe(markdown)
  })
  it('splits a paragraph into text and typed references including tasks and wikilinks', () => {
    expect(parseInline('a [Atlas](mention:atlas) b [n](page:p1) [[Roadmap]] [f.md](dsh-file:f1) [CAN-142](task:CAN-142) [2026-12-01](date:2026-12-01) [w](https://x.test) c')).toEqual([
      { kind: 'text', text: 'a ' }, { kind: 'mention', label: 'Atlas', target: 'atlas' }, { kind: 'text', text: ' b ' },
      { kind: 'doc', label: 'n', target: 'p1' }, { kind: 'text', text: ' ' }, { kind: 'wikilink', label: 'Roadmap', target: 'Roadmap' },
      { kind: 'text', text: ' ' }, { kind: 'file', label: 'f.md', target: 'f1' },
      { kind: 'text', text: ' ' }, { kind: 'task', label: 'CAN-142', target: 'CAN-142' },
      { kind: 'text', text: ' ' }, { kind: 'date', label: '2026-12-01', target: '2026-12-01' },
      { kind: 'text', text: ' ' }, { kind: 'link', label: 'w', target: 'https://x.test' }, { kind: 'text', text: ' c' },
    ])
    expect(parseInline('Track CAN-99 and OPS-12 today')).toEqual([
      { kind: 'text', text: 'Track ' }, { kind: 'task', label: 'CAN-99', target: 'CAN-99' },
      { kind: 'text', text: ' and ' }, { kind: 'task', label: 'OPS-12', target: 'OPS-12' }, { kind: 'text', text: ' today' },
    ])
    expect(parseBlocks('Track CAN-99\n')[0]?.type).toBe('p')
    expect(parseInline('plain')).toEqual([{ kind: 'text', text: 'plain' }])
  })
  it('splits a table into cells without its separator row', () => {
    expect(parseTable('| A | B |\n|---|:--:|\n| 1 | 2 |')).toEqual([['A', 'B'], ['1', '2']])
    const bars = [['a|b', 'c'], ['d', 'e|']]
    expect(parseTable(serializeTable(bars))).toEqual(bars)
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
  it('stops expanding below database nodes when stopAtDatabase is enabled while nesting pages and folders infinitely', () => {
    const nested = [
      doc('p1', { order: 0 }),
      doc('p2', { parent: 'p1', order: 0 }),
      doc('p3', { parent: 'p2', order: 0 }),
      doc('db1', { kind: 'db', parent: 'p3', order: 0 }),
      doc('row-doc', { parent: 'db1', order: 0 }),
      doc('row-grandchild', { parent: 'row-doc', order: 0 }),
    ]
    const full = flatten(buildTree(nested)).map(r => `${r.depth}:${r.node.doc.id}`)
    expect(full).toEqual(['0:p1', '1:p2', '2:p3', '3:db1', '4:row-doc', '5:row-grandchild'])
    const sidebar = flatten(buildTree(nested, { stopAtDatabase: true })).map(r => `${r.depth}:${r.node.doc.id}`)
    expect(sidebar).toEqual(['0:p1', '1:p2', '2:p3', '3:db1'])
  })
  it('lists backlinks of live docs only', () => {
    expect(backlinksOf(docs, 'c').map(d => d.id)).toEqual(['f'])
  })
  it('resolves named Lucide doc icons, custom glyphs, colored Lucide icons, uploaded images, and kind defaults', () => {
    expect(isValidElement(docIcon({ kind: 'page', icon: 'rocket' }, 28))).toBe(true)
    expect(isValidElement(docIcon({ kind: 'page', icon: 'icon:lucide:sparkles:purple' }, 20))).toBe(true)
    expect(isValidElement(docIcon({ kind: 'page', icon: 'icon:img:https://example.com/a.png' }, 20))).toBe(true)
    expect(docIcon({ kind: 'page', icon: '💡' }, 14)).toBe('💡')
    expect(isValidElement(docIcon({ kind: 'db' }))).toBe(true)
    expect(isValidElement(docIcon({ kind: 'folder' }))).toBe(true)
  })
  it('round-trips all Notion v7 blocks (h4, media, inline_db, linked_db, advanced) losslessly', () => {
    const md = [
      '#### Level Four',
      ':::subpage {"pageId":"p2","title":"Child"}',
      ':::page_link {"pageId":"p3","title":"Roadmap"}',
      ':::image {"url":"https://img.test/a.png","caption":"Hero"}',
      ':::video {"url":"https://youtu.be/dQw4w9WgXcQ","caption":"Demo"}',
      ':::audio {"url":"https://audio.test/a.mp3","title":"Clip"}',
      ':::file {"name":"spec.pdf","url":"https://files.test/spec.pdf","size":"12 KB","mime":"PDF"}',
      ':::bookmark {"url":"https://orsus.dev","title":"Orsus","description":"Harness"}',
      ':::inline_db {"dbId":"db1","viewKind":"table"}',
      ':::linked_db {"dbId":"db2","viewKind":"board"}',
      ':::toc {}',
      ':::math {"tex":"E = mc^2"}',
      ':::button {"label":"Add","action":"add_block","payload":"Task","targetId":""}',
      ':::breadcrumbs {}',
      ':::tabs {"active":0,"tabs":[{"id":"t1","title":"One","body":"Hello"}]}',
      ':::synced {"syncId":"s1","text":"Shared"}',
      ':::toggle_h1 {"title":"Section","body":"Details","open":true}',
      ':::toggle_h2 {"title":"Sub","body":"More","open":false}',
      ':::toggle_h3 {"title":"Minor","body":"","open":true}',
      ':::columns {"cols":["Left","Right"]}',
      ':::ai_block {"prompt":"Summarize","output":"• Point"}',
    ].join('\n') + '\n'
    const blocks = parseBlocks(md)
    expect(blocks.map(b => b.type)).toEqual([
      'h4', 'subpage', 'page_link', 'image', 'video', 'audio', 'file', 'bookmark',
      'inline_db', 'linked_db', 'toc', 'math', 'button', 'breadcrumbs', 'tabs',
      'synced', 'toggle_h1', 'toggle_h2', 'toggle_h3', 'columns', 'ai_block',
    ])
    expect(serializeBlocks(blocks)).toBe(md)
    const mathFence = parseBlocks('$$\na^2 + b^2 = c^2\n$$\n')
    expect(mathFence[0]?.type).toBe('math')
    expect(mathFence[0]?.text).toContain('a^2 + b^2 = c^2')
  })
})

describe('database CSV', () => {
  it('reads each column by its type and drops cells that do not fit', () => {
    const column = (id: string, type: string) => ({ id, name: id, type, show: true }) as never
    const schema = [column('status', 'select'), column('risk', 'select'), column('hours', 'number'), column('shipped', 'checkbox'),
      column('tags', 'multi'), column('labels', 'multi_select'), column('note2', 'text')]
    const csv = [
      'Title,Status,Risk,Hours,Shipped,Tags,Labels,Note2,Note,Unknown',
      'A,DONE,HIGH,"1,200",TRUE,a; b,c,text,hi,x',
      'B,nope,nope,many,1,;,,,,',
      'C,,,,yes,,,,,',
      'D,,,,no',
    ].join('\n')
    const base = { owner: '', date: '', area: [] }
    expect(parseCsvRows(csv, schema, 'Untitled')).toEqual([
      { ...base, title: 'A', status: 'done', risk: 'high', note: 'hi',
        values: { hours: 1200, shipped: true, tags: ['a', 'b'], labels: ['c'], note2: 'text' } },
      { ...base, title: 'B', status: 'todo', risk: 'low', values: { shipped: true } },
      { ...base, title: 'C', status: 'todo', risk: 'low', values: { shipped: true } },
      { ...base, title: 'D', status: 'todo', risk: 'low', values: { shipped: false } },
    ])
  })

  it('takes back the formula guard of exported headers and cells', () => {
    const schema = [{ id: 'formula', name: '=name', type: 'text', show: true } as never]
    const rows = parseCsvRows("'=name,Title,Note\nx,'=1+1,''-a", schema, 'Untitled')
    expect(rows).toEqual([expect.objectContaining({ title: '=1+1', note: "'-a", values: { formula: 'x' } })])
  })
})
