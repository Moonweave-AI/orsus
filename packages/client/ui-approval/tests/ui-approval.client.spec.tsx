// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createScope, scopeOf } from '@moonweaveai/orsus-api-session-controller/client'
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { ApprovalPanel } from '../src/client/ApprovalPanel.tsx'
import { ApprovalResolvedRow } from '../src/client/ApprovalResolvedRow.tsx'
import { ResolvedApprovals } from '../src/client/resolved-approvals.ts'
import type { ApprovalComposerProps, ApprovalInjected } from '../src/client/contract/slots.ts'
import { PendingApproval } from '../src/client/contract/slots.ts'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'

type ApprovalListener = (
  this: Context,
  request: {
    toolName: string
    callId?: string
    reason?: string
    displayReason?: PendingApproval['displayReason']
    signal?: AbortSignal
  },
  next: () => Promise<'unavailable'>,
) => Promise<unknown>

interface FixedCommand {
  id: string
  keys: readonly string[]
  bindings: readonly unknown[]
  label(): string
}

interface DockRegistration {
  options: {
    name: string
    id: string
    inject(): {
      hooks: { resolvedApprovals: { getSnapshot(): ReadonlyMap<SessionId, unknown> } }
      dismiss: (sessionId: SessionId) => void
    }
  }
  component: unknown
}

interface PluginBench {
  readonly ctx: Context
  readonly listener: ApprovalListener
  readonly pending: { getSnapshot(): readonly PendingApproval[] }
  readonly registerPendingInteraction: ReturnType<typeof vi.fn>
  readonly disposeSlot: ReturnType<typeof vi.fn>
  readonly disposeLocale: ReturnType<typeof vi.fn>
  readonly register: ReturnType<typeof vi.fn>
  readonly injectSlot: ReturnType<typeof vi.fn>
  readonly dock: () => DockRegistration
  readonly registerFixed: ReturnType<typeof vi.fn>
  releasePending(): Promise<void>
  registration(): {
    options: {
      select(props: { pendingInteraction: PendingApproval | undefined }): PendingApproval | null
      inject(): ApprovalInjected
    }
    component: unknown
  }
}

async function setupPlugin(): Promise<PluginBench> {
  const ctx = new Context()
  let listener: ApprovalListener | undefined
  let registration: {
    options: {
      select(props: { pendingInteraction: PendingApproval | undefined }): PendingApproval | null
      inject(): ApprovalInjected
    }
    component: unknown
  } | undefined
  const disposeSlot = vi.fn()
  const disposeLocale = vi.fn()
  const pending = new Map<PendingApproval, () => Promise<void>>()
  const registerPendingInteraction = vi.fn((_precedence: (value: PendingApproval) => number) => (
    value: PendingApproval,
    delegate: () => Promise<void>,
  ) => {
    _precedence(value)
    pending.set(value, delegate)
    return () => { pending.delete(value) }
  })
  let dock: DockRegistration | undefined
  const register = vi.fn((
    options: NonNullable<typeof registration>['options'] & DockRegistration['options'],
    component: unknown,
  ) => {
    if (options.name === 'conversation.composer.dock') dock = { options, component }
    else registration = { options, component }
    return disposeSlot
  })
  const injectSlot = vi.fn((_name: string, mount: () => () => void) => {
    const dispose = ctx.effect(() => mount())
    return () => { void dispose() }
  })
  ctx.provide('remote', {
    $on: (_event: string, callback: ApprovalListener) => {
      listener = callback
      return () => {}
    },
  } as never)
  const registerFixed = vi.fn((_command: FixedCommand) => () => {})
  ctx.provide('shortcuts', { registerFixed, describeBinding: () => ({ keys: ['Mod', 'Enter'] }) } as never)
  ctx.provide('sessions', { scopeOf } as never)
  ctx.provide('uiSession', { registerPendingInteraction } as never)
  ctx.provide('slots', { inject: injectSlot, register } as never)
  ctx.provide('locale', {
    register: vi.fn(() => disposeLocale),
    bind: () => (key: string) => key === 'allowOnce' ? 'Allow once' : 'Reject',
    resolveText: (reason: NonNullable<PendingApproval['displayReason']>) => reason.en,
  } as never)

  const fiber = ctx.plugin({ apply })
  await fiber.await()
  if (listener === undefined) throw new Error('approval listener was not registered')
  return {
    ctx,
    listener,
    pending: { getSnapshot: () => [...pending.keys()] },
    registerPendingInteraction,
    disposeSlot,
    disposeLocale,
    register,
    injectSlot,
    async releasePending() {
      const delegates = [...pending.values()]
      pending.clear()
      await Promise.allSettled(delegates.map(delegate => delegate()))
    },
    registerFixed,
    dock: () => {
      if (dock === undefined) throw new Error('approval dock row was not registered')
      return dock
    },
    registration: () => {
      if (registration === undefined) throw new Error('approval slot was not registered')
      return registration
    },
  }
}

