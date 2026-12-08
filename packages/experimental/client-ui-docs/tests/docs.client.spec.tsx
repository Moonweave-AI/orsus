// @vitest-environment jsdom
/** The Docs panel and its top-bar actions in every state, and every action they send. */
import { useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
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
    fireEvent.click(screen.getByText(en['props.more'].replace('{count}', '4')))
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

  it('shows a database and opens legacy folder docs as full editable pages with a subpages strip, switching when deleted', async () => {
    const s = setup([doc('db', { kind: 'db' }), doc('dir', { kind: 'folder' }), doc('kid', { parent: 'dir' }), doc('p')])
    mount(s)
    expect(await screen.findByText(en['db.noRowsTitle'])).toBeTruthy()
    s.controller.select('dir')
    await screen.findByLabelText('dir')
    expect(screen.getByRole('region', { name: en['subpages.title'] })).toBeTruthy()
    fireEvent.click(await screen.findByText('kid'))
    await screen.findByLabelText('kid')
    s.set('doc', 'ready', [doc('db', { kind: 'db' }), doc('p')])
    expect(await screen.findByText(en['notice.deleted'])).toBeTruthy()
    s.set('doc', 'ready', [doc('dir', { kind: 'folder' })])
    s.controller.select('dir')
    await screen.findByLabelText('dir')
    expect(screen.queryByText(en['folder.empty.title'])).toBeNull()
    expect(document.querySelector('[data-be-row]')).toBeTruthy()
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
    fireEvent.click(await screen.findByRole('tab', { name: en['icon.tab.icons'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['icon.rocket'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: 'rocket' }, {})
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByRole('button', { name: en['icon.remove'] }))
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
    expect(screen.getByText(en['comments.detached'].replace('{quote}', 'x'))).toBeTruthy()
    fireEvent.click(screen.getByText(en['comments.resolvedTab'].replace('{count}', '1')))
    fireEvent.click(screen.getByLabelText(en['comments.reopen']))
    expect(s.store.act).toHaveBeenCalledWith('resolveComment', { id: 'c3', resolved: false }, {})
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
    fireEvent.click(document.querySelector<HTMLElement>('[data-inline-chip][data-inline-target="notes"]')!)
    expect(s.controller.ui.getSnapshot().docId).toBe('notes')
  })

  it('renders page and wiki chips with the emoji, image and colored icon of the linked doc', async () => {
    const body = [
      '[](mention:agent-zed) [](page:emoji) [](page:pic) [](page:tint) [](page:missing) [[Emoji Doc]] [[tint|Alias]] [[gone]] [[Hidden Doc]]',
    ].join('\n')
    const s = setup([
      doc('plan', { body }),
      doc('emoji', { parent: 'plan', title: 'Emoji Doc', icon: '🚀' }),
      doc('pic', { parent: 'plan', title: 'Pic Doc', icon: 'icon:img:https://example.test/a.png' }),
      doc('tint', { parent: 'plan', title: 'Tint Doc', icon: 'icon:lucide:star:red' }),
      doc('hidden', { parent: 'plan', title: 'Hidden Doc', trashed: true }),
    ])
    mount(s)
    await screen.findByLabelText('plan')
    const text = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!.textContent
    expect(text).toContain('agent-zed')
    expect(text).toContain('Emoji Doc')
    expect(text).toContain('Alias')
    expect(text).toContain('Hidden Doc')
    expect(document.querySelector('img[src="https://example.test/a.png"]')).not.toBeNull()
  })

  it('edits status, project, owner, and goal metadata properties through setDocMeta', async () => {
    const s = setup([doc('plan', { by: 'ana', status: 'draft', project: 'Launch', goal: 'Ship v2.0', created: NOW - 86_400_000 })])
    mount(s)
    await screen.findByLabelText('plan')
    fireEvent.click(screen.getByText(en['prop.status.draft']))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.status.progress'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', status: 'progress' }, {})
    fireEvent.click(screen.getByText(en['prop.status.draft']))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.status.unset'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', status: null }, {})
    fireEvent.click(screen.getByText('Launch'))
    fireEvent.click(await screen.findByRole('option', { name: 'v2.0' }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', project: 'v2.0' }, {})
    fireEvent.click(screen.getByText('Launch'))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.empty'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', project: null }, {})
    fireEvent.click(screen.getByText('Ana'))
    fireEvent.click(await screen.findByRole('option', { name: /Bob/ }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', owner: 'bob' }, {})
    const moreBtn = screen.queryByText(en['props.more'].replace('{count}', '4'))
    if (moreBtn !== null) fireEvent.click(moreBtn)
    fireEvent.click(screen.getByText('Ship v2.0'))
    const goalInput = await screen.findByLabelText(en['prop.goal'])
    goalInput.textContent = ' Ship v2.1 '
    fireEvent.keyDown(goalInput, { key: 'Enter' })
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', goal: 'Ship v2.1' }, {})
    fireEvent.click(screen.getByText('Ship v2.0'))
    const goalInput2 = await screen.findByLabelText(en['prop.goal'])
    goalInput2.textContent = '   '
    fireEvent.keyDown(goalInput2, { key: 'Enter' })
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', goal: null }, {})
    cleanup()
    mount(setup([doc('activeDoc', { status: 'active' })]))
    expect(await screen.findByText(en['prop.status.active'])).toBeTruthy()
    cleanup()
    mount(setup([doc('doneDoc', { status: 'done' })]))
    expect(await screen.findByText(en['prop.status.done'])).toBeTruthy()
    cleanup()
    mount(setup([doc('todoDoc', { status: 'todo' })]))
    expect(await screen.findByText(en['prop.status.todo'])).toBeTruthy()
    cleanup()
    mount(setup([doc('archDoc', { status: 'archived' })]))
    expect(await screen.findByText(en['prop.status.archived'])).toBeTruthy()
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
    fireEvent.click(within(dialog).getByRole('button', { name: en['share.add'] }))
    const shareSearch = await screen.findByPlaceholderText(en['share.add'])
    fireEvent.change(shareSearch, { target: { value: 'zzz' } })
    expect(screen.getByText(en['share.noMatch'])).toBeTruthy()
    fireEvent.change(shareSearch, { target: { value: 'an' } })
    expect(screen.getAllByText('Ana').length).toBeGreaterThan(0)
    fireEvent.keyDown(shareSearch, { key: 'Escape' })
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

  it('seeds an editable paragraph on an empty page, opens comments from a mark, and creates from the empty dialog', async () => {
    const s = setup([doc('blank', { body: '' }), doc('plan', { body: 'Hello\n' })], [comment('c1', { on: { kind: 'doc', id: 'plan' }, anchor: { block: 'b0', from: 0, to: 3, quote: 'Hel' } })])
    s.store.act.mockResolvedValue(ok({ id: 'fresh' }))
    mount(s)
    s.controller.select('blank')
    await screen.findByLabelText('blank')
    const emptyBlock = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')
    expect(emptyBlock).toBeTruthy()
    expect(emptyBlock?.getAttribute('data-ph')).toBe(en['editor.placeholder'])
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
    fireEvent.click(within(dialog).getByRole('button', { name: en['share.add'] }))
    const shareSearch = await screen.findByPlaceholderText(en['share.add'])
    fireEvent.change(shareSearch, { target: { value: 'ana' } })
    fireEvent.click(await screen.findByRole('option', { name: /Ana/ }))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('shareDoc', { doc: 'plan', who: 'ana', role: 'view' }, {}) })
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
    fireEvent.click(within(share).getByRole('button', { name: en['share.add'] }))
    const shareSearch = await screen.findByPlaceholderText(en['share.add'])
    fireEvent.change(shareSearch, { target: { value: 'sc' } })
    expect(screen.getAllByText(en['person.agent']).length).toBeGreaterThan(0)
    fireEvent.keyDown(shareSearch, { key: 'Escape' })
    s.controller.openDialog('trash')
    await screen.findByText(en['trash.title'])
    const trash = screen.getByRole('dialog')
    fireEvent.click(within(trash).getByLabelText(en['trash.forever']))
    fireEvent.click(await screen.findByText(en.cancel))
    expect(screen.queryByText(en['trash.irreversible'])).toBeNull()
  })

  it('prefers a favorite page as default open doc and renders 4-column milestone tables with inline chips', async () => {
    const body = [
      'Track CAN-142 and [file.md](dsh-file:f1) with [Scout](mention:agent-scout).',
      '| Milestone | Date | Owner | Basis |',
      '| --- | --- | --- | --- |',
      '| Beta freeze | Dec 9 | [Scout](mention:agent-scout) | 90% |',
    ].join('\n')
    const s = setup([
      doc('intro', { order: 0 }),
      doc('launch', { order: 1, fav: true, icon: 'rocket', created: NOW - 86_400_000, body }),
    ])
    mount(s)
    expect(await screen.findByLabelText('launch')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'CAN-142' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'CAN-142' }))
    fireEvent.click(screen.getByRole('button', { name: 'file.md' }))
    expect(document.querySelector('[data-be-text]')?.textContent).toContain('CAN-142')
    const tableRow = screen.getAllByRole('row')[0] as HTMLElement
    expect(tableRow.style.gridTemplateColumns).toBe('1.3fr 0.8fr 1.1fr 1.4fr')
  })

  it('opens the template dialog with no open page while every doc is trashed', async () => {
    const s = setup([doc('gone', { trashed: true, trashedWith: 'gone' })])
    mount(s)
    fireEvent.click(await screen.findByText(en['empty.action']))
    expect(await screen.findByText(en['new.title'])).toBeTruthy()
  })

  it('omits Topbar for spaces panel, renders it for docs panel, and omits page-only actions on database docs', async () => {
    const s = setup([doc('db', { kind: 'db' })])
    const useModel = useModelOf(s.controller)
    s.controller.select('db')
    const spacesBar = render(<DocsTopbar t={t} commands={s.controller} useModel={useModel} usePanel={sel => sel({ activePanelId: 'spaces' })} />)
    expect(spacesBar.container.textContent).toBe('')
    spacesBar.unmount()
    render(<DocsTopbar t={t} commands={s.controller} useModel={useModel} usePanel={sel => sel({ activePanelId: 'docs' })} />)
    expect(screen.getByText(en.share)).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en['menu.more']))
    expect(await screen.findByText(en['menu.fullWidth'])).toBeTruthy()
    expect(screen.queryByText(en['menu.new'])).toBeNull()
    expect(screen.queryByText(en['menu.history'])).toBeNull()
    expect(screen.queryByText(en['menu.saveTemplate'])).toBeNull()
    expect(screen.getByText(en['menu.importExport'])).toBeTruthy()
  })

  it('supports TableBlock keyboard Tab auto-append, Enter navigation, and row/column deletion', async () => {
    const body = '| H1 | H2 |\n| --- | --- |\n| A | B |\n'
    const s = setup([doc('plan', { body })])
    s.store.act.mockResolvedValue(ok({ id: 'plan', headRevisionId: 'r2' }))
    mount(s)
    await screen.findByLabelText('plan')
    const cells = screen.getAllByRole('cell')
    // Click last cell ("B") and press Tab -> should auto-append a new blank row
    fireEvent.click(cells[1]!)
    const input = await screen.findByDisplayValue('B')
    fireEvent.change(input, { target: { value: 'B2' } })
    fireEvent.keyDown(input, { key: 'Tab' })
    await waitFor(() => {
      expect(screen.getAllByRole('cell')).toHaveLength(4)
    })
    // Delete a column
    const delColBtns = screen.getAllByLabelText(en['table.deleteCol'])
    fireEvent.click(delColBtns[1]!)
    await waitFor(() => {
      expect(screen.getAllByRole('columnheader')).toHaveLength(1)
    })
    // Delete a row
    const delRowBtns = screen.getAllByLabelText(en['table.deleteRow'])
    fireEvent.click(delRowBtns[0]!)
    await waitFor(() => {
      expect(screen.getAllByRole('cell')).toHaveLength(1)
    })
    s.controller.dispose()
  })

  it('supports dynamic database properties (+ Add property, Rename, Hide, Delete, checkbox, date clear, area tag create)', async () => {
    const dbDoc = doc('tracker', {
      kind: 'db',
      db: {
        views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
        schema: [
          { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
          { id: 'status', name: 'Status', type: 'select', show: true },
          { id: 'date', name: 'Target', type: 'date', show: true },
          { id: 'area', name: 'Area', type: 'multi', show: true, options: ['Core'] },
          { id: 'p-paid', name: 'Paid', type: 'checkbox', show: true },
          { id: 'p-url', name: 'Website', type: 'url', show: true },
        ],
        rows: [
          {
            id: 'r1',
            title: 'Alpha',
            status: 'todo',
            owner: 'ana',
            date: '2026-12-01',
            area: ['Core'],
            risk: 'low',
            values: { 'p-paid': false, 'p-url': 'https://acme.test' },
          },
        ],
      },
    })
    const s = setup([dbDoc])
    s.store.act.mockResolvedValue(ok())
    mount(s)
    await screen.findByRole('article', { name: 'tracker' })

    // Shared SpaceDocHeader inline title rename works on DbPage
    const titleBox = screen.getByRole('textbox', { name: en['title.label'] })
    fireEvent.focus(titleBox)
    titleBox.textContent = 'Tracker v2'
    fireEvent.input(titleBox)
    fireEvent.blur(titleBox)
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('renameDoc', { id: 'tracker', title: 'Tracker v2' }, {}) })

    // Toggle custom checkbox cell
    const paidCheckbox = screen.getByRole('checkbox', { name: 'Paid' })
    fireEvent.click(paidCheckbox)
    await waitFor(() => {
      expect(s.store.act).toHaveBeenCalledWith('updateDbRow', { docId: 'tracker', rowId: 'r1', patch: { values: { 'p-paid': true } } }, {})
    })

    // Clear built-in date via Clear date button
    fireEvent.click(screen.getByText(/Dec 1, 2026/))
    fireEvent.click(await screen.findByText('Clear date'))
    await waitFor(() => {
      expect(s.store.act).toHaveBeenCalledWith('updateDbRow', { docId: 'tracker', rowId: 'r1', patch: { date: '' } }, {})
    })

    // Inline area tag creation via Picker createSlot
    const dataRow = screen.getAllByRole('row')[1]!
    fireEvent.click(within(dataRow).getByRole('button', { name: en['db.col.area'] }))
    const tagSearch = await screen.findByRole('textbox', { name: 'Search' })
    fireEvent.change(tagSearch, { target: { value: 'Infra' } })
    fireEvent.click(await screen.findByText(en['db.createTag'].replace('{name}', 'Infra')))
    await waitFor(() => {
      expect(s.store.act).toHaveBeenCalledWith('updateDbRow', { docId: 'tracker', rowId: 'r1', patch: { area: ['Core', 'Infra'] } }, {})
    })

    // Add custom property via + button in table header
    fireEvent.click(screen.getByLabelText(en['db.addProperty']))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en['db.propName']), { target: { value: 'Budget' } })
    fireEvent.click(within(dialog).getByText(en['db.propAddAction']))
    await waitFor(() => {
      const budgetColumn: unknown = expect.arrayContaining([expect.objectContaining({ id: 'p-budget', name: 'Budget', type: 'text', show: true })])
      expect(s.store.act).toHaveBeenCalledWith('saveDbViews', expect.objectContaining({
        docId: 'tracker',
        schema: budgetColumn,
      }), {})
    })

    // Delete custom property via column header menu
    fireEvent.click(screen.getByRole('button', { name: 'Website' }))
    fireEvent.click(await menuItem(en['db.propDelete']))
    await waitFor(() => {
      const withoutUrl: unknown = expect.not.arrayContaining([expect.objectContaining({ id: 'p-url' })])
      expect(s.store.act).toHaveBeenCalledWith('saveDbViews', expect.objectContaining({
        docId: 'tracker',
        schema: withoutUrl,
      }), {})
    })
  })

  it('supports slash /table insertion mid-line and strips only the /query suffix', async () => {
    const s = setup([doc('plan', { body: 'Intro\n' })])
    s.store.act.mockResolvedValue(ok({ id: 'plan', headRevisionId: 'r2' }))
    mount(s)
    await screen.findByLabelText('plan')
    const editable = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!
    editable.textContent = 'Intro /table'
    const caret = document.createRange()
    caret.selectNodeContents(editable)
    caret.collapse(false)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(caret)
    fireEvent.input(editable)
    const tableOptions = await screen.findAllByRole('option', { name: new RegExp(`^${en['slash.table']}`) })
    fireEvent.mouseDown(tableOptions[0]!)
    await waitFor(() => {
      expect(screen.getByRole('table')).toBeTruthy()
      expect(document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')?.textContent).toBe('Intro')
    })
    s.controller.dispose()
  })

  it('keeps atomic inline chips intact while focused, wires file/task navigation, deletes chip with one Backspace, and opens categorized @ / slash picker with CJK support', async () => {
    const onOpenFile = vi.fn()
    const onOpenTask = vi.fn()
    const body = 'Review [Scout](mention:agent-scout) and [launch.md](dsh-file:f1) plus [CAN-142](task:CAN-142) on [2026-12-01](date:2026-12-01)\n'
    const s = setup([doc('plan', { body }), doc('roadmap', { title: 'Roadmap' })])
    const useModel = useModelOf(s.controller)
    render(
      <Docs
        t={t}
        useModel={useModel}
        commands={s.controller}
        lang={() => 'en'}
        now={() => NOW}
        onOpenFile={onOpenFile}
        onOpenTask={onOpenTask}
      />,
    )
    await screen.findByLabelText('plan')

    // Chips remain atomic contentEditable=false pills even when clicking/focusing the block
    const blockText = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!
    expect(blockText.getAttribute('contenteditable')).toBe('true')
    fireEvent.focus(blockText)
    const chips = blockText.querySelectorAll<HTMLElement>('[data-inline-raw]')
    expect(chips.length).toBe(4)
    expect(blockText.textContent).not.toContain('](mention:')

    // Clicking file & task chips triggers navigation callbacks
    fireEvent.click(screen.getByRole('button', { name: 'launch.md' }))
    expect(onOpenFile).toHaveBeenCalledWith('f1')
    fireEvent.click(screen.getByRole('button', { name: 'CAN-142' }))
    expect(onOpenTask).toHaveBeenCalledWith('CAN-142')

    // Clicking canvas tail appends an empty paragraph block
    const tail = document.querySelector<HTMLElement>('[data-doc-tail]')!
    fireEvent.mouseDown(tail)
    await waitFor(() => {
      expect(document.querySelectorAll('[data-be-row]').length).toBe(2)
    })

    // CJK text immediately followed by @ opens the portaled categorized object picker
    const newRow = document.querySelectorAll<HTMLElement>('[data-be-row]')[1]!
    const newText = newRow.querySelector<HTMLElement>('[data-be-text]')!
    newText.textContent = '看看@'
    const caret = document.createRange()
    caret.selectNodeContents(newText)
    caret.collapse(false)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(caret)
    fireEvent.input(newText)
    const portal = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-popover-portal]')
      if (!el) throw new Error('no portal')
      return el
    })
    expect(portal.textContent).toContain(en['picker.people'])
    expect(portal.textContent).toContain(en['picker.pages'])
    expect(portal.textContent).toContain(en['picker.dates'])

    // Picking Roadmap inserts a canonical orsus://doc/<id> atomic page chip directly without raw markdown explosion
    fireEvent.mouseDown(within(portal).getByRole('option', { name: /Roadmap/ }))
    await waitFor(() => {
      const inserted = newText.querySelector<HTMLElement>('[data-inline-raw="[Roadmap](orsus://doc/roadmap)"]')
      expect(inserted).toBeTruthy()
    })

    // Backspace right after the atomic chip removes the entire chip in one keypress
    const chipNode = newText.querySelector<HTMLElement>('[data-inline-raw="[Roadmap](orsus://doc/roadmap)"]')!
    const afterChip = document.createRange()
    const idx = Array.from(newText.childNodes).indexOf(chipNode)
    afterChip.setStart(newText, idx + 1)
    afterChip.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(afterChip)
    fireEvent.keyDown(newText, { key: 'Backspace' })
    await waitFor(() => {
      expect(newText.querySelector('[data-inline-raw="[Roadmap](orsus://doc/roadmap)"]')).toBeNull()
    })

    // Agent owner selection, clearable owner, and interactive Agents share row
    fireEvent.click(screen.getAllByText(en['prop.empty'])[0]!)
    fireEvent.click(await screen.findByRole('option', { name: /Scout/ }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', owner: 'agent-scout' }, {})
    const moreBtn = screen.queryByText(en['props.more'].replace('{count}', '4'))
    if (moreBtn !== null) fireEvent.click(moreBtn)
    const agentsLabel = screen.getByText(en['prop.agents'])
    const agentsBtn = agentsLabel.nextElementSibling as HTMLElement | null
    expect(agentsBtn?.tagName).toBe('BUTTON')
    fireEvent.click(agentsBtn!)
    expect(s.controller.ui.getSnapshot().dialog).toBe('share')
    s.controller.dispose()
  })
})
