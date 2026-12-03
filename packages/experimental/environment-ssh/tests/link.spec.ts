import { Service, type Context } from '@moonweaveai/cordis'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GPU_ALIAS, GPU_CONFIG } from './support.ts'

const fake = vi.hoisted(() => ({
  configs: [] as unknown[],
  requests: [] as { method: string; params: unknown }[],
  disposals: 0,
  readyError: undefined as Error | undefined,
  gate: undefined as Promise<void> | undefined,
}))

vi.mock('@moonweaveai/dsh-ssh', async () => {
  const { Service: CordisService } = await import('@moonweaveai/cordis')
  class FakeSshConnection extends CordisService {
    constructor(ctx: Context, config: unknown) {
      super(ctx, 'ssh')
      fake.configs.push(config)
      ctx.effect(() => () => {
        fake.disposals++
      })
    }

    async [Service.init](): Promise<void> {
      if (fake.gate !== undefined) await fake.gate
      if (fake.readyError !== undefined) throw fake.readyError
    }

    request(method: string, params: unknown): Promise<unknown> {
      fake.requests.push({ method, params })
      return Promise.resolve({ echoed: method })
    }
  }
  return { SshConnection: FakeSshConnection }
})

const { sshConnectionLinks } = await import('../src/link.ts')

describe('sshConnectionLinks', () => {
  beforeEach(() => {
    fake.configs.length = 0
    fake.requests.length = 0
    fake.disposals = 0
    fake.readyError = undefined
    fake.gate = undefined
  })

  it('opens one SshConnection per alias with the alias as host and forwards requests', async () => {
    const link = await sshConnectionLinks.open(GPU_ALIAS, GPU_CONFIG)
    expect(fake.configs).toEqual([{ host: GPU_ALIAS, ...GPU_CONFIG }])
    await expect(link.request('fs.stat', { target: 1 })).resolves.toEqual({ echoed: 'fs.stat' })
    expect(fake.requests).toEqual([{ method: 'fs.stat', params: { target: 1 } }])
    await link.dispose()
    expect(fake.disposals).toBe(1)
  })

  it('disposes the connection when startup fails', async () => {
    fake.readyError = new Error('helper digest mismatch')
    await expect(sshConnectionLinks.open(GPU_ALIAS, GPU_CONFIG)).rejects.toThrow('helper digest mismatch')
    expect(fake.disposals).toBe(1)
  })

  it('disposes the connection when cancelled while connecting', async () => {
    const held = Promise.withResolvers<undefined>()
    fake.gate = held.promise
    const controller = new AbortController()
    const opening = sshConnectionLinks.open(GPU_ALIAS, GPU_CONFIG, controller.signal)
    controller.abort(new Error('cancelled'))
    held.resolve(undefined)
    await expect(opening).rejects.toThrow('cancelled')
    expect(fake.disposals).toBe(1)
  })

  it('does not connect when already cancelled', async () => {
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(sshConnectionLinks.open(GPU_ALIAS, GPU_CONFIG, controller.signal)).rejects.toThrow('cancelled')
    expect(fake.configs).toEqual([])
  })
})