const id = (value: string): SessionId => value as SessionId

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PendingApproval', () => {
  it('resolves once, removes its abort listener, and ignores later abort cleanup', async () => {
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const pending = new PendingApproval(id('s1'), {
      toolName: 'bash',
      callId: 'call-1' as ToolCallId,
      reason: 'needs access',
      signal: controller.signal,
    })

    await pending.answer('allowed-once')

    await expect(pending.result).resolves.toBe('allowed-once')
    expect(pending.sessionId).toBe(id('s1'))
    expect(pending.toolName).toBe('bash')
    expect(pending.callId).toBe('call-1')
    expect(pending.reason).toBe('needs access')
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(() => { pending.abort(new Error('late')) }).not.toThrow()
    expect(() => { pending.delegate() }).not.toThrow()
    await expect(pending.answer('rejected')).rejects.toThrow(/already settled/)
  })

  it('rejects with an already-aborted signal reason', async () => {
    const controller = new AbortController()
    const reason = new Error('host cancelled')
    controller.abort(reason)

    const pending = new PendingApproval(id('s1'), {
      toolName: 'read',
      signal: controller.signal,
    })

    await expect(pending.result).rejects.toBe(reason)
  })

  it('uses a stable fallback when an abort signal supplies no reason', async () => {
    const signal = {
      aborted: true,
      reason: undefined,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as AbortSignal

    const pending = new PendingApproval(id('s1'), { toolName: 'read', signal })

    await expect(pending.result).rejects.toThrow('approval request was aborted')
  })

  it('rejects an unanswered request explicitly without an AbortSignal', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'write' })
    const reason = new Error('scope released')

    pending.abort(reason)

    await expect(pending.result).rejects.toBe(reason)
  })

  it('wraps a non-Error answer settlement failure with its cause', async () => {
    const failure = 'resolve failed'
    const completion = Promise.withResolvers<'allowed-once' | 'rejected'>()
    const withResolvers = vi.spyOn(Promise, 'withResolvers').mockImplementationOnce(() => ({
      promise: completion.promise,
      resolve: () => { throw failure },
      reject: completion.reject,
    }))
    const pending = new PendingApproval(id('s1'), { toolName: 'write' })
    withResolvers.mockRestore()

    const settlement = await pending.answer('allowed-once').catch((error: unknown) => error)

    expect(settlement).toBeInstanceOf(Error)
    expect(settlement).toMatchObject({
      message: 'pending approval settlement failed',
      cause: failure,
    })
    completion.resolve('allowed-once')
    await expect(pending.result).resolves.toBe('allowed-once')
  })
})

