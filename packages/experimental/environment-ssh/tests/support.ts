import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, vi } from 'vitest'
import { SSH_PROTOCOL_VERSION, type RemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import type { z } from 'zod'
import type { SshAliasConfig, SshAliasConnectionConfig, SshHelperLink, SshHelperLinkFactory } from '../src/index.ts'

/**
 * Keep automatic JSON imports out of the developer's profile directory.
 */
export function isolateSshHome(): void {
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-test-home-'))
    vi.stubEnv('ORSUS_HOME', dir)
    return async () => {
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  })
}

export const GPU_ALIAS = 'gpu-box'

export const GPU_CONFIG: SshAliasConfig = {
  launch: { kind: 'executable' },
  helper: '/opt/orsus/helper',
  helperHash: 'a'.repeat(64),
  workspace: '/srv/work',
}

export interface FakeLink extends SshHelperLink {
  readonly connection: RemoteHelperConnection
  readonly alias: string
  readonly requests: { method: string; params: unknown }[]
  disposals: number
}

export interface FakeLinks {
  readonly factory: SshHelperLinkFactory
  readonly opened: FakeLink[]
  /** Connection settings each `open()` received. */
  readonly configs: SshAliasConnectionConfig[]
  /** Makes the next `open()` calls reject with this error until set back to `undefined`. */
  failWith: Error | undefined
  /** Holds every `open()` until the returned function is called. */
  hold(): () => void
  /** Makes `dispose()` of links opened from now on reject. */
  disposeFails: boolean
}

/** Fake SSH runtime: records opens, requests, and disposals without any process or network. */
export function createFakeLinks(): FakeLinks {
  let gate: Promise<void> | undefined
  const state: FakeLinks = {
    opened: [],
    configs: [],
    failWith: undefined,
    disposeFails: false,
    hold() {
      const held = Promise.withResolvers<undefined>()
      gate = held.promise
      return () => {
        held.resolve(undefined)
        gate = undefined
      }
    },
    factory: {
      async open(alias, config, signal) {
        state.configs.push(config)
        if (gate !== undefined) await Promise.race([gate, abortion(signal)])
        signal?.throwIfAborted()
        if (state.failWith !== undefined) throw state.failWith
        const failDispose = state.disposeFails
        const link: FakeLink = {
          alias,
          requests: [],
          disposals: 0,
          connection: {
            ready: Promise.resolve({
              protocol: SSH_PROTOCOL_VERSION,
              hash: 'a'.repeat(64),
              kind: 'executable',
              platform: 'linux',
              nodeVersion: 'v22.0.0',
              executable: '/opt/orsus/helper',
              root: '/run/orsus-helper',
              workspace: '/srv/work',
            }),
            ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
            request: <T>(method: string, params: unknown, result: z.ZodType<T>): Promise<T> => {
              link.requests.push({ method, params })
              return Promise.resolve(result.parse({ method, params }))
            },
            connectStream: () => Promise.reject(new Error('the fake link opens no streams')),
            dispose: () => Promise.reject(new Error('callers must not dispose the shared helper connection')),
          },
          dispose: () => {
            link.disposals++
            return failDispose ? Promise.reject(new Error('remote cleanup failed')) : Promise.resolve()
          },
        }
        state.opened.push(link)
        return link
      },
    },
  }
  return state
}

/** Rejects with the signal's reason once it aborts; never settles for a missing signal. */
function abortion(signal: AbortSignal | undefined): Promise<never> {
  const never = Promise.withResolvers<never>()
  signal?.addEventListener('abort', () => { never.reject(signal.reason) }, { once: true })
  return never.promise
}
