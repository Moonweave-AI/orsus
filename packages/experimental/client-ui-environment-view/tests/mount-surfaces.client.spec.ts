// @vitest-environment jsdom
/** What the mounted plugin hands each slot: projections, address handling, step records, and the panel's once-only opening. */
import assert from 'node:assert/strict'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SidebarRightTabDefinition } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ComputerDockHeaderChipInjected } from '../src/client/DockChip.tsx'
import type { ComputerUseSettingsInjected } from '../src/client/ComputerUseSettings.tsx'
import type { EnvironmentTabInjected } from '../src/client/EnvironmentTab.tsx'
import type { EnvironmentTargetPillInjected } from '../src/client/EnvironmentTargetPill.tsx'
import type { ComputerDoneStatusInjected, OutcomeCardInjected } from '../src/client/OutcomeCard.tsx'
import type { SignInHandoffBannerInjected } from '../src/client/SignInHandoffBanner.tsx'
import { ENVIRONMENT_ID, ENVIRONMENT_KIND, mountEnvironmentView } from '../src/client/mount.ts'
import { en } from '../src/client/locales.ts'
import { fakeOf, FakeRemote, ok, SESSION } from './support/client-fakes.client.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose()
  localStorage.clear()
  vi.unstubAllGlobals()
})

const SLOTS = {
  'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' },
  'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
  'conversation.composer.location': { kind: 'list', scope: 'session' },
  'conversation.input.dock': { kind: 'list', scope: 'session' },
  'conversation.session.header.actions': { kind: 'list', scope: 'session' },
  'conversation.session.header.status': { kind: 'list', scope: 'session' },
  'conversation.chat.answer': { kind: 'single', scope: 'session' },
  'settings.section': { kind: 'list', scope: 'root' },
}

async function mounted(services: Record<string, unknown> = {}, workspace: Record<string, unknown> = {}) {
  const ctx = new Context()
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount() { return async () => {} }
  }
  new TestRemote()
  const remote = new FakeRemote()
  ctx.provide('remote.environmentView', remote)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const definitions: SidebarRightTabDefinition[] = []
  ctx.provide('sidebarRightTabs', fakeOf<Context['sidebarRightTabs']>({
    register: (definition: SidebarRightTabDefinition) => { definitions.push(definition); return () => {} },
  }))
  const sidebar = {
    mounted: createSnapshotStore<SessionId | undefined>(SESSION),
    openTab: vi.fn(), openTabIn: vi.fn(), openSessionTab: vi.fn(), resolveOrCreateSession: vi.fn(),
  }
  ctx.provide('sidebarRight', fakeOf<Context['sidebarRight']>(sidebar))
  ctx.provide('uiWorkspace', fakeOf<Context['uiWorkspace']>({ openSession: vi.fn(), ...workspace }))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: SLOTS } as never, () => null)
  for (const [name, value] of Object.entries(services)) ctx.provide(name as never, value as never)
  const dispose = await mountEnvironmentView(ctx, { package: '@moonweaveai/orsus-experimental-client-ui-environment-view', descriptors: [] })
  disposers.push(dispose)
  const injected = (slot: keyof typeof SLOTS): unknown => {
    const [entry] = ctx.slots.entries(slot)
    assert(entry !== undefined && typeof entry.inject === 'function')
    return Reflect.apply(entry.inject, undefined, [SESSION])
  }
  return { ctx, remote, sidebar, definitions, injected }
}

/** A Session whose projections read from `faces`. */
const sessionsWith = (faces: Record<string, unknown>, conversation?: unknown) => ({
  binding: () => ({ session: { projections: {
    faceOf: (key: string) => ({ subscribe: () => () => {}, getSnapshot: () => faces[key] }),
  } } }),
  scope: () => ({ get: () => conversation }),
})

