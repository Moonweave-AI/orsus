// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeskListSnapshot } from '../src/types.ts'
import { EnvironmentTab, EnvironmentTitle, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { EnvironmentTargetPill } from '../src/client/EnvironmentTargetPill.tsx'
import { SignInHandoffBanner, type SignInHandoffBannerProps } from '../src/client/SignInHandoffBanner.tsx'
import { en } from '../src/client/locales.ts'
import { EnvironmentViewModel } from '../src/client/model.ts'
import { BOTH, FakeRemote, ok, SESSION } from './support/client-fakes.client.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)

const desks: DeskListSnapshot = {
  desks: [{
    id: 'tab', place: 'tab', label: 'Request leave', agentName: 'Ledger', provider: 'electron-tab',
    status: 'running', runState: 'idle',
  }],
  activeDeskId: 'tab',
  agentsWithoutComputer: [],
  newComputer: { sizePreset: 'medium', source: 'local-docker', registryMirror: '' },
  containerRuntime: {
    available: false, platform: 'macos', message: '', installOptions: [], canProvisionLocalContainer: false,
    hasAlternativeIsolatedProvider: false, otherProviders: [], defaultSizePreset: 'medium',
  },
  thumbnailIntervalMs: 2000,
  thumbnailWidth: 152,
  thumbnailHeight: 95,
}

function createModel(): EnvironmentViewModel {
  const remote = Object.assign(new FakeRemote(), { listDesks: async () => ok(desks) })
  return new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
}

function viewHook(model: EnvironmentViewModel) {
  return function useView<S>(selector: (state: ReturnType<EnvironmentViewModel['state']['getSnapshot']>) => S): S {
    return useSyncExternalStore(
      listener => model.state.subscribe(listener),
      () => selector(model.state.getSnapshot()),
    )
  }
}

describe('composer device label', () => {
  const bound: DeskListSnapshot = {
    ...desks,
    desks: [{
      id: 'vm:res-atlas', place: 'own', label: 'Atlas computer', agentName: 'Atlas', residentId: 'res-atlas',
      environmentId: 'env-atlas', activeSessionId: SESSION, provider: 'docker', status: 'running', runState: 'idle',
    }],
  }

  it('names the Agent computer the Session works in', async () => {
    const remote = Object.assign(new FakeRemote(), { listDesks: async () => ok(bound) })
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const initial = model.state.getSnapshot()
    model.state.set({ ...initial, status: BOTH })
    const view = render(<EnvironmentTargetPill sessionId={SESSION} model={model} onOpenWorkstation={() => {}}
      useView={viewHook(model)} t={t} />)
    const trigger = await view.findByRole('button', { name: 'Work in · Atlas’s computer' })
    expect(trigger.textContent).toBe('Atlas')
  })
})

describe('SSH host connection', () => {
  const refusal = 'ssh: connect to host devbox port 22: refused'
  const open = (model: EnvironmentViewModel, extra: object) => {
    const props = { sessionId: SESSION, model, onOpenWorkstation: () => {}, useView: viewHook(model), t, ...extra }
    const view = render(<EnvironmentTargetPill {...props as Parameters<typeof EnvironmentTargetPill>[0]} />)
    fireEvent.click(view.getByRole('button', { expanded: false }))
    fireEvent.click(view.getByRole('menuitem', { name: en['targetPill.section.ssh'] }))
    return view
  }

  const configHost = () => {
    const plane = { activeTargetId: 'host', paused: false, targets: [{ id: 'ssh:devbox', kind: 'ssh', label: 'devbox', active: false }] }
    return new EnvironmentViewModel(SESSION, Object.assign(new FakeRemote(), { controlPlane: async () => ok(plane) }) as never,
      'browser', () => {})
  }

  it('keeps the menu open with the reason when binding the Session fails, and reuses the imported profile', async () => {
    const importAlias = vi.fn(async () => ({ id: 'p1' }))
    const bindSession = vi.fn(async () => { throw new Error(refusal) })
    const view = open(configHost(), { sshProfiles: { list: async () => [], test: async () => ({ ok: true }), importAlias, bindSession } })
    const row = await view.findByRole('menuitem', { name: /devbox/ })
    fireEvent.click(row)
    await vi.waitFor(() => { expect(view.getByRole('alert').textContent).toBe(refusal) })
    await vi.waitFor(() => { expect(row).toHaveProperty('disabled', false) })
    fireEvent.click(row)
    await vi.waitFor(() => { expect(bindSession).toHaveBeenCalledTimes(2) })
    expect(importAlias).toHaveBeenCalledOnce()
  })

  it('reports the connection while the host is being selected', async () => {
    const bound = Promise.withResolvers<undefined>()
    const view = open(configHost(), { sshProfiles: {
      list: async () => [], test: async () => ({ ok: true }), importAlias: async () => ({ id: 'p1' }), bindSession: () => bound.promise,
    } })
    fireEvent.click(await view.findByRole('menuitem', { name: /devbox/ }))
    expect(await view.findByText(en['connection.connecting'])).toBeTruthy()
    bound.resolve(undefined)
    await vi.waitFor(() => { expect(view.queryByText(en['connection.connecting'])).toBeNull() })
  })

  it('shows the key of an unknown host, and connects only with the fingerprint the person accepted', async () => {
    const profile = { id: 'p1', name: 'devbox', host: 'devbox', port: 22, username: 'ana', strictHostKeyChecking: 'yes' }
    const hostKey = { host: 'devbox', keyType: 'ED25519', fingerprint: 'SHA256:abc' }
    const test = vi.fn(async (): Promise<{ ok: boolean; problem?: string; hostKey?: typeof hostKey }> => ({ ok: true }))
    test.mockResolvedValueOnce({ ok: false, problem: 'unknown-host-key', hostKey })
    const save = vi.fn(async () => profile)
    const bindSession = vi.fn(async () => {})
    const view = open(configHost(), { sshProfiles: {
      list: async () => [profile], test, save, importAlias: async () => profile, bindSession,
    } })
    fireEvent.click(await view.findByRole('menuitem', { name: /devbox/ }))
    await vi.waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en['ssh.problem.unknown-host-key']) })
    expect(view.getByText('ED25519 SHA256:abc')).toBeTruthy()
    expect(bindSession).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', { name: en['ssh.trust'] }))
    await vi.waitFor(() => { expect(bindSession).toHaveBeenCalledWith(SESSION, 'p1') })
    expect(test).toHaveBeenLastCalledWith('p1', undefined, 'SHA256:abc')
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps the menu open with the reason when a saved host cannot be reached', async () => {
    const plane = {
      activeTargetId: 'host', paused: false,
      targets: [{ id: 'ssh:devbox', kind: 'ssh', label: 'devbox', active: false }],
    }
    const remote = Object.assign(new FakeRemote(), {
      controlPlane: async () => ok(plane),
      switchTarget: async () => ({ ok: false, error: { code: 'refused', message: refusal } }),
    })
    const view = open(new EnvironmentViewModel(SESSION, remote as never, 'browser', () => {}), {})
    fireEvent.click(await view.findByRole('menuitem', { name: /devbox/ }))
    await vi.waitFor(() => { expect(view.getByRole('alert').textContent).toBe(refusal) })
  })
})

