import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  Config as EnvironmentConfig, createEnvironmentPlugin,
} from '@moonweaveai/cantilune-experimental-environment'
import { CircleId } from '@moonweaveai/cantilune-experimental-org'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { createFakeProvider, type FakeProviderHarness } from '../../environment/tests/support.ts'
import {
  Config, apply, inject, name, ProbationConfig, ProbationError, ProbationRunId, RequisitionId, validateProbationConfig,
  workforceRecordDomainSpec, type ProbationRun, type WorkforceRecord, type WorkforceState,
} from '../src/index.ts'

const IMAGE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
const CANDIDATE = ResidentId('candidate')

const contexts: Context[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function recordIn(state: WorkforceState): WorkforceRecord {
  return {
    residentId: CANDIDATE, state: state as WorkforceRecord['state'], kind: 'standing', role: 'Analyst', circleId: CircleId('circle'),
    requisitionId: RequisitionId('req-1'), hiredAt: 1, since: 2,
    history: [{ kind: 'transition', seq: 1, from: 'assembly', to: state, at: 2, by: { kind: 'system' } }],
  }
}

interface Host {
  readonly ctx: Context
  readonly workforce: Awaited<ReturnType<Context['plugin']>>
  readonly docker: FakeProviderHarness
}

async function host(options: {
  state?: WorkforceState | undefined
  probation?: Record<string, unknown>
  mountEnvironments?: boolean
  provider?: Parameters<typeof createFakeProvider>[0] | undefined
} = {}): Promise<Host> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  ctx.provide('residents', { registerAdmissionPrecondition: () => () => undefined, get: () => undefined } as
    Partial<ResidentService> as ResidentService)
  const docker = createFakeProvider(options.provider ?? { kind: 'docker' })
  if (options.mountEnvironments !== false) {
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-03T08:00:00.000Z')) }),
      EnvironmentConfig({ defaultImage: IMAGE, providers: ['docker'] }))
    ctx.environments.registerProvider(docker.provider)
  }
  if (options.state !== undefined) {
    const domain = await ctx.storageDomain.open(workforceRecordDomainSpec)
    await domain.table('records').put(CANDIDATE, recordIn(options.state))
    await domain.close()
  }
  const workforce = await ctx.plugin({ name, inject, Config, apply }, { probation: { enabled: true, providers: ['docker'], image: IMAGE, ...options.probation } })
  return { ctx, docker, workforce }
}

