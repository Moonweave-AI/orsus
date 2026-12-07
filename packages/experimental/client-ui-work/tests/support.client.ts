/** Fixtures of the work page specs: entities, a translator, and a fake workspace store. */
import { vi, type Mock } from 'vitest'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import type { WorkspaceState } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { ContainerProps } from '../src/client/containers.tsx'
import { en } from '../src/client/locales.ts'
import type { BlockEntity, MilestoneEntity, ProjectEntity, TaskEntity } from '../src/client/types.ts'

export const t = makeTranslate(en)
export const TODAY = 20_801

const id = (value: string): never => value as never

export const project = (patch: Partial<ProjectEntity> = {}): ProjectEntity => ({
  id: id('launch'), rev: 1, name: 'Launch', lead: null, members: [], health: 'on', due: TODAY + 10, hue: 'cat-1', status: 'active', ...patch,
})

export const task = (patch: Partial<TaskEntity> = {}): TaskEntity => ({
  id: id('CAN-1'), rev: 1, title: 'Write copy', status: 'todo', prio: 1, assignee: null, project: 'launch', labels: [], start: null, due: TODAY + 1, created: TODAY - 3, ...patch,
})

export const block = (patch: Partial<BlockEntity> = {}): BlockEntity => ({
  id: id('b1'), rev: 1, title: 'Focus time', day: TODAY, from: 9, to: 10, who: null, kind: 'focus', ...patch,
})

export const milestone = (patch: Partial<MilestoneEntity> = {}): MilestoneEntity => ({
  id: id('m1'), rev: 1, project: 'launch', title: 'Beta', at: TODAY + 2, ...patch,
})

type Status = 'idle' | 'loading' | 'ready' | 'error'
type KindName = 'project' | 'task' | 'milestone' | 'block' | 'label' | 'view' | 'person' | 'inbox' | 'run' | 'comment' | 'attachment' | 'doc'
type Kinds = Partial<Record<KindName, { items: readonly unknown[]; status: Status }>>

/** The state the store publishes for the given per-kind items and load states. */
export function stateOf(kinds: Kinds): WorkspaceState {
  const view = (kind: { items: readonly unknown[]; status: Status }) => (
    { status: kind.status, refreshing: false, items: kind.items, byId: new Map() }
  )
  const resolved: Kinds = Object.keys(kinds).length > 0 && kinds.person === undefined
    ? { ...kinds, person: { items: [], status: 'ready' } }
    : kinds
  return { link: 'live', kinds: Object.fromEntries(Object.entries(resolved).map(([name, kind]) => [name, view(kind)])) } as never
}

/** Container props over fixed kinds; `act` is a mock the test scripts. */
export function containerProps(kinds: Kinds): ContainerProps & { load: Mock; act: Mock; activity: Mock; undo: Mock; refetch: Mock } {
  const state = stateOf(kinds)
  return { useSnapshot: ((select: (value: WorkspaceState) => unknown) => select(state)) as never, load: vi.fn(), act: vi.fn(), activity: vi.fn(), undo: vi.fn(), refetch: vi.fn(), t, locale: 'en', now: () => TODAY * 86_400_000 }
}
