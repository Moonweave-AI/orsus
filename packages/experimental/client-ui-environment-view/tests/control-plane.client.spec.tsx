// @vitest-environment jsdom
/** Unified Control Plane UI: targets, virtual cursor overlay, SSH modal, container controls, pause/takeover, telemetry. */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EnvironmentTab, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { EnvironmentTargetPill } from '../src/client/EnvironmentTargetPill.tsx'
import { SshProfileModal } from '../src/client/SshProfileModal.tsx'
import { EnvironmentViewModel, type EnvironmentViewRemote } from '../src/client/model.ts'
import { en } from '../src/client/locales.ts'
import {
  parseSshCommandString,
  resolveSshProfilesRemote,
  type SshProfileItem,
  type SshProfilesRemote,
} from '../src/client/ssh-profiles.ts'
import { Context } from '@moonweaveai/cordis'
import type { ContainerActionKind, DeskListSnapshot, EnvironmentControlPlane } from '../src/types.ts'
import { BOTH, FakeRemote, ok, SESSION, VIEW } from './support/client-fakes.client.ts'

afterEach(cleanup)

const CONTROL_PLANE: EnvironmentControlPlane = {
  targets: [
    { id: 'host', kind: 'host', label: 'Host', provider: 'host', active: false, state: 'running', health: 'healthy', latencyMs: 1 },
    { id: 'env-1', kind: 'container', label: 'Agent Container', provider: 'docker', active: true, state: 'running', health: 'healthy', latencyMs: 12, cpuPercent: 18, memoryMiB: 512 },
    { id: 'ssh-prod', kind: 'ssh', label: 'gpu-box', provider: 'ssh', active: false, state: 'running', health: 'healthy', latencyMs: 42 },
  ],
  snapshots: [
    { id: 'snap-1', label: 'clean-boot', createdAt: 1000 },
  ],
  paused: false,
  dockerRunning: true,
  activeTargetId: 'env-1',
  cuaTelemetry: {
    l0Hits: 14,
    l1Hits: 4,
    l2Fallbacks: 1,
    avgLatencyMs: 8.5,
    zeroTokenRatio: 0.7368,
    compiledSkillsCount: 3,
  },
}

class ControlPlaneFakeRemote extends FakeRemote implements EnvironmentViewRemote {
  plane: EnvironmentControlPlane = CONTROL_PLANE
  controlPlane = vi.fn(async () => ok(this.plane))
  setPaused = vi.fn(async (_id, paused: boolean) => {
    this.plane = { ...this.plane, paused }
    return ok(paused)
  })
  switchTarget = vi.fn(async (_id, targetId: string) => {
    this.plane = {
      ...this.plane,
      activeTargetId: targetId,
      targets: this.plane.targets.map(t => ({ ...t, active: t.id === targetId })),
    }
    return ok(this.plane)
  })
  containerAction = vi.fn(async (_id, action: ContainerActionKind) => {
    if (action === 'snapshot') {
      this.plane = {
        ...this.plane,
        snapshots: [...this.plane.snapshots, { id: 'snap-2', label: 'manual', createdAt: 2000 }],
      }
    }
    return ok(this.plane)
  })
  compileRoutine = vi.fn(async (_id, name: string | null) => ok({
    skillName: name ?? 'checkout-flow',
    stepCount: 4,
    pendingReview: true,
    telemetry: {
      ...CONTROL_PLANE.cuaTelemetry!,
      compiledSkillsCount: 4,
    },
  }))
}

describe('environment command lifetimes', () => {
  it.each([true, false])('refreshes a stale offline warning after the desktop connects (engine available %s)', async (available) => {
    const { model, remote, view } = renderControlPlane({ dockerRunning: false }, 'desktop')
    await view.findByText(en['targets.dockerMissing'])
    const reprobeContainerRuntime = vi.fn(async () => {
      remote.plane = { ...remote.plane, dockerRunning: available }
      return ok({ available })
    })
    Object.assign(remote, { reprobeContainerRuntime })
    await act(async () => { model.desktopReady() })
    expect(reprobeContainerRuntime).toHaveBeenCalledOnce()
    expect(remote.controlPlane).toHaveBeenCalledTimes(2)
    expect(view.queryByText(en['targets.dockerMissing']) !== null).toBe(!available)
  })

  it('rechecks once after a delayed pre-attachment probe and skips subsequent frames', async () => {
    const remote = new ControlPlaneFakeRemote()
    const first = Promise.withResolvers<Awaited<ReturnType<typeof remote.controlPlane>>>()
    remote.controlPlane.mockReturnValueOnce(first.promise)
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    model.start()
    await waitFor(() => { expect(remote.controlPlane).toHaveBeenCalledOnce() })
    const frame = { type: 'frame' as const, data: 'AA==', width: 1, height: 1 }
    remote.handle.emit(frame)
    await waitFor(() => { expect(model.state.getSnapshot().connection).toBe('live') })
    first.resolve(ok({ ...CONTROL_PLANE, dockerRunning: false }))
    await waitFor(() => { expect(model.state.getSnapshot().controlPlane?.dockerRunning).toBe(true) })
    remote.handle.emit(frame)
    await model.refreshControlPlane()
    expect(remote.controlPlane).toHaveBeenCalledTimes(2)
  })

  it('preserves an in-flight target switch when its view mounts again', async () => {
    const remote = new ControlPlaneFakeRemote()
    const result = Promise.withResolvers<Awaited<ReturnType<typeof remote.switchTarget>>>()
    remote.switchTarget.mockReturnValueOnce(result.promise)
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { result.resolve(ok(CONTROL_PLANE)); model.dispose() })
    const switching = model.switchTarget('host')
    model.start()
    expect(model.state.getSnapshot().controlBusy).toBe(true)
    result.resolve(ok({ ...CONTROL_PLANE, activeTargetId: 'host' }))
    await switching
    expect(model.state.getSnapshot().controlBusy).toBe(false)
    expect(model.state.getSnapshot().controlPlane?.activeTargetId).toBe('host')
  })

  it.each(['reload', 'dispose'] as const)('releases cancelled controls on %s without accepting a stale result', async (action) => {
    const remote = new ControlPlaneFakeRemote()
    const result = Promise.withResolvers<Awaited<ReturnType<typeof remote.switchTarget>>>()
    remote.switchTarget.mockReturnValueOnce(result.promise)
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { result.resolve(ok(CONTROL_PLANE)); model.dispose() })
    const switching = model.switchTarget('host')
    expect(model.state.getSnapshot().controlBusy).toBe(true)
    model[action]()
    expect(model.state.getSnapshot().controlBusy).toBe(false)
    await model.switchTarget('ssh-prod')
    result.resolve(ok({ ...CONTROL_PLANE, activeTargetId: 'host' }))
    await switching
    expect(remote.switchTarget).toHaveBeenCalledTimes(2)
    expect(model.state.getSnapshot().controlPlane?.activeTargetId).toBe('ssh-prod')
  })

  it('restarts a metadata read after disposal and ignores the cancelled response', async () => {
    const remote = new ControlPlaneFakeRemote()
    const result = Promise.withResolvers<Awaited<ReturnType<typeof remote.controlPlane>>>()
    remote.controlPlane.mockReturnValueOnce(result.promise)
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { result.resolve(ok(CONTROL_PLANE)); model.dispose() })
    const first = model.refreshControlPlane()
    model.dispose()
    remote.plane = { ...CONTROL_PLANE, activeTargetId: 'host' }
    await model.refreshControlPlane()
    result.resolve(ok(CONTROL_PLANE))
    await first
    expect(remote.controlPlane).toHaveBeenCalledTimes(2)
    expect(model.state.getSnapshot().controlPlane?.activeTargetId).toBe('host')
  })
})

