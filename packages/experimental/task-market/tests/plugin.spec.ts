import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  Config, apply, createTaskMarketPlugin, inject, name, taskCallDomainSpec,
} from '../src/index.ts'
import { setup } from './harness.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

describe('task-market plugin', () => {
  it('exports the Cordis plugin shape and empty config', () => {
    expect(name).toBe('task-market')
    expect(inject).toEqual([
      'storageDomain', 'org', 'agentBus', 'projectGraph', 'tools', 'residents', 'residentBindings',
    ])
    expect(Config({})).toEqual({})
  })

  it('starts through apply and createTaskMarketPlugin and stops cleanly', async () => {
    const mounted = await setup()
    contexts.push(mounted.ctx)
    expect(mounted.ctx.taskMarket).toBeDefined()
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    ctx.provide('org', { coordinatorOf: () => ({ kind: 'human', principal: 'ada' }) })
    ctx.provide('agentBus', {
      onEnvelope: () => () => undefined,
      registerDirectory: () => () => undefined,
      send: () => Promise.resolve({}),
      openThread: () => Promise.resolve({ id: 't' }),
    })
    ctx.provide('projectGraph', { taskRevision: () => 1, setTaskOwner: () => Promise.resolve(2) })
    ctx.provide('residents', { get: () => undefined })
    ctx.provide('residentBindings', { boundResidentId: () => ResidentId('r') })
    ctx.provide('tools', { register: () => () => undefined })
    await apply(ctx, Config({}))
    expect(ctx.taskMarket).toBeDefined()
  })

  it('closes the domain when neighboring services are missing after open', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    await expect(apply(ctx, Config({}))).rejects.toThrow()
    const domain = await ctx.storageDomain.open(taskCallDomainSpec)
    expect(domain.name).toBe('task_call')
    await domain.close()
  })

  it('rejects unknown config keys before opening storage', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const unknown = { floor: 1 }
    await expect(apply(ctx, unknown)).rejects.toThrow(/unknown config key "floor"/)
  })

  it('builds a plugin over an explicit clock', async () => {
    const plugin = createTaskMarketPlugin({ clock: createFakeClock(new Date('2026-01-01T00:00:00.000Z')) })
    expect(plugin.name).toBe('task-market')
    expect(plugin.inject).toEqual(inject)
  })
})
