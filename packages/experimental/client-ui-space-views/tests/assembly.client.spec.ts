/** The published view assembly waits for its generated Remote contribution. */
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { apply, inject } from '../src/client/index.ts'

const { contribution, registerViews, mount } = vi.hoisted(() => ({
  contribution: {},
  registerViews: vi.fn(),
  mount: vi.fn(),
}))

vi.mock('@moonweaveai/cantilune-experimental-client-ui-space-views/remote', () => ({ default: contribution }))
vi.mock('../src/client/views.ts', () => ({
  inject: ['slots', 'locale', 'uiSpaceMemberAccess'],
  registerViews,
}))

it('mounts the generated contribution before registering saved views', async () => {
  const ctx = new Context()
  ctx.provide('slots', {} as never)
  ctx.provide('locale', {} as never)
  ctx.provide('uiSpaceMemberAccess', {} as never)
  ctx.provide('remote', { $mount: mount } as never)
  let finish: (() => void) | undefined
  mount.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  expect(inject).toEqual(['remote'])
  const plugin = ctx.plugin({ apply, inject })
  await vi.waitFor(() => { expect(mount).toHaveBeenCalledExactlyOnceWith(contribution) })
  expect(registerViews).not.toHaveBeenCalled()
  finish?.()
  await plugin.await()
  await vi.waitFor(() => { expect(registerViews).toHaveBeenCalledTimes(1) })
  await ctx.fiber.dispose()
})
