/* oxlint-disable @stylistic/max-len -- one-line fixtures */
import type { WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { describe, expect, it, vi } from 'vitest'
import { OrgController, outcomeOf, reasonKey } from '../src/client/controller.ts'

type Status = 'idle' | 'loading' | 'ready' | 'error'
const view = (status: Status, items: readonly { id: string; rev: number }[] = []) => ({ status, refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) })

function fakeStore(views: Record<string, ReturnType<typeof view>>, link = 'live') {
  const listeners = new Set<() => void>()
  const store = {
    view: (kind: string) => views[kind],
    getSnapshot: () => ({ link }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    act: vi.fn(),
  }
  return { store, notify: () => { for (const listener of listeners) listener() } }
}

describe('outcomeOf', () => {
  it('passes success and chains undo', async () => {
    const undo = vi.fn(async () => ({ ok: true as const, value: null, id: 'u', patches: [] }))
    const plain = outcomeOf({ ok: true, value: 1, id: 'a', patches: [] } as never)
    expect(plain).toEqual({ ok: true, value: 1 })
    const withUndo = outcomeOf({ ok: true, value: 1, id: 'a', patches: [], undo: { id: 'a', label: { key: 'x' }, undo } } as never)
    expect(withUndo.ok && await withUndo.undo?.()).toEqual({ ok: true, value: null })
  })
  it('maps refusals to dictionary keys', () => {
    expect(outcomeOf({ ok: false, status: 'pending', reason: { key: 'p' } } as never)).toEqual({ ok: false, key: 'reason.pending' })
    expect(outcomeOf({ ok: false, status: 'unavailable', reason: { key: 'u' } } as never)).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'role.not-found' } } as never)).toEqual({ ok: false, key: 'reason.role.not-found' })
    expect(reasonKey({ key: 'something.else' })).toBe('reason.generic')
  })
})

describe('OrgController', () => {
  const ready = { person: view('ready', [{ id: 'p', rev: 1 }]), team: view('ready'), role: view('ready'), allowance: view('ready') }
  it('reports loading, error, and ready, keeping one model object while nothing changed', () => {
    const loading = new OrgController(fakeStore({ ...ready, person: view('loading') }).store as unknown as WorkspaceStore)
    expect(loading.source.getSnapshot().status).toBe('loading')
    const failed = new OrgController(fakeStore({ ...ready, role: view('error') }).store as unknown as WorkspaceStore)
    expect(failed.source.getSnapshot().status).toBe('error')
    const { store } = fakeStore(ready, 'reconnecting')
    const controller = new OrgController(store as unknown as WorkspaceStore)
    const first = controller.source.getSnapshot()
    expect(first).toMatchObject({ status: 'ready', online: false })
    expect(controller.source.getSnapshot()).toBe(first)
  })
  it('subscribes through the store', () => {
    const { store, notify } = fakeStore(ready)
    const controller = new OrgController(store as unknown as WorkspaceStore)
    const listener = vi.fn()
    const stop = controller.source.subscribe(listener)
    notify()
    stop()
    notify()
    expect(listener).toHaveBeenCalledTimes(1)
  })
  it('loads, reloads, and assigns through the store', async () => {
    const { store } = fakeStore(ready)
    store.act.mockResolvedValue({ ok: true, value: null, id: 'a', patches: [] })
    const controller = new OrgController(store as unknown as WorkspaceStore)
    controller.start()
    controller.reload()
    expect(store.load.mock.calls.map(call => (call as unknown[])[0])).toEqual(['person', 'team', 'role', 'allowance'])
    expect(store.refetch).toHaveBeenCalledTimes(4)
    expect(await controller.assign('r', 'p')).toEqual({ ok: true, value: null })
    expect(store.act).toHaveBeenCalledWith('assignRole', { role: 'r', holder: 'p' })
  })
  it('creates roles, teams, and invitations through the store', async () => {
    const { store } = fakeStore(ready)
    store.act.mockResolvedValue({ ok: true, value: 'x', id: 'a', patches: [] })
    const controller = new OrgController(store as unknown as WorkspaceStore)
    await controller.createRole({ name: 'Scribe', team: 't' })
    await controller.createRole({ name: 'Scribe', team: 't', desc: 'Writes' })
    await controller.createTeam({ name: 'Care' })
    await controller.createTeam({ name: 'Care', owner: 'p' })
    await controller.invite('a@b.co')
    expect(store.act.mock.calls).toEqual([
      ['createRole', { name: 'Scribe', team: 't' }], ['createRole', { name: 'Scribe', team: 't', desc: 'Writes' }],
      ['createTeam', { name: 'Care' }], ['createTeam', { name: 'Care', owner: 'p' }], ['inviteMember', { email: 'a@b.co' }],
    ])
  })
  it('maps a taken team name to its own message', () => {
    expect(reasonKey({ key: 'team.name-taken' })).toBe('reason.team.name-taken')
  })
})
