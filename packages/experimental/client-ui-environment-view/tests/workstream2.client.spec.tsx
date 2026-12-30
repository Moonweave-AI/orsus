// @vitest-environment jsdom
/**
 * Tests for single overflow "..." menu with merged desk lifecycle actions,
 * seamless tab <-> agent computer switching, strict native sign-in gating,
 * and EnvironmentTargetPill in-flight SSH persistence, closed-menu error display, and mid-session lock.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { DeskListSnapshot, EnvironmentControlPlane, ExecutionTargetSummary } from '../src/types.ts'
import { EnvironmentTab, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { EnvironmentTargetPill } from '../src/client/EnvironmentTargetPill.tsx'
import { en } from '../src/client/locales.ts'
import { EnvironmentViewModel, hasNativeSignIn, type EnvironmentViewRemote } from '../src/client/model.ts'
import type { SshProfilesRemote } from '../src/client/ssh-profiles.ts'
import { BOTH, FakeRemote, ok, SESSION } from './support/client-fakes.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)

const makeTarget = (id: string, kind: ExecutionTargetSummary['kind'], label: string, patch: Partial<ExecutionTargetSummary> = {}): ExecutionTargetSummary => ({
  id, kind, label, provider: kind === 'container' ? 'docker' : kind, active: false, state: 'running', health: 'healthy', ...patch,
})

function makeDesks(overrides: Partial<DeskListSnapshot> = {}): DeskListSnapshot {
  return {
    desks: [
      {
        id: 'tab',
        place: 'tab',
        label: 'Browser',
        provider: 'electron-tab',
        status: 'running',
        runState: 'idle',
      },
      {
        id: 'vm:scout',
        place: 'own',
        label: 'Scout’s computer',
        agentName: 'Scout',
        residentId: 'res-scout',
        environmentId: 'env-scout-1',
        activeSessionId: SESSION,
        provider: 'docker',
        status: 'running',
        runState: 'idle',
      },
    ],
    activeDeskId: 'vm:scout',
    agentsWithoutComputer: [],
    newComputer: { sizePreset: 'medium', source: 'local-docker', registryMirror: '' },
    containerRuntime: {
      available: true,
      platform: 'windows',
      message: 'Ready',
      installOptions: [],
      canProvisionLocalContainer: true,
      hasAlternativeIsolatedProvider: false,
      otherProviders: [],
      defaultSizePreset: 'medium',
    },
    thumbnailIntervalMs: 2000,
    thumbnailWidth: 152,
    thumbnailHeight: 95,
    ...overrides,
  }
}

function renderTab(model: EnvironmentViewModel) {
  function Harness() {
    const useView = <S,>(selector: (state: ReturnType<EnvironmentViewModel['state']['getSnapshot']>) => S): S =>
      useSyncExternalStore(
        listener => model.state.subscribe(listener),
        () => selector(model.state.getSnapshot()),
        () => selector(model.state.getSnapshot()),
      )
    const props = { sessionId: SESSION, model, useView, t } as EnvironmentTabProps
    return <EnvironmentTab {...props} />
  }
  return render(<Harness />)
}

describe('EnvironmentTab single "..." menu with merged desk lifecycle actions', () => {
  it('renders only one overflow "..." trigger and merges desk lifecycle actions with confirmation dialogs', async () => {
    const base = new FakeRemote()
    const deskLifecycle = vi.fn<NonNullable<EnvironmentViewRemote['deskLifecycle']>>(async () => ok(makeDesks()))
    const remote: EnvironmentViewRemote = Object.assign(base, {
      listDesks: vi.fn<NonNullable<EnvironmentViewRemote['listDesks']>>(async () => ok(makeDesks())),
      deskLifecycle,
    })
    const model = new EnvironmentViewModel(SESSION, remote, 'desktop', () => {})
    const view = renderTab(model)

    await waitFor(() => {
      expect(model.state.getSnapshot().desks).toBeDefined()
    })

    // Never two adjacent "..." buttons: no separate [data-desk-menu-trigger], only one [data-environment-menu-trigger].
    expect(view.container.querySelectorAll('[data-desk-menu-trigger]')).toHaveLength(0)
    const triggers = view.container.querySelectorAll('[data-environment-menu-trigger]')
    expect(triggers).toHaveLength(1)

    fireEvent.click(triggers[0]!)
    expect(view.getByRole('menuitem', { name: en['lifecycle.sleep'] })).toBeTruthy()
    expect(view.getByRole('menuitem', { name: en['lifecycle.restart'] })).toBeTruthy()
    expect(view.getByRole('menuitem', { name: en['lifecycle.reset'] })).toBeTruthy()
    expect(view.getByRole('menuitem', { name: en['lifecycle.remove'] })).toBeTruthy()

    // Destructive Reset opens ConfirmDialog and dispatches confirmed reset.
    fireEvent.click(view.getByRole('menuitem', { name: en['lifecycle.reset'] }))
    expect(view.getByRole('button', { name: en['lifecycle.resetConfirmAction'] })).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['lifecycle.resetConfirmAction'] }))
    await waitFor(() => {
      expect(deskLifecycle).toHaveBeenCalledWith(
        SESSION,
        { action: 'reset', environmentId: 'env-scout-1', confirmed: true },
        expect.any(AbortSignal),
      )
    })
    model.dispose()
  })
})

describe('EnvironmentViewModel native sign-in gating and seamless target/surface switching', () => {
  it('hasNativeSignIn returns true only when signIn.active && signIn.reparentedToDock', () => {
    const model = new EnvironmentViewModel(SESSION, new FakeRemote(), 'browser', () => {})
    const base = model.state.getSnapshot()
    expect(hasNativeSignIn(base)).toBe(false)
    expect(hasNativeSignIn({
      ...base,
      browserMeta: { url: 'https://example.com', title: 'Ex', canGoBack: false, canGoForward: false, tabs: [], agentTab: { active: true, reparentedToDock: false } },
      signIn: { active: true, reparentedToDock: false },
    })).toBe(false)
    expect(hasNativeSignIn({
      ...base,
      signIn: { active: true, reparentedToDock: true },
    })).toBe(true)
    model.dispose()
  })

  it('hands back native sign-in before proceeding in selectDesk, select, and switchTarget', async () => {
    const base = new FakeRemote()
    const browserTabSignIn = vi.fn<NonNullable<EnvironmentViewRemote['browserTabSignIn']>>(async () => ok({ active: false, reparentedToDock: false }))
    const switchTarget = vi.fn<NonNullable<EnvironmentViewRemote['switchTarget']>>(async (_sid, targetId) => ok<EnvironmentControlPlane>({
      targets: [makeTarget(targetId, 'container', 'Scout', { active: true })],
      snapshots: [],
      paused: false,
      dockerRunning: true,
      activeTargetId: targetId,
    }))
    const remote: EnvironmentViewRemote = Object.assign(base, { browserTabSignIn, switchTarget })
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    model.state.set({
      ...model.state.getSnapshot(),
      status: BOTH,
      desks: makeDesks(),
      signIn: { active: true, reparentedToDock: true },
    })

    await model.switchTarget('env-scout-1')
    expect(browserTabSignIn).toHaveBeenCalledWith(SESSION, 'handback', null, expect.any(AbortSignal))
    expect(switchTarget).toHaveBeenCalledWith(SESSION, 'env-scout-1', expect.any(AbortSignal))
    expect(model.state.getSnapshot().surface).toBe('desktop')
    expect(model.state.getSnapshot().activeDeskId).toBe('vm:scout')
    model.dispose()
  })

  it('switches cleanly between own container desk and browser tab desk', async () => {
    const base = new FakeRemote()
    let currentProvider: 'host' | 'docker' = 'host'
    base.status.mockImplementation(async () => ok({
      environment: { provider: currentProvider, os: 'linux', surfaces: ['browser', 'desktop'] },
      takeover: null,
    }))
    const switchTarget = vi.fn<NonNullable<EnvironmentViewRemote['switchTarget']>>(async (_sid, targetId) => {
      currentProvider = targetId === 'host' ? 'host' : 'docker'
      return ok<EnvironmentControlPlane>({
        targets: [
          makeTarget('host', 'host', 'Host', { active: targetId === 'host' }),
          makeTarget('env-scout-1', 'container', 'Scout', { active: targetId !== 'host' }),
        ],
        snapshots: [],
        paused: false,
        dockerRunning: true,
        activeTargetId: targetId,
      })
    })
    const remote: EnvironmentViewRemote = Object.assign(base, {
      switchTarget,
      listDesks: async () => ok(makeDesks({
        desks: [
          { id: 'tab', place: 'tab', label: 'Browser', provider: 'electron-tab', status: 'running', runState: 'idle' },
          {
            id: 'vm:scout', place: 'own', label: 'Scout', agentName: 'Scout', environmentId: 'env-scout-1',
            activeSessionId: currentProvider === 'docker' ? SESSION : undefined,
            provider: 'docker', status: 'running', runState: 'idle',
          },
        ],
      })),
    })
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    model.start()
    await waitFor(() => { expect(model.state.getSnapshot().desks).toBeDefined() })

    // Switch from host browser tab -> own container desk.
    expect(model.selectDesk('vm:scout')).toBe(true)
    await waitFor(() => {
      expect(switchTarget).toHaveBeenCalledWith(SESSION, 'env-scout-1', expect.any(AbortSignal))
      expect(model.state.getSnapshot().surface).toBe('desktop')
      expect(base.attached.at(-1)).toBe('desktop')
    })

    // Switch from container desk -> browser tab desk.
    expect(model.selectDesk('tab')).toBe(true)
    await waitFor(() => {
      expect(switchTarget).toHaveBeenCalledWith(SESSION, 'host', expect.any(AbortSignal))
      expect(model.state.getSnapshot().surface).toBe('browser')
      expect(base.attached.at(-1)).toBe('browser')
    })
    model.dispose()
  })
})

describe('EnvironmentTargetPill SSH persistence, closed-menu error surfacing, and mid-session lock', () => {
  it('completes an in-flight connectAlias even if the menu is closed before verification finishes', async () => {
    let resolveImport: (value: { id: string; name: string; host: string; port: number; username: string }) => void = () => {}
    const importAlias = vi.fn(() => new Promise<{ id: string; name: string; host: string; port: number; username: string }>((resolve) => {
      resolveImport = resolve
    }))
    const test = vi.fn(async () => ({ ok: true }))
    const bindSession = vi.fn(async () => {})
    const sshProfiles = Object.assign(Object.create(null) as SshProfilesRemote, {
      list: vi.fn(async () => []),
      save: vi.fn(async () => ({ id: 'p1' })),
      remove: vi.fn(),
      test,
      importConfig: vi.fn(),
      importAlias,
      bindSession,
    })

    const model = new EnvironmentViewModel(SESSION, new FakeRemote(), 'browser', () => {})
    model.state.set({
      ...model.state.getSnapshot(),
      status: BOTH,
      controlPlane: {
        targets: [makeTarget('ssh:devbox', 'ssh', 'devbox')],
        snapshots: [],
        paused: false,
        dockerRunning: true,
      },
    })
    vi.spyOn(model, 'refreshControlPlane').mockResolvedValue(undefined)
    vi.spyOn(model, 'refreshDesks').mockResolvedValue(undefined)

    const view = render(
      <EnvironmentTargetPill
        sessionId={SESSION}
        model={model}
        sshProfiles={sshProfiles}
        onOpenWorkstation={vi.fn()}
        useView={bindSnapshotSelector(model.state)}
        t={t}
      />,
    )

    fireEvent.click(view.container.querySelector('[data-environment-target-pill]')!)
    fireEvent.click(view.getByRole('menuitem', { name: 'SSH' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'devbox' }))
    // Close the menu while importAlias is still in flight.
    fireEvent.pointerDown(document.body)
    expect(view.queryByRole('menu')).toBeNull()

    await act(async () => {
      resolveImport({ id: 'p1', name: 'devbox', host: 'devbox.local', port: 22, username: 'dev' })
    })
    await waitFor(() => {
      expect(test).toHaveBeenCalledWith('p1')
      expect(bindSession).toHaveBeenCalledWith(SESSION, 'p1')
    })
    model.dispose()
  })

  it('surfaces a target-switch error notice even when the menu and sidebar are closed', async () => {
    const model = new EnvironmentViewModel(SESSION, new FakeRemote(), 'browser', () => {})
    model.state.set({
      ...model.state.getSnapshot(),
      status: BOTH,
      controlPlane: {
        targets: [
          makeTarget('host', 'host', 'Host', { active: true }),
          makeTarget('env-1', 'container', 'Scout'),
        ],
        snapshots: [],
        paused: false,
        dockerRunning: true,
      },
    })
    vi.spyOn(model, 'switchTarget').mockResolvedValueOnce('Docker runtime unavailable')
    vi.spyOn(model, 'refreshControlPlane').mockResolvedValue(undefined)
    vi.spyOn(model, 'refreshDesks').mockResolvedValue(undefined)

    const view = render(
      <EnvironmentTargetPill
        sessionId={SESSION}
        model={model}
        onOpenWorkstation={vi.fn()}
        useView={bindSnapshotSelector(model.state)}
        t={t}
      />,
    )

    fireEvent.click(view.container.querySelector('[data-environment-target-pill]')!)
    fireEvent.click(view.getByRole('menuitem', { name: en['targetPill.container'] }))
    await act(async () => {
      fireEvent.click(view.getByRole('menuitem', { name: 'Scout' }))
    })
    expect(view.queryByRole('menu')).toBeNull()
    expect(document.querySelector('[data-target-switch-error]')?.textContent).toContain('Docker runtime unavailable')
    model.dispose()
  })

  it('locks mid-session target switching when sessionStarted is true and opens view when bound', () => {
    const model = new EnvironmentViewModel(SESSION, new FakeRemote(), 'desktop', () => {})
    model.state.set({
      ...model.state.getSnapshot(),
      status: { environment: { provider: 'docker', os: 'linux', surfaces: ['desktop'] }, takeover: null },
      controlPlane: {
        targets: [makeTarget('env-1', 'container', 'Scout', { active: true })],
        snapshots: [],
        paused: false,
        dockerRunning: true,
      },
    })
    const onOpenWorkstation = vi.fn()
    const view = render(
      <EnvironmentTargetPill
        sessionId={SESSION}
        model={model}
        sessionStarted
        onOpenWorkstation={onOpenWorkstation}
        useView={bindSnapshotSelector(model.state)}
        t={t}
      />,
    )

    const pill = view.container.querySelector<HTMLButtonElement>('[data-environment-target-pill]')!
    expect(pill.getAttribute('data-target-locked')).toBe('true')
    expect(pill.getAttribute('aria-haspopup')).toBeNull()
    fireEvent.click(pill)
    expect(view.queryByRole('menu')).toBeNull()
    expect(onOpenWorkstation).toHaveBeenCalledTimes(1)
    model.dispose()
  })

  it('stays read-only with tooltip when sessionStarted is true on plain host without display', () => {
    const model = new EnvironmentViewModel(SESSION, new FakeRemote(), 'browser', () => {})
    model.state.set({
      ...model.state.getSnapshot(),
      status: { environment: null, takeover: null },
      controlPlane: {
        targets: [makeTarget('host', 'host', 'Host', { active: true })],
        snapshots: [],
        paused: false,
        dockerRunning: true,
      },
    })
    const onOpenWorkstation = vi.fn()
    const view = render(
      <EnvironmentTargetPill
        sessionId={SESSION}
        model={model}
        sessionStarted
        onOpenWorkstation={onOpenWorkstation}
        useView={bindSnapshotSelector(model.state)}
        t={t}
      />,
    )

    const pill = view.container.querySelector<HTMLButtonElement>('[data-environment-target-pill]')!
    expect(pill.getAttribute('aria-disabled')).toBe('true')
    expect(pill.title).toContain('locked')
    fireEvent.click(pill)
    expect(view.queryByRole('menu')).toBeNull()
    expect(onOpenWorkstation).not.toHaveBeenCalled()
    model.dispose()
  })
})
