import { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import type { z } from 'zod'
import {
  Config,
  createEnvironmentPlugin,
  EnvironmentError,
  ImageRef,
  remoteHelperLauncher,
  remoteHelperLauncherResolver,
  type EnvironmentLazyService,
  type EnvironmentProcessExit,
} from '../src/index.ts'
import { createFakeHelperConnection, createFakeProvider, expectEnvError } from './support.ts'

const IMAGE = `cantilune/env-gui@sha256:${'b'.repeat(64)}`
const ENDPOINT = { path: '/run/cantilune-helper/ab/stdout', capability: 'c'.repeat(64) }
const SERVICES: readonly EnvironmentLazyService[] = [
  { name: 'display', argv: ['Xvfb', ':99'], settleMs: 500 },
  { name: 'browser', argv: ['chromium', 'about:blank'], settleMs: 1_000 },
]

async function settle(): Promise<void> {
  for (let turn = 0; turn < 30; turn++) await Promise.resolve()
}

interface Call {
  readonly method: string
  readonly params: unknown
}

/** Helper fake that scripts the process requests; each failure switch rejects the named request once. */
interface ScriptedHelper extends HelperConnection {
  readonly calls: Call[]
  readonly sockets: Socket[]
  readonly exits: Map<string, (exit: EnvironmentProcessExit) => void>
  failing: Set<string>
  streams: ('stdout' | 'stderr')[]
  waitResult: boolean
  holdPrepare: PromiseWithResolvers<undefined> | undefined
}

function scriptedHelper(): ScriptedHelper {
  const base = createFakeHelperConnection()
  let sequence = 0
  const ids: string[] = []
  const helper: ScriptedHelper = {
    ...base,
    calls: [],
    sockets: [],
    exits: new Map(),
    failing: new Set(),
    streams: ['stdout', 'stderr'],
    waitResult: true,
    holdPrepare: undefined,
    request: async <T>(method: string, params: unknown, result: z.ZodType<T>): Promise<T> => {
      helper.calls.push({ method, params })
      if (helper.failing.has(method)) throw new Error(`${method} refused`)
      const id = (params as { id?: string }).id ?? ''
      switch (method) {
        case 'process.prepare': {
          await helper.holdPrepare?.promise
          const created = `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`
          ids.push(created)
          return result.parse({ id: created, streams: Object.fromEntries(helper.streams.map(name => [name, ENDPOINT])) })
        }
        case 'process.start': return result.parse({})
        case 'process.done': {
          const exited = Promise.withResolvers<EnvironmentProcessExit>()
          helper.exits.set(id, exited.resolve)
          const exit = await exited.promise
          return result.parse({ outcome: exit, spills: {}, collected: {} })
        }
        case 'process.terminate':
          helper.exits.get(id)?.({ exitCode: null, signal: 'SIGTERM' })
          return result.parse(null)
        case 'process.wait': return result.parse(helper.waitResult)
        default: throw new Error(`unexpected ${method}`)
      }
    },
    connectStream: () => {
      const socket = new Socket()
      helper.sockets.push(socket)
      return Promise.resolve(socket)
    },
  }
  return helper
}

const methods = (helper: ScriptedHelper): string[] => helper.calls.map(call => call.method)

describe('remote-helper process launcher', () => {
  describe('through the environment service', () => {
    let ctx: Context
    let clock: FakeClock

    beforeEach(async () => {
      ctx = new Context()
      clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    })

    afterEach(async () => {
      await ctx.fiber.dispose()
    })

    async function guiEnvironment(helper: ScriptedHelper, config: Parameters<typeof Config>[0] = {}) {
      await ctx.plugin(createEnvironmentPlugin({ clock }), Config({ defaultImage: IMAGE, ...config }))
      ctx.environments.registerLazyServiceSource({ lazyServicesOf: image => (image === ImageRef(IMAGE) ? SERVICES : []) })
      const provider = createFakeProvider({
        kind: 'docker',
        connect: () => Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: helper, close: () => Promise.resolve() }),
      })
      ctx.environments.registerProvider(provider.provider)
      const spec = await ctx.environments.resolve({ provider: 'docker' })
      return ctx.environments.provision({ ...spec, image: ImageRef(IMAGE) }, { kind: 'resident', id: 'res' }, { kind: 'human', id: 'alice' })
    }

    async function startGui(id: Parameters<typeof ctx.environments.ensureGui>[0]) {
      const starting = ctx.environments.ensureGui(id)
      for (const service of SERVICES) {
        await settle()
        await clock.advance(service.settleMs)
      }
      return starting
    }

    it('starts the image services through helper process requests and ends them in reverse order', async () => {
      const helper = scriptedHelper()
      const env = await guiEnvironment(helper, { guiProcessGraceMs: 2_500 })
      await expect(startGui(env.id)).resolves.toMatchObject({ running: true, services: ['display', 'browser'] })
      const prepares = helper.calls.filter(call => call.method === 'process.prepare').map(call => call.params)
      expect(prepares).toEqual([
        { argv: ['Xvfb', ':99'], cwd: '/workspace', graceMs: 2_500, stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } },
        { argv: ['chromium', 'about:blank'], cwd: '/workspace', graceMs: 2_500, stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } },
      ])
      expect(helper.sockets).toHaveLength(4)
      await ctx.environments.stopGui(env.id)
      const terminated = helper.calls.filter(call => call.method === 'process.terminate').map(call => (call.params as { id: string }).id)
      expect(terminated).toEqual(['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'])
      expect(helper.sockets.every(socket => socket.destroyed)).toBe(true)
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
    })

    it('fails the start with ENVIRONMENT_GUI_FAILED when the helper refuses the process', async () => {
      const helper = scriptedHelper()
      helper.failing.add('process.prepare')
      const env = await guiEnvironment(helper)
      const starting = expectEnvError(ctx.environments.ensureGui(env.id), 'ENVIRONMENT_GUI_FAILED')
      await settle()
      await starting
      expect(methods(helper)).toEqual(['process.prepare'])
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
    })
  })

  describe('launcher', () => {
    let helper: ScriptedHelper
    const spawn = (name = 'svc') => remoteHelperLauncher(helper, 1_000).spawn({ name, argv: ['svc'] })

    beforeEach(() => { helper = scriptedHelper() })

    it('serves only remote-helper connections', () => {
      const resolve = remoteHelperLauncherResolver(1_000)
      expect(resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: helper, close: () => Promise.resolve() })).toBeDefined()
      expect(resolve({
        kind: 'host', isolation: 'same-world', providers: { fs: undefined, subprocess: undefined, sandbox: undefined }, close: () => Promise.resolve(),
      })).toBeUndefined()
    })

    it('reports the exit the helper observed and closes the streams', async () => {
      const process = spawn()
      await settle()
      helper.exits.get('00000000-0000-4000-8000-000000000001')?.({ exitCode: 3, signal: null })
      await expect(process.done).resolves.toEqual({ exitCode: 3, signal: null })
      expect(helper.sockets.every(socket => socket.destroyed)).toBe(true)
    })

    it('waits for exit through the helper and honours cancellation', async () => {
      const process = spawn()
      await settle()
      await expect(process.waitForExit()).resolves.toBe(true)
      const cancelled = new AbortController()
      cancelled.abort()
      await expect(process.waitForExit(cancelled.signal)).resolves.toBe(false)
    })

    it('rethrows a wait failure as ENVIRONMENT_GUI_FAILED unless the caller cancelled', async () => {
      const process = spawn()
      await settle()
      helper.failing.add('process.wait')
      await expect(process.waitForExit()).rejects.toMatchObject({ code: 'ENVIRONMENT_GUI_FAILED' })
      const cancelled = new AbortController()
      const waiting = process.waitForExit(cancelled.signal)
      cancelled.abort()
      await expect(waiting).resolves.toBe(false)
    })

    it('waits for the termination request when one is in flight and surfaces its failure', async () => {
      const process = spawn()
      await settle()
      process.terminate()
      process.terminate()
      await expect(process.waitForExit()).resolves.toBe(true)
      expect(methods(helper).filter(method => method === 'process.terminate')).toHaveLength(1)

      helper.failing.add('process.terminate')
      const stuck = spawn('stuck')
      await settle()
      stuck.terminate()
      await expect(stuck.waitForExit()).rejects.toBeInstanceOf(EnvironmentError)
    })

    it('terminates a process reserved before the caller asked it to stop', async () => {
      helper.holdPrepare = Promise.withResolvers<undefined>()
      const process = spawn()
      await settle()
      process.terminate()
      helper.holdPrepare.resolve(undefined)
      await expect(process.done).rejects.toMatchObject({ code: 'ENVIRONMENT_GUI_FAILED' })
      expect(methods(helper)).toEqual(['process.prepare', 'process.terminate'])
      await expect(process.waitForExit()).resolves.toBe(true)
    })

    it('ends a reserved process when a stream is missing or the start request fails', async () => {
      helper.streams = ['stdout']
      const missing = spawn()
      await expect(missing.done).rejects.toMatchObject({ code: 'ENVIRONMENT_GUI_FAILED' })
      expect(methods(helper)).toEqual(['process.prepare', 'process.terminate'])
      await expect(missing.waitForExit()).resolves.toBe(true)

      helper.streams = ['stdout', 'stderr']
      helper.failing.add('process.start')
      const refused = spawn()
      await expect(refused.done).rejects.toMatchObject({ code: 'ENVIRONMENT_GUI_FAILED' })
      expect(helper.sockets.every(socket => socket.destroyed)).toBe(true)
    })

    it('aborts a request still in flight when terminated before the helper answered', async () => {
      const slow = scriptedHelper()
      const signals: (AbortSignal | undefined)[] = []
      slow.request = <T>(_method: string, _params: unknown, _result: z.ZodType<T>, signal?: AbortSignal): Promise<T> => {
        signals.push(signal)
        return new Promise<T>((_resolve, reject) => { signal?.addEventListener('abort', () => { reject(new Error('aborted')) }) })
      }
      const process = remoteHelperLauncher(slow, 1_000).spawn({ name: 'svc', argv: ['svc'] })
      await settle()
      process.terminate()
      await expect(process.done).rejects.toMatchObject({ code: 'ENVIRONMENT_GUI_FAILED' })
      expect(signals[0]?.aborted).toBe(true)
    })
  })
})
