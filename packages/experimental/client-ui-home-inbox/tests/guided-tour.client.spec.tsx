// @vitest-environment jsdom
/** Interactive 5-step first-run guided tour: unit, persistence, 1-click creation, and shell integration tests. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/cantilune-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { BreadcrumbRegistry } from '@moonweaveai/cantilune-client-ui-layout/src/client/breadcrumbs.ts'
import { SidePeekController } from '@moonweaveai/cantilune-client-ui-layout/src/client/side-peek.ts'
import type { MainPanelId, PanelInfo } from '@moonweaveai/cantilune-client-ui-layout/client'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { GuidedTourModal } from '../src/home/GuidedTourModal.tsx'
import { Home } from '../src/home/Home.tsx'
import type { HomeFields } from '../src/home/entity.ts'
import { en } from '../src/home/locales.ts'
import { inject as homeInject, PANEL_ID, registerHome } from '../src/home/mount.ts'
import type { HomeOutcome } from '../src/home/outcome.ts'
import {
  extractCreatedId, isSpaceEmptyForTour, isTourSeen, markTourSeen, shouldAutoOpenTour, tourSeenKey,
  type TourSpaceStatus,
} from '../src/home/tour.ts'
import { home, okOutcome, ready, runner, t, useLocale, useViewOf } from './home.support.client.ts'
import { workspaceStoreStub } from './workspace-store.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  window.localStorage.clear()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function emptyStatus(patch: Partial<TourSpaceStatus> = {}): TourSpaceStatus {
  return {
    spaceId: 'space-fresh',
    docsReady: true,
    docsCount: 0,
    agentsCount: 0,
    projectsCount: 0,
    tasksCount: 0,
    modelsConfigured: false,
    modelCount: 0,
    ...patch,
  }
}

function emptyHomeFields(patch: Partial<HomeFields> = {}): HomeFields {
  return home({
    needsCount: 0,
    running: 0,
    needs: [],
    today: [],
    later: [],
    openTitles: [],
    choices: { projects: [], people: [{ id: 'me', name: 'Mira' }], agents: [] },
    onboarding: {
      dismissed: false,
      steps: [
        { id: 'agent', done: false }, { id: 'task', done: false }, { id: 'invite', done: false },
        { id: 'project', done: false }, { id: 'folder', done: false },
      ],
    },
    ...patch,
  })
}

function StatefulTour(props: {
  readonly status?: TourSpaceStatus
  readonly run?: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onClose?: () => void
  readonly onFinish?: () => void
  readonly onNavigatePanel?: (panel: string) => void
  readonly onOpenModels?: () => void
  readonly onOpenDoc?: (docId: string) => void
  readonly onOpenAutomations?: () => void
  readonly initialStep?: number
}) {
  const [step, setStep] = useState(props.initialStep ?? 0)
  return (
    <GuidedTourModal
      t={t}
      open
      step={step}
      status={props.status ?? emptyStatus()}
      run={props.run ?? runner()}
      onStepChange={setStep}
      onClose={props.onClose ?? vi.fn()}
      onFinish={props.onFinish}
      onNavigatePanel={props.onNavigatePanel}
      onOpenModels={props.onOpenModels}
      onOpenDoc={props.onOpenDoc}
      onOpenAutomations={props.onOpenAutomations}
    />
  )
}

describe('guided tour pure helpers', () => {
  it('tracks seen state per spaceId in localStorage', () => {
    expect(isTourSeen(undefined)).toBe(true)
    expect(isTourSeen('')).toBe(true)
    expect(isTourSeen('sp-1')).toBe(false)
    markTourSeen('sp-1')
    expect(window.localStorage.getItem(tourSeenKey('sp-1'))).toBe('1')
    expect(isTourSeen('sp-1')).toBe(true)
    expect(isTourSeen('sp-2')).toBe(false)
  })

  it('auto-opens only for a fresh, non-dismissed, unseen Space whose docs are ready', () => {
    const fresh = emptyHomeFields()
    const status = emptyStatus()
    expect(isSpaceEmptyForTour(fresh, status)).toBe(true)
    expect(shouldAutoOpenTour(fresh, status)).toBe(true)

    expect(shouldAutoOpenTour(fresh, emptyStatus({ docsReady: false }))).toBe(false)
    expect(shouldAutoOpenTour(fresh, emptyStatus({ docsCount: 1 }))).toBe(false)
    expect(shouldAutoOpenTour(fresh, emptyStatus({ projectsCount: 1 }))).toBe(false)
    expect(shouldAutoOpenTour(fresh, emptyStatus({ tasksCount: 1 }))).toBe(false)
    expect(shouldAutoOpenTour(fresh, emptyStatus({ spaceId: undefined }))).toBe(false)
    expect(shouldAutoOpenTour(emptyHomeFields({ onboarding: { dismissed: true, steps: [] } }), status)).toBe(false)
    expect(shouldAutoOpenTour(undefined, status)).toBe(false)

    markTourSeen('space-fresh')
    expect(shouldAutoOpenTour(fresh, status)).toBe(false)
  })

  it('extracts created ids from strings and objects', () => {
    expect(extractCreatedId('proj-1')).toBe('proj-1')
    expect(extractCreatedId({ id: 'doc-9' })).toBe('doc-9')
    expect(extractCreatedId('')).toBeUndefined()
    expect(extractCreatedId({ id: '' })).toBeUndefined()
    expect(extractCreatedId(null)).toBeUndefined()
  })
})

describe('GuidedTourModal', () => {
  it('renders nothing when closed', () => {
    render(
      <GuidedTourModal t={t} open={false} step={0} status={emptyStatus()} run={runner()}
        onStepChange={vi.fn()} onClose={vi.fn()} />,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('navigates all 5 steps, switches live background panels, and finishes with persistence', () => {
    const onNavigatePanel = vi.fn()
    const onFinish = vi.fn()
    const onClose = vi.fn()
    render(<StatefulTour onNavigatePanel={onNavigatePanel} onFinish={onFinish} onClose={onClose} />)

    expect(screen.getByText('1 / 5')).toBeTruthy()
    expect(onNavigatePanel).toHaveBeenLastCalledWith('home')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['tour.next']) }))
    expect(screen.getByText('2 / 5')).toBeTruthy()
    expect(onNavigatePanel).toHaveBeenLastCalledWith('docs')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['tour.next']) }))
    expect(screen.getByText('3 / 5')).toBeTruthy()
    expect(onNavigatePanel).toHaveBeenLastCalledWith('org-chart')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['tour.next']) }))
    expect(screen.getByText('4 / 5')).toBeTruthy()
    expect(onNavigatePanel).toHaveBeenLastCalledWith('work-projects')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['tour.next']) }))
    expect(screen.getByText('5 / 5')).toBeTruthy()
    expect(onNavigatePanel).toHaveBeenLastCalledWith('customize')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['tour.back']) }))
    expect(screen.getByText('4 / 5')).toBeTruthy()
    expect(onNavigatePanel).toHaveBeenLastCalledWith('work-projects')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['tour.next']) }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['tour.finish']) }))
    expect(onFinish).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
    expect(isTourSeen('space-fresh')).toBe(true)
  })

  it('closes on Escape and Skip while persisting the seen flag', () => {
    const onClose = vi.fn()
    render(<StatefulTour onClose={onClose} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(isTourSeen('space-fresh')).toBe(true)

    window.localStorage.clear()
    cleanup()
    const onSkipClose = vi.fn()
    render(<StatefulTour onClose={onSkipClose} />)
    fireEvent.click(screen.getByRole('button', { name: en['tour.skip'] }))
    expect(onSkipClose).toHaveBeenCalledOnce()
    expect(isTourSeen('space-fresh')).toBe(true)
  })

  it('shows model readiness on step 1 and opens Settings -> Models', () => {
    const onOpenModels = vi.fn()
    const onClose = vi.fn()
    render(
      <StatefulTour
        status={emptyStatus({ modelsConfigured: true, modelCount: 3 })}
        onOpenModels={onOpenModels}
        onClose={onClose}
      />,
    )
    expect(screen.getByText(t('tour.step.home.modelsReady', { count: 3 }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.home.openModels'] }))
    expect(onOpenModels).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('creates a welcome page on step 2 via createDoc + writeDoc and opens it', async () => {
    const run = vi.fn(async (action: string, _input: JsonValue): Promise<HomeOutcome> => {
      if (action === 'createDoc') return { ok: true, value: { id: 'doc-welcome' } }
      return okOutcome()
    })
    const onOpenDoc = vi.fn()
    const onClose = vi.fn()
    render(<StatefulTour initialStep={1} run={run} onOpenDoc={onOpenDoc} onClose={onClose} />)

    const titleInput = screen.getByLabelText(en['tour.step.docs.fieldTitle'])
    fireEvent.change(titleInput, { target: { value: 'Team Handbook' } })
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.docs.action'] }))

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('createDoc', { title: 'Team Handbook' })
      expect(run).toHaveBeenCalledWith('writeDoc', { id: 'doc-welcome', text: en['tour.step.docs.defaultBody'] })
    })
    expect(await screen.findByText(en['tour.created'])).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['tour.step.docs.openCreated'] }))
    expect(onOpenDoc).toHaveBeenCalledWith('doc-welcome')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('creates a starter agent on step 3 and surfaces model-required guidance on failure', async () => {
    const run = vi.fn(async (_action: string, _input: JsonValue): Promise<HomeOutcome> => ({ ok: true, value: { id: 'ag-1' } }))
    render(<StatefulTour initialStep={2} run={run} />)

    fireEvent.change(screen.getByLabelText(en['tour.step.agents.fieldName']), { target: { value: 'Atlas' } })
    fireEvent.change(screen.getByLabelText(en['tour.step.agents.fieldRole']), { target: { value: 'Ops Lead' } })
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.agents.action'] }))

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('createAgent', {
        name: 'Atlas',
        role: 'Ops Lead',
        prompt: en['tour.step.agents.defaultPrompt'],
      })
    })
    expect(await screen.findByText(en['tour.created'])).toBeTruthy()

    cleanup()
    const onOpenModels = vi.fn()
    const failRun = vi.fn(async (): Promise<HomeOutcome> => ({ ok: false, key: 'reason.agent.model-required' }))
    render(<StatefulTour initialStep={2} run={failRun} onOpenModels={onOpenModels} />)
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.agents.action'] }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.home.openModels'] }))
    expect(onOpenModels).toHaveBeenCalledOnce()
  })

  it('creates a starter project and first task on step 4', async () => {
    const run = vi.fn(async (action: string, _input: JsonValue): Promise<HomeOutcome> => {
      if (action === 'createProject') return { ok: true, value: 'proj-start' }
      return { ok: true, value: 'CAN-1' }
    })
    render(<StatefulTour initialStep={3} run={run} />)

    fireEvent.change(screen.getByLabelText(en['tour.step.projects.fieldProject']), { target: { value: 'Launch Q3' } })
    fireEvent.change(screen.getByLabelText(en['tour.step.projects.fieldTask']), { target: { value: 'Draft checklist' } })
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.projects.action'] }))

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('createProject', { name: 'Launch Q3' })
      expect(run).toHaveBeenCalledWith('createTask', { title: 'Draft checklist', project: 'proj-start' })
    })
    expect(await screen.findByText(en['tour.created'])).toBeTruthy()
  })

  it('shows a refused welcome page and a refused starter project without a model shortcut', async () => {
    const refuse = vi.fn(async (): Promise<HomeOutcome> => ({ ok: false, key: 'reason.agent.model-required' }))
    const onOpenModels = vi.fn()
    render(<StatefulTour initialStep={1} run={refuse} onOpenModels={onOpenModels} />)
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.docs.action'] }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['tour.step.home.openModels'] })).toBeNull()
    cleanup()
    render(<StatefulTour initialStep={3} run={refuse} onOpenModels={onOpenModels} />)
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.projects.action'] }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['tour.step.home.openModels'] })).toBeNull()
  })

  it('shows live existing-entity checkmarks when Space already has items', () => {
    render(
      <StatefulTour
        initialStep={1}
        status={emptyStatus({ docsCount: 4, agentsCount: 2, projectsCount: 1, tasksCount: 3 })}
      />,
    )
    expect(screen.getByText(t('tour.alreadyHave', { count: 4 }))).toBeTruthy()
  })
})

describe('Home and shell guided tour integration', () => {
  async function setupShell(spaceId = 'space-new') {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const store = workspaceStoreStub()
    const selectPanel = vi.fn<(id: string) => void>()
    const openSection = vi.fn<(section: string) => void>()
    const openDoc = vi.fn<(pageId: string) => boolean>(() => true)
    const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: PANEL_ID })
    const breadcrumbs = new BreadcrumbRegistry(panelInfo)
    const sidePeek = new SidePeekController({ claim: () => () => {} } as never, () => false)
    const access = { signal: new AbortController().signal, revision: 0, spaceId }
    runtime.ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => access,
      subscribe: () => () => {},
    } as never)
    runtime.ctx.provide('workspaceStore', store as never)
    runtime.ctx.provide('breadcrumbs', breadcrumbs)
    runtime.ctx.provide('sidePeek', sidePeek)
    runtime.ctx.provide('layout', { selectPanel, panelInfo } as never)
    runtime.ctx.provide('settingsNavigation' as never, { openSection } as never)
    runtime.ctx.provide('uiSpaceDocsOpener' as never, openDoc as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'sidebar.onboarding': { kind: 'single', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'shell.peek': { kind: 'keyed', scope: 'root' },
    })
    await runtime.mount({ inject: ['slots'], apply: (ctx) => {
      for (const key of ['docs', 'org-chart', 'work-projects', 'customize', 'automations']) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: key as MainPanelId }, () => null))
      }
    } })
    await runtime.mount({ inject: [...homeInject], apply: (ctx) => { registerHome(ctx) } })
    return { runtime, store, selectPanel, openSection, openDoc }
  }

  it('auto-opens once for a fresh Space, invokes workspaceStore.act, and re-opens from OnboardingPill', async () => {
    const { runtime, store, selectPanel } = await setupShell('space-fresh-1')
    const overlay = runtime.renderSlot('shell.overlay', {})
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true })

    act(() => {
      store.publish('home', { status: 'ready', refreshing: false, byId: new Map(), items: [{ id: 'me', ...emptyHomeFields() }] })
      store.publish('doc', { status: 'ready', refreshing: false, byId: new Map(), items: [] })
    })

    // Auto-opened on step 1
    expect(await overlay.view.findByRole('dialog')).toBeTruthy()
    expect(overlay.view.getByText('1 / 5')).toBeTruthy()

    // Navigate to Docs step & 1-click create
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'doc-1' }, id: 'a1', patches: [] })
    store.act.mockResolvedValueOnce({ ok: true, value: { id: 'doc-1', headRevisionId: 'r1' }, id: 'a2', patches: [] })
    fireEvent.click(overlay.view.getByRole('button', { name: new RegExp(en['tour.next']) }))
    expect(selectPanel).toHaveBeenLastCalledWith('docs')
    fireEvent.click(overlay.view.getByRole('button', { name: en['tour.step.docs.action'] }))
    await waitFor(() => {
      expect(store.act).toHaveBeenCalledWith('createDoc', { title: en['tour.step.docs.defaultTitle'] })
      expect(store.act).toHaveBeenCalledWith('writeDoc', { id: 'doc-1', text: en['tour.step.docs.defaultBody'] })
    })

    // Close tour -> persists seen flag in localStorage
    fireEvent.click(overlay.view.getByRole('button', { name: en['tour.close'] }))
    expect(overlay.view.queryByRole('dialog')).toBeNull()
    expect(isTourSeen('space-fresh-1')).toBe(true)

    // Re-open from OnboardingPill
    fireEvent.click(pill.view.getByRole('button', { name: t('onboarding.left', { count: 5 }) }))
    expect(await overlay.view.findByRole('dialog')).toBeTruthy()
  })

  it('shows the empty-space banner and header button on Home to launch the guided tour', () => {
    const onOpenTour = vi.fn()
    render(
      <Home
        t={t}
        useView={useViewOf(ready(emptyHomeFields()))}
        useLocale={useLocale}
        run={runner()}
        reload={vi.fn()}
        openItem={vi.fn()}
        onOpenTour={onOpenTour}
      />,
    )
    expect(screen.getByText(en['tour.bannerTitle'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['tour.startButton'] }))
    fireEvent.click(screen.getByRole('button', { name: en['tour.reopenButton'] }))
    expect(onOpenTour).toHaveBeenCalledTimes(2)
  })
})
