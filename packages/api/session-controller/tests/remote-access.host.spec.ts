/**
 * Session Controller under non-owner callers: the Session resource kind it
 * registers, the Session readers of `session/page` and `session/follow`,
 * `session/list`, `session/search`, and `session/control` called through a
 * `global` role and filtered per Session through `remoteAccess.allows()`, the caller recorded
 * on prompt sources, and `session/projections` admitted per Session through
 * the Gateway.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import TypertGatewayService from '@moonweaveai/orsus-api-gateway'
import type { RemoteAccessBinding, RemoteAccessRole } from '@moonweaveai/orsus-api-remote-access'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import { remoteMethods, restrictPeerToUnary, type PeerId, type PeerScope, type Principal, type RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import TypertRegistry from '@moonweaveai/orsus-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type SessionController from '../src/index.ts'
import { ApiSessionList } from '../src/list.ts'
import type { SessionControlFrame, SessionRequestId, SessionSearchValue } from '../src/types.ts'
import { createSessionTestController } from './test-remote.ts'

declare module '@moonweaveai/orsus-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller shared by the access specs. */
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

const OWNER: Principal = { kind: 'owner' }
const GUEST: Principal = { kind: 'test-guest', guest: 'session-controller' }
const SHARED = SessionId('shared-session')
const PRIVATE = SessionId('private-session')

/** Calls the Session list and control methods; each item still needs a Session role. */
const LISTER: RemoteAccessRole<'global'> = { name: 'test:session-lister', resource: 'global', actions: ['session/list', 'session/control'] }
/** Reads one Session: its list row, its control projections, and its stored projections. */
const READER: RemoteAccessRole<'session'> = {
  name: 'test:session-reader', resource: 'session', actions: ['session/list', 'session/control', 'session/projections'],
}
const LIST_CALLS: RemoteAccessBinding = { role: LISTER, resource: { kind: 'global' } }
const READS_SHARED: RemoteAccessBinding = { role: READER, resource: { kind: 'session', id: SHARED } }
const SEARCH_CALLS: RemoteAccessBinding = {
  role: { name: 'test:session-searcher', resource: 'global', actions: ['session/search'] },
  resource: { kind: 'global' },
}
const SEARCHES_SHARED: RemoteAccessBinding = {
  role: { name: 'test:session-search-reader', resource: 'session', actions: ['session/search'] },
  resource: { kind: 'session', id: SHARED },
}

const owned = new Set<Context>()
afterEach(async () => {
  await Promise.all([...owned].map(ctx => ctx.fiber.dispose()))
  owned.clear()
})

/**
 * Register the guest policy.
 * @returns the bindings the policy answers with; edits apply from the next Remote call.
 */
function guestPolicy(ctx: Context, ...bindings: RemoteAccessBinding[]): RemoteAccessBinding[] {
  const held = [...bindings]
  ctx.remoteAccess.registerPolicy('test-guest', { bindings: () => held })
  return held
}

/** Invoke `session/<method>` as the guest through the Gateway. */
function guestCall(ctx: Context, method: string, args: Readonly<Record<string, unknown>>): Promise<unknown> {
  const peer: PeerScope = { id: 'session-access-peer' as PeerId, ctx, principal: GUEST, interactions: 'answer', signal: new AbortController().signal, dispose: async () => {} }
  return ctx.typertGateway.invoke({ peer, namespace: 'session', method, args })
}

