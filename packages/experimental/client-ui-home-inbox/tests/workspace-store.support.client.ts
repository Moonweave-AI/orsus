/** Controllable workspace store for registration tests: publish kind caches and observe loads and actions. */
import { vi } from 'vitest'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

/**
 * Create the store surface the Home registration reads at mount time.
 * @returns a store whose kinds start unloaded and whose actions apply nothing, with `publish` to set the cache of a kind.
 */
export function workspaceStoreStub() {
  const state: { kinds: Record<string, unknown> } = { kinds: {} }
  const listeners = new Set<() => void>()
  const emptyView = { status: 'ready' as const, refreshing: false, items: [], byId: new Map() }
  const kindView = (kind: string) => (state.kinds[kind] ?? emptyView) as { items?: readonly unknown[]; byId?: ReadonlyMap<string, unknown> }
  return {
    select: <Out>(pick: (current: { kinds: Record<string, unknown> }) => Out) => ({
      getSnapshot: () => pick(state),
      subscribe: (listener: () => void) => {
        const wrapped = (): void => { pick(state); listener() }
        listeners.add(wrapped)
        return () => { listeners.delete(wrapped) }
      },
    }),
    selectKind: (kind: string) => ({
      getSnapshot: () => kindView(kind),
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }),
    project: <Out>(kind: string, pick: (item: never) => Out) => ({
      getSnapshot: () => ((kindView(kind).items ?? []) as readonly never[]).map(pick),
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }),
    view: (kind: string) => kindView(kind),
    all: (kind: string) => kindView(kind).items ?? [],
    load: vi.fn(async (_kind: string) => undefined),
    refetch: vi.fn(async (_kind: string) => undefined),
    act: vi.fn(async (_action: string, _input: unknown) => ({ ok: true as const, value: null as JsonValue, id: 'a', patches: [] })),
    publish(kind: string, view: unknown): void {
      state.kinds = { ...state.kinds, [kind]: view }
      for (const listener of listeners) listener()
    },
  }
}
