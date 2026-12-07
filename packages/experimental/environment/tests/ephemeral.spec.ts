import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  Config,
  createEnvironmentPlugin,
  EPHEMERAL_ACTOR,
  isEphemeralRecord,
  openEphemeral,
  type EnvironmentLease,
  type EnvironmentOwner,
  type EnvironmentSpec,
  type EphemeralEnvironments,
} from '../src/index.ts'
import { createFakeProvider, expectEnvError, type FakeProviderHarness } from './support.ts'

const IMAGE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
const OWNER: EnvironmentOwner = { kind: 'session', id: 'run-1' }
const HOLDER = { id: 'run-1', kind: 'system', priority: 'work' } as const
const HUMAN = { kind: 'human', id: 'alice' } as const

describe('ephemeral environments', () => {
  let ctx: Context
  let clock: FakeClock
  let media: MemoryStorageMedia
  let docker: FakeProviderHarness
  let spec: EnvironmentSpec

  async function mount(): Promise<void> {
    await ctx.plugin(createEnvironmentPlugin({ clock }), Config({ defaultImage: IMAGE, providers: ['docker'] }))
  }

  /** The real service with one operation replaced. */
  function service(overrides: Partial<EphemeralEnvironments>): EphemeralEnvironments {
    const { environments } = ctx
    return {
      provision: (...args) => environments.provision(...args),
      lease: (...args) => environments.lease(...args),
      destroy: (...args) => environments.destroy(...args),
      ...overrides,
    }
  }

  /** A lease whose `release` fails, over the real lease. */
  async function releaseFailing(...args: Parameters<EphemeralEnvironments['lease']>): Promise<EnvironmentLease> {
    const real = await ctx.environments.lease(...args)
    return Object.assign(Object.create(real) as EnvironmentLease, { release: () => Promise.reject(new Error('release failed')) })
  }

  beforeEach(async () => {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    media = new MemoryStorageMedia()
    await mountMemoryStorageDomain(ctx, { media })
    await mount()
    docker = createFakeProvider({ kind: 'docker' })
    ctx.environments.registerProvider(docker.provider)
    spec = await ctx.environments.resolve({ provider: 'docker' })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('marks records provisioned by the ephemeral actor', async () => {
    const env = await openEphemeral(ctx.environments, spec, OWNER, HOLDER)
    expect(isEphemeralRecord(env.record)).toBe(true)
    expect(isEphemeralRecord({ createdBy: { kind: 'system', id: 'environment-binding' } })).toBe(false)
    expect(isEphemeralRecord({ createdBy: { kind: 'human', id: EPHEMERAL_ACTOR.id } })).toBe(false)
    await env.end()
  })

  it('leases the environment and destroys it without keeping volumes when it ends', async () => {
    const env = await openEphemeral(ctx.environments, spec, OWNER, HOLDER)
    expect(env.lease.active).toBe(true)
    expect(ctx.environments.get(env.record.id)?.state).toBe('running')
    await env.end()
    expect(env.lease.active).toBe(false)
    expect(ctx.environments.get(env.record.id)).toMatchObject({ state: 'destroyed', destroyedBy: EPHEMERAL_ACTOR })
    expect(docker.calls.remove).toEqual([{ id: env.record.providerInstanceId, keepVolumes: false }])
    await env.end()
    expect(docker.calls.remove).toHaveLength(1)
  })

  it('shares one attempt among concurrent callers and retries after a failed attempt', async () => {
    let failures = 1
    const flaky = createFakeProvider({
      kind: 'flaky',
      remove: () => (failures-- > 0 ? Promise.reject(new Error('engine refused')) : Promise.resolve()),
    })
    ctx.environments.registerProvider(flaky.provider)
    const env = await openEphemeral(ctx.environments, await ctx.environments.resolve({ provider: 'flaky' }), OWNER, HOLDER)
    const both = await Promise.allSettled([env.end(), env.end()])
    expect(both.map(outcome => outcome.status)).toEqual(['rejected', 'rejected'])
    expect(flaky.calls.remove).toHaveLength(1)
    expect(ctx.environments.get(env.record.id)?.state).not.toBe('destroyed')
    await env.end()
    expect(ctx.environments.get(env.record.id)?.state).toBe('destroyed')
  })

  it('tolerates a failed release when the destroy succeeds', async () => {
    const env = await openEphemeral(service({ lease: releaseFailing }), spec, OWNER, HOLDER)
    await expect(env.end()).resolves.toBeUndefined()
    expect(ctx.environments.get(env.record.id)?.state).toBe('destroyed')
  })

  it('reports a failed release together with a failed destroy', async () => {
    const fragile = createFakeProvider({ kind: 'fragile', remove: () => Promise.reject(new Error('engine refused')) })
    ctx.environments.registerProvider(fragile.provider)
    const env = await openEphemeral(service({ lease: releaseFailing }), await ctx.environments.resolve({ provider: 'fragile' }), OWNER, HOLDER)
    const error = await expectEnvError(env.end(), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.environmentId).toBe(env.record.id)
    expect((error.cause as AggregateError).errors.map((entry: Error) => entry.message)).toEqual(['release failed', 'engine refused'])
  })

  it('destroys the environment again when the lease fails', async () => {
    const refusal = new Error('no capacity')
    await expect(openEphemeral(service({ lease: () => Promise.reject(refusal) }), spec, OWNER, HOLDER)).rejects.toBe(refusal)
    const [record] = ctx.environments.list()
    expect(record?.state).toBe('destroyed')
    expect(docker.calls.remove).toEqual([{ id: record?.providerInstanceId, keepVolumes: false }])
  })

  it('reports an environment that neither started nor could be destroyed', async () => {
    const fragile = createFakeProvider({ kind: 'fragile', remove: () => Promise.reject(new Error('engine refused')) })
    ctx.environments.registerProvider(fragile.provider)
    const refusal = new Error('no capacity')
    const error = await expectEnvError(
      openEphemeral(service({ lease: () => Promise.reject(refusal) }), await ctx.environments.resolve({ provider: 'fragile' }), OWNER, HOLDER),
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    )
    expect((error.cause as AggregateError).errors[0]).toBe(refusal)
  })

  describe('after a restart', () => {
    async function restart(): Promise<void> {
      await ctx.fiber.dispose()
      ctx = new Context()
      await mountMemoryStorageDomain(ctx, { media })
      await mount()
    }

    it('destroys the ephemeral environments of the previous process when their provider registers', async () => {
      const env = await openEphemeral(ctx.environments, spec, OWNER, HOLDER)
      const kept = await ctx.environments.provision(spec, { kind: 'resident', id: 'res-1' }, HUMAN)
      await restart()
      const successor = createFakeProvider({ kind: 'docker' })
      expect(ctx.environments.get(env.record.id)?.state).toBe('running')
      ctx.environments.registerProvider(successor.provider)
      await vi.waitFor(() => { expect(ctx.environments.get(env.record.id)?.state).toBe('destroyed') })
      expect(ctx.environments.get(kept.id)?.state).toBe('stopped')
      expect(successor.calls.remove).toEqual([{ id: env.record.providerInstanceId, keepVolumes: false }])
    })

    it('leaves an environment of another provider alone and logs a failed destroy', async () => {
      const env = await openEphemeral(ctx.environments, spec, OWNER, HOLDER)
      await restart()
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const other = createFakeProvider({ kind: 'other' })
      ctx.environments.registerProvider(other.provider)
      expect(other.calls.remove).toEqual([])
      const failing = createFakeProvider({ kind: 'docker', remove: () => Promise.reject(new Error('engine refused')) })
      ctx.environments.registerProvider(failing.provider)
      await vi.waitFor(() => { expect(warn.mock.calls.flat().join(' ')).toContain(`'${env.record.id}'`) })
      expect(ctx.environments.get(env.record.id)?.state).not.toBe('destroyed')
    })
  })
})
