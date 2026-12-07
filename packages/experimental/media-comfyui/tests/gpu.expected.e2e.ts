/**
 * Owner-local expected test against a real GPU environment. It never runs by default: it needs an NVIDIA Docker Engine
 * and these variables, and otherwise skips.
 *
 * - `CANTILUNE_EXPECTED_COMFYUI_GPU=1` opts in.
 * - `DSH_ENV_COMFYUI_IMAGE` names a digest-pinned image that holds the environment helper, `node`, a ComfyUI server that
 *   its entrypoint starts on port 8188, and the checkpoints the bundled templates name.
 * - `DSH_ENV_DOCKER_SOCKET` overrides the Engine socket.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Config as EnvironmentConfig, ImageRef, createEnvironmentPlugin } from '@moonweaveai/cantilune-experimental-environment'
import { Config as DockerConfig, EngineClient, createEnvironmentDockerPlugin } from '@moonweaveai/cantilune-experimental-environment-docker'
import { apply as applyMedia, Config as MediaConfig } from '@moonweaveai/cantilune-experimental-media'
import { RemoteHelperService } from '@moonweaveai/cantilune-remote-helper'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import { Config, apply, leasedWorldOpener, relayChannelOpener } from '../src/index.ts'
import { MemoryAttachments } from './support/attachments.ts'
import { runWhenComfyuiReady } from './support/ready.ts'

const IMAGE = process.env.DSH_ENV_COMFYUI_IMAGE
const OPT_IN = process.env.CANTILUNE_EXPECTED_COMFYUI_GPU === '1' && IMAGE !== undefined
const SOCKET = process.env.DSH_ENV_DOCKER_SOCKET ?? '/var/run/docker.sock'
const PREFIX = `dshcomfy-${Math.random().toString(36).slice(2, 10)}`

describe.skipIf(!OPT_IN)('ComfyUI in a GPU environment', () => {
  const cleanups: (() => Promise<void>)[] = []
  afterAll(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
  })

  it('generates an image through ctx.media with the server reached only through the environment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-comfy-'))
    const ctx = new Context()
    const engine = new EngineClient({ socketPath: SOCKET, apiVersion: '1.41', requestTimeoutMs: 30_000 })
    cleanups.push(async () => {
      await ctx.fiber.dispose()
      const left = await engine.listOwned(PREFIX)
      for (const name of left.containers) await engine.removeContainer(name)
      for (const name of left.networks) await engine.removeNetwork(name)
      for (const name of left.volumes) await engine.removeVolume(name)
      await rm(root, { recursive: true, force: true })
    })
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }), EnvironmentConfig({ providers: ['docker'], defaultImage: IMAGE, defaultMemoryMiB: 8192, defaultCpus: 4 }))
    await ctx.plugin(createEnvironmentDockerPlugin({}), DockerConfig({ socketPath: SOCKET, socketRoot: root, namePrefix: PREFIX }))
    const spec = await ctx.environments.resolve({
      provider: 'docker', image: ImageRef(IMAGE as string), network: { posture: 'disabled' },
      resources: { cpus: 4, memoryMiB: 8192, gpus: 1 }, volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
    })
    const record = await ctx.environments.provision(spec, { kind: 'resident', id: 'comfy' }, { kind: 'system', id: 'comfy' })

    new MemoryAttachments(ctx)
    ctx.provide('tools', { register: (_tool: ToolDefinition) => () => undefined, attestEffect: () => () => undefined })
    await applyMedia(ctx, MediaConfig({ provider: 'comfyui', maxJobCostUsd: 1 }))
    const config = Config({ environment: record.id, jobTimeoutMs: 300_000 })
    await apply(ctx, config)

    const result = await runWhenComfyuiReady(
      relayChannelOpener(leasedWorldOpener(ctx, record.id), config),
      AbortSignal.timeout(150_000),
      signal => delay(5000, undefined, { signal }),
      () => ctx.media.generateImage({ prompt: 'a red cube on a white table', size: '512x512' }, { signal: AbortSignal.timeout(330_000) }),
    )
    expect(result.images).toHaveLength(1)
    expect(result.images[0]?.attachment).toMatchObject({ mediaType: 'image/png', width: 512, height: 512 })
  }, 900_000)
})
