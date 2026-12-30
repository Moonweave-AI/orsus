/**
 * Real composition: an Agent whose preset mounts the shipped bash and file tools runs them on the helper connection of
 * the environment it is bound to, and on the Host once the binding ends.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Group from '@moonweaveai/cordis-plugin-group'
import type { Agent } from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import AgentPresets from '@moonweaveai/orsus-agent-preset-registry'
import { createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { LocalFileSystem } from '@moonweaveai/orsus-fs-local'
import * as FsPolicy from '@moonweaveai/orsus-fs-observation-policy'
import { RemoteHelperService, SSH_PROTOCOL_VERSION, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'
import { LocalBashExecutor } from '@moonweaveai/orsus-bash-local'
import * as BashEnvPlugin from '@moonweaveai/orsus-shell-env'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import { SessionId } from '@moonweaveai/orsus-session'
import WorkingDirectory from '@moonweaveai/orsus-working-directory'
import TerminalSessionService from '@moonweaveai/orsus-terminal'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { Config, createEnvironmentPlugin, EnvironmentBindings, EnvironmentBindingConfig } from '../src/index.ts'
import { environmentOverlay } from '../src/binding.ts'
import EnvironmentSandboxPolicy from '../src/sandbox-world.ts'
import EnvironmentWorkingDirectory from '../src/directory-world.ts'
import { createFakeHelperConnection, createFakeProvider } from './support.ts'

const note = '/workspace/note.txt'
const IMAGE = `orsus/env-core@sha256:${'c'.repeat(64)}`

/** Helper connection that answers file requests from memory and refuses everything else, recording every method. */
function recordingHelper(
  files: Record<string, string>,
  missing: ReadonlySet<string> = new Set(),
): HelperConnection & { readonly requests: string[] } {
  const requests: string[] = []
  return {
    requests,
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper', root: '/run/orsus-helper', workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
    request: async <T>(method: string, params: unknown, result: { parse(value: unknown): T }): Promise<T> => {
      requests.push(method)
      const path = (params as { path?: string; target?: { targetKey: string } }).path ?? (params as { target?: { targetKey: string } }).target?.targetKey ?? ''
      if (method === 'fs.resolve') return result.parse({ targetKey: path, displayPath: path })
      if (method === 'fs.stat') {
        if (missing.has(path)) return result.parse(null)
        const directory = path === '/workspace' || path.endsWith('/dir')
        return result.parse({ version: 'v1', type: directory ? 'directory' : 'file', size: files[path]?.length ?? 0 })
      }
      if (method === 'fs.readText') return result.parse(files[path] ?? '')
      if (method === 'terminal.environment') return result.parse({ platform: 'posix', defaultShell: '/bin/bash' })
      throw new Error(`the recording helper does not serve ${method}`)
    },
    connectStream: () => Promise.reject(new Error('the recording helper opens no streams')),
    dispose: () => Promise.resolve(),
  }
}

