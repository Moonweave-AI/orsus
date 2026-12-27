// @vitest-environment jsdom
/** The Docs panel and its top-bar actions in every state, and every action they send. */
import { useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { DocPage } from '../src/client/DocPage.tsx'
import { DocsController, type DocsModel } from '../src/client/controller.ts'
import { Docs } from '../src/client/Docs.tsx'
import { en } from '../src/client/locales.ts'
import { DocsTopbar } from '../src/client/Topbar.tsx'
import type { Person } from '../src/client/types.ts'
import { comment, doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
vi.stubGlobal('Highlight', class { readonly ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } })
// jsdom lays out no text, so a range reports no line boxes.
Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
afterEach(cleanup)

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana', kind: 'human', self: true }, { id: 'bob', name: 'Bob', kind: 'human', self: false },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false },
]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const NOW = 1_000_000_000

interface Setup extends ReturnType<typeof fakeStore> {
  readonly controller: DocsController
  readonly defaultDocId: string | null
}

function setup(
  docs = [doc('plan', { by: 'ana', icon: '🚀' }), doc('notes', { parent: 'plan' })],
  comments = [comment('c1')],
  openFirst = true,
): Setup {
  const fake = fakeStore(docs, comments)
  const controller = new DocsController(fake.store as never, peopleSource)
  const first = openFirst ? docs.find(item => item.trashed !== true) : undefined
  return { ...fake, controller, defaultDocId: first?.id ?? null }
}

function useModelOf(controller: DocsController) {
  const { source } = controller
  const subscribe = (listener: () => void): (() => void) => source.subscribe(listener)
  const snapshot = (): DocsModel => source.getSnapshot()
  return <T,>(select: (model: DocsModel) => T): T => select(useSyncExternalStore(subscribe, snapshot))
}