describe('adding an Agent computer', () => {
  it('keeps the menu open with the reason when the Host refuses', async () => {
    const reason = "Changing 'environment' needs approval."
    const remote = Object.assign(new FakeRemote(), {
      listDesks: async () => ok({ ...desks, containerRuntime: { ...desks.containerRuntime, canBootstrapLocalContainer: true }, agentsWithoutComputer: [{ residentId: 'atlas', name: 'Atlas' }] }),
      deskLifecycle: async () => ({ ok: false, error: { code: 'refused', message: reason } }),
    })
    const model = new EnvironmentViewModel(SESSION, remote as never, 'browser', () => {})
    const view = render(<EnvironmentTargetPill sessionId={SESSION} model={model} onOpenWorkstation={() => {}}
      useView={viewHook(model)} t={t} />)
    fireEvent.click(view.getByRole('button', { expanded: false }))
    fireEvent.click(view.getByRole('menuitem', { name: en['targetPill.container'] }))
    fireEvent.click(view.getByRole('menuitem', { name: en['targetPill.newContainer'] }))
    fireEvent.click(await view.findByRole('menuitem', { name: 'Atlas' }))
    await vi.waitFor(() => { expect(view.getByRole('alert').textContent).toBe(reason) })
  })
})

describe('sign-in card', () => {
  const card = (logged: boolean, commands: { open: () => void; handBack: () => Promise<void>; stop: () => void }) => {
    const model = createModel()
    const props = {
      useView: viewHook(model),
      useLoggedSignIn: <S,>(selector: (value: boolean) => S): S => selector(logged),
      onOpenTab: commands.open,
      onHandBack: commands.handBack,
      onStopTask: commands.stop,
      t,
    } as SignInHandoffBannerProps
    return render(<SignInHandoffBanner {...props} />)
  }

  it('appears from the Session log without a connected view and runs its three commands', () => {
    const commands = { open: vi.fn(), handBack: vi.fn(async () => {}), stop: vi.fn() }
    const view = card(true, commands)
    expect(view.getByText(en['signIn.bannerDefault'])).toBeTruthy()
    // The sign-in card aligns its last row, which holds the buttons.
    expect(view.getByRole('button', { name: new RegExp(en['signIn.openTab']) }).parentElement
      ?.matches('[data-signin-banner] > div > div:last-child')).toBe(true)
    fireEvent.click(view.getByRole('button', { name: new RegExp(en['signIn.openTab']) }))
    fireEvent.click(view.getByRole('button', { name: new RegExp(en['signIn.handBack']) }))
    fireEvent.click(view.getByRole('button', { name: new RegExp(en['signIn.stopTask']) }))
    expect(commands.open).toHaveBeenCalledOnce()
    expect(commands.handBack).toHaveBeenCalledOnce()
    expect(commands.stop).toHaveBeenCalledOnce()
  })

  it('names the site, locks hand back while busy, and leaves once a connected view reports the tab released', () => {
    const model = createModel()
    const handBack = vi.fn(async () => {})
    const props = {
      useView: viewHook(model),
      useLoggedSignIn: <S,>(selector: (value: boolean) => S): S => selector(true),
      onOpenTab: () => {}, onHandBack: handBack, onStopTask: () => {}, t,
    } as SignInHandoffBannerProps
    const view = render(<SignInHandoffBanner {...props} />)
    const initial = model.state.getSnapshot()
    const signIn = { active: true, tabId: 'tab-1', siteOrigin: 'https://people.acme.test', reparentedToDock: false }
    act(() => { model.state.set({ ...initial, signIn, deskBusy: true }) })
    expect(view.getByText(en['signIn.bannerSite'].replace('{site}', 'people.acme.test'))).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: new RegExp(en['signIn.handingBack']) }))
    expect(handBack).not.toHaveBeenCalled()
    act(() => { model.state.set({ ...initial, signIn: { ...signIn, siteOrigin: 'people' } }) })
    expect(view.getByText(en['signIn.bannerSite'].replace('{site}', 'people'))).toBeTruthy()
    const browserMeta = { agentTab: { ...signIn, active: false } } as NonNullable<typeof initial.browserMeta>
    act(() => { model.state.set({ ...initial, browserMeta }) })
    expect(view.container.textContent).toBe('')
  })

  it('renders nothing while no sign-in waits', () => {
    const view = card(false, { open: vi.fn(), handBack: vi.fn(async () => {}), stop: vi.fn() })
    expect(view.container.textContent).toBe('')
  })
})

