// @vitest-environment jsdom
/** The plugin registers its dictionary, two main panels bound to the store, and two sidebar entries. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { render } from '@testing-library/react'
import { apply as hostApply } from '../src/index.ts'
import { apply, CALENDAR_PANEL, inject, PROJECTS_PANEL } from '../src/client/index.ts'
import { stateOf, t } from './support.client.ts'

interface Slot { name: string; key?: string; id?: string; order?: number; inject?: () => Injected; label?: () => string }
interface Injected {
  hooks: { snapshot: { getSnapshot(): unknown; subscribe(listener: () => void): () => void } }
  load(kind: string): void
  act(name: string, input: unknown, options?: { readonly force?: boolean }): Promise<unknown>
  activity(filter: unknown): Promise<unknown>
  undo(id: string): Promise<unknown>
  refetch(): void
  onCreateRequest(listener: (kind: 'task' | 'project') => void): () => void
  locale: string
  now(): number
}

describe('work client entry', () => {
  it('registers dictionaries, panels, and sidebar entries', async () => {
    const ctx = new Context()
    const registered: { slot: Slot; component: unknown }[] = []
    const register = vi.fn((_ns: string, _dictionary: unknown) => () => {})
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => { registered.push({ slot, component }); return () => {} },
    })
    ctx.provide('locale', { register, bind: () => t, getLocale: () => ({ active: 'en' }) })
    const state = stateOf({})
    const unsubscribe = vi.fn()
    const store = {
      getSnapshot: () => state, subscribe: vi.fn(() => unsubscribe),
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, items: [] })), undo: vi.fn(async () => ({ ok: true })),
    }
    const selectPanel = vi.fn()
    ctx.provide('layout', { selectPanel })
    ctx.provide('workspaceStore', store)
    await ctx.plugin({ inject, apply }).await()
    expect(register).toHaveBeenCalledWith('work', expect.anything())
    const main = registered.filter(entry => entry.slot.name === 'main')
    expect(main.map(entry => entry.slot.key)).toEqual([PROJECTS_PANEL, CALENDAR_PANEL])
    const injected = main[0]?.slot.inject?.()
    expect(injected?.hooks.snapshot.getSnapshot()).toBe(state)
    expect(injected?.hooks.snapshot.subscribe(() => {})).toBe(unsubscribe)
    injected?.load('task')
    expect(store.load).toHaveBeenCalledWith('task')
    await injected?.act('deleteTask', { id: 'x' })
    expect(store.act).toHaveBeenCalledWith('deleteTask', { id: 'x' })
    await injected?.act('deleteTask', { id: 'x' }, { force: true })
    expect(store.act).toHaveBeenCalledWith('deleteTask', { id: 'x' }, { force: true })
    await injected?.activity({ limit: 5 })
    expect(store.activity).toHaveBeenCalledWith({ limit: 5 })
    await injected?.undo('a1')
    expect(store.undo).toHaveBeenCalledWith('a1')
    injected?.refetch()
    expect(store.refetch).toHaveBeenCalled()
    expect(injected?.locale).toBe('en')
    expect(injected?.now()).toBeGreaterThan(0)
    // Trigger before any listener subscribes -> queued as pendingCreate
    expect(ctx.uiWorkNewTask?.()).toBe(true)
    expect(selectPanel).toHaveBeenCalledWith(PROJECTS_PANEL)
    const received: ('task' | 'project')[] = []
    const unsub1 = injected?.onCreateRequest((kind) => { received.push(kind) })
    expect(received).toEqual(['task'])
    // Trigger while subscribed -> delivered immediately
    expect(ctx.uiWorkNewProject?.()).toBe(true)
    expect(received).toEqual(['task', 'project'])
    unsub1?.()
    // Subscribe with no pending create -> nothing delivered immediately
    const unsub2 = injected?.onCreateRequest((kind) => { received.push(kind) })
    expect(received).toEqual(['task', 'project'])
    unsub2?.()
    const side = registered.filter(entry => entry.slot.name === 'sidebar.panellist')
    expect(side.map(entry => entry.slot.order)).toEqual([24, 26])
    expect(side.map(entry => entry.slot.label?.())).toEqual(['Projects & tasks', 'Calendar'])
    const Icon = side[0]?.component as (props: { size: number }) => React.ReactElement
    expect(render(<Icon size={16} />).container.querySelector('svg')).not.toBeNull()
    hostApply()
  })
})
