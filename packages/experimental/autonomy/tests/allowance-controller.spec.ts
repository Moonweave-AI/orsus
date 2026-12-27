/** The `autonomyAllowance` Remote namespace: Space-scoped listing and revocation by an owner or administrator. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Branded } from '@moonweaveai/orsus-brand'
import * as SpacePeerAuth from '@moonweaveai/orsus-experimental-space-peer-auth'
import { SessionId } from '@moonweaveai/orsus-session'
import type { AllowanceRecord } from '../src/index.ts'
import { AllowanceController, AllowanceId, AllowanceNotFound, type AutonomyAllowanceService } from '../src/index.ts'
import type { AllowanceControllerOptions } from '../src/allowance-controller.ts'
import { charter, ResidentId, residentView } from './harness.ts'

const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

function record(id: string, residentId: string, overrides: Partial<AllowanceRecord> = {}): AllowanceRecord {
  return {
    id: AllowanceId(id), scope: 'session', residentId: ResidentId(residentId), sessionId: SessionId('s1'), toolName: 'bash',
    matcher: { kind: 'any' }, createdAt: 1, expiresAt: 2, grantedBy: 'alice', approvalRef: 'item', uses: 0, ...overrides,
  }
}

type Role = 'owner' | 'admin' | 'member'

async function host(role: Role = 'owner', kind: string = 'local-user', workAnswers?: AllowanceControllerOptions['workAnswers'], extra: readonly AllowanceRecord[] = []) {
  const ctx = new Context()
  roots.push(ctx)
  const records = [record('a1', 'ada'), record('a2', 'bob'), record('a3', 'ghost'), record('a4', 'ada', { revokedAt: 3 }), ...extra]
  const revoke = vi.fn((id: AllowanceId, by: string) => {
    const found = records.find(item => item.id === id)
    if (found === undefined) return Promise.reject(new AllowanceNotFound(id))
    return Promise.resolve({ ...found, revokedAt: 9, revokedBy: by })
  })
  const allowances: AutonomyAllowanceService = {
    grant: vi.fn(), use: vi.fn(), useSimilar: vi.fn(), revokeResident: vi.fn(), sweep: vi.fn(),
    revoke,
    list: filter => records.filter(item => (filter?.residentId === undefined || item.residentId === filter.residentId)
      && (filter?.includeEnded === true || item.revokedAt === undefined)),
    get: id => records.find(item => item.id === id),
    statusOf: item => item.revokedAt === undefined ? 'active' : 'revoked',
  }
  const view = (id: string, spaceId: string) => ({ ...residentView(id), name: `Agent ${id}`, charter: { ...charter({}, id), personaPage: { spaceId, pageId: 'p' } } })
  const residents = { get: (id: string) => ({ ada: view('ada', 'space-1'), bob: view('bob', 'space-2') } as Record<string, ReturnType<typeof view>>)[id] }
  ctx.provide('autonomyAllowances', allowances)
  ctx.provide('residents', residents as never)
  ctx.provide('spaceRegistry', {
    listMembers: () => [{ principalId: 'p1', status: 'active', role }],
    getPrincipal: () => ({ kind }),
  } as never)
  await ctx.plugin(AllowanceController, { workAnswers })
  vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember').mockReturnValue({
    kind: 'space-member', spaceId: 'space-1' as Branded<'SpaceId'>, principalId: 'p1' as Branded<'SpacePrincipalId'>,
  })
  const signal = new AbortController().signal
  const peer = { signal } as never
  const service = ctx.extend({ invocation: { peer, signal, request: { namespace: 'autonomyAllowance', method: 'list', args: {} } } as never })
    .get('autonomyAllowanceController') as AllowanceController
  return { ctx, service, revoke, signal }
}

describe('list', () => {
  it('lists only the allowances of agents of the caller\'s Space, with status and agent name', async () => {
    const { service, signal } = await host()
    const rows = await service.list({}, signal)
    expect(rows.map(row => row.id)).toEqual(['a1'])
    expect(rows[0]).toMatchObject({ status: 'active', agentName: 'Agent ada' })
    expect((await service.list({ includeEnded: true }, signal)).map(row => row.id)).toEqual(['a1', 'a4'])
    expect(await service.list({ residentId: 'bob' }, signal)).toEqual([])
  })

  it('admits an administrator and refuses a plain member, a non-human principal, and a stranger', async () => {
    expect((await (await host('admin')).service.list({}, new AbortController().signal)).length).toBe(1)
    await expect((await host('member')).service.list({}, new AbortController().signal)).rejects.toMatchObject({ code: 'autonomy-allowance/forbidden' })
    await expect((await host('owner', 'agent')).service.list({}, new AbortController().signal)).rejects.toMatchObject({ code: 'autonomy-allowance/forbidden' })
    const { ctx, service, signal } = await host()
    ctx.spaceRegistry.listMembers = () => []
    await expect(service.list({}, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/forbidden' })
  })

  it('refuses a call without a verified member peer or invocation context', async () => {
    const { ctx, service, signal } = await host()
    vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember').mockReturnValue(undefined)
    await expect(service.list({}, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/unauthenticated' })
    await expect((ctx.get('autonomyAllowanceController') as AllowanceController).list({}, signal))
      .rejects.toMatchObject({ code: 'autonomy-allowance/unauthenticated' })
  })

  it('stops when the call is cancelled', async () => {
    const { service } = await host()
    const controller = new AbortController()
    controller.abort()
    await expect(service.list({}, controller.signal)).rejects.toThrow()
  })
})

describe('revoke', () => {
  it('revokes an allowance of the caller\'s Space as the caller', async () => {
    const { service, revoke, signal } = await host()
    const revoked = await service.revoke({ id: 'a1' }, signal)
    expect(revoke).toHaveBeenCalledWith('a1', 'p1')
    expect(revoked).toMatchObject({ id: 'a1', agentName: 'Agent ada', revokedBy: 'p1' })
  })

  it.each(['a2', 'a3', 'missing'])('does not reveal or revoke %s, which the caller\'s Space does not hold', async (id) => {
    const { service, revoke, signal } = await host()
    await expect(service.revoke({ id }, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/not-found', details: { id } })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('reports not-found when the allowance disappears before the write, and rethrows other failures', async () => {
    const { service, revoke, signal } = await host()
    revoke.mockRejectedValueOnce(new AllowanceNotFound('a1'))
    await expect(service.revoke({ id: 'a1' }, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/not-found' })
    revoke.mockRejectedValueOnce(new Error('disk full'))
    await expect(service.revoke({ id: 'a1' }, signal)).rejects.toThrow('disk full')
  })

  it('refuses when the caller\'s standing changed while the call ran', async () => {
    const { service, revoke, signal } = await host()
    const verified = vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember')
    verified.mockReturnValueOnce({ kind: 'space-member', spaceId: 'space-1' as Branded<'SpaceId'>, principalId: 'p1' as Branded<'SpacePrincipalId'> })
    verified.mockReturnValueOnce({ kind: 'space-member', spaceId: 'space-1' as Branded<'SpaceId'>, principalId: 'p9' as Branded<'SpacePrincipalId'> })
    await expect(service.revoke({ id: 'a1' }, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/unauthenticated' })
    expect(revoke).not.toHaveBeenCalled()
    verified.mockReturnValueOnce({ kind: 'space-member', spaceId: 'space-1' as Branded<'SpaceId'>, principalId: 'p1' as Branded<'SpacePrincipalId'> })
    verified.mockReturnValueOnce(undefined)
    await expect(service.revoke({ id: 'a1' }, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/unauthenticated' })
  })

  it('refuses when the invocation context ends before the write is admitted', async () => {
    const { service, revoke, signal } = await host()
    const verified = vi.spyOn(SpacePeerAuth, 'verifiedSpaceMember')
    verified.mockImplementationOnce(() => {
      Object.defineProperty((service as never as { ctx: object }).ctx, 'invocation', { value: undefined })
      return { kind: 'space-member', spaceId: 'space-1' as Branded<'SpaceId'>, principalId: 'p1' as Branded<'SpacePrincipalId'> }
    })
    await expect(service.revoke({ id: 'a1' }, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/unauthenticated' })
    expect(revoke).not.toHaveBeenCalled()
  })
})

describe('answers "from now on"', () => {
  const always = [
    record('b1', 'ada', { scope: 'always', createdAt: 5, matcher: { kind: 'similar', keys: ['bash:gh pr', 'files:/tmp'] } }),
    record('b2', 'ada', { scope: 'always', createdAt: 3 }),
    record('b3', 'bob', { scope: 'always', createdAt: 4 }),
  ]
  const folderAnswers = () => {
    const rows = [
      { id: 'w1', scopeKey: 'workspace:/work/tree', scope: 'always' as const, toolName: 'bash', pattern: 'local:files', matcher: { kind: 'any' as const }, createdAt: 4 },
      { id: 'w2', scopeKey: 'workspace:/work/tree', scope: 'always' as const, toolName: 'save', matcher: { kind: 'any' as const }, createdAt: 1 },
      { id: 'w3', scopeKey: 'session:s1', scope: 'always' as const, toolName: 'save', matcher: { kind: 'any' as const }, createdAt: 9 },
    ]
    return { listDurable: () => rows, revokeDurable: vi.fn(() => Promise.resolve(true)) }
  }

  it('lists those of the agents of the Space and of the folders of this computer, newest first', async () => {
    const { service, signal } = await host('owner', 'local-user', folderAnswers(), always)
    expect((await service.listAnswers(signal)).map(row => [row.id, row.kind, row.place, row.text['en']])).toEqual([
      ['b1', 'agent', 'Agent ada', 'commands with “gh pr”, changes to files in /tmp'],
      ['w1', 'folder', '/work/tree', 'changes to files in this folder'],
      ['b2', 'agent', 'Agent ada', 'the tool “bash”'],
      ['w2', 'folder', '/work/tree', 'the tool “save”'],
    ])
  })

  it('takes one back as the caller', async () => {
    const answers = folderAnswers()
    const { service, revoke, signal } = await host('owner', 'local-user', answers, always)
    await service.withdrawAnswer({ kind: 'agent', id: 'b1' }, signal)
    expect(revoke).toHaveBeenCalledWith('b1', 'p1')
    await service.withdrawAnswer({ kind: 'folder', id: 'w1' }, signal)
    expect(answers.revokeDurable).toHaveBeenCalledWith('w1')
    await expect(service.withdrawAnswer({ kind: 'agent', id: 'b3' }, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/not-found' })
  })

  it('shows folders of this computer to its owner only', async () => {
    const answers = folderAnswers()
    const { service, signal } = await host('admin', 'local-user', answers, always)
    expect((await service.listAnswers(signal)).map(row => row.id)).toEqual(['b1', 'b2'])
    await expect(service.withdrawAnswer({ kind: 'folder', id: 'w1' }, signal)).rejects.toMatchObject({ code: 'autonomy-allowance/not-found' })
    expect(answers.revokeDurable).not.toHaveBeenCalled()
  })

  it('works on a host that keeps no folder answers', async () => {
    const { service, signal } = await host()
    expect(await service.listAnswers(signal)).toEqual([])
    await expect(service.withdrawAnswer({ kind: 'folder', id: 'w1' }, signal)).resolves.toBeUndefined()
  })
})
