// @vitest-environment jsdom
/** The "Work in" picker: saved hosts, agent computers, the agent's browser tab, and the tab-title trigger. */
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EnvironmentTargetPill } from '../src/client/EnvironmentTargetPill.tsx'
import { en } from '../src/client/locales.ts'
import { EnvironmentViewModel, type EnvironmentViewState } from '../src/client/model.ts'
import { SshConnectError, type SshProfilesRemote } from '../src/client/ssh-profiles.ts'
import type { DeskListSnapshot, EnvironmentControlPlane, ExecutionTargetSummary } from '../src/types.ts'
import { BOTH, FakeRemote, SESSION } from './support/client-fakes.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const target = (id: string, kind: ExecutionTargetSummary['kind'], label: string, patch: Partial<ExecutionTargetSummary> = {}) =>
  ({ id, kind, label, provider: kind, active: false, state: 'running', health: 'healthy', ...patch }) as ExecutionTargetSummary

const plane = (...targets: ExecutionTargetSummary[]): EnvironmentControlPlane =>
  ({ targets, snapshots: [], paused: false, dockerRunning: true })

const desks = (list: DeskListSnapshot['desks'], patch: Partial<DeskListSnapshot> = {}): DeskListSnapshot => ({
  desks: list, activeDeskId: 'mine', agentsWithoutComputer: [],
  newComputer: { sizePreset: 'small', source: 'local-docker', registryMirror: '' },
  containerRuntime: { canProvisionLocalContainer: true, otherProviders: [] },
  ...patch,
}) as DeskListSnapshot

const tabDesk = (agentName?: string) => ({
  id: 'tab', place: 'tab', label: 'Tab', provider: 'electron-tab', status: 'running', runState: 'idle',
  ...agentName === undefined ? {} : { agentName },
}) as DeskListSnapshot['desks'][number]

const menuitem = (name: string | RegExp) => ({ name })

function setup(
  state: Partial<EnvironmentViewState>,
  props: Partial<ComponentProps<typeof EnvironmentTargetPill>> = {},
) {
  const model = new EnvironmentViewModel(SESSION, new FakeRemote(), 'browser', () => {})
  onTestFinished(() => { model.dispose() })
  model.state.set({ ...model.state.getSnapshot(), status: BOTH, ...state })
  const switchTarget = vi.spyOn(model, 'switchTarget').mockResolvedValue(undefined)
  vi.spyOn(model, 'refreshControlPlane').mockResolvedValue(undefined)
  const refreshDesks = vi.spyOn(model, 'refreshDesks').mockResolvedValue(undefined)
  const element = <EnvironmentTargetPill sessionId={SESSION} model={model} onOpenWorkstation={vi.fn()}
    useView={bindSnapshotSelector(model.state)} t={makeTranslate(en)} {...props} />
  const view = render(element)
  const trigger = () => view.container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
  const open = () => { fireEvent.click(trigger()) }
  const pick = (name: string | RegExp) => { fireEvent.click(view.getByRole('menuitem', menuitem(name))) }
  return { model, view, trigger, open, pick, switchTarget, refreshDesks }
}

const sshProfiles = (patch: Partial<SshProfilesRemote> = {}): SshProfilesRemote => Object.assign(Object.create(null) as SshProfilesRemote, {
  list: vi.fn(async () => []), save: vi.fn(async () => ({ id: 'p9' })), remove: vi.fn(), test: vi.fn(async () => ({ ok: true })), importConfig: vi.fn(),
}, patch)

