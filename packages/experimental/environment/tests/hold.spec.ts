import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  Config,
  createEnvironmentPlugin,
  type EnvironmentActor,
  type EnvironmentLeaseHolder,
  type EnvironmentLifecycleEvent,
  type EnvironmentOwner,
} from '../src/index.ts'
import { createFakeProvider, expectEnvError } from './support.ts'

const DIGEST_CORE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
const OWNER: EnvironmentOwner = { kind: 'resident', id: 'res-1' }
const HUMAN: EnvironmentActor = { kind: 'human', id: 'alice' }
const WORK: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }
const HOLD = { by: 'watchdog', reason: 'runaway cpu' }

describe('environment suspension hold', () => {
  let ctx: Context
  let clock: FakeClock
  let events: EnvironmentLifecycleEvent[]

  async function heldEnvironment() {
    const docker = createFakeProvider({ kind: 'docker' })
    ctx.environments.registerProvider(docker.provider)
    const spec = await ctx.environments.resolve({ provider: 'docker' })
    const env = await ctx.environments.provision(spec, OWNER, HUMAN)
    const lease = await ctx.environments.lease(env.id, WORK)
    await ctx.environments.suspend(env.id, { force: true, hold: HOLD })
    return { env, lease, docker }
  }

  beforeEach(async () => {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-04T08:00:00.000Z'))
    events = []
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/tmp/host-ws' }), Config({ defaultImage: DIGEST_CORE }))
    ctx.on('environment/lifecycle', (event) => { events.push(event) })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('refuses a lease after a held suspension, so a running agent cannot resume the environment', async () => {
    const { env, docker } = await heldEnvironment()
    const record = ctx.environments.get(env.id)!
    expect(record.state).toBe('suspended')
    expect(record.hold).toEqual({ ...HOLD, at: clock.now().getTime() })
    const starts = docker.calls.start.length
    await expectEnvError(ctx.environments.lease(env.id, WORK), 'ENVIRONMENT_INVALID_STATE')
    expect(docker.calls.start.length).toBe(starts)
    expect(ctx.environments.get(env.id)!.state).toBe('suspended')
    expect(events.find(event => event.kind === 'suspended')).toMatchObject({ heldBy: 'watchdog' })
  })

  it('stores the hold of a suspend request on an environment that is already suspended', async () => {
    const docker = createFakeProvider({ kind: 'docker' })
    ctx.environments.registerProvider(docker.provider)
    const env = await ctx.environments.provision(await ctx.environments.resolve({ provider: 'docker' }), OWNER, HUMAN)
    await (await ctx.environments.lease(env.id, WORK)).release()
    await ctx.environments.suspend(env.id)
    expect(ctx.environments.get(env.id)!.hold).toBeUndefined()
    const held = await ctx.environments.suspend(env.id, { hold: HOLD })
    expect(held.state).toBe('suspended')
    expect(held.hold).toEqual({ ...HOLD, at: clock.now().getTime() })
    await expectEnvError(ctx.environments.lease(env.id, WORK), 'ENVIRONMENT_INVALID_STATE')
    const first = await ctx.environments.suspend(env.id, { hold: { by: 'other', reason: 'later' } })
    expect(first.hold).toMatchObject(HOLD)
  })

  it('stores the hold of a suspend request on a stopped environment', async () => {
    const docker = createFakeProvider({ kind: 'docker' })
    ctx.environments.registerProvider(docker.provider)
    const env = await ctx.environments.provision(await ctx.environments.resolve({ provider: 'docker' }), OWNER, HUMAN)
    expect(ctx.environments.get(env.id)!.state).toBe('stopped')
    await ctx.environments.suspend(env.id, { hold: HOLD })
    expect(ctx.environments.get(env.id)!.hold).toMatchObject(HOLD)
    await expectEnvError(ctx.environments.lease(env.id, WORK), 'ENVIRONMENT_INVALID_STATE')
  })

  it('lets a plain suspension resume on the next lease', async () => {
    const docker = createFakeProvider({ kind: 'docker' })
    ctx.environments.registerProvider(docker.provider)
    const env = await ctx.environments.provision(await ctx.environments.resolve({ provider: 'docker' }), OWNER, HUMAN)
    await (await ctx.environments.lease(env.id, WORK)).release()
    await ctx.environments.suspend(env.id)
    expect(ctx.environments.get(env.id)!.hold).toBeUndefined()
    const lease = await ctx.environments.lease(env.id, WORK)
    expect(lease.record.state).toBe('running')
    await lease.release()
  })

  it('refuses a release by a non-human and leases again after a human releases', async () => {
    const { env } = await heldEnvironment()
    await expectEnvError(ctx.environments.releaseHold(env.id, { kind: 'system', id: 'watchdog' }), 'ENVIRONMENT_INPUT_INVALID')
    await expectEnvError(ctx.environments.releaseHold(env.id, { kind: 'resident', id: 'res-1' }), 'ENVIRONMENT_INPUT_INVALID')
    await expectEnvError(ctx.environments.lease(env.id, WORK), 'ENVIRONMENT_INVALID_STATE')

    const released = await ctx.environments.releaseHold(env.id, HUMAN)
    expect(released.hold).toBeUndefined()
    expect(events.at(-1)).toMatchObject({ kind: 'hold-released', releasedBy: 'alice' })
    const lease = await ctx.environments.lease(env.id, WORK)
    expect(lease.record.state).toBe('running')
    await lease.release()
  })

  it('releases idempotently and rejects unknown environments', async () => {
    const { env } = await heldEnvironment()
    await ctx.environments.releaseHold(env.id, HUMAN)
    const before = events.length
    const again = await ctx.environments.releaseHold(env.id, HUMAN)
    expect(again.hold).toBeUndefined()
    expect(events.length).toBe(before)
    await expectEnvError(ctx.environments.releaseHold(env.id, { kind: 'human', id: '' }), 'ENVIRONMENT_INPUT_INVALID')
    await expectEnvError(ctx.environments.releaseHold('env_missing' as typeof env.id, HUMAN), 'ENVIRONMENT_NOT_FOUND')
  })
})

describe('provider selection by egress posture', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(
      createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')), hostWorkspacePath: () => '/tmp/host-ws' }),
      Config({ defaultImage: DIGEST_CORE, providers: ['apple-container', 'docker'] }),
    )
    const apple = createFakeProvider({ kind: 'apple-container' })
    ctx.environments.registerProvider({ ...apple.provider, supportedEgressPostures: ['disabled'] })
    ctx.environments.registerProvider(createFakeProvider({ kind: 'docker' }).provider)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('falls through to the next provider when the first cannot enforce the default posture', async () => {
    await expect(ctx.environments.resolve({})).resolves.toMatchObject({ provider: 'docker', network: { posture: 'balanced' } })
  })

  it('keeps the first provider for a posture it supports', async () => {
    await expect(ctx.environments.resolve({ network: { posture: 'disabled' } })).resolves.toMatchObject({ provider: 'apple-container' })
  })

  it('fails with a typed error naming the posture and the providers tried', async () => {
    const error = await expectEnvError(ctx.environments.resolve({ provider: 'apple-container' }), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.unsupportedPosture).toBe('balanced')
    expect(error.probeResults?.map(outcome => outcome.kind)).toEqual(['apple-container'])
    expect(error.message).toContain("egress posture 'balanced'")
    expect(error.message).toContain('apple-container')
  })
})
