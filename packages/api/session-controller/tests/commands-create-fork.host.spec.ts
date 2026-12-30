import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import AgentRegistry from '@moonweaveai/orsus-agent'
import type { Agent, AgentHandle, CreateAgentOptions } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import { RemoteError, type PeerId, type PeerScope } from '@moonweaveai/orsus-typert-protocol'
import TypertRegistry from '@moonweaveai/orsus-typert-registry'
import type { Workspace, WorkspaceId } from '@moonweaveai/orsus-workspace'
import { describe, expect, it, vi } from 'vitest'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
  type ApiSessionCreated,
  type ApiSessionCreateRequest,
} from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'
import { installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'

async function expectFailure(operation: Promise<unknown>, code: string): Promise<void> {
  await expect(operation).rejects.toMatchObject({ code })
}

/** The Agent controller with a fixed Agent composition, and optionally a fixed creation outcome. */
function controllerAgents(
  ctx: Context,
  fixed: {
    readonly composeAgent?: ApiSessionAgentController['composeAgent']
    readonly createSession?: ApiSessionAgentController['createSession']
  } = {},
): ApiSessionAgentController {
  const agents = new ApiSessionAgentController(ctx)
  vi.spyOn(agents, 'composeAgent').mockImplementation(fixed.composeAgent ?? (() => Promise.resolve({ setup: () => {} })))
  if (fixed.createSession !== undefined) vi.spyOn(agents, 'createSession').mockImplementation(fixed.createSession)
  return agents
}

/** A creation outcome that publishes `sessionId` in `cwd` as a stand-in Agent. */
function publishedSession(ctx: Context, sessionId: SessionId) {
  return (request: ApiSessionCreateRequest): Promise<ApiSessionCreated> => {
    const session = ctx.sessions.create(sessionId, { meta: { cwd: request.cwd } })
    return Promise.resolve({ agent: { id: session.id, session, status: 'idle', ctx } as Agent, agentPreset: undefined })
  }
}

function installFakeAgentCreate(ctx: Context): void {
  vi.spyOn(ctx.agents, 'create').mockImplementation(async (options: CreateAgentOptions) => {
    const session = ctx.sessions.create(options.sessionId, {
      ...(options.meta === undefined ? {} : { meta: options.meta }),
      ...(options.seed === undefined ? {} : { seed: options.seed }),
      ...(options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount }),
    })
    const agent = { id: session.id, session, status: 'idle', ctx } as Agent
    await options.setup?.(ctx, agent)
    await ctx.agents.register(agent)
    return { agent, dispose: () => Promise.resolve() }
  })
}

async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  installSessionReadTestServices(ctx)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  return ctx
}

