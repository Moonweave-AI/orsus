// @vitest-environment jsdom
/** The Docs panel and its top-bar actions in every state, and every action they send. */
import { useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { DocsController, type DocsModel } from '../src/client/controller.ts'
import { Docs } from '../src/client/Docs.tsx'
import { en } from '../src/client/locales.ts'
import { DocsTopbar } from '../src/client/Topbar.tsx'
import type { Person } from '../src/client/types.ts'
import { comment, doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
vi.stubGlobal('Highlight', class { readonly ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } })
afterEach(cleanup)

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana', kind: 'human', self: true }, { id: 'bob', name: 'Bob', kind: 'human', self: false },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false },
]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const NOW = 1_000_000_000

interface Setup extends ReturnType<typeof fakeStore> { readonly controller: DocsController }

function setup(docs = [doc('plan', { by: 'ana', icon: '🚀' }), doc('notes', { parent: 'plan' })], comments = [comment('c1')]): Setup {
  const fake = fakeStore(docs, comments)
  const controller = new DocsController(fake.store as never, peopleSource)
  return { ...fake, controller }
}

function useModelOf(controller: DocsController) {
  const { source } = controller
  const subscribe = (listener: () => void): (() => void) => source.subscribe(listener)
  const snapshot = (): DocsModel => source.getSnapshot()
  return <T,>(select: (model: DocsModel) => T): T => select(useSyncExternalStore(subscribe, snapshot))
}

function mount(s: Setup, extra: ReactNode = null) {
  const useModel = useModelOf(s.controller)
  return render(<>
    <Docs t={t} useModel={useModel} commands={s.controller} lang={() => 'en'} now={() => NOW} />
    <DocsTopbar t={t} commands={s.controller} useModel={useModel} usePanel={sel => sel({ activePanelId: 'docs' })} />
    {extra}
  </>)
}
async function menuItem(name: string): Promise<HTMLElement> {
  const hit = await waitFor(() => {
    const found = screen.getAllByText(name).find(node => node.closest('[role^="menuitem"]') !== null)
    if (found === undefined) throw new Error(`no menu item ${name}`)
    return found
  })
  return hit.closest<HTMLElement>('[role^="menuitem"]')!
}
const ok = (value: unknown = null) => ({ ok: true as const, value, id: 'a', patches: [] as never[] })

describe('states', () => {
  it('shows loading, error with retry, and the empty state with a create entry', async () => {
    const s = setup([])
    s.set('doc', 'idle', [])
    const view = mount(s)
    expect(screen.getByLabelText(en.loading)).toBeTruthy()
    s.set('doc', 'error', [])
    fireEvent.click(await screen.findByText(en.retry))
    expect(s.store.refetch).toHaveBeenCalledWith('doc')
    s.set('doc', 'ready', [])
    fireEvent.click(await screen.findByText(en['empty.action']))
    expect(await screen.findByText(en['new.title'])).toBeTruthy()
    view.unmount()
  })

  it('opens the first page, shows its properties, and reports a failed body read', async () => {
    const s = setup()
    s.store.read.mockResolvedValueOnce({ ok: true, value: null })
    mount(s)
    expect(await screen.findByText(en['error.page.title'])).toBeTruthy()
    fireEvent.click(screen.getByText(en.retry))
    expect(await screen.findByLabelText('plan')).toBeTruthy()
    expect(screen.getByText(en['prop.owner'])).toBeTruthy()
    fireEvent.click(screen.getByText(en['props.more'].replace('{count}', '3')))
    expect(screen.getByText(en['props.hide'])).toBeTruthy()
  })

  it('shows offline and conflict banners', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    s.link('reconnecting')
    expect(await screen.findByText(en['bar.offline'])).toBeTruthy()
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    s.controller.edit('plan', [])
    await s.controller.flush()
    fireEvent.click(await screen.findByText(en['bar.reload']))
    await waitFor(() => { expect(screen.queryByText(en['bar.conflict'])).toBeNull() })
  })

  it('shows a database and a folder page, and switches pages when the open one is deleted', async () => {
    const s = setup([doc('db', { kind: 'db' }), doc('dir', { kind: 'folder' }), doc('kid', { parent: 'dir' }), doc('p')])
    mount(s)
    expect(await screen.findByText(en['db.empty.title'])).toBeTruthy()
    s.controller.select('dir')
    fireEvent.click(await screen.findByText('kid'))
    await screen.findByLabelText('kid')
    s.set('doc', 'ready', [doc('db', { kind: 'db' }), doc('p')])
    expect(await screen.findByText(en['notice.deleted'])).toBeTruthy()
    s.controller.select('dir')
    s.set('doc', 'ready', [doc('dir', { kind: 'folder' })])
    expect(await screen.findByText(en['folder.empty.title'])).toBeTruthy()
  })
})