describe('saved SSH hosts', () => {
  const hosts = plane(target('ssh:a', 'ssh', '', { active: true, os: 'linux' }), target('ssh:b', 'ssh', 'build-box'))

  it('closes on the host already in use and states why another could not be bound', async () => {
    const t = setup({ controlPlane: hosts })
    t.open()
    t.pick('SSH')
    t.pick(/SSH.*linux/)
    expect(t.view.queryByRole('menu')).toBeNull()
    expect(t.switchTarget).not.toHaveBeenCalled()

    t.switchTarget.mockResolvedValueOnce('host unreachable')
    t.open()
    t.pick('SSH')
    await act(async () => { t.pick('build-box') })
    expect(t.view.getByRole('alert').textContent).toBe('host unreachable')
  })

  it('leaves a menu the member already closed alone when the bind lands', async () => {
    let land: () => void = () => {}
    const t = setup({ controlPlane: hosts })
    t.switchTarget.mockReturnValueOnce(new Promise((resolve) => { land = () => { resolve(undefined) } }))
    t.open()
    t.pick('SSH')
    t.pick('build-box')
    fireEvent.pointerDown(document.body)
    const elsewhere = document.body.appendChild(document.createElement('button'))
    elsewhere.focus()
    await act(async () => { land() })
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })

  it('checks the selected host and binds the saved profile ID to this Session', async () => {
    const importAlias = vi.fn(async () => ({ id: 'p8', name: 'b', host: 'build.local', port: 2200, username: 'dev' }))
    const bindSession = vi.fn(async () => {})
    const test = vi.fn(async () => ({ ok: true }))
    const t = setup({ controlPlane: hosts }, { sshProfiles: sshProfiles({ importAlias, bindSession, test }) })
    t.open()
    t.pick('SSH')
    await act(async () => { t.pick('build-box') })
    expect(importAlias).toHaveBeenCalledWith('b')
    expect(test).toHaveBeenCalledWith('p8')
    expect(bindSession).toHaveBeenCalledWith(SESSION, 'p8')
    expect(t.switchTarget).not.toHaveBeenCalled()
  })

  it('imports one alias, preserves the host settings and stops when verification fails', async () => {
    const importAlias = vi.fn(async () => ({ id: 'p8', name: 'studio', host: 'studio.local', port: 2200, username: 'dev' }))
    const save = vi.fn()
    const test = vi.fn(async () => ({ ok: false, problem: 'auth' as const }))
    const t = setup({ controlPlane: hosts }, { sshProfiles: sshProfiles({ importAlias, save, test }) })
    t.open()
    t.pick('SSH')
    await act(async () => { t.pick('build-box') })
    expect(test).toHaveBeenCalledWith('p8')
    expect(save).not.toHaveBeenCalled()
    expect(t.switchTarget).not.toHaveBeenCalled()
    expect(t.view.getByRole('alert').textContent).toBe(en['ssh.problem.auth'])
  })

  it('shows a thrown value as text', async () => {
    const importAlias = vi.fn().mockRejectedValue('quota')
    const t = setup({ controlPlane: hosts }, { sshProfiles: sshProfiles({ importAlias }) })
    t.open()
    t.pick('SSH')
    await act(async () => { t.pick('build-box') })
    expect(t.view.getByRole('alert').textContent).toBe('quota')
  })

  it('reconnects the host in use when its connection is gone, and states what the SSH client said', async () => {
    const t = setup({ controlPlane: plane(target('ssh:sys01', 'ssh', 'sys01', { active: true, health: 'offline' })) })
    t.switchTarget.mockResolvedValueOnce(new SshConnectError('failed', 'refused', 'ssh: connect to host sys01 port 22: Connection refused'))
    t.open()
    t.pick('SSH')
    await act(async () => { t.pick(/sys01/) })
    expect(t.switchTarget).toHaveBeenCalledWith('ssh:sys01')
    expect(t.view.getByRole('alert').textContent).toContain(en['ssh.problem.refused'])
    expect(t.view.getByRole('alert').textContent).toContain('port 22: Connection refused')
  })

  it('binds a host that has no profile to save through the target switch', async () => {
    const importAlias = vi.fn(async () => undefined)
    const t = setup({ controlPlane: hosts }, { sshProfiles: sshProfiles({ importAlias }) })
    t.open()
    t.pick('SSH')
    await act(async () => { t.pick('build-box') })
    expect(t.switchTarget).toHaveBeenCalledWith('ssh:b')
  })

  it('opens the SSH host dialog where no profile service is mounted, and binds through the target switch', () => {
    const t = setup({ controlPlane: hosts })
    t.open()
    t.pick('SSH')
    t.pick(en['targetPill.connectSsh'])
    expect(t.view.queryByRole('menu')).toBeNull()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })
})

