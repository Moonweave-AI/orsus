/**
 * Opt-in acceptance of GPU passthrough against a real Engine. The refusal test needs only an Engine
 * socket and a digest-pinned `ORSUS_ENV_IMAGE` (the container never runs its image). The smoke test runs on
 * an NVIDIA Host and needs `ORSUS_ENV_GPU_IMAGE`, a digest-pinned image with the helper and `nvidia-smi`.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { EnvironmentError, ImageRef, type EnvironmentLease, type EnvironmentRecord } from '@moonweaveai/orsus-experimental-environment'
import { discoverTargets, openStack, type Stack } from './support/runtime.ts'

const targets = await discoverTargets()
const docker = targets.find(target => target.kind === 'docker')
const GPU_IMAGE = process.env.ORSUS_ENV_GPU_IMAGE

describe.skipIf(docker?.ready !== true)(`GPU passthrough through the Engine${docker?.skipReason === undefined ? '' : ` (skipped: ${docker.skipReason})`}`, () => {
  const stacks: Stack[] = []
  afterAll(async () => {
    for (const stack of stacks) await stack.close()
  })

  async function provisionWithGpus(image: string): Promise<{ stack: Stack; record: EnvironmentRecord }> {
    const stack = await openStack(docker as NonNullable<typeof docker>)
    stacks.push(stack)
    const spec = await stack.ctx.environments.resolve({
      provider: 'docker',
      image: ImageRef(image),
      network: { posture: 'disabled' },
      resources: { cpus: 1, memoryMiB: 512, gpus: 1 },
      volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
    })
    return { stack, record: await stack.ctx.environments.provision(spec, stack.owner, stack.actor) }
  }

  it('refuses a GPU request with the fix when the Engine has no GPU, and leaves nothing behind', async (context) => {
    const { stack, record } = await provisionWithGpus(process.env.ORSUS_ENV_IMAGE as string)
    let refusal: unknown
    let accepted: EnvironmentLease | undefined
    try {
      accepted = await stack.ctx.environments.lease(record.id, { id: 'gpu-refusal', kind: 'system', priority: 'work' })
    } catch (error: unknown) {
      refusal = error
    }
    if (accepted !== undefined) {
      // An NVIDIA Engine accepts the request; the smoke test below covers that Host.
      await accepted.release()
      context.skip('the Engine provides a GPU')
    }
    expect(refusal).toBeInstanceOf(EnvironmentError)
    expect(refusal).toMatchObject({ code: 'ENVIRONMENT_PROVIDER_UNAVAILABLE' })
    expect((refusal as EnvironmentError).message).toContain('cannot provide 1 GPU(s) through device driver')
    expect((refusal as EnvironmentError).message).toContain('NVIDIA Container Toolkit')
    await stack.ctx.environments.destroy(record.id, stack.actor, { keepVolumes: false })
    expect(await stack.engine.listOwned(stack.prefix)).toEqual({ containers: [], networks: [], volumes: [] })
  }, 120_000)

  it.skipIf(GPU_IMAGE === undefined)('lists the passed-through GPU inside the container (owner-local NVIDIA smoke)', async () => {
    const { stack, record } = await provisionWithGpus(GPU_IMAGE as string)
    const lease = await stack.ctx.environments.lease(record.id, { id: 'gpu-smoke', kind: 'system', priority: 'work' })
    try {
      const listing = await stack.engine.exec(`${stack.prefix}-${record.id}`, ['nvidia-smi', '-L'])
      expect(listing.exitCode).toBe(0)
      expect(listing.stdout).toMatch(/^GPU 0:/mu)
    } finally {
      await lease.release()
    }
  }, 300_000)
})