async function harness(): Promise<{
  readonly ctx: Context
  readonly controller: SessionController
  readonly shared: Agent
  readonly hidden: Agent
  /** The Context a Gateway dispatch of `session/<method>` binds for `principal`. */
  readonly as: (principal: Principal, method: string) => Context
}> {
  const ctx = new Context()
  owned.add(ctx)
  await ctx.plugin(TypertRegistry)
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  const shared = await loop.create(SHARED)
  const hidden = await loop.create(PRIVATE)
  const controller = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
  const as = (principal: Principal, method: string): Context => {
    const invocation: RemoteInvocation = {
      request: { namespace: 'session', method, args: {} },
      service: 'sessionController',
      peer: { id: 'session-access-peer' as PeerId, ctx, principal, interactions: 'answer', signal: new AbortController().signal, dispose: async () => {} },
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    return ctx.extend({ invocation })
  }
  return { ctx, controller, shared, hidden, as }
}

function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

describe('Session Controller access', () => {
  it('owns the Session resource kind and its default sessionId field', async () => {
    const { ctx } = await harness()
    expect(() => ctx.typert.resources.register('session', { field: 'sessionId' })).toThrow(/already registered/)
  })

  it('reads the Session resource of page and follow requests from the addressed Session', async () => {
    const { controller } = await harness()
    for (const method of ['page', 'follow']) {
      const reader = remoteMethods(controller).find(marker => marker.method === method)?.resources?.['session']
      expect(reader?.({ address: { kind: 'session', sessionId: SHARED } })).toBe(SHARED)
      // A subagent address reads the child transcript; whether the parent's access covers it is the policy's rule.
      expect(reader?.({ address: { kind: 'subagent', parentSessionId: SHARED, childSessionId: PRIVATE } })).toBe(PRIVATE)
    }
  })

  it('passes the Gateway peer only to the mounted project creation it called', async () => {
    const { ctx, controller } = await harness()
    await ctx.plugin(TypertGatewayService)
    const peer: PeerScope = {
      id: 'project-owner' as PeerId, ctx, principal: OWNER, interactions: 'answer',
      signal: new AbortController().signal, dispose: async () => {},
    }
    const path = await mkdtemp(join(tmpdir(), 'orsus-gateway-project-'))
    try {
      const workspace = { id: 'ws', path, attachSession: vi.fn() }
      ctx.provide('workspaceRegistry', { get: () => workspace } as never)
      const bind = vi.fn()
      const verify = vi.fn()
      const authorize = vi.fn(() => ({ bind, verify }))
      ctx.provide('mountedProjectSessions' as never, { authorize } as never)
      const mountedProject = { spaceId: 'space', mountId: 'mount' }
      const request = { workspaceId: workspace.id as never, mountedProject }
      await expect(controller.create(request)).rejects.toMatchObject({ code: 'session/project-forbidden' })
      const created = await ctx.typertGateway.invoke({ peer, namespace: 'session', method: 'create', args: { request } })
      expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ peer }), mountedProject, workspace)
      expect(verify).toHaveBeenCalled()
      expect(created).toHaveProperty('sessionId', expect.any(String))
      expect(bind).toHaveBeenCalledWith(expect.any(String))
      expect(workspace.attachSession).toHaveBeenCalledWith(expect.any(String))
      await expect(controller.create(request)).rejects.toMatchObject({ code: 'session/project-forbidden' })
      expect(authorize).toHaveBeenCalledOnce()
    } finally {
      await rm(path, { recursive: true, force: true })
    }
  })

  it('lets a global role call session/list and lists only the Sessions a Session role admits', async () => {
    const { ctx, as } = await harness()
    await ctx.plugin(TypertGatewayService)
    const held = guestPolicy(ctx, LIST_CALLS, READS_SHARED)
    const rows = async (): Promise<SessionId[]> => {
      const value = await guestCall(ctx, 'list', { _request: {} }) as { readonly items: readonly { readonly sessionId: SessionId }[] }
      return value.items.map(item => item.sessionId)
    }
    await expect(rows()).resolves.toEqual([SHARED])
    // The global role admits the call, not any row.
    held.splice(0, held.length, LIST_CALLS)
    await expect(rows()).resolves.toEqual([])
    // A Session role alone does not admit the call: the global resource does not inherit from it.
    held.splice(0, held.length, READS_SHARED)
    await expect(rows()).rejects.toMatchObject({
      code: 'remote-access/denied', details: { action: 'session/list', reason: 'no-allow' },
    })
    const owner = await as(OWNER, 'list').sessionController.list({}, new AbortController().signal)
    expect(owner.items.map(item => item.sessionId).sort()).toEqual([PRIVATE, SHARED].sort())
  })

  it('names unreadable Sessions and their files to the owner, and gives everyone else the number only', async () => {
    const { ctx, as } = await harness()
    await ctx.plugin(TypertGatewayService)
    guestPolicy(ctx, LIST_CALLS)
    const entries = [{ path: '/data/sessions/p/s1/session.v4.jsonl', reason: 'damaged' as const, sessionId: SessionId('s1') }]
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) ctx.provide('sessionPersistence', { list: async () => [], problems: () => entries } as never)
    else vi.spyOn(persistence, 'problems').mockReturnValue(entries)

    const owner = await as(OWNER, 'list').sessionController.list({}, new AbortController().signal)
    expect(owner.problems).toEqual({ count: 1, entries })
    await expect(guestCall(ctx, 'list', { _request: {} })).resolves.toEqual({ items: [], problems: { count: 1 } })
  })

  it('returns a non-owner only the session/search hits whose Session a Session role admits', async () => {
    const { ctx, as } = await harness()
    await ctx.plugin(TypertGatewayService)
    guestPolicy(ctx, SEARCH_CALLS, SEARCHES_SHARED)
    const hits: SessionSearchValue = {
      items: [{ sessionId: PRIVATE, snippet: 'private hit' }, { sessionId: SHARED, snippet: 'shared hit' }],
      hasMore: true,
    }
    vi.spyOn(ApiSessionList.prototype, 'search').mockResolvedValue(hits)
    await expect(guestCall(ctx, 'search', { request: { query: 'hit' } })).resolves.toEqual({
      items: [{ sessionId: SHARED, snippet: 'shared hit' }],
      hasMore: true,
    })
    await expect(as(OWNER, 'search').sessionController.search({ query: 'hit' }, new AbortController().signal)).resolves.toEqual(hits)
  })

  it('filters session/control baselines and projection frames for a non-owner', async () => {
    const { ctx, shared, hidden, as } = await harness()
    guestPolicy(ctx, LIST_CALLS, READS_SHARED)
    const abort = new AbortController()
    const guest = as(GUEST, 'control').sessionController.control(abort.signal)[Symbol.asyncIterator]()
    const owner = as(OWNER, 'control').sessionController.control(abort.signal)[Symbol.asyncIterator]()
    const baselineSessions = async (iterator: AsyncIterator<SessionControlFrame>): Promise<string[]> => {
      const next = await iterator.next()
      if (next.done === true || next.value.type !== 'baseline') throw new Error('control stream opened without a baseline')
      return Object.keys(next.value.value.projections).sort()
    }
    expect(await baselineSessions(guest)).toEqual([SHARED])
    expect(await baselineSessions(owner)).toEqual([PRIVATE, SHARED].sort())

    hidden.inbox.append('next-turn', message('private work'))
    shared.inbox.append('next-turn', message('shared work'))
    const projected = async (iterator: AsyncIterator<SessionControlFrame>): Promise<SessionId> => {
      for (;;) {
        const next = await iterator.next()
        if (next.done === true) throw new Error('control stream ended')
        if (next.value.type === 'projection' && next.value.key === 'inbox') return next.value.sessionId
      }
    }
    // The owner sees the private Session's frame first; the guest's first Inbox frame is the shared one.
    expect(await projected(owner)).toBe(PRIVATE)
    expect(await projected(guest)).toBe(SHARED)
    abort.abort()
    await Promise.all([guest.return?.(), owner.return?.()])
  })

  it('records a non-owner caller on the prompt source and leaves owner sources unchanged', async () => {
    const { shared, as } = await harness()
    const signal = new AbortController().signal
    const prompt = (principal: Principal, requestId: string) => as(principal, 'prompt').sessionController.prompt({
      sessionId: SHARED,
      requestId: requestId as SessionRequestId,
      mode: 'queue',
      content: [{ type: 'text', text: `from ${principal.kind}` }],
    }, signal)
    await expect(prompt(GUEST, 'guest-1')).resolves.toEqual({ accepted: true })
    await expect(prompt(OWNER, 'owner-1')).resolves.toEqual({ accepted: true })
    // The durable Inbox splice records each accepted message with its source.
    const logged = shared.session.snapshotEvents()
      .flatMap(event => event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn' ? event.data.inserted.map(item => item.source) : [])
    expect(logged).toEqual([
      { kind: 'user', rpcId: 'guest-1', principal: GUEST },
      { kind: 'user', rpcId: 'owner-1' },
    ])
  })

  it('marks only a prompt the owner submitted through session/prompt itself, in Sessions that ask for it', async () => {
    const { ctx, controller, shared, hidden, as } = await harness()
    ctx.on('api-session/records-owner-prompt', (sessionId, next) => sessionId === SHARED || next())
    const signal = new AbortController().signal
    const request = (requestId: string, sessionId = SHARED) => ({
      sessionId, requestId: requestId as SessionRequestId, mode: 'queue' as const, content: [{ type: 'text' as const, text: 'save' }],
    })
    await as(OWNER, 'prompt').sessionController.prompt(request('direct'), signal)
    // Host code calls the same method in process, outside any Remote call or inside another one.
    await controller.prompt(request('in-process'), signal)
    await as(OWNER, 'reply').sessionController.prompt(request('inside-another-remote'), signal)
    await as(GUEST, 'prompt').sessionController.prompt(request('guest'), signal)
    const restricted = as(OWNER, 'prompt')
    const invocation = restricted.invocation
    if (invocation === undefined) throw new Error('test needs an invocation')
    restrictPeerToUnary(invocation.peer, ['session/prompt'])
    await restricted.sessionController.prompt(request('restricted-sign-in'), signal)
    await as(OWNER, 'prompt').sessionController.prompt(request('unasked', PRIVATE), signal)
    const sources = (agent: Agent) => agent.session.snapshotEvents()
      .flatMap(event => event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn' ? event.data.inserted.map(item => item.source) : [])
    expect(sources(shared)).toEqual([
      { kind: 'user', rpcId: 'direct', ownerEntry: true },
      { kind: 'user', rpcId: 'in-process' },
      { kind: 'user', rpcId: 'inside-another-remote' },
      { kind: 'user', rpcId: 'guest', principal: GUEST },
      { kind: 'user', rpcId: 'restricted-sign-in' },
    ])
    expect(sources(hidden)).toEqual([{ kind: 'user', rpcId: 'unasked' }])
  })

  it('drops the owner mark from a queued prompt that other code rewrites', async () => {
    const { controller, shared, as } = await harness()
    // Appending directly keeps the item queued; no turn starts to take it.
    shared.inbox.append('next-turn', createUserMessage({
      content: [{ type: 'text', text: 'first' }], source: { kind: 'user', rpcId: 'queued' as SessionRequestId, ownerEntry: true },
    }))
    const pending = () => {
      const item = shared.inbox.nextTurn[0]
      if (item === undefined) throw new Error('test needs a queued prompt')
      return item
    }
    const edit = (text: string) => ({ sessionId: SHARED, itemId: pending().id, action: { kind: 'edit' as const, content: [{ type: 'text' as const, text }] } })
    await as(OWNER, 'updateQueue').sessionController.updateQueue(edit('owner edit'))
    expect(pending().source).toMatchObject({ ownerEntry: true })
    await controller.updateQueue(edit('host edit'))
    expect(pending().source).toEqual({ kind: 'user', rpcId: 'queued' })
  })

  it('lets a non-owner read projections only in a Session its Session role names', async () => {
    const { ctx } = await harness()
    await ctx.plugin(TypertGatewayService)
    guestPolicy(ctx, READS_SHARED)
    const projections = (sessionId: SessionId): Promise<unknown> => guestCall(ctx, 'projections', { request: { sessionId } })
    await expect(projections(SHARED)).resolves.toMatchObject({ kind: 'sequenced' })
    await expect(projections(PRIVATE)).rejects.toMatchObject({
      code: 'remote-access/denied', details: { action: 'session/projections', reason: 'no-allow' },
    })
  })
})
