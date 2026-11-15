/** The published page assembly waits for its generated Remote contribution. */
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { apply, inject } from '../src/client/index.ts'

const { contribution, registerPages, mount } = vi.hoisted(() => ({
  contribution: {},
  registerPages: vi.fn((ctx: Context) => {
    if (ctx.get('remote.automationsPage') === undefined) throw new Error('namespace not available')
  }),
  mount: vi.fn(),
}))

vi.mock('@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote', () => ({ default: contribution }))
vi.mock('../src/client/pages.ts', () => ({
  pagesInject: ['slots', 'remote.automationsPage', 'locale'],
  registerPages,
}))

it('mounts the generated contribution before registering pages', async () => {
  const ctx = new Context()
  ctx.provide('slots', {} as never)
  ctx.provide('locale', {} as never)
  ctx.provide('remote', { $mount: mount } as never)
  let finish: (() => void) | undefined
  mount.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  expect(inject).toEqual(['remote'])
  const plugin = ctx.plugin({ apply, inject })
  await vi.waitFor(() => { expect(mount).toHaveBeenCalledExactlyOnceWith(contribution) })
  expect(registerPages).not.toHaveBeenCalled()
  ctx.provide('remote.automationsPage', {})
  finish?.()
  await plugin.await()
  await vi.waitFor(() => { expect(registerPages).toHaveBeenCalledTimes(1) })
  await ctx.fiber.dispose()
})