describe('tab status row and title', () => {
  const shell = (model: EnvironmentViewModel, node: (useView: ReturnType<typeof viewHook>) => ReactNode) => {
    const useView = viewHook(model)
    return render(<>{node(useView)}</>)
  }

  it('reads Waiting for approval while the Session holds an unanswered approval', async () => {
    const model = createModel()
    const view = shell(model, (useView) => {
      const props = {
        sessionId: SESSION, model, useView, t,
        pendingApproval: { subscribe: () => () => {}, getSnapshot: () => true },
      } as EnvironmentTabProps
      return <EnvironmentTab {...props} />
    })
    await act(async () => { await Promise.resolve() })
    expect(view.getByText(en['control.awaitingApproval'])).toBeTruthy()
  })

  it('opens the device picker from the title and lists the agent browser under agent computers', async () => {
    const model = createModel()
    const onOpenBrowser = vi.fn()
    const view = shell(model, (useView) => {
      const props = {
        sessionId: SESSION, model, useView, t, onOpenWorkstation: () => {}, onOpenBrowser,
      } as Parameters<typeof EnvironmentTitle>[0]
      return <EnvironmentTitle {...props} />
    })
    fireEvent.click(view.getByRole('button', { name: en['targetPill.switchDesktop'] }))
    await vi.waitFor(() => { expect(model.state.getSnapshot().desks).toBeDefined() })
    fireEvent.click(view.getByRole('menuitem', { name: en['targetPill.container'] }))
    fireEvent.click(view.getByRole('menuitem', { name: en['targetPill.agentBrowser'].replace('{agent}', 'Ledger') }))
    expect(onOpenBrowser).toHaveBeenCalledOnce()
    expect(view.queryByRole('menu')).toBeNull()
  })

  it('lets the tab chip drag from the title and opens the menu only for a release in place', () => {
    const model = createModel()
    const onTabPressed = vi.fn()
    const view = shell(model, (useView) => {
      const props = {
        sessionId: SESSION, model, useView, t, onOpenWorkstation: () => {},
      } as Parameters<typeof EnvironmentTitle>[0]
      return <div onPointerDown={onTabPressed}><EnvironmentTitle {...props} /></div>
    })
    const trigger = view.getByRole('button', { name: en['targetPill.switchDesktop'] })
    const press = (travel: number) => {
      fireEvent(trigger, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 40, clientY: 10 }))
      act(() => { window.dispatchEvent(new MouseEvent('pointerup', { clientX: 40 + travel, clientY: 10 })) })
    }
    press(30)
    // The press reaches the chip, which drags the tab; the travelled release opens nothing.
    expect(onTabPressed).toHaveBeenCalledOnce()
    expect(view.queryByRole('menu')).toBeNull()
    press(3)
    expect(view.getByRole('menu', { name: en['targetPill.menu'] })).toBeTruthy()
    press(0)
    expect(view.queryByRole('menu')).toBeNull()
  })

  it('places the side list in viewport coordinates, so it adds no overflow to the menu', () => {
    const model = createModel()
    const view = shell(model, (useView) => {
      const props = {
        sessionId: SESSION, model, useView, t, onOpenWorkstation: () => {},
      } as Parameters<typeof EnvironmentTargetPill>[0]
      return <EnvironmentTargetPill {...props} />
    })
    fireEvent.click(view.getByRole('button', { name: /Work in/ }))
    fireEvent.click(view.getByRole('menuitem', { name: 'SSH' }))
    const side = view.getByRole('menu', { name: 'SSH' })
    // The menu has no size here: the list sits one gap to its right, inside the window.
    expect(side.style).toMatchObject({ left: '5px', top: '8px' })
  })
})