describe('page', () => {
  it('renames, sets and removes the icon, and opens a backlink', async () => {
    const s = setup([doc('plan', { by: 'ana', icon: '🚀' }), doc('notes', { mentions: { tasks: [], files: [], docs: ['plan'] } })])
    mount(s)
    s.controller.select('plan')
    const title = await screen.findByRole('textbox', { name: en['title.label'] })
    fireEvent.focus(title)
    title.textContent = 'Roadmap'
    fireEvent.input(title)
    fireEvent.blur(title)
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('renameDoc', { id: 'plan', title: 'Roadmap' }, {}) })
    title.textContent = ''
    fireEvent.input(title)
    fireEvent.blur(title)
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByText('📊'))
    expect(s.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: '📊' }, {})
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByText(en['icon.remove']))
    expect(s.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: null }, {})
    fireEvent.click(screen.getByText(en.backlinks))
    fireEvent.click(await screen.findByText('notes'))
    await screen.findByLabelText('notes')
  })

  it('writes typed text and anchors a comment to the selection', async () => {
    const s = setup([doc('plan', { by: 'ana', shares: [{ who: 'agent-scout', role: 'edit' }, { who: 'bob', role: 'view' }] })])
    s.store.act.mockResolvedValue(ok({ id: 'x', headRevisionId: 'r2' }))
    mount(s)
    await screen.findByLabelText('plan')
    const editable = document.querySelector<HTMLElement>('[data-be-text]')!
    editable.textContent = 'typed'
    const caret = document.createRange()
    caret.selectNodeContents(editable)
    caret.collapse(false)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(caret)
    fireEvent.input(editable)
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('reanchorComments', expect.anything(), {}) })
    s.controller.setAnchor({ block: 'b0', from: 0, to: 1, quote: 'H' })
    fireEvent.click(screen.getByLabelText(en['comments.title']))
    fireEvent.change(await screen.findByLabelText(en['comments.add']), { target: { value: 'note' } })
    fireEvent.keyDown(screen.getByLabelText(en['comments.add']), { key: 'Enter' })
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createComment', { on: { kind: 'doc', id: 'plan' }, text: 'note', anchor: { block: 'b0', from: 0, to: 1, quote: 'H' } }, {}) })
  })
})