function mount(s: Setup, extra: ReactNode = null) {
  const snap = s.controller.ui.getSnapshot()
  if (s.defaultDocId !== null && snap.docId === null && snap.pendingDocId === null) {
    s.controller.select(s.defaultDocId)
  }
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
  it('offers one new-page button on an empty start page, and it creates a page', async () => {
    const s = setup([])
    s.set('doc', 'ready', [])
    mount(s)
    expect(screen.getByRole('heading', { name: en['empty.title'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['home.newBlank'] }))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createDoc', expect.objectContaining({ kind: 'page' }), expect.anything()) })
  })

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
    expect(await screen.findByRole('dialog', { name: en['new.title'] })).toBeTruthy()
    view.unmount()
  })

  it('opens the first page, shows its properties, and reports a failed body read', async () => {
    const s = setup(undefined, undefined, false)
    s.store.read.mockResolvedValueOnce({ ok: true, value: null })
    s.controller.select('plan')
    mount(s)
    expect(await screen.findByText(en['error.page.title'])).toBeTruthy()
    fireEvent.click(screen.getByText(en.retry))
    expect(await screen.findByLabelText('plan')).toBeTruthy()
    // A page without properties shows the command that adds the first one.
    expect(screen.queryByText(en['prop.owner'])).toBeNull()
    fireEvent.click(screen.getByText(en['props.add']))
    expect(screen.getByText(en['prop.owner'])).toBeTruthy()
    fireEvent.click(screen.getByText(en['props.more'].replace('{count}', '4')))
    expect(screen.getByText(en['props.hide'])).toBeTruthy()
  })

  it('shows offline and conflict banners', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    s.link('reconnecting')
    fireEvent.click(within((await screen.findByText(en['bar.offline'])).parentElement!).getByRole('button', { name: en.close }))
    expect(screen.queryByText(en['bar.offline'])).toBeNull()
    act(() => { s.link('live') })
    act(() => { s.link('reconnecting') })
    expect(await screen.findByText(en['bar.offline'])).toBeTruthy()
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    s.controller.edit('plan', [])
    await s.controller.flush()
    fireEvent.click(await screen.findByText(en['bar.reload']))
    await waitFor(() => { expect(screen.queryByText(en['bar.conflict'])).toBeNull() })
  })

  it('keeps a failed database description with a retry, and shows the conflict of the open page only', async () => {
    const s = setup([doc('db', { kind: 'db' }), doc('other')], [])
    mount(s)
    await waitFor(() => { expect(s.controller.ui.getSnapshot().body?.status).toBe('ready') })
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'x' } })
    s.controller.editRaw('db', 'typed description')
    await act(() => s.controller.flush())
    expect(screen.getByRole('alert').textContent).toContain(en['save.failed'])
    expect(s.controller.ui.getSnapshot().body?.text).toBe('typed description')
    act(() => { s.controller.select('other') })
    expect(screen.queryByText(en['save.failed'])).toBeNull()
    act(() => { s.controller.select('db') })
    fireEvent.click(await screen.findByText(en.retry))
    await waitFor(() => { expect(screen.queryByText(en['save.failed'])).toBeNull() })
    expect(s.store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'db', text: 'typed description', expectedHeadId: 'db-r1' }, {})
  })

  it('says on another page that the text of a left page was not saved, and opens it', async () => {
    const s = setup([doc('p'), doc('other')])
    s.controller.select('p')
    mount(s)
    await waitFor(() => { expect(s.controller.ui.getSnapshot().body?.status).toBe('ready') })
    s.controller.editRaw('p', 'typed text')
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'x' } })
    act(() => { s.controller.select('other') })
    expect(await screen.findByText(en['notice.leftUnsaved'].replace('{title}', 'p'))).toBeTruthy()
    fireEvent.click(screen.getByText(en['notice.openPage']))
    expect(s.controller.ui.getSnapshot()).toMatchObject({ docId: 'p', save: 'error' })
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
    fireEvent.click(await screen.findByRole('tab', { name: 'Icons' }))
    fireEvent.click(await screen.findByRole('button', { name: 'folder' }))
    expect(s.store.act).toHaveBeenCalledWith('setDocIcon', { id: 'plan', icon: 'icon:lucide:folder:default' }, {})
    fireEvent.click(screen.getByLabelText(en['icon.change']))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove icon' }))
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
    const choose = async (label: string): Promise<void> => {
      fireEvent.click(screen.getAllByRole('button', { name: en['comments.actions'] })[0]!)
      fireEvent.click(await screen.findByRole('menuitem', { name: label }))
    }
    await choose(en['comments.reply'])
    fireEvent.change(screen.getByLabelText(en['comments.reply']), { target: { value: 'ok' } })
    fireEvent.keyDown(screen.getByLabelText(en['comments.reply']), { key: 'Enter' })
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createComment', expect.objectContaining({ parent: 'c1', text: 'ok' }), {}) })
    await choose(en['comments.resolve'])
    await choose(en['comments.delete'])
    expect(screen.getByText(en['comments.detached'].replace('{quote}', 'x'))).toBeTruthy()
    fireEvent.click(screen.getByText(en['comments.resolvedTab'].replace('{count}', '1')))
    await choose(en['comments.reopen'])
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
    const s = setup([doc('plan', { by: 'ana', owner: 'ana', body }), doc('notes', { parent: 'plan' })])
    mount(s)
    await screen.findByLabelText('plan')
    expect(screen.getByText('Scout')).toBeTruthy()
    expect(screen.getAllByText('Ana').length).toBeGreaterThan(1)
    expect(screen.getByText('Ghost')).toBeTruthy()
    expect(screen.getByText('Former member')).toBeTruthy()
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
    expect(text).toContain('Former member')
    expect(text).toContain('Emoji Doc')
    expect(text).toContain('Alias')
    expect(text).toContain('Hidden Doc')
    expect(document.querySelector('img[src="https://example.test/a.png"]')).not.toBeNull()
  })

  it('edits status, project, owner, and goal metadata properties through setDocMeta', async () => {
    const s = setup([doc('plan', { by: 'ana', owner: 'ana', status: 'draft', project: 'p1', goal: 'g1', created: NOW - 86_400_000 })])
    s.offer('project', [{ id: 'p1', name: 'Launch' }, { id: 'p2', name: 'Website' }, { id: 'p3', name: 'Old one', status: 'trashed' }])
    s.offer('goal', [{ id: 'g1', title: 'Ship v2.0' }, { id: 'g2', title: 'Ship v2.1' }])
    mount(s)
    await screen.findByLabelText('plan')
    fireEvent.click(screen.getByText(en['prop.status.draft']))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.status.progress'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', status: 'progress' }, {})
    fireEvent.click(screen.getByText(en['prop.status.draft']))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.status.unset'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', status: null }, {})
    fireEvent.click(screen.getByText('Launch'))
    const website = await screen.findByRole('option', { name: 'Website' })
    expect(screen.queryByRole('option', { name: 'Old one' })).toBeNull()
    fireEvent.click(website)
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', project: 'p2' }, {})
    fireEvent.click(screen.getByText('Launch'))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.empty'] }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', project: null }, {})
    fireEvent.click(screen.getByText('Ana'))
    fireEvent.click(await screen.findByRole('option', { name: /Bob/ }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', owner: 'bob' }, {})
    const moreBtn = screen.queryByText(en['props.more'].replace('{count}', '4'))
    if (moreBtn !== null) fireEvent.click(moreBtn)
    fireEvent.click(screen.getByText('Ship v2.0'))
    fireEvent.click(await screen.findByRole('option', { name: 'Ship v2.1' }))
    expect(s.store.act).toHaveBeenCalledWith('setDocMeta', { id: 'plan', goal: 'g2' }, {})
    fireEvent.click(screen.getByText('Ship v2.0'))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.empty'] }))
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
    fireEvent.click(screen.getByRole('button', { name: en.share }))
    expect(s.controller.ui.getSnapshot().dialog).toBe('share')
    s.controller.openDialog(null)
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    for (const [label, dialog] of [[en['menu.new'], 'templates'], [en['menu.move'], 'move'], [en['menu.trash'], 'trash'], [en['menu.delete'], 'delete']] as const) {
      fireEvent.click(await screen.findByText(label))
      expect(s.controller.ui.getSnapshot().dialog).toBe(dialog)
      s.controller.openDialog(null)
      fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    }
    fireEvent.click(await screen.findByText(en['menu.fullWidth']))
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    fireEvent.click(await screen.findByText(en['menu.duplicate']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createDoc', expect.objectContaining({ title: `plan ${en['menu.copySuffix']}` }), {}) })
  })

  it('toggles the open page as a favorite and lists favorite pages in the page menu', async () => {
    const s = setup([doc('plan'), doc('pinned', { title: 'Pinned page', fav: true })])
    s.controller.select('plan')
    mount(s)
    fireEvent.click(await screen.findByRole('button', { name: en['menu.label'] }))
    fireEvent.click(await menuItem(en['sidebar.favorite']))
    expect(s.store.act).toHaveBeenCalledWith('toggleDocFav', { id: 'plan', fav: true }, {})
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    expect(await screen.findByText(en['sidebar.favorites'])).toBeTruthy()
    fireEvent.click(await menuItem('Pinned page'))
    expect(s.controller.source.getSnapshot().ui.docId).toBe('pinned')
  })

  it('treats the first connection as online', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    s.link('connecting')
    expect(screen.queryByText(en['bar.offline'])).toBeNull()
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
    expect(screen.getByRole('button', { name: en.share })).toBeTruthy()
  })

  it('hides Saved before any write, reports a failed writeDoc with Retry, and shows Saved only after write succeeds', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    expect(screen.queryByText(en.saved)).toBeNull()
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.page/forbidden' } })
    act(() => { s.controller.edit('plan', [{ id: 'b0', type: 'p', text: 'blocked' }]) })
    await act(async () => { await s.controller.flush() })
    expect(screen.queryByText(en.saved)).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain(en['reason.knowledge.page/forbidden'])
    s.store.act.mockResolvedValueOnce(ok({ id: 'plan', headRevisionId: 'plan-r2' }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(screen.getByText(en.saved)).toBeTruthy() })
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
    const shareSearch = within(dialog).getByPlaceholderText(en['share.add'])
    fireEvent.change(shareSearch, { target: { value: 'zzz' } })
    expect(screen.getByText(en['share.noMatch'])).toBeTruthy()
    fireEvent.change(shareSearch, { target: { value: 'an' } })
    expect(screen.getAllByText('Ana').length).toBeGreaterThan(0)
    fireEvent.change(shareSearch, { target: { value: '' } })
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
    const shareSearch = within(dialog).getByPlaceholderText(en['share.add'])
    fireEvent.change(shareSearch, { target: { value: 'ana' } })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Ana/ }))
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

  it('takes an Undo notice away when the next action starts, and keeps a failure notice', async () => {
    const trashed = (id: string, over = {}) => doc(id, { trashed: true, trashedWith: id, ...over })
    const s = setup([doc('plan'), trashed('old')])
    s.store.act.mockResolvedValue({ ...ok(), undo: { id: 'u', label: { key: 'x' }, undo: async () => ok() } })
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('trash')
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getAllByText(en['trash.restore'])[0]!)
    await screen.findByText(en.undo)
    s.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    await act(() => s.controller.run('toggleDocFav', { id: 'plan', fav: true }))
    expect(screen.queryByText(en.undo)).toBeNull()
    fireEvent.click(within(dialog).getAllByText(en['trash.restore'])[0]!)
    const failure = await screen.findByText(en['reason.knowledge.changed'])
    await act(() => s.controller.run('toggleDocFav', { id: 'plan', fav: false }))
    expect(failure.isConnected).toBe(true)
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
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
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
    const shareSearch = within(share).getByPlaceholderText(en['share.add'])
    fireEvent.change(shareSearch, { target: { value: 'sc' } })
    expect(screen.getAllByText(en['person.agent']).length).toBeGreaterThan(0)
    fireEvent.change(shareSearch, { target: { value: '' } })
    s.controller.openDialog('trash')
    await screen.findByText(en['trash.title'])
    const trash = screen.getByRole('dialog')
    fireEvent.click(within(trash).getByLabelText(en['trash.forever']))
    fireEvent.click(await screen.findByText(en.cancel))
    expect(screen.queryByText(en['trash.irreversible'])).toBeNull()
  })

  it('opens the start page with favorites and recent cards, then opens a favorite page with 4-column milestone tables', async () => {
    const body = [
      'Track CAN-142 and [file.md](dsh-file:f1) with [Scout](mention:agent-scout).',
      '| Milestone | Date | Owner | Basis |',
      '| --- | --- | --- | --- |',
      '| Beta freeze | Dec 9 | [Scout](mention:agent-scout) | 90% |',
    ].join('\n')
    const s = setup([
      doc('intro', { order: 0, updated: NOW - 10_000 }),
      doc('launch', { order: 1, fav: true, icon: 'rocket', created: NOW - 86_400_000, updated: NOW - 1_000, body }),
    ], [comment('c1')], false)
    mount(s)
    expect(await screen.findByRole('heading', { name: en['home.title'] })).toBeTruthy()
    const favSection = screen.getByRole('region', { name: en['home.favorites'] })
    expect(within(favSection).getByRole('button', { name: 'launch' })).toBeTruthy()
    const recentSection = screen.getByRole('region', { name: en['home.recent'] })
    const recentCards = recentSection.querySelectorAll('[data-doc-card]')
    expect(Array.from(recentCards, el => el.getAttribute('data-doc-card'))).toEqual(['intro'])
    fireEvent.click(within(favSection).getByRole('button', { name: 'launch' }))
    expect(await screen.findByRole('article', { name: 'launch' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'CAN-142' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'CAN-142' }))
    fireEvent.click(screen.getByRole('button', { name: 'file.md' }))
    expect(document.querySelector('[data-be-text]')?.textContent).toContain('CAN-142')
    const tableRow = screen.getAllByRole('row')[0] as HTMLElement
    expect(tableRow.style.gridTemplateColumns).toBe('1.3fr 0.8fr 1.1fr 1.4fr')
  })

  it('stars a recent card, creates a blank page from the start page, and offers useful starts on an empty page', async () => {
    const s = setup([doc('intro', { order: 0, fav: false, updated: NOW - 5_000 })], [], false)
    s.store.act.mockImplementation(async (action?: string) => {
      if (action === 'createDoc') {
        const blank = doc('fresh', { title: en['title.untitled'], body: '' })
        s.set('doc', 'ready', [doc('intro', { order: 0 }), blank])
        return ok({ id: 'fresh' })
      }
      return ok()
    })
    mount(s)
    const favToggle = await screen.findByRole('button', { name: en['sidebar.favorite'] })
    fireEvent.click(favToggle)
    await waitFor(() => {
      expect(s.store.act).toHaveBeenCalledWith('toggleDocFav', { id: 'intro', fav: true }, {})
    })
    fireEvent.click(screen.getByRole('button', { name: en['home.newBlank'] }))
    await waitFor(() => {
      expect(s.store.act).toHaveBeenCalledWith('createDoc', {
        title: en['title.untitled'], parent: null, kind: 'page',
      }, {})
    })
    expect(await screen.findByText(en['empty.starts'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en['starter.meeting'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['starter.brief'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['empty.chip.tasks'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['starter.db'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['empty.chip.template'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['empty.chip.import'] })).toBeTruthy()
  })

  it('opens the template dialog with no open page while every doc is trashed', async () => {
    const s = setup([doc('gone', { trashed: true, trashedWith: 'gone' })])
    mount(s)
    fireEvent.click(await screen.findByText(en['empty.action']))
    expect(await screen.findByRole('dialog', { name: en['new.title'] })).toBeTruthy()
  })

  it('omits Topbar for spaces panel, renders it for docs panel, and omits page-only actions on database docs', async () => {
    const s = setup([doc('db', { kind: 'db' })])
    const useModel = useModelOf(s.controller)
    s.controller.select('db')
    const spacesBar = render(<DocsTopbar t={t} commands={s.controller} useModel={useModel} usePanel={sel => sel({ activePanelId: 'spaces' })} />)
    expect(spacesBar.container.textContent).toBe('')
    spacesBar.unmount()
    render(<DocsTopbar t={t} commands={s.controller} useModel={useModel} usePanel={sel => sel({ activePanelId: 'docs' })} />)
    expect(screen.getByRole('button', { name: en.share })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    expect(await screen.findByText(en['menu.fullWidth'])).toBeTruthy()
    expect(screen.queryByText(en['menu.new'])).toBeNull()
    expect(screen.queryByText(en['menu.history'])).toBeNull()
    expect(screen.getByText(en['menu.saveTemplate'])).toBeTruthy()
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
    fireEvent.click(within(dataRow).getByRole('button', { name: new RegExp(`^${en['db.col.area']} ·`) }))
    const tagSearch = await screen.findByRole('textbox', { name: 'Search' })
    fireEvent.change(tagSearch, { target: { value: 'Infra' } })
    fireEvent.click(await screen.findByText(en['db.createTag'].replace('{name}', 'Infra')))
    await waitFor(() => {
      expect(s.store.act).toHaveBeenCalledWith('updateDbRow', { docId: 'tracker', rowId: 'r1', patch: { area: ['Core', 'Infra'] } }, {})
    })

    // Add custom property from the Properties menu
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    fireEvent.click(screen.getByRole('button', { name: en['db.newProperty'] }))
    const typeList = screen.getByRole('group', { name: en['db.newPropertyType'] })
    fireEvent.click(within(typeList).getByRole('button', { name: en['db.propType.number'] }))
    expect(screen.queryByRole('group', { name: en['db.newPropertyType'] })).toBeNull()
    await waitFor(() => {
      const added: unknown = expect.arrayContaining([
        expect.objectContaining({ id: expect.stringMatching(/^p-\d+$/) as string, name: expect.stringMatching(/^Property \d+$/) as string, type: 'number', show: true }),
      ])
      expect(s.store.act).toHaveBeenCalledWith('saveDbViews', expect.objectContaining({
        docId: 'tracker',
        schema: added,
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

  it('saves nothing to the page it now shows when a sub-page made on the page shown before arrives', async () => {
    const plan = doc('plan', { body: 'Intro\n' })
    const zed = doc('zed', { body: 'Zed\n' })
    const s = setup([plan, zed])
    let created: (result: ReturnType<typeof ok>) => void = () => undefined
    s.store.act.mockImplementation(() => new Promise((resolve) => { created = resolve }))
    const edit = vi.spyOn(s.controller, 'edit')
    const page = (shown: typeof plan, text: string) => <DocPage
      t={t} lang="en" now={NOW} commands={s.controller} doc={shown} docs={[plan, zed]} comments={[]} people={[]} onOpen={vi.fn()}
      body={{ id: shown.id, status: 'ready', text, headRevisionId: 'h', epoch: 1 }} />
    const view = render(page(plan, 'Intro\n'))
    const editable = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!
    editable.textContent = 'Intro /subpage'
    const caret = document.createRange()
    caret.selectNodeContents(editable)
    caret.collapse(false)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(caret)
    fireEvent.input(editable)
    fireEvent.mouseDown((await screen.findAllByRole('option', { name: new RegExp(`^${en['slash.subpage']}`) }))[0]!)
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('createDoc', expect.anything(), expect.anything()) })

    view.rerender(page(zed, 'Zed\n'))
    edit.mockClear()
    await act(async () => { created(ok({ id: 'new-child' })) })

    expect(edit).not.toHaveBeenCalled()
    s.controller.dispose()
  })

  it('leaves the name field of an unnamed page empty and keeps its property action beside an icon and a cover', async () => {
    const s = setup([doc('plan', { title: en['title.untitled'], icon: '🚀', cover: 'ocean' })])
    mount(s)
    expect(await screen.findByRole('button', { name: en['props.add'] })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: en['title.label'] }).textContent).toBe('')
    s.controller.dispose()
  })

  it('keeps atomic inline chips intact while focused, wires file/task navigation, deletes chip with one Backspace, and opens categorized @ / slash picker with CJK support', async () => {
    const onOpenFile = vi.fn()
    const onOpenTask = vi.fn()
    const body = 'Review [Scout](mention:agent-scout) and [launch.md](dsh-file:f1) plus [CAN-142](task:CAN-142) on [2026-12-01](date:2026-12-01)\n'
    const s = setup([doc('plan', { body }), doc('roadmap', { title: 'Roadmap' })])
    s.controller.select('plan')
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
    fireEvent.click(screen.getByText(en['props.add']))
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

describe('banners above the page', () => {
  const refuseWrite = async (s: Setup): Promise<void> => {
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    s.controller.edit('plan', [])
    await s.controller.flush()
  }
  const wrote = (actor: string) => async () => ({
    ok: true as const, value: { items: [{ op: 'writeDoc', result: 'applied', actor: { id: actor } }] as never[] },
  })

  it.each([
    ['bob', t('bar.conflictBy', { name: 'Bob' })],
    ['ana', en['bar.conflictSelf']],
  ])('names who saved over the page (%s) and opens the history to compare', async (actor, message) => {
    const s = setup()
    s.store.activity.mockImplementation(wrote(actor))
    mount(s)
    await screen.findByLabelText('plan')
    await refuseWrite(s)
    expect(await screen.findByText(message)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['bar.compare'] }))
    expect(s.controller.ui.getSnapshot().dialog).toBe('history')
  })

  const reading = (s: Setup, extra: object): void => {
    s.store.read.mockImplementation(async (_kind: string, id: string) => (
      { ok: true as const, value: { ...s.store.find('doc', id), ...extra } as never }))
  }

  it('names the access button for a member who may only view, and offers no control in it', async () => {
    const s = setup()
    reading(s, { access: 'view' })
    mount(s)
    fireEvent.click(await screen.findByRole('button', { name: en['share.access'] }))
    expect(screen.queryByRole('button', { name: en.share })).toBeNull()
    expect(screen.getByText(en['share.viewer'])).toBeTruthy()
    expect(screen.queryByLabelText(en['share.add'])).toBeNull()
  })

  it('offers no control to a viewer when the Host cannot be asked who may share', async () => {
    const s = setup()
    reading(s, { access: 'view' })
    mount(s)
    const button = await screen.findByRole('button', { name: en['share.access'] })
    s.store.read.mockResolvedValue({ ok: false } as never)
    fireEvent.click(button)
    await screen.findByText(en['share.viewer'])
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByLabelText(en['share.add'])).toBeNull()
  })

  it('says a view-only page is view-only', async () => {
    const s = setup()
    reading(s, { access: 'view' })
    mount(s)
    expect(await screen.findByText(t('bar.viewOnly', { name: 'Ana' }), { exact: false })).toBeTruthy()
  })

  it('undoes an agent change by writing the earlier text over the revision shown', async () => {
    const s = setup([doc('plan', { body: 'After\n' })])
    reading(s, { agentChange: { by: 'agent-scout', revisionId: 'plan-r1', before: 'Before\n', at: NOW } })
    mount(s)
    fireEvent.click(await screen.findByRole('button', { name: en['bar.undoAll'] }))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith(
      'writeDoc', { id: 'plan', text: expect.stringContaining('Before') as string, expectedHeadId: 'plan-r1' }, {}) })
    await waitFor(() => { expect(screen.queryByRole('button', { name: en['bar.undoAll'] })).toBeNull() })
  })

  it('keeps the agent change on offer when the write is refused', async () => {
    const s = setup([doc('other', { body: 'After\n' })])
    reading(s, { agentChange: { by: 'agent-scout', revisionId: 'other-r1', before: 'Before\n', at: NOW } })
    s.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    mount(s)
    fireEvent.click(await screen.findByRole('button', { name: en['bar.undoAll'] }))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('writeDoc', expect.anything(), {}) })
    expect(screen.getByRole('button', { name: en['bar.undoAll'] })).toBeTruthy()
  })
})

describe('database page head and template creation', () => {
  it('saves an edited description and reports one the Host refuses', async () => {
    const s = setup([doc('db', { kind: 'db', body: 'Old', icon: '🚀', db: { views: [], schema: [], rows: [] } })])
    mount(s)
    const description = await screen.findByRole('textbox', { name: en['db.description'] })
    const type = (text: string): void => {
      fireEvent.focus(description)
      description.textContent = text
      fireEvent.input(description)
      fireEvent.blur(description)
    }
    type('Old')
    expect(s.store.act).not.toHaveBeenCalledWith('writeDoc', expect.anything(), expect.anything())
    type('New words')
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('writeDoc', expect.objectContaining({ id: 'db' }), {}) })
    s.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    type('Refused words')
    expect(await screen.findByText(en['reason.knowledge.changed'])).toBeTruthy()
  })

  it('opens the page it made from the new page dialog', async () => {
    const s = setup()
    s.store.act.mockImplementation(async (action?: string) => {
      if (action === 'createDoc') s.set('doc', 'ready', [doc('plan'), doc('fresh')])
      return ok({ id: 'fresh' })
    })
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.openDialog('templates')
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${en['new.create']}`) }))
    expect(await screen.findByLabelText('fresh')).toBeTruthy()
  })

  it('closes the comments from the panel', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    s.controller.toggleComments()
    const field = await screen.findByLabelText(en['comments.add'])
    fireEvent.keyDown(field.parentElement!, { key: 'Escape' })
    await waitFor(() => { expect(s.controller.ui.getSnapshot().commentsOpen).toBe(false) })
  })
})

describe('an empty page', () => {
  const agent = 'Scout'
  const mountWith = (runner?: (request: { signal: AbortSignal }) => Promise<unknown>) => {
    const fake = fakeStore([doc('plan', { body: '' }), doc('zed', { body: 'Hi\n' })])
    const controller = new DocsController(fake.store as never, peopleSource, runner as never)
    const s: Setup = { ...fake, controller, defaultDocId: 'plan' }
    mount(s)
    return s
  }
  const written = (s: Setup): string => (s.store.act.mock.calls.findLast(call => call[0] === 'writeDoc')![1] as { text: string }).text
  const chip = async (name: string): Promise<HTMLElement> => screen.findByRole('button', { name })

  it.each([
    [en['starter.meeting'], en['empty.chip.discussion']],
    [en['empty.chip.tasks'], en['empty.chip.confirm']],
  ])('starts from the %s outline', async (name, text) => {
    const s = mountWith()
    fireEvent.click(await chip(name))
    await s.controller.flush()
    expect(written(s)).toContain(text)
  })

  it('offers an inline database block', async () => {
    const s = mountWith()
    fireEvent.click(await chip(en['starter.db']))
    expect(await screen.findByRole('button', { name: en['block.db.createInline'] })).toBeTruthy()
    await s.controller.flush()
  })

  it('writes the draft the agent returns after anything typed meanwhile', async () => {
    let finish: (result: unknown) => void = () => undefined
    const s = mountWith(() => new Promise((resolve) => { finish = resolve }))
    fireEvent.click(await chip(t('empty.chip.draft', { name: agent })))

    expect(screen.getByText(en['empty.draft.busy'])).toBeTruthy()
    const line = document.querySelector<HTMLElement>('[data-be-text]')!
    line.textContent = 'Mine'
    fireEvent.input(line)
    await act(async () => { finish({ ok: true, text: 'Drafted' }) })
    await s.controller.flush()
    expect(written(s)).toContain('Mine')
    expect(written(s)).toContain('Drafted')
  })

  it.each([
    ['unconfigured', en['block.ai.unconfigured']],
    ['failed', en['empty.draft.failed']],
  ])('says why a draft did not arrive (%s)', async (reason, message) => {
    mountWith(async () => ({ ok: false, reason }))
    fireEvent.click(await chip(t('empty.chip.draft', { name: agent })))
    expect((await screen.findByRole('alert')).textContent).toBe(message)
  })

  it('drops a draft that arrives after another page was opened', async () => {
    let finish: (result: unknown) => void = () => undefined
    const s = mountWith(() => new Promise((resolve) => { finish = resolve }))
    fireEvent.click(await chip(t('empty.chip.draft', { name: agent })))
    await act(async () => { s.controller.select('zed') })
    await screen.findByLabelText('zed')
    await act(async () => { finish({ ok: true, text: 'Drafted' }) })
    await s.controller.flush()
    expect(s.store.act).not.toHaveBeenCalledWith('writeDoc', expect.anything(), expect.anything())
  })
})

describe('page chrome', () => {
  const menu = async (name: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    fireEvent.click(await menuItem(name))
  }

  it('opens history and templates from the page menu, toggles the outline, and lists favorites in order', async () => {
    const s = setup([doc('plan'), doc('b', { fav: true, order: 1 }), doc('a', { fav: true, order: 1 })])
    mount(s)
    s.controller.select('plan')
    await screen.findByLabelText('plan')
    await menu(en['outline.title'])
    expect(s.controller.ui.getSnapshot().outlineOpen).toBe(true)
    for (const [item, dialog] of [['menu.history', 'history'], ['menu.saveTemplate', 'saveTemplate'],
      ['menu.manageTemplates', 'manageTemplates']] as const) {
      await menu(en[item])
      expect(s.controller.ui.getSnapshot().dialog).toBe(dialog)
      act(() => { s.controller.openDialog(null) })
    }
    fireEvent.click(screen.getByRole('button', { name: en['menu.label'] }))
    await menuItem(en['sidebar.favorite'])
    const labels = [...document.querySelectorAll('[role^="menuitem"]')].map(item => item.textContent).filter(text => text === 'a' || text === 'b')
    expect(labels).toEqual(['a', 'b'])
  })

  it('takes an uploaded image as the cover and ignores another file or none', async () => {
    const s = setup([doc('plan')])
    mount(s)
    // jsdom never loads an image, so the file is stored as read.
    vi.stubGlobal('Image', undefined)
    const input = await screen.findByLabelText<HTMLInputElement>(en['cover.upload'])
    fireEvent.change(input, { target: { files: [] } })
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } })
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } })
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith(
      'setDocMeta', { id: 'plan', cover: 'data:image/png;base64,eA==' }, {}) })
    expect(s.store.act.mock.calls.filter(call => call[0] === 'setDocMeta')).toHaveLength(1)
    vi.unstubAllGlobals()
  })

  it('shows a viewer the cover without controls, and a database without an icon its default', async () => {
    const s = setup([doc('plan', { cover: 'ocean' })])
    s.store.read.mockImplementation(async (_kind: string, id: string) => (
      { ok: true as const, value: { ...s.store.find('doc', id), access: 'view' } as never }))
    mount(s)
    await screen.findByText(t('bar.viewOnlyNoOwner'), { exact: false })
    expect(screen.queryByRole('button', { name: en['cover.change'] })).toBeNull()
    cleanup()
    mount(setup([doc('db', { kind: 'db', db: { views: [], schema: [], rows: [] } })]))
    expect((await screen.findByRole('button', { name: en['icon.change'] })).querySelector('svg')).toBeTruthy()
  })

  it('does not write when a to-do of a view-only page is clicked', async () => {
    const s = setup([doc('plan', { body: '- [ ] step\n' })])
    s.store.read.mockImplementation(async (_kind: string, id: string) => (
      { ok: true as const, value: { ...s.store.find('doc', id), access: 'view' } as never }))
    mount(s)
    fireEvent.click(await screen.findByRole('checkbox'))
    await s.controller.flush()
    expect(s.store.act).not.toHaveBeenCalledWith('writeDoc', expect.anything(), expect.anything())
  })
})

describe('comment entries', () => {
  it('marks an agent and an edit, edits an own comment, and keeps a refused reply open', async () => {
    const s = setup(undefined, [comment('c1', { edited: true, at: NOW - 5 * 60_000 }), comment('c2', { by: 'agent-scout', parent: 'c1', at: NOW - 43_000 })])
    mount(s)
    await screen.findByLabelText('plan')
    act(() => { s.controller.toggleComments() })
    expect(await screen.findByText(en['person.agent'])).toBeTruthy()
    expect(screen.getByText(`· 5 min ago · ${en['comments.edited']}`)).toBeTruthy()
    expect(screen.getByText('· just now')).toBeTruthy()
    const choose = async (label: string): Promise<void> => {
      fireEvent.click(screen.getAllByRole('button', { name: en['comments.actions'] })[0]!)
      fireEvent.click(await screen.findByRole('menuitem', { name: label }))
    }
    await choose(en['comments.edit'])
    fireEvent.change(screen.getByLabelText(en['comments.edit']), { target: { value: 'better' } })
    fireEvent.blur(screen.getByLabelText(en['comments.edit']))
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('editComment', { id: 'c1', text: 'better' }, {}) })
    s.store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'comment.empty' } })
    await choose(en['comments.reply'])
    fireEvent.change(screen.getByLabelText(en['comments.reply']), { target: { value: 'no' } })
    fireEvent.keyDown(screen.getByLabelText(en['comments.reply']), { key: 'Enter' })
    expect(await screen.findByText(en['reason.comment.empty'])).toBeTruthy()
    expect(screen.getByLabelText(en['comments.reply'])).toBeTruthy()
  })
})

describe('public visitor comments', () => {
  it('labels the visitor and offers only to delete the entry', async () => {
    const s = setup(undefined, [
      comment('c1', { publicVisitor: true, visitorName: 'Grace', by: 'visitor', text: 'hello' }),
      comment('c2', { publicVisitor: true, by: 'visitor', text: 'again' }),
    ])
    mount(s)
    await screen.findByLabelText('plan')
    act(() => { s.controller.toggleComments() })
    expect(await screen.findByText('Grace')).toBeTruthy()
    expect(screen.getByText(en['comments.visitor'])).toBeTruthy()
    expect(screen.getAllByText(en['comments.publicVisitor'])).toHaveLength(2)
    expect(screen.getByText('hello')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en['comments.actions'] })[0]!)
    const items = await screen.findAllByRole('menuitem')
    expect(items.map(item => item.textContent)).toEqual([en['comments.delete']])
  })
})

describe('view-only bar requests', () => {
  it.each([
    [async () => true, t('bar.waiting', { name: 'Ana' })],
    [async () => { throw new Error('offline') }, en['bar.requestEdit']],
  ])('shows the outcome of an access request', async (request, label) => {
    const fake = fakeStore([doc('plan', { owner: 'ana' })])
    fake.store.read.mockImplementation(async (_kind: string, id: string) => (
      { ok: true as const, value: { ...fake.store.find('doc', id), access: 'view' } as never }))
    const controller = new DocsController(fake.store as never, peopleSource, undefined, request)
    mount({ ...fake, controller, defaultDocId: 'plan' })
    fireEvent.click(await screen.findByRole('button', { name: en['bar.requestEdit'] }))
    expect(await screen.findByRole('button', { name: label })).toBeTruthy()
  })
})

describe('page and database entry points', () => {
  const written = (s: Setup): string => (s.store.act.mock.calls.findLast(call => call[0] === 'writeDoc')![1] as { text: string }).text

  it('offers no agent draft in a workspace without agents', async () => {
    const s = setup([doc('plan', { body: '' })])
    const humans = people.filter(person => person.kind === 'human')
    const controller = new DocsController(s.store as never, { getSnapshot: () => humans, subscribe: () => () => undefined })
    mount({ ...s, controller })
    expect(await screen.findByRole('button', { name: en['starter.meeting'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Draft with/ })).toBeNull()
  })

  it('writes what is typed in source mode', async () => {
    const s = setup([doc('plan', { body: 'Hi\n' })])
    mount(s)
    await screen.findByLabelText('plan')
    act(() => { s.controller.toggleSourceMode() })
    fireEvent.change(screen.getByRole('textbox', { name: en['mode.source'] }), { target: { value: '# Raw\n' } })
    await s.controller.flush()
    expect(written(s)).toBe('# Raw\n')
  })

  it('keeps the agent of a callout when the text after it is edited', async () => {
    const s = setup([doc('plan', { body: '> [!note@agent-scout] hello\n\nNext\n' })], [])
    mount(s)
    await screen.findByLabelText('plan')
    const line = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[data-be-text]')].find(node => node.textContent === 'Next')
      if (found === undefined) throw new Error('paragraph not shown')
      return found
    })
    line.textContent = 'Next step'
    fireEvent.input(line)
    await s.controller.flush()
    expect(written(s)).toBe('> [!note@agent-scout] hello\nNext step\n')
  })

  it('opens the comments from the count beside a commented block', async () => {
    const rects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')!
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [new DOMRect(10, 20, 100, 20)] })
    const s = setup([doc('plan', { body: 'Hello\n' })], [comment('c1', { anchor: { block: 'b0', from: 0, to: 5, quote: 'Hello' } })])
    mount(s)
    const count = await screen.findByRole('button', { name: t('comments.view', { count: 1 }) })
    fireEvent.click(count)
    expect(s.controller.ui.getSnapshot().commentsOpen).toBe(true)
    fireEvent.click(count)
    expect(s.controller.ui.getSnapshot().commentsOpen).toBe(true)
    Object.defineProperty(Range.prototype, 'getClientRects', rects)
  })

  it.each([['#/files', 'plan'], ['', null]])('leaves the address "%s" alone on the way back from a missing page', async (hash, first) => {
    window.location.hash = hash
    const s = setup(first === null ? [] : [doc(first)], [comment('c1')], false)
    mount(s)
    act(() => { s.controller.openOrQueue('missing') })
    fireEvent.click(await screen.findByRole('button', { name: en['error.notFound.back'] }))
    expect(window.location.hash).toBe(hash)
    expect(s.controller.ui.getSnapshot().docId).toBeNull()
    window.location.hash = ''
  })

  it('opens the linked task and the page of a database row', async () => {
    const onOpenTask = vi.fn()
    const rows = [{ id: 'r1', title: 'Alpha', status: 'todo' as const, owner: '', date: '', area: [], risk: 'low' as const, task: 'T-1', rowPageId: 'pg' }]
    const s = setup([doc('db', { kind: 'db', db: { views: [{ id: 'v', name: 'Table', kind: 'table' }], schema: [], rows } }), doc('pg', { parent: 'db' })])
    s.controller.select('db')
    const useModel = useModelOf(s.controller)
    render(<Docs t={t} useModel={useModel} commands={s.controller} lang={() => 'en'} now={() => NOW} onOpenTask={onOpenTask} />)
    fireEvent.click((await screen.findAllByRole('row'))[1]!)
    fireEvent.click(await screen.findByRole('button', { name: /T-1/ }))
    expect(onOpenTask).toHaveBeenCalledWith('T-1')
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${en['db.open']}$`) })[0]!)
    await waitFor(() => { expect(s.controller.ui.getSnapshot().docId).toBe('pg') })
  })

  it('opens template management from the new page dialog', async () => {
    const s = setup()
    mount(s)
    await screen.findByLabelText('plan')
    act(() => { s.controller.openDialog('templates') })
    fireEvent.click(await screen.findByRole('button', { name: en['tpl.manageTitle'] }))
    expect(s.controller.ui.getSnapshot().dialog).toBe('manageTemplates')
  })

  it('offers the writer of a page with a cover another one', async () => {
    mount(setup([doc('plan', { cover: 'ocean' })]))
    expect(await screen.findByRole('button', { name: en['cover.change'] })).toBeTruthy()
  })
})

