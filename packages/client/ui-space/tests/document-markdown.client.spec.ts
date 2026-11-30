import { expect, it } from 'vitest'
import { documentMarkdown } from '../src/client/document-markdown.ts'

it('exports typed blocks as Markdown without flattening structural markers or explicit empty paragraphs', () => {
  expect(documentMarkdown([
    { id: 'h', type: 'heading', level: 2, text: 'Section' },
    { id: 'first', type: 'paragraph', text: 'First paragraph' },
    { id: 'blank', type: 'paragraph', text: '' },
    { id: 'second', type: 'paragraph', text: 'Second paragraph' },
    { id: 'parent', type: 'list', ordered: true, text: 'Parent' },
    { id: 'child', type: 'todo', checked: true, indent: 1, text: 'Child' },
    { id: 'quote', type: 'callout', tone: 'info', text: 'Quote', children: [
      { id: 'quote-child', type: 'paragraph', text: 'Another quoted paragraph' },
    ] },
    { id: 'table', type: 'table', rows: [['Name', 'Value'], ['Alpha', '42']] },
  ])).toMatchInlineSnapshot(`
    "## Section

    First paragraph



    Second paragraph

    1. Parent
        - [x] Child

    > Quote
    >
    > Another quoted paragraph

    | Name | Value |
    | --- | --- |
    | Alpha | 42 |"
  `)
})

it('exports code containing fence markers without closing the literal body early', () => {
  expect(documentMarkdown([{ id: 'code', type: 'code', language: 'markdown', text: '```text\nbefore\n\nafter  \n```' }]))
    .toBe('````markdown\n```text\nbefore\n\nafter  \n```\n````')
})

it('exports multiline quotes with empty lines and databaseView references', () => {
  expect(documentMarkdown([
    { id: 'q', type: 'quote', text: 'first\n\nsecond' },
    { id: 'db', type: 'databaseView', databasePageId: 'db-1' } as never,
  ])).toBe('> first\n>\n> second\n\n[[db-1]]')
})
