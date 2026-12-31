/** Restart of a running environment while its leases stay. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { z } from 'zod'
import { Config, createEnvironmentPlugin, type EnvironmentActor, type EnvironmentLeaseHolder } from '../src/index.ts'
import { createFakeHelperConnection, createFakeProvider, expectEnvError, type FakeHelperConnection } from './support.ts'

const DIGEST_CORE = `orsus/env-core@sha256:${'a'.repeat(64)}`
const HUMAN: EnvironmentActor = { kind: 'human', id: 'alice' }
const WORK: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }

describe('environment restart', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const clock = createFakeClock(new Date('2026-12-04T08:00:00.000Z'))
    await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/tmp/host-ws' }), Config({ defaultImage: DIGEST_CORE }))
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  async function leased() {
    const helpers: FakeHelperConnection[] = []
    const docker = createFakeProvider({
      kind: 'docker',
      connect: async () => {
        const helper = createFakeHelperConnection()
        helpers.push(helper)
        return { kind: 'remote-helper', transport: 'exec-stdio', connection: helper, close: async () => {} }
      },
    })
    ctx.environments.registerProvider(docker.provider)
    const env = await ctx.environments.provision(await ctx.environments.resolve({ provider: 'docker' }), HUMAN_OWNER, HUMAN)
    const lease = await ctx.environments.lease(env.id, WORK)
    return { env, lease, docker, helpers }
  }

  const HUMAN_OWNER = { kind: 'resident' as const, id: 'res-1' }

  it('stops and starts the environment, and the held lease uses the new connection', async () => {
    const { env, lease, docker, helpers } = await leased()
    const bound = lease.requireConnection()
    if (bound.kind === 'host') throw new Error('expected a helper connection')
    const starts = docker.calls.start.length

    expect(await ctx.environments.restart(env.id)).toMatchObject({ state: 'running' })

    expect(docker.calls.stop).toHaveLength(1)
    expect(docker.calls.start).toHaveLength(starts + 1)
    expect(lease.active).toBe(true)
    expect(helpers).toHaveLength(2)
    // A connection handed out before the restart, such as one a mounted provider holds, reaches the new helper.
    await bound.connection.request('ping', {}, z.unknown())
    expect(helpers[1]?.requests).toHaveLength(1)
    expect(helpers[0]?.requests).toHaveLength(0)
  })

  it('leaves a suspended environment for its next lease to start, and refuses a held one', async () => {
    const { env, lease, docker } = await leased()
    await lease.release()
    await ctx.environments.suspend(env.id)
    const starts = docker.calls.start.length
    expect(await ctx.environments.restart(env.id)).toMatchObject({ state: 'suspended' })
    expect(docker.calls.start).toHaveLength(starts)
    await ctx.environments.suspend(env.id, { hold: { by: 'watchdog', reason: 'runaway cpu' } })
    await expectEnvError(ctx.environments.restart(env.id), 'ENVIRONMENT_INVALID_STATE')
  })

  it('starts a failed environment again with its files, also when stopping it first is not possible', async () => {
    let broken = false
    const docker = createFakeProvider({
      kind: 'docker',
      start: async () => { if (broken) throw new Error('engine is gone') },
      stop: async () => { if (broken) throw new Error('engine is gone') },
    })
    ctx.environments.registerProvider(docker.provider)
    const env = await ctx.environments.provision(await ctx.environments.resolve({ provider: 'docker' }), HUMAN_OWNER, HUMAN)
    broken = true
    await expect(ctx.environments.startEnv(env.id)).rejects.toThrow('engine is gone')
    const failed = ctx.environments.get(env.id)
    expect(failed).toMatchObject({ state: 'failed' })
    await expect(ctx.environments.restart(env.id)).rejects.toThrow('engine is gone')
    broken = false
    const repaired = await ctx.environments.restart(env.id)
    expect(repaired).toMatchObject({ state: 'running', providerInstanceId: failed?.providerInstanceId })
    expect(repaired.failureReason).toBeUndefined()
    expect(docker.calls.create).toBe(1)
  })
})