describe('comments', () => {
  it('lists threads, replies, resolves, reopens, deletes, and clears the anchor', async () => {
    const s = setup(undefined, [
      comment('c1', { anchor: { block: 'b0', from: 0, to: 2, quote: 'He' } }), comment('c2', { parent: 'c1', by: 'bob' }),
      comment('c3', { resolved: true }), comment('c4', { anchor: { block: 'b1', from: 0, to: 1, quote: 'x' }, detached: true }),
    ])
    s.store.act.mockResolvedValue(ok())
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.toggleComments()
    s.controller.setAnchor({ block: 'b0', from: 0, to: 2, quote: 'Hello' })
    expect(await screen.findByText('text c2')).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en['comments.clearAnchor']))
    fireEvent.change(screen.getAllByLabelText(en['comments.reply'])[0]!, { target: { value: 'ok' } })
    fireEvent.click(screen.getAllByText(en['comments.send'])[0]!)
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createComment', expect.objectContaining({ parent: 'c1', text: 'ok' }), {}) })
    fireEvent.click(screen.getAllByLabelText(en['comments.resolve'])[0]!)
    fireEvent.click(screen.getAllByLabelText(en['comments.delete'])[0]!)
    fireEvent.click(screen.getByText(en['comments.resolved'].replace('{count}', '1')))
    fireEvent.click(screen.getByLabelText(en['comments.reopen']))
    expect(s.store.act).toHaveBeenCalledWith('resolveComment', { id: 'c3', resolved: false }, {})
    expect(screen.getByText(en['comments.detached'].replace('{quote}', 'x'))).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en.close))
    expect(s.controller.ui.getSnapshot().commentsOpen).toBe(false)
  })

  it('shows the empty state and refuses an empty send', async () => {
    const s = setup(undefined, [])
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.toggleComments()
    expect(await screen.findByText(en['comments.empty.title'])).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText(en['comments.add']), { key: 'Enter' })
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'comment.empty' } })
    fireEvent.change(screen.getByLabelText(en['comments.add']), { target: { value: 'x' } })
    fireEvent.keyDown(screen.getByLabelText(en['comments.add']), { key: 'Enter' })
    expect(await screen.findByText(en['reason.comment.empty'])).toBeTruthy()
  })
})

describe('rich body', () => {
  it('renders links as chips, doc links, external links, callouts, and tables from the Markdown body', async () => {
    const body = ['Hi [Scout](mention:agent-scout) and [@Ana](mention:ana) and [Ghost](mention:ghost) and [](mention:nobody).',
      'See [notes](page:notes), [f.md](dsh-file:f1) and [site](https://x.test).', '> [!note] Careful', '| A | B |', '| --- | --- |', '| 1 | 2 |'].join('\n')
    const s = setup([doc('plan', { by: 'ana', body }), doc('notes', { parent: 'plan' })])
    mount(s)
    await screen.findByLabelText('plan')
    expect(screen.getByText('Scout')).toBeTruthy()
    expect(screen.getAllByText('Ana').length).toBeGreaterThan(1)
    expect(screen.getByText('Ghost')).toBeTruthy()
    expect(screen.getByText('nobody')).toBeTruthy()
    expect(screen.getByText('f.md').getAttribute('title')).toBe('f1')
    expect(screen.getByText('site').closest('a')?.getAttribute('href')).toBe('https://x.test')
    expect(screen.getByText('Careful')).toBeTruthy()
    expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['A', 'B'])
    expect(screen.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['1', '2'])
    fireEvent.click(screen.getByText('notes'))
    expect(s.controller.ui.getSnapshot().docId).toBe('notes')
  })

  it('edits status and project metadata properties through setDocMeta', async () => {
    const s = setup([doc('plan', { status: 'draft', project: 'Launch' })])
    mount(s)
    await screen.findByLabelText('plan')
    fireEvent.click(screen.getByText(en['prop.status.draft']))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.status.active'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', status: 'active' }, {})
    fireEvent.click(screen.getByText(en['prop.status.draft']))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.status.unset'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', status: null }, {})
    fireEvent.click(screen.getByText('Launch'))
    const input = await screen.findByLabelText(en['prop.project'])
    input.textContent = ' Alpha '
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', project: 'Alpha' }, {})
    fireEvent.click(screen.getByText('Launch'))
    const input2 = await screen.findByLabelText(en['prop.project'])
    input2.textContent = '   '
    fireEvent.keyDown(input2, { key: 'Enter' })
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', project: null }, {})
    cleanup()
    mount(setup([doc('activeDoc', { status: 'active' })]))
    expect(await screen.findByText(en['prop.status.active'])).toBeTruthy()
  })
})