describe('preparing an SSH host', () => {
  it('shows the step while a host connects and lets the person cancel without an error', async () => {
    let refuse: (error: Error) => void = () => {}
    const cancelConnect = vi.fn(async () => { refuse(new Error('released while its helper link was opening')) })
    const bindSession = vi.fn(() => new Promise<void>((_resolve, reject) => { refuse = reject }))
    const importAlias = vi.fn(async () => ({ id: 'p8', name: 'box', host: 'box', port: 22, username: 'dev' }))
    const t = setup({ controlPlane: plane(target('ssh:box', 'ssh', 'box')) },
      { sshProfiles: sshProfiles({ importAlias, bindSession, cancelConnect }) })
    const stop = vi.fn(async () => {})
    const followed = vi.spyOn(t.model, 'followSshConnect').mockReturnValue(stop)
    t.open()
    t.pick('SSH')
    await act(async () => { t.pick(/box/) })
    expect(followed).toHaveBeenCalled()
    act(() => {
      t.model.state.set({ ...t.model.state.getSnapshot(),
        controlPlane: plane(target('ssh:box', 'ssh', 'box', { setup: { stage: 'send', percent: 40 } })) })
    })
    expect(document.querySelector('[data-ssh-setup="send"]')?.textContent)
      .toContain('box: Sending Node.js to the server 40%')
    await act(async () => { fireEvent.click(within(document.body).getByRole('button', { name: en['ssh.setup.cancel'] })) })
    expect(cancelConnect).toHaveBeenCalledWith('box')
    expect(stop).toHaveBeenCalled()
    expect(t.view.queryByRole('alert')).toBeNull()
  })

  it('says on the pill and in the device list that a host serves files only, and why', () => {
    const t = setup({ controlPlane: plane(target('ssh:alpine', 'ssh', 'alpine', { active: true, limit: { reason: 'musl' } })) })
    expect(t.view.container.querySelector('[data-ssh-files-only]')?.textContent).toBe(en['ssh.filesOnlyShort'])
    expect(t.trigger().title).toContain('musl')
    t.open()
    t.pick('SSH')
    expect(document.querySelector('[data-ssh-limit="musl"]')?.textContent).toContain('apk add nodejs')
  })
})

