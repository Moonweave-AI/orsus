import { describe, expect, it } from 'vitest'
import type { ActivityId, EntityId, WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { createWorkspaceStore } from '../src/client/store.ts'
import type { LabelEntity } from '../src/client/types.ts'
import { FakeRemote } from './fake-remote.client.ts'

function label(id: string, name: string, rev = 1): LabelEntity {
  return { id: id as EntityId, rev, name, color: '#000000' }
}

function wireLabel(id: string, name: string, rev = 1): WorkspaceEntity {
  return { kind: 'label', id: id as EntityId, rev, name, color: '#000000' }
}

describe('W01 workspace store switch isolation', () => {
  it('clears optimistic overlays, pending undos, and request ids on detach/lease switch and drops stale act results', async () => {
    const fake = new FakeRemote()
    let seq = 0
    const store = createWorkspaceStore(fake, () => `req-${++seq}`)
    const leaseA = new AbortController()
    const leaseB = new AbortController()

    await store.attach(leaseA.signal)
    fake.lists.set('label', [wireLabel('lbl-a', 'Space A Label', 1)])
    await store.load('label')
    expect(store.all('label').map(item => item.id)).toEqual(['lbl-a'])

    type ActReturn = ReturnType<typeof fake.act> extends infer R ? Awaited<R> : never
    let resolveAct!: (value: ActReturn) => void
    fake.act = () => new Promise<ActReturn>((resolve) => { resolveAct = resolve })

    const pendingAct = store.act('createLabel', { id: 'lbl-a2' }, {
      optimistic: [{ kind: 'label', id: 'lbl-a-opt' as EntityId, value: label('lbl-a-opt', 'Optimistic A', 1) }],
    })
    expect(store.all('label').some(item => item.id === 'lbl-a-opt')).toBe(true)

    leaseA.abort()
    await store.attach(leaseB.signal)
    fake.lists.set('label', [wireLabel('lbl-b', 'Space B Label', 1)])
    await store.refetch('label')
    expect(store.all('label').map(item => item.id)).toEqual(['lbl-b'])

    resolveAct({
      ok: true,
      value: {
        ok: true,
        id: 'act-a' as ActivityId,
        value: null,
        patches: [{ kind: 'label', id: 'lbl-a2' as EntityId, rev: 2, op: 'put', value: wireLabel('lbl-a2', 'Stale A', 2) }],
        undo: { id: 'act-a' as ActivityId, label: { key: 'undo.a' } },
      },
    })
    const settled = await pendingAct
    expect(settled.ok).toBe(true)
    expect('undo' in settled).toBe(false)
    expect(store.all('label').map(item => item.id)).toEqual(['lbl-b'])

    await store.dispose()
  })

  it('drops stale in-flight undo responses after switching leases and mints fresh request ids', async () => {
    const fake = new FakeRemote()
    let seq = 0
    const store = createWorkspaceStore(fake, () => `req-${++seq}`)
    const leaseA = new AbortController()
    const leaseB = new AbortController()

    await store.attach(leaseA.signal)
    fake.lists.set('label', [wireLabel('lbl-a', 'Space A', 1)])
    await store.load('label')

    type UndoReturn = ReturnType<typeof fake.undo> extends infer R ? Awaited<R> : never
    let resolveUndo!: (value: UndoReturn) => void
    fake.undo = () => new Promise<UndoReturn>((resolve) => { resolveUndo = resolve })

    const pendingUndo = store.undo('act-1' as ActivityId)
    leaseA.abort()
    await store.attach(leaseB.signal)
    fake.lists.set('label', [wireLabel('lbl-b', 'Space B', 1)])
    await store.refetch('label')

    resolveUndo({
      ok: true,
      value: {
        ok: true,
        id: 'act-undo-a' as ActivityId,
        value: null,
        patches: [{ kind: 'label', id: 'lbl-a' as EntityId, rev: 3, op: 'put', value: wireLabel('lbl-a', 'Leaked Undo A', 3) }],
      },
    })
    await pendingUndo
    expect(store.all('label').map(item => item.id)).toEqual(['lbl-b'])

    fake.undo = () => ({ ok: true, value: { ok: true, id: 'act-undo-b' as ActivityId, value: null, patches: [] } })
    await store.undo('act-1' as ActivityId)
    expect(fake.undos).toHaveLength(2)
    expect(fake.undos[1]?.requestId).not.toBe(fake.undos[0]?.requestId)

    await store.dispose()
  })
})