function createFakeSshProfiles() {
  let items: SshProfileItem[] = [
    { id: 'p1', name: 'gpu-box', host: '10.0.0.5', port: 22, username: 'dev' },
  ]
  const list = vi.fn(async () => items)
  const save = vi.fn(async (input: Omit<SshProfileItem, 'id'> & { readonly id?: string }) => {
    const saved: SshProfileItem = { ...input, id: input.id ?? `p-${items.length + 1}` }
    const idx = items.findIndex(item => item.id === saved.id)
    if (idx >= 0) items[idx] = saved
    else items.push(saved)
    return saved
  })
  const remove = vi.fn(async (id: string) => {
    items = items.filter(item => item.id !== id)
  })
  const test = vi.fn<SshProfilesRemote['test']>(async () => ({ ok: true, latencyMs: 24 }))
  const importConfig = vi.fn(async () => {
    const imported: SshProfileItem = { id: 'p-cfg', name: 'bastion', host: '192.168.1.9', port: 2222, username: 'ops' }
    items = [...items, imported]
    return { imported: 1, profiles: items }
  })
  const testDraft = vi.fn<SshProfilesRemote['testDraft']>(async () => ({ ok: true, latencyMs: 24 }))
  const remote: SshProfilesRemote = { list, save, remove, test, testDraft, importConfig }
  return { remote, mocks: { list, save, remove, test, importConfig } }
}

function renderControlPlane(
  planeOverrides: Partial<EnvironmentControlPlane> = {},
  surface: 'browser' | 'desktop' = 'browser',
  sshProfiles?: SshProfilesRemote,
) {
  const remote = new ControlPlaneFakeRemote()
  remote.plane = { ...CONTROL_PLANE, ...planeOverrides }
  const model = new EnvironmentViewModel(SESSION, remote, surface, () => {})
  const props = {
    model,
    useView: bindSnapshotSelector(model.state),
    t: makeTranslate(en),
    sessionId: SESSION,
    sshProfiles,
    createViewer: () => Promise.resolve({ viewOnly: true, disconnect: vi.fn() }),
  } as EnvironmentTabProps
  const view = render(<EnvironmentTab {...props} />)
  return { remote, model, view }
}