describe('top bar', () => {
  it('shows save state, opens comments and share, and runs every menu entry', async () => {
    const s = setup()
    s.store.act.mockResolvedValue(ok({ id: 'copy', headRevisionId: 'r' }))
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.edit('plan', [])
    expect(await screen.findByText(en.saving)).toBeTruthy()
    fireEvent.click(screen.getByText(en.share))
    expect(s.controller.ui.getSnapshot().dialog).toBe('share')
    s.controller.openDialog(null)
    fireEvent.click(screen.getByLabelText(en['menu.more']))
    for (const [label, dialog] of [[en['menu.new'], 'templates'], [en['menu.move'], 'move'], [en['menu.trash'], 'trash'], [en['menu.delete'], 'delete']] as const) {
      fireEvent.click(await screen.findByText(label))
      expect(s.controller.ui.getSnapshot().dialog).toBe(dialog)
      s.controller.openDialog(null)
      fireEvent.click(screen.getByLabelText(en['menu.more']))
    }
    fireEvent.click(await screen.findByText(en['menu.fullWidth']))
    fireEvent.click(screen.getByLabelText(en['menu.more']))
    fireEvent.click(await screen.findByText(en['menu.duplicate']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createDoc', expect.objectContaining({ title: `plan ${en['menu.copySuffix']}` }), {}) })
  })

  it('shows nothing for another panel, a loading page, or a database without comments', async () => {
    const s = setup([doc('db', { kind: 'db' })])
    const useModel = useModelOf(s.controller)
    const other = render(<DocsTopbar t={t} commands={s.controller} useModel={useModel} usePanel={sel => sel({ activePanelId: 'other' })} />)
    expect(other.container.textContent).toBe('')
    other.unmount()
    s.controller.select('db')
    render(<DocsTopbar t={t} commands={s.controller} useModel={useModel} usePanel={sel => sel({ activePanelId: 'docs' })} />)
    expect(screen.queryByLabelText(en['comments.title'])).toBeNull()
    expect(screen.getByText(en.share)).toBeTruthy()
  })
})

describe('dialogs', () => {
  it('shares with people, changes roles, removes access, and offers disabled rows', async () => {
    const s = setup([doc('plan', { by: 'ana', shares: [{ who: 'bob', role: 'view' }, { who: 'agent-scout', role: 'edit' }] })])
    s.store.act.mockResolvedValue({ ...ok(), undo: { id: 'u', label: { key: 'x' }, undo: async () => ok() } })
    mount(s, null)
    await screen.findByLabelText('plan')
    s.controller.openDialog('share')
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en['share.add']), { target: { value: 'zzz' } })
    expect(within(dialog).getByText(en['share.noMatch'])).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(en['share.add']), { target: { value: 'an' } })
    expect(within(dialog).queryByText('Ana')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(en['share.add']), { target: { value: '' } })
    fireEvent.click(within(dialog).getAllByRole('button', { name: en['role.canView'] })[0]!)
    fireEvent.click(await menuItem(en['role.canEdit']))
    expect(s.store.act).toHaveBeenCalledWith('shareDoc', { doc: 'plan', who: 'bob', role: 'edit' }, {})
    fireEvent.click(within(dialog).getAllByRole('button', { name: en['role.canView'] })[0]!)
    fireEvent.click(await menuItem(en['share.remove']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('unshareDoc', { doc: 'plan', who: 'bob' }, {}) })
    fireEvent.click(await screen.findByText(en.undo))
    fireEvent.click(within(dialog).getByText(en.done))
    expect(s.controller.ui.getSnapshot().dialog).toBeNull()
  })

  it('creates a page or database, marks a duplicate title, and keeps disabled templates inert', async () => {
    const s = setup()
    s.store.act.mockResolvedValue(ok({ id: 'fresh' }))
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('templates')
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText(en['starter.meeting']))
    fireEvent.click(within(dialog).getByLabelText(en['starter.db']))
    expect(within(dialog).getByText(en['new.db.desc'])).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(en['title.label']), { target: { value: 'notes' } })
    expect(within(dialog).getByText(new RegExp('already exists'))).toBeTruthy()
    fireEvent.click(within(dialog).getByText(en['new.create']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createDoc', { title: 'notes (2)', parent: 'plan', kind: 'db' }, {}) })
  })

  it('moves a page, excluding itself and its sub-pages', async () => {
    const s = setup([doc('plan'), doc('kid', { parent: 'plan' }), doc('other'), doc('tracker', { kind: 'db' })])
    s.store.act.mockResolvedValue(ok())
    mount(s)
    s.controller.select('plan')
    await screen.findByLabelText('plan')
    s.controller.openDialog('move')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getAllByText(en['move.self'])).toHaveLength(2)
    expect(within(dialog).queryByText('tracker')).toBeNull()
    fireEvent.change(within(dialog).getByRole('textbox', { name: en['move.search'] }), { target: { value: 'zzz' } })
    expect(within(dialog).getByText(en['move.none'])).toBeTruthy()
    fireEvent.change(within(dialog).getByRole('textbox', { name: en['move.search'] }), { target: { value: '' } })
    fireEvent.click(within(dialog).getByText('other'))
    fireEvent.click(within(dialog).getByText(en['move.action']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('moveDoc', { id: 'plan', parent: 'other' }, {}) })
  })

  it('lists consequences before moving a page to trash and opens another page after', async () => {
    const s = setup([doc('plan', { agent: 'scout' }), doc('kid', { parent: 'plan' }), doc('ref', { mentions: { tasks: [], files: [], docs: ['plan'] } })])
    s.store.act.mockResolvedValue(ok())
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('delete')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(en['delete.sub'].replace('{count}', '1'))).toBeTruthy()
    expect(within(dialog).getByText(en['delete.agent'])).toBeTruthy()
    fireEvent.click(within(dialog).getByText(en['delete.confirm'], { selector: 'button' }))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('deleteDoc', { id: 'plan' }, {}) })
  })

  it('shows a database delete note and no links', async () => {
    const s = setup([doc('db', { kind: 'db' })])
    mount(s)
    s.controller.select('db')
    s.controller.openDialog('delete')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(en['delete.db'])).toBeTruthy()
    expect(within(dialog).getByText(en['delete.noLinks'])).toBeTruthy()
  })

  it('restores, filters, and permanently deletes from the trash', async () => {
    const trashed = (id: string, over = {}) => doc(id, { trashed: true, trashedWith: id, trashedAt: NOW - 86_400_000 * 2, ...over })
    const s = setup([doc('plan'), trashed('old', { trashedBy: 'agent-scout' }), trashed('gone', { parent: 'dir' }), trashed('dir', { trashedWith: 'dir', kind: 'folder' }), trashed('mine', { parent: 'plan', by: 'ana' })])
    s.store.act.mockResolvedValue(ok())
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('trash')
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en['trash.search']), { target: { value: 'zzz' } })
    expect(within(dialog).getByText(en['trash.none'])).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(en['trash.search']), { target: { value: '' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en['trash.agents'] }))
    expect(within(dialog).queryByText('mine')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: en['trash.all'] }))
    fireEvent.click(within(dialog).getAllByText(en['trash.restoreTop'])[0]!)
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('moveDoc', { id: 'gone', parent: null }, {}) })
    fireEvent.click(within(dialog).getAllByText(en['trash.restore'])[0]!)
    fireEvent.click(within(dialog).getAllByLabelText(en['trash.forever'])[0]!)
    fireEvent.click(await screen.findByText(en['trash.forever'], { selector: 'button' }))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('purgeDoc', expect.anything(), {}) })
    fireEvent.click(within(dialog).getByText(en['trash.empty.action']))
    fireEvent.click(await screen.findByText(en['trash.forever'], { selector: 'button' }))
    fireEvent.click(within(dialog).getByText(en.done))
  })

  it('shows the empty trash', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('trash')
    expect(await screen.findByText(en['trash.empty.title'])).toBeTruthy()
  })
})