describe('agent computers', () => {
  const give = en['targetPill.newContainer']

  it('offers setup instead of assigning an SSH host when the local runtime is missing', async () => {
    const snapshot = desks([], { agentsWithoutComputer: [{ residentId: 'r1', name: 'Scout', role: '' }] })
    const t = setup({ controlPlane: plane(), desks: {
      ...snapshot, containerRuntime: { ...snapshot.containerRuntime, canProvisionLocalContainer: false,
        installOptions: [{ id: 'docker', label: 'Docker', url: 'https://www.docker.com/' },
          { id: 'darwin-colima', label: 'Colima', canStart: true }] },
    } })
    const retry = vi.spyOn(t.model, 'reprobeContainerRuntime').mockResolvedValue(undefined)
    t.open()
    t.pick(en['targetPill.container'])
    await act(async () => { t.pick(give) })
    expect(t.view.queryByRole('menuitem', menuitem('Scout'))).toBeNull()
    expect(t.view.getByRole('link', { name: 'Docker' })).toBeTruthy()
    const start = vi.spyOn(t.model, 'runDeskLifecycle').mockResolvedValue(true)
    fireEvent.click(t.view.getByRole('button', { name: 'Start Colima' }))
    expect(start).toHaveBeenCalledWith({ action: 'start-runtime', runtimeId: 'darwin-colima' })
    fireEvent.click(t.view.getByRole('button', { name: en['lifecycle.runtimeReprobe'] }))
    expect(retry).toHaveBeenCalledOnce()
    expect(t.switchTarget).not.toHaveBeenCalled()
  })

  it('offers automatic setup, asks about a VPN and needs a manual runtime install', async () => {
    const snapshot = desks([], { agentsWithoutComputer: [{ residentId: 'r1', name: 'Scout', role: '' }] })
    const t = setup({ controlPlane: plane(), desks: {
      ...snapshot, containerRuntime: { ...snapshot.containerRuntime, canProvisionLocalContainer: false,
        canBootstrapLocalContainer: true,
        network: { route: 'none', cause: 'vpn-consent', vpnConsent: false } },
    } })
    t.open()
    t.pick(en['targetPill.container'])
    await act(async () => { t.pick(give) })
    expect(t.view.getByText(en['lifecycle.bootstrap'])).toBeTruthy()
    expect(t.view.getByText(en['network.cause.vpn-consent'])).toBeTruthy()
    const allow = vi.spyOn(t.model, 'runDeskLifecycle').mockResolvedValue(true)
    fireEvent.click(t.view.getByRole('button', { name: en['network.vpnAllow'] }))
    expect(allow).toHaveBeenCalledWith({ action: 'vpn-access', allowed: true })
    expect(t.view.getByRole('menuitem', menuitem('Scout'))).toBeTruthy()
    expect(t.view.queryByText(en['lifecycle.runtimeMissingBody'])).toBeNull()
  })

  it('reads the desk list before offering which Agent gets the computer', async () => {
    const t = setup({ controlPlane: plane() })
    t.refreshDesks.mockImplementation(async () => {
      t.model.state.set({ ...t.model.state.getSnapshot(), desks: desks([], { agentsWithoutComputer: [{ residentId: 'r1', name: 'Scout', role: '' }] }) })
    })
    t.open()
    t.pick(en['targetPill.container'])
    await act(async () => { t.pick(give) })
    expect(t.view.getByRole('menuitem', menuitem('Scout'))).toBeTruthy()
  })

  it('states a refusal, then creates the computer and works in it', async () => {
    const snapshot = desks([], { agentsWithoutComputer: [{ residentId: 'r1', name: 'Scout', role: '' }] })
    const t = setup({ controlPlane: plane(), desks: snapshot })
    const run = vi.spyOn(t.model, 'runDeskLifecycle').mockImplementationOnce(async () => {
      t.model.state.set({ ...t.model.state.getSnapshot(), deskError: 'Needs approval' })
      return false
    })
    t.open()
    t.pick(en['targetPill.container'])
    await act(async () => { t.pick(give) })
    await act(async () => { t.pick('Scout') })
    expect(run).toHaveBeenLastCalledWith({ action: 'give', residentId: 'r1', sizePreset: 'small', source: 'local-docker' })
    expect(t.view.getByRole('alert').textContent).toBe('Needs approval')

    run.mockImplementationOnce(async () => {
      t.model.state.set({ ...t.model.state.getSnapshot(), desks: desks([
        { id: 'vm:r1', place: 'own', residentId: 'r1', environmentId: 'env-r1', agentName: 'Scout' } as DeskListSnapshot['desks'][number],
      ], { agentsWithoutComputer: snapshot.agentsWithoutComputer }) })
      return true
    })
    await act(async () => { t.pick('Scout') })
    expect(t.switchTarget).toHaveBeenLastCalledWith('env-r1')
    expect(t.view.queryByRole('menu')).toBeNull()
  })

  it('says that a computer is starting and takes no second choice until it has started', async () => {
    let done: (value: boolean) => void = () => {}
    const agents = [{ residentId: 'r1', name: 'Scout', role: '' }, { residentId: 'r2', name: 'Relay', role: '' }]
    const t = setup({ controlPlane: plane(), desks: desks([], { agentsWithoutComputer: agents }) })
    const run = vi.spyOn(t.model, 'runDeskLifecycle').mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
    t.open()
    t.pick(en['targetPill.container'])
    await act(async () => { t.pick(give) })
    t.pick('Scout')
    expect(t.view.getByRole('status').textContent).toBe(en['targetPill.startingComputer'])
    const [scout, relay] = [/Scout/, /Relay/].map(name => t.view.getByRole('menuitem', { name }))
    expect([scout?.getAttribute('aria-busy'), scout?.getAttribute('aria-disabled')]).toEqual(['true', 'true'])
    expect([relay?.getAttribute('aria-busy'), relay?.getAttribute('aria-disabled')]).toEqual([null, 'true'])
    t.pick('Relay')
    expect(run).toHaveBeenCalledOnce()
    await act(async () => { done(false) })
    expect(t.view.queryByRole('status')).toBeNull()
    expect(t.view.getByRole('menuitem', menuitem('Relay')).getAttribute('aria-disabled')).toBeNull()
  })

  it('switches nothing when the new computer is not listed, or the menu was closed meanwhile', async () => {
    let done: (value: boolean) => void = () => {}
    const snapshot = desks([], { agentsWithoutComputer: [{ residentId: 'r1', name: 'Scout', role: '' }] })
    const t = setup({ controlPlane: plane(), desks: snapshot })
    vi.spyOn(t.model, 'runDeskLifecycle').mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
    t.open()
    t.pick(en['targetPill.container'])
    await act(async () => { t.pick(give) })
    t.pick('Scout')
    fireEvent.pointerDown(document.body)
    await act(async () => { done(true) })
    expect(t.switchTarget).not.toHaveBeenCalled()
  })
})

