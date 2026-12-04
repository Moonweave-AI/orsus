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
import { afterAll, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { Config as EnvironmentConfig, ImageRef, createEnvironmentPlugin } from '@moonweaveai/dsh-experimental-environment'
import { Config as DockerConfig, EngineClient, createEnvironmentDockerPlugin } from '@moonweaveai/dsh-experimental-environment-docker'
import { apply as applyMedia, Config as MediaConfig } from '@moonweaveai/dsh-experimental-media'
import { RemoteHelperService } from '@moonweaveai/dsh-remote-helper'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import { Config, apply } from '../src/index.ts'
import { MemoryAttachments } from './support/attachments.ts'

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
    await apply(ctx, Config({ environment: record.id, jobTimeoutMs: 300_000 }))

    // The server may still be loading its checkpoint when the environment starts; retry while it is unreachable.
    let result: Awaited<ReturnType<typeof ctx.media.generateImage>> | undefined
    for (let attempt = 0; attempt < 30 && result === undefined; attempt += 1) {
      try {
        result = await ctx.media.generateImage({ prompt: 'a red cube on a white table', size: '512x512' }, { signal: AbortSignal.timeout(330_000) })
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('failed to complete')) throw error
        await new Promise(resolve => setTimeout(resolve, 5000))
      }
    }
    expect(result?.images).toHaveLength(1)
    expect(result?.images[0]?.attachment).toMatchObject({ mediaType: 'image/png', width: 512, height: 512 })
  }, 900_000)
})
