/**
 * Opt-in acceptance of the probation spawner against a real Docker-compatible Engine: a run gets a fresh container,
 * network, and volume, and the Engine holds none of them afterwards. Skips without an Engine socket or a
 * digest-pinned `DSH_ENV_IMAGE`; the image needs `sh`, `cat`, a writable `/workspace` for uid 1000, a long-running
 * default command, and `/opt/cantilune/helper.sha256`. A test helper replaces the in-image helper, so the run
 * exercises container lifecycle, not the helper protocol. `DSH_ENV_SOCKET_ROOT` names the Host directory that holds
 * the per-environment socket directories (default `/tmp`); a VM-backed Engine such as Colima needs a path it shares.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Config as EnvironmentConfig, createEnvironmentPlugin } from '@moonweaveai/cantilune-experimental-environment'
import { Config as DockerConfig, createEnvironmentDockerPlugin, EngineClient } from '@moonweaveai/cantilune-experimental-environment-docker'
import { CircleId } from '@moonweaveai/cantilune-experimental-org'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { createFakeHelperConnection } from '../../environment/tests/support.ts'
import { discoverTargets, E2E_IMAGE } from '../../environment-docker/tests/support/runtime.ts'
import { apply, Config, inject, name, RequisitionId, workforceRecordDomainSpec, type WorkforceRecord } from '../src/index.ts'

const target = (await discoverTargets()).find(candidate => candidate.kind === 'docker')
const CANDIDATE = ResidentId('candidate')
const OWNED_EMPTY = { containers: [], networks: [], volumes: [] }

describe.skipIf(target?.ready !== true)(`probation spawner on a real Docker Engine${target?.skipReason === undefined ? '' : ` (skipped: ${target.skipReason})`}`, () => {
  const prefix = `dshprob-${Math.random().toString(36).slice(2, 10)}`
  let ctx: Context
  let engine: EngineClient
  let root: string

  beforeAll(async () => {
    const socketPath = target?.socketPath as string
    root = await mkdtemp(join(process.env.DSH_ENV_SOCKET_ROOT ?? '/tmp', 'dsh-probation-e2e-'))
    engine = new EngineClient({ socketPath, apiVersion: '1.41', requestTimeoutMs: 30_000 })
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    ctx.provide('residents', { registerAdmissionPrecondition: () => () => undefined, get: () => undefined } as
      Partial<ResidentService> as ResidentService)
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }), EnvironmentConfig({
      providers: ['docker'], defaultImage: E2E_IMAGE, defaultMemoryMiB: 256, defaultCpus: 1,
    }))
    await ctx.plugin(createEnvironmentDockerPlugin({ helpers: () => createFakeHelperConnection() }), DockerConfig({
      socketPath, socketRoot: root, namePrefix: prefix,
    }))
    const records = await ctx.storageDomain.open(workforceRecordDomainSpec)
    const record: WorkforceRecord = {
      residentId: CANDIDATE, state: 'probation', kind: 'standing', role: 'Analyst', circleId: CircleId('circle'),
      requisitionId: RequisitionId('req-1'), hiredAt: 1, since: 2,
      history: [{ kind: 'transition', seq: 1, from: 'assembly', to: 'probation', at: 2, by: { kind: 'system' } }],
    }
    await records.table('records').put(CANDIDATE, record)
    await records.close()
    await ctx.plugin({ name, inject, Config, apply }, { probation: { enabled: true, providers: ['docker'], image: E2E_IMAGE, runTimeoutSeconds: 120 } })
  }, 120_000)

  afterAll(async () => {
    await ctx.fiber.dispose()
    const left = await engine.listOwned(prefix)
    for (const container of left.containers) await engine.removeContainer(container)
    for (const network of left.networks) await engine.removeNetwork(network)
    for (const volume of left.volumes) await engine.removeVolume(volume)
    await rm(root, { recursive: true, force: true })
  }, 120_000)

  it('creates a fresh container, network, and volume for the candidate and removes all three afterwards', async () => {
    expect(await engine.listOwned(prefix)).toEqual(OWNED_EMPTY)
    const result = await ctx.workforceProbation.run(CANDIDATE, async (run) => {
      const container = `${prefix}-${run.environment.id}`
      const during = await engine.listOwned(prefix)
      const write = await engine.exec(container, ['sh', '-c', 'echo graded > /workspace/note'])
      const read = await engine.exec(container, ['cat', '/workspace/note'])
      return { container, during, write: write.exitCode, read: read.stdout }
    })
    expect(result.value.during).toEqual({
      containers: [result.value.container],
      networks: [`${prefix}-net-${result.environmentId}`],
      volumes: [`${prefix}-vol-${result.environmentId}-workspace`],
    })
    expect(result.value).toMatchObject({ write: 0, read: 'graded\n' })
    expect(await engine.listOwned(prefix)).toEqual(OWNED_EMPTY)
    expect(ctx.environments.get(result.environmentId)?.state).toBe('destroyed')
  }, 180_000)

  it('gives every run its own environment and leaves nothing behind after a failed run', async () => {
    const first = await ctx.workforceProbation.run(CANDIDATE, run => Promise.resolve(run.environment.id))
    const failure = new Error('evaluation crashed')
    await expect(ctx.workforceProbation.run(CANDIDATE, async (run) => {
      const read = await engine.exec(`${prefix}-${run.environment.id}`, ['cat', '/workspace/note'])
      expect(read.exitCode).not.toBe(0)
      expect(run.environment.id).not.toBe(first.value)
      throw failure
    })).rejects.toBe(failure)
    expect(await engine.listOwned(prefix)).toEqual(OWNED_EMPTY)
  }, 180_000)

  it('destroys the environment when the caller cancels the run', async () => {
    const cancel = new AbortController()
    const outcome = ctx.workforceProbation.run(CANDIDATE, async (run) => {
      expect((await engine.listOwned(prefix)).containers).toEqual([`${prefix}-${run.environment.id}`])
      const aborted = new Promise<never>((_resolve, reject) => {
        run.signal.addEventListener('abort', () => { reject(run.signal.reason as Error) }, { once: true })
      })
      cancel.abort(new Error('stop'))
      await aborted
    }, cancel.signal)
    await expect(outcome).rejects.toThrow('stop')
    expect(await engine.listOwned(prefix)).toEqual(OWNED_EMPTY)
  }, 180_000)
})
