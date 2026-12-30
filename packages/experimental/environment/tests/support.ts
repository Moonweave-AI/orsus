import { SSH_PROTOCOL_VERSION, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'
import type { Context } from '@moonweaveai/cordis'
import type { Session } from '@moonweaveai/orsus-session'
import type { SessionProjectionStateMap } from '@moonweaveai/orsus-session-projection/types'
import { expect } from 'vitest'
import type { z } from 'zod'
import {
  EnvironmentError,
  type EnvironmentErrorCode,
  type EnvironmentId,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type EnvironmentStats,
  type ProbeResult,
  type ProviderCreateResult,
  type RemoteHelperConnection,
} from '../src/index.ts'
import { environmentBindingProjection } from '../src/projection.ts'

/** Helper connection fake that records `request()` calls and echoes `{ method, params }` through the result schema. */
export interface FakeHelperConnection extends HelperConnection {
  readonly requests: string[]
  disposals: number
}

export function createFakeHelperConnection(): FakeHelperConnection {
  const fake: FakeHelperConnection = {
    requests: [],
    disposals: 0,
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'a'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
    request: <T>(method: string, params: unknown, result: z.ZodType<T>): Promise<T> => {
      fake.requests.push(method)
      return Promise.resolve(result.parse({ method, params }))
    },
    connectStream: () => Promise.reject(new Error('the fake helper opens no streams')),
    dispose: () => {
      fake.disposals++
      return Promise.resolve()
    },
  }
  return fake
}

export interface FakeProviderOptions {
  kind: string
  isolation?: EnvironmentProvider['isolation']
  probe?: (signal?: AbortSignal) => Promise<ProbeResult>
  create?: (spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal) => Promise<ProviderCreateResult>
  start?: (id: string, signal?: AbortSignal) => Promise<void>
  stop?: (id: string, signal?: AbortSignal) => Promise<void>
  pause?: ((id: string, signal?: AbortSignal) => Promise<void>) | null
  remove?: (id: string, keepVolumes: boolean, signal?: AbortSignal) => Promise<void>
  connect?: (id: string, signal?: AbortSignal) => Promise<RemoteHelperConnection>
  snapshot?: ((id: string, label: string, signal?: AbortSignal) => Promise<string>) | null
  restore?: ((id: string, snapshotRef: string, signal?: AbortSignal) => Promise<void>) | null
  stats?: (id: string, signal?: AbortSignal) => Promise<EnvironmentStats>
  /** Adds the optional `reconfigure` hook, recording each call. */
  reconfigure?: boolean
}

export interface FakeProviderHarness {
  provider: EnvironmentProvider
  calls: {
    probe: number
    create: number
    start: string[]
    stop: string[]
    pause: string[]
    remove: { id: string; keepVolumes: boolean }[]
    connect: string[]
    snapshot: { id: string; label: string }[]
    restore: { id: string; ref: string }[]
    reconfigure: { id: string; spec: EnvironmentSpec }[]
    closedConnections: number
  }
}

export function createFakeProvider(options: FakeProviderOptions): FakeProviderHarness {
  const isolation = options.isolation ?? 'container'
  const running = new Set<string>()
  const calls: FakeProviderHarness['calls'] = {
    probe: 0,
    create: 0,
    start: [],
    stop: [],
    pause: [],
    remove: [],
    connect: [],
    snapshot: [],
    restore: [],
    reconfigure: [],
    closedConnections: 0,
  }

  const provider: EnvironmentProvider = {
    kind: options.kind,
    isolation,
    probe: async (signal) => {
      calls.probe++
      if (options.probe !== undefined) return options.probe(signal)
      return { available: true, isolation, runtime: `${options.kind} 1.0` }
    },
    create: async (spec, id, signal) => {
      calls.create++
      if (options.create !== undefined) return options.create(spec, id, signal)
      return { instanceId: `${options.kind}:${id}`, workspacePath: '/workspace' }
    },
    start: async (id, signal) => {
      calls.start.push(id)
      if (options.start !== undefined) {
        await options.start(id, signal)
      }
      running.add(id)
    },
    stop: async (id, signal) => {
      calls.stop.push(id)
      if (options.stop !== undefined) {
        await options.stop(id, signal)
      }
      running.delete(id)
    },
    ...(options.pause === null
      ? {}
      : {
        pause: async (id: string, signal?: AbortSignal) => {
          calls.pause.push(id)
          if (options.pause !== undefined && options.pause !== null) {
            await options.pause(id, signal)
          }
          running.delete(id)
        },
      }),
    remove: async (id, keepVolumes, signal) => {
      calls.remove.push({ id, keepVolumes })
      if (options.remove !== undefined) {
        await options.remove(id, keepVolumes, signal)
      }
      running.delete(id)
    },
    connect: async (id, signal) => {
      calls.connect.push(id)
      if (options.connect !== undefined) return options.connect(id, signal)
      let closed = false
      return {
        kind: 'remote-helper',
        transport: 'exec-stdio',
        connection: createFakeHelperConnection(),
        close: async () => {
          if (!closed) {
            closed = true
            calls.closedConnections++
          }
        },
      }
    },
    ...(options.snapshot === null
      ? {}
      : {
        snapshot: async (id: string, label: string, signal?: AbortSignal) => {
          calls.snapshot.push({ id, label })
          if (options.snapshot !== undefined && options.snapshot !== null) return options.snapshot(id, label, signal)
          return `${options.kind}-snap-${calls.snapshot.length}`
        },
      }),
    ...(options.restore === null
      ? {}
      : {
        restore: async (id: string, ref: string, signal?: AbortSignal) => {
          calls.restore.push({ id, ref })
          if (options.restore !== undefined && options.restore !== null) await options.restore(id, ref, signal)
        },
      }),
    ...(options.reconfigure === true
      ? {
        reconfigure: async (id: string, spec: EnvironmentSpec) => {
          calls.reconfigure.push({ id, spec })
        },
      }
      : {}),
    stats: async (id, signal) => {
      if (options.stats !== undefined) return options.stats(id, signal)
      return { memoryMiB: running.has(id) ? 512 : 0, cpuSeconds: 1.5, diskMiB: 128, gpuSeconds: 0, running: running.has(id) }
    },
  }

  return { provider, calls }
}

export async function expectEnvError(promise: PromiseLike<unknown>, code: EnvironmentErrorCode): Promise<EnvironmentError> {
  try {
    await promise
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    const envError = error as EnvironmentError
    expect(envError.code).toBe(code)
    return envError
  }
  throw new Error(`Expected EnvironmentError with code ${code}, but promise resolved`)
}

export function expectSyncEnvError(fn: () => unknown, code: EnvironmentErrorCode): EnvironmentError {
  try {
    fn()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    const envError = error as EnvironmentError
    expect(envError.code).toBe(code)
    return envError
  }
  throw new Error(`Expected EnvironmentError with code ${code}, but call succeeded`)
}

/**
 * Provide the services the `environment-binding` row injects or mounts providers through, as inert stand-ins.
 * The preset composition accepts every overlay and the Session projection reports no logged binding, so tests of
 * other packages bind Agents without composing real tool rows.
 * @param ctx - the Host context that mounts `EnvironmentBindings`.
 * @param options - `remoteHelper` false keeps a real `ctx.remoteHelper` in place.
 */
export function provideBindingServices(ctx: Context, options: { remoteHelper?: boolean } = {}): void {
  const stateOf = <K extends keyof SessionProjectionStateMap>(session: Session, key: K): SessionProjectionStateMap[K] => {
    if (key === 'environmentBinding') {
      return environmentBindingProjection.init(session?.header) as SessionProjectionStateMap[K]
    }
    if (key === 'workingDirectory') {
      return { cwd: session?.header?.cwd ?? null, location: null } as SessionProjectionStateMap[K]
    }
    if (key === 'workspaceLocation') {
      return (session?.header?.cwd === undefined
        ? null
        : { location: { kind: 'host' as const }, path: session.header.cwd }) as SessionProjectionStateMap[K]
    }
    throw new Error(`provideBindingServices has no ${key} projection`)
  }
  const projections: Partial<Context['sessionProjections']> = { register: () => () => {}, stateOf }
  const presets: Partial<Context['agentPresets']> = { composedPreset: () => undefined, overlay: () => Promise.resolve() }
  ctx.provide('sessionProjections', projections as Context['sessionProjections'])
  ctx.provide('agentPresets', presets as Context['agentPresets'])
  if (options.remoteHelper === false) return
  const helper: Partial<Context['remoteHelper']> = { registerConnection: () => () => Promise.resolve() }
  ctx.provide('remoteHelper', helper as Context['remoteHelper'])
}
