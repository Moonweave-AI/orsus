import { Service, type Context } from '@moonweaveai/cordis'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { GPU_ALIAS, GPU_CONFIG } from './support.ts'

const fake = vi.hoisted(() => ({
  configs: [] as unknown[],
  requests: [] as { method: string; params: unknown }[],
  disposals: 0,
  readyError: undefined as Error | undefined,
  gate: undefined as Promise<void> | undefined,
  connectionDisposals: 0,
  closeConnection: undefined as (() => void) | undefined,
}))

vi.mock('@moonweaveai/cantilune-ssh', async () => {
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
      const closed = new Promise<never>((_resolve, reject) => {
        fake.closeConnection = () => { reject(new Error('connection disposed during startup')) }
      })
      // Rejects only when disposal interrupts a held startup; otherwise nobody awaits it.
      closed.catch(() => undefined)
      if (fake.gate !== undefined) await Promise.race([fake.gate, closed])
      if (fake.readyError !== undefined) throw fake.readyError
    }

    dispose(): Promise<void> {
      fake.connectionDisposals++
      fake.closeConnection?.()
      return Promise.resolve()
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
    fake.connectionDisposals = 0
    fake.closeConnection = undefined
  })

  it('opens one SshConnection per alias with the alias as host and forwards requests', async () => {
    const link = await sshConnectionLinks.open(GPU_ALIAS, GPU_CONFIG)
    expect(fake.configs).toEqual([{ host: GPU_ALIAS, ...GPU_CONFIG }])
    await expect(link.connection.request('fs.stat', { target: 1 }, z.unknown())).resolves.toEqual({ echoed: 'fs.stat' })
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
    // The handshake gate is still closed: cancellation must not wait for it.
    await expect(opening).rejects.toThrow('cancelled')
    expect(fake.connectionDisposals).toBe(1)
    expect(fake.disposals).toBe(1)
    held.resolve(undefined)
  })

  it('does not connect when already cancelled', async () => {
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(sshConnectionLinks.open(GPU_ALIAS, GPU_CONFIG, controller.signal)).rejects.toThrow('cancelled')
    expect(fake.configs).toEqual([])
  })
})
