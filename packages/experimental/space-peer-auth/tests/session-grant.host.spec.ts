/** A viewer with an approved edit request acts in that one Session and no other. */
import { expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { RemoteCallVerdict } from '@moonweaveai/orsus-typert-protocol'
import { guardSessionCalls } from '../src/session-guard.ts'

it('admits a granted viewer to send and stop in the granted Session only', async () => {
  const ctx = new Context()
  const registerAccessTarget = vi.fn((_kind: string, _title: (spaceId: string, id: string) => string | undefined) => () => undefined)
  ctx.provide('spaceRegistry', {
    listMembers: () => [{ principalId: 'gus', role: 'guest', status: 'active' }], hasLeftSpace: () => false, isLocalOwnerPrincipal: () => false,
    hasAccessGrant: (_space: string, _kind: string, sessionId: string) => sessionId === 'granted-session',
    registerAccessTarget,
    getPage: () => undefined,
    getPrincipal: () => undefined,
  } as never)
  ctx.provide('spaceRoot', { spaceOfSession: () => 'space', starterOfSession: () => undefined } as never)
  guardSessionCalls(ctx, { caller: () => ({ kind: 'person', principalId: 'gus', local: false }), ownsSession: () => Promise.resolve(false) })
  const call = async (endpoint: string, sessionId: string): Promise<RemoteCallVerdict> => ctx.waterfall('remote/admit-call',
    { endpoint, args: { sessionId } } as never, () => Promise.resolve({}))
  expect(await call('session/prompt', 'granted-session')).toEqual({})
  expect(await call('session/cancel', 'granted-session')).toEqual({})
  expect(await call('session/prompt', 'other-session')).toEqual({ refused: 'space-guest' })
  expect(await call('session/restore', 'granted-session')).toEqual({ refused: 'space-guest' })
  const title = registerAccessTarget.mock.calls[0]?.[1]
  expect(title?.('space', 'granted-session')).toBe('')
  expect(title?.('elsewhere', 'granted-session')).toBeUndefined()
  await ctx.fiber.dispose()
})

it('names a Session without a title service or stored reader as untitled, and still files the request', async () => {
  const ctx = new Context()
  const registerAccessTarget = vi.fn((_kind: string, _title: (spaceId: string, id: string) => string | undefined) => () => undefined)
  ctx.provide('spaceRegistry', { listMembers: () => [], hasLeftSpace: () => false, isLocalOwnerPrincipal: () => false, registerAccessTarget, getPage: () => undefined, getPrincipal: () => undefined } as never)
  ctx.provide('spaceRoot', { spaceOfSession: () => 'space', starterOfSession: () => undefined } as never)
  guardSessionCalls(ctx, { caller: () => ({ kind: 'person', principalId: 'gus', local: false }), ownsSession: () => Promise.resolve(false) })
  await expect(ctx.waterfall('remote/admit-call',
    { endpoint: 'space/requestPageAccess', args: { request: { kind: 'session', pageId: 'asked' } } } as never, () => Promise.resolve({})))
    .resolves.toEqual({})
  expect(registerAccessTarget.mock.calls[0]?.[1]('space', 'asked')).toBe('')
  await ctx.fiber.dispose()
})

it('names a requested Session by its title, live or stored, and never by its id', async () => {
  const ctx = new Context()
  const registerAccessTarget = vi.fn((_kind: string, _title: (spaceId: string, id: string) => string | undefined) => () => undefined)
  ctx.provide('spaceRegistry', {
    listMembers: () => [{ principalId: 'gus', role: 'guest', status: 'active' }], hasLeftSpace: () => false, isLocalOwnerPrincipal: () => false,
    listSpaces: () => [
      { id: 'space', createdAt: '2026-01-01', archived: false, lifecycle: 'active' },
      { id: 'later', createdAt: '2026-02-01', archived: false, lifecycle: 'active' },
    ],
    accessRequests: () => [{ kind: 'session', pageId: 'filed-before' }, { kind: 'file', pageId: 'a-file' }],
    hasAccessGrant: () => false,
    registerAccessTarget,
    getPage: () => undefined,
    getPrincipal: () => undefined,
  } as never)
  ctx.provide('spaceRoot', { spaceOfSession: (id: string) => id.startsWith('outside') ? undefined : 'space', starterOfSession: () => undefined } as never)
  const read = vi.fn(async ({ sessionId }: { sessionId: string }) => {
    if (sessionId === 'unreadable') throw new Error('log unreadable')
    if (sessionId === 'outside-nothing') return null
    return sessionId === 'untitled' ? { values: {} } : { values: { title: `Stored ${sessionId}` } }
  })
  ctx.provide('sessionController', { projections: read } as never)
  ctx.provide('sessions', { get: (id: string) => id === 'live' ? { id } : undefined } as never)
  ctx.provide('sessionTitle', { get: () => ({ title: 'Live title' }) } as never)
  guardSessionCalls(ctx, { caller: () => ({ kind: 'person', principalId: 'gus', local: false }), ownsSession: () => Promise.resolve(false) })
  const file = (pageId: string) => ctx.waterfall('remote/admit-call',
    { endpoint: 'space/requestPageAccess', args: { request: { kind: 'session', pageId } } } as never, () => Promise.resolve({}))
  const title = registerAccessTarget.mock.calls[0]?.[1]
  await vi.waitFor(() => { expect(title?.('space', 'filed-before')).toBe('Stored filed-before') })
  for (const id of ['asked', 'untitled', 'unreadable', 'live', 'outside', 'outside-nothing']) await file(id)
  expect(title?.('space', 'asked')).toBe('Stored asked')
  expect(title?.('space', 'untitled')).toBe('')
  expect(title?.('space', 'unreadable')).toBe('')
  expect(title?.('space', 'live')).toBe('Live title')
  // A Session outside every Space is asked for in the earliest one, which shows it; an unknown id names nothing.
  expect(title?.('space', 'outside')).toBe('Stored outside')
  expect(title?.('later', 'outside')).toBeUndefined()
  expect(title?.('space', 'outside-nothing')).toBeUndefined()
  expect(read.mock.calls.map(([request]) => request.sessionId)).not.toContain('a-file')
  await ctx.fiber.dispose()
})
