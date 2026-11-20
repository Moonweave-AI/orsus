import { useMemo } from 'react'
import { useStore, store } from './core.ts'
import type { Id, Member, Resident, Space } from './types.ts'

export { actions, resumeRuns } from './actions.ts'
export type { TaskDraft, TaskPatch } from './actions.ts'
export { store, useStore } from './core.ts'
export * from './types.ts'

export interface Person { id: Id; kind: 'human' | 'agent'; name: Member['name']; hue: number; title: Member['title']; state?: Resident['state'] }

/** All people and agents in the current Space, keyed by id. */
export function usePeople(): Person[] {
  const members = useStore((s) => s.c.members)
  const residents = useStore((s) => s.c.residents)
  const spaceId = useStore((s) => s.currentSpaceId)
  return useMemo(() => [
    ...members.filter((m) => m.spaceId === spaceId && !m.deletedAt).map((m): Person => ({ id: m.id, kind: 'human', name: m.name, hue: m.hue, title: m.title })),
    ...residents.filter((r) => r.spaceId === spaceId && r.state !== 'archived').map((r): Person => ({ id: r.id, kind: 'agent', name: r.name, hue: r.hue, title: '', state: r.state })),
  ], [members, residents, spaceId])
}
export function usePerson(id: Id | undefined): Person | undefined { const p = usePeople(); return id ? p.find((x) => x.id === id) : undefined }
export function useCurrentSpace(): Space | undefined { return useStore((s) => s.c.spaces.find((x) => x.id === s.currentSpaceId)) }
export function currentSpaceId(): Id { return store.state.currentSpaceId ?? '' }
