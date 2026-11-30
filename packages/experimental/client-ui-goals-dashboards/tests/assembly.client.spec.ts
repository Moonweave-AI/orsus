/** The published page assembly registers the Goals page once its browser services arrive. */
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { apply, inject } from '../src/client/index.ts'

const { registerPages } = vi.hoisted(() => ({
  registerPages: vi.fn(),
}))

vi.mock('../src/client/pages.ts', () => ({
  pagesInject: ['slots', 'locale'],
  registerPages,
}))

it('registers pages once slots and locale are provided', async () => {
  const ctx = new Context()
  ctx.provide('slots', {} as never)
  ctx.provide('locale', {} as never)
  expect(inject).toEqual(['slots', 'locale'])
  const plugin = ctx.plugin({ apply, inject })
  await plugin.await()
  await vi.waitFor(() => { expect(registerPages).toHaveBeenCalledTimes(1) })
  await ctx.fiber.dispose()
})