describe('Session creation failures', () => {
  it('creates in the default cwd without a named identity when no explicit target is supplied', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [], archivedSessionIds: [] } as never)
    const createSession = vi.fn(publishedSession(ctx, SessionId('session-minted')))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default-workspace')

    const created = await controller.create({})

    expect(created).toEqual({ sessionId: 'session-minted' })
    expect(createSession).toHaveBeenCalledOnce()
    const request = createSession.mock.calls[0]?.[0]
    expect(request?.cwd).toBe('/default-workspace')
    expect(Object.keys(request ?? {}).sort()).toEqual(['cwd', 'reusable'])
    await ctx.fiber.dispose()
  })

  it('creates an SSH workspace session without awaiting remote connect, logs working-directory/change at birth, and makes no local directory', async () => {
    const ctx = await baseContext()
    installFakeAgentCreate(ctx)
    const tempParent = await mkdtemp(join(tmpdir(), 'orsus-ssh-no-local-'))
    const remotePath = `${tempParent.replace(/\\/gu, '/')}/remote-only/webapp`
    try {
      const attached: SessionId[] = []
      const sshLocation = { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-1' }
      const workspace = {
        id: 'ws-ssh' as WorkspaceId,
        path: remotePath,
        location: sshLocation,
        sessionIds: attached,
        attachSession: vi.fn(async (sessionId: SessionId) => {
          const header = ctx.sessions.get(sessionId)?.header
          if (header?.cwd !== remotePath) {
            throw new Error(`cwd mismatch: expected ${remotePath}, got ${String(header?.cwd)}`)
          }
          attached.push(sessionId)
        }),
      }
      const hangingBind = vi.fn(() => new Promise<never>(() => {}))
      ctx.provide('workspaceRegistry', {
        get: (id: WorkspaceId) => id === workspace.id ? workspace : undefined,
        list: () => [workspace],
        archivedSessionIds: [],
      } as never)
      ctx.provide('environmentBindings' as never, { bindSsh: hangingBind } as never)
      const agents = controllerAgents(ctx)
      const createSessionSpy = vi.spyOn(agents, 'createSession')
      const controller = new SessionCommandController(ctx, agents, '/default-workspace')

      const created = await controller.create({ workspaceId: workspace.id })

      expect(createSessionSpy).toHaveBeenCalledOnce()
      expect(createSessionSpy.mock.calls[0]?.[0]?.location).toEqual(sshLocation)
      const session = ctx.sessions.get(created.sessionId)
      expect(session?.header.cwd).toBe(remotePath)
      expect(session?.snapshotEvents()).toContainEqual(expect.objectContaining({
        type: 'working-directory/change',
        data: { cwd: remotePath, location: sshLocation },
      }))
      expect(hangingBind).not.toHaveBeenCalled()
      await expect(stat(join(tempParent, 'remote-only'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(workspace.attachSession).toHaveBeenCalledWith(created.sessionId)
      expect(attached).toEqual([created.sessionId])
    } finally {
      await ctx.fiber.dispose()
      await rm(tempParent, { recursive: true, force: true })
    }
  })

  it('rejects reusing a named Session when cwd matches but execution location differs, and relocates via changeFolder', async () => {
    const ctx = await baseContext()
    installFakeAgentCreate(ctx)
    const hostDir = await mkdtemp(join(tmpdir(), 'orsus-claim-loc-'))
    try {
      const agents = controllerAgents(ctx)
      const hostCreated = await agents.createSession({
        sessionId: SessionId('same-path-conflict'),
        cwd: '/workspace/shared',
        location: { kind: 'ssh', profileId: 'server-a' },
        reusable: () => true,
      })
      expect(hostCreated.agent.id).toBe('same-path-conflict')
      await expect(agents.createSession({
        sessionId: SessionId('same-path-conflict'),
        cwd: '/workspace/shared',
        location: { kind: 'ssh', profileId: 'server-b' },
        reusable: () => true,
      })).rejects.toBeInstanceOf(ApiSessionCwdConflict)

      const relocate = vi.fn((agent: Agent, target: { location: unknown; path: string }) => {
        agent.session.append('working-directory/change', { cwd: target.path, location: target.location as never })
        return target
      })
      const set = vi.fn(async (_agent: Agent, folder: string) => folder)
      const allowWritableFolder = vi.fn(async (_session: unknown, folder: string) => folder)
      ctx.provide('workingDirectory' as never, {
        get: () => '/workspace/shared',
        location: () => ({ kind: 'ssh', profileId: 'server-a' }),
        relocate,
        hostFolder: (folder: string) => Promise.resolve(folder),
        set,
      } as never)
      ctx.provide('sandboxPolicy' as never, { allowWritableFolder } as never)
      ctx.provide('fs' as never, {
        resolve: async (p: string) => ({ path: p }),
        stat: async () => ({ type: 'directory' }),
        processPath: (t: { path: string }) => t.path,
      } as never)
      ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [], archivedSessionIds: [] } as never)

      const controller = new SessionCommandController(ctx, agents, hostDir)
      await controller.changeFolder(
        SessionId('same-path-conflict'),
        { folder: '/mnt/data2/new-remote', location: { kind: 'ssh', profileId: 'server-b' } },
        new AbortController().signal,
      )
      expect(relocate).toHaveBeenCalledWith(
        hostCreated.agent,
        { location: { kind: 'ssh', profileId: 'server-b' }, path: '/mnt/data2/new-remote' },
      )
      expect(allowWritableFolder).not.toHaveBeenCalled()

      await controller.changeFolder(
        SessionId('same-path-conflict'),
        { folder: hostDir, location: { kind: 'host' } },
        new AbortController().signal,
      )
      expect(relocate).toHaveBeenLastCalledWith(
        hostCreated.agent,
        { location: { kind: 'host' }, path: hostDir },
      )
      expect(allowWritableFolder).toHaveBeenCalledWith(hostCreated.agent.session, hostDir)
    } finally {
      await ctx.fiber.dispose()
      await rm(hostDir, { recursive: true, force: true })
    }
  })

  it('never recreates a missing mounted directory or publishes an Agent after writer access is withdrawn', async () => {
    const ctx = await baseContext()
    const path = await mkdtemp(join(tmpdir(), 'orsus-session-project-'))
    try {
      const agents = controllerAgents(ctx)
      const create = vi.spyOn(ctx.agents, 'create')
      const verifyProject = vi.fn(() => { throw new RemoteError('session/project-forbidden', 'Access withdrawn.', {}) })
      const missing = join(path, 'missing')
      const request = { verifyProject, reusable: () => false }
      await expectFailure(agents.createSession({ ...request, cwd: missing }), 'session/project-forbidden')
      await expect(stat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(verifyProject).not.toHaveBeenCalled()
      await expectFailure(agents.createSession({ ...request, cwd: path }), 'session/project-forbidden')
      expect(verifyProject).toHaveBeenCalledOnce()
      expect(create).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
      await rm(path, { recursive: true, force: true })
    }
  })

  it('requires a fresh authorized project and binds its Session before attaching the Workspace', async () => {
    const ctx = await baseContext()
    const workspace = { id: 'ws' as WorkspaceId, path: '/project', attachSession: vi.fn() }
    ctx.provide('workspaceRegistry', { get: () => workspace } as never)
    const createSession = vi.fn(publishedSession(ctx, SessionId('project-session')))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default')
    const mountedProject = { spaceId: 's1', mountId: 'm1' }
    const request = { workspaceId: workspace.id, mountedProject }
    await expectFailure(controller.create(request), 'session/project-forbidden')
    const bind = vi.fn()
    const verify = vi.fn()
    const authorize = vi.fn(() => ({ bind, verify }))
    const peer: PeerScope = {
      id: 'human' as PeerId, ctx, principal: { kind: 'owner' }, interactions: 'answer',
      signal: new AbortController().signal, dispose: async () => {},
    }
    ctx.provide('mountedProjectSessions' as never, { authorize } as never)
    await expectFailure(controller.create({ ...request, sessionId: SessionId('reuse') }, peer), 'session/project-forbidden')
    await expectFailure(controller.create({ cwd: '/other', mountedProject }, peer), 'session/project-forbidden')
    authorize.mockImplementationOnce(() => { throw new Error('revoked') })
    await expectFailure(controller.create(request, peer), 'session/project-forbidden')
    expect(createSession).not.toHaveBeenCalled()
    await expect(controller.create(request, peer)).resolves.toEqual({ sessionId: 'project-session' })
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ peer }), mountedProject, workspace)
    expect(bind).toHaveBeenCalledWith('project-session')
    expect(verify).toHaveBeenCalled()
    expect(workspace.attachSession).toHaveBeenCalledWith('project-session')
    await ctx.fiber.dispose()
  })

  it('refuses a project whose Workspace path changes while the Session is being bound', async () => {
    const ctx = await baseContext()
    const workspace = { id: 'ws' as WorkspaceId, path: '/project', attachSession: vi.fn() }
    ctx.provide('workspaceRegistry', { get: () => workspace } as never)
    const createSession = publishedSession(ctx, SessionId('project-changed'))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default')
    const peer: PeerScope = {
      id: 'human' as PeerId, ctx, principal: { kind: 'owner' }, interactions: 'answer',
      signal: new AbortController().signal, dispose: async () => {},
    }
    ctx.provide('mountedProjectSessions' as never, {
      authorize: () => ({ verify: () => {}, bind: () => { workspace.path = '/changed'; return Promise.resolve() } }),
    } as never)
    const request = { workspaceId: workspace.id, mountedProject: { spaceId: 's1', mountId: 'm1' } }
    await expectFailure(controller.create(request, peer), 'session/project-forbidden')
    expect(workspace.attachSession).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('maps missing Workspaces and attachment failures', async () => {
    const missing = await baseContext()
    missing.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    const missingController = new SessionCommandController(
      missing,
      controllerAgents(missing),
      '/default',
    )
    await expectFailure(missingController.create({
      workspaceId: 'missing' as WorkspaceId,
    }), 'workspace/not-found')
    await missing.fiber.dispose()

    const failed = await baseContext()
    const workspace = {
      id: 'workspace-1' as WorkspaceId,
      path: '/workspace',
      attachSession: () => Promise.reject(new Error('read-only workspace')),
    } as unknown as Workspace
    failed.provide('workspaceRegistry', {
      get: () => workspace,
      list: () => [workspace],
    } as never)
    const failedController = new SessionCommandController(
      failed,
      controllerAgents(failed, { createSession: publishedSession(failed, SessionId('workspace-session')) }),
      '/default',
    )
    await expectFailure(failedController.create({
      sessionId: SessionId('workspace-session'),
      workspaceId: workspace.id,
    }), 'session/workspace-attach-failed')
    await failed.fiber.dispose()
  })

  it.each([
    {
      error: new RemoteError(
        'agent-preset/invalid',
        'agent-presets: preset "broken" failed to mount: invalid composition',
        { agentPreset: 'broken', reason: 'invalid composition' },
      ),
      code: 'agent-preset/invalid',
    },
    {
      error: new ApiSessionCwdConflict(SessionId('cwd-less'), '/requested', undefined),
      code: 'session/conflict',
    },
    {
      error: new ApiSessionCwdConflict(SessionId('wrong-cwd'), '/requested', '/stored'),
      code: 'session/conflict',
    },
    {
      error: new Error('factory unavailable'),
      code: 'gateway/internal',
    },
  ])('maps $code creation failures', async ({ error, code }) => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    const controller = new SessionCommandController(
      ctx,
      controllerAgents(ctx, { createSession: () => Promise.reject(error) }),
      '/default',
    )

    await expectFailure(controller.create({
      sessionId: SessionId('failed-create'), cwd: '/requested',
    }), code)
    await ctx.fiber.dispose()
  })

  it('rejects contradictory create targets', async () => {
    const ctx = await baseContext()
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.create({
      workspaceId: 'workspace-1' as WorkspaceId,
      cwd: '/workspace',
    }), 'gateway/bad-request')
    await ctx.fiber.dispose()
  })

  it('records the Space and starter via spaceRoot.noteSessionStarter on ordinary session.create', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [], archivedSessionIds: [] } as never)
    const noted: { spaceId: string; sessionId: string; principalId: string }[] = []
    const starters = new Map<string, string>()
    ctx.provide('spaceRegistry' as never, {
      getSpace: (id: string) => ({ id, archived: false, deleted: false, lifecycle: 'active' }),
      listSpaces: () => [
        { id: 's-peer', createdAt: '2026-01-01', archived: false, deleted: false, lifecycle: 'active' },
        { id: 's-cwd', createdAt: '2026-01-02', archived: false, deleted: false, lifecycle: 'active' },
      ],
      listMembers: () => [{ principalId: 'acct-alice', role: 'owner', status: 'active' }],
      getAccountScope: () => ({ mode: 'account' as const, principalId: 'acct-alice' }),
    } as never)
    ctx.provide('spaceRoot' as never, {
      locatePath: (absPath: string) => absPath === '/spaces/cwd-space' ? { spaceId: 's-cwd' } : undefined,
      starterOfSession: (id: string) => starters.get(id),
      noteSessionStarter: async (spaceId: string, sessionId: string, principalId: string) => {
        starters.set(sessionId, principalId)
        noted.push({ spaceId, sessionId, principalId })
      },
    } as never)
    ctx.provide('verifiedSpaceMember' as never, ((peer: { member?: { spaceId: string; principalId: string } }) => peer.member) as never)

    let seq = 0
    const createSession = vi.fn((req: ApiSessionCreateRequest) =>
      publishedSession(ctx, SessionId(`session-ordinary-${++seq}`))(req))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, { createSession }), '/default')
    const peer: PeerScope = Object.assign({
      id: 'peer-1' as PeerId,
      ctx,
      principal: { kind: 'owner' as const },
      interactions: 'answer' as const,
      signal: new AbortController().signal,
      dispose: async () => {},
    }, { member: { spaceId: 's-peer', principalId: 'acct-alice' } })

    // 1. Ordinary session without located cwd resolves the peer's active Space.
    const first = await controller.create({}, peer)
    expect(noted[0]).toEqual({ spaceId: 's-peer', sessionId: first.sessionId, principalId: 'acct-alice' })

    // 2. Session whose cwd maps to a Space via spaceRoot.locatePath prefers that Space.
    const second = await controller.create({ cwd: '/spaces/cwd-space' }, peer)
    expect(noted[1]).toEqual({ spaceId: 's-cwd', sessionId: second.sessionId, principalId: 'acct-alice' })

    await ctx.fiber.dispose()
  })

})