describe('typed text closed without a blur', () => {
  it('stores an edited comment', async () => {
    const s = setup(undefined, [comment('c1')])
    mount(s)
    await screen.findByLabelText('plan')
    act(() => { s.controller.toggleComments() })
    fireEvent.click((await screen.findAllByRole('button', { name: en['comments.actions'] }))[0]!)
    fireEvent.click(await screen.findByRole('menuitem', { name: en['comments.edit'] }))
    fireEvent.change(screen.getByLabelText(en['comments.edit']), { target: { value: 'better' } })
    cleanup()
    await waitFor(() => { expect(s.store.act).toHaveBeenCalledWith('editComment', { id: 'c1', text: 'better' }, {}) })
  })

  it('discards an edited comment on Escape, and keeps it for the Escape of an input method', async () => {
    const s = setup(undefined, [comment('c1')])
    mount(s)
    await screen.findByLabelText('plan')
    act(() => { s.controller.toggleComments() })
    fireEvent.click((await screen.findAllByRole('button', { name: en['comments.actions'] }))[0]!)
    fireEvent.click(await screen.findByRole('menuitem', { name: en['comments.edit'] }))
    fireEvent.change(screen.getByLabelText(en['comments.edit']), { target: { value: 'better' } })
    fireEvent.keyDown(screen.getByLabelText(en['comments.edit']), { key: 'Escape', keyCode: 229 })
    fireEvent.keyDown(screen.getByLabelText(en['comments.edit']), { key: 'Escape' })
    expect(screen.queryByLabelText(en['comments.edit'])).toBeNull()
    cleanup()
    expect(s.store.act).not.toHaveBeenCalledWith('editComment', expect.anything(), expect.anything())
  })

  it('keeps the draft of a new comment through the Enter of an input method', async () => {
    const s = setup(undefined, [])
    mount(s)
    await screen.findByLabelText('plan')
    act(() => { s.controller.toggleComments() })
    const draft = (await screen.findAllByLabelText(en['comments.add']))[0]!
    fireEvent.change(draft, { target: { value: 'ni' } })
    fireEvent.keyDown(draft, { key: 'Enter', keyCode: 229 })
    expect(s.store.act).not.toHaveBeenCalledWith('createComment', expect.anything(), expect.anything())
  })

  it('inserts a plain date chip from the Date slash item without asking for reminder time or calling createReminder, and keeps unset Owner empty', async () => {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
    try {
      const s = setup([doc('plan', { by: 'ana', status: 'todo', body: 'Due\n' })])
      s.store.act.mockResolvedValue(ok({ id: 'plan', headRevisionId: 'r2' }))
      mount(s)
      await screen.findByLabelText('plan')
      const ownerTrigger = screen.getByRole('button', { name: en['prop.owner'] })
      expect(ownerTrigger.textContent).toBe(en['prop.empty'])

      const editable = document.querySelector<HTMLElement>('[data-be-row][data-id="b0"] [data-be-text]')!
      editable.textContent = 'Due /date picker'
      const range = document.createRange()
      range.selectNodeContents(editable)
      range.collapse(false)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      fireEvent.input(editable)

      const dateOption = await screen.findByRole('option', { name: /^Date/ })
      fireEvent.mouseDown(dateOption)
      const dialog = await screen.findByRole('dialog', { name: 'Date' })
      expect(within(dialog).getByLabelText(en['block.reminder.date'])).toBeTruthy()
      expect(within(dialog).queryByLabelText(en['block.reminder.time'])).toBeNull()
      fireEvent.change(within(dialog).getByLabelText(en['block.reminder.date']), { target: { value: '2026-12-30' } })
      fireEvent.click(within(dialog).getByRole('button', { name: en['block.apply'] }))
      await act(async () => { await s.controller.flush() })
      expect(s.store.act).not.toHaveBeenCalledWith('createReminder', expect.anything(), expect.anything())
      expect(s.store.act).toHaveBeenCalledWith('writeDoc', expect.objectContaining({
        text: expect.stringContaining('[2026-12-30](date:2026-12-30)') as string,
      }), {})
    } finally {
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    }
  })
})

describe('an address that names another record', () => {
  const open = (openRecord: (id: string) => Promise<(() => void) | undefined>) => {
    const s = setup()
    s.controller.openOrQueue('persona-page')
    const useModel = useModelOf(s.controller)
    render(<Docs t={t} useModel={useModel} commands={s.controller} lang={() => 'en'} now={() => NOW} openRecord={openRecord} />)
    return s
  }

  it('opens that record in its own view instead of an error page', async () => {
    const show = vi.fn()
    const openRecord = vi.fn(async () => show)
    const s = open(openRecord)
    await waitFor(() => { expect(show).toHaveBeenCalledTimes(1) })
    expect(openRecord).toHaveBeenCalledWith('persona-page')
    expect(s.controller.ui.getSnapshot().pendingDocId).toBeNull()
    expect(screen.queryByText(en['error.page.title'])).toBeNull()
  })

  it('says the page was not found when the id names no record', async () => {
    open(async () => undefined)
    await waitFor(() => { expect(screen.getByText(en['error.notFound.title'])).toBeTruthy() })
  })
})