describe('EnvironmentTab unified control plane', () => {
  it('keeps a single surface switcher and hides statistics until a browser operation is recorded', async () => {
    const { view } = renderControlPlane({
      cuaTelemetry: { l0Hits: 0, l1Hits: 0, l2Fallbacks: 0, zeroTokenRatio: 0, avgLatencyMs: 0, compiledSkillsCount: 0 },
    })
    await view.findByRole('button', { name: en['surface.desktop'] })
    expect(view.queryByRole('button', { name: en['dock.compileRoutine'] })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: en['header.moreActions'] }))
    fireEvent.click(await view.findByRole('menuitem', { name: en['header.advanced'] }))
    await view.findByRole('button', { name: en['dock.compileRoutine'] })
    expect(view.container.querySelector('[data-zero-token-badge]')).toBeNull()
    expect(view.container.querySelectorAll('[data-surface-switch]')).toHaveLength(1)
  })

  it('renders clean header + bottom control bar without debug toolbar clutter, and switches targets via [...]->Advanced menu', async () => {
    const { view, remote } = renderControlPlane()
    const menuTrigger = await view.findByRole('button', { name: en['header.moreActions'] })
    act(() => {
      remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      remote.handle.emit({
        type: 'browser-meta',
        url: 'https://example.com/',
        title: 'Example',
        canGoBack: false,
        canGoForward: false,
        tabs: [{ targetId: 't1', title: 'Example', url: 'https://example.com/', active: true }],
      })
    })
    // Debug CUA telemetry pill is no longer rendered above the live browser viewport.
    expect(view.queryByText('L0 14 · L1 4 · L2 1 · Skills 3')).toBeNull()
    expect(await view.findAllByRole('button', { name: en['action.takeover'] })).toHaveLength(1)

    fireEvent.click(menuTrigger)
    fireEvent.click(view.getByRole('menuitem', { name: en['header.advanced'] }))
    await view.findByRole('group', { name: en['targets.label'] })
    expect(view.getByText('12ms · 18% · 512MB')).toBeTruthy()

    const hostBtn = view.getByRole('button', { name: /Host/u })
    fireEvent.click(hostBtn)
    await waitFor(() => { expect(remote.switchTarget).toHaveBeenCalledWith(SESSION, 'host', expect.any(AbortSignal)) })
  })

  it('renders the virtual cursor overlay with Agent name, localized status, target highlight, and click ripple', async () => {
    const { view, remote } = renderControlPlane()
    await view.findByRole('button', { name: en['header.moreActions'] })
    act(() => {
      remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      remote.handle.emit({ type: 'frame', data: 'IMG', width: 1280, height: 800 })
      remote.handle.emit({
        type: 'browser-meta',
        url: 'https://example.com/',
        title: 'Example',
        canGoBack: false,
        canGoForward: false,
        tabs: [{ targetId: 't1', title: 'Example', url: 'https://example.com/', active: true }],
      })
      remote.handle.emit({
        type: 'cursor',
        cursor: {
          agentName: 'Planner',
          status: 'clicking',
          x: 640,
          y: 400,
          viewportWidth: 1280,
          viewportHeight: 800,
          targetBounds: { x: 600, y: 380, width: 80, height: 40 },
          clickSeq: 1,
          tier: 'L1',
          updatedAt: 1000,
        },
      })
    })
    await view.findByRole('button', { name: en['action.takeover'] })
    await view.findByText('Planner')
    expect(view.getByText(en['cursor.clicking'])).toBeTruthy()
    const viewport = view.container.querySelector<HTMLElement>('[data-frame-viewport]')!
    expect(viewport.style.aspectRatio).toBe('1280 / 800')
    expect(viewport.querySelector('img')).toBeTruthy()
    expect(viewport.querySelector('[data-cursor-highlight]')).toBeTruthy()
    expect(view.container.querySelector('[data-cursor-ripple]')).not.toBeNull()
  })

  it('supports container start/stop/snapshot/restore/reset controls via Advanced menu and displays Docker-stopped banner', async () => {
    const { view, remote } = renderControlPlane({ dockerRunning: false })
    await view.findByText(en['targets.dockerMissing'])

    fireEvent.click(view.getByRole('button', { name: en['header.moreActions'] }))
    fireEvent.click(view.getByRole('menuitem', { name: en['header.advanced'] }))

    fireEvent.click(view.getByRole('button', { name: en['container.snapshot'] }))
    await waitFor(() => {
      expect(remote.containerAction).toHaveBeenCalledWith(SESSION, 'snapshot', null, null, expect.any(AbortSignal))
    })

    fireEvent.click(view.getByRole('button', { name: en['container.restore'] }))
    await waitFor(() => {
      expect(remote.containerAction).toHaveBeenCalledWith(SESSION, 'restore', 'snap-1', null, expect.any(AbortSignal))
    })

    fireEvent.click(view.getByRole('button', { name: en['container.reset'] }))
    await waitFor(() => {
      expect(remote.containerAction).toHaveBeenCalledWith(SESSION, 'reset', null, null, expect.any(AbortSignal))
    })
  })

  it('toggles standalone Pause / Resume via [...] menu independently of full Takeover', async () => {
    const { view, remote } = renderControlPlane()
    fireEvent.click(await view.findByRole('button', { name: en['header.moreActions'] }))
    const pauseBtn = await view.findByRole('menuitem', { name: en['action.pause'] })
    expect(pauseBtn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(pauseBtn)
    const resumeBtn = await view.findByRole('menuitem', { name: en['action.resume'] })
    expect(resumeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(remote.setPaused).toHaveBeenCalledWith(SESSION, true, expect.any(AbortSignal))
    expect(view.getByText(en['control.standalonePaused'])).toBeTruthy()

    fireEvent.click(resumeBtn)
    await view.findByRole('menuitem', { name: en['action.pause'] })
    expect(remote.setPaused).toHaveBeenCalledWith(SESSION, false, expect.any(AbortSignal))
  })

  it('manages SSH profiles (list, test, add, delete, and one-click Import ~/.ssh/config) inside the modal', async () => {
    const { remote: sshProfiles, mocks } = createFakeSshProfiles()
    const { view } = renderControlPlane({}, 'browser', sshProfiles)
    fireEvent.click(await view.findByRole('button', { name: en['header.moreActions'] }))
    fireEvent.click(view.getByRole('menuitem', { name: en['header.advanced'] }))
    fireEvent.click(await view.findByRole('button', { name: en['targets.manageSsh'] }))

    await waitFor(() => { expect(mocks.list).toHaveBeenCalledOnce() })
    expect(document.body.textContent).toContain('dev@10.0.0.5:22')

    // Test existing profile.
    fireEvent.click(view.getByRole('button', { name: en['ssh.test'] }))
    await waitFor(() => { expect(mocks.test).toHaveBeenCalledWith('p1') })
    expect(document.body.textContent).toContain('Connected (24 ms)')

    // One-click Import ~/.ssh/config.
    fireEvent.click(view.getByRole('button', { name: en['ssh.importConfig'] }))
    await waitFor(() => { expect(mocks.importConfig).toHaveBeenCalledOnce() })
    expect(document.body.textContent).toContain('ops@192.168.1.9:2222')

    // Add a new profile.
    fireEvent.click(view.getByRole('button', { name: en['ssh.addNew'] }))
    fireEvent.change(view.getByLabelText(en['ssh.field.name']), { target: { value: 'staging' } })
    fireEvent.change(view.getByLabelText(en['ssh.field.host']), { target: { value: 'staging.internal' } })
    fireEvent.change(view.getByLabelText(en['ssh.field.username']), { target: { value: 'deploy' } })
    fireEvent.change(view.getByLabelText(en['ssh.field.port']), { target: { value: '65536' } })
    fireEvent.click(view.getByRole('button', { name: en['ssh.save'] }))
    expect(mocks.save).not.toHaveBeenCalled()
    expect(view.getByText(en['ssh.badPort'])).toBeTruthy()
    fireEvent.change(view.getByLabelText(en['ssh.field.port']), { target: { value: '2200' } })
    fireEvent.click(view.getByRole('button', { name: en['ssh.save'] }))
    await waitFor(() => { expect(mocks.save).toHaveBeenCalledOnce() })
    expect(document.body.textContent).toContain('deploy@staging.internal:2200')
  })

  it('reads the SSH profiles again after a failed read', async () => {
    const { remote: sshProfiles } = createFakeSshProfiles()
    const list = vi.fn(async () => await sshProfiles.list()).mockRejectedValueOnce(new Error('offline'))
    const view = render(<SshProfileModal open onClose={() => {}} sshProfiles={{ ...sshProfiles, list }} t={makeTranslate(en)} />)
    fireEvent.click(await view.findByRole('button', { name: en['ssh.retry'] }))
    await waitFor(() => { expect(view.baseElement.textContent).toContain('dev@10.0.0.5:22') })
  })

  it('opens the SSH profiles from a Session without an environment, and offers one add button when none is saved', async () => {
    const { remote: sshProfiles } = createFakeSshProfiles()
    const { view, remote, model } = renderControlPlane({}, 'browser', { ...sshProfiles, list: async () => [] })
    remote.status.mockResolvedValue(ok({ environment: null, takeover: null }))
    act(() => { model.reload() })
    fireEvent.click(await view.findByRole('button', { name: en['targets.manageSsh'] }))
    await view.findByText(en['ssh.empty'])
    fireEvent.click(view.getByRole('button', { name: en['ssh.addNew'] }))
    expect(view.getByLabelText(en['ssh.field.host'])).toBeTruthy()
  })

  it('supports omnibox navigation, Step-In verification banner, Control Glow, trajectory overlay, 4-mode dock, and routine compilation', async () => {
    const onOpenSidebarTab = vi.fn()
    const remote = new ControlPlaneFakeRemote()
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const props = {
      model,
      useView: bindSnapshotSelector(model.state),
      t: makeTranslate(en),
      sessionId: SESSION,
      onOpenSidebarTab,
      createViewer: () => Promise.resolve({ viewOnly: true, disconnect: vi.fn() }),
    } as EnvironmentTabProps
    const view = render(<EnvironmentTab {...props} />)
    await view.findByRole('button', { name: en['header.moreActions'] })
    act(() => {
      remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      remote.handle.emit({
        type: 'browser-meta',
        url: 'https://example.com/',
        title: 'Example',
        canGoBack: false,
        canGoForward: false,
        tabs: [{ targetId: 't1', title: 'Example', url: 'https://example.com/', active: true }],
      })
    })
    await view.findByRole('button', { name: en['action.takeover'] })

    const stage = view.container.querySelector('[data-control-glow]')
    expect(stage?.getAttribute('data-control-glow')).toBe('agent')
    expect(view.container.querySelector('[data-cua-surface-badge]')).toBeNull()
    expect(view.container.querySelector('[data-workstation-dock]')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: en['header.moreActions'] }))
    fireEvent.click(await view.findByRole('menuitem', { name: en['header.advanced'] }))
    expect(view.container.querySelector('[data-zero-token-badge]')?.textContent).toContain('74%')

    // The dock opens Terminal and Files through the sidebar callback.
    fireEvent.click(view.getByRole('button', { name: en['surface.terminal'] }))
    fireEvent.click(view.getByRole('button', { name: en['surface.files'] }))
    expect(onOpenSidebarTab).toHaveBeenCalledWith('terminal')
    expect(onOpenSidebarTab).toHaveBeenCalledWith('files')

    // Routine solidification button compiles and displays result.
    fireEvent.click(view.container.querySelector('[data-compile-routine]')!)
    await waitFor(() => { expect(remote.compileRoutine).toHaveBeenCalledWith(SESSION, null, expect.any(AbortSignal)) })
    expect(view.container.querySelector('[data-routine-status]')?.textContent).toContain('checkout-flow')
    expect(view.container.querySelector('[data-routine-status]')?.textContent).toContain('Approve it in Memory')

    fireEvent.keyDown(document, { key: 'Escape' })
    // Emit browser-meta, trajectory cursor, and step-in verification prompt.
    act(() => {
      remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      remote.handle.emit({ type: 'frame', data: 'IMG', width: 1280, height: 800 })
      remote.handle.emit({
        type: 'browser-meta',
        url: 'https://example.com/login',
        title: 'Sign in',
        canGoBack: true,
        canGoForward: false,
        tabs: [
          { targetId: 't1', title: 'Sign in', url: 'https://example.com/login', active: true },
          { targetId: 't2', title: 'Docs', url: 'https://example.com/docs', active: false },
        ],
      })
      remote.handle.emit({
        type: 'cursor',
        cursor: {
          agentName: 'Operator',
          status: 'clicking',
          x: 640,
          y: 400,
          prevX: 200,
          prevY: 160,
          viewportWidth: 1280,
          viewportHeight: 800,
          targetBounds: { x: 600, y: 380, width: 80, height: 40 },
          targetLabel: 'Verify',
          targetRole: 'button',
          clickSeq: 2,
          tier: 'L1',
          updatedAt: 2000,
        },
      })
      remote.handle.emit({ type: 'step-in', active: true, reason: 'Complete 2FA challenge' })
    })

    await view.findByText('Complete 2FA challenge')
    expect(stage?.getAttribute('data-control-glow')).toBe('step-in')
    expect(view.container.querySelector('[data-cursor-trajectory]')).not.toBeNull()
    expect(view.container.querySelector('[data-cursor-target-pill]')?.textContent).toBe('Verify · button')
    expect(view.container.querySelector('[data-omnibox-tabs]')).not.toBeNull()

    // Take over via Step-In banner -> Control Glow becomes 'human' -> omnibox sends navigate/back/select-tab.
    fireEvent.click(view.getByRole('button', { name: en['stepIn.takeOver'] }))
    await view.findByRole('button', { name: en['stepIn.complete'] })

    const urlInput = view.getByLabelText(en['omnibox.urlLabel'])
    fireEvent.change(urlInput, { target: { value: 'localhost:3000/dashboard' } })
    fireEvent.submit(urlInput.closest('form')!)
    fireEvent.click(view.getByRole('button', { name: en['omnibox.back'] }))
    fireEvent.click(view.getByRole('button', { name: 'Docs' }))
    expect(remote.handle.sent).toEqual([
      { type: 'navigate', url: 'localhost:3000/dashboard' },
      { type: 'browser-nav', action: 'back' },
      { type: 'select-tab', targetId: 't2' },
    ])

    // Return control via Step-In complete CTA dismisses banner.
    fireEvent.click(view.getByRole('button', { name: en['stepIn.complete'] }))
    await waitFor(() => { expect(view.container.querySelector('[data-step-in-banner]')).toBeNull() })
  })

  it('numbers agent computers without a name instead of showing their ids', async () => {
    const remote = new ControlPlaneFakeRemote()
    const nameless = (id: string) => ({ id, kind: 'container' as const, label: '', provider: 'docker', active: false, state: 'running', health: 'healthy' as const })
    remote.plane = { ...remote.plane, targets: [nameless('env_f9a2f337'), nameless('env_0b51c0aa')] }
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    model.start()
    await waitFor(() => { expect(model.state.getSnapshot().controlPlane).toBeDefined() })
    const pill = render(<EnvironmentTargetPill sessionId={SESSION} model={model}
      onOpenWorkstation={vi.fn()} useView={bindSnapshotSelector(model.state)} t={makeTranslate(en)} />)
    fireEvent.keyDown(pill.getByRole('button', { name: /^Work in/ }), { key: 'ArrowDown' })
    fireEvent.click(pill.getByRole('menuitem', { name: 'Agent computer' }))
    const group = pill.getByRole('menu', { name: 'Agent computer' })
    expect(within(group).getByRole('menuitem', { name: /Agent computer 1/ })).toBeTruthy()
    expect(within(group).getByRole('menuitem', { name: /Agent computer 2/ })).toBeTruthy()
    expect(group.textContent).not.toContain('env_')
  })

  it('names a computer after its Agent in the menu, also when another place is active', async () => {
    const snapshot: DeskListSnapshot = {
      desks: [{ id: 'vm:scout', place: 'own', label: '', agentName: 'Scout', environmentId: 'env_a', status: 'running', runState: 'idle' }],
      activeDeskId: 'mine',
      agentsWithoutComputer: [],
      newComputer: { sizePreset: 'medium', source: 'local-docker', registryMirror: '' },
      containerRuntime: {
        available: true, platform: 'macos', message: '', installOptions: [], canProvisionLocalContainer: true,
        hasAlternativeIsolatedProvider: false, otherProviders: [], defaultSizePreset: 'medium',
      },
      thumbnailIntervalMs: 2000,
      thumbnailWidth: 152,
      thumbnailHeight: 95,
    }
    const remote = Object.assign(new ControlPlaneFakeRemote(), { listDesks: async () => ok(snapshot) })
    const container = (id: string) => ({ id, kind: 'container' as const, label: '', provider: 'docker', active: false, state: 'running', health: 'healthy' as const })
    remote.plane = { ...remote.plane, targets: [container('env_a'), container('env_b')] }
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    model.start()
    await waitFor(() => { expect(model.state.getSnapshot().controlPlane).toBeDefined() })
    const pill = render(<EnvironmentTargetPill sessionId={SESSION} model={model}
      onOpenWorkstation={vi.fn()} useView={bindSnapshotSelector(model.state)} t={makeTranslate(en)} />)
    fireEvent.keyDown(pill.getByRole('button', { name: /^Work in/ }), { key: 'ArrowDown' })
    fireEvent.click(pill.getByRole('menuitem', { name: 'Agent computer' }))
    const group = pill.getByRole('menu', { name: 'Agent computer' })
    expect(await within(group).findByRole('menuitem', { name: /Scout’s computer/ })).toBeTruthy()
    // The other computer is the only one without an owner, so it needs no number.
    expect(within(group).queryByRole('menuitem', { name: /Agent computer \d/ })).toBeNull()
  })

  it('offers exactly three device kinds and keeps setup actions inside Agent computer and SSH', async () => {
    const remote = new ControlPlaneFakeRemote()
    remote.plane = {
      ...remote.plane,
      targets: [...remote.plane.targets, {
        id: 'container:own', kind: 'container', label: 'Agent Container', provider: 'docker',
        active: false, state: 'suspended', health: 'healthy',
      }],
    }
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    model.start()
    await waitFor(() => { expect(model.state.getSnapshot().controlPlane).toBeDefined() })
    const manage = vi.fn()
    const pill = render(<EnvironmentTargetPill sessionId={SESSION} model={model}
      onOpenWorkstation={manage} useView={bindSnapshotSelector(model.state)} t={makeTranslate(en)} />)
    const trigger = pill.getByRole('button', { name: 'Work in · Agent computer' })
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })

    const top = pill.getByRole('menu', { name: 'Work in' })
    expect(pill.container.contains(top)).toBe(false)
    const search = within(top).getByRole('searchbox', { name: 'Work in' })
    expect(document.activeElement).toBe(search)
    // A category also shows the current device after its name.
    expect(within(top).getAllByRole('menuitem').map(item => item.getAttribute('aria-label') ?? item.textContent))
      .toEqual(['Local', 'SSH', 'Agent computer'])

    fireEvent.change(search, { target: { value: 'gpu' } })
    expect(within(top).getAllByRole('menuitem')).toEqual([within(top).getByRole('menuitem', { name: /gpu-box/ })])
    fireEvent.change(search, { target: { value: '' } })

    const agent = within(top).getByRole('menuitem', { name: 'Agent computer' })
    fireEvent.keyDown(agent, { key: 'ArrowRight' })
    const group = pill.getByRole('menu', { name: 'Agent computer' })
    expect(within(group).getAllByRole('menuitem', { name: 'Add agent computer' })).toHaveLength(1)
    expect(within(group).getAllByRole('menuitem', { name: /Agent Container/ })).toHaveLength(1)
    const selected = within(group).getByRole('menuitem', { name: /Agent Container/ })
    expect(document.activeElement).toBe(selected)
    fireEvent.keyDown(selected, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(pill.getByRole('menuitem', { name: 'Agent computer' }))

    fireEvent.click(pill.getByRole('menuitem', { name: 'SSH' }))
    const ssh = pill.getByRole('menu', { name: 'SSH' })
    expect(within(ssh).getByRole('menuitem', { name: /gpu-box/ })).toBeTruthy()
    expect(within(ssh).getByRole('menuitem', { name: 'Add SSH host' })).toBeTruthy()
    fireEvent.keyDown(within(ssh).getByRole('menuitem', { name: /gpu-box/ }), { key: 'Escape' })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(pill.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    fireEvent.click(trigger)
    fireEvent.click(pill.getByRole('menuitem', { name: 'Agent computer' }))
    fireEvent.click(pill.getByRole('menuitem', { name: 'Manage computers' }))
    expect(manage).toHaveBeenCalledOnce()
    fireEvent.click(trigger)
    fireEvent.click(pill.getByRole('menuitem', { name: 'Agent computer' }))
    fireEvent.click(pill.getByRole('menuitem', { name: 'Use automatic isolation' }))
    await waitFor(() => { expect(remote.switchTarget).toHaveBeenLastCalledWith(SESSION, 'container:auto', expect.any(AbortSignal)) })
    await waitFor(() => { expect(model.state.getSnapshot().controlBusy).toBe(false) })
    fireEvent.click(trigger)
    fireEvent.click(pill.getByRole('menuitem', { name: 'Agent computer' }))
    fireEvent.click(pill.getByRole('menuitem', { name: 'Add agent computer' }))
    await waitFor(() => { expect(remote.switchTarget).toHaveBeenLastCalledWith(SESSION, 'container:own', expect.any(AbortSignal)) })
  })

  it('opens the add-host form from the device menu', async () => {
    const { remote: sshProfiles } = createFakeSshProfiles()
    const model = new EnvironmentViewModel(SESSION, new ControlPlaneFakeRemote(), 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    await model.refreshControlPlane()
    const pill = render(<EnvironmentTargetPill sessionId={SESSION} model={model} sshProfiles={sshProfiles}
      onOpenWorkstation={vi.fn()} useView={bindSnapshotSelector(model.state)} t={makeTranslate(en)} />)
    fireEvent.click(pill.getByRole('button', { name: 'Work in · Agent computer' }))
    fireEvent.click(pill.getByRole('menuitem', { name: 'SSH' }))
    fireEvent.click(pill.getByRole('menuitem', { name: 'Add SSH host' }))
    expect(pill.queryByRole('menu')).toBeNull()
    expect(await pill.findByLabelText(en['ssh.field.host'])).toBeTruthy()
  })

  it('uses the reported device or execution provider while targets are loading', () => {
    const model = new EnvironmentViewModel(SESSION, new ControlPlaneFakeRemote(), 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    const initial = model.state.getSnapshot()
    const pill = render(<EnvironmentTargetPill sessionId={SESSION} model={model}
      onOpenWorkstation={vi.fn()} useView={bindSnapshotSelector(model.state)} t={makeTranslate(en)} />)
    expect(pill.getByRole('button', { name: 'Work in · This computer' })).toBeTruthy()

    act(() => { model.state.set({ ...initial, status: BOTH }) })
    expect(pill.getByRole('button', { name: 'Work in · Agent computer' })).toBeTruthy()
    act(() => { model.state.set({ ...initial, status: { ...BOTH, environment: { provider: 'ssh', os: 'linux', surfaces: ['desktop'] } } }) })
    expect(pill.getByRole('button', { name: 'Work in · SSH' })).toBeTruthy()
    act(() => {
      model.state.set({ ...initial, status: BOTH, controlPlane: {
        ...CONTROL_PLANE, activeTargetId: 'host',
        targets: CONTROL_PLANE.targets.map(target => ({ ...target, active: target.kind === 'host' })),
      } })
    })
    expect(pill.getByRole('button', { name: 'Work in · This computer' })).toBeTruthy()
  })

  it('handles keyboard navigation, search and outside dismissal in the device picker', async () => {
    // Without room for a side list the group replaces the menu and offers a way back.
    vi.stubGlobal('innerWidth', 200)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const remote = new ControlPlaneFakeRemote()
    remote.plane = {
      ...CONTROL_PLANE,
      targets: CONTROL_PLANE.targets.filter(target => target.kind !== 'host').map(target => ({ ...target, label: '' })),
    }
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    await model.refreshControlPlane()
    const pill = render(<EnvironmentTargetPill sessionId={SESSION} model={model}
      onOpenWorkstation={vi.fn()} useView={bindSnapshotSelector(model.state)} t={makeTranslate(en)} />)
    const trigger = pill.getByRole('button', { name: 'Work in · Agent computer' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown', isComposing: true })
    expect(pill.queryByRole('menu')).toBeNull()
    fireEvent.click(trigger)
    const search = pill.getByRole('searchbox')
    const local = pill.getByRole('menuitem', { name: 'Local' })
    const agent = pill.getByRole('menuitem', { name: 'Agent computer' })
    const ssh = pill.getByRole('menuitem', { name: 'SSH' })
    fireEvent.keyDown(search, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(document.activeElement).toBe(search)
    expect(remote.switchTarget).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(agent)
    fireEvent.keyDown(agent, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(ssh)
    fireEvent.keyDown(ssh, { key: 'Home' })
    expect(document.activeElement).toBe(local)
    fireEvent.keyDown(local, { key: 'End' })
    expect(document.activeElement).toBe(agent)
    fireEvent.keyDown(agent, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(local)
    fireEvent.keyDown(ssh, { key: 'ArrowRight', isComposing: true })
    expect(pill.getByRole('searchbox')).toBe(search)

    fireEvent.click(agent)
    expect(within(pill.getByRole('menu', { name: 'Agent computer' })).getByRole('menuitem', { name: /Agent computer.*12ms/ })).toBeTruthy()
    fireEvent.click(pill.getByRole('button', { name: 'Agent computer' }))
    expect(document.activeElement).toBe(pill.getByRole('menuitem', { name: 'Agent computer' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(pill.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    fireEvent.click(trigger)
    fireEvent.click(trigger)
    expect(pill.queryByRole('menu')).toBeNull()
    fireEvent.click(trigger)
    fireEvent.pointerDown(pill.getByRole('menu'))
    expect(pill.getByRole('menu')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(pill.queryByRole('menu')).toBeNull()

    fireEvent.click(trigger)
    const reopenedSearch = pill.getByRole('searchbox')
    fireEvent.change(reopenedSearch, { target: { value: 'no-device-by-this-name' } })
    expect(pill.getByText(en['targetPill.noMatches'])).toBeTruthy()
    fireEvent.keyDown(reopenedSearch, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(reopenedSearch)
    fireEvent.change(reopenedSearch, { target: { value: 'ssh' } })
    expect(pill.getByRole('menuitem', { name: /SSH.*42ms/ })).toBeTruthy()
    fireEvent.keyDown(reopenedSearch, { key: 'Enter' })
    await waitFor(() => {
      expect(remote.switchTarget).toHaveBeenCalledWith(SESSION, 'ssh-prod', expect.any(AbortSignal))
      expect(model.state.getSnapshot().controlBusy).toBe(false)
    })
    expect(pill.queryByRole('menu')).toBeNull()
    fireEvent.click(trigger)
    const shown = vi.spyOn(model, 'showThisComputer')
    fireEvent.click(pill.getByRole('menuitem', { name: 'Local' }))
    await waitFor(() => { expect(remote.switchTarget).toHaveBeenLastCalledWith(SESSION, 'host', expect.any(AbortSignal)) })
    expect(shown).toHaveBeenCalledOnce()
  })

  it('browses remote folders and connects the Session from the add-host form', async () => {
    expect(parseSshCommandString('ssh -p 2222 -i ~/.ssh/id_ed25519 -J bastion.ops -A dev@gpu.internal:/srv/app')).toEqual({
      host: 'gpu.internal',
      alias: 'gpu.internal',
      port: 2222,
      username: 'dev',
      identityFile: '~/.ssh/id_ed25519',
      proxyJump: 'bastion.ops',
      workspace: '/srv/app',
      forwardAgent: true,
    })
    expect(parseSshCommandString('ssh://alice@10.0.0.7:2202/home/alice/repo')).toEqual({
      host: '10.0.0.7',
      alias: '10.0.0.7',
      port: 2202,
      username: 'alice',
      workspace: '/home/alice/repo',
    })
    expect(parseSshCommandString('   ')).toBeUndefined()

    const { remote: sshProfiles, mocks } = createFakeSshProfiles()
    const browseDirectories = vi.fn(async (input: { readonly path?: string }) => ({
      path: input.path ?? '/home/dev',
      parentPath: '/home',
      entries: [{ name: 'projects', path: '/home/dev/projects' }],
    }))
    const bindSession = vi.fn(async () => {})
    const extendedSsh: SshProfilesRemote = {
      ...sshProfiles,
      test: vi.fn(async () => ({ ok: true, latencyMs: 19, remoteOs: 'linux', hasNode: true, hasHelper: true })),
      browseDirectories,
      bindSession,
    }

    const remote = new ControlPlaneFakeRemote()
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    model.start()
    await waitFor(() => { expect(model.state.getSnapshot().controlPlane).toBeDefined() })

    const onOpenWorkstation = vi.fn()
    const pill = render(
      <EnvironmentTargetPill
        sessionId={SESSION}
        model={model}
        sshProfiles={extendedSsh}
        onOpenWorkstation={onOpenWorkstation}
        useSshModalOpen={select => select(true)}
        setSshModalOpen={() => {}}
        useView={bindSnapshotSelector(model.state)}
        t={makeTranslate(en)}
      />,
    )

    await waitFor(() => { expect(mocks.list).toHaveBeenCalledOnce() })

    fireEvent.click(pill.getByRole('button', { name: en['ssh.addNew'] }))
    for (const [field, value] of [['host', 'prod.example.com'], ['port', '2222'], ['username', 'ops'], ['workspace', '/srv/work']] as const) {
      fireEvent.change(pill.getByLabelText(en[`ssh.field.${field}`]), { target: { value } })
    }

    // Browse remote folders and select a folder.
    fireEvent.click(pill.getByRole('button', { name: en['ssh.browseDirs'] }))
    await waitFor(() => { expect(browseDirectories).toHaveBeenCalledOnce() })
    fireEvent.click(pill.getByRole('button', { name: 'projects' }))
    await waitFor(() => { expect(browseDirectories).toHaveBeenCalledTimes(2) })
    fireEvent.click(pill.getByRole('button', { name: en['ssh.useCurrentDir'] }))

    // Save & connect current session.
    fireEvent.click(pill.getByRole('button', { name: en['ssh.saveAndConnect'] }))
    await waitFor(() => { expect(bindSession).toHaveBeenCalledWith(SESSION, expect.any(String)) })
    model.dispose()
  })

  it('browses the folders of a new profile that has only a host so far', async () => {
    const { remote: sshProfiles, mocks } = createFakeSshProfiles()
    const browseDirectories = vi.fn(async (_input: object) => ({ path: '/home/dev', entries: [] }))
    const remote: SshProfilesRemote = { ...sshProfiles, browseDirectories }
    const view = render(<SshProfileModal open onClose={() => {}} sshProfiles={remote} t={makeTranslate(en)} />)
    await waitFor(() => { expect(mocks.list).toHaveBeenCalledOnce() })
    fireEvent.click(view.getByRole('button', { name: en['ssh.addNew'] }))
    const browse = (): void => { fireEvent.click(view.getByRole('button', { name: en['ssh.browseDirs'] })) }
    browse()
    expect(browseDirectories).not.toHaveBeenCalled()
    fireEvent.change(view.getByLabelText(en['ssh.field.host']), { target: { value: 'gpu.internal' } })
    browse()
    await waitFor(() => { expect(view.getByText('/home/dev')).toBeTruthy() })
    expect(JSON.stringify(browseDirectories.mock.lastCall)).toContain('gpu.internal')
  })

  it('tests a saved profile from the list without a latency it did not measure', async () => {
    const { remote: sshProfiles, mocks } = createFakeSshProfiles()
    mocks.test.mockResolvedValueOnce({ ok: true })
    const view = render(<SshProfileModal open onClose={() => {}} sshProfiles={sshProfiles} t={makeTranslate(en)} />)
    await waitFor(() => { expect(mocks.list).toHaveBeenCalledOnce() })
    fireEvent.click(view.getByRole('button', { name: en['ssh.test'] }))
    await waitFor(() => { expect(document.body.textContent).toContain('Connected') })
    expect(document.body.textContent).not.toContain('Connected (')
  })

  it('states a refused target switch when the tab connects a profile without a bind call', async () => {
    const { remote: sshProfiles } = createFakeSshProfiles()
    const { view, remote } = renderControlPlane({}, 'browser', sshProfiles)
    vi.spyOn(remote, 'switchTarget').mockRejectedValue(new Error('host unreachable'))
    fireEvent.click(await view.findByRole('button', { name: en['header.moreActions'] }))
    fireEvent.click(view.getByRole('menuitem', { name: en['header.advanced'] }))
    fireEvent.click(await view.findByRole('button', { name: en['targets.manageSsh'] }))
    fireEvent.click(await view.findByRole('button', { name: en['ssh.connect'] }))
    await waitFor(() => { expect(view.getByRole('dialog').textContent).toContain('host unreachable') })
  })

  it('tests and browses the fields on screen without saving them, and saves emptied fields as removed', async () => {
    const upsertProfile = vi.fn(async (input: Record<string, unknown>) => ok({ ...input, id: 'ssh-1' }))
    const testConnection = vi.fn(async () => ok({ ok: true, latencyMs: 17 }))
    const listRemoteDirectories = vi.fn(async () => ok({ path: '/home/ml', entries: [] }))
    const listProfiles = vi.fn(async () => ok([{
      id: 'ssh-1', alias: 'gpu', host: '10.0.0.8', port: 22, username: 'ml', credentialRef: 'ORSUS_SSH_SECRET_1', hasCredential: true,
      identityFile: '/keys/gpu', proxyJump: 'bastion', remoteWorkdir: '/srv/work',
    }]))
    const fakeCtx = new Context()
    fakeCtx.provide('remote' as never, { sshProfiles: { listProfiles, upsertProfile, testConnection, listRemoteDirectories } } as never)
    const view = render(<SshProfileModal open onClose={() => {}} sshProfiles={resolveSshProfilesRemote(fakeCtx)} t={makeTranslate(en)} />)
    fireEvent.click(await view.findByRole('button', { name: en['ssh.edit'] }))
    const testNow = (): void => { fireEvent.click(view.getByRole('button', { name: en['ssh.test'] })) }

    // An unchanged form is the saved profile, whose last result the Host keeps.
    testNow()
    await waitFor(() => { expect(testConnection).toHaveBeenLastCalledWith('ssh-1', undefined) })

    for (const label of [en['ssh.field.identityFile'], en['ssh.field.proxyJump']]) {
      fireEvent.change(view.getByLabelText(label), { target: { value: '' } })
    }
    fireEvent.change(view.getByDisplayValue('/srv/work'), { target: { value: '' } })
    fireEvent.change(view.getByLabelText(en['ssh.field.host']), { target: { value: '10.0.0.99' } })
    await waitFor(() => { expect(view.getByRole('button', { name: en['ssh.test'] })).toHaveProperty('disabled', false) })
    testNow()
    const fields = { port: 22, username: 'ml' }
    await waitFor(() => { expect(testConnection).toHaveBeenLastCalledWith(expect.objectContaining({ host: '10.0.0.99', ...fields }), undefined) })
    expect(testConnection.mock.lastCall?.[0 as never]).not.toHaveProperty('credentialRef')
    expect(testConnection.mock.lastCall?.[0 as never]).not.toHaveProperty('identityFile')

    // The result stands for the tested fields only, and browsing uses the fields on screen as well.
    await waitFor(() => { expect(view.getByText(/17/)).toBeTruthy() })
    fireEvent.change(view.getByLabelText(en['ssh.field.host']), { target: { value: '10.0.0.7' } })
    expect(view.queryByText(/17/)).toBeNull()
    fireEvent.click(view.getByRole('button', { name: en['ssh.browseDirs'] }))
    await waitFor(() => { expect(listRemoteDirectories).toHaveBeenCalledWith(expect.objectContaining({ host: '10.0.0.7', ...fields }), undefined) })
    expect(listRemoteDirectories.mock.lastCall?.[0 as never]).not.toHaveProperty('credentialRef')
    expect(upsertProfile).not.toHaveBeenCalled()

    await waitFor(() => { expect(view.getByRole('button', { name: en['ssh.save'] })).toHaveProperty('disabled', false) })
    fireEvent.click(view.getByRole('button', { name: en['ssh.save'] }))
    await waitFor(() => { expect(upsertProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: 'ssh-1', host: '10.0.0.7', identityFile: null, proxyJump: null, remoteWorkdir: null,
    }), undefined) })
  })

  it('reloads the whole list after an import that reports only the new rows', async () => {
    const rows = [{ id: 'ssh-1', alias: 'gpu', host: '10.0.0.8', port: 22, username: 'ml' }]
    const listProfiles = vi.fn(async () => ok([...rows]))
    const importSshConfig = vi.fn(async () => {
      const added = { id: 'ssh-2', alias: 'bastion', host: '10.0.0.9', port: 2222, username: 'ops' }
      rows.push(added)
      return ok({ imported: [added], skipped: [], sourcePath: '/home/user/.ssh/config' })
    })
    const fakeCtx = new Context()
    fakeCtx.provide('remote' as never, { sshProfiles: { listProfiles, importSshConfig } } as never)
    const view = render(<SshProfileModal open onClose={() => {}} sshProfiles={resolveSshProfilesRemote(fakeCtx)} t={makeTranslate(en)} />)
    await view.findByText('ml@10.0.0.8:22')
    fireEvent.click(view.getByRole('button', { name: en['ssh.importConfig'] }))
    await view.findByText('ops@10.0.0.9:2222')
    expect(view.getByText('ml@10.0.0.8:22')).toBeTruthy()
  })

  it('states why a saved profile could not be connected and stays open', async () => {
    const { remote: sshProfiles } = createFakeSshProfiles()
    const onClose = vi.fn()
    const onConnectProfile = vi.fn(async () => { throw new Error('host unreachable') })
    const view = render(<SshProfileModal open onClose={onClose} sshProfiles={sshProfiles}
      onConnectProfile={onConnectProfile} t={makeTranslate(en)} />)
    fireEvent.click(await view.findByRole('button', { name: en['ssh.connect'] }))
    expect((await view.findByRole('status')).textContent).toBe('host unreachable')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('adapts SshProfilesService (listProfiles/upsertProfile/deleteProfile/testConnection/importSshConfig)', async () => {
    const upsertProfile = vi.fn(async (input: Record<string, unknown>) => ok({
      id: 'ssh-1',
      alias: input.alias,
      host: input.host,
      port: input.port,
      username: input.username,
      remoteWorkdir: input.remoteWorkdir,
    }))
    const deleteProfile = vi.fn(async () => ok({ deleted: true }))
    const listProfiles = vi.fn(async () => ok([
      { id: 'ssh-1', alias: 'gpu', host: '10.0.0.8', port: 22, username: 'ml', remoteWorkdir: '/srv/work' },
    ]))
    const testConnection = vi.fn(async () => ok({ ok: true, latencyMs: 17 }))
    const importSshConfig = vi.fn(async () => ok({
      imported: [{ id: 'ssh-2', alias: 'bastion', host: '10.0.0.9', port: 2222, username: 'ops' }],
      skipped: [],
      sourcePath: '/home/user/.ssh/config',
    }))
    const fakeCtx = new Context()
    fakeCtx.provide('remote' as never, {
      sshProfiles: { listProfiles, upsertProfile, deleteProfile, testConnection, importSshConfig },
    } as never)
    const adapter = resolveSshProfilesRemote(fakeCtx)
    expect(adapter).toBeDefined()
    if (adapter === undefined) return
    const listed = await adapter.list()
    expect(listed).toEqual([
      { id: 'ssh-1', name: 'gpu', host: '10.0.0.8', port: 22, username: 'ml', workspace: '/srv/work' },
    ])
    const saved = await adapter.save({
      name: 'gpu',
      host: '10.0.0.8',
      port: 22,
      username: 'ml',
      workspace: '/srv/work',
    })
    expect(upsertProfile).toHaveBeenCalledWith(
      expect.objectContaining({ alias: 'gpu', remoteWorkdir: '/srv/work' }),
      undefined,
    )
    expect(saved.workspace).toBe('/srv/work')
    expect(await adapter.importAlias?.('gpu')).toEqual(listed[0])
    expect(importSshConfig).not.toHaveBeenCalled()
    expect(await adapter.importAlias?.('missing')).toBeUndefined()
    expect(importSshConfig).toHaveBeenCalledWith({ alias: 'missing' }, undefined)
    const tested = await adapter.test('ssh-1')
    expect(tested).toEqual({ ok: true, latencyMs: 17 })
    const imported = await adapter.importConfig()
    expect(importSshConfig).toHaveBeenCalledWith({}, undefined)
    expect(imported).toEqual({ imported: 1 })
    await adapter.remove('ssh-1')
    expect(deleteProfile).toHaveBeenCalledWith('ssh-1', undefined)
  })
})
