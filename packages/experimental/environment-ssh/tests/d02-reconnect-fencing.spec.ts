/**
 * D02 SSH reconnect fencing tests: cancel-then-reconnect race never allows a late
 * rejection or resolution from a canceled open generation to overwrite or clobber
 * the newer generation's live link or state, and failed reconnects never fall back to host.
 */

import { describe, expect, it, vi } from 'vitest'
import { EnvironmentError, EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type { RemoteHelperPtcLaunch } from '@moonweaveai/orsus-remote-helper'
import type { SshConnectionStateChange } from '@moonweaveai/orsus-ssh'
import { SshEnvironmentProvider, sshImageRef, type SshHelperLink, type SshHelperLinkFactory } from '../src/index.ts'
import { GPU_ALIAS, GPU_CONFIG } from './support.ts'

function fakeLink(label: string): SshHelperLink & { readonly disposed: ReturnType<typeof vi.fn> } {
  const disposed = vi.fn(async () => {})
  return {
    disposed,
    connection: {
      ready: Promise.resolve({
        protocol: 2 as const,
        hash: 'a'.repeat(64),
        kind: 'node-script' as const,
        platform: 'linux' as const,
        nodeVersion: 'v24.19.0',
        executable: '/usr/bin/node',
        root: '/tmp/remote-helper',
        workspace: '/workspace',
      }),
      get ptcLaunch(): RemoteHelperPtcLaunch { throw new Error('unused') },
      request: async () => { throw new Error(`unexpected request on ${label}`) },
      connectStream: async () => { throw new Error(`unexpected stream on ${label}`) },
      dispose: async () => {},
    },
    dispose: disposed,
  }
}

function makeSpec(alias: string) {
  return {
    provider: 'ssh',
    isolation: 'remote' as const,
    image: sshImageRef(alias),
    volumes: [],
    network: { posture: 'balanced' as const },
    resources: { cpus: 2, memoryMiB: 1024, gpus: 0 },
    idleSuspendMinutes: 5,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 0,
  }
}

describe('D02 SSH reconnect generational fencing', () => {
  it('opens a fresh link after terminal disconnection and keeps transient reconnects on the same link', async () => {
    const first = fakeLink('first')
    const next = fakeLink('next')
    let report: ((state: SshConnectionStateChange) => void) | undefined
    const open = vi.fn<SshHelperLinkFactory['open']>()
      .mockResolvedValueOnce({ ...first, onStateChange: (listener) => {
        report = listener
        return () => { report = undefined }
      } })
      .mockResolvedValue(next)
    const provider = new SshEnvironmentProvider({ aliases: new Map([[GPU_ALIAS, GPU_CONFIG]]), links: { open } })
    const { instanceId } = await provider.create(makeSpec(GPU_ALIAS), EnvironmentId('env-ssh-terminal'))
    await provider.start(instanceId)
    report?.({ state: 'reconnecting' })
    await provider.connect(instanceId)
    expect(open).toHaveBeenCalledTimes(1)
    report?.({ state: 'disconnected' })
    expect(first.disposed).toHaveBeenCalledOnce()
    await provider.connect(instanceId)
    expect(open).toHaveBeenCalledTimes(2)
    expect(provider.connectionStateOf(GPU_ALIAS)).toBe('connected')
    await provider.dispose()
  })

  it('ignores late rejection and disposes late link from a superseded open generation', async () => {
    const states: SshConnectionStateChange[] = []
    const open1Gate = Promise.withResolvers<SshHelperLink>()
    const open2Gate = Promise.withResolvers<SshHelperLink>()
    let openCalls = 0
    const links: SshHelperLinkFactory = {
      open: async () => {
        openCalls += 1
        return openCalls === 1 ? open1Gate.promise : open2Gate.promise
      },
    }
    const provider = new SshEnvironmentProvider({
      aliases: new Map([[GPU_ALIAS, GPU_CONFIG]]),
      links,
      platform: 'darwin',
      onConnectionStateChange: (_alias, change) => { states.push(change) },
    })
    const envId = EnvironmentId('env-ssh-d02')
    const { instanceId } = await provider.create(makeSpec(GPU_ALIAS), envId)

    // Start open #1 (gen 1) and release/cancel it while open #1 stays stuck in flight.
    const start1 = provider.start(instanceId)
    const releasePromise = provider.stop(instanceId)
    // Reconnect open #2 starts immediately with a higher fencing generation.
    const start2 = provider.start(instanceId)
    const link2 = fakeLink('link-2')
    open2Gate.resolve(link2)
    await start2
    expect(provider.connectionStateOf(GPU_ALIAS)).toBe('connected')

    // Late rejection of canceled open #1 MUST NOT overwrite open #2's 'connected' state.
    open1Gate.reject(new Error('late stale socket reset'))
    await expect(start1).rejects.toBeInstanceOf(EnvironmentError)
    await releasePromise
    expect(provider.connectionStateOf(GPU_ALIAS)).toBe('connected')
    expect(states.at(-1)?.state).toBe('connected')
    await (await provider.connect(instanceId)).close()

    // Cleanup cleanly.
    await provider.dispose()
    expect(link2.disposed).toHaveBeenCalledTimes(1)
  })

  it('disposes a late-resolving link from a canceled open without replacing the live reconnect link', async () => {
    const open1Gate = Promise.withResolvers<SshHelperLink>()
    const open2Gate = Promise.withResolvers<SshHelperLink>()
    let openCalls = 0
    const links: SshHelperLinkFactory = {
      open: async () => {
        openCalls += 1
        return openCalls === 1 ? open1Gate.promise : open2Gate.promise
      },
    }
    const provider = new SshEnvironmentProvider({
      aliases: new Map([[GPU_ALIAS, GPU_CONFIG]]),
      links,
      platform: 'darwin',
    })
    const envId = EnvironmentId('env-ssh-d02-late-resolve')
    const { instanceId } = await provider.create(makeSpec(GPU_ALIAS), envId)

    const start1 = provider.start(instanceId)
    const stopPromise = provider.stop(instanceId)
    const start2 = provider.start(instanceId)
    const link2 = fakeLink('link-2')
    open2Gate.resolve(link2)
    await start2

    const staleLink1 = fakeLink('link-1')
    open1Gate.resolve(staleLink1)
    await expect(start1).rejects.toMatchObject({ code: 'ENVIRONMENT_INVALID_STATE' })
    await stopPromise

    expect(staleLink1.disposed).toHaveBeenCalledTimes(1)
    expect(link2.disposed).not.toHaveBeenCalled()
    expect(provider.connectionStateOf(GPU_ALIAS)).toBe('connected')
    await provider.dispose()
  })

  it('fails loudly with ENVIRONMENT_PROVIDER_UNAVAILABLE on failed reconnect (never falls back to host)', async () => {
    const links: SshHelperLinkFactory = {
      open: async () => { throw new Error('SSH host unreachable') },
    }
    const provider = new SshEnvironmentProvider({
      aliases: new Map([[GPU_ALIAS, GPU_CONFIG]]),
      links,
      platform: 'darwin',
    })
    const { instanceId } = await provider.create(makeSpec(GPU_ALIAS), EnvironmentId('env-ssh-d02-fail'))
    await expect(provider.start(instanceId)).rejects.toMatchObject({
      constructor: EnvironmentError,
      code: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    })
    expect(provider.connectionStateOf(GPU_ALIAS)).toBe('disconnected')
    await provider.dispose()
  })
})
