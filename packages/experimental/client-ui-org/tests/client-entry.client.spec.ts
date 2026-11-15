/** The published client entry mounts the generated Remote before registering the pages. */
import { expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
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
  const mount = vi.fn(() => { order.push('mount'); return Promise.resolve() })
  const deferred = vi.fn((_names: readonly string[], _register: unknown) => { order.push('inject') })
  const ctx = { remote: { $mount: mount }, inject: deferred } as unknown as Context
  expect(inject).toEqual(['remote', 'slots', 'locale'])
  await apply(ctx)
  expect(mount).toHaveBeenCalledExactlyOnceWith(contribution)
  expect(deferred).toHaveBeenCalledExactlyOnceWith(pagesInject, registerPages)
  expect(order).toEqual(['mount', 'inject'])
})