describe('approval Remote Event consumer', () => {
  it('delegates an event that has no Agent scope', async () => {
    const bench = await setupPlugin()
    const next = vi.fn(() => Promise.resolve<'unavailable'>('unavailable'))

    await expect(bench.listener.call(bench.ctx, { toolName: 'bash' }, next))
      .resolves.toBe('unavailable')
    expect(next).toHaveBeenCalledOnce()
    expect(bench.pending.getSnapshot()).toEqual([])
    expect(bench.register).toHaveBeenCalledTimes(2)
  })

  it('publishes one scoped takeover, returns the answer, and keeps stable registrations', async () => {
    const bench = await setupPlugin()
    const scope = createScope(bench.ctx, id('s1'))
    await scope.fiber.await()
    const controller = new AbortController()
    const next = vi.fn(() => Promise.resolve<'unavailable'>('unavailable'))
    const result = bench.listener.call(scope.ctx, {
      toolName: 'bash',
      callId: 'call-1',
      reason: 'needs access',
      displayReason: { en: 'Display reason', zh: '展示原因' },
      signal: controller.signal,
    }, next)
    const pending = bench.pending.getSnapshot()[0]!
    const { options, component } = bench.registration()

    expect(component).toBe(ApprovalPanel)
    expect(pending.displayReason).toEqual({ en: 'Display reason', zh: '展示原因' })
    expect(options.inject().resolveReason(pending.displayReason!)).toBe('Display reason')
    expect(options.select({ pendingInteraction: undefined })).toBeNull()
    expect(options.select({ pendingInteraction: pending })).toBe(pending)
    expect(pending).toMatchObject({
      kind: 'approval',
      sessionId: id('s1'),
      toolName: 'bash',
      callId: 'call-1',
      reason: 'needs access',
    })

    await pending.answer('allowed-once')

    await expect(result).resolves.toBe('allowed-once')
    expect(next).not.toHaveBeenCalled()
    expect(bench.pending.getSnapshot()).toEqual([])
    expect(bench.register).toHaveBeenCalledTimes(2)
    expect(bench.disposeSlot).not.toHaveBeenCalled()
    await scope.fiber.dispose()
  })

  it('propagates request cancellation after removing the pending object', async () => {
    const bench = await setupPlugin()
    const scope = createScope(bench.ctx, id('s1'))
    await scope.fiber.await()
    const controller = new AbortController()
    const reason = new Error('cancelled by host')
    const result = bench.listener.call(scope.ctx, {
      toolName: 'bash',
      signal: controller.signal,
    }, () => Promise.resolve('unavailable'))
    expect(bench.pending.getSnapshot()).toHaveLength(1)

    controller.abort(reason)

    await expect(result).rejects.toBe(reason)
    expect(bench.pending.getSnapshot()).toEqual([])
    expect(bench.disposeSlot).not.toHaveBeenCalled()
    await scope.fiber.dispose()
  })

  it('delegates an active request when its interaction domain unloads', async () => {
    const bench = await setupPlugin()
    const scope = createScope(bench.ctx, id('s1'))
    await scope.fiber.await()
    const next = vi.fn(() => Promise.resolve<'unavailable'>('unavailable'))
    const result = bench.listener.call(scope.ctx, { toolName: 'bash' }, next)
    expect(bench.pending.getSnapshot()).toHaveLength(1)

    await bench.releasePending()

    await expect(result).resolves.toBe('unavailable')
    expect(next).toHaveBeenCalledOnce()
    expect(bench.pending.getSnapshot()).toEqual([])
    await scope.fiber.dispose()
  })

  it('publishes a scoped request without optional request metadata', async () => {
    const bench = await setupPlugin()
    const scope = createScope(bench.ctx, id('s1'))
    await scope.fiber.await()
    const result = bench.listener.call(scope.ctx, { toolName: 'read' }, () => Promise.resolve('unavailable'))
    const pending = bench.pending.getSnapshot()[0]!

    await pending.answer('rejected')

    await expect(result).resolves.toBe('rejected')
    expect(pending).toMatchObject({ toolName: 'read' })
    expect(pending.callId).toBeUndefined()
    expect(pending.reason).toBeUndefined()
    await scope.fiber.dispose()
  })

  it('removes stable registrations with the plugin lifetime', async () => {
    const bench = await setupPlugin()
    await bench.ctx.fiber.dispose()
    expect(bench.disposeSlot).toHaveBeenCalledTimes(2)
    expect(bench.disposeLocale).toHaveBeenCalledOnce()
  })

  it('recovers live pending approvals on session attach and settles through resolvePendingApproval', async () => {
    const ctx = new Context()
    const pending = new Map<PendingApproval, () => Promise<void>>()
    let listListener: (() => void) | undefined
    const pendingApprovals = vi.fn(async (sessionId: SessionId) => ({
      ok: true as const,
      value: sessionId === id('s-recover')
        ? [{
          requestId: 'req-42',
          sessionId: id('s-child'),
          rootSessionId: id('s-recover'),
          toolName: 'bash',
          callId: 'call-42' as ToolCallId,
          reason: 'run migration',
        }]
        : [],
    }))
    const resolvePendingApproval = vi.fn(async () => ({ ok: true as const, value: true }))
    ctx.provide('remote', {
      $on: () => () => {},
      permissionPresets: { pendingApprovals, resolvePendingApproval },
    } as never)
    ctx.provide('shortcuts', { registerFixed: vi.fn(() => () => {}), describeBinding: () => ({ keys: ['Mod', 'Enter'] }) } as never)
    ctx.provide('sessions', {
      scopeOf,
      list: {
        getSnapshot: () => ({ byId: { 's-recover': { id: id('s-recover') } } }),
        subscribe: (cb: () => void) => { listListener = cb; return () => {} },
      },
      binding: (sessionId: SessionId) => sessionId === id('s-recover')
        ? {
          session: {
            projections: {
              faceOf: () => ({
                getSnapshot: () => ({ openApprovals: 1 }),
                subscribe: () => () => {},
              }),
            },
          },
        }
        : undefined,
    } as never)
    ctx.provide('uiSession', {
      registerPendingInteraction: () => (value: PendingApproval, delegate: () => Promise<void>) => {
        pending.set(value, delegate)
        return () => { pending.delete(value) }
      },
    } as never)
    ctx.provide('slots', {
      inject: (_name: string, mount: () => () => void) => {
        const dispose = ctx.effect(() => mount())
        return () => { void dispose() }
      },
      register: vi.fn(() => () => {}),
    } as never)
    ctx.provide('locale', {
      register: vi.fn(() => () => {}),
      bind: () => (key: string) => key,
      resolveText: (reason: NonNullable<PendingApproval['displayReason']>) => reason.en,
    } as never)

    const fiber = ctx.plugin({ apply })
    await fiber.await()
    listListener?.()
    await waitFor(() => { expect(pending.size).toBe(1) })
    const [card] = [...pending.keys()]
    expect(card).toMatchObject({ sessionId: id('s-recover'), toolName: 'bash', callId: 'call-42', reason: 'run migration' })

    await card!.answer('allowed-once')
    expect(resolvePendingApproval).toHaveBeenCalledWith('req-42', 'allowed-once')
    await waitFor(() => { expect(pending.size).toBe(0) })
    await ctx.fiber.dispose()
  })
})