describe('the agent browser tab and the bound computer', () => {
  const host = plane(target('host', 'host', 'Host', { active: true }), target('env-1', 'container', ''))

  it('names the Agent whose browser tab is in use and lists it under Agent computer and in search', () => {
    const onOpenBrowser = vi.fn()
    const tabAgent = { targetId: 't' } as never
    const t = setup({ controlPlane: host, desks: desks([tabDesk('Scout')]), browserMeta: { agentTab: tabAgent } as never }, { onOpenBrowser })
    const select = vi.spyOn(t.model, 'selectDesk').mockReturnValue(true)
    const agentTab = en['targetPill.agentBrowser'].replace('{agent}', 'Scout')
    expect(t.trigger().getAttribute('aria-label')).toContain(en['targetPill.agentBrowserTab'].replace('{agent}', 'Scout'))
    t.open()
    expect(t.view.getByRole('menuitem', menuitem(en['targetPill.container'])).textContent).toContain(en['surface.browser'])
    fireEvent.change(t.view.getByRole('searchbox'), { target: { value: 'Scout' } })
    expect(t.view.queryByText(en['targetPill.noMatches'])).toBeNull()
    t.pick(new RegExp(agentTab))
    expect(select).toHaveBeenCalledWith('tab')
    expect(onOpenBrowser).toHaveBeenCalledOnce()
  })

  it('calls an unnamed tab the browser', () => {
    const t = setup({ controlPlane: host, desks: desks([tabDesk()]) }, {
      onOpenBrowser: vi.fn(), operatesBrowserTab: { subscribe: () => () => {}, getSnapshot: () => true },
    })
    t.open()
    t.pick(en['targetPill.container'])
    expect(t.view.getByRole('menuitem', menuitem(en['surface.browser']))).toBeTruthy()
  })

  it('names the recorded device before the Host has listed the devices', () => {
    const recorded = (kind: 'container' | 'ssh' | null) => ({ subscribe: () => () => {}, getSnapshot: () => kind })
    const kindOf = (kind: 'container' | 'ssh' | null) =>
      setup({ status: undefined }, { recordedDevice: recorded(kind) }).trigger().getAttribute('data-target-kind')
    expect(['container', 'ssh', null].map(kind => kindOf(kind as 'container' | 'ssh' | null))).toEqual(['container', 'ssh', 'host'])
  })

  it('leaves the browser place when only this computer is previewed', () => {
    const t = setup({ controlPlane: host, browserMeta: { agentTab: {} } as never, previewOnly: true, activeDeskId: 'mine' })
    expect(t.trigger().getAttribute('data-target-kind')).toBe('host')
    expect(t.trigger().textContent).toBe(en['targetPill.local'])
  })

  it('names the Agent of the bound computer', () => {
    const t = setup({
      controlPlane: plane(target('env-1', 'container', '', { active: true })),
      desks: desks([{
        id: 'd', place: 'own', activeSessionId: SESSION, agentName: 'Scout', label: '', status: 'running', runState: 'idle',
      }]),
    })
    t.open()
    expect(t.view.getByRole('menuitem', menuitem(en['targetPill.container'])).textContent).toContain('Scout')
  })

  it('names the SSH host in use', () => {
    const t = setup({ controlPlane: plane(target('ssh:b', 'ssh', 'build-box', { active: true })) })
    expect(t.trigger().getAttribute('aria-label')).toContain('SSH · build-box')
  })
})

