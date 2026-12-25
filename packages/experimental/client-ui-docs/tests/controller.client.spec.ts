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
