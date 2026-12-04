/**
 * Real composition: an Agent whose preset mounts the shipped bash and file tools runs them on the helper connection of
 * the environment it is bound to, and on the Host once the binding ends.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Group from '@moonweaveai/cordis-plugin-group'
import type { Agent } from '@moonweaveai/dsh-agent'
import AgentLoop from '@moonweaveai/dsh-agent-loop'
import AgentPresets from '@moonweaveai/dsh-agent-preset-registry'
import { createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { LocalFileSystem } from '@moonweaveai/dsh-fs-local'
import * as FsPolicy from '@moonweaveai/dsh-fs-observation-policy'
import { RemoteHelperService, SSH_PROTOCOL_VERSION, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/dsh-remote-helper'
import { LocalBashExecutor } from '@moonweaveai/dsh-bash-local'
import * as BashEnvPlugin from '@moonweaveai/dsh-shell-env'
import LocalSubprocessRuntime from '@moonweaveai/dsh-subprocess-local'
import SandboxPolicy from '@moonweaveai/dsh-sandbox-policy'
import { SessionId } from '@moonweaveai/dsh-session'
import WorkingDirectory from '@moonweaveai/dsh-working-directory'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { Config, createEnvironmentPlugin, EnvironmentBindings, EnvironmentBindingConfig } from '../src/index.ts'
import { createFakeProvider } from './support.ts'

const IMAGE = `cantilune/env-core@sha256:${'c'.repeat(64)}`

/** Helper connection that answers file requests from memory and refuses everything else, recording every method. */
function recordingHelper(files: Record<string, string>): HelperConnection & { readonly requests: string[] } {
  const requests: string[] = []
  return {
    requests,
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
      executable: '/opt/cantilune/helper', root: '/run/cantilune-helper', workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/cantilune/helper' },
    request: async <T>(method: string, params: unknown, result: { parse(value: unknown): T }): Promise<T> => {
      requests.push(method)
      const path = (params as { path?: string; target?: { targetKey: string } }).path ?? (params as { target?: { targetKey: string } }).target?.targetKey ?? ''
      if (method === 'fs.resolve') return result.parse({ targetKey: path, displayPath: path })
      if (method === 'fs.stat') return result.parse({ version: 'v1', type: 'file', size: files[path]?.length ?? 0 })
      if (method === 'fs.readText') return result.parse(files[path] ?? '')
      throw new Error(`the recording helper does not serve ${method}`)
    },
    connectStream: () => Promise.reject(new Error('the recording helper opens no streams')),
    dispose: () => Promise.resolve(),
  } as HelperConnection & { readonly requests: string[] }
}