describe('side list and tab-title trigger', () => {
  const rectAt = (left: number, right: number) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left, right, top: 40, bottom: 60, width: right - left, height: 20 } as DOMRect)
  }

  it('opens a group beside the menu on the side with room, following the mouse but not touch', () => {
    vi.stubGlobal('innerWidth', 1000)
    rectAt(600, 900)
    const t = setup({ controlPlane: plane(target('ssh:b', 'ssh', 'build-box')) })
    t.open()
    const ssh = () => t.view.getByRole('menuitem', menuitem('SSH'))
    fireEvent.pointerEnter(ssh(), { pointerType: 'touch' })
    expect(t.view.queryByRole('menu', { name: 'SSH' })).toBeNull()
    fireEvent.pointerEnter(ssh(), { pointerType: 'mouse' })
    const side = t.view.getByRole('menu', { name: 'SSH' })
    expect(side.getAttribute('data-side')).toBe('left')
    // The main menu stays beside the list, and arrows move inside the list that has focus.
    expect(t.view.getByRole('searchbox')).toBeTruthy()
    const box = within(side).getByRole('menuitem', menuitem('build-box'))
    box.focus()
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(within(side).getByRole('menuitem', menuitem(en['targetPill.connectSsh'])))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(t.view.queryByRole('menu', { name: 'SSH' })).toBeNull()
    expect(document.activeElement).toBe(ssh())
  })

  it('offers a way back instead where neither side has room, with arrows moving inside the group', () => {
    vi.stubGlobal('innerWidth', 320)
    rectAt(10, 310)
    const t = setup({ controlPlane: plane(target('ssh:b', 'ssh', 'build-box')) })
    t.open()
    fireEvent.pointerEnter(t.view.getByRole('menuitem', menuitem('SSH')), { pointerType: 'mouse' })
    expect(t.view.queryByRole('menu', { name: 'SSH' })).toBeNull()
    t.pick('SSH')
    const row = t.view.getByRole('menuitem', menuitem('build-box'))
    row.focus()
    fireEvent.keyDown(row, { key: 'End' })
    expect(document.activeElement).toBe(t.view.getByRole('menuitem', menuitem(en['targetPill.connectSsh'])))
    fireEvent.keyDown(t.view.getByRole('menu', { name: en['targetPill.menu'] }), { key: 'Home' })
    expect(document.activeElement).toBe(row)
  })

  it('lists matching agent computers in place of the groups while searching', () => {
    vi.stubGlobal('innerWidth', 1000)
    rectAt(600, 900)
    const t = setup({ controlPlane: plane(target('env-1', 'container', 'studio-vm'), target('ssh:b', 'ssh', 'build-box')) })
    t.open()
    fireEvent.pointerEnter(t.view.getByRole('menuitem', menuitem('SSH')), { pointerType: 'mouse' })
    fireEvent.change(t.view.getByRole('searchbox'), { target: { value: 'studio' } })
    expect(t.view.getByRole('menuitem', menuitem(/studio-vm/))).toBeTruthy()
    expect(t.view.queryByRole('menuitem', menuitem('SSH'))).toBeNull()
  })

  it('lists an unnamed agent computer under its group name, and keeps the Agent list when it arrives after a search began', async () => {
    vi.stubGlobal('innerWidth', 1000)
    rectAt(600, 900)
    const t = setup({ controlPlane: plane(target('env-1', 'container', '')) })
    let read: () => void = () => {}
    t.refreshDesks.mockImplementation(() => new Promise<void>((resolve) => {
      read = () => {
        t.model.state.set({ ...t.model.state.getSnapshot(), desks: desks([], { agentsWithoutComputer: [{ residentId: 'r1', name: 'Scout', role: '' }] }) })
        resolve()
      }
    }))
    t.open()
    fireEvent.pointerEnter(t.view.getByRole('menuitem', menuitem(en['targetPill.container'])), { pointerType: 'mouse' })
    t.pick(en['targetPill.newContainer'])
    fireEvent.change(t.view.getByRole('searchbox'), { target: { value: 'computer' } })
    expect(t.view.getByRole('menuitem', menuitem(new RegExp(en['targetPill.container'])))).toBeTruthy()
    await act(async () => { read() })
    expect(t.view.getByRole('menuitem', menuitem('Scout'))).toBeTruthy()
  })

  it('steps back from choosing an Agent to the agent computers', async () => {
    const t = setup({ controlPlane: plane(), desks: desks([], { agentsWithoutComputer: [{ residentId: 'r1', name: 'Scout', role: '' }] }) })
    t.open()
    t.pick(en['targetPill.container'])
    await act(async () => { t.pick(en['targetPill.newContainer']) })
    fireEvent.keyDown(t.view.getByRole('menuitem', menuitem('Scout')), { key: 'ArrowLeft' })
    expect(t.view.queryByRole('menuitem', menuitem('Scout'))).toBeNull()
    expect(t.view.getByRole('menuitem', menuitem(en['targetPill.newContainer']))).toBeTruthy()
  })

  it('opens from the tab title on a release in place or from the keyboard, not on a drag or another button', async () => {
    const t = setup({ controlPlane: plane() }, { title: <span>Desk</span> })
    const press = (button: number, up: number) => {
      fireEvent.pointerDown(t.trigger(), { button, clientX: 5, clientY: 5 })
      fireEvent(window, new MouseEvent('pointerup', { clientX: up, clientY: 5 }))
    }
    press(2, 5)
    press(0, 80)
    fireEvent.click(t.trigger(), { detail: 1 })
    expect(t.view.queryByRole('menu')).toBeNull()
    press(0, 5)
    expect(t.view.getByRole('menu', { name: en['targetPill.menu'] })).toBeTruthy()
    fireEvent.pointerDown(t.view.getByRole('searchbox'))
    expect(t.view.getByRole('menu', { name: en['targetPill.menu'] })).toBeTruthy()
    fireEvent.click(t.trigger(), { detail: 0 })
    await waitFor(() => { expect(t.view.queryByRole('menu')).toBeNull() })
  })
})
