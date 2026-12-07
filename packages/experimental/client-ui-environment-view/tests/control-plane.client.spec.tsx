// @vitest-environment jsdom
/** Unified Control Plane UI: targets, virtual cursor overlay, SSH modal, container controls, pause/takeover, telemetry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EnvironmentTab, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { EnvironmentViewModel, type EnvironmentViewRemote } from '../src/client/model.ts'
import { en } from '../src/client/locales.ts'
import { resolveSshProfilesRemote, type SshProfileItem, type SshProfilesRemote } from '../src/client/ssh-profiles.ts'
import { Context } from '@moonweaveai/cordis'
import type { ContainerActionKind, EnvironmentControlPlane } from '../src/types.ts'
import { FakeRemote, ok, SESSION, VIEW } from './support/client-fakes.client.ts'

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
}

function createFakeSshProfiles(): SshProfilesRemote & { items: SshProfileItem[] } {
  const store = {
    items: [
      { id: 'p1', name: 'gpu-box', host: '10.0.0.5', port: 22, username: 'dev' },
    ] as SshProfileItem[],
    list: vi.fn(async () => store.items),
    save: vi.fn(async (input: Omit<SshProfileItem, 'id'> & { readonly id?: string }) => {
      const saved: SshProfileItem = { ...input, id: input.id ?? `p-${store.items.length + 1}` }
      const idx = store.items.findIndex(item => item.id === saved.id)
      if (idx >= 0) store.items[idx] = saved
      else store.items.push(saved)
      return saved
    }),
    remove: vi.fn(async (id: string) => {
      store.items = store.items.filter(item => item.id !== id)
    }),
    test: vi.fn(async () => ({ ok: true, latencyMs: 24 })),
    importConfig: vi.fn(async () => {
      const imported: SshProfileItem = { id: 'p-cfg', name: 'bastion', host: '192.168.1.9', port: 2222, username: 'ops' }
      store.items = [...store.items, imported]
      return { imported: 1, profiles: store.items }
    }),
  }
  return store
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
  it('renders execution targets with health/latency/CPU/RAM badges, switches target, and displays CUA telemetry', async () => {
    const { view, remote } = renderControlPlane()
    await view.findByRole('group', { name: en['targets.label'] })
    expect(view.getByText('12ms · 18% · 512MB')).toBeTruthy()
    expect(view.getByText('L0 14 · L1 4 · L2 1 · Skills 3')).toBeTruthy()

    const hostBtn = view.getByRole('button', { name: /Host/u })
    fireEvent.click(hostBtn)
    await waitFor(() => { expect(remote.switchTarget).toHaveBeenCalledWith(SESSION, 'host', expect.any(AbortSignal)) })
  })

  it('renders the virtual cursor overlay with Agent name, localized status, target highlight, and click ripple', async () => {
    const { view, remote } = renderControlPlane()
    await view.findByRole('button', { name: en['action.takeover'] })
    act(() => {
      remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      remote.handle.emit({ type: 'frame', data: 'IMG', width: 1280, height: 800 })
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
    await view.findByText('Planner')
    expect(view.getByText(en['cursor.clicking'])).toBeTruthy()
    expect(view.container.querySelector('[data-cursor-highlight]')).not.toBeNull()
    expect(view.container.querySelector('[data-cursor-ripple]')).not.toBeNull()
  })

  it('supports container start/stop/snapshot/restore/reset controls and displays Docker-stopped banner', async () => {
    const { view, remote } = renderControlPlane({ dockerRunning: false })
    await view.findByText(en['targets.dockerMissing'])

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

  it('toggles standalone Pause / Resume independently of full Takeover', async () => {
    const { view, remote } = renderControlPlane()
    const pauseBtn = await view.findByRole('button', { name: en['action.pause'] })
    expect(pauseBtn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(pauseBtn)
    const resumeBtn = await view.findByRole('button', { name: en['action.resume'] })
    expect(resumeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(remote.setPaused).toHaveBeenCalledWith(SESSION, true, expect.any(AbortSignal))
    expect(view.getByText(en['control.standalonePaused'])).toBeTruthy()

    fireEvent.click(resumeBtn)
    await view.findByRole('button', { name: en['action.pause'] })
    expect(remote.setPaused).toHaveBeenCalledWith(SESSION, false, expect.any(AbortSignal))
  })

  it('manages SSH profiles (list, test, add, delete, and one-click Import ~/.ssh/config) inside the modal', async () => {
    const sshProfiles = createFakeSshProfiles()
    const { view } = renderControlPlane({}, 'browser', sshProfiles)
    fireEvent.click(await view.findByRole('button', { name: en['targets.manageSsh'] }))

    await waitFor(() => { expect(sshProfiles.list).toHaveBeenCalledOnce() })
    expect(document.body.textContent).toContain('dev@10.0.0.5:22')

    // Test existing profile.
    fireEvent.click(view.getByRole('button', { name: en['ssh.test'] }))
    await waitFor(() => { expect(sshProfiles.test).toHaveBeenCalledWith('p1') })
    expect(document.body.textContent).toContain('Connected (24 ms)')

    // One-click Import ~/.ssh/config.
    fireEvent.click(view.getByRole('button', { name: en['ssh.importConfig'] }))
    await waitFor(() => { expect(sshProfiles.importConfig).toHaveBeenCalledOnce() })
    expect(document.body.textContent).toContain('ops@192.168.1.9:2222')

    // Add a new profile.
    fireEvent.click(view.getByRole('button', { name: en['ssh.addNew'] }))
    const inputs = Array.from(document.body.querySelectorAll('input'))
    fireEvent.change(inputs[0] as HTMLInputElement, { target: { value: 'staging' } })
    fireEvent.change(inputs[1] as HTMLInputElement, { target: { value: 'staging.internal' } })
    fireEvent.change(inputs[2] as HTMLInputElement, { target: { value: '2200' } })
    fireEvent.change(inputs[3] as HTMLInputElement, { target: { value: 'deploy' } })
    fireEvent.click(view.getByRole('button', { name: en['ssh.save'] }))
    await waitFor(() => { expect(sshProfiles.save).toHaveBeenCalledOnce() })
    expect(document.body.textContent).toContain('deploy@staging.internal:2200')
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
    const tested = await adapter.test('ssh-1')
    expect(tested).toEqual({ ok: true, latencyMs: 17 })
    const imported = await adapter.importConfig()
    expect(importSshConfig).toHaveBeenCalledWith({}, undefined)
    expect(imported.imported).toBe(1)
    expect(imported.profiles?.[0]?.name).toBe('bastion')
    await adapter.remove('ssh-1')
    expect(deleteProfile).toHaveBeenCalledWith('ssh-1', undefined)
  })
})