describe('environment binding mounts the Agent tools in the environment', () => {
  let ctx: Context
  let workspace: string
  let helpers: Array<ReturnType<typeof recordingHelper>>
  const missing = new Set<string>()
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
    missing.clear()
    ctx = new Context()
    ctx.baseUrl = import.meta.url
    await ctx.plugin(Loader)
    // Vitest then imports the rows from source; Node's own loader reads built files.
    ctx.loader.internal = undefined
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
      { id: 'tool-fs', name: '@moonweaveai/orsus-tool-fs' },
      { id: 'tool-bash', name: '@moonweaveai/orsus-tool-bash' },
    ] })
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')), hostWorkspacePath: () => workspace }),
      Config({ defaultImage: IMAGE, providers: ['docker'] }))
    fake = createFakeProvider({
      kind: 'docker',
      connect: () => {
        const next = recordingHelper({ '/workspace/note.txt': `environment-file-${helpers.length}` }, missing)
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

  it('resolves the sandbox policy and working directory in environment path semantics while bound', async () => {
    const { session } = agent
    expect(ctx.agentPresets.serviceFor(agent, 'sandboxPolicy')).toBeUndefined()
    expect(ctx.sandboxPolicy.resolve({ session }).workspaceRoot).toBe(workspace)

    await ctx.environmentBindings.bind(agent, { mode: 'own' }, { source: 'command' })
    const policy = ctx.agentPresets.serviceFor(agent, 'sandboxPolicy')
    const directory = ctx.agentPresets.serviceFor(agent, 'workingDirectory')
    expect(policy?.resolve({ session })).toEqual({ mode: ctx.sandboxPolicy.resolve({ session }).mode, workspaceRoot: '/workspace', sessionId: session.id })
    expect(policy?.workspaceRoot).toBe('/workspace')
    expect(policy?.defaultMode).toBe(ctx.sandboxPolicy.defaultMode)
    expect(policy?.overrideOf(session)).toBe(ctx.sandboxPolicy.overrideOf(session))
    expect(policy?.readDenyOf(session)).toBeUndefined()
    expect(policy?.protectionOf(session)).toBeUndefined()
    expect(policy?.fileReadDenyOf(session)).toEqual(ctx.sandboxPolicy.fileReadDenyOf(session))
    expect(policy?.shellProtectionOf({ mode: 'danger-full-access', workspaceRoot: '/workspace' })).toBeUndefined()
    const restriction = policy?.restrictReads(() => undefined)
    expect(restriction).toBeTypeOf('function')
    restriction?.()
    expect(directory?.defaultDirectory).toBe('/workspace')
    expect(directory?.get(session)).toBe('/workspace')
    expect(await directory?.ensure(agent)).toBe('/workspace')

    expect(await directory?.set(agent, '/workspace/dir')).toBe('/workspace/dir')
    expect(await directory?.ensure(agent)).toBe('/workspace/dir')
    expect(await directory?.set(agent, '..')).toBe('/workspace')
    expect(await directory?.set(agent, 'dir')).toBe('/workspace/dir')
    missing.add('/workspace/dir')
    expect(await directory?.ensure(agent)).toBe('/workspace')
    expect(directory?.get(session)).toBe('/workspace')
    missing.add('/workspace/gone/dir')
    await expect(directory?.set(agent, '/workspace/gone/dir')).rejects.toThrow('not a directory in this environment')
    await expect(directory?.set(agent, note)).rejects.toThrow('not a directory in this environment')

    await ctx.environmentBindings.rebind(agent, undefined, { source: 'command' }, 'released')
    expect(ctx.agentPresets.serviceFor(agent, 'sandboxPolicy')).toBeUndefined()
  })

  it('names the environment working directory in the system prompt while bound, never the Host path', async () => {
    const directoryText = async (): Promise<string | undefined> => {
      const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent })
      return assembly.contexts.find(entry => entry.name === 'working-directory:current')?.text
    }
    expect(await directoryText()).toBe(`Current working directory: ${JSON.stringify(workspace)}.`)

    await ctx.environmentBindings.bind(agent, { mode: 'own' }, { source: 'command' })
    expect(await directoryText()).toBe('Current working directory: "/workspace".')
    await ctx.agentPresets.serviceFor(agent, 'workingDirectory')?.set(agent, '/workspace/dir')
    expect(await directoryText()).toBe('Current working directory: "/workspace/dir".')
    expect((await ctx.systemPrompt.assemble()).contexts.find(entry => entry.name === 'working-directory:current')?.text).toBe('')

    await ctx.environmentBindings.rebind(agent, undefined, { source: 'command' }, 'released')
    expect(await directoryText()).toBe(`Current working directory: ${JSON.stringify(workspace)}.`)
  })

  it('keeps every public member of the Host services on the environment services', () => {
    const sandbox: (keyof SandboxPolicy)[] = ['resolve', 'restrictReads', 'readDenyOf', 'protectionOf', 'fileReadDenyOf', 'shellProtectionOf', 'overrideOf', 'defaultMode', 'workspaceRoot']
    const directory: (keyof WorkingDirectory)[] = ['get', 'ensure', 'set', 'defaultDirectory']
    const own = (type: { prototype: object }, extra: string[]): string[] => [...Object.getOwnPropertyNames(type.prototype), ...extra]
    expect(own(EnvironmentSandboxPolicy, ['workspaceRoot'])).toEqual(expect.arrayContaining(sandbox))
    expect(own(EnvironmentWorkingDirectory, ['defaultDirectory'])).toEqual(expect.arrayContaining(directory))
  })

  it('adds terminals and the PTC runtime to the overlay only when the Host has them', () => {
    const base = { workspacePath: '/workspace', terminals: false, ptcLaunch: undefined }
    const plain = environmentOverlay('environment:a', base)
    expect(plain.isolate).toEqual(['fs', 'subprocess', 'sandbox', 'shell', 'sandboxPolicy', 'workingDirectory'])
    expect(plain.rows.map(row => row.id)).toEqual([
      'environment-sandbox-policy', 'environment-fs', 'environment-subprocess', 'environment-sandbox', 'environment-working-directory', 'environment-shell',
    ])
    const full = environmentOverlay('environment:a', { ...base, terminals: true, ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' } })
    expect(full.isolate).toEqual([...plain.isolate, 'terminals', 'ptcRuntime'])
    expect(full.rows.map(row => row.id)).toEqual([...plain.rows.map(row => row.id), 'environment-terminals', 'environment-terminal-bash', 'environment-ptc-runtime'])
    expect(full.rows.at(-1)?.config).toEqual({ launch: { kind: 'embedded', executable: '/opt/orsus/helper' } })
    expect(full.rows[0]?.config).toEqual({ workspacePath: '/workspace' })
  })

  it('mounts terminals and the PTC runtime in the environment when the Host has them', async () => {
    await ctx.plugin(TerminalSessionService)
    // The Host's own PTC runtime needs a sandbox provider; its presence is what the overlay reads.
    class HostPtc extends Service { constructor(host: Context) { super(host, 'ptcRuntime') } }
    await ctx.plugin(HostPtc)
    expect(ctx.get('ptcRuntime')).toBeDefined()
    expect(ctx.agentPresets.serviceFor(agent, 'terminals')).toBeUndefined()
    await ctx.environmentBindings.bind(agent, { mode: 'own' }, { source: 'command' })
    expect(ctx.agentPresets.serviceFor(agent, 'terminals')).toBeDefined()
    expect(ctx.agentPresets.serviceFor(agent, 'ptcRuntime')).toBeDefined()
    expect(ctx.agentPresets.serviceFor(agent, 'ptcRuntime')).not.toBe(ctx.get('ptcRuntime'))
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

    await ctx.environmentBindings.rebind(agent, { mode: 'project' }, { source: 'command', projectId: 'project-a' }, 'command')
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

describe('SSH-located Session end-to-end isolation and resume with default mode host', () => {
  it('binds SSH in the background, preserves remote cd across restart, and never touches Host fs or subprocess even when offline', async () => {
    const hostRoot = await mkdtemp(join(tmpdir(), 'env-ssh-owner-case-'))
    const localCtx = new Context()
    localCtx.baseUrl = import.meta.url
    try {
      await localCtx.plugin(Loader)
      localCtx.loader.internal = undefined
      localCtx.loader.builtins.group = Group
      await mountAgentLoopTestDependencies(localCtx, { systemPrompt: { personaPrefix: '' } })
      await mountMemoryStorageDomain(localCtx, { media: new MemoryStorageMedia() })
      await localCtx.plugin(LocalFileSystem, { cwd: hostRoot })
      await localCtx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: hostRoot })
      await localCtx.plugin(WorkingDirectory, { defaultDirectory: hostRoot })
      await localCtx.plugin(FsPolicy)
      await localCtx.plugin(LocalSubprocessRuntime)
      await localCtx.plugin(BashEnvPlugin, {})
      await localCtx.plugin(LocalBashExecutor, { timeoutMs: 10_000 })
      await localCtx.plugin(RemoteHelperService)
      await localCtx.plugin(AgentLoop, { agents: [] })
      await localCtx.plugin(AgentPresets, { default: 'standard' })
      await localCtx.agentPresets.register({
        id: 'standard',
        plugins: [
          { id: 'tool-fs', name: '@moonweaveai/orsus-tool-fs' },
          { id: 'tool-bash', name: '@moonweaveai/orsus-tool-bash' },
        ],
      })
      await localCtx.plugin(
        createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-10T08:00:00.000Z')), hostWorkspacePath: () => hostRoot }),
        Config({ defaultImage: IMAGE, providers: ['docker'] }),
      )

      let sshOnline = true
      let holdNextConnection = false
      let answerLate: (() => void) | undefined
      const sshProvider = createFakeProvider({
        kind: 'ssh',
        isolation: 'remote',
        connect: () => {
          if (!sshOnline) return Promise.reject(new Error('SSH network unreachable'))
          if (holdNextConnection) {
            holdNextConnection = false
            return new Promise((resolve) => {
              answerLate = () => {
                resolve({
                  kind: 'remote-helper', transport: 'ssh-stdio', connection: createFakeHelperConnection(), close: () => Promise.resolve(),
                })
              }
            })
          }
          const conn = recordingHelper({ '/mnt/data2/webapp/README.md': 'remote-readme' })
          return Promise.resolve({
            kind: 'remote-helper',
            transport: 'ssh-stdio',
            connection: {
              ...conn,
              ready: Promise.resolve({
                protocol: SSH_PROTOCOL_VERSION,
                hash: 'a'.repeat(64),
                kind: 'executable',
                platform: 'linux',
                nodeVersion: 'v22.0.0',
                executable: '/opt/orsus/helper',
                root: '/run/orsus-helper',
                workspace: '/home/ubuntu',
              }),
              request: async (method, params, result) => {
                const targetPath = (params as { path?: string; target?: { targetKey: string } }).path
                  ?? (params as { target?: { targetKey: string } }).target?.targetKey
                  ?? ''
                if (method === 'fs.stat' && (targetPath === '/mnt/data2/webapp' || targetPath === '/mnt/data2/webapp/dir')) {
                  return result.parse({ version: 'v1', type: 'directory', size: 0 })
                }
                return conn.request(method, params, result)
              },
            },
            close: () => Promise.resolve(),
          })
        },
      })
      localCtx.environments.registerProvider(sshProvider.provider)
      // Default mode is 'host' (matching production org-system-profile), yet SSH Sessions must never bind Host.
      await localCtx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'host' }))

      const hostFsResolve = vi.spyOn(localCtx.fs, 'resolve')
      const hostFsStat = vi.spyOn(localCtx.fs, 'stat')
      const hostSubprocessSpawn = vi.spyOn(localCtx.subprocess, 'spawn')

      const sshLocation = { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-1' }
      const remotePath = '/mnt/data2/webapp'
      const firstHandle = await localCtx.agents.create({
        sessionId: SessionId('owner-ssh-case'),
        meta: { cwd: remotePath },
        setup: async (agentCtx, createdAgent) => {
          createdAgent.session.append('working-directory/change', { cwd: remotePath, location: sshLocation })
          await localCtx.agentPresets.mount(agentCtx)
        },
      })

      try {
        const assembly1 = await localCtx.systemPrompt.assemble({ agent: firstHandle.agent, scope: firstHandle.agent })
        const dirText1 = assembly1.contexts.find(entry => entry.name === 'working-directory:current')?.text
        expect(dirText1).toBe(`Current working directory: ${JSON.stringify(remotePath)}.`)
        expect(localCtx.environmentBindings.current(firstHandle.agent)?.data).toMatchObject({
          provider: 'ssh',
          isolation: 'remote',
          workspacePath: remotePath,
        })

        // Remote cd inside directory-world persists `{ cwd, location }` and updates binding.data.workspacePath.
        const scopedDir = localCtx.agentPresets.serviceFor(firstHandle.agent, 'workingDirectory')!
        expect(scopedDir.get(firstHandle.agent.session)).toBe(remotePath)
        await expect(scopedDir.set(firstHandle.agent, 'dir')).resolves.toBe(`${remotePath}/dir`)
        expect(localCtx.environmentBindings.current(firstHandle.agent)?.data.workspacePath).toBe(`${remotePath}/dir`)

        const savedEvents = firstHandle.agent.session.snapshotEvents()
        expect(savedEvents.some(
          event => event.type === 'environment/bound' && event.data.isolation === 'same-world',
        )).toBe(false)

        await firstHandle.dispose()

        // Resume from the saved log with mode 'host': rebinds to SSH at `${remotePath}/dir` with no Host fallback.
        const resumedHandle = await localCtx.agents.create({
          sessionId: SessionId('owner-ssh-case-resumed'),
          seed: savedEvents,
          meta: { cwd: remotePath },
          setup: async (agentCtx) => { await localCtx.agentPresets.mount(agentCtx) },
        })
        try {
          const assembly2 = await localCtx.systemPrompt.assemble({ agent: resumedHandle.agent, scope: resumedHandle.agent })
          expect(assembly2.contexts.find(entry => entry.name === 'working-directory:current')?.text)
            .toBe(`Current working directory: ${JSON.stringify(`${remotePath}/dir`)}.`)
          expect(localCtx.environmentBindings.current(resumedHandle.agent)?.data).toMatchObject({
            provider: 'ssh',
            isolation: 'remote',
            workspacePath: `${remotePath}/dir`,
          })
          expect(resumedHandle.agent.session.snapshotEvents().some(
            event => event.type === 'environment/bound' && event.data.isolation === 'same-world',
          )).toBe(false)
        } finally {
          await resumedHandle.dispose()
        }

        // A server that never answers does not hold up the device chosen after it, and its late answer is let go.
        holdNextConnection = true
        const switched = await localCtx.agents.create({
          sessionId: SessionId('owner-ssh-switched'),
          meta: { cwd: '/srv/silent' },
          setup: async (agentCtx, createdAgent) => {
            createdAgent.session.append('working-directory/change', { cwd: '/srv/silent', location: { kind: 'ssh', profileId: 'silent' } })
            await localCtx.agentPresets.mount(agentCtx)
          },
        })
        try {
          await vi.waitFor(() => { expect(answerLate).toBeDefined() })
          localCtx.workingDirectory.relocate(switched.agent, { location: sshLocation, path: remotePath })
          await localCtx.systemPrompt.assemble({ agent: switched.agent, scope: switched.agent })
          const chosen = { provider: 'ssh', workspacePath: remotePath, owner: { kind: 'ssh-profile', id: 'gpu-1' } }
          expect(localCtx.environmentBindings.current(switched.agent)?.data).toMatchObject(chosen)
          answerLate?.()
          await vi.waitFor(() => {
            expect(localCtx.environments.listLeases().filter(lease => lease.holder.id === switched.agent.id && lease.state === 'active')).toHaveLength(1)
          })
          expect(localCtx.environmentBindings.current(switched.agent)?.data).toMatchObject(chosen)
          expect(switched.agent.session.snapshotEvents().some(event => event.type === 'environment/changed' && event.data.reason === 'failed')).toBe(false)
        } finally {
          await switched.dispose()
        }

        // Offline SSH host: creation resolves immediately; prompt assembly fails with typed error and zero Host I/O.
        sshOnline = false
        const offlineHandle = await localCtx.agents.create({
          sessionId: SessionId('owner-ssh-offline'),
          meta: { cwd: remotePath },
          setup: async (agentCtx, createdAgent) => {
            createdAgent.session.append('working-directory/change', { cwd: remotePath, location: sshLocation })
            await localCtx.agentPresets.mount(agentCtx)
          },
        })
        try {
          await expect(localCtx.systemPrompt.assemble({ agent: offlineHandle.agent, scope: offlineHandle.agent }))
            .rejects.toMatchObject({
              name: 'EnvironmentError',
              deviceLabel: 'SSH gpu-1',
              workspacePath: remotePath,
            })
        } finally {
          await offlineHandle.dispose()
        }

        expect(hostFsResolve).not.toHaveBeenCalled()
        expect(hostFsStat).not.toHaveBeenCalled()
        expect(hostSubprocessSpawn).not.toHaveBeenCalled()
      } finally {
        await firstHandle.dispose().catch(() => undefined)
      }
    } finally {
      await localCtx.fiber.dispose()
      await rm(hostRoot, { recursive: true, force: true })
    }
  })
})
