// @vitest-environment jsdom
import { Context } from '@moonweaveai/cordis'
import { scopeOf } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApprovalPanel } from '../src/client/ApprovalPanel.tsx'
import type { ApprovalComposerProps, ApprovalInjected } from '../src/client/contract/slots.ts'
import { PendingApproval } from '../src/client/contract/slots.ts'
import { apply } from '../src/client/index.ts'

const id = (value: string): SessionId => value as SessionId

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function panelProps(pending: PendingApproval, extra: Partial<ApprovalComposerProps>): ApprovalComposerProps {
  return {
    matched: pending,
    usePendingApprovals: (select: (list: readonly PendingApproval[]) => unknown) => select([pending]),
    renderSlot: vi.fn(() => null),
    resolveReason: (reason: NonNullable<PendingApproval['displayReason']>) => reason.en,
    t: (key: string) => key,
    ...extra,
  } as ApprovalComposerProps
}

describe('ApprovalPanel submission after the card is gone', () => {
  it('does not answer when the card unmounts while the interaction guard is pending', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'bash' })
    const answer = vi.spyOn(pending, 'answer')
    const gate = Promise.withResolvers<boolean>()
    const view = render(<ApprovalPanel {...panelProps(pending, { allowPendingInteraction: () => gate.promise })} />)
    fireEvent.click(screen.getByRole('button', { name: 'allowOnce' }))
    view.unmount()
    gate.resolve(true)
    await gate.promise
    await Promise.resolve()
    expect(answer).not.toHaveBeenCalled()
    pending.abort(new Error('test cleanup'))
    await pending.result.catch(() => {})
  })

  it('does not answer when the card unmounts while the scope grant is persisting', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'write', capability: 'write' })
    const answer = vi.spyOn(pending, 'answer')
    const gate = Promise.withResolvers<undefined>()
    const view = render(<ApprovalPanel {...panelProps(pending, { applyScopeGrant: () => gate.promise })} />)
    fireEvent.click(screen.getByRole('button', { name: 'allowSession' }))
    view.unmount()
    gate.resolve(undefined)
    await gate.promise
    await Promise.resolve()
    expect(answer).not.toHaveBeenCalled()
    pending.abort(new Error('test cleanup'))
    await pending.result.catch(() => {})
  })
})

interface Face {
  getSnapshot?: () => unknown
  subscribe?: (listener: () => void) => () => void
}

interface Bench {
  readonly ctx: Context
  readonly injected: () => ApprovalInjected
  readonly pendingApprovals: ReturnType<typeof vi.fn>
  readonly cards: Map<PendingApproval, () => Promise<void>>
  readonly onRequest: () => ((this: Context, req: Record<string, unknown>, next: () => Promise<string>) => Promise<string>) | undefined
}

async function setup(options: {
  face?: Face | undefined
  pendingApprovals?: () => Promise<{ ok: true; value: unknown[] }>
}): Promise<Bench> {
  const ctx = new Context()
  const cards = new Map<PendingApproval, () => Promise<void>>()
  let registration: { options: { inject(): ApprovalInjected } } | undefined
  let approvalListener: ((this: Context, req: Record<string, unknown>, next: () => Promise<string>) => Promise<string>) | undefined
  const pendingApprovals = vi.fn(options.pendingApprovals ?? (async () => ({ ok: true as const, value: [] })))
  ctx.provide('remote', {
    $on: (_name: string, fn: (this: Context, req: Record<string, unknown>, next: () => Promise<string>) => Promise<string>) => {
      approvalListener = fn
      return () => {}
    },
  } as never)
  ctx.provide('remote.permissionPresets', { pendingApprovals } as never)
  ctx.provide('shortcuts', { registerFixed: vi.fn(() => () => {}), describeBinding: () => ({ keys: [] }) } as never)
  ctx.provide('sessions', {
    scopeOf: (owner: Context) => scopeOf(owner) ?? id('s1'),
    list: {
      getSnapshot: () => ({ byId: { s1: { id: id('s1') } } }),
      subscribe: () => () => {},
    },
    binding: () => ({ session: { projections: { faceOf: () => options.face } } }),
  } as never)
  ctx.provide('uiSession', {
    registerPendingInteraction: () => (value: PendingApproval, delegate: () => Promise<void>) => {
      cards.set(value, delegate)
      return () => { cards.delete(value) }
    },
  } as never)
  ctx.provide('slots', {
    inject: (_name: string, mount: () => () => void) => {
      const dispose = ctx.effect(() => mount())
      return () => { void dispose() }
    },
    register: vi.fn((opts: { name: string; inject(): ApprovalInjected }) => {
      if (opts.name !== 'conversation.composer.dock') registration = { options: opts }
      return () => {}
    }),
  } as never)
  ctx.provide('locale', {
    register: vi.fn(() => () => {}),
    bind: () => (key: string) => key,
    resolveText: (reason: NonNullable<PendingApproval['displayReason']>) => reason.en,
  } as never)
  await ctx.plugin({ apply }).await()
  return {
    ctx,
    cards,
    pendingApprovals,
    onRequest: () => approvalListener,
    injected: () => {
      if (registration === undefined) throw new Error('approval slot was not registered')
      return registration.options.inject()
    },
  }
}

