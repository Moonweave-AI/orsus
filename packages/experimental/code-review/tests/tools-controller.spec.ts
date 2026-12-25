import { Context } from '@moonweaveai/cordis'
import { remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import { CodeReviewController } from '../src/controller.ts'
import { CodeReviewError, headMoved } from '../src/errors.ts'
import { registerReviewTools } from '../src/tools.ts'
import type { CodeReviewService } from '../src/types.ts'

type Gate = (exec: unknown, next: () => Promise<unknown>) => Promise<{ kind: string; reason?: string; displayReason?: { zh: string } }>

function setup(rules: Record<string, string> = {}) {
  let title = 'Fix'
  const merge = vi.fn(() => Promise.resolve({ commit: 'abc' }))
  const double: Record<'source' | 'detail' | 'merge', unknown> = {
    source: () => ({ source: 'git', operation: () => 'issues.comment' }),
    detail: () => Promise.resolve({ item: { reference: '#4', title, repository: 'o/r', from: 'fix', into: 'main' } }),
    merge,
  }
  const service = double as CodeReviewService
  const tools = new Map<string, { execute(args: unknown, exec: unknown): Promise<unknown> }>()
  const listeners = new Map<string, unknown>()
  const release = vi.fn()
  const ctx = Object.assign(Object.create(null) as Context, {
    tools: { register: (tool: { name: string }) => { tools.set(tool.name, tool as never); return () => {} }, attestEffect: () => () => {} },
    effect: (run: () => unknown) => { run() },
    on: (name: string, listener: unknown) => { listeners.set(name, listener) },
    inject: () => {},
    get: (name: string) => name === 'approval' ? { requireFreshApproval: () => release } : undefined,
    logger: { error: vi.fn() },
  })
  registerReviewTools(ctx, service, {
    actorOf: () => ({ kind: 'human', id: 'ada', spaceId: 's' }),
    integrations: () => ({ connections: () => [{ id: 'c1', label: 'git', rules }] }) as never,
    readChars: 1_000,
    approvalChars: 1_000,
  })
  const args = { provider: 'c1', repository: 'o/r', number: '4', method: 'squash', head: 'h1' }
  const exec = { name: 'review_merge', callId: 'call-1', arguments: args, agent: { session: { id: 's1' } }, signal: new AbortController().signal }
  return {
    args, exec, merge, release,
    gate: () => (listeners.get('tools/pre-execute') as Gate)(exec, () => Promise.resolve({ kind: 'allow' })),
    run: () => tools.get('review_merge')?.execute(args, exec) ?? Promise.reject(new Error('no tool')),
    retitle: () => { title = 'Other' },
  }
}

describe('review tools', () => {
  it('asks with method, branches, and commit, then merges what was approved once', async () => {
    const t = setup()
    const decision = await t.gate()
    expect(decision.kind).toBe('ask')
    expect(decision.reason).toContain('Method: squash\nFrom: fix\nInto: main\nCommit: h1')
    expect(decision.displayReason?.zh).toContain('目标分支：main')
    await expect(t.run()).resolves.toBe('Merged as commit abc.')
    await expect(t.run()).rejects.toBeInstanceOf(CodeReviewError)
    expect(t.merge).toHaveBeenCalledTimes(1)
  })

  it('refuses without approval or when the content changed after it', async () => {
    const t = setup()
    await expect(t.run()).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    await t.gate()
    t.retitle()
    t.args.method = 'merge'
    await expect(t.run()).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    expect(t.merge).not.toHaveBeenCalled()
  })

  it('denies what the member blocked for the connection', async () => {
    const decision = await setup({ 'issues.comment': 'block' }).gate()
    expect(decision).toMatchObject({ kind: 'deny' })
    expect(decision.reason).toContain('blocked')
  })
})

describe('codeReview controller', () => {
  function controller(member: boolean, service: Partial<CodeReviewService>) {
    const ctx = new Context()
    ctx.provide('invocation', { peer: {} } as never)
    ctx.provide('verifiedSpaceMember', (() => member ? { kind: 'space-member', principalId: 'ada', spaceId: 's' } : undefined) as never)
    return new CodeReviewController(ctx, { service: service as CodeReviewService })
  }
  const signal = new AbortController().signal

  it('acts as the verified member and reports typed failures with both languages', async () => {
    const merge = vi.fn(() => Promise.reject(headMoved()))
    const target = controller(true, { merge })
    const request = { key: { provider: 'local', repository: 'w', number: 'b' }, method: 'merge' as const, head: 'h' }
    const failure = await target.merge(request, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(failure)).toMatchObject({ code: 'code-review/head-moved' })
    expect(merge).toHaveBeenCalledWith({ kind: 'human', id: 'ada', spaceId: 's' }, request, signal)
  })

  it('refuses a caller that is not a member and says when Sessions cannot start', async () => {
    const stranger = await controller(false, {}).list({}, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(stranger)).toMatchObject({ code: 'code-review/unauthenticated' })
    const target = controller(true, { detail: () => Promise.resolve({ abilities: {} }) as never })
    const key = { provider: 'local', repository: 'w', number: 'b' }
    expect((await target.detail({ key }, signal)).abilities.askAgent.able).toBe(false)
    const failure = await target.askAgent({ key, intent: 'review' }, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(failure)).toMatchObject({ code: 'code-review/unavailable' })
  })
})