describe('what the Session header and conversation read', () => {
  it('reads nothing as done, signed in, or operating while the Client holds no binding of the Session', async () => {
    const b = await mounted()
    const chip = b.injected('conversation.session.header.actions') as ComputerDockHeaderChipInjected
    const done = b.injected('conversation.session.header.status') as ComputerDoneStatusInjected
    const answer = b.injected('conversation.chat.answer') as OutcomeCardInjected
    const card = b.injected('conversation.input.dock') as SignInHandoffBannerInjected
    for (const flag of [chip.hooks.operatesTab, chip.hooks.operatesDesktop, done.hooks.finished, card.hooks.loggedSignIn]) {
      flag.subscribe(() => {})()
      expect(flag.getSnapshot()).toBe(false)
    }
    answer.hooks.doneTurns.subscribe(() => {})()
    expect(answer.hooks.doneTurns.getSnapshot()).toEqual([])
  })

  it('reads how the computer task ended and which computer the Session operates', async () => {
    const faces: Record<string, unknown> = { computerEnding: { ending: 'done', doneTurns: [3] }, computerUse: 'own' }
    const b = await mounted({ sessions: sessionsWith(faces) })
    const chip = b.injected('conversation.session.header.actions') as ComputerDockHeaderChipInjected
    const done = b.injected('conversation.session.header.status') as ComputerDoneStatusInjected
    const answer = b.injected('conversation.chat.answer') as OutcomeCardInjected
    const tab = b.injected('sidebar.right.pane.tab') as EnvironmentTabInjected
    const pill = b.injected('conversation.composer.location') as EnvironmentTargetPillInjected
    const flags = () => [done.hooks.finished, tab.finishedTask, tab.stoppedTask].map(flag => flag?.getSnapshot())
    expect(flags()).toEqual([true, true, false])
    expect(answer.hooks.doneTurns.getSnapshot()).toEqual([3])
    expect([chip.hooks.operatesDesktop.getSnapshot(), chip.hooks.operatesTab.getSnapshot()]).toEqual([true, false])
    expect(pill.operatesBrowserTab?.getSnapshot()).toBe(false)
    faces['computerEnding'] = { ending: 'stopped' }
    faces['computerUse'] = 'tab'
    expect(flags()).toEqual([false, false, true])
    expect(answer.hooks.doneTurns.getSnapshot()).toEqual([])
    expect(chip.hooks.operatesTab.getSnapshot()).toBe(true)
    faces['computerEnding'] = undefined
    expect([done.hooks.finished.getSnapshot(), tab.stoppedTask?.getSnapshot()]).toEqual([false, false])
  })

  it('leaves a turn alone when the Session has no Conversation that can cancel it', async () => {
    for (const conversation of [undefined, {}, { cancel: 'later' }]) {
      const b = await mounted({ sessions: sessionsWith({}, conversation) })
      const card = b.injected('conversation.input.dock') as SignInHandoffBannerInjected
      expect(() => { card.onStopTask() }).not.toThrow()
    }
  })

  it('opens the panel for a computer Session once, and not again after it was closed', async () => {
    const b = await mounted()
    const chip = b.injected('conversation.session.header.actions') as ComputerDockHeaderChipInjected
    chip.onComputerSession('desktop')
    await vi.waitFor(() => { expect(b.sidebar.openSessionTab).toHaveBeenCalledWith(SESSION, ENVIRONMENT_KIND) })
    chip.onComputerSession('desktop')
    await Promise.resolve()
    expect(b.sidebar.openSessionTab).toHaveBeenCalledOnce()
    expect(localStorage.getItem(`${ENVIRONMENT_ID}.shown.${SESSION}`)).toBe('1')
  })

  it('keeps the conversation in a narrow window', async () => {
    vi.stubGlobal('innerWidth', 390)
    const b = await mounted()
    ;(b.injected('conversation.session.header.actions') as ComputerDockHeaderChipInjected).onComputerSession('browser')
    await Promise.resolve()
    expect(b.sidebar.openSessionTab).not.toHaveBeenCalled()
  })

  it('opens the browser tab and the SSH form from the composer', async () => {
    const b = await mounted()
    const pill = b.injected('conversation.composer.location') as EnvironmentTargetPillInjected
    pill.onOpenBrowser?.()
    await vi.waitFor(() => { expect(b.sidebar.openSessionTab).toHaveBeenCalledWith(SESSION, ENVIRONMENT_KIND) })
    pill.setSshModalOpen?.(true)
    expect(pill.hooks.sshModalOpen?.getSnapshot()).toBe(true)
  })

  it('names the tab after what was last asked of it', async () => {
    const b = await mounted()
    const [definition] = b.definitions
    definition?.onRequest?.(SESSION, ENVIRONMENT_KIND)
    expect(definition?.title('')).toBe('Desktop')
    definition?.onRequest?.(SESSION, 'browser')
    expect(definition?.title('')).toBe('Browser')
  })

  it('tells the member why an agent cannot be given a computer without a workspace', async () => {
    const b = await mounted()
    Object.assign(b.remote, {
      deskLifecycle: vi.fn(),
      listDesks: vi.fn(async () => ok({
        desks: [], agentsWithoutComputer: [{ residentId: 'r-1' }],
        containerRuntime: { canProvisionLocalContainer: true, runtime: 'docker', otherProviders: [] },
      })),
    })
    const settings = b.injected('settings.section') as ComputerUseSettingsInjected
    const request = { action: 'give', residentId: 'r-1', source: 'local-docker', sizePreset: 'small' } as never
    await expect(settings.remote.deskLifecycle?.(SESSION, request, new AbortController().signal))
      .rejects.toThrow(en['computer.member.unavailable'])
  })
})

