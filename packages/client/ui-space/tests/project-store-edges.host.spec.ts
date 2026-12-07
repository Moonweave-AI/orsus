/** Project move following when the Space screen changes under a rename or has no open workbench. */
import { expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { ProjectStore } from '../src/client/project-store.ts'
import type { SpaceApi, SpaceScreen } from '../src/client/store-types.ts'

function store(api: Partial<Record<keyof SpaceApi, unknown>>, screen: () => SpaceScreen) {
  return new ProjectStore({ api: api as SpaceApi, screen, replace: () => {}, identityGeneration: () => 0,
    cancelReferenceNavigation: () => {} })
}

it('follows a move on a screen that has no project workbench yet', () => {
  const replace = vi.fn()
  const projects = new ProjectStore({ api: {} as SpaceApi, screen: () => ({ spaceId: 'space', actorId: null }) as SpaceScreen,
    replace, identityGeneration: () => 0, cancelReferenceNavigation: () => {} })
  projects.followProjectMove('space', { mountId: 'm', from: 'a', to: 'b' })
  expect(replace).not.toHaveBeenCalled()
})

it('skips reloading listed folders when the Space was left while the Host renamed an entry', async () => {
  let current = { spaceId: 'space', actorId: null } as SpaceScreen
  const projects = store({ renameProjectPath: async () => {
    current = { ...current, spaceId: null }
    return { ok: true as const, value: { mountId: 'm', from: 'a', to: 'b', pagesMoved: 0 } }
  } }, () => current)
  expect(await projects.renameProjectEntry('m', 'a', 'b')).toEqual({ status: 'done' })
})

it('maps a refused rename that is not a known reason to unknown', async () => {
  const projects = store({ renameProjectPath: async () => ({ ok: false as const, error: new RemoteError('space/forbidden', 'x', {}) }) },
    () => ({ spaceId: 'space', actorId: null }) as SpaceScreen)
  expect((await projects.renameProjectEntry('m', 'a', 'b')).status).toBe('unknown')
})

it('skips reloading parent folders that have not been listed yet', async () => {
  const projects = store({
    renameProjectPath: async () => ({ ok: true as const, value: { mountId: 'm', from: 'a', to: 'b', pagesMoved: 0 } }),
  }, () => ({ spaceId: 'space', actorId: null, projects: {} }) as never)
  expect(await projects.renameProjectEntry('m', 'a', 'b')).toEqual({ status: 'done' })
})
