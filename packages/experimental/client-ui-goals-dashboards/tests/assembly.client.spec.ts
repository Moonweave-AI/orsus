/** The published page assembly waits for its generated Remote contribution. */
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { apply, inject } from '../src/client/index.ts'

const { contribution, registerPages, mount } = vi.hoisted(() => ({
  contribution: {},
  registerPages: vi.fn(),
  mount: vi.fn(),
}))

vi.mock('@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote', () => ({ default: contribution }))
vi.mock('../src/client/pages.ts', () => ({
  pagesInject: ['slots', 'remote.automationsPage', 'locale'],
  registerPages,
}))

it('mounts the generated contribution before registering pages', async () => {
  const ctx = new Context()
  ctx.provide('remote', { $mount: mount } as never)
  let finish: (() => void) | undefined
  mount.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  expect(inject).toEqual(['remote', 'slots', 'locale'])
  const applied = apply(ctx)
  expect(mount).toHaveBeenCalledExactlyOnceWith(contribution)
  expect(registerPages).not.toHaveBeenCalled()
  finish?.()
  await applied
  expect(registerPages).toHaveBeenCalledExactlyOnceWith(ctx)
  await ctx.fiber.dispose()
})
