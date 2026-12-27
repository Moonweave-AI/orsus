// @vitest-environment jsdom
/** The Docs controller: model, selection, body loading, saving with conflicts, and action outcomes. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocsController, outcomeOf, reasonKey } from '../src/client/controller.ts'
import type { Person } from '../src/client/types.ts'
import { comment, doc, fakeStore } from './store.support.client.ts'

afterEach(() => { vi.useRealTimers() })

const people: Person[] = [{ id: 'ana', name: 'Ana', kind: 'human', self: true }]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const make = (...docs: ReturnType<typeof doc>[]) => {
  const fake = fakeStore(docs)
  const controller = new DocsController(fake.store as never, peopleSource)
  return { ...fake, controller }
}
const settle = async (): Promise<void> => { await vi.waitFor(() => { expect(true).toBe(true) }); await Promise.resolve() }

describe('outcomes', () => {
  it('maps applied, pending, unavailable, refused, and known reasons', async () => {
    const undo = vi.fn(async () => ({ ok: true as const, value: null, id: 'u', patches: [] }))
    const applied = outcomeOf({ ok: true, value: 1, id: 'a' as never, patches: [], undo: { id: 'a', label: { key: 'x' }, undo } as never })
    expect(applied).toMatchObject({ ok: true, value: 1 })
    expect(await (applied as { undo: () => Promise<unknown> }).undo()).toMatchObject({ ok: true })
    expect(outcomeOf({ ok: true, value: 2, id: 'a' as never, patches: [] })).toEqual({ ok: true, value: 2 })
    expect(outcomeOf({ ok: false, status: 'pending', reason: { key: 'k' }, itemId: 'i' } as never)).toEqual({ ok: false, key: 'reason.pending' })
    expect(outcomeOf({ ok: false, status: 'unavailable', reason: { key: 'k' }, error: { code: 'c', message: 'm' } } as never)).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })).toEqual({ ok: false, key: 'reason.knowledge.changed' })
    expect(reasonKey({ key: 'something.else' })).toBe('reason.generic')
  })
})

describe('model', () => {
  it('reports loading, error, and ready, with a stable snapshot between changes', () => {
    const { controller, set, link, emit } = make(doc('a'))
    set('doc', 'idle', [])
    expect(controller.source.getSnapshot().status).toBe('loading')
    set('doc', 'loading', [])
    expect(controller.source.getSnapshot().status).toBe('loading')
    set('doc', 'loading', [doc('a')])
    expect(controller.source.getSnapshot().status).toBe('ready')
    set('doc', 'error', [])
    expect(controller.source.getSnapshot().status).toBe('error')
    set('doc', 'error', [doc('a')])
    expect(controller.source.getSnapshot().status).toBe('ready')
    set('doc', 'ready', [doc('a')])
    const first = controller.source.getSnapshot()
    expect(first.status).toBe('ready')
    expect(controller.source.getSnapshot()).toBe(first)
    link('reconnecting')
    expect(controller.source.getSnapshot().online).toBe(false)
    const listener = vi.fn()
    const stop = controller.source.subscribe(listener)
    emit()
    controller.toggleComments()
    expect(listener).toHaveBeenCalledTimes(2)
    stop()
  })

  it('starts, reloads, and answers opens', () => {
    const { controller, store, set } = make(doc('a'))
    controller.start()
    controller.reload()
    expect(store.load).toHaveBeenCalledWith('doc')
    expect(store.refetch).toHaveBeenCalledWith('comment')
    expect(controller.opens('a')).toBe(true)
    expect(controller.opens('missing')).toBe(false)
    set('doc', 'ready', [doc('a', { trashed: true })])
    expect(controller.opens('a')).toBe(false)
  })
})

describe('selection and body', () => {
  it('loads the body, ignores a stale read, and reports a failed read', async () => {
    const { controller, store } = make(doc('a'), doc('b'))
    controller.select('a')
    expect(controller.ui.getSnapshot().body).toMatchObject({ id: 'a', status: 'loading' })
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    expect(controller.ui.getSnapshot().body).toMatchObject({ text: '# a\n\nHello\n', headRevisionId: 'a-r1' })
    store.read.mockResolvedValueOnce({ ok: true, value: null })
    controller.select('b')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('error') })
    controller.select('a')
    controller.select('b')
    await settle()
    controller.select(null)
    expect(controller.ui.getSnapshot().body).toBeNull()
  })

  it('reads again only when the doc moved without this page, and not while an edit waits', async () => {
    const { controller, store } = make(doc('a'))
    controller.sync('a', 1)
    controller.select('a')
    controller.sync('a', 1)
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    const reads = store.read.mock.calls.length
    controller.sync('a', 1)
    controller.sync('other', 5)
    expect(store.read.mock.calls.length).toBe(reads)
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'x' }])
    controller.sync('a', 2)
    expect(store.read.mock.calls.length).toBe(reads)
    controller.reloadBody()
    controller.sync('a', 3)
    await vi.waitFor(() => { expect(store.read.mock.calls.length).toBeGreaterThan(reads) })
    controller.select(null)
    controller.reloadBody()
  })
})

describe('saving', () => {
  it('writes after a pause with the head revision and records the new head', async () => {
    vi.useFakeTimers()
    const { controller, store } = make(doc('a', { rev: 4 }))
    controller.select('a')
    await vi.advanceTimersByTimeAsync(0)
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'a', headRevisionId: 'a-r2' }, id: 'w', patches: [] })
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'x' }])
    expect(controller.ui.getSnapshot().save).toBe('saving')
    await vi.advanceTimersByTimeAsync(800)
    expect(store.act).toHaveBeenCalledWith('writeDoc', { id: 'a', text: 'x\n', expectedHeadId: 'a-r1' }, {})
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'saved', body: { headRevisionId: 'a-r2', text: 'x\n' } })
    await controller.flush()
  })

  it('shows a conflict for a stale head, sets error on other failures, and retries the failed write', async () => {
    const { controller, store } = make(doc('a'))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'stale' }])
    await controller.flush()
    expect(controller.ui.getSnapshot().save).toBe('conflict')
    store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'other' } })
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'draft' }])
    await controller.flush()
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'error', saveError: 'save.failed' })
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'a', headRevisionId: 'a-r2' }, id: 'w', patches: [] })
    await controller.retrySave()
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'saved', saveError: undefined })
  })

  it('keeps the last edit of a doc whose write still runs when another doc is edited', async () => {
    vi.useFakeTimers()
    const { controller, store } = make(doc('a'), doc('b'))
    controller.select('a')
    await vi.advanceTimersByTimeAsync(0)
    let finish = (): void => undefined
    store.act.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      return { ok: true, value: { id: 'a', headRevisionId: 'a-r2' }, id: 'w', patches: [] }
    })
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'first' }])
    const first = controller.flush()
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'last' }])
    controller.select('b')
    controller.edit('b', [{ id: 'b0', type: 'p', text: 'other page' }])
    finish()
    await first
    await vi.advanceTimersByTimeAsync(1000)
    const written = store.act.mock.calls.map(([, args]) => args as { id: string; text: string }).map(({ id, text }) => [id, text])
    expect(written).toEqual([['a', 'first\n'], ['a', 'last\n'], ['b', 'other page\n']])
  })

  it('keeps saving when another edit arrived during a write, and writes on selecting another doc', async () => {
    const { controller, store } = make(doc('a'), doc('b'))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    store.act.mockImplementationOnce(async () => {
      controller.edit('a', [{ id: 'b0', type: 'p', text: 'second' }])
      return { ok: true, value: { id: 'a', headRevisionId: 'a-r2' }, id: 'w', patches: [] }
    })
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'first' }])
    await controller.flush()
    expect(controller.ui.getSnapshot().save).toBe('saving')
    controller.select('b')
    await vi.waitFor(() => { expect(store.act).toHaveBeenCalledTimes(2) })
    controller.dispose()
  })
})

describe('commands', () => {
  it('toggles comments, opens dialogs, and keeps one anchor', () => {
    const { controller } = make(doc('a'))
    controller.toggleComments()
    expect(controller.ui.getSnapshot().commentsOpen).toBe(true)
    controller.openDialog('share')
    expect(controller.ui.getSnapshot().dialog).toBe('share')
    controller.setAnchor(null)
    controller.setAnchor({ block: 'b0', from: 0, to: 2, quote: 'He' })
    expect(controller.ui.getSnapshot().anchor?.quote).toBe('He')
    controller.setAnchor(null)
    expect(controller.ui.getSnapshot().anchor).toBeNull()
  })

  it('runs actions with force and moves comment anchors', async () => {
    const { controller, store } = make(doc('a'))
    await controller.run('deleteDoc', { id: 'a' }, true)
    expect(store.act).toHaveBeenCalledWith('deleteDoc', { id: 'a' }, { force: true })
    await controller.reanchor('a', [{ id: 'b0', text: 'x' }])
    expect(store.act).toHaveBeenLastCalledWith('reanchorComments', { doc: 'a', blocks: [{ id: 'b0', text: 'x' }] }, {})
  })

  it('duplicates a page and a database with their text', async () => {
    const { controller, store } = make(doc('a'), ...['d', 'db-full', 'db-views'].map(id => doc(id, { kind: 'db' })))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'n' }, id: 'c', patches: [] })
    expect(await controller.duplicate(doc('a'), 'a copy')).toMatchObject({ ok: true })
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'n', text: '# a\n\nHello\n' }, {})
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'n' }, id: 'c', patches: [] })
    store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'x' } })
    expect(await controller.duplicate(doc('a'), 'a copy')).toMatchObject({ ok: false })
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'm' }, id: 'c', patches: [] })
    expect(await controller.duplicate(doc('d', { kind: 'db' }), 'd copy')).toMatchObject({ ok: true })
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'm', text: '# d\n\nHello\n' }, {})
    const fullDb = doc('db-full', {
      kind: 'db',
      db: {
        views: [{ id: 'v1', name: 'Main', kind: 'table' }],
        schema: [
          { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
          { id: 'p-tier', name: 'Tier', type: 'select', show: true, options: ['Pro', 'Enterprise'] },
        ],
        rows: [
          { id: 'r1', title: 'Acme', status: 'progress', owner: 'ana', date: '2026-12-01', area: ['Core'], risk: 'low', values: { 'p-tier': 'Pro', 'p-tags': ['a', 'b'], 'p-n': 3, 'p-ok': true } },
          { id: 'r2', title: 'Beta', status: 'todo', owner: 'bo', date: '2026-12-02', area: [], risk: 'high', note: 'n', task: 't', hue: 4 },
        ],
      },
    })
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'db-copy' }, id: 'c', patches: [] })
    store.act.mockResolvedValueOnce({ ok: true, value: null, id: 's', patches: [] })
    store.act.mockResolvedValueOnce({ ok: true, value: { count: 1, ids: ['r-new'] }, id: 'i', patches: [] })
    expect(await controller.duplicate(fullDb, 'db-full copy')).toMatchObject({ ok: true, value: { id: 'db-copy' } })
    expect(store.act).toHaveBeenCalledWith('saveDbViews', {
      docId: 'db-copy',
      views: [{ id: 'v1', name: 'Main', kind: 'table' }],
      schema: [
        { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
        { id: 'p-tier', name: 'Tier', type: 'select', show: true, options: ['Pro', 'Enterprise'] },
      ],
    }, {})
    expect(store.act).toHaveBeenCalledWith('importDbCsv', {
      docId: 'db-copy',
      rows: [
        { title: 'Acme', status: 'progress', owner: 'ana', date: '2026-12-01', area: ['Core'], risk: 'low', values: { 'p-tier': 'Pro', 'p-tags': ['a', 'b'], 'p-n': 3, 'p-ok': true } },
        { title: 'Beta', status: 'todo', owner: 'bo', date: '2026-12-02', area: [], risk: 'high', note: 'n', task: 't', hue: 4 },
      ],
    }, {})
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'empty-copy' }, id: 'c', patches: [] })
    store.act.mockResolvedValueOnce({ ok: true, value: null, id: 's', patches: [] })
    const viewsOnly = doc('db-views', { kind: 'db', db: { views: [{ id: 'v1', name: 'Main', kind: 'table' }], schema: [], rows: [] } })
    expect(await controller.duplicate(viewsOnly, 'views copy')).toMatchObject({ ok: true, value: { id: 'empty-copy' } })
    expect(store.act).not.toHaveBeenCalledWith('importDbCsv', expect.objectContaining({ docId: 'empty-copy' }), {})
    store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'x' } })
    expect(await controller.duplicate(doc('a'), 'x')).toMatchObject({ ok: false })
    void comment
  })
})

describe('body without text', () => {
  it('opens a doc the Host holds without a body as an empty page', async () => {
    const { controller, store } = make(doc('a'))
    const { body: _body, ...bare } = doc('a')
    store.read.mockResolvedValueOnce({ ok: true, value: { ...bare, mayShare: true } })
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body).toMatchObject({ status: 'ready', text: '' }) })
  })

  it('does not reload or bump epoch when SSE sync arrives while writeDoc is in flight', async () => {
    const { controller, store } = make(doc('a'))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    const epochBefore = controller.ui.getSnapshot().body!.epoch
    const readsBefore = store.read.mock.calls.length

    let resolveWrite!: (value: { ok: true; id: string; patches: never[]; value: { headRevisionId: string } }) => void
    store.act.mockImplementationOnce(() => new Promise((resolve) => { resolveWrite = resolve }))
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'Typing @' }])
    const flushing = controller.flush()

    // Host broadcasts SSE rev bump before writeDoc RPC resolves.
    controller.sync('a', 2)
    expect(store.read.mock.calls.length).toBe(readsBefore)
    expect(controller.ui.getSnapshot().body!.epoch).toBe(epochBefore)

    // Typing continues while writeDoc is still in flight; older response must not clobber newer text.
    controller.edit('a', [{ id: 'b0', type: 'p', text: 'Typing @Nova' }])
    resolveWrite({ ok: true, id: 'a1', patches: [], value: { headRevisionId: 'rev-2' } })
    await flushing
    expect(controller.ui.getSnapshot().body!.epoch).toBe(epochBefore)
    expect(controller.ui.getSnapshot().body!.text).toBe('Typing @Nova\n')
  })
})

describe('reads and queued work', () => {
  it('answers with nothing when the Host cannot read a page or its activity, and cannot ask for access', async () => {
    const { controller, store } = make(doc('a'))
    store.read.mockResolvedValueOnce({ ok: false } as never)
    expect(await controller.readBody('a')).toBeNull()
    store.read.mockResolvedValueOnce({ ok: true, value: { headRevisionId: 'h' } } as never)
    expect(await controller.readBody('a')).toEqual({ text: '', headRevisionId: 'h' })
    expect(await controller.readBody('a')).toEqual({ text: '# a\n\nHello\n', headRevisionId: 'a-r1' })
    store.activity.mockResolvedValueOnce({ ok: false } as never)
    expect(await controller.activity('a')).toEqual([])
    expect(controller.canRequestEdit).toBe(false)
    expect(await controller.requestEditAccess('a')).toBe(false)
  })

  it('takes back a recorded action', async () => {
    const { controller, store } = make(doc('a'))
    const undo = vi.fn(async () => ({ ok: true as const, value: null, id: 'u', patches: [] }))
    Object.assign(store, { undo })
    expect(await controller.undoActivity('entry' as never)).toMatchObject({ ok: true })
    expect(undo).toHaveBeenCalledWith('entry')
  })

  it('keeps a routed row for the page it names, queued or open', () => {
    const { controller } = make(doc('a', { title: 'Tracker' }))
    controller.openOrQueue('later', 'r1')
    expect(controller.ui.getSnapshot()).toMatchObject({ pendingDocId: 'later', pendingRow: { docId: 'later', rowId: 'r1' } })
    controller.select('a')
    expect(controller.ui.getSnapshot().pendingRow).toEqual({ docId: 'a', rowId: 'r1' })
    controller.openOrQueue('later')
    expect(controller.ui.getSnapshot().pendingRow).toBeNull()
    controller.openOrQueue('Tracker', 'r2')
    expect(controller.ui.getSnapshot().pendingRow).toEqual({ docId: 'a', rowId: 'r2' })
  })

  it('writes an edit queued behind a running write once that write ends, and keeps it through a reload', async () => {
    vi.useFakeTimers()
    const { controller, store } = make(doc('a'), doc('b'))
    controller.select('a')
    await vi.advanceTimersByTimeAsync(0)
    let finish = (): void => undefined
    store.act.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      return { ok: true, value: null, id: 'w', patches: [] }
    })
    controller.editRaw('a', 'first')
    const first = controller.flush()
    controller.editRaw('a', 'second')
    await controller.flush()
    expect(store.act).toHaveBeenCalledTimes(1)
    finish()
    await first
    await vi.advanceTimersByTimeAsync(100)
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', expect.objectContaining({ text: 'second' }), {})
    controller.editRaw('b', 'other page')
    controller.reloadBody()
    await vi.advanceTimersByTimeAsync(1000)
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'b', text: 'other page' }, {})
  })
})

describe('synced blocks', () => {
  const applied = (value: unknown) => ({ ok: true as const, value, id: 'x', patches: [] })

  it('reads the Host answer and drops what is not a synced block', async () => {
    const { controller, store } = make()
    store.act.mockResolvedValue(applied({ id: 's1', content: 'shared', referencedBy: ['a', 7, 'b'] }))
    expect(await controller.getSyncedBlock('s1')).toEqual({ id: 's1', content: 'shared', rev: 1, referencedBy: ['a', 'b'] })
    store.act.mockResolvedValue(applied({ id: 's1', content: 'shared', rev: 3 }))
    expect(await controller.getSyncedBlock('s1')).toEqual({ id: 's1', content: 'shared', rev: 3 })
    for (const answer of [null, 'text', ['s1'], { content: 'no id' }, { id: 's1' }]) {
      store.act.mockResolvedValue(applied(answer))
      expect(await controller.getSyncedBlock('s1')).toBeNull()
    }
  })
})

describe('document asset previews', () => {
  const applied = (value: unknown) => ({ ok: true as const, value, id: 'x', patches: [] })

  it('returns the preview the action answers with and keeps it with the loaded asset', async () => {
    const { controller, store } = make()
    const preview = { format: 'xlsx', sheets: [{ name: 'Summary', rows: [['Name'], ['Alice']] }], text: 'Name', truncated: true }
    store.act.mockResolvedValue(applied({ kind: 'table', html: '<table></table>', ...preview }))
    expect(await controller.previewDocAsset('')).toBeNull()
    expect(await controller.previewDocAsset('orsus://doc_asset/a1')).toEqual({ ...preview, html: '<table></table>' })
    store.act.mockResolvedValue(applied({ id: 'a1', name: 'book.xlsx' }))
    await controller.getDocAsset('a1', false)
    store.act.mockResolvedValue(applied({ kind: 'table', ...preview }))
    expect(await controller.previewDocAsset('a1')).toEqual(preview)
    const calls = store.act.mock.calls.length
    expect(await controller.previewDocAsset('a1')).toEqual(preview)
    expect(store.act.mock.calls.length).toBe(calls)
  })

  it('returns null when the action is refused or names no known format', async () => {
    const { controller, store } = make()
    store.act.mockResolvedValue(applied({ kind: 'html', text: 'Design Spec' }))
    expect(await controller.previewDocAsset('a1')).toBeNull()
    store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    expect(await controller.previewDocAsset('a1')).toBeNull()
  })
})

describe('actions a person starts', () => {
  it('announces them and stays quiet for background writes', async () => {
    const { controller } = make(doc('a'))
    const listener = vi.fn()
    const stop = controller.onPersonAction(listener)
    await controller.run('reanchorComments', { id: 'a' })
    expect(listener).not.toHaveBeenCalled()
    await controller.run('toggleDocFav', { id: 'a', fav: true })
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    await controller.run('toggleDocFav', { id: 'a', fav: false })
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('typed text and the page it belongs to', () => {
  const stale = { ok: false as const, status: 'refused', reason: { key: 'knowledge.changed' } }
  const down = { ok: false as const, status: 'invalid', reason: { key: 'other' } }
  const written = (head: string) => ({ ok: true as const, value: { headRevisionId: head }, id: 'w', patches: [] })
  const open = async (controller: DocsController, id: string): Promise<void> => {
    controller.select(id)
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
  }
  const writes = (store: ReturnType<typeof fakeStore>['store']) =>
    store.act.mock.calls.filter(([action]) => action === 'writeDoc').map(([, args]) => args)

  it('duplicates a page that is not open with its stored or unconfirmed text, and creates nothing when it cannot be read', async () => {
    const { controller, store } = make(doc('a'), doc('b'))
    await open(controller, 'a')
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'n' }, id: 'c', patches: [] })
    await controller.duplicate(doc('b'), 'b copy')
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'n', text: '# b\n\nHello\n' }, {})
    store.act.mockResolvedValueOnce(down)
    controller.editRaw('a', 'unsaved')
    await controller.flush()
    await open(controller, 'b')
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'm' }, id: 'c', patches: [] })
    await controller.duplicate(doc('a'), 'a copy')
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'm', text: 'unsaved' }, {})
    const actions = store.act.mock.calls.length
    store.read.mockResolvedValueOnce({ ok: false } as never)
    expect(await controller.duplicate(doc('c'), 'c copy')).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(store.act).toHaveBeenCalledTimes(actions)
  })

  it('names the pages with unsaved text until it is saved, given up, or its page is deleted for good', async () => {
    const { controller, store } = make(doc('a'), doc('b'))
    const unsaved = () => controller.ui.getSnapshot().unsavedIds
    await open(controller, 'a')
    controller.editRaw('a', 'lost')
    store.act.mockResolvedValueOnce(down)
    controller.select('b')
    await vi.waitFor(() => { expect(unsaved()).toEqual(['a']) })
    expect(controller.hasUnsavedChanges()).toBe(true)
    await open(controller, 'a')
    store.act.mockResolvedValueOnce(written('h2'))
    await controller.retrySave()
    expect(unsaved()).toBeUndefined()
    controller.editRaw('a', 'again')
    store.act.mockResolvedValueOnce(down)
    await controller.flush()
    expect(unsaved()).toEqual(['a'])
    await controller.run('purgeDoc', { id: 'a' })
    expect(unsaved()).toBeUndefined()
    expect(controller.hasUnsavedChanges()).toBe(false)
  })

  it('keeps refused and failed text with its own page across page changes', async () => {
    const { controller, store } = make(doc('a'), doc('b'))
    await open(controller, 'a')
    let refuse = (): void => undefined
    store.act.mockImplementationOnce(() => new Promise((resolve) => { refuse = () => { resolve(stale) } }))
    controller.editRaw('a', 'mine')
    const running = controller.flush()
    await open(controller, 'b')
    refuse()
    await running
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'idle', body: { id: 'b' } })
    expect(controller.hasUnsavedChanges()).toBe(true)

    await open(controller, 'a')
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'conflict', body: { text: 'mine', headRevisionId: 'a-r1' } })
    store.act.mockResolvedValueOnce(stale)
    controller.editRaw('a', 'mine and more')
    expect(controller.ui.getSnapshot().save).toBe('conflict')
    await controller.flush()
    await open(controller, 'b')
    await open(controller, 'a')
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'conflict', body: { text: 'mine and more' } })

    await open(controller, 'b')
    store.act.mockResolvedValueOnce(down)
    controller.editRaw('b', 'other')
    await controller.flush()
    await open(controller, 'a')
    controller.reloadBody()
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body).toMatchObject({ status: 'ready', text: '# a\n\nHello\n' }) })
    expect(controller.ui.getSnapshot().save).toBe('idle')
    await open(controller, 'b')
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'error', saveError: 'save.failed', body: { text: 'other' } })
    store.act.mockResolvedValueOnce(written('b-r2'))
    await controller.retrySave()
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'b', text: 'other', expectedHeadId: 'b-r1' }, {})
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'saved', body: { headRevisionId: 'b-r2' } })
    expect(controller.hasUnsavedChanges()).toBe(false)
  })

  it('does not install a reread revision under text typed meanwhile', async () => {
    const { controller, store } = make(doc('a'))
    await open(controller, 'a')
    let answer = (): void => undefined
    store.read.mockImplementationOnce(() => new Promise((resolve) => {
      answer = () => { resolve({ ok: true, value: { ...doc('a', { rev: 2, headRevisionId: 'theirs', body: 'theirs' }), mayShare: true } }) }
    }))
    controller.sync('a', 2)
    controller.editRaw('a', 'mine')
    answer()
    await settle()
    expect(controller.ui.getSnapshot().body).toMatchObject({ text: 'mine', headRevisionId: 'a-r1' })
    await controller.flush()
    expect(writes(store)).toEqual([{ id: 'a', text: 'mine', expectedHeadId: 'a-r1' }])
  })

  it('guards a queued write of a page that is no longer open with the revision it was typed on', async () => {
    vi.useFakeTimers()
    const { controller, store } = make(doc('a'), doc('b'))
    controller.select('a')
    await vi.advanceTimersByTimeAsync(0)
    let finish = (): void => undefined
    store.act.mockImplementationOnce(() => new Promise((resolve) => { finish = () => { resolve(written('a-r2')) } }))
    controller.editRaw('a', 'first')
    const first = controller.flush()
    controller.editRaw('a', 'second')
    controller.select('b')
    finish()
    await first
    await vi.advanceTimersByTimeAsync(100)
    expect(writes(store)).toEqual([
      { id: 'a', text: 'first', expectedHeadId: 'a-r1' }, { id: 'a', text: 'second', expectedHeadId: 'a-r2' },
    ])
    // A late keystroke from a closed editor still names the revision this client last had.
    controller.editRaw('a', 'late')
    await controller.flush()
    expect(writes(store).at(-1)).toHaveProperty('expectedHeadId')
  })

  it('shows the running text when its page is opened again, and ignores a write given up by Reload', async () => {
    const { controller, store } = make(doc('a'), doc('b'))
    await open(controller, 'a')
    let refuse = (): void => undefined
    store.act.mockImplementationOnce(() => new Promise((resolve) => { refuse = () => { resolve(stale) } }))
    controller.editRaw('a', 'running')
    const running = controller.flush()
    await open(controller, 'b')
    await open(controller, 'a')
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'saving', body: { text: 'running' } })
    controller.reloadBody()
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body).toMatchObject({ status: 'ready', text: '# a\n\nHello\n' }) })
    refuse()
    await running
    expect(controller.ui.getSnapshot().save).toBe('idle')
    expect(controller.hasUnsavedChanges()).toBe(false)
  })

  it('keeps refused text through a reread after another write of the page', async () => {
    const { controller, store } = make(doc('a'))
    await open(controller, 'a')
    store.act.mockResolvedValueOnce(stale)
    controller.editRaw('a', 'mine')
    await controller.flush()
    controller.refreshBody()
    await settle()
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'conflict', body: { text: 'mine', headRevisionId: 'a-r1' } })
  })
})

describe('joining two writers', () => {
  const stale = { ok: false as const, status: 'refused', reason: { key: 'knowledge.changed' } }
  const written = (head: string) => ({ ok: true as const, value: { headRevisionId: head }, id: 'w', patches: [] })
  const base = 'one\ntwo\nthree\n'
  const open = async (): Promise<ReturnType<typeof make>> => {
    const made = make(doc('a', { body: base }))
    made.controller.select('a')
    await vi.waitFor(() => { expect(made.controller.ui.getSnapshot().body?.status).toBe('ready') })
    return made
  }
  const theirs = (store: ReturnType<typeof fakeStore>['store'], body: string, head = 'a-r2') => {
    store.read.mockResolvedValueOnce({ ok: true, value: { ...doc('a', { rev: 2, headRevisionId: head, body }), mayShare: true } })
  }
  const texts = (store: ReturnType<typeof fakeStore>['store']) =>
    store.act.mock.calls.filter(([action]) => action === 'writeDoc').map(([, args]) => (args as { text: string }).text)
  const typed = async (controller: DocsController, text: string): Promise<void> => {
    controller.editRaw('a', text)
    await controller.flush()
  }

  it.each([
    ['different blocks', 'ONE\ntwo\nthree\n', 'one\ntwo\nTHREE\n', 'ONE\ntwo\nTHREE\n'],
    ['a moved block and another edited', 'two\none\nthree\n', 'one\ntwo\nTHREE\n', 'two\none\nTHREE\n'],
    ['the same change', 'ONE\ntwo\nthree\n', 'ONE\ntwo\nthree\n', 'ONE\ntwo\nthree\n'],
  ])('keeps both for %s', async (_case, mine, other, joined) => {
    const { controller, store } = await open()
    store.act.mockResolvedValueOnce(stale)
    theirs(store, other)
    await typed(controller, mine)
    await controller.flush()
    expect(controller.ui.getSnapshot().body?.text).toBe(joined)
    expect(texts(store).at(-1)).toBe(joined)
    expect(controller.hasUnsavedChanges()).toBe(false)
    expect(controller.ui.getSnapshot().save).toBe('saved')
  })

  it.each([
    ['both changed one block', 'one\nmine\nthree\n', 'one\nyours\nthree\n'],
    ['one side deleted the block the other edited', 'one\nthree\n', 'one\nyours\nthree\n'],
    ['the other side deleted the edited block', 'one\nmine\nthree\n', 'one\nthree\n'],
  ])('asks when %s, and keeps mine or loads theirs', async (_case, mine, other) => {
    const { controller, store } = await open()
    store.act.mockResolvedValueOnce(stale)
    theirs(store, other)
    await typed(controller, mine)
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'conflict', body: { text: mine } })
    theirs(store, other)
    store.act.mockResolvedValueOnce(written('a-r3'))
    await controller.keepMine()
    expect(store.act).toHaveBeenLastCalledWith('writeDoc', { id: 'a', text: mine, expectedHeadId: 'a-r2' }, {})
    expect(controller.hasUnsavedChanges()).toBe(false)

    store.act.mockResolvedValueOnce(stale)
    theirs(store, 'eins\n', 'a-r4')
    await typed(controller, 'uno\n')
    expect(controller.ui.getSnapshot().save).toBe('conflict')
    controller.reloadBody()
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body).toMatchObject({ status: 'ready', text: base }) })
    expect(controller.hasUnsavedChanges()).toBe(false)
  })

  it('joins again while the other writer keeps writing, with the text typed during the read', async () => {
    vi.useFakeTimers()
    const { controller, store } = make(doc('a', { body: base }))
    controller.select('a')
    await vi.advanceTimersByTimeAsync(0)
    store.act.mockResolvedValueOnce(stale).mockResolvedValueOnce(stale).mockResolvedValueOnce(written('a-r4'))
    store.read.mockImplementationOnce(async () => {
      controller.editRaw('a', 'ONE!\ntwo\nthree\n')
      return { ok: true, value: { ...doc('a', { rev: 2, headRevisionId: 'a-r2', body: 'one\ntwo\n3\n' }), mayShare: true as const } }
    })
    theirs(store, 'one\n2\n3\n', 'a-r3')
    controller.editRaw('a', 'ONE\ntwo\nthree\n')
    await vi.advanceTimersByTimeAsync(5000)
    expect(texts(store)).toEqual(['ONE\ntwo\nthree\n', 'ONE!\ntwo\n3\n', 'ONE!\n2\n3\n'])
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'saved', body: { text: 'ONE!\n2\n3\n' } })
    expect(controller.hasUnsavedChanges()).toBe(false)
  })

  it('does not add its own stored text twice when the answer to a write was lost', async () => {
    const { controller, store } = await open()
    store.act.mockResolvedValueOnce({ ok: false, status: 'unavailable' })
    await typed(controller, `${base}four\n`)
    store.act.mockResolvedValueOnce(stale).mockResolvedValueOnce(written('a-r3'))
    theirs(store, `${base}four\n`)
    await typed(controller, `${base}fourth\n`)
    await controller.flush()
    expect(texts(store).at(-1)).toBe(`${base}fourth\n`)
    expect(controller.hasUnsavedChanges()).toBe(false)
  })

  it.each([
    ['the page is gone', { ok: true as const, value: null }, 'reason.doc.not-found'],
    ['the other version cannot be read', { ok: false as const }, 'save.failed'],
  ])('keeps the text and says so when %s', async (_case, answer, saveError) => {
    const { controller, store } = await open()
    store.act.mockResolvedValueOnce(stale)
    store.read.mockResolvedValueOnce(answer as never)
    await typed(controller, 'mine\n')
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'error', saveError, body: { text: 'mine\n' } })
    expect(controller.hasUnsavedChanges()).toBe(true)
  })

  it('holds another writer\'s text back until a composition ends, then joins it with the composed text', async () => {
    const { controller, store } = await open()
    store.act.mockResolvedValueOnce(stale)
    theirs(store, 'one\ntwo\nTHREE\n')
    controller.setComposing(true)
    controller.editRaw('a', 'ONE\ntwo\nthree\n')
    const writing = controller.flush()
    await settle()
    expect(controller.ui.getSnapshot().body?.text).toBe('ONE\ntwo\nthree\n')
    controller.editRaw('a', 'ONE 中\ntwo\nthree\n')
    controller.setComposing(false)
    await writing
    expect(controller.ui.getSnapshot().body?.text).toBe('ONE 中\ntwo\nTHREE\n')
  })
})

describe('offline save retry on reconnect', () => {
  const unavailable = { ok: false as const, status: 'unavailable', reason: { key: 'k' } }
  const stale = { ok: false as const, status: 'refused', reason: { key: 'knowledge.changed' } }
  const forbidden = { ok: false as const, status: 'refused', reason: { key: 'knowledge.page/forbidden' } }
  const invalid = { ok: false as const, status: 'invalid', reason: { key: 'other' } }
  const written = (head: string) => ({ ok: true as const, value: { headRevisionId: head }, id: 'w', patches: [] })
  const writeCalls = (store: ReturnType<typeof fakeStore>['store']) =>
    store.act.mock.calls.filter(([action]) => action === 'writeDoc').map(([, args]) => args as { id: string; text: string; expectedHeadId?: string | null })

  it('retries automatically when offline becomes online, keeps the bar truthful, and joins with another writer', async () => {
    const { controller, store, link } = make(doc('a', { body: 'one\ntwo\n' }))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    expect(controller.source.getSnapshot().online).toBe(true)

    link('reconnecting')
    expect(controller.source.getSnapshot().online).toBe(false)
    // A transient retry attempt ('connecting') stays offline until the stream is 'live' again.
    link('connecting')
    expect(controller.source.getSnapshot().online).toBe(false)

    store.act.mockResolvedValueOnce(unavailable)
    controller.editRaw('a', 'ONE\ntwo\n')
    expect(controller.ui.getSnapshot().save).toBe('saving')
    await controller.flush()
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'error', saveError: 'reason.unavailable', unsavedIds: ['a'] })

    // While offline, another writer edited line 2 on the Host; reconnect triggers immediate 'saving', joins, and lands 'saved'.
    let finishJoin!: () => void
    store.act
      .mockResolvedValueOnce(stale)
      .mockImplementationOnce(() => new Promise((resolve) => { finishJoin = () => { resolve(written('a-r3')) } }))
    store.read.mockResolvedValueOnce({
      ok: true,
      value: { ...doc('a', { rev: 2, headRevisionId: 'a-r2', body: 'one\nTWO\n' }), mayShare: true },
    })

    link('live')
    expect(controller.source.getSnapshot().online).toBe(true)
    expect(controller.ui.getSnapshot().save).toBe('saving')
    await vi.waitFor(() => { expect(finishJoin).toBeTypeOf('function') })
    expect(controller.ui.getSnapshot().save).toBe('saving')
    finishJoin()
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().save).toBe('saved') })
    expect(controller.ui.getSnapshot().body?.text).toBe('ONE\nTWO\n')
    expect(controller.hasUnsavedChanges()).toBe(false)
    expect(writeCalls(store).at(-1)).toEqual({ id: 'a', text: 'ONE\nTWO\n', expectedHeadId: 'a-r2' })
  })

  it('sends one write per page with the newest text when two pages failed offline', async () => {
    vi.useFakeTimers()
    const { controller, store, link } = make(doc('a', { body: 'a0\n' }), doc('b', { body: 'b0\n' }))
    controller.select('a')
    await vi.advanceTimersByTimeAsync(0)

    link('reconnecting')
    store.act.mockResolvedValueOnce(unavailable)
    controller.editRaw('a', 'a1\n')
    await controller.flush()
    // Newer text typed on page 'a' after the first failed write before switching to page 'b'
    store.act.mockResolvedValueOnce(unavailable)
    controller.editRaw('a', 'a2-newest\n')
    controller.select('b')
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.ui.getSnapshot().unsavedIds).toEqual(['a'])

    store.act.mockResolvedValueOnce(unavailable)
    controller.editRaw('b', 'b1\n')
    await controller.flush()
    // Newer draft on 'b' still pending on its debounce timer when connection comes back
    controller.editRaw('b', 'b2-newest\n')
    store.act.mockClear()
    store.act
      .mockResolvedValueOnce(written('a-r2'))
      .mockResolvedValueOnce(written('b-r2'))

    link('live')
    await vi.advanceTimersByTimeAsync(100)
    const sent = writeCalls(store)
    expect(sent).toHaveLength(2)
    expect(sent).toEqual(expect.arrayContaining([
      { id: 'a', text: 'a2-newest\n', expectedHeadId: 'a-r1' },
      { id: 'b', text: 'b2-newest\n', expectedHeadId: 'b-r1' },
    ]))
    expect(controller.ui.getSnapshot().save).toBe('saved')
    expect(controller.ui.getSnapshot().unsavedIds).toBeUndefined()
    expect(controller.hasUnsavedChanges()).toBe(false)
  })

  it('survives a second disconnect failure and never repeats a refused write', async () => {
    const { controller, store, link } = make(doc('a', { body: 'start\n' }), doc('b', { body: 'other\n' }))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })

    // First disconnect failure
    link('reconnecting')
    store.act.mockResolvedValueOnce(unavailable)
    controller.editRaw('a', 'retry me\n')
    await controller.flush()
    expect(controller.ui.getSnapshot().save).toBe('error')

    // Reconnect attempts retry, which fails a second time because the link drops again
    store.act.mockResolvedValueOnce(unavailable)
    link('live')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().save).toBe('error') })
    expect(controller.hasUnsavedChanges()).toBe(true)

    // Second reconnect succeeds
    link('reconnecting')
    store.act.mockResolvedValueOnce(written('a-r2'))
    link('live')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().save).toBe('saved') })
    expect(controller.hasUnsavedChanges()).toBe(false)

    // Now test Host refusals ('refused' and 'invalid'): must NOT be repeated on reconnect
    controller.select('b')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    store.act.mockResolvedValueOnce(forbidden)
    controller.editRaw('b', 'forbidden edit\n')
    await controller.flush()
    expect(controller.ui.getSnapshot()).toMatchObject({ save: 'error', saveError: 'reason.knowledge.page/forbidden' })
    const callsAfterForbidden = writeCalls(store).length
    link('reconnecting')
    link('live')
    await settle()
    expect(writeCalls(store)).toHaveLength(callsAfterForbidden)

    store.act.mockResolvedValueOnce(invalid)
    controller.editRaw('b', 'invalid edit\n')
    await controller.flush()
    const callsAfterInvalid = writeCalls(store).length
    link('reconnecting')
    link('live')
    await settle()
    expect(writeCalls(store)).toHaveLength(callsAfterInvalid)
  })
})

describe('[[Title]] resolution on block save', () => {
  const written = (head: string) => ({ ok: true as const, value: { headRevisionId: head }, id: 'w', patches: [] })

  it('never rewrites a page on open, resolves unique readable [[Title]] only in saved blocks, and leaves 0 or 2+ matches untouched', async () => {
    const { controller, store } = make(
      doc('note', { title: 'Note', body: 'Keep [[Target]] here\nEarlier [[Target]] and [[Dup]] and [[Missing]]\n' }),
      doc('t1', { title: 'Target' }),
      doc('db1', { title: 'Roadmap DB', kind: 'db' }),
      doc('d1', { title: 'Dup' }),
      doc('d2', { title: 'Dup' }),
      doc('gone', { title: 'Trashed Doc', trashed: true }),
    )
    controller.select('note')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })
    // Opening the page performs zero writes.
    expect(store.act).not.toHaveBeenCalled()
    expect(controller.ui.getSnapshot().save).toBe('idle')

    // Editing only the second block resolves [[Target]], [[Target|alias]], and [[Roadmap DB]] in that block,
    // while leaving untouched block 0's [[Target]], ambiguous [[Dup]], missing [[Missing]],
    // trashed [[Trashed Doc]], and inline `[[Target]]` untouched.
    store.act.mockResolvedValueOnce(written('note-r2'))
    controller.edit('note', [
      { id: 'b0', type: 'p', text: 'Keep [[Target]] here' },
      {
        id: 'b1',
        type: 'p',
        text: 'Earlier [[Target]] and [[Target|custom]] and [[Roadmap DB]] and [[Dup]] and [[Missing]] and [[Trashed Doc]] and `[[Target]]`',
      },
    ])
    await controller.flush()
    const expected = 'Keep [[Target]] here\nEarlier [Target](orsus://doc/t1) and [custom](orsus://doc/t1) and [Roadmap DB](orsus://db/db1) and [[Dup]] and [[Missing]] and [[Trashed Doc]] and `[[Target]]`\n'
    expect(store.act).toHaveBeenCalledWith('writeDoc', { id: 'note', text: expected, expectedHeadId: 'note-r1' }, {})
    expect(controller.ui.getSnapshot().body?.text).toBe(expected)
  })
})

describe('continuous IME composition with waiting outside writer', () => {
  const stale = { ok: false as const, status: 'refused', reason: { key: 'knowledge.changed' } }
  const written = (head: string) => ({ ok: true as const, value: { headRevisionId: head }, id: 'w', patches: [] })

  it('delivers waiting writer text on blur without losing active composition text', async () => {
    const { controller, store } = make(doc('a', { body: 'one\ntwo\n' }))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })

    controller.setComposing(true)
    const stopFlush = controller.onBeforeFlush(() => {
      controller.editRaw('a', 'one 汉字\ntwo\n')
    })

    // Another writer saves a new revision while the user composes without pause
    store.read.mockResolvedValueOnce({
      ok: true,
      value: { ...doc('a', { rev: 2, headRevisionId: 'a-r2', body: 'one\nTWO\n' }), mayShare: true },
    })
    controller.sync('a', 2)
    await settle()
    // Waiting while composing (initial open read + deferred sync read, body still untouched)
    expect(store.read).toHaveBeenCalledTimes(2)
    expect(controller.ui.getSnapshot().body?.text).toBe('one\ntwo\n')

    store.act
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(written('a-r3'))
    store.read.mockResolvedValueOnce({
      ok: true,
      value: { ...doc('a', { rev: 2, headRevisionId: 'a-r2', body: 'one\nTWO\n' }), mayShare: true },
    })

    // Field loses focus without a separate pause/compositionend first
    controller.blurEditor()
    await controller.flush()
    await settle()
    expect(controller.ui.getSnapshot().body?.text).toBe('one 汉字\nTWO\n')
    stopFlush()
  })

  it('flushes active composition and joins waiting writer text when leaving the page', async () => {
    const { controller, store } = make(doc('a', { body: 'one\ntwo\n' }), doc('b', { body: 'page b\n' }))
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body?.status).toBe('ready') })

    controller.setComposing(true)
    controller.onBeforeFlush(() => {
      controller.editRaw('a', 'one 输入中\ntwo\n')
    })
    controller.sync('a', 2)

    store.act
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(written('a-r3'))
    store.read.mockImplementation(async (_kind: string, id: string) => ({
      ok: true as const,
      value: id === 'a'
        ? { ...doc('a', { rev: 2, headRevisionId: 'a-r2', body: 'one\nTWO\n' }), mayShare: true as const }
        : { ...doc('b', { body: 'page b\n' }), mayShare: true as const },
    }))

    controller.select('b')
    await vi.waitFor(() => {
      const writes = store.act.mock.calls.filter(([act]) => act === 'writeDoc').map(([, args]) => args as { id: string; text: string })
      expect(writes.at(-1)).toEqual({ id: 'a', text: 'one 输入中\nTWO\n', expectedHeadId: 'a-r2' })
    })
  })
})