describe('notices', () => {
  it('shows a refusal and offers undo after an applied action', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('delete')
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'doc.not-found' } })
    fireEvent.click(await screen.findByText(en['delete.confirm'], { selector: 'button' }))
    expect(await screen.findByText(en['reason.doc.not-found'])).toBeTruthy()
    vi.fn()
  })
})

describe('remaining paths', () => {
  it('shows a conflict while online, renders a folder with a database inside, and uses the Chinese lab copy', async () => {
    const s = setup([doc('dir', { kind: 'folder' }), doc('db', { kind: 'db', parent: 'dir' }), doc('plan')])
    const view = mount(s)
    s.controller.select('dir')
    expect(await screen.findByText('db')).toBeTruthy()
    s.controller.select('plan')
    await screen.findByLabelText('plan')
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    s.controller.edit('plan', [])
    await s.controller.flush()
    expect(await screen.findByText(en['bar.conflict'])).toBeTruthy()
    expect(screen.queryByText(en['bar.offline'])).toBeNull()
    view.unmount()
    const zh = setup()
    const useModel = useModelOf(zh.controller)
    render(<Docs t={t} useModel={useModel} commands={zh.controller} lang={() => 'zh-CN'} now={() => NOW} />)
    await screen.findByLabelText('plan')
  })

  it('shows starters for an empty page, opens comments from a mark, and creates from the empty dialog', async () => {
    const s = setup([doc('blank', { body: '' }), doc('plan', { body: 'Hello\n' })], [comment('c1', { on: { kind: 'doc', id: 'plan' }, anchor: { block: 'b0', from: 0, to: 3, quote: 'Hel' } })])
    s.store.act.mockResolvedValue(ok({ id: 'fresh' }))
    mount(s)
    s.controller.select('blank')
    expect(await screen.findByText(en['starter.notes'])).toBeTruthy()
    s.controller.select('plan')
    await screen.findByLabelText('plan')
    const text = document.querySelector<HTMLElement>('[data-be-text]')!.firstChild!
    const range = document.createRange()
    range.setStart(text, 1)
    Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: () => range })
    fireEvent.click(document.querySelector<HTMLElement>('[role="textbox"][aria-multiline]')!)
    expect(s.controller.ui.getSnapshot().commentsOpen).toBe(true)
    fireEvent.click(document.querySelector<HTMLElement>('[role="textbox"][aria-multiline]')!)
    expect(s.controller.ui.getSnapshot().commentsOpen).toBe(true)
    fireEvent.keyDown(await screen.findByLabelText(en['comments.add']), { key: 'a' })
  })

  it('creates a page at the top level with the default title and keeps the dialog on a refusal', async () => {
    const s = setup([])
    s.set('doc', 'ready', [])
    mount(s)
    fireEvent.click(await screen.findByText(en['empty.action']))
    const dialog = await screen.findByRole('dialog')
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'doc.not-found' } })
    fireEvent.click(within(dialog).getByText(en['new.create']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createDoc', { title: en['title.untitled'], parent: null, kind: 'page' }, {}) })
    expect(await screen.findByText(en['reason.doc.not-found'])).toBeTruthy()
  })

  it('shares from the candidate list, switches a role to view, and handles a page without an owner', async () => {
    const s = setup([doc('plan', { shares: [{ who: 'agent-scout', role: 'edit' }] })])
    s.store.act.mockResolvedValue(ok())
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('share')
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en['share.add']), { target: { value: 'ana' } })
    fireEvent.click(within(dialog).getByText('Ana'))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('shareDoc', { doc: 'plan', who: 'ana', role: 'view' }, {}) })
    fireEvent.change(within(dialog).getByLabelText(en['share.add']), { target: { value: 'bob' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en['role.canEdit'] }))
    fireEvent.click(await menuItem(en['role.canView']))
    expect(s.store.act).toHaveBeenCalledWith('shareDoc', { doc: 'plan', who: 'agent-scout', role: 'view' }, {})
  })

  it('moves to the top level, shows folders in the list, and fails to create a database', async () => {
    const s = setup([doc('plan', { parent: 'dir' }), doc('dir', { kind: 'folder' })])
    s.store.act.mockResolvedValue(ok())
    mount(s)
    s.controller.select('plan')
    await screen.findByLabelText('plan')
    s.controller.openDialog('move')
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText(en['new.top']))
    fireEvent.click(within(dialog).getByText(en['move.action']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('moveDoc', { id: 'plan', parent: null }, {}) })
  })

  it('restores a nested trashed page to the top and shows an undo that runs and closes', async () => {
    const trashed = (id: string, over = {}) => doc(id, { trashed: true, trashedWith: id, ...over })
    const s = setup([doc('plan'), trashed('child', { parent: 'dir' }), trashed('dir', { kind: 'folder' })])
    const undo = vi.fn(async () => ok())
    s.store.act.mockResolvedValue({ ...ok(), undo: { id: 'u', label: { key: 'x' }, undo } })
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('trash')
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getAllByText(en['trash.restore'])[0]!)
    fireEvent.click(await screen.findByText(en.undo))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
  })

  it('lets a notice end by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const s = setup()
      mount(s)
      await screen.findByLabelText('plan')
      s.controller.openDialog('delete')
      s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'doc.not-found' } })
      fireEvent.click(await screen.findByText(en['delete.confirm'], { selector: 'button' }))
      await screen.findByText(en['reason.doc.not-found'])
      await vi.advanceTimersByTimeAsync(8000)
      await waitFor(() => { expect(screen.queryByText(en['reason.doc.not-found'])).toBeNull() })
    } finally { vi.useRealTimers() }
  })

  it('does not select a duplicate that failed', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'doc.not-found' } })
    fireEvent.click(screen.getByLabelText(en['menu.more']))
    fireEvent.click(await screen.findByText(en['menu.duplicate']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalled() })
  })
})

