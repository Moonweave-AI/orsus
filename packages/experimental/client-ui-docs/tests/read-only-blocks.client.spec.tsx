// @vitest-environment jsdom
/** Special blocks of a page the member may only view: reading actions stay, every editing control is gone. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { DocsController } from '../src/client/controller.ts'
import { DocPage } from '../src/client/DocPage.tsx'
import { en } from '../src/client/locales.ts'
import { DIRECTIVE_BLOCK_TYPES } from '../src/client/markdown.ts'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
afterEach(cleanup)

const t = makeTranslate(en)
const link = 'https://example.test/a'
const directive = (type: string, payload: object): string => `:::${type} ${JSON.stringify(payload)}`

const FILLED: Readonly<Record<string, object>> = {
  subpage: { pageId: '', title: 'Child' }, page_link: { pageId: 'other', title: 'Other' },
  image: { url: `${link}.png`, caption: 'Cap' }, video: { url: 'https://youtu.be/abcdef123', caption: 'Talk' },
  audio: { url: `${link}.mp3`, title: 'Song' }, file: { name: 'a.pdf', url: `${link}.pdf`, size: '1 KB', mime: 'PDF' },
  bookmark: { url: link, title: 'Site', description: '' }, embed: { url: 'https://youtu.be/abcdef123' },
  mermaid: { code: 'graph TD\n A-->B', mode: 'split' }, inline_db: { dbId: '', viewKind: 'table' }, linked_db: { dbId: '', viewKind: 'table' },
  math: { tex: 'x' }, button: { label: 'Run', action: 'add_block', payload: 'x', targetId: '' },
  tabs: { active: 0, tabs: [{ id: 't1', title: 'One', body: 'a' }, { id: 't2', title: 'Two', body: 'b' }] },
  synced: { syncId: 's1', text: 'shared' }, toggle_h1: { title: 'H', body: 'b', open: true },
  toggle_h2: { title: 'H', body: 'b', open: true }, toggle_h3: { title: 'H', body: 'b', open: true },
  columns: { cols: ['a', 'b'] }, ai_block: { preset: 'summary', prompt: '', output: 'Answer' },
}

const CASES: readonly (readonly [string, string])[] = [
  ...DIRECTIVE_BLOCK_TYPES.flatMap(type => [
    [type, directive(type, FILLED[type] ?? {})] as const,
    [`empty ${type}`, directive(type, {})] as const,
  ]),
  ['table', '| A | B |\n| --- | --- |\n| 1 | 2 |'],
  ['code', '```ts\nconst a = 1\n```'],
  ['empty code', '```\n```'],
  ['callout', '> [!note] Read me'],
  ['toggle', '<details><summary>Sum</summary>\n\nBody\n\n</details>'],
]

const EDITS = [
  'block.clear', 'block.configure', 'block.apply', 'block.tabs.add', 'block.tabs.remove', 'block.columns.add',
  'block.columns.remove', 'block.ai.generate', 'block.ai.insert', 'block.code.edit', 'block.db.createInline',
  'block.bookmark.refresh', 'block.synced.linkExisting', 'table.addRow', 'table.addCol', 'table.deleteRow',
] as const

const WRITABLE = 'input:not([readonly]):not([disabled]):not([type="checkbox"]), textarea:not([readonly]), select:not([disabled]),'
  + ' [contenteditable="true"], [contenteditable="plaintext-only"], [role="separator"][aria-orientation]'

describe('special blocks on a view-only page', () => {
  it.each(CASES)('%s offers no editing and writes nothing', (_name, markdown) => {
    const page = doc('plan')
    const fake = fakeStore([page, doc('other', { title: 'Other' })])
    const commands = new DocsController(fake.store as never, { getSnapshot: () => [], subscribe: () => () => undefined })
    const edit = vi.spyOn(commands, 'edit')
    const { container } = render(<DocPage
      t={t} lang="en" now={0} commands={commands} doc={page} docs={[page, doc('other', { title: 'Other' })]}
      comments={[]} people={[]} onOpen={vi.fn()}
      body={{ id: 'plan', status: 'ready', text: markdown, headRevisionId: 'h', epoch: 1, access: 'view' }}
    />)
    const editor = container.querySelector('[data-be-row]')?.parentElement ?? container
    expect([...editor.querySelectorAll(WRITABLE)].map(node => node.outerHTML.slice(0, 120))).toEqual([])
    for (const key of EDITS) expect(screen.queryByRole('button', { name: en[key] })).toBeNull()
    for (const button of editor.querySelectorAll('button')) fireEvent.click(button)
    for (const cell of editor.querySelectorAll('[role="cell"], [role="columnheader"]')) fireEvent.click(cell)
    expect(editor.querySelector('[role="cell"] input')).toBeNull()
    expect(edit).not.toHaveBeenCalled()
    // `getSyncedBlock` is the one read that goes through an action.
    expect(fake.store.act.mock.calls.map(call => call[0]).filter(action => action !== 'getSyncedBlock')).toEqual([])
  })

  it('keeps a to-do inside a column unwritten when a viewer ticks it', () => {
    const page = doc('plan')
    const fake = fakeStore([page])
    const commands = new DocsController(fake.store as never, { getSnapshot: () => [], subscribe: () => () => undefined })
    const edit = vi.spyOn(commands, 'edit')
    render(<DocPage
      t={t} lang="en" now={0} commands={commands} doc={page} docs={[page]} comments={[]} people={[]} onOpen={vi.fn()}
      body={{ id: 'plan', status: 'ready', text: directive('columns', { cols: ['- [ ] step', 'b'] }), headRevisionId: 'h', epoch: 1,
        access: 'view' }}
    />)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(edit).not.toHaveBeenCalled()
    expect(fake.store.act).not.toHaveBeenCalled()
  })

  it('leaves a column as it was when a block is dropped after the page became view-only during the drag', () => {
    const page = doc('plan')
    const fake = fakeStore([page])
    const commands = new DocsController(fake.store as never, { getSnapshot: () => [], subscribe: () => () => undefined })
    const edit = vi.spyOn(commands, 'edit')
    const text = directive('columns', { cols: ['- first\n- second', 'b'] })
    const shown = (access?: 'view') => <DocPage
      t={t} lang="en" now={0} commands={commands} doc={page} docs={[page]} comments={[]} people={[]} onOpen={vi.fn()}
      body={{ id: 'plan', status: 'ready', text, headRevisionId: 'h', epoch: 1, ...access === undefined ? {} : { access } }} />
    const view = render(shown())
    const column = view.container.querySelector<HTMLElement>('[data-nested-editor]')!
    const rows = (): HTMLElement[] => [...column.querySelectorAll<HTMLElement>('[data-be-row]')]
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' }
    fireEvent.dragStart(rows()[0]!.querySelector('[draggable="true"]')!, { dataTransfer })

    view.rerender(shown('view'))
    fireEvent.dragOver(rows()[1]!, { clientY: 10 })
    fireEvent.drop(rows()[1]!)

    expect(rows().map(row => row.textContent)).toEqual(['•first', '•second'])
    expect(edit).not.toHaveBeenCalled()
  })
})