function panelProps(
  pending: PendingApproval,
  renderSlot: ApprovalComposerProps['renderSlot'] = vi.fn(() => null),
  applyScopeGrant?: ApprovalComposerProps['applyScopeGrant'],
): ApprovalComposerProps {
  const messages: Record<string, string> = {
    waiting: 'Waiting',
    'detail.aria': 'Approval details',
    escalation: `Tool ${pending.toolName} asks`,
    agentActor: 'Agent',
    plugin: 'Plugin',
    scope: 'Approval scope',
    'scope.once': 'This request only',
    'key.escape': 'Esc',
    'key.enter': '↵',
    'key.commandEnter': '⌘↵',
    'risk.critical': 'Critical risk',
    'risk.high': 'High risk',
    'risk.medium': 'Medium risk',
    'risk.low': 'Low risk',
    riskTier: 'T{tier}',
    impactScope: 'Impact scope',
    matchedRule: 'Matched rule',
    'what.commands': 'Runs a command.',
    'what.files': 'Changes files.',
    'what.network': 'Reads the internet.',
    'what.other': 'Uses a tool.',
    reject: 'Reject',
    allowOnce: 'Allow once',
    allowSession: 'Allow for session',
    allowAlways: 'Always allow',
    details: 'Details',
    hideDetails: 'Hide details',
    queueCount: '{current} / {total}',
  }
  return {
    matched: pending,
    renderSlot,
    resolveReason: (reason: NonNullable<PendingApproval['displayReason']>) => reason.en,
    ...(applyScopeGrant === undefined ? {} : { applyScopeGrant }),
    t: (key: string, params?: Record<string, string | number>) =>
      (messages[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? '')),
  } as ApprovalComposerProps
}

