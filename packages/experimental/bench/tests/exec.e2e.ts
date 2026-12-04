/**
 * Opt-in acceptance against a real Docker Engine: a bench task runs one process through the production exec port in a
 * leased `env-core` environment. Skips cleanly when no Engine answers or `DSH_ENV_IMAGE` is not a digest-pinned image.
 * `DSH_ENV_DOCKER_SOCKET` overrides the socket; `DSH_ENV_E2E_ROOT` names a directory the Engine can bind-mount (a VM-backed
 * Engine such as Colima shares only the home directory). Every object is labelled `cantilune.prefix=<prefix>`.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import {
  Config as EnvironmentConfig, createEnvironmentPlugin, ImageRef, isDigestPinnedImageRef,
} from '@moonweaveai/dsh-experimental-environment'
import {
  Config as DockerConfig, createEnvironmentDockerPlugin, describeEngine, EngineClient, type DataStreams,
} from '@moonweaveai/dsh-experimental-environment-docker'
import { RemoteHelperService } from '@moonweaveai/dsh-remote-helper'
import { BenchRunId, Config, createBenchPlugin, defineSuite, type TaskRunner } from '../src/index.ts'

const image = process.env.DSH_ENV_IMAGE
const socketPath = process.env.DSH_ENV_DOCKER_SOCKET
  ?? (process.env.DOCKER_HOST?.startsWith('unix://') === true ? process.env.DOCKER_HOST.slice('unix://'.length) : '/var/run/docker.sock')
const probe = new EngineClient({ socketPath, apiVersion: '1.41', requestTimeoutMs: 2000 })
const described = await Promise.all([probe.version(), probe.info()]).then(
  ([version, info]) => describeEngine(version, info),
  // A silent socket means no Engine runs here; the suite skips.
  () => undefined,
)
const ready = described !== undefined && described.flavor !== 'podman' && image !== undefined && isDigestPinnedImageRef(image)
const dataStreams: DataStreams = process.platform === 'linux' && described?.flavor === 'docker-engine' && !described.rootless ? 'sockets' : 'admin-only'

const runner: TaskRunner = {
  run: async ({ context }) => {
    const result = await context.exec({ argv: ['sh', '-c', 'printf bench-ok'], cwd: context.workspacePath, timeoutMs: 30_000 })
    return { sessionId: 'e2e', answer: result.stdout, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, artifacts: [] }
  },
}

describe.skipIf(!ready)('bench exec port over a real Docker Engine', () => {
  const prefix = `dshbench-${Math.random().toString(36).slice(2, 10)}`
  const cleanup: Array<() => Promise<void>> = []
  afterAll(async () => {
    for (const step of cleanup.reverse()) await step()
    const left = await probe.listOwned(prefix)
    for (const name of left.containers) await probe.removeContainer(name)
    for (const name of left.networks) await probe.removeNetwork(name)
    for (const name of left.volumes) await probe.removeVolume(name)
  })

  it('runs a process in the task environment, or reports the Engine cannot stream, and leaves no object behind', async () => {
    const root = await mkdtemp(join(process.env.DSH_ENV_E2E_ROOT ?? '/tmp', 'dsh-bench-e2e-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const ctx = new Context()
    cleanup.push(() => ctx.fiber.dispose())
    const clock = createFakeClock(new Date())
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers: ['docker'], defaultImage: image, defaultMemoryMiB: 512, defaultCpus: 1 }))
    await ctx.plugin(createEnvironmentDockerPlugin({}), DockerConfig({ socketPath, socketRoot: root, dataStreams, namePrefix: prefix }))
    let counter = 0
    await ctx.plugin(
      createBenchPlugin({ clock, runner, newRunId: () => BenchRunId(`e2e-${++counter}`) }),
      Config({ costCapUsd: 1, providers: ['docker'], runner: 'external' }),
    )
    ctx.bench.register(defineSuite({
      id: 'exec-e2e',
      version: '1',
      image: ImageRef(image as string),
      setup: '',
      preset: { id: 'headless-default', model: 'cantilune-official/cantilune-v4-flash', packVersion: 'pack-1', patches: [] },
      loadTasks: () => Promise.resolve([{ id: 'echo', prompt: 'unused', data: {} }]),
      grade: ({ transcript }) => Promise.resolve({ passed: transcript.answer === 'bench-ok', score: transcript.answer === 'bench-ok' ? 1 : 0 }),
      estimateCostUsd: () => 0,
    }))
    const run = await ctx.bench.run({ suite: 'exec-e2e' })
    const [result] = ctx.bench.results(run.id)
    if (dataStreams === 'sockets') expect(result).toMatchObject({ status: 'passed' })
    else expect(result).toMatchObject({ status: 'error', errorCode: 'BENCH_EXEC_UNAVAILABLE' })
    expect(await probe.listOwned(prefix)).toEqual({ containers: [], networks: [], volumes: [] })
    expect(ctx.remoteHelper.listConnections()).toEqual([])
  }, 180_000)
})
