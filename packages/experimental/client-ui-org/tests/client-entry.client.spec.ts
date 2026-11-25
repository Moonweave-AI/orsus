/** The published client entry mounts the generated Remote before registering the pages. */
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { apply, inject } from '../src/client/index.ts'

const { contribution, pagesInject, registerPages } = vi.hoisted(() => ({
  contribution: {},
  pagesInject: ['slots'],
  registerPages: vi.fn(),
}))

vi.mock('@moonweaveai/dsh-experimental-client-ui-org/remote', () => ({ default: contribution }))
vi.mock('../src/client/pages.ts', () => ({ pagesInject, registerPages }))

it('mounts the contribution, then defers page registration until its services exist', async () => {
  const order: string[] = []
  const ctx = new Context()
  const mount = vi.fn<Context['remote']['$mount']>(async () => {
    order.push('mount')
    return async () => {}
  })
  const remote: Pick<Context['remote'], '$mount'> = { $mount: mount }
  ctx.provide('remote', remote as Context['remote'])
  const deferred = vi.spyOn(ctx, 'inject').mockImplementation(() => {
    order.push('inject')
    return ctx.plugin(() => {})
  })
  try {
    expect(inject).toEqual(['remote', 'slots', 'locale'])
    await apply(ctx)
    expect(mount).toHaveBeenCalledExactlyOnceWith(contribution)
    expect(deferred).toHaveBeenCalledExactlyOnceWith(pagesInject, registerPages)
    expect(order).toEqual(['mount', 'inject'])
  } finally {
    deferred.mockRestore()
    await ctx.fiber.dispose()
  }
})
