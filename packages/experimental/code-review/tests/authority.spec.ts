import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { brandString } from '@moonweaveai/orsus-brand'
import { apps } from '@moonweaveai/orsus-experimental-integration-apps'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { sessionStarter } from '../src/ask.ts'
import { forgeProvider } from '../src/forge.ts'
import * as codeReviewPlugin from '../src/index.ts'
import { registerReviewTools } from '../src/tools.ts'
import type { CodeReviewService, ReviewProviderId } from '../src/types.ts'
import {
  ada,
  bob,
  boot as bootIntegrations,
  json,
  signal,
  type World,
} from '../../integrations/tests/harness.ts'

type Gate = (exec: unknown, next: () => Promise<unknown>) => Promise<{ kind: string; reason?: string }>

const worlds: World[] = []
const contexts: Context[] = []

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
  while (worlds.length > 0) await worlds.pop()?.dispose()
})

describe('code-review authority and safety boundaries', () => {
  it('binds the caller and Space on spaceRoot before prompting a review Session so tools do not inherit owner connections', async () => {
    const world = await bootIntegrations()
    worlds.push(world)
    const starters = new Map<string, string>()
    const spaces = new Map<string, string>()
    const spaceRoot = world.ctx.get('spaceRoot') as {
      starterOfSession: (id: string) => string | undefined
      spaceOfSession: (id: string) => string | undefined
      noteSessionStarter?: (spaceId: string, sessionId: string, principalId: string) => void
    }
    spaceRoot.starterOfSession = (id: string) => starters.get(id)
    spaceRoot.spaceOfSession = (id: string) => spaces.get(id) ?? 's1'
    spaceRoot.noteSessionStarter = (spaceId: string, sessionId: string, principalId: string) => {
      spaces.set(sessionId, spaceId)
      starters.set(sessionId, principalId)
    }

    await world.connect(ada, { access: 'member' })
    expect(world.service.connections(bob)).toHaveLength(0)

    const createdSessions: string[] = []
    let starterDuringPrompt: string | undefined
    world.ctx.provide('sessionController', {
      forWork: async () => {
        const sessionId = `ask-session-${String(createdSessions.length + 1)}`
        createdSessions.push(sessionId)
        return { sessionId, created: true }
      },
      prompt: async ({ sessionId }: { sessionId: string }) => {
        starterDuringPrompt = starters.get(sessionId)
        return { accepted: true }
      },
    } as never)

    const reviewService: Partial<CodeReviewService> = {
      detail: async () => ({ item: { reference: '#7' } }) as never,
    }
    const local = {
      locate: vi.fn(),
      link: vi.fn(async () => undefined),
      provider: {} as never,
    }
    const start = sessionStarter(world.ctx, reviewService as CodeReviewService, local, () => [])

    const sessionId = await start(
      { kind: 'human', id: 'bob', spaceId: 's1' },
      { key: { provider: 'c-bob', repository: 'bob/repo', number: '7' }, intent: 'review', note: 'Use connected apps' },
      signal(),
    )

    expect(starterDuringPrompt).toBe('bob')
    expect(starters.get(sessionId)).toBe('bob')
    expect(spaces.get(sessionId)).toBe('s1')
    expect(world.service.connections({ kind: 'agent', id: 'r1', spaceId: 's1' }, sessionId)).toHaveLength(0)

    // Verify the code-review plugin's own review tools resolve the bound non-owner starter rather than the Space owner.
    const host = new Context()
    contexts.push(host)
    await mountMemoryStorageDomain(host)
    await host.plugin(SpaceRegistry)
    const space = await host.spaceRegistry.createSpace('Team')
    const ownerId = (await host.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'pw-ada')).principalId
    const memberId = (await host.spaceRegistry.inviteMember(space.id, ownerId, 'Bob', 'member', 'pw-bob')).principalId
    const registered = new Map<string, { execute(args: unknown, exec: unknown): Promise<unknown> }>()
    host.provide('subprocess', { run: vi.fn() } as never)
    host.provide('workspaceRegistry', { get: () => undefined } as never)
    host.provide('tools', {
      register: (tool: { name: string }) => { registered.set(tool.name, tool as never); return () => {} },
      attestEffect: () => () => {},
    } as never)
    await host.spaceRoot.noteSessionStarter(space.id, 'sess-bob', memberId)
    await host.plugin(codeReviewPlugin, codeReviewPlugin.Config({}))
    const seenActors: string[] = []
    host.codeReview.registerProvider({
      id: brandString<ReviewProviderId>('spy'),
      sources: (actor) => {
        seenActors.push(`${actor.kind}:${actor.id}:${actor.spaceId}`)
        return []
      },
    })
    await registered.get('review_list')?.execute({}, {
      callId: 'c1',
      name: 'review_list',
      arguments: {},
      signal: signal(),
      agent: { session: { id: 'sess-bob', header: { cwd: '/tmp' }, snapshotEvents: () => [] } },
    })
    expect(seenActors).toEqual([`human:${memberId}:${space.id}`])
  })

  it('normalizes empty thread arguments across preview and execution, rejects mixed targets, and consumes each session approval once', async () => {
    const reply = vi.fn(() => Promise.resolve())
    const comment = vi.fn(() => Promise.resolve())
    const service: Partial<CodeReviewService> = {
      source: () => ({ source: 'git', operation: () => 'issues.comment' }) as never,
      detail: () => Promise.resolve({ item: { reference: '#4', title: 'Fix', repository: 'o/r', from: 'fix', into: 'main' } }) as never,
      reply,
      comment,
    }

    const tools = new Map<string, { execute(args: unknown, exec: unknown): Promise<unknown> }>()
    const listeners = new Map<string, unknown>()
    const ctx = Object.assign(Object.create(null) as Context, {
      tools: {
        register: (tool: { name: string }) => { tools.set(tool.name, tool as never); return () => {} },
        attestEffect: () => () => {},
      },
      effect: (run: () => unknown) => { run() },
      on: (name: string, listener: unknown) => { listeners.set(name, listener) },
      inject: () => {},
      get: () => undefined,
      logger: { error: vi.fn() },
    })

    registerReviewTools(ctx, service as CodeReviewService, {
      actorOf: () => ({ kind: 'human', id: 'ada', spaceId: 's1' }),
      readChars: 1_000,
      approvalChars: 1_000,
    })

    const args = {
      provider: 'c1',
      repository: 'o/r',
      number: '4',
      body: 'Looks good',
      thread: '',
      path: 'src/auth.ts',
      line: 42,
      head: 'h1',
    }
    const exec = { name: 'review_comment', callId: 'call-mismatch', arguments: args, agent: { session: { id: 's1' } }, signal: signal() }
    const gate = listeners.get('tools/pre-execute') as Gate
    const decision = await gate(exec, () => Promise.resolve({ kind: 'allow' }))
    expect(decision.kind).toBe('ask')
    expect(decision.reason).toContain('File: src/auth.ts, new line 42')

    // Another session with the same callId cannot consume session s1's approval.
    const foreignExec = { ...exec, agent: { session: { id: 's2' } } }
    await expect(tools.get('review_comment')?.execute(args, foreignExec)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })

    // Concurrent executions with the approved session + callId consume the approval once.
    const runTool = () => tools.get('review_comment')?.execute(args, exec) ?? Promise.reject(new Error('missing tool'))
    await Promise.allSettled([runTool(), runTool()])

    expect(reply).not.toHaveBeenCalled()
    expect(comment).toHaveBeenCalledTimes(1)

    // Non-empty thread combined with file/line coordinates is rejected up front during preview.
    const mixedArgs = { ...args, thread: 'thread-9' }
    const mixedExec = { ...exec, callId: 'call-mixed', arguments: mixedArgs }
    const mixedDecision = await gate(mixedExec, () => Promise.resolve({ kind: 'allow' }))
    expect(mixedDecision.kind).toBe('deny')
    expect(mixedDecision.reason).toContain('cannot target both a thread and a file line')
  })

  it('defines the merge operation on every forge integration app so a member can block review_merge', async () => {
    const world = await bootIntegrations()
    worlds.push(world)
    world.server.respond = (_method, path) => {
      if (path === '/user' || path === '/api/v1/user') return json({ login: 'ada-forge' })
      if (path === '/api/v1/version' || path === '/api/v4/version') return json({ version: '1.0.0' })
      if (path === '/api/v4/user') return json({ username: 'ada-gl' })
      return json({})
    }

    const expectedMergeOps: ReadonlyArray<readonly [string, string]> = [
      ['github', 'pull-requests.merge'],
      ['gitea', 'pull-requests.merge'],
      ['forgejo', 'pull-requests.merge'],
      ['gitlab', 'merge-requests.merge'],
    ]
    for (const [appId] of expectedMergeOps) {
      const found = apps.find(candidate => candidate.id === appId)
      if (found === undefined) throw new Error(`missing app ${appId}`)
      world.service.registerApp(found)
    }

    const provider = forgeProvider(world.service, { maxDiffLines: 100, maxFiles: 10, teamRepositories: 2 })
    for (const [appId, expectedOp] of expectedMergeOps) {
      const conn = await world.connect(ada, { app: appId, baseUrl: 'https://git.example', access: 'member' })
      const source = provider.sources(ada).find(item => item.id === conn.id)
      expect(source?.operation('merge')).toBe(expectedOp)
      const updated = await world.service.update(ada, conn.id, { rules: { [expectedOp]: 'block' } })
      expect(updated.rules[expectedOp]).toBe('block')
    }
  })
})
