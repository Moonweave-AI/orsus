/**
 * Real environment service over a fake provider and a fake remote helper, for the world and plugin tests.
 * @module
 */

import { Socket } from 'node:net'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Config, createEnvironmentPlugin, type EnvironmentId, type EnvironmentProvider, type RemoteHelperConnection } from '@moonweaveai/cantilune-experimental-environment'
import { SSH_PROTOCOL_VERSION, RemoteHelperService, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type { z } from 'zod'

const IMAGE = `cantilune/env-gpu@sha256:${'a'.repeat(64)}`
const PROCESS_ID = 'a7b17d9c-5ebf-40d8-9e82-3d1ddae8517b'

/** A helper that records the methods it served. */
export interface Helper extends HelperConnection {
  readonly calls: string[]
}

/**
 * Build a remote helper that serves process calls without a real process.
 * @param options - `failReady` makes the helper refuse its hello so the subprocess runtime cannot start.
 * @returns the helper.
 */
export function fakeHelper(options: { failReady?: boolean } = {}): Helper {
  const calls: string[] = []
  const finished = Promise.withResolvers<{ outcome: { exitCode: number; signal: null }; spills: object; collected: object }>()
  void finished.promise.catch(() => {})
  const hello: Helper['ready'] = Promise.resolve({
    protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
    executable: '/opt/cantilune/helper', root: '/run/cantilune-helper', workspace: '/workspace',
  })
  return {
    calls,
    get ready() { return options.failReady === true ? Promise.reject(new Error('helper refused')) : hello },
    ptcLaunch: { kind: 'embedded', executable: '/opt/cantilune/helper' },
    request: <T>(method: string, _params: unknown, schema: z.ZodType<T>): Promise<T> => {
      calls.push(method)
      const endpoint = { path: '/run/cantilune-helper/s', capability: '0'.repeat(64) }
      switch (method) {
        case 'process.prepare': return Promise.resolve(schema.parse({ id: PROCESS_ID, streams: { stdin: endpoint, stdout: endpoint, stderr: endpoint } }))
        case 'process.start': return Promise.resolve(schema.parse({}))
        case 'process.done': return finished.promise.then(value => schema.parse(value))
        case 'process.wait': return Promise.resolve(schema.parse(true))
        case 'process.terminate':
          finished.resolve({ outcome: { exitCode: 0, signal: null }, spills: {}, collected: {} })
          return Promise.resolve(schema.parse(null))
        default: return Promise.reject(new Error(`unexpected ${method}`))
      }
    },
    connectStream: () => Promise.resolve(new Socket()),
    dispose: () => Promise.resolve(),
  }
}

/** How the fake provider connects. */
export type Connection =
  | { readonly kind: 'remote-helper'; readonly helper: Helper }
  | { readonly kind: 'host'; readonly subprocess: SubprocessRuntime | undefined }

/** Options of {@link mountEnvironment}. */
export interface MountOptions {
  readonly connection: Connection
}

/**
 * Mount the remote-helper registry and the environment service, and provision one environment.
 * @param ctx - fresh context with a storage domain mounted.
 * @param options - how the provider connects.
 * @returns the environment id.
 */
export async function mountEnvironment(ctx: Context, options: MountOptions): Promise<EnvironmentId> {
  await ctx.plugin(RemoteHelperService)
  await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')), hostWorkspacePath: () => '/work' }), Config({ defaultImage: IMAGE, providers: ['docker'] }))
  const { connection } = options
  const connect = (): RemoteHelperConnection => connection.kind === 'host'
    ? { kind: 'host', isolation: 'same-world', providers: { fs: undefined, subprocess: connection.subprocess, sandbox: undefined }, close: () => Promise.resolve() }
    : { kind: 'remote-helper', transport: 'exec-stdio', connection: connection.helper, close: () => Promise.resolve() }
  const docker: EnvironmentProvider = {
    kind: 'docker', isolation: 'container',
    probe: () => Promise.resolve({ available: true, isolation: 'container', runtime: 'docker 1' }),
    create: (_spec, id) => Promise.resolve({ instanceId: `docker:${id}` }),
    start: () => Promise.resolve(), stop: () => Promise.resolve(), remove: () => Promise.resolve(),
    connect: () => Promise.resolve(connect()),
    stats: () => Promise.resolve({ memoryMiB: 1, cpuSeconds: 0, diskMiB: 0, gpuSeconds: 0, running: true }),
  }
  ctx.environments.registerProvider(docker)
  const spec = await ctx.environments.resolve({ provider: 'docker' })
  const record = await ctx.environments.provision(spec, { kind: 'session', id: 's1' }, { kind: 'system', id: 'test' })
  return record.id
}

/**
 * Create a context with an in-memory storage domain.
 * @returns the context.
 */
export async function newContext(): Promise<Context> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  return ctx
}