describe('ApprovalPanel', () => {
  it('renders fallback copy without detail and returns rejection', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'bash' })
    const props = panelProps(pending)
    render(<ApprovalPanel {...props} />)

    expect(screen.getByRole('alertdialog', { name: 'Tool bash asks' })).toBeTruthy()
    expect(screen.getByText('Agent')).toBeTruthy()
    expect(screen.getByText('Runs a command.')).toBeTruthy()
    expect(props.renderSlot).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Reject|拒绝/ }))

    expect(document.querySelector('[data-approval-key]')?.getAttribute('aria-busy')).toBe('true')
    await expect(pending.result).resolves.toBe('rejected')
  })

  it('renders real actorName, compact preview by default, expands details on toggle, and returns allow-once', async () => {
    const pending = new PendingApproval(id('s1'), {
      toolName: 'bash',
      callId: 'call-1' as ToolCallId,
      reason: 'Run this exact command',
      actorName: 'Scout',
      pluginId: '@moonweaveai/orsus-tool-bash',
    })
    const renderSlot = vi.fn(() => <code>pnpm test</code>)
    render(<ApprovalPanel {...panelProps(pending, renderSlot)} pendingCount={() => 3} />)

    expect(screen.getByText('Scout')).toBeTruthy()
    expect(screen.queryByText('Atlas')).toBeNull()
    expect(screen.getByText('1 / 3')).toBeTruthy()
    expect(screen.getByText('Run this exact command')).toBeTruthy()
    expect(screen.getByText('pnpm test')).toBeTruthy()
    expect(document.querySelector('[data-approval-details]')).toBeNull()
    expect(renderSlot).toHaveBeenCalledWith('conversation.approval.detail', {
      callId: 'call-1',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(document.querySelector('[data-approval-details]')).toBeTruthy()
    expect(screen.getByText('@moonweaveai/orsus-tool-bash')).toBeTruthy()
    expect(screen.getByText('This request only')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide details' }))
    expect(document.querySelector('[data-approval-details]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Allow once|允许一次/ }))
    expect(document.querySelector('[data-approval-key]')?.getAttribute('aria-busy')).toBe('true')

    await expect(pending.result).resolves.toBe('allowed-once')
  })

  it('persists session and always scope grants before resolving allowed-once', async () => {
    for (const [scope, buttonName] of [['session', /Allow for session/], ['always', /Always allow/]] as const) {
      const pending = new PendingApproval(id('s1'), {
        toolName: 'write',
        actorName: 'Scout',
        pluginId: '@moonweaveai/orsus-tool-fs',
        capability: 'write',
      })
      const applyScopeGrant = vi.fn(async () => {})
      const view = render(<ApprovalPanel {...panelProps(pending, vi.fn(() => null), applyScopeGrant)} />)
      fireEvent.click(screen.getByRole('button', { name: buttonName }))
      await expect(pending.result).resolves.toBe('allowed-once')
      expect(applyScopeGrant).toHaveBeenCalledWith(pending, scope)
      view.unmount()
    }
  })

  it('keeps the audit reason intact and follows the UI language for presentation copy', () => {
    const pending = new PendingApproval(id('s1'), {
      toolName: 'bash',
      reason: 'audit reason',
      displayReason: { en: 'English explanation', zh: '中文说明' },
    })
    const props = panelProps(pending)
    const view = render(<ApprovalPanel {...props} />)
    expect(screen.getByText('English explanation')).toBeTruthy()
    expect(screen.queryByText('audit reason')).toBeNull()
    view.rerender(<ApprovalPanel {...props} resolveReason={reason => reason['zh']!} />)
    expect(screen.getByText('中文说明')).toBeTruthy()
    expect(pending.reason).toBe('audit reason')
  })

  it.each([['Enter', 'Enter', 'allowed-once'], ['d', 'KeyD', 'rejected']] as const)(
    'answers the focused container with %s through the pending request', async (key, code, outcome) => {
      const pending = new PendingApproval(id('s1'), { toolName: 'bash' })
      render(<ApprovalPanel {...panelProps(pending)} />)
      const dialog = screen.getByRole('alertdialog', { name: 'Tool bash asks' })
      dialog.focus()
      const bubbled = vi.fn()
      window.addEventListener('keydown', bubbled)
      try {
        fireEvent.keyDown(dialog, { key, code, metaKey: key === 'Enter' })
        await expect(pending.result).resolves.toBe(outcome)
        expect(bubbled).not.toHaveBeenCalled()
        expect(pending.answerable).toBe(false)
      } finally { window.removeEventListener('keydown', bubbled) }
    },
  )

  it('never denies on Escape and approves with Ctrl+Enter', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'bash' })
    render(<ApprovalPanel {...panelProps(pending)} />)
    const dialog = screen.getByRole('alertdialog', { name: 'Tool bash asks' })
    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(pending.answerable).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter' })
    expect(pending.answerable).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', ctrlKey: true })
    await expect(pending.result).resolves.toBe('allowed-once')
  })

  it.each([['bash', /High risk|高风险/], ['edit', /Medium risk|中风险/], ['web_fetch', /Medium risk|中风险/], ['read', /Low risk|低风险/], ['terminal_open', /High risk|高风险/]])(
    'labels %s requests with the %s badge', (toolName, badge) => {
      render(<ApprovalPanel {...panelProps(new PendingApproval(id('s1'), { toolName }))} />)
      expect(screen.getByText(badge)).toBeTruthy()
    },
  )

  it('leaves button Enter to its native click and rejects from the reject button', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'bash' })
    render(<ApprovalPanel {...panelProps(pending)} />)
    const reject = screen.getByRole('button', { name: /Reject|拒绝/ })
    reject.focus()
    expect(fireEvent.keyDown(reject, { key: 'Enter', code: 'Enter' })).toBe(true)
    expect(pending.answerable).toBe(true)
    fireEvent.click(reject)
    await expect(pending.result).resolves.toBe('rejected')
  })

  it('ignores unowned input, modified keys, repeats and IME candidate keys', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'bash', callId: 'call-1' as ToolCallId })
    const renderSlot = () => <input aria-label="Approval input" />
    render(<><button type="button">Another action</button><ApprovalPanel {...panelProps(pending, renderSlot)} /></>)
    const dialog = screen.getByRole('alertdialog', { name: 'Tool bash asks' })
    expect(document.activeElement).toBe(dialog)
    screen.getByRole('button', { name: 'Another action' }).focus()
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true })
    expect(pending.answerable).toBe(true)
    const input = screen.getByRole('textbox', { name: 'Approval input' })
    input.focus()
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', metaKey: true })
    fireEvent.keyDown(input, { key: 'd', code: 'KeyD' })
    dialog.focus()
    expect(fireEvent.keyDown(dialog, { key: 'Tab', code: 'Tab' })).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', shiftKey: true, metaKey: true })
    fireEvent.keyDown(dialog, { key: 'd', code: 'KeyD', repeat: true })
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true, isComposing: true })
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true, keyCode: 229 })
    fireEvent.compositionStart(dialog)
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true })
    fireEvent.compositionEnd(dialog)
    fireEvent.keyDown(dialog, { key: 'd', code: 'KeyD' })
    expect(pending.answerable).toBe(true)
    fireEvent.keyUp(dialog, { key: 'd', code: 'KeyD' })
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true })
    await expect(pending.result).resolves.toBe('allowed-once')
  })

  it('locks keyboard and click submissions synchronously while the answer is pending', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'bash' })
    const gate = Promise.withResolvers<undefined>()
    const answer = vi.spyOn(pending, 'answer').mockImplementation(() => gate.promise)
    render(<ApprovalPanel {...panelProps(pending)} />)
    const dialog = screen.getByRole('alertdialog', { name: 'Tool bash asks' })
    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true })
    fireEvent.keyDown(dialog, { key: 'd', code: 'KeyD' })
    expect(answer).toHaveBeenCalledExactlyOnceWith('allowed-once')
    await act(async () => { gate.resolve(undefined); await gate.promise })
    pending.abort(new Error('test cleanup'))
    await pending.result.catch(() => {})
  })

  it('does not settle an aborted request or let its late rejection unlock its replacement', async () => {
    const first = new PendingApproval(id('s1'), { toolName: 'bash' })
    const gate = Promise.withResolvers<undefined>()
    vi.spyOn(first, 'answer').mockImplementation(() => gate.promise)
    const view = render(<ApprovalPanel {...panelProps(first)} />)
    let dialog = screen.getByRole('alertdialog', { name: 'Tool bash asks' })
    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true })
    first.abort(new Error('request withdrawn'))
    await first.result.catch(() => {})
    const second = new PendingApproval(id('s1'), { toolName: 'read' })
    view.rerender(<ApprovalPanel {...panelProps(second)} />)
    await act(async () => { gate.reject(new Error('late transport failure')); await gate.promise.catch(() => {}) })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Reject|拒绝/ }).disabled).toBe(false)
    second.abort(new Error('request withdrawn'))
    await second.result.catch(() => {})
    const answer = vi.spyOn(second, 'answer')
    dialog = screen.getByRole('alertdialog', { name: 'Tool read asks' })
    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: /Reject|拒绝/ }))
    expect(answer).not.toHaveBeenCalled()
  })

  it('re-enables actions when answering fails', async () => {
    const pending = new PendingApproval(id('s1'), { toolName: 'bash' })
    vi.spyOn(pending, 'answer').mockRejectedValue(new Error('transport closed'))
    render(<ApprovalPanel {...panelProps(pending)} />)

    fireEvent.click(screen.getByRole('button', { name: /Allow once|允许一次/ }))
    await waitFor(() => {
      expect(document.querySelector('[data-approval-key]')?.getAttribute('aria-busy')).toBe('false')
    })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Allow once|允许一次/ }).disabled).toBe(false)
    pending.abort(new Error('test cleanup'))
    await pending.result.catch(() => {})
  })
})

