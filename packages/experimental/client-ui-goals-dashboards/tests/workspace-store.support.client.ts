/** Inert workspace store for registration tests that do not read goals. */
import { vi } from 'vitest'

/**
 * Create the store surface the Goals registration reads at mount time.
 * @returns a store whose kinds stay unloaded and whose actions apply nothing.
 */
export function workspaceStoreStub() {
  return {
    select: <Out>(pick: (state: { kinds: Record<string, never> }) => Out) => ({
      getSnapshot: () => pick({ kinds: {} }),
      subscribe: () => () => undefined,
    }),
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    act: vi.fn(async () => ({ ok: true as const, value: null, id: 'a', patches: [] })),
  }
}