describe('environment binding mounts the Agent tools in the environment', () => {
  let ctx: Context
  let workspace: string
  let helpers: Array<ReturnType<typeof recordingHelper>>
  let fake: ReturnType<typeof createFakeProvider>
  let agent: Agent
  let handle: { dispose(): Promise<void> }
  let disposed: boolean
  let closed: number

  const helper = (index = 0): ReturnType<typeof recordingHelper> => helpers[index] as ReturnType<typeof recordingHelper>

  async function call(name: string, args: unknown): Promise<string> {
    const result = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId(`call-${Math.random()}`), name, arguments: args, agent,
    })
    return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  }

  beforeEach(async () => {
    disposed = false
    closed = 0
    workspace = await mkdtemp(join(tmpdir(), 'env-isolation-'))
    await writeFile(join(workspace, 'note.txt'), 'host-file')
    helpers = []
    ctx = new Context()
    ctx.baseUrl = import.meta.url
    await ctx.plugin(Loader)
    ctx.loader.builtins.group = Group
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: '' } })
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(LocalFileSystem, { cwd: workspace })
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: workspace })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: workspace })
    await ctx.plugin(FsPolicy)
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(BashEnvPlugin, {})
    await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000 })
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(AgentPresets, { default: 'standard' })
    await ctx.agentPresets.register({ id: 'standard', plugins: [
      { id: 'tool-fs', name: '@moonweaveai/dsh-tool-fs' },
      { id: 'tool-bash', name: '@moonweaveai/dsh-tool-bash' },
    ] })
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')), hostWorkspacePath: () => workspace }),
      Config({ defaultImage: IMAGE, providers: ['docker'] }))
    fake = createFakeProvider({
      kind: 'docker',
      connect: () => {
        const next = recordingHelper({ '/workspace/note.txt': `environment-file-${helpers.length}` })
        helpers.push(next)
        return Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: next, close: () => { closed++; return Promise.resolve() } })
      },
    })
    ctx.environments.registerProvider(fake.provider)
    await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'none' }))
    const created = await ctx.agents.create({
      sessionId: SessionId('isolation-1'),
      meta: { cwd: workspace },
      setup: async (agentCtx: Context) => { await ctx.agentPresets.mount(agentCtx) },
    })
    agent = created.agent
    handle = created
  })

  afterEach(async () => {
    if (!disposed) await handle.dispose()
    await ctx.fiber.dispose()
    await rm(workspace, { recursive: true, force: true })
  })

  it('reads files on the Host before binding, in the environment while bound, and on the Host after release', async () => {
    expect(await call('read', { file_path: join(workspace, 'note.txt') })).toContain('host-file')
    expect(helpers).toHaveLength(0)

    await ctx.environmentBindings.bind(agent, { mode: 'own' }, { source: 'command' })
    expect(ctx.environmentBindings.current(agent)?.mounted).toBe(true)
    expect(await call('read', { file_path: '/workspace/note.txt' })).toContain('environment-file-0')
    expect(helper().requests).toContain('fs.readText')

    await ctx.environmentBindings.rebind(agent, undefined, { source: 'command' }, 'released')
    const seen = helper().requests.length
    expect(await call('read', { file_path: join(workspace, 'note.txt') })).toContain('host-file')
    expect(helper().requests).toHaveLength(seen)
    expect(ctx.remoteHelper.getConnection(`environment:${agent.id}`)).toBeUndefined()
  })

  it('sends bash to the environment helper while bound and to the Host after release', async () => {
    await ctx.environmentBindings.bind(agent, { mode: 'own' }, { source: 'command' })
    expect(await call('bash', { command: 'echo hi', description: 'say hi' })).toContain('process.prepare')
    expect(helper().requests).toContain('process.prepare')

    await ctx.environmentBindings.rebind(agent, undefined, { source: 'command' }, 'released')
    const seen = helper().requests.length
    expect(await call('bash', { command: 'echo host-hi', description: 'say hi' })).toContain('host-hi')
    expect(helper().requests).toHaveLength(seen)
  })

  it('moves the tools to the new environment on rebind', async () => {
    await ctx.environmentBindings.bind(agent, { mode: 'own' }, { source: 'command' })
    expect(await call('read', { file_path: '/workspace/note.txt' })).toContain('environment-file-0')

    await ctx.environmentBindings.rebind(agent, { mode: 'project', projectId: 'project-a' }, { source: 'command' }, 'rebound')
    expect(helpers).toHaveLength(2)
    const first = helper(0).requests.length
    expect(await call('read', { file_path: '/workspace/note.txt' })).toContain('environment-file-1')
    expect(helper(0).requests).toHaveLength(first)
    expect(helper(1).requests).toContain('fs.readText')
  })

  it('releases the connection and the lease when the Agent is disposed', async () => {
    await ctx.environmentBindings.bind(agent, { mode: 'own' }, { source: 'command' })
    const name = `environment:${agent.id}`
    expect(ctx.remoteHelper.getConnection(name)).toBeDefined()

    disposed = true
    await handle.dispose()
    expect(ctx.remoteHelper.getConnection(name)).toBeUndefined()
    expect(closed).toBe(1)
  })
})