describe('recorded steps sent by the conversation', () => {
  const focus = (detail: unknown): void => { window.dispatchEvent(new CustomEvent('orsus:computer-dock:focus-frame', { detail })) }

  it('shows a step without positions when none of its marks are pixels of the screenshot', async () => {
    const b = await mounted()
    const tab = b.injected('sidebar.right.pane.tab') as EnvironmentTabInjected
    for (const [callId, marks] of [['a', 'none'], ['b', [{ kind: 'annotate', bounds: { x: 1, y: 'top', w: 3, h: 4 } }]]] as const) {
      focus({ sessionId: SESSION, callId, surface: 'computer', method: 'click', marks })
      await vi.waitFor(() => { expect(tab.model.state.getSnapshot().focusedStepFrame?.callId).toBe(callId) })
      expect(tab.model.state.getSnapshot().focusedStepFrame).not.toHaveProperty('marks')
    }
  })
})

describe('computer addresses', () => {
  const layoutWith = (address: string) => {
    const hash = createSnapshotStore(address)
    return { hash, panelInfo: createSnapshotStore(0), setHash: vi.fn((next: string) => { hash.set(next) }) }
  }
  const catalogs = () => ({
    sessions: { list: createSnapshotStore({ phase: 'ready', ids: [], byId: {}, projectionsBySession: {} }) },
    workspaces: { list: createSnapshotStore({ phase: 'ready', items: [], archivedSessionIds: [] }) },
  })

  it('opens the tab directly when there is no Session or Workspace selected to start one in', async () => {
    const layout = layoutWith('#/computer/browser')
    const b = await mounted({ ...catalogs(), layout }, {
      spaceScope: { filterSessions: (list: unknown) => list },
      newSessionTarget: createSnapshotStore(undefined),
    })
    await vi.waitFor(() => { expect(b.sidebar.openTab).toHaveBeenCalledWith(ENVIRONMENT_KIND) })
    expect(layout.hash.getSnapshot()).toBe('#/session')
  })

  it('opens no existing Session when none has used a computer yet', async () => {
    const openSession = vi.fn()
    const layout = layoutWith('#/computer')
    const b = await mounted({
      ...catalogs(), layout,
      sessions: { list: createSnapshotStore({ phase: 'ready', ids: ['bare'], byId: { bare: { updatedAt: 1 } }, projectionsBySession: {} }) },
    }, { openSession, spaceScope: { filterSessions: (list: unknown) => list }, newSessionTarget: createSnapshotStore(undefined) })
    await vi.waitFor(() => { expect(b.sidebar.openTab).toHaveBeenCalledWith(ENVIRONMENT_KIND) })
    expect(openSession).not.toHaveBeenCalled()
  })

  it('leaves the address alone when the layout cannot replace it', async () => {
    const hash = createSnapshotStore('#/computer')
    const b = await mounted({ layout: { hash } })
    await Promise.resolve()
    expect(hash.getSnapshot()).toBe('#/computer')
    expect(b.sidebar.openTab).not.toHaveBeenCalled()
  })

  it('opens nothing when the person left before the address was replaced, or the layout refused it', async () => {
    const left = layoutWith('#/computers')
    const first = await mounted({ layout: left })
    left.hash.set('#/computer')
    left.hash.set('#/computers')
    await Promise.resolve()
    expect(left.setHash).not.toHaveBeenCalled()
    expect(first.sidebar.openTab).not.toHaveBeenCalled()

    const hash = createSnapshotStore('#/computer')
    const refused = { hash, panelInfo: createSnapshotStore(0), setHash: vi.fn() }
    const second = await mounted({ layout: refused })
    await vi.waitFor(() => { expect(refused.setHash).toHaveBeenCalled() })
    expect(second.sidebar.openTab).not.toHaveBeenCalled()
  })
})
