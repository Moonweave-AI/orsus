import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { TeamPanel, type TeamPanelInjected } from '../src/client/TeamPanel.tsx'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'

const SESSION = 'team-session' as SessionId
const CHILD = 'team-child' as SessionId

/** Narrows a slot entry's injected record to the Team panel's actions. */
function isTeamPanelInjected(value: Record<string, unknown>): value is Record<string, unknown> & TeamPanelInjected {
  return typeof value['setOpen'] === 'function' && typeof value['openTeammate'] === 'function' && 'hooks' in value
}

async function bench(options: { addressed?: boolean } = {}) {
  const ctx = new Context()
  const navigation: unknown[] = []
  let mainSessionId = options.addressed === true ? CHILD : SESSION
  ctx.provide('sessions', {
    binding: (id: SessionId) => options.addressed === true && id === CHILD
      ? { session: { getSnapshot: () => ({
        subagent: {
          address: {
            parentSessionId: SESSION,
            childSessionId: CHILD,
            mode: 'continuable' as const,
          },
        },
      }) } }
      : undefined,
    refreshProjections: (id: SessionId) => {
      navigation.push(['refresh', id])
      return Promise.resolve()
    },
    retainInfo: (id: SessionId) => ({
      getSnapshot: () => ({
        referenceCount: id === mainSessionId ? 1 : 0,
        retainedBy: id === mainSessionId ? { mainView: 1 } : {},
      }),
      subscribe: () => () => {},
    }),
  })
  ctx.provide('remote', { $mount: async () => async () => undefined } as never)
  ctx.provide('uiWorkspace', {
    openSession: (target: unknown) => { navigation.push(['open', target]) },
  } as never)
  ctx.provide('conversation', {})
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry).await()
  const collapseHeader = ctx.slots.register({
    name: 'root',
    children: { 'conversation.session.header.actions': { kind: 'list', scope: 'session' } },
  } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const entry = () => ctx.slots.entries('conversation.session.header.actions')
    .find(candidate => candidate.component === TeamPanel)
  const actions = (): TeamPanelInjected => {
    const injected = entry()!.inject!()
    if (!isTeamPanelInjected(injected)) throw new Error('The Team panel entry injected an unexpected value.')
    return injected
  }
  return {
    ctx,
    fiber,
    navigation,
    entry,
    actions,
    collapseHeader,
    select: (sessionId: SessionId) => { mainSessionId = sessionId },
  }
}

describe('ui-team browser plugin', () => {
  it('registers one disposable panel host with no header button without a Team Remote namespace', async () => {
    const b = await bench()
    expect(inject).toEqual(['sessions', 'uiWorkspace', 'slots', 'locale', 'remote'])
    expect(b.entry()).toMatchObject({
      options: { id: 'agent-team', order: -20 },
      locale: 'agent-team',
    })
    const t = b.ctx.locale.bind('agent-team')
    expect(t('trigger')).toBe('Agent Team')

    expect(b.navigation).toEqual([])

    await b.fiber.dispose()
    expect(b.entry()).toBeUndefined()
    expect(t('empty')).toBe('empty')
  })

  it('opens the panel from a palette command and exposes no other launcher', async () => {
    const b = await bench()
    const providers: (() => readonly { id: string; title: string; onSelect(): void }[])[] = []
    const dispose = vi.fn()
    b.ctx.provide('commandPalette', { registerProvider: (provider: (typeof providers)[number]) => { providers.push(provider); return dispose } } as never)
    await Promise.resolve()
    const [item] = providers[0]!()
    expect(item).toMatchObject({ id: 'command:agent-team', title: 'Agent Team' })
    expect(b.actions().hooks.open.getSnapshot()).toBe(false)
    item!.onSelect()
    expect(b.actions().hooks.open.getSnapshot()).toBe(true)
    b.actions().setOpen(false)
    expect(b.actions().hooks.open.getSnapshot()).toBe(false)
    await b.fiber.dispose()
    expect(dispose).toHaveBeenCalled()
  })

  it('opens a continuable teammate address without touching the parent catalog', async () => {
    const b = await bench()
    b.actions().openTeammate(SESSION, CHILD)
    expect(b.navigation).toEqual([
      ['open', { parentSessionId: SESSION, childSessionId: CHILD, mode: 'continuable' }],
    ])
  })

  it('routes teammate navigation from an addressed teammate conversation back through its Lead', async () => {
    const b = await bench({ addressed: true })
    b.actions().openTeammate(CHILD, CHILD)
    expect(b.navigation).toEqual([
      ['open', { parentSessionId: SESSION, childSessionId: CHILD, mode: 'continuable' }],
    ])
  })

  it('opens the Lead from an addressed teammate conversation', async () => {
    const b = await bench({ addressed: true })
    b.actions().openTeammate(CHILD, SESSION)
    expect(b.navigation).toEqual([['open', SESSION]])
  })

  it('does not open a teammate from a conversation outside the main view', async () => {
    const b = await bench()
    b.select('other-session' as SessionId)
    b.actions().openTeammate(SESSION, CHILD)
    expect(b.navigation).toEqual([])
  })

  it('re-registers after the conversation header slot is collapsed and declared again', async () => {
    const b = await bench()
    expect(b.entry()).toBeDefined()
    b.collapseHeader()
    expect(b.entry()).toBeUndefined()
    b.ctx.slots.register({
      name: 'root',
      children: { 'conversation.session.header.actions': { kind: 'list', scope: 'session' } },
    } as never, () => null)
    await Promise.resolve()
    expect(b.entry()).toBeDefined()
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
