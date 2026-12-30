/** The environment's sandbox policy and working directory, mounted in an isolated realm beside the Host services. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies, mountMemoryStorageDomain, MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import { LocalFileSystem } from '@moonweaveai/orsus-fs-local'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import { SessionId } from '@moonweaveai/orsus-session'
import WorkingDirectory from '@moonweaveai/orsus-working-directory'
import EnvironmentWorkingDirectory from '../src/directory-world.ts'
import EnvironmentSandboxPolicy from '../src/sandbox-world.ts'

describe('environment world services', () => {
  let ctx: Context
  let world: Context
  let host: string
  let environment: string
  let agent: Agent
  let handle: { dispose(): Promise<void> }

  beforeEach(async () => {
    host = await mkdtemp(join(tmpdir(), 'env-world-host-'))
    environment = await mkdtemp(join(tmpdir(), 'env-world-env-'))
    await mkdir(join(environment, 'dir'))
    await writeFile(join(environment, 'file.txt'), 'x')
    ctx = new Context()
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: '' } })
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(LocalFileSystem, { cwd: host })
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: host })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: host })
    await ctx.plugin(AgentLoop, { agents: [] })
    world = ctx.isolate('fs').isolate('sandboxPolicy').isolate('workingDirectory')
    await world.plugin(LocalFileSystem, { cwd: environment })
    await world.plugin(EnvironmentSandboxPolicy, { workspacePath: environment })
    await world.plugin(EnvironmentWorkingDirectory, { workspacePath: environment })
    const created = await ctx.agents.create({ sessionId: SessionId('world-1'), meta: { cwd: host } })
    agent = created.agent
    handle = created
  })

  afterEach(async () => {
    await handle.dispose()
    await ctx.fiber.dispose()
    await rm(host, { recursive: true, force: true })
    await rm(environment, { recursive: true, force: true })
  })

  it('resolves the sandbox policy with the environment workspace and no Host read denial', () => {
    const { session } = agent
    expect(ctx.sandboxPolicy.resolve({ session }).workspaceRoot).toBe(host)
    expect(world.sandboxPolicy.resolve({ session })).toEqual({ mode: 'workspace-write', workspaceRoot: environment, sessionId: session.id })
    expect(world.sandboxPolicy.resolve()).toEqual({ mode: 'workspace-write', workspaceRoot: environment })
    expect(world.sandboxPolicy.resolve({ mode: 'read-only' }).mode).toBe('read-only')
    expect(world.sandboxPolicy.defaultMode).toBe('workspace-write')
    expect(world.sandboxPolicy.workspaceRoot).toBe(environment)
    expect(world.sandboxPolicy.overrideOf(session)).toBeUndefined()
    expect(world.sandboxPolicy.readDenyOf(session)).toBeUndefined()
    expect(world.sandboxPolicy.protectionOf(session)).toBeUndefined()
    expect(world.sandboxPolicy.fileReadDenyOf(session)).toEqual(ctx.sandboxPolicy.fileReadDenyOf(session))
    expect(world.sandboxPolicy.shellProtectionOf({ mode: 'workspace-write', workspaceRoot: environment })).toBeUndefined()
  })

  it('names the device and folder when a chosen starting folder does not exist there', async () => {
    const chosen = ctx.isolate('workingDirectory').isolate('fs')
    await chosen.plugin(LocalFileSystem, { cwd: environment })
    await chosen.plugin(EnvironmentWorkingDirectory, {
      workspacePath: join(environment, 'gone'), location: { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-1' },
    })
    await expect(chosen.workingDirectory.ensure(agent))
      .rejects.toThrow(`The folder ${join(environment, 'gone')} does not exist on gpu-1. Choose another folder to continue.`)
    await mkdir(join(environment, 'gone'))
    await expect(chosen.workingDirectory.ensure(agent)).resolves.toBe(join(environment, 'gone'))
  })

  it('forwards read restrictions to the Host policy and drops their Host paths from environment policies', () => {
    const { session } = agent
    const release = world.sandboxPolicy.restrictReads(() => ({ roots: [join(host, 'secret')], files: [], allow: [] }))
    expect(ctx.sandboxPolicy.resolve({ session }).readDeny).toBeDefined()
    expect(world.sandboxPolicy.resolve({ session }).readDeny).toBeUndefined()
    release()
    expect(ctx.sandboxPolicy.resolve({ session }).readDeny).toBeUndefined()
  })

  it('starts in the environment workspace, follows validated changes, and falls back when the directory is gone', async () => {
    const { session } = agent
    expect(ctx.workingDirectory.get(session)).toBe(host)
    const directory = world.workingDirectory
    expect(directory.defaultDirectory).toBe(environment)
    expect(directory.get(session)).toBe(environment)
    expect(await directory.ensure(agent, new AbortController().signal)).toBe(environment)

    expect(await directory.set(agent, 'dir', new AbortController().signal)).toBe(join(environment, 'dir'))
    expect(directory.get(session)).toBe(join(environment, 'dir'))
    expect(await directory.ensure(agent)).toBe(join(environment, 'dir'))
    expect(await directory.set(agent, '..')).toBe(environment)
    expect(ctx.workingDirectory.get(session)).toBe(host)

    await directory.set(agent, join(environment, 'dir'))
    await rm(join(environment, 'dir'), { recursive: true })
    expect(await directory.ensure(agent)).toBe(environment)
    expect(directory.get(session)).toBe(environment)
  })

  it('refuses a change to a file or a missing path', async () => {
    const directory = world.workingDirectory
    await expect(directory.set(agent, 'file.txt')).rejects.toThrow('not a directory in this environment')
    await expect(directory.set(agent, 'missing')).rejects.toThrow('not a directory in this environment')
    expect(directory.get(agent.session)).toBe(environment)
  })
})
