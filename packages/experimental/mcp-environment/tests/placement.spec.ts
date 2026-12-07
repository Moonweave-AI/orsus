/** The placement provider over real environment bindings with fake providers and a fake helper. */
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { Session, SessionId } from '@moonweaveai/cantilune-session'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { SSH_PROTOCOL_VERSION, RemoteHelperService, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import {
  Config, createEnvironmentPlugin, EnvironmentBindings, EnvironmentBindingConfig, type EnvironmentProvider,
} from '@moonweaveai/cantilune-experimental-environment'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type { z } from 'zod'
import McpEnvironmentPlacement, { McpPlacementError } from '../src/index.ts'
import { provideBindingServices } from '../../environment/tests/support.ts'

const IMAGE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
const PROCESS_ID = 'a7b17d9c-5ebf-40d8-9e82-3d1ddae8517b'

interface Helper extends HelperConnection {
  readonly calls: string[]
}

/** A helper that accepts one process and keeps it running until it is terminated. */
function fakeHelper(options: { failAfterReads?: number } = {}): Helper {
  const calls: string[] = []
  const finished = Promise.withResolvers<{ outcome: { exitCode: number; signal: null }; spills: object; collected: object }>()
  void finished.promise.catch(() => {})
  const hello: Helper['ready'] = Promise.resolve({
    protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
    executable: '/opt/cantilune/helper', root: '/run/cantilune-helper', workspace: '/workspace',
  })
  let reads = 0
  return {
    calls,
    get ready() { return options.failAfterReads !== undefined && reads++ >= options.failAfterReads ? Promise.reject(new Error('helper refused')) : hello },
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
    connectStream: () => Promise.resolve(new PassThrough() as never),
    dispose: () => Promise.resolve(),
  }
}

/** Builds a test double that implements only the members a test reads. */
function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

function agentOf(id: string): Agent {
  const session = fakeOf<Session>({ id, header: { id, cwd: '/work/project-a', isSeeded: false }, append: () => {}, snapshotEvents: () => [] })
  return fakeOf<Agent>({ id, session, status: 'idle' })
}

describe('McpEnvironmentPlacement', () => {
  let ctx: Context
  let helper: Helper
  const agents = new Map<string, Agent>()

  async function mount(options: { hostSubprocess?: boolean; helper?: Helper } = {}): Promise<void> {
    helper = options.helper ?? fakeHelper()
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-03T08:00:00.000Z')), hostWorkspacePath: () => '/work' }), Config({ defaultImage: IMAGE, providers: ['docker'] }))
    const docker: EnvironmentProvider = {
      kind: 'docker', isolation: 'container',
      probe: () => Promise.resolve({ available: true, isolation: 'container', runtime: 'docker 1' }),
      create: (_spec, id) => Promise.resolve({ instanceId: `docker:${id}`, workspacePath: '/workspace' }),
      start: () => Promise.resolve(), stop: () => Promise.resolve(), remove: () => Promise.resolve(),
      connect: () => Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: helper, close: () => Promise.resolve() }),
      stats: () => Promise.resolve({ memoryMiB: 1, cpuSeconds: 0, diskMiB: 0, gpuSeconds: 0, running: true }),
    }
    ctx.environments.registerProvider(docker)
    if (options.hostSubprocess === true) ctx.provide('subprocess', fakeOf<SubprocessRuntime>({ spawn: () => { throw new Error('host runtime') } }))
    ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as Context['agents'])
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({ getContextOrder: () => 126, context: () => () => {} }))
    ctx.provide('commands', fakeOf<Context['commands']>({ register: () => () => {} }))
    provideBindingServices(ctx, { remoteHelper: false })
    await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'none' }))
    await ctx.plugin(McpEnvironmentPlacement)
  }

  async function bound(id: string, mode: 'own' | 'host'): Promise<Agent> {
    const agent = agentOf(id)
    agents.set(id, agent)
    await ctx.environmentBindings.bind(agent, { mode }, { source: 'command' })
    return agent
  }

  beforeEach(async () => {
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    agents.clear()
  })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('starts processes through the environment helper and releases everything on close', async () => {
    await mount()
    const agent = await bound('s1', 'own')
    const target = await ctx.mcpPlacement.open({ owner: agent, serverName: 'files', signal: new AbortController().signal })
    expect(target.world).toBe('environment')
    expect(target.workspace).toBe('/workspace')
    expect(ctx.remoteHelper.listConnections()).toHaveLength(2)
    const process = target.subprocess.spawn({
      argv: ['server'], cwd: '/workspace', graceMs: 20, env: {}, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    await expect.poll(() => helper.calls).toContain('process.start')
    const leaseCount = ctx.environments.activeLeaseCount(ctx.environments.list()[0]!.id)
    expect(leaseCount).toBe(2)
    await target.close()
    await target.close()
    expect(helper.calls).toContain('process.terminate')
    await process.done
    expect(ctx.remoteHelper.listConnections()).toEqual([`environment:${agent.id}`])
    expect(ctx.environments.activeLeaseCount(ctx.environments.list()[0]!.id)).toBe(1)
  })

  it('serves a Host-bound Agent with the Host subprocess runtime', async () => {
    await mount({ hostSubprocess: true })
    const agent = await bound('s1', 'host')
    const target = await ctx.mcpPlacement.open({ owner: agent, serverName: 'files', signal: new AbortController().signal })
    expect(target.world).toBe('host')
    expect(target.workspace).toBe('/work/project-a')
    expect(ctx.remoteHelper.listConnections()).toEqual([])
    await target.close()
  })

  it('refuses a Host environment that has no subprocess runtime and releases its lease', async () => {
    await mount()
    const agent = await bound('s1', 'host')
    await expect(ctx.mcpPlacement.open({ owner: agent, serverName: 'files', signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'MCP_PLACEMENT_UNSUPPORTED' })
    expect(ctx.environments.activeLeaseCount(ctx.environments.list()[0]!.id)).toBe(1)
  })

  it('refuses owners that are not bound Agents', async () => {
    await mount()
    const signal = new AbortController().signal
    const unbound = agentOf('s2')
    agents.set('s2', unbound)
    const cases: Array<[object, string]> = [
      [{}, 'MCP_PLACEMENT_OWNER'],
      [{ id: 7 }, 'MCP_PLACEMENT_OWNER'],
      [{ id: 'ghost' }, 'MCP_PLACEMENT_OWNER'],
      [{ id: 's2' }, 'MCP_PLACEMENT_OWNER'],
      [unbound, 'MCP_PLACEMENT_NOT_BOUND'],
    ]
    for (const [owner, code] of cases) {
      const failure = await ctx.mcpPlacement.open({ owner, serverName: 'files', signal }).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(McpPlacementError)
      expect(failure).toMatchObject({ code })
      expect((failure as Error).message).not.toContain('/work')
    }
  })

  it('releases the lease and the connection name when the runtime cannot start', async () => {
    await mount({ helper: fakeHelper({ failAfterReads: 1 }) })
    const agent = await bound('s1', 'own')
    await expect(ctx.mcpPlacement.open({ owner: agent, serverName: 'files', signal: new AbortController().signal })).rejects.toThrow('helper refused')
    expect(ctx.remoteHelper.listConnections()).toEqual([`environment:${agent.id}`])
    expect(ctx.environments.activeLeaseCount(ctx.environments.list()[0]!.id)).toBe(1)
  })

  it('ends targets when the binding changes, the Agent is disposed, or the plugin unloads', async () => {
    await mount()
    const signal = new AbortController().signal
    const first = await bound('s1', 'own')
    const changed = await ctx.mcpPlacement.open({ owner: first, serverName: 'a', signal })
    const sibling = await ctx.mcpPlacement.open({ owner: first, serverName: 'z', signal })
    ctx.emit('environment/changed', 'nobody' as SessionId, { reason: 'command', previous: ctx.environmentBindings.current(first)!.data })
    ctx.emit('environment/changed', first.id, { reason: 'command', previous: ctx.environmentBindings.current(first)!.data })
    await changed.closed
    await sibling.closed
    await sibling.close()
    await changed.close()
    const disposed = await ctx.mcpPlacement.open({ owner: first, serverName: 'b', signal })
    ctx.emit('agent/disposed', { agent: first })
    await disposed.closed
    await disposed.close()
    const second = agentOf('s3')
    agents.set('s3', second)
    await ctx.environmentBindings.bind(second, { mode: 'own' }, { source: 'command', owner: { kind: 'session', id: 's3' } })
    const open = await ctx.mcpPlacement.open({ owner: second, serverName: 'c', signal })
    let ended = false
    void open.closed.then(() => { ended = true })
    await ctx.fiber.dispose()
    await expect.poll(() => ended).toBe(true)
  })
})