describe('package entries', () => {
  it('declares its service edges and keeps the Host half inert', () => {
    expect(inject).toEqual(['sessions', 'remote', 'uiSession', 'slots', 'locale'])
    expect(() => { nodeApply() }).not.toThrow()
  })
})

describe('approval shortcuts', () => {
  it('reserves Cmd/Ctrl+Enter to allow and D to reject', async () => {
    const bench = await setupPlugin()
    await waitFor(() => { expect(bench.registerFixed).toHaveBeenCalledTimes(2) })
    const commands = bench.registerFixed.mock.calls.map(([command]) => command as FixedCommand)
    expect(commands.map(command => command.id)).toEqual(['approval.allow', 'approval.reject'])
    expect(commands[0]).toMatchObject({ keys: ['Mod', 'Enter'], bindings: [{ code: 'Enter', modifiers: ['primary'] }] })
    expect(commands[1]).toMatchObject({ keys: ['D'], bindings: [{ code: 'KeyD', modifiers: [] }] })
    expect(commands.map(command => command.label())).toEqual(['Allow once', 'Reject'])
  })
})

describe('resolved approval row', () => {
  it('records the answered decision per Session and dismisses it', async () => {
    const bench = await setupPlugin()
    const scope = createScope(bench.ctx, id('s1'))
    await scope.fiber.await()
    const result = bench.listener.call(scope.ctx, { toolName: 'bash' }, () => Promise.resolve('unavailable'))
    await bench.pending.getSnapshot()[0]!.answer('allowed-once')
    await result
    const { hooks, dismiss } = bench.dock().options.inject()
    expect(hooks.resolvedApprovals.getSnapshot().get(id('s1'))).toMatchObject({ toolName: 'bash', outcome: 'allowed-once' })
    dismiss(id('s1'))
    expect(hooks.resolvedApprovals.getSnapshot().has(id('s1'))).toBe(false)
    dismiss(id('s1'))
    await scope.fiber.dispose()
  })

  it('does not record a delegated request', async () => {
    const bench = await setupPlugin()
    const scope = createScope(bench.ctx, id('s1'))
    await scope.fiber.await()
    const result = bench.listener.call(scope.ctx, { toolName: 'bash' }, () => Promise.resolve('unavailable'))
    await bench.releasePending()
    await result
    expect(bench.dock().options.inject().hooks.resolvedApprovals.getSnapshot().size).toBe(0)
    await scope.fiber.dispose()
  })

  it.each([['allowed-once', 'Allowed bash at'], ['rejected', 'Rejected bash at']] as const)(
    'renders the %s fold with its time and dismisses it', (outcome, text) => {
      const store = new ResolvedApprovals()
      const seen: unknown[] = []
      store.subscribe(() => { seen.push(true) })
      const dismiss = vi.fn((sessionId: SessionId) => { store.dismiss(sessionId) })
      const t = ((key: string, vars?: Record<string, unknown>) => key === 'resolved.dismiss' ? 'Dismiss'
        : `${key === 'resolved.allowed' ? 'Allowed' : 'Rejected'} ${String(vars?.toolName)} at ${String(vars?.time)}`) as never
      const useResolved = ((selector: (map: ReturnType<typeof store.getSnapshot>) => unknown) =>
        useSyncExternalStore(store.subscribe, () => selector(store.getSnapshot()))) as never
      const view = render(<ApprovalResolvedRow sessionId={id('s1')} useResolvedApprovals={useResolved} dismiss={dismiss} t={t} />)
      expect(view.container.firstChild).toBeNull()
      act(() => { store.record(id('s1'), { key: 'k', toolName: 'bash', outcome, time: 0 }) })
      expect(view.getByRole('status').textContent).toContain(text)
      fireEvent.click(view.getByRole('button', { name: 'Dismiss' }))
      expect(dismiss).toHaveBeenCalledWith(id('s1'))
      expect(view.container.firstChild).toBeNull()
      expect(seen).toHaveLength(2)
    },
  )

  it('preserves server riskTier/riskLevel/riskReason/impactScope/matchedRule/agentId, renders PersonAvatar, and submits Work Session scopes atomically', async () => {
    const pending = new PendingApproval(id('s-work'), {
      requestId: 'req-work-1',
      toolName: 'bash',
      capability: 'bash',
      actorName: 'Ada',
      agentId: 'resident-ada',
      riskTier: 2,
      riskLevel: 'medium',
      riskReason: 'Installs external dependency lodash',
      impactScope: 'package-install',
      matchedRule: 'tier2:package-install',
    })
    const props = panelProps(pending)
    const view = render(<ApprovalPanel {...props} />)

    // Uses server-provided riskLevel (`medium`) instead of fallback `classifyApproval('bash')` (`high`).
    const card = view.container.querySelector('section[data-risk]')
    expect(card?.getAttribute('data-risk')).toBe('medium')
    expect(view.container.querySelector('[data-runtime-permission="true"]')).toBeTruthy()
    expect(screen.getByText('T2')).toBeTruthy()
    expect(screen.getByText('Medium risk')).toBeTruthy()
    expect(screen.getByText('Installs external dependency lodash')).toBeTruthy()

    // Details expand to show impactScope and matchedRule.
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByText('package-install')).toBeTruthy()
    expect(screen.getByText('tier2:package-install')).toBeTruthy()

    // Clicking "Allow for session" resolves decision with atomic `'session'` scope even without workspaceStore!
    fireEvent.click(screen.getByRole('button', { name: 'Allow for session' }))
    await expect(pending.decision).resolves.toEqual({ outcome: 'allowed-once', scope: 'session' })
    expect(pending.scope).toBe('session')
  })

  it('forwards session and always scopes through resolvePendingApproval on Work Sessions without agentId', async () => {
    const ctx = new Context()
    const pending = new Map<PendingApproval, () => Promise<void>>()
    const resolvePendingApproval = vi.fn(async () => ({ ok: true as const, value: true }))
    const pendingApprovals = vi.fn(async () => ({
      ok: true as const,
      value: [{
        requestId: 'req-work-always',
        sessionId: id('s-work-2'),
        rootSessionId: id('s-work-2'),
        toolName: 'bash',
        capability: 'bash',
        riskTier: 2 as const,
        riskLevel: 'medium' as const,
        riskReason: 'Installs package',
        impactScope: 'package-install',
        matchedRule: 'tier2:package-install',
      }],
    }))
    ctx.provide('remote', {
      $on: () => () => {},
      permissionPresets: { pendingApprovals, resolvePendingApproval },
    } as never)
    ctx.provide('shortcuts', { registerFixed: vi.fn(() => () => {}), describeBinding: () => ({ keys: ['Mod', 'Enter'] }) } as never)
    ctx.provide('sessions', {
      scopeOf: () => undefined,
      list: {
        getSnapshot: () => ({ byId: { 's-work-2': { id: id('s-work-2') } } }),
        subscribe: () => () => {},
      },
      binding: () => ({
        session: {
          projections: {
            faceOf: () => ({
              getSnapshot: () => ({ openApprovals: 1 }),
              subscribe: () => () => {},
            }),
          },
        },
      }),
    } as never)
    ctx.provide('uiSession', {
      registerPendingInteraction: () => (value: PendingApproval, delegate: () => Promise<void>) => {
        pending.set(value, delegate)
        return () => { pending.delete(value) }
      },
    } as never)
    ctx.provide('slots', {
      inject: () => () => {},
      register: () => () => {},
    } as never)
    ctx.provide('locale', {
      register: () => () => {},
      bind: () => (key: string) => key,
      resolveText: (reason: { readonly en: string }) => reason.en,
    } as never)

    await ctx.plugin({ name: 'ui-approval-work-scope-test', apply })
    await Promise.resolve()
    await Promise.resolve()

    const active = [...pending.keys()]
    expect(active).toHaveLength(1)
    const recovered = active[0]!
    expect(recovered.riskTier).toBe(2)
    expect(recovered.riskLevel).toBe('medium')
    expect(recovered.impactScope).toBe('package-install')
    expect(recovered.matchedRule).toBe('tier2:package-install')
    expect(recovered.agentId).toBeUndefined()

    await recovered.answer('allowed-once', 'always')
    await Promise.resolve()
    await Promise.resolve()
    expect(resolvePendingApproval).toHaveBeenCalledWith('req-work-always', 'allowed-once', 'always')
    await ctx.fiber.dispose()
  })

  it('keeps medium risk border stroke, weight <= 500, and narrow container reflow in ApprovalPanel.module.css', () => {
    const css = readFileSync(join(process.cwd(), 'packages/client/ui-approval/src/client/ApprovalPanel.module.css'), 'utf8')
    expect(css).toMatch(/\.card\[data-risk='medium'\] \{[^}]*--dsw-elevation-stroke-color:/u)
    expect(css).toContain('@container (max-width: 440px)')
    expect(css).not.toMatch(/font-weight:\s*(?:600|700|800|bold)\b/u)
  })
})
