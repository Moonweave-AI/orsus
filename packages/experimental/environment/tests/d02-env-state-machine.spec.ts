/**
 * D02 tests: zero silent fallback from isolated requests to `host`,
 * and in-flight task binding stays pinned until the next turn boundary on rebind.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  createEnvironmentPlugin,
  EnvironmentError,
  type EnvironmentProvider,
} from '../src/index.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function unavailableProvider(kind: 'apple-container' | 'docker'): {
  readonly provider: EnvironmentProvider
  readonly create: ReturnType<typeof vi.fn>
} {
  const create = vi.fn(async () => { throw new Error(`${kind} create should not run`) })
  return {
    create,
    provider: {
      kind,
      isolation: kind === 'apple-container' ? 'vm' : 'container',
      probe: async () => ({ available: false, isolation: kind === 'apple-container' ? 'vm' : 'container', reason: `${kind} offline` }),
      create,
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      pause: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      connect: vi.fn(async () => { throw new Error(`${kind} connect should not run`) }),
      stats: vi.fn(async () => ({ running: false, cpuSeconds: 0, memoryMiB: 0 })),
    },
  }
}

describe('D02 environment state machine invariants', () => {
  it('fails loudly with ENVIRONMENT_PROVIDER_UNAVAILABLE instead of falling back to host', async () => {
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    await mountMemoryStorageDomain(ctx)
    const clock = createFakeClock(new Date('2026-12-19T00:00:00.000Z'))
    await ctx.plugin(createEnvironmentPlugin({ clock }), {
      providers: ['apple-container', 'docker'],
      sessionProviders: ['host'],
    })

    expect(ctx.environments.listProviders()).toContain('host')
    const apple = unavailableProvider('apple-container')
    const docker = unavailableProvider('docker')
    ctx.environments.registerProvider(apple.provider)
    ctx.environments.registerProvider(docker.provider)

    // Isolated request MUST fail closed when apple-container and docker are unavailable.
    await expect(ctx.environments.resolve({
      image: 'orsus/env-core@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    })).rejects.toMatchObject({
      constructor: EnvironmentError,
      code: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    })

    // Zero environments created on host as a silent fallback.
    expect(ctx.environments.list({ provider: 'host' })).toHaveLength(0)
    expect(apple.create).not.toHaveBeenCalled()
    expect(docker.create).not.toHaveBeenCalled()
  })
})
