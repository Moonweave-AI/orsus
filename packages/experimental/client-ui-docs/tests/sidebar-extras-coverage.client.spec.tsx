/** The sidebar page tree, the property list, a database row's lower sections and the agent change review. */
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Type } from 'lucide-react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { AgentChangeBar, changeSegments } from '../src/client/AgentChanges.tsx'
import { DocsController, type DocsModel } from '../src/client/controller.ts'
import { DocsSidebar, type DocsSidebarProps } from '../src/client/DocsSidebar.tsx'
import { en } from '../src/client/locales.ts'
import { PropsPopover } from '../src/client/PropsPopover.tsx'
import { RowExtras, type RowExtrasProps } from '../src/client/RowExtras.tsx'
import type { DocEntity, Person } from '../src/client/types.ts'
import { comment, doc, fakeStore } from './store.support.client.ts'

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana', kind: 'human', self: true },
  { id: 'scout', name: 'Scout', kind: 'agent', self: false },
]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

afterEach(() => { cleanup(); localStorage.clear() })

function setup(docs: readonly DocEntity[], comments: Parameters<typeof fakeStore>[1] = []) {
  const fake = fakeStore(docs, comments)
  const commands = new DocsController(fake.store as never, peopleSource)
  return { fake, commands }
}

describe('sidebar page tree', () => {
  const docs = [
    doc('folder', { title: 'Folder', kind: 'folder', order: 1 }),
    doc('inside', { title: 'Inside', parent: 'folder', order: 1 }),
    doc('page', { title: 'Page', order: 2, fav: true }),
    doc('file', { title: 'File', order: 3 }),
    doc('database', { title: 'Database', kind: 'db', order: 4 }),
  ]

  function mount(over: Partial<DocsSidebarProps> = {}, list: readonly DocEntity[] = docs) {
    const { fake, commands } = setup(list)
    const onSelectPanel = vi.fn()
    const dismissDrawer = vi.fn()
    const useModel = <T,>(select: (model: DocsModel) => T): T =>
      select(useSyncExternalStore(l => commands.source.subscribe(l), () => commands.source.getSnapshot()))
    const view = render(
      <DocsSidebar wide t={t} commands={commands} useModel={useModel} usePanel={select => select({ activePanelId: null })}
        onSelectPanel={onSelectPanel} dismissDrawer={dismissDrawer} {...over} />,
    )
    return { fake, commands, view, onSelectPanel, dismissDrawer }
  }
  const item = (name: string): HTMLElement =>
    screen.getAllByRole('treeitem').find(el => el.textContent === name)!
  const more = async (title: string, action: string): Promise<void> => {
    fireEvent.click(within(item(title)).getByRole('button', { name: en['sidebar.more'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: action }))
  }

  it('marks a row\'s actions only while their menu is open', async () => {
    mount()
    const trigger = screen.getAllByRole('button', { name: en['sidebar.more'] })[0]!
    const actions = trigger.closest('span[class*="sideActs"]') as HTMLElement
    expect(actions.hasAttribute('data-menu-open')).toBe(false)
    fireEvent.click(trigger)
    await vi.waitFor(() => { expect(actions.hasAttribute('data-menu-open')).toBe(true) })
    fireEvent.click(trigger)
    await vi.waitFor(() => { expect(actions.hasAttribute('data-menu-open')).toBe(false) })
  })

  it('renders nothing on the icon rail', () => {
    const { view } = mount({ wide: false })
    expect(view.container.textContent).toBe('')
  })

  it('survives the sidebar folding to the icon rail and opening again', () => {
    const { commands, view } = mount()
    const sidebar = (wide: boolean) => (
      <DocsSidebar wide={wide} t={t} commands={commands} usePanel={select => select({ activePanelId: null })}
        useModel={<T,>(select: (model: DocsModel) => T): T =>
          select(useSyncExternalStore(l => commands.source.subscribe(l), () => commands.source.getSnapshot()))}
        onSelectPanel={vi.fn()} dismissDrawer={vi.fn()} />
    )
    view.rerender(sidebar(false))
    expect(view.container.textContent).toBe('')
    view.rerender(sidebar(true))
    expect(screen.getAllByRole('treeitem').length).toBeGreaterThan(0)
  })

  it('leaves the tree closed for an open page the tree does not list', () => {
    const list = [...docs, doc('row-page', { title: 'Row page', parent: 'database' })]
    const { commands } = mount({ usePanel: select => select({ activePanelId: 'docs' }) }, list)
    act(() => { commands.select('row-page') })
    expect(screen.queryByRole('treeitem', { selected: true })).toBeNull()
    expect(item('Folder').getAttribute('aria-expanded')).toBe('false')
  })

  it('moves between rows and discloses folders with the keyboard', () => {
    const { onSelectPanel, dismissDrawer, commands } = mount()
    const folder = item('Folder')
    folder.focus()
    fireEvent.keyDown(folder, { key: 'ArrowRight' })
    expect(folder.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(folder, { key: 'ArrowRight' })
    fireEvent.keyDown(folder, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('Inside'))
    fireEvent.keyDown(item('Inside'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(folder)
    fireEvent.keyDown(folder, { key: 'ArrowLeft' })
    expect(folder.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(folder, { key: 'ArrowLeft' })
    fireEvent.keyDown(folder, { key: 'x' })
    fireEvent.keyDown(within(folder).getByRole('button', { name: en['sidebar.more'] }), { key: 'Enter' })
    expect(onSelectPanel).not.toHaveBeenCalled()
    fireEvent.keyDown(folder, { key: ' ' })
    expect(folder.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(item('Page'), { key: 'Enter' })
    expect(commands.ui.getSnapshot().docId).toBe('page')
    expect(onSelectPanel).toHaveBeenCalled()
    expect(dismissDrawer).toHaveBeenCalled()
  })

  it('offers trash, new page and new child page, and no child page under a database', () => {
    const { commands, dismissDrawer } = mount()
    const openDialog = vi.spyOn(commands, 'openDialog')
    fireEvent.click(screen.getByRole('button', { name: en['sidebar.trash'] }))
    expect(openDialog).toHaveBeenLastCalledWith('trash')
    fireEvent.click(screen.getByRole('button', { name: en['sidebar.newPage'] }))
    expect(openDialog).toHaveBeenLastCalledWith('templates', null)
    fireEvent.click(within(item('Page')).getByRole('button', { name: en['sidebar.newChild'] }))
    expect(openDialog).toHaveBeenLastCalledWith('templates', 'page')
    expect(dismissDrawer).toHaveBeenCalledTimes(3)
    expect(within(item('Database')).queryByRole('button', { name: en['sidebar.newChild'] })).toBeNull()
  })

  it('stores a page name whose field closes without a blur', async () => {
    const { fake } = mount()
    await more('Page', en['sidebar.rename'])
    fireEvent.change(screen.getByRole('textbox', { name: en['sidebar.rename'] }), { target: { value: 'Draft' } })
    cleanup()
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('renameDoc', expect.objectContaining({ title: 'Draft' }), {}) })
  })

  it('renames in place, ignoring composition, blank and unchanged names', async () => {
    const { fake, onSelectPanel } = mount()
    const field = async (): Promise<HTMLInputElement> => {
      await more('Page', en['sidebar.rename'])
      return screen.getByRole<HTMLInputElement>('textbox', { name: en['sidebar.rename'] })
    }
    let input = await field()
    fireEvent.click(input)
    fireEvent.click(input.closest('[role=treeitem]')!)
    expect(onSelectPanel).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(input, { key: 'a' })
    expect(screen.getByRole('textbox', { name: en['sidebar.rename'] })).toBeTruthy()
    fireEvent.change(input, { target: { value: 'Draft' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    input = await field()
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.blur(input)
    input = await field()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(fake.store.act).not.toHaveBeenCalled()
    input = await field()
    fireEvent.change(input, { target: { value: ' Better ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(fake.store.act).toHaveBeenCalledWith('renameDoc', { id: 'page', title: 'Better' }, {})
  })

  it('duplicates, favorites and trashes a page from its menu', async () => {
    const { fake, commands } = mount()
    fake.store.act.mockImplementation(async () => ({ ok: true, value: { id: 'copy' }, id: 'a', patches: [] }))
    await more('Page', en['sidebar.duplicate'])
    await waitFor(() => { expect(commands.ui.getSnapshot().docId).toBe('copy') })
    await more('Page', en['sidebar.unfavorite'])
    expect(fake.store.act).toHaveBeenCalledWith('toggleDocFav', { id: 'page', fav: false }, {})
    await more('File', en['sidebar.favorite'])
    expect(fake.store.act).toHaveBeenCalledWith('toggleDocFav', { id: 'file', fav: true }, {})
    await more('File', en['sidebar.moveToTrash'])
    expect(fake.store.act).toHaveBeenCalledWith('deleteDoc', { id: 'file' }, {})
  })

  it('stays on the tree when a duplicate is refused', async () => {
    const { fake, onSelectPanel } = mount()
    fake.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'doc.forbidden' } } as never)
    await more('Page', en['sidebar.duplicate'])
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalled() })
    expect(onSelectPanel).not.toHaveBeenCalled()
  })

  it('only opens pages for a guest, with no write controls even on an empty tree', () => {
    mount({ canWrite: false })
    expect(screen.queryByRole('button', { name: en['sidebar.newPage'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['sidebar.more'] })).toBeNull()
    cleanup()
    mount({ canWrite: false }, [])
    expect(screen.queryByRole('button', { name: en['sidebar.newPage'] })).toBeNull()
    cleanup()
    const { commands } = mount({}, [])
    const openDialog = vi.spyOn(commands, 'openDialog')
    const buttons = screen.getAllByRole('button', { name: en['sidebar.newPage'] })
    fireEvent.click(buttons.at(-1)!)
    expect(openDialog).toHaveBeenLastCalledWith('templates', null)
  })
})

describe('property list', () => {
  const rows = [
    { col: { id: 'name', name: 'Name', type: 'text' as const, show: true, locked: true }, name: 'Name', icon: Type, visible: true },
    { col: { id: 'p', name: 'Memo', type: 'formula' as const, show: false }, name: 'Memo', icon: Type, visible: false },
  ]
  const types = [{ id: 'text' as const, label: 'Text', icon: Type }, { id: 'number' as const, label: 'Number', icon: Type }]

  function mount() {
    const handlers = { onToggle: vi.fn(), onRename: vi.fn(), onType: vi.fn(), onDelete: vi.fn(), onAdd: vi.fn() }
    render(<PropsPopover t={t} rows={rows} types={types} {...handlers} />)
    const trigger = screen.getByRole('button', { name: en['db.properties'] })
    fireEvent.click(trigger)
    return { handlers, trigger }
  }

  it('renames only to a changed, non-blank name', () => {
    const { handlers } = mount()
    const editor = screen.getByRole('textbox', { name: `${en['db.propName']} Memo` })
    // Escape belongs to the field only while it has the focus; without it the list closes.
    const type = (text: string): void => {
      act(() => { editor.focus() })
      editor.textContent = text
      fireEvent.input(editor)
    }
    type('  ')
    fireEvent.blur(editor)
    type('Memo')
    fireEvent.blur(editor)
    expect(handlers.onRename).not.toHaveBeenCalled()
    type(' Notes ')
    fireEvent.blur(editor)
    expect(handlers.onRename).toHaveBeenCalledWith(rows[1]!.col, 'Notes')
    type('Abandoned')
    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(handlers.onRename).toHaveBeenCalledTimes(1)
  })

  it('changes a type, falling back to the raw type name for one it has no label for', () => {
    const { handlers } = mount()
    const toggle = screen.getByRole('button', { name: 'formula' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(screen.queryByRole('group', { name: en['db.propType'] })).toBeNull()
    fireEvent.click(toggle)
    fireEvent.click(within(screen.getByRole('group', { name: en['db.propType'] })).getByRole('button', { name: 'Number' }))
    expect(handlers.onType).toHaveBeenCalledWith(rows[1]!.col, 'number')
    expect(screen.queryByRole('group', { name: en['db.propType'] })).toBeNull()
  })

  it('leaves the type alone when the current one is chosen', () => {
    const { handlers } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'formula' }))
    fireEvent.click(screen.getByRole('button', { name: 'formula' }))
    fireEvent.click(screen.getByRole('button', { name: 'formula' }))
    const group = screen.getByRole('group', { name: en['db.propType'] })
    expect(within(group).queryByRole('button', { pressed: true })).toBeNull()
    cleanup()
    const other = vi.fn()
    render(<PropsPopover t={t} rows={[{ col: { id: 'n', name: 'Count', type: 'number', show: true }, name: 'Count', icon: Type, visible: true }]}
      types={types} onToggle={vi.fn()} onRename={vi.fn()} onType={other} onDelete={vi.fn()} onAdd={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    fireEvent.click(screen.getByRole('button', { name: 'Number' }))
    fireEvent.click(screen.getByRole('button', { name: 'Number', pressed: true }))
    expect(other).not.toHaveBeenCalled()
    expect(handlers.onType).not.toHaveBeenCalled()
  })

  it('cancels a rename with Escape and keeps the list open when the name holds a reference', () => {
    const referencing = { col: { id: 'r', name: 'Fix CAN-42', type: 'text' as const, show: true }, name: 'Fix CAN-42', icon: Type, visible: true }
    const onRename = vi.fn()
    render(<PropsPopover t={t} rows={[referencing]} types={types} onRename={onRename}
      onToggle={vi.fn()} onType={vi.fn()} onDelete={vi.fn()} onAdd={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    const label = `${en['db.propName']} Fix CAN-42`
    fireEvent.focus(screen.getByRole('textbox', { name: label }))
    const editor = screen.getByRole('textbox', { name: label })
    editor.focus()
    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: en['db.properties'] })).toBeTruthy()
    expect(onRename).not.toHaveBeenCalled()
  })

  it('asks before deleting and leaves the locked title column alone', () => {
    const { handlers } = mount()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: `${en['db.propHide']} Name` }).disabled).toBe(true)
    const ask = (): void => { fireEvent.click(screen.getByRole('button', { name: `${en['db.propDelete']} Memo` })) }
    ask()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    ask()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en['db.delete'] }))
    expect(handlers.onDelete).toHaveBeenCalledWith(rows[1]!.col)
    fireEvent.click(screen.getByRole('button', { name: `${en['db.propShow']} Memo` }))
    expect(handlers.onToggle).toHaveBeenCalledWith(rows[1]!.col)
  })

  it('adds a property of the chosen type and forgets open panels when closed', () => {
    const { handlers, trigger } = mount()
    fireEvent.click(screen.getByRole('button', { name: en['db.newProperty'] }))
    fireEvent.click(within(screen.getByRole('group', { name: en['db.newPropertyType'] })).getByRole('button', { name: 'Number' }))
    expect(handlers.onAdd).toHaveBeenCalledWith('number')
    fireEvent.click(screen.getByRole('button', { name: en['db.newProperty'] }))
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    expect(screen.queryByRole('group', { name: en['db.newPropertyType'] })).toBeNull()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('database row sections', () => {
  const baseRow = { id: 'r1', title: 'Alpha', status: 'todo' as const, owner: '', date: '', area: [], risk: 'low' as const }
  const entry = (id: string, key: string, params: Record<string, string> = {}, over: Record<string, unknown> = {}) =>
    ({ id, at: NOW, result: 'applied', undoable: true, actor: { id: 'scout', kind: 'agent' }, text: { key, params: { rowId: 'r1', ...params } }, ...over })

  function mount(over: Partial<RowExtrasProps> = {}, options: {
    readonly page?: DocEntity
    readonly body?: string
    readonly entries?: readonly unknown[]
    readonly tasks?: readonly unknown[]
  } = {}) {
    const { fake, commands } = setup(options.page === undefined ? [] : [options.page], [
      comment('c1', { on: { kind: 'doc', id: 'row-page' }, text: 'Looks good' }),
    ])
    if (options.body !== undefined) {
      vi.spyOn(commands, 'readBody').mockResolvedValue({ text: options.body, headRevisionId: 'h1' })
    }
    if (options.tasks !== undefined) {
      const snapshot = { ...commands.source.getSnapshot(), tasks: options.tasks as never }
      vi.spyOn(commands.source, 'getSnapshot').mockReturnValue(snapshot)
    }
    fake.store.activity.mockResolvedValue({ ok: true, value: { items: options.entries ?? [] } } as never)
    const report = vi.fn()
    const view = render(
      <RowExtras t={t} lang="en" now={NOW} commands={commands} docId="db" rev={1} row={baseRow} people={people} report={report} {...over} />,
    )
    return { fake, commands, report, view }
  }

  it('lists the checklist of the row page and writes a toggled item back', async () => {
    const { fake, report } = mount({ row: { ...baseRow, rowPageId: 'row-page' } }, { body: '- [ ] Ship\n- [x] Draft\n' })
    const ship = await screen.findByRole('checkbox', { name: 'Ship' })
    expect(screen.getByRole('checkbox', { name: 'Draft' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(ship)
    await waitFor(() => { expect(report).toHaveBeenCalled() })
    expect(fake.store.act).toHaveBeenCalledWith('writeDoc', expect.objectContaining({
      id: 'row-page', expectedHeadId: 'h1', text: expect.stringContaining('- [x] Ship') as string,
    }), {})
    expect(screen.getByText('Looks good')).toBeTruthy()
  })

  it('shows no checklist when the row page cannot be read', async () => {
    const { commands } = setup([])
    const read = vi.spyOn(commands, 'readBody').mockResolvedValue(null)
    render(<RowExtras t={t} lang="en" now={NOW} commands={commands} docId="db" rev={1} row={{ ...baseRow, rowPageId: 'row-page' }}
      people={people} report={vi.fn()} readOnly />)
    await waitFor(() => { expect(read).toHaveBeenCalled() })
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('shows the linked task and opens it', () => {
    const onOpenTask = vi.fn()
    mount({ row: { ...baseRow, task: 'T-1' }, onOpenTask }, { tasks: [{ id: 'T-1', title: 'Cut release', status: 'review', assignee: 'scout' }] })
    const link = screen.getByRole('button', { name: /T-1/ })
    expect(link.textContent).toContain('Cut release')
    fireEvent.click(link)
    expect(onOpenTask).toHaveBeenCalledWith('T-1')
  })

  it('names only the id of a task it does not know, and cannot open it without a handler', () => {
    mount({ row: { ...baseRow, task: 'T-9' } }, { tasks: [] })
    const link = screen.getByRole<HTMLButtonElement>('button', { name: /T-9\s*Deleted task/ })
    expect(link.disabled).toBe(true)
  })

  it('reads activity oldest first and undoes the latest status change, offering to apply it again', async () => {
    const { fake, commands, report } = mount({}, { entries: [
      entry('newest', 'doc.db-row-updated', { status: 'done' }),
      entry('copy', 'doc.db-row-duplicated'),
      entry('other', 'doc.renamed'),
      entry('refused', 'doc.db-row-updated', {}, { result: 'refused' }),
      entry('oldest', 'doc.db-row-created'),
    ] })
    const undo = vi.spyOn(commands, 'undoActivity').mockResolvedValue({ ok: true, value: null })
    const changed = en['db.act.status'].replace('{name}', 'Scout').replace('{status}', en['db.status.done'])
    expect(await screen.findByText(changed)).toBeTruthy()
    const lines = [en['db.act.created'], en['db.act.duplicated']].map(line => line.replace('{name}', 'Scout'))
    for (const line of lines) expect(screen.getByText(line)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: en.undo })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en.undo }))
    await waitFor(() => { expect(report).toHaveBeenCalled() })
    expect(undo).toHaveBeenCalledWith('newest')
    const [outcome, done] = report.mock.calls[0] as [{ undo: () => Promise<unknown> }, string]
    expect(done).toBe(en['db.act.undone'].replace('{name}', 'Scout'))
    await outcome.undo()
    expect(fake.store.act).toHaveBeenCalledWith('updateDbRow', { docId: 'db', rowId: 'r1', patch: { status: 'done' } }, {})
  })

  it('reports a refused undo, and offers no reapply for a change without a status', async () => {
    const { commands, report } = mount({}, { entries: [entry('edit', 'doc.db-row-updated')] })
    const undo = vi.spyOn(commands, 'undoActivity').mockResolvedValueOnce({ ok: false, key: 'reason.generic' })
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    await waitFor(() => { expect(report).toHaveBeenLastCalledWith({ ok: false, key: 'reason.generic' }, expect.any(String)) })
    undo.mockResolvedValueOnce({ ok: true, value: null })
    fireEvent.click(screen.getByRole('button', { name: en.undo }))
    await waitFor(() => { expect(report).toHaveBeenLastCalledWith({ ok: true, value: null }, expect.any(String)) })
  })

  it('offers a reader neither undo, comment box nor a comments heading', async () => {
    mount({ readOnly: true }, { entries: [entry('edit', 'doc.db-row-updated')] })
    expect(await screen.findByText(en['db.act.updated'].replace('{name}', 'Scout'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.undo })).toBeNull()
    expect(screen.queryByText(en['comments.title'])).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  const send = (text: string): void => {
    const box = screen.getByLabelText(en['comments.add'])
    fireEvent.change(box, { target: { value: text } })
    fireEvent.keyDown(box, { key: 'Enter' })
  }

  it('creates the row page with the first comment', async () => {
    const { fake, report } = mount()
    expect(screen.getByText(en['db.activityNone'])).toBeTruthy()
    fake.store.act.mockImplementation(async action => action === 'openDbRowPage'
      ? { ok: true, value: { pageId: 'fresh' }, id: 'a', patches: [] }
      : { ok: true, value: null, id: 'b', patches: [] })
    send('First!')
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('createComment', { on: { kind: 'doc', id: 'fresh' }, text: 'First!' }, {}) })
    expect(report).toHaveBeenCalledTimes(2)
  })

  it('sends no comment when the Host refuses to create the row page', async () => {
    const { fake, report } = mount()
    fake.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'doc.forbidden' } } as never)
    send('First!')
    await waitFor(() => { expect(report).toHaveBeenCalled() })
    expect(fake.store.act).toHaveBeenCalledTimes(1)
  })
})

describe('agent change review', () => {
  const before = 'Keep\n\nOld line\n\nGone'
  const after = 'Added first\n\nKeep\n\nNew line'

  function mount(onWrite = vi.fn(async (_text: string) => true), text = after, previous = before, revisionId = 'r2') {
    const view = render(<AgentChangeBar t={t} lang="en" now={NOW} docId="plan" agent={people[1]!} text={text}
      change={{ by: 'scout', revisionId, at: NOW, before: previous }} onWrite={onWrite} />)
    return { onWrite, view }
  }
  const review = (): HTMLElement => {
    fireEvent.click(screen.getByRole('button', { name: en['bar.review'] }))
    return screen.getByRole('dialog')
  }

  it('offers nothing when the text did not change', () => {
    expect(mount(undefined, 'same', 'same').view.container.textContent).toBe('')
    expect(changeSegments('a\n\nb', '').every(segment => segment.changed)).toBe(true)
  })

  it('undoes the changes chosen in the review, and keeps one that is chosen back', async () => {
    const { onWrite, view } = mount()
    const dialog = review()
    const items = within(dialog).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    fireEvent.click(within(items[0]!).getByRole('button', { name: en.undo }))
    expect(items[0]!.textContent).toContain(en['review.undone'])
    fireEvent.click(within(items[0]!).getByRole('button', { name: en['review.keep'] }))
    expect(items[0]!.textContent).not.toContain(en['review.undone'])
    fireEvent.click(within(items[1]!).getByRole('button', { name: en.undo }))
    fireEvent.click(within(dialog).getByRole('button', { name: en['review.finish'] }))
    await waitFor(() => { expect(view.container.textContent).toBe('') })
    expect(onWrite.mock.calls[0]?.[0]).toContain('Added first')
    expect(onWrite.mock.calls[0]?.[0]).toContain('Gone')
    expect(onWrite.mock.calls[0]?.[0]).not.toContain('New line')
  })

  it('shows a pure removal and a pure addition as one line each', () => {
    mount(undefined, 'Keep', 'Keep\n\nGone', 'r5')
    expect(review().textContent).toContain('−Gone')
    expect(screen.getByRole('dialog').textContent).not.toContain('+')
  })

  it('writes nothing when the review keeps everything, and closes without finishing', async () => {
    const { onWrite, view } = mount(undefined, after, before, 'r3')
    fireEvent.click(within(review()).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(review()).getByRole('button', { name: en['review.finish'] }))
    await waitFor(() => { expect(view.container.textContent).toBe('') })
    expect(onWrite).not.toHaveBeenCalled()
  })

  it('marks everything undone from the review and stays open while the Host refuses the write', async () => {
    const onWrite = vi.fn(async (_text: string) => false)
    mount(onWrite, after, before, 'r4')
    const dialog = review()
    fireEvent.click(within(dialog).getByRole('button', { name: en['bar.undoAll'] }))
    expect(within(dialog).getAllByText(en['review.undone'])).toHaveLength(2)
    fireEvent.click(within(dialog).getByRole('button', { name: en['review.finish'] }))
    await waitFor(() => { expect(onWrite).toHaveBeenCalled() })
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})
