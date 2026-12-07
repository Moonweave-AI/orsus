import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { expect, it, vi } from 'vitest'
import { BreadcrumbRegistry, type Crumb } from '../src/client/breadcrumbs.ts'
import type { MainPanelId, PanelInfo } from '../src/client/service.ts'

const work = 'work' as MainPanelId
const goals = 'goals' as MainPanelId

function bench() {
  const panel = createSnapshotStore<PanelInfo>({ activePanelId: null })
  return { panel, registry: new BreadcrumbRegistry(panel) }
}

it('publishes the selected panel path and follows both selection and owner changes', () => {
  const { panel, registry } = bench()
  const conversation = createSnapshotStore<readonly Crumb[]>([{ id: 'sessions', label: 'Work sessions' }])
  const tasks = createSnapshotStore<readonly Crumb[]>([{ id: 'features', label: 'Team features' }])
  const disposeConversation = registry.register(null, conversation)
  expect(registry.current.getSnapshot()).toBe(conversation.getSnapshot())
  registry.register(work, tasks)
  expect(registry.current.getSnapshot()).toBe(conversation.getSnapshot())
  panel.set({ activePanelId: work })
  expect(registry.current.getSnapshot()).toBe(tasks.getSnapshot())
  const changed = vi.fn()
  registry.current.subscribe(changed)
  const next = [{ id: 'features', label: 'Team features' }, { id: 'task', label: 'Review' }]
  tasks.set(next)
  expect(registry.current.getSnapshot()).toBe(next)
  conversation.set([{ id: 'sessions', label: 'Ignored while hidden' }])
  expect(registry.current.getSnapshot()).toBe(next)
  expect(changed).toHaveBeenCalledTimes(1)
  panel.set({ activePanelId: goals })
  expect(registry.current.getSnapshot()).toEqual([])
  panel.set({ activePanelId: null })
  disposeConversation()
  expect(registry.current.getSnapshot()).toEqual([])
})

it('rejects a second source for one panel and ignores a stale disposer', () => {
  const { registry } = bench()
  const first = createSnapshotStore<readonly Crumb[]>([{ id: 'a', label: 'A' }])
  const dispose = registry.register(null, first)
  expect(() => registry.register(null, first)).toThrow('panel "conversation" already has a source')
  registry.register(work, first)
  expect(() => registry.register(work, first)).toThrow('panel "work" already has a source')
  dispose()
  const second = createSnapshotStore<readonly Crumb[]>([{ id: 'b', label: 'B' }])
  registry.register(null, second)
  dispose()
  expect(registry.current.getSnapshot()).toBe(second.getSnapshot())
})

it('releases selection and source subscriptions on disposal', () => {
  const { panel, registry } = bench()
  const source = createSnapshotStore<readonly Crumb[]>([{ id: 'a', label: 'A' }])
  registry.register(null, source)
  registry.dispose()
  expect(registry.current.getSnapshot()).toEqual([])
  source.set([{ id: 'b', label: 'B' }])
  panel.set({ activePanelId: work })
  expect(registry.current.getSnapshot()).toEqual([])
})

it('starts every path at the page by dropping navigation-group crumbs', () => {
  const { panel, registry } = bench()
  const source = createSnapshotStore<readonly Crumb[]>([
    { id: 'group', label: 'Organization' }, { id: 'inbox:group', label: 'Collaboration' }, { id: 'inbox', label: 'Inbox' },
  ])
  registry.register(work, source)
  panel.set({ activePanelId: work })
  expect(registry.current.getSnapshot().map(crumb => crumb.id)).toEqual(['inbox'])
  source.set([{ id: 'group', label: 'Organization' }, { id: 'inbox', label: 'Inbox' }, { id: 'entity', label: 'Alert' }])
  expect(registry.current.getSnapshot().map(crumb => crumb.id)).toEqual(['inbox', 'entity'])
})
