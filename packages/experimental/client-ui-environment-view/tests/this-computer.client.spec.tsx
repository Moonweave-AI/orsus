// @vitest-environment jsdom
/** This computer in the Host world: shown as a card without reading its screen, until the human picks another view. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { EnvironmentTab, EnvironmentTitle, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { EnvironmentTargetPill } from '../src/client/EnvironmentTargetPill.tsx'
import { EnvironmentViewModel } from '../src/client/model.ts'
import { FakeRemote, ok, SESSION, takeoverOf } from './support/client-fakes.client.ts'

const HOST = { environment: { provider: 'host', os: 'macos', surfaces: ['browser', 'desktop'] }, takeover: null } as const

afterEach(cleanup)

function host(status: Parameters<FakeRemote['status']['mockResolvedValue']>[0] = ok(HOST)) {
  const remote = new FakeRemote()
  remote.status.mockResolvedValue(status)
  const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
  return { remote, model, state: () => model.state.getSnapshot() }
}

describe('EnvironmentViewModel on this computer', () => {
  it('shows this computer once the status arrives, without attaching, and returns to the browser on request', async () => {
    const { remote, model, state } = host()
    model.showThisComputer()
    expect(state().previewOnly).not.toBe(true)
    model.start()
    await vi.waitFor(() => { expect(state()).toMatchObject({ phase: 'ready', previewOnly: true, activeDeskId: 'mine', connection: 'idle' }) })
    expect(remote.handles).toHaveLength(0)
    model.select('browser')
    await vi.waitFor(() => { expect(remote.attached).toEqual(['browser']) })
    model.dispose()
  })

  it('follows the first operation on this computer only', async () => {
    const { model, state } = host()
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('ready') })
    const shown = vi.spyOn(model, 'showThisComputer')
    model.followThisComputer(false)
    model.followThisComputer(true)
    model.followThisComputer(true)
    expect(shown).toHaveBeenCalledOnce()
    expect(state()).toMatchObject({ previewOnly: true, activeDeskId: 'mine' })
    model.dispose()
  })

  it('leaves a takeover and a container world in view', async () => {
    for (const status of [
      ok({ ...HOST, takeover: takeoverOf() }),
      ok({ environment: { provider: 'docker' as const, os: 'linux' as const, surfaces: ['desktop' as const] }, takeover: null }),
    ]) {
      const { model, state } = host(status)
      model.start()
      await vi.waitFor(() => { expect(state().phase).toBe('ready') })
      model.showThisComputer()
      expect(state().activeDeskId).not.toBe('mine')
      model.dispose()
    }
  })
})

describe('EnvironmentTab on this computer', () => {
  it('names this computer and offers the controls of the operation running on it', async () => {
    const { model } = host()
    const operates = createSnapshotStore(true)
    const props = {
      model, useView: bindSnapshotSelector(model.state), t: makeTranslate(en), sessionId: SESSION,
      createViewer: () => new Promise<never>(() => {}), operatesThisComputer: operates,
    } as EnvironmentTabProps
    const view = render(<EnvironmentTab {...props} />)
    const opened = vi.spyOn(model, 'openFullScreen').mockResolvedValue({ opened: true })
    fireEvent.click(await view.findByRole('button', { name: en['dock.thisComputer.openControls'] }))
    expect(opened).toHaveBeenCalledOnce()
    operates.set(false)
    await waitFor(() => { expect(view.getAllByRole('button', { name: en['dock.thisComputer.openCta'] }).length).toBeGreaterThan(0) })
    expect(view.getByRole('region', { name: en['dock.thisComputer.emptyTitle'] })).toBeTruthy()
  })

  it('labels its tab with a laptop and the short name of this computer', async () => {
    const { model, state } = host()
    model.showThisComputer()
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('ready') })
    const useView = bindSnapshotSelector(model.state)
    const props = { useView, t: makeTranslate(en), sessionId: SESSION } as Parameters<typeof EnvironmentTitle>[0]
    const view = render(<EnvironmentTitle {...props} />)
    expect(view.getByText(en['targetPill.local'])).toBeTruthy()
    expect(view.container.querySelector('svg.lucide-laptop')).not.toBeNull()
    model.dispose()
  })

  it('names the browser tab of a Session that operated it, with no live tab attached', async () => {
    const { remote, model, state } = host()
    const desk = { id: 'tab', label: 'Tab', place: 'tab', provider: 'host', status: 'running', runState: 'idle', agentName: 'Ledger' } as const
    const refresh = vi.spyOn(model, 'refreshDesks').mockImplementation(async () => {
      model.state.set({
        ...state(),
        desks: {
          desks: [desk], activeDeskId: 'tab', agentsWithoutComputer: [],
          newComputer: { sizePreset: 'medium', source: 'local-docker', registryMirror: '' },
          containerRuntime: {
            available: true, runtime: 'Docker Desktop', platform: 'macos', message: '', installOptions: [],
            canProvisionLocalContainer: true, hasAlternativeIsolatedProvider: false, otherProviders: [], defaultSizePreset: 'medium',
          },
          thumbnailIntervalMs: 3_000, thumbnailWidth: 152, thumbnailHeight: 95,
        },
      })
    })
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('ready') })
    const view = render(<EnvironmentTargetPill sessionId={SESSION} model={model} useView={bindSnapshotSelector(model.state)}
      t={makeTranslate(en)} onOpenWorkstation={() => {}} onOpenBrowser={() => {}} operatesBrowserTab={createSnapshotStore(true)} />)
    await view.findByRole('button', { name: 'Work in · Ledger’s browser tab' })
    expect(refresh).toHaveBeenCalled()
    expect(remote.handles.length).toBeGreaterThan(0)
    model.dispose()
  })
})

describe('EnvironmentTab desk command failures', () => {
  it.each([
    ['the Host message', 'SCREEN_SESSION_OPEN_FAILED', 'Screen is locked'],
    ['where to turn full-screen control on', 'SCREEN_SESSION_DISABLED', en['dock.fullScreenOff']],
  ])('says %s when this computer could not be opened', async (_case, errorCode, shown) => {
    const { remote, model } = host()
    Object.assign(remote, { openFullScreen: vi.fn(async () => ok({ opened: false, errorCode, message: 'Screen is locked' })) })
    model.showThisComputer()
    const props = {
      model, useView: bindSnapshotSelector(model.state), t: makeTranslate(en), sessionId: SESSION,
    } as EnvironmentTabProps
    const view = render(<EnvironmentTab {...props} />)
    fireEvent.click(await view.findByRole('button', { name: en['dock.thisComputer.openCta'] }))
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(shown) })
  })
})