describe('approval session sync edges', () => {
  it('tolerates an activity face without a subscribe method and disposes cleanly', async () => {
    const bench = await setup({ face: { getSnapshot: () => ({ openApprovals: 0 }) } })
    await bench.ctx.fiber.dispose()
    expect(bench.cards.size).toBe(0)
  })

  it('drops a pending-approval response that arrives after disposal', async () => {
    const gate = Promise.withResolvers<{ ok: true; value: unknown[] }>()
    const bench = await setup({ pendingApprovals: () => gate.promise })
    expect(bench.pendingApprovals).toHaveBeenCalledOnce()
    await bench.ctx.fiber.dispose()
    gate.resolve({
      ok: true,
      value: [{ requestId: 'r1', sessionId: id('s1'), rootSessionId: id('s1'), toolName: 'bash' }],
    })
    await gate.promise
    await Promise.resolve()
    expect(bench.cards.size).toBe(0)
  })

  it('propagates freshApproval through both live approval/request and recovered pending snapshots', async () => {
    const bench = await setup({
      pendingApprovals: async () => ({
        ok: true,
        value: [
          { requestId: 'rec-1', sessionId: id('s1'), rootSessionId: id('s1'), toolName: 'web_fetch', freshApproval: true },
          { requestId: 'rec-2', sessionId: id('s1'), rootSessionId: id('s1'), toolName: 'write' },
        ],
      }),
    })
    await vi.waitFor(() => { expect(bench.cards.size).toBe(2) })
    const recovered = [...bench.cards.keys()]
    expect(recovered.find(card => card.toolName === 'web_fetch')?.freshApproval).toBe(true)
    expect(recovered.find(card => card.toolName === 'write')?.freshApproval).toBe(false)

    const scopedOwner = bench.ctx.extend({ session: id('s1') })
    const listener = bench.onRequest()!
    const liveFresh = listener.call(scopedOwner, { requestId: 'live-1', toolName: 'web_fetch', freshApproval: true }, () => Promise.resolve('unavailable'))
    const liveNormal = listener.call(scopedOwner, { requestId: 'live-2', toolName: 'write' }, () => Promise.resolve('unavailable'))
    await vi.waitFor(() => { expect(bench.cards.size).toBe(4) })
    const liveCards = [...bench.cards.keys()].slice(2)
    expect(liveCards[0]?.freshApproval).toBe(true)
    expect(liveCards[1]?.freshApproval).toBe(false)
    await liveCards[0]!.answer('allowed-once')
    await liveCards[1]!.answer('rejected')
    await expect(liveFresh).resolves.toBe('allowed-once')
    await expect(liveNormal).resolves.toBe('rejected')
    await bench.ctx.fiber.dispose()
  })
})

describe('what is similar', () => {
  it('reaches both live and recovered cards', async () => {
    const similar = { en: 'docker commands', zh: 'docker 命令' }
    const bench = await setup({
      pendingApprovals: async () => ({
        ok: true,
        value: [{ requestId: 'rec-1', sessionId: id('s1'), rootSessionId: id('s1'), toolName: 'bash', similar }],
      }),
    })
    await vi.waitFor(() => { expect(bench.cards.size).toBe(1) })
    expect([...bench.cards.keys()][0]?.similar).toEqual(similar)
    const live = bench.onRequest()!.call(bench.ctx.extend({ session: id('s1') }),
      { requestId: 'live-1', toolName: 'write', similar }, () => Promise.resolve('unavailable'))
    await vi.waitFor(() => { expect(bench.cards.size).toBe(2) })
    const card = [...bench.cards.keys()][1]!
    expect(card.similar).toEqual(similar)
    await card.answer('allowed-once', 'always')
    await expect(live).resolves.toBe('allowed-once')
    await bench.ctx.fiber.dispose()
  })
})

describe('approval of a call that needs a decision of its own', () => {
  it('offers only the one-time allowance and answers it once when the request has no capability', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'mcp__crm__send_email' })
    const answer = vi.spyOn(pending, 'answer')
    const applyScopeGrant = vi.fn(async () => undefined)
    render(<ApprovalPanel {...panelProps(pending, { applyScopeGrant })} />)
    expect(screen.queryByRole('button', { name: 'allowSession' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'allowAlways' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'allowOnce' }))
    await vi.waitFor(() => { expect(answer).toHaveBeenCalledWith('allowed-once') })
    expect(applyScopeGrant).not.toHaveBeenCalled()
  })
})

