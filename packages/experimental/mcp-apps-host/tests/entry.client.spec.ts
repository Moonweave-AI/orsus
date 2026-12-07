/** The browser entry binds the generated Remote contribution to the mount lifecycle. */
import { Context, Service } from '@moonweaveai/cordis'
import { expect, it, vi } from 'vitest'
import type { TypertRemoteContribution } from '@moonweaveai/cantilune-typert-protocol'

const contribution: TypertRemoteContribution = { package: '@moonweaveai/cantilune-experimental-mcp-apps-host', descriptors: [] }
vi.mock('@moonweaveai/cantilune-experimental-mcp-apps-host/remote', () => ({ default: contribution }))

it('mounts the generated contribution through the plugin lifecycle', async () => {
  const { apply, inject, SANDBOX_TOKENS } = await import('../src/client/index.ts')
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  const mount = vi.fn(async (_value: TypertRemoteContribution) => unmount)
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    $mount(value: TypertRemoteContribution) { return mount(value) }
  }
  new TestRemote()
  ctx.provide('remote.mcpApps', {} as never)
  ctx.provide('locale', { register: () => () => {} } as never)
  ctx.provide('uiConversation', { events: { register: () => () => {} } } as never)
  ctx.provide('slots', { inject: () => () => {}, register: () => () => {} } as never)
  const dispose = await apply(ctx)
  expect(mount).toHaveBeenCalledWith(contribution)
  expect(inject).toContain('uiConversation')
  expect(SANDBOX_TOKENS).toEqual(['allow-scripts'])
  await dispose()
  expect(unmount).toHaveBeenCalledOnce()
  await ctx.fiber.dispose()
}, 30_000)