function completedSession(
  ctx: Context,
  id: string,
  cwd?: string,
  lineage: { parentSession?: SessionId; origin?: 'subagent' } = {},
) {
  const session = ctx.sessions.create(SessionId(id), {
    meta: { ...(cwd === undefined ? {} : { cwd }), ...lineage },
  })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'work' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return session
}

function resolvedHandle(ctx: Context, sessionId: SessionId): AgentHandle {
  return {
    agent: { id: sessionId, status: 'idle', ctx } as Agent,
    dispose: () => Promise.resolve(),
  }
}

describe('Session fork failures', () => {
  it('maps missing cold sources with and without persistence', async () => {
    const withoutPersistence = await baseContext()
    withoutPersistence.provide('workspaceRegistry', { list: () => [] } as never)
    const unavailableController = new SessionCommandController(
      withoutPersistence, controllerAgents(withoutPersistence), '/default',
    )
    await expectFailure(unavailableController.fork({
      sessionId: SessionId('missing'),
    }), 'session/not-found')
    await withoutPersistence.fiber.dispose()

    const missing = await baseContext()
    missing.provide('workspaceRegistry', { list: () => [] } as never)
    missing.provide('sessionPersistence', testSessionPersistence(missing, {
      list: () => Promise.resolve([]),
      inspect: vi.fn(),
    }) as never)
    const missingController = new SessionCommandController(missing, controllerAgents(missing), '/default')
    await expectFailure(missingController.fork({
      sessionId: SessionId('missing'),
    }), 'session/not-found')
    await missing.fiber.dispose()
  })

  it('maps an observation failure to an internal fork error', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValue(new Error('storage offline'))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.fork({ sessionId: SessionId('unreadable') }), 'gateway/internal')
    await ctx.fiber.dispose()
  })

  it('rejects a Session with no completed turn', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = ctx.sessions.create(SessionId('empty-source'))
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.fork({ sessionId: source.id }), 'session/fork-unavailable')
    await expect(controller.fork({ sessionId: source.id, atSeq: 0 })).rejects.toMatchObject({
      code: 'session/fork-unavailable',
      message: 'event 0 does not exist in session "empty-source" (last seq: none)',
    })
    await ctx.fiber.dispose()
  })

  it('maps lineage lookup and Agent creation failures', async () => {
    const lineage = await baseContext()
    lineage.provide('workspaceRegistry', { list: () => [], locationOfSession: () => undefined } as never)
    vi.spyOn(lineage.sessionQuery, 'traceSession')
      .mockRejectedValue(new Error('lineage unavailable'))
    const child = completedSession(lineage, 'subagent-source', '/workspace', {
      parentSession: SessionId('parent'),
      origin: 'subagent',
    })
    const lineageController = new SessionCommandController(lineage, controllerAgents(lineage), '/default')
    await expectFailure(lineageController.fork({ sessionId: child.id }), 'gateway/internal')
    await lineage.fiber.dispose()

    const creation = await baseContext()
    creation.provide('workspaceRegistry', { list: () => [], locationOfSession: () => undefined } as never)
    const source = completedSession(creation, 'creation-source', '/workspace')
    vi.spyOn(creation.agents, 'create').mockRejectedValue(new Error('factory failed'))
    const creationController = new SessionCommandController(creation, controllerAgents(creation), '/default')
    await expectFailure(creationController.fork({ sessionId: source.id }), 'gateway/internal')
    await creation.fiber.dispose()
  })

  it('omits absent cwd and preset metadata before reporting Workspace attachment failure', async () => {
    const ctx = await baseContext()
    const source = completedSession(ctx, 'workspace-source')
    const workspace = {
      id: 'workspace-1' as WorkspaceId,
      sessionIds: [source.id],
      attachSession: () => Promise.reject(new Error('workspace write failed')),
    } as unknown as Workspace
    ctx.provide('workspaceRegistry', { list: () => [workspace], locationOfSession: () => undefined } as never)
    const create = vi.spyOn(ctx.agents, 'create').mockImplementation(
      (options: CreateAgentOptions) => Promise.resolve(resolvedHandle(ctx, options.sessionId)),
    )
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expectFailure(controller.fork({ sessionId: source.id }), 'session/workspace-attach-failed')
    const options = create.mock.calls[0]?.[0]
    if (options === undefined) throw new Error('Agent creation was not attempted')
    expect(options.meta).not.toHaveProperty('cwd')
    expect(options.meta).not.toHaveProperty('agentPreset')
    await ctx.fiber.dispose()
  })

  it('carries the composed Agent preset into the child metadata', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [], locationOfSession: () => undefined } as never)
    const source = completedSession(ctx, 'preset-source', '/workspace')
    const create = vi.spyOn(ctx.agents, 'create').mockImplementation(
      (options: CreateAgentOptions) => Promise.resolve(resolvedHandle(ctx, options.sessionId)),
    )
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, {
      composeAgent: () => Promise.resolve({ agentPreset: 'minimal', setup: () => {} }),
    }), '/default')

    const forked = await controller.fork({ sessionId: source.id })
    expect(forked.sessionId).toMatch(/^session-/)
    const options = create.mock.calls[0]?.[0]
    if (options === undefined) throw new Error('Agent creation was not attempted')
    expect(options.meta?.agentPreset).toBe('minimal')
    await ctx.fiber.dispose()
  })

  it('records the known forker as starter of the forked Session, inherits the source starter when unknown, and refuses guests or departed members', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [], locationOfSession: () => undefined } as never)
    const starters = new Map<string, string>()
    const spaces = new Map<string, string>()
    ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 's1', createdAt: '2026-01-01', archived: false, lifecycle: 'active' }],
      listMembers: () => [
        { principalId: 'owner-ada', role: 'owner', status: 'active' },
        { principalId: 'member-bob', role: 'member', status: 'active' },
        { principalId: 'guest-gus', role: 'guest', status: 'active' },
      ],
      hasLeftSpace: (_spaceId: string, principalId: string) => principalId === 'member-left',
      isLocalOwnerPrincipal: (id: string) => id.startsWith('local-owner-'),
      getAccountScope: () => ({ mode: 'unrestricted' as const }),
    } as never)
    ctx.provide('spaceRoot' as never, {
      spaceOfSession: (id: string) => spaces.get(id),
      starterOfSession: (id: string) => starters.get(id),
      noteSessionStarter: async (spaceId: string, sessionId: string, principalId: string) => {
        spaces.set(sessionId, spaceId)
        starters.set(sessionId, principalId)
      },
    } as never)
    ctx.provide('verifiedSpaceMember' as never, ((peer: { member?: { spaceId: string; principalId: string } }) => peer.member) as never)

    const source = completedSession(ctx, 'source-owned', '/workspace')
    spaces.set(source.id, 's1')
    starters.set(source.id, 'owner-ada')
    const unrecorded = completedSession(ctx, 'source-unrecorded', '/workspace')
    spaces.set(unrecorded.id, 's1')

    vi.spyOn(ctx.agents, 'create').mockImplementation(
      (options: CreateAgentOptions) => Promise.resolve(resolvedHandle(ctx, options.sessionId)),
    )
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    const invocationFor = (principalId: string) => ({
      peer: {
        id: 'peer-1' as PeerId,
        ctx,
        principal: { kind: 'owner' as const },
        member: { spaceId: 's1', principalId },
        interactions: 'answer' as const,
        signal: new AbortController().signal,
        dispose: async () => {},
      },
    }) as never

    // Known member forking owner's Session or unrecorded Host Session becomes the starter of the new Session.
    const byMember = await controller.fork({ sessionId: source.id }, invocationFor('member-bob'))
    expect(starters.get(byMember.sessionId)).toBe('member-bob')
    const byMemberFromUnrecorded = await controller.fork({ sessionId: unrecorded.id }, invocationFor('member-bob'))
    expect(starters.get(byMemberFromUnrecorded.sessionId)).toBe('member-bob')

    // Unknown person (Host fork without a bound member) inherits the source Session's starter.
    const inherited = await controller.fork({ sessionId: source.id })
    expect(starters.get(inherited.sessionId)).toBe('owner-ada')
    const inheritedUnrecorded = await controller.fork({ sessionId: unrecorded.id })
    expect(starters.get(inheritedUnrecorded.sessionId)).toBeUndefined()

    // Guest and member who left are refused.
    await expectFailure(controller.fork({ sessionId: source.id }, invocationFor('guest-gus')), 'remote-access/denied')
    await expectFailure(controller.fork({ sessionId: source.id }, invocationFor('member-left')), 'remote-access/denied')

    await ctx.fiber.dispose()
  })

  it('preserves SSH device and working folder when forking a cold Session whose cut predates relocation', async () => {
    const ctx = await baseContext()
    installFakeAgentCreate(ctx)
    const sshLocation = { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-1' }
    const remotePath = '/mnt/data2/webapp'
    const source = completedSession(ctx, 'ssh-fork-source', remotePath)
    const turnEndSeq = source.snapshotEvents().at(-1)!.seq
    // Relocation happened after turnEndSeq; forking at turnEndSeq must carry the SSH device + folder forward.
    source.append('working-directory/change', { cwd: `${remotePath}/sub`, location: sshLocation })

    const attached: SessionId[] = []
    const workspace = {
      id: 'ws-ssh-fork' as WorkspaceId,
      path: remotePath,
      location: sshLocation,
      sessionIds: [source.id],
      attachSession: vi.fn(async (id: SessionId) => { attached.push(id) }),
    }
    ctx.provide('workspaceRegistry', { list: () => [workspace] } as never)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    const forked = await controller.fork({ sessionId: source.id, atSeq: turnEndSeq })
    const childSession = ctx.sessions.get(forked.sessionId)
    expect(childSession?.header.cwd).toBe(remotePath)
    expect(childSession?.snapshotEvents()).toContainEqual(expect.objectContaining({
      type: 'working-directory/change',
      data: { cwd: `${remotePath}/sub`, location: sshLocation },
    }))
    expect(attached).toEqual([forked.sessionId])
    await ctx.fiber.dispose()
  })
})