describe('probation spawner', () => {
  describe('settings', () => {
    it('defaults to disabled with a network-less candidate', () => {
      expect(Config({})).toEqual({ probation: {
        enabled: false, providers: undefined, image: undefined, network: 'disabled', workspacePath: '/workspace', runTimeoutSeconds: 3600,
      }, credentials: { residentOpenNames: [], allowConfiguredLlmProviders: true } })
      expect(ProbationConfig({ enabled: true }).network).toBe('disabled')
    })

    it.each([
      ['an empty provider list', { providers: [] }, 'at least one provider'],
      ['a repeated provider', { providers: ['docker', 'docker'] }, 'repeats provider "docker"'],
      ['the host provider', { providers: ['docker', 'host'] }, 'must not name "host"'],
      ['an unpinned image', { image: 'cantilune/env-core:latest' }, 'digest-pinned'],
      ['a relative workspace path', { workspacePath: 'workspace' }, 'absolute POSIX path'],
      ['a Windows workspace path', { workspacePath: '/work\\space' }, 'absolute POSIX path'],
    ])('refuses %s at load', async (_case, probation, message) => {
      expect(() => { validateProbationConfig(ProbationConfig({ enabled: true, ...probation })) }).toThrow(message)
      await expect(host({ probation })).rejects.toThrow(message)
    })

    it('refuses to load enabled without environments and mounts nothing when disabled', async () => {
      await expect(host({ mountEnvironments: false })).rejects.toThrow('mount @moonweaveai/cantilune-experimental-environment before Workforce')
      const { ctx } = await host({ probation: { enabled: false } })
      expect(ctx.get('workforceProbation')).toBeUndefined()
    })

    it('still reports settings other than probation as ignored', async () => {
      const ctx = new Context()
      contexts.push(ctx)
      await mountMemoryStorageDomain(ctx)
      ctx.provide('residents', { registerAdmissionPrecondition: () => () => undefined, get: () => undefined } as
        Partial<ResidentService> as ResidentService)
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      await apply(ctx, { probation: {}, ownerPrincipal: 'owner' })
      expect(warn.mock.calls.flat().join(' ')).toContain('ownerPrincipal')
      expect(warn.mock.calls.flat().join(' ')).not.toContain('probation')
    })
  })

  describe('a run', () => {
    it('gives the candidate a fresh environment and destroys it with its volumes afterwards', async () => {
      const { ctx, docker } = await host({ state: 'probation' })
      let seen: ProbationRun | undefined
      const result = await ctx.workforceProbation.run(CANDIDATE, (run) => {
        seen = run
        expect(run.lease.active).toBe(true)
        expect(ctx.environments.get(run.environment.id)?.state).toBe('running')
        return Promise.resolve('graded')
      })
      expect(result).toMatchObject({ value: 'graded', provider: 'docker', environmentId: seen?.environment.id })
      expect(seen?.environment).toMatchObject({
        owner: { kind: 'session', id: seen?.runId },
        createdBy: { kind: 'system', id: 'environment-ephemeral' },
        network: { posture: 'disabled' },
        volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
      })
      expect(seen?.lease.active).toBe(false)
      expect(ctx.environments.get(result.environmentId)?.state).toBe('destroyed')
      expect(docker.calls.remove).toEqual([{ id: ctx.environments.list()[0]?.providerInstanceId, keepVolumes: false }])
    })

    it('uses a new environment for every run', async () => {
      const { ctx } = await host({ state: 'probation' })
      const ids = await Promise.all([1, 2].map(() => ctx.workforceProbation.run(CANDIDATE, () => Promise.resolve(undefined))))
      expect(new Set(ids.map(result => result.environmentId)).size).toBe(2)
      expect(new Set(ids.map(result => result.runId)).size).toBe(2)
      expect(ctx.environments.list().map(record => record.state)).toEqual(['destroyed', 'destroyed'])
    })

    it('uses the environment service providers and image when the settings name none', async () => {
      const { ctx } = await host({ state: 'probation', probation: { providers: undefined, image: undefined, network: 'disabled' } })
      const result = await ctx.workforceProbation.run(CANDIDATE, () => Promise.resolve(1))
      expect(ctx.environments.get(result.environmentId)).toMatchObject({ provider: 'docker', image: IMAGE })
    })

    it.each(['active', 'assembly', 'archived'] as const)('refuses a candidate whose stored state is %s', async (state) => {
      const { ctx, docker } = await host({ state })
      const work = vi.fn()
      await expect(ctx.workforceProbation.run(CANDIDATE, work)).rejects.toMatchObject({ code: 'PROBATION_NOT_ACTIVE' })
      expect(work).not.toHaveBeenCalled()
      expect(docker.calls.create).toBe(0)
    })

    it('refuses a resident that has no record', async () => {
      const { ctx } = await host()
      await expect(ctx.workforceProbation.run(CANDIDATE, vi.fn())).rejects.toThrow('stored state: none')
    })

    it('destroys the environment and rethrows when the work fails', async () => {
      const { ctx, docker } = await host({ state: 'probation' })
      const failure = new Error('task crashed')
      await expect(ctx.workforceProbation.run(CANDIDATE, () => Promise.reject(failure))).rejects.toBe(failure)
      expect(docker.calls.remove).toEqual([{ id: ctx.environments.list()[0]?.providerInstanceId, keepVolumes: false }])
      expect(ctx.environments.list().map(record => record.state)).toEqual(['destroyed'])
    })

    it('reports an environment that could not be destroyed, with the work failure', async () => {
      const { ctx } = await host({
        state: 'probation',
        provider: { kind: 'docker', remove: () => Promise.reject(new Error('engine refused')) },
      })
      const failure = new Error('task crashed')
      const error = await ctx.workforceProbation.run(CANDIDATE, () => Promise.reject(failure)).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(ProbationError)
      expect(error).toMatchObject({ code: 'PROBATION_ENVIRONMENT_NOT_DESTROYED', environmentId: ctx.environments.list()[0]?.id })
      expect(((error as ProbationError).cause as AggregateError).errors[0]).toBe(failure)
      const quiet = await ctx.workforceProbation.run(CANDIDATE, () => Promise.resolve(1)).catch((caught: unknown) => caught)
      expect(((quiet as ProbationError).cause as Error).message).toBe('engine refused')
    })

    it('passes a provider failure through and leaves nothing behind', async () => {
      const { ctx } = await host({ state: 'probation', probation: { providers: ['missing'] } })
      await expect(ctx.workforceProbation.run(CANDIDATE, vi.fn())).rejects.toMatchObject({ code: 'ENVIRONMENT_PROVIDER_UNAVAILABLE' })
      expect(ctx.environments.list()).toEqual([])
    })
  })

  describe('limits', () => {
    function untilAborted(run: ProbationRun): Promise<never> {
      return new Promise((_resolve, reject) => {
        run.signal.addEventListener('abort', () => { reject(run.signal.reason as Error) }, { once: true })
      })
    }

    it('cancels a run that exceeds its time limit and destroys its environment', async () => {
      vi.useFakeTimers()
      const { ctx } = await host({ state: 'probation', probation: { runTimeoutSeconds: 5 } })
      const outcome = ctx.workforceProbation.run(CANDIDATE, untilAborted).catch((caught: unknown) => caught)
      await vi.advanceTimersByTimeAsync(5_000)
      const timedOut = await outcome
      expect(timedOut).toMatchObject({ code: 'PROBATION_TIMEOUT' })
      expect((timedOut as Error).message).toContain('5 second')
      expect(ctx.environments.list().map(record => record.state)).toEqual(['destroyed'])
    })

    it('reports a time limit that elapses while the environment is still being created', async () => {
      vi.useFakeTimers()
      const { ctx } = await host({
        state: 'probation',
        probation: { runTimeoutSeconds: 5 },
        provider: {
          kind: 'docker',
          create: (_spec, _id, signal) => new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
          }),
        },
      })
      const outcome = ctx.workforceProbation.run(CANDIDATE, vi.fn()).catch((caught: unknown) => caught)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await outcome).toMatchObject({ code: 'PROBATION_TIMEOUT', environmentId: undefined })
    })

    it('stops when the caller cancels and leaves no environment behind', async () => {
      const { ctx } = await host({ state: 'probation' })
      const cancel = new AbortController()
      const reason = new Error('stop')
      const started = Promise.withResolvers<undefined>()
      const outcome = ctx.workforceProbation.run(CANDIDATE, (run) => {
        started.resolve(undefined)
        return untilAborted(run)
      }, cancel.signal)
        .catch((caught: unknown) => caught)
      await started.promise
      cancel.abort(reason)
      expect(await outcome).toBe(reason)
      expect(ctx.environments.list().map(record => record.state)).toEqual(['destroyed'])
    })

    it('cancels active runs on disposal, waits for their environments to be destroyed, and refuses later runs', async () => {
      const { ctx, docker, workforce } = await host({ state: 'probation' })
      const spawner = ctx.workforceProbation
      const started = Promise.withResolvers<undefined>()
      const outcome = spawner.run(CANDIDATE, (run) => {
        started.resolve(undefined)
        return untilAborted(run)
      }).catch((caught: unknown) => caught)
      await started.promise
      await workforce.dispose()
      expect(await outcome).toMatchObject({ code: 'PROBATION_CLOSED' })
      await expect(spawner.run(CANDIDATE, vi.fn())).rejects.toMatchObject({ code: 'PROBATION_CLOSED' })
      expect(docker.calls.remove).toEqual([{ id: ctx.environments.list()[0]?.providerInstanceId, keepVolumes: false }])
      expect(ctx.get('workforceProbation')).toBeUndefined()
    })
  })

  it('brands run ids', () => {
    expect(ProbationRunId('probation_1')).toBe('probation_1')
  })
})