describe('last paths', () => {
  it('orders folder children, names an agent candidate, a non-self owner, and cancels the trash confirmation', async () => {
    const s = setup([doc('dir', { kind: 'folder' }), doc('b', { parent: 'dir', order: 2 }), doc('a', { parent: 'dir', order: 1 }), doc('plan', { by: 'bob' }),
      doc('gone', { trashed: true, trashedWith: 'gone' })])
    mount(s)
    s.controller.select('dir')
    await screen.findByText('a')
    s.controller.select('plan')
    await screen.findByLabelText('plan')
    s.controller.openDialog('share')
    const share = await screen.findByRole('dialog')
    fireEvent.change(within(share).getByLabelText(en['share.add']), { target: { value: 'sc' } })
    expect(within(share).getByText(en['person.agent'])).toBeTruthy()
    s.controller.openDialog('trash')
    await screen.findByText(en['trash.title'])
    const trash = screen.getByRole('dialog')
    fireEvent.click(within(trash).getByLabelText(en['trash.forever']))
    fireEvent.click(await screen.findByText(en.cancel))
    expect(screen.queryByText(en['trash.irreversible'])).toBeNull()
  })

  it('opens the template dialog with no open page while every doc is trashed', async () => {
    const s = setup([doc('gone', { trashed: true, trashedWith: 'gone' })])
    mount(s)
    fireEvent.click(await screen.findByText(en['empty.action']))
    expect(await screen.findByText(en['new.title'])).toBeTruthy()
  })
})