describe('approval scope grant persistence', () => {
  const pending = (): PendingApproval => new PendingApproval(id('s1'), {
    toolName: 'write',
    actorName: 'Scout',
    pluginId: 'fs',
    capability: 'write',
  })

  it('skips persistence when no workspace store is provided or it lacks the required methods', async () => {
    const bench = await setup({})
    await expect(bench.injected().applyScopeGrant!(pending(), 'session')).resolves.toBeUndefined()
    bench.ctx.provide('workspaceStore', { all: () => [] } as never)
    await expect(bench.injected().applyScopeGrant!(pending(), 'session')).resolves.toBeUndefined()
  })

  it('grants the allowance to the agent of the matching work session', async () => {
    const bench = await setup({})
    const act = vi.fn(async () => undefined)
    bench.ctx.provide('workspaceStore', {
      all: (kind: string) => kind === 'session' ? [{ id: 'w1', sessionId: 's1', agent: 'a1' }] : [],
      act,
    } as never)
    const grant = pending()
    await bench.injected().applyScopeGrant!(grant, 'always')
    expect(act).toHaveBeenNthCalledWith(1, 'grantAllowance', { agent: 'a1', capability: 'write', scope: 'always' })
    expect(act).toHaveBeenNthCalledWith(2, 'setAccess', { agent: 'a1', plugin: 'fs', level: 'write' })
  })

  it('resolves the agent by actor name and scopes a session grant to the session', async () => {
    const bench = await setup({})
    const act = vi.fn(async () => undefined)
    bench.ctx.provide('workspaceStore', {
      all: (kind: string) => kind === 'person' ? [{ id: 'a2', kind: 'agent', name: 'Scout' }] : [],
      act,
    } as never)
    await bench.injected().applyScopeGrant!(pending(), 'session')
    expect(act).toHaveBeenCalledExactlyOnceWith('grantAllowance', {
      agent: 'a2',
      capability: 'write',
      scope: 'session',
      session: id('s1'),
    })
  })

  it('grants nothing for an approval that carries no capability, even when asked for a standing scope', async () => {
    const bench = await setup({})
    const act = vi.fn(async () => undefined)
    bench.ctx.provide('workspaceStore', { all: () => [{ id: 'w1', sessionId: 's1', agent: 'a1' }], act } as never)
    const sink = new PendingApproval(id('s1'), { toolName: 'mcp__crm__send_email', actorName: 'Scout' })
    await bench.injected().applyScopeGrant!(sink, 'always')
    await bench.injected().applyScopeGrant!(sink, 'session')
    expect(act).not.toHaveBeenCalled()
  })

  it('hides standing buttons and grants nothing when freshApproval is true even if capability is set', async () => {
    const bench = await setup({})
    const act = vi.fn(async () => undefined)
    bench.ctx.provide('workspaceStore', { all: () => [{ id: 'w1', sessionId: 's1', agent: 'a1' }], act } as never)
    const fresh = new PendingApproval(id('s1'), {
      toolName: 'web_fetch', capability: 'web_fetch', pluginId: '@moonweaveai/orsus-tool-web', actorName: 'Scout', freshApproval: true,
    })
    render(<ApprovalPanel {...panelProps(fresh, {})} />)
    expect(screen.queryByRole('button', { name: 'allowSession' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'allowAlways' })).toBeNull()
    await bench.injected().applyScopeGrant!(fresh, 'always')
    await bench.injected().applyScopeGrant!(fresh, 'session')
    expect(act).not.toHaveBeenCalled()
    fresh.abort(new Error('test cleanup'))
    await fresh.result.catch(() => {})
  })

  it('does nothing when no agent matches', async () => {
    const bench = await setup({})
    const act = vi.fn(async () => undefined)
    bench.ctx.provide('workspaceStore', { all: () => [], act } as never)
    await bench.injected().applyScopeGrant!(new PendingApproval(id('s1'), { toolName: 'write' }), 'session')
    expect(act).not.toHaveBeenCalled()
  })

  it('swallows store failures', async () => {
    const bench = await setup({})
    const act = vi.fn(async () => { throw new Error('store down') })
    bench.ctx.provide('workspaceStore', { all: () => [{ id: 'w1', sessionId: 's1', agent: 'a1' }], act } as never)
    await expect(bench.injected().applyScopeGrant!(pending(), 'session')).resolves.toBeUndefined()
    expect(act).toHaveBeenCalledOnce()
  })
})
