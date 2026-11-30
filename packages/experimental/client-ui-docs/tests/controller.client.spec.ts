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

  it('shows a conflict for a stale head and drops other failures to idle', async () => {
    const { controller, store } = make(doc('a'))
    store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    controller.edit('a', [])
    await controller.flush()
    expect(controller.ui.getSnapshot().save).toBe('conflict')
    store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'other' } })
    controller.edit('a', [])
    await controller.flush()
    expect(controller.ui.getSnapshot().save).toBe('idle')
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

  it('duplicates a page with its text and a database without it', async () => {
    const { controller, store } = make(doc('a'), doc('d', { kind: 'db' }))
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
    store.act.mockResolvedValueOnce({ ok: false, status: 'invalid', reason: { key: 'x' } })
    expect(await controller.duplicate(doc('a'), 'x')).toMatchObject({ ok: false })
    void comment
  })
})

describe('body without text', () => {
  it('opens a doc the Host holds without a body as an empty page', async () => {
    const { controller, store } = make(doc('a'))
    const { body: _body, ...bare } = doc('a')
    store.read.mockResolvedValueOnce({ ok: true, value: bare })
    controller.select('a')
    await vi.waitFor(() => { expect(controller.ui.getSnapshot().body).toMatchObject({ status: 'ready', text: '' }) })
  })
})
