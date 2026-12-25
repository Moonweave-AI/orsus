// @vitest-environment jsdom
/** Guided tour navigation, setup actions, and sidebar integration. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import type { ModelCatalog } from '@moonweaveai/orsus-api-remotes/client'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { BreadcrumbRegistry } from '@moonweaveai/orsus-client-ui-layout/src/client/breadcrumbs.ts'
import { SidePeekController } from '@moonweaveai/orsus-client-ui-layout/src/client/side-peek.ts'
import type { MainPanelId, PanelInfo } from '@moonweaveai/orsus-client-ui-layout/client'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { GuidedTourModal } from '../src/home/GuidedTourModal.tsx'
import type { HomeFields } from '../src/home/entity.ts'
import { en } from '../src/home/locales.ts'
import { inject as homeInject, PANEL_ID, registerHome } from '../src/home/mount.ts'
import type { HomeOutcome } from '../src/home/outcome.ts'
import { extractCreatedId, type TourSpaceStatus } from '../src/home/tour.ts'
import { home, okOutcome, runner, t } from './home.support.client.ts'
import { workspaceStoreStub } from './workspace-store.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function emptyStatus(patch: Partial<TourSpaceStatus> = {}): TourSpaceStatus {
  return {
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
      onNavigatePanel={props.onNavigatePanel}
      onOpenModels={props.onOpenModels}
      onOpenDoc={props.onOpenDoc}
      onOpenAutomations={props.onOpenAutomations}
    />
  )
}

describe('guided tour pure helpers', () => {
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

  it('navigates all five steps, switches background panels, and closes on Finish', () => {
    const onNavigatePanel = vi.fn()
    const onClose = vi.fn()
    render(<StatefulTour onNavigatePanel={onNavigatePanel} onClose={onClose} />)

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
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes on Escape and Skip', () => {
    const onClose = vi.fn()
    render(<StatefulTour onClose={onClose} />)
    const close = screen.getByRole('button', { name: en['tour.close'] })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    cleanup()
    const onSkipClose = vi.fn()
    render(<StatefulTour onClose={onSkipClose} />)
    fireEvent.click(screen.getByRole('button', { name: en['tour.skip'] }))
    expect(onSkipClose).toHaveBeenCalledOnce()
  })

  it('dismisses on a backdrop click and opens Automations from Customize', () => {
    const onClose = vi.fn()
    const onOpenAutomations = vi.fn()
    render(<StatefulTour initialStep={4} onClose={onClose} onOpenAutomations={onOpenAutomations} />)
    const dialog = screen.getByRole('dialog')
    fireEvent.click(dialog)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(dialog.parentElement!)
    expect(onClose).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.customize.openAutomations'] }))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onOpenAutomations).toHaveBeenCalledOnce()
  })

  it('shows connected models as done without a setup prompt', () => {
    render(<StatefulTour status={emptyStatus({ modelsConfigured: true, modelCount: 3 })} onOpenModels={vi.fn()} />)
    expect(screen.getByText(t('tour.step.home.modelsReady', { count: 3 }))).toBeTruthy()
    expect(screen.getByRole('button', { name: en['tour.step.home.label'] }).getAttribute('data-done')).toBe('true')
    expect(screen.queryByText(en['tour.step.home.modelsHint'])).toBeNull()
    expect(screen.queryByRole('button', { name: en['tour.step.home.openModels'] })).toBeNull()
  })

  it('says one model is ready in the singular', () => {
    render(<StatefulTour status={emptyStatus({ modelsConfigured: true, modelCount: 1 })} onOpenModels={vi.fn()} />)
    expect(screen.getByText('1 model ready')).toBeTruthy()
  })

  it('honors a connected provider without a model count', () => {
    render(<StatefulTour status={emptyStatus({ modelsConfigured: true, modelCount: undefined })} onOpenModels={vi.fn()} />)
    expect(screen.getByText(en['tour.step.home.modelReadySingle'])).toBeTruthy()
    expect(screen.queryByText(en['tour.step.home.modelsHint'])).toBeNull()
    expect(screen.queryByRole('button', { name: en['tour.step.home.openModels'] })).toBeNull()
  })

  it('opens Models settings when the catalog confirms there are no models', () => {
    const onOpenModels = vi.fn()
    const onClose = vi.fn()
    render(<StatefulTour onOpenModels={onOpenModels} onClose={onClose} />)
    expect(screen.getByText(en['tour.step.home.modelsHint'])).toBeTruthy()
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

  it('opens the Docs page when creation succeeds without a document id', async () => {
    const onClose = vi.fn()
    const onOpenDoc = vi.fn()
    const onNavigatePanel = vi.fn()
    const run = runner()
    render(<StatefulTour initialStep={1} run={run} onClose={onClose}
      onOpenDoc={onOpenDoc} onNavigatePanel={onNavigatePanel} />)
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.docs.action'] }))
    const openCreated = await screen.findByRole('button', { name: en['tour.step.docs.openCreated'] })
    onNavigatePanel.mockClear()
    fireEvent.click(openCreated)
    expect(run).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
    expect(onNavigatePanel).toHaveBeenCalledExactlyOnceWith('docs')
    expect(onOpenDoc).not.toHaveBeenCalled()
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

  it('shows completed steps without asking members to recreate existing items', () => {
    render(
      <StatefulTour
        initialStep={1}
        status={emptyStatus({ docsCount: 4, agentsCount: 2, projectsCount: 1, tasksCount: 3 })}
      />,
    )
    expect(screen.getByText(t('tour.alreadyHave', { count: 4 }))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['tour.step.docs.action'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.agents.label'] }))
    expect(screen.getByText(t('tour.alreadyHave', { count: 2 }))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['tour.step.agents.action'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['tour.step.projects.label'] }))
    expect(screen.getByText(t('tour.alreadyHave', { count: 4 }))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['tour.step.projects.action'] })).toBeNull()
  })
})

describe('Home and shell guided tour integration', () => {
  type CatalogReply = { ok: true; value: ModelCatalog } | { ok: false }
  type SessionRemote = { modelCatalog?: () => Promise<CatalogReply> }

  async function setupShell(session?: SessionRemote) {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const store = workspaceStoreStub()
    const selectPanel = vi.fn<(id: string) => void>()
    const openSection = vi.fn<(section: string) => void>()
    const openDoc = vi.fn<(pageId: string) => boolean>(() => true)
    const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: PANEL_ID })
    const breadcrumbs = new BreadcrumbRegistry(panelInfo)
    const sidePeek = new SidePeekController({ claim: () => () => {} } as never, () => false)
    const access = { signal: new AbortController().signal, revision: 0, spaceId: 'space-fresh' }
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
    if (session !== undefined) runtime.remote.provideNamespaces({ session })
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

  it('starts a configured fresh Space with only the compact Getting started entry', async () => {
    const catalog = Promise.withResolvers<{ ok: true; value: ModelCatalog }>()
    const { runtime, store } = await setupShell({ modelCatalog: () => catalog.promise })
    const page = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    const overlay = runtime.renderSlot('shell.overlay', {})
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })

    act(() => {
      store.publish('home', { status: 'ready', refreshing: false, byId: new Map(), items: [{ id: 'me', ...emptyHomeFields() }] })
      store.publish('doc', { status: 'ready', refreshing: false, byId: new Map(), items: [] })
    })

    const entry = pill.view.getByRole('button', { name: en['onboarding.title'] })
    expect(entry.getAttribute('aria-expanded')).toBe('false')
    expect(pill.view.getAllByRole('button')).toEqual([entry])
    expect(pill.view.queryByRole('region', { name: en['onboarding.title'] })).toBeNull()
    expect(overlay.view.queryByRole('dialog')).toBeNull()
    expect(page.view.queryByText(/welcome to your .*space/i)).toBeNull()
    expect(page.view.queryByRole('button', { name: /guided tour/i })).toBeNull()

    fireEvent.click(entry)
    expect(pill.view.getByRole('region', { name: en['onboarding.title'] })).toBeTruthy()
    expect(overlay.view.queryByRole('dialog')).toBeNull()
    fireEvent.click(pill.view.getByRole('button', { name: en['tour.startButton'] }))
    expect(overlay.view.getByRole('dialog', { name: en['tour.step.home.title'] })).toBeTruthy()
    expect(pill.view.queryByRole('button')).toBeNull()
    expect(overlay.view.queryByText(en['tour.step.home.modelsMissing'])).toBeNull()
    expect(overlay.view.queryByText(en['tour.step.home.modelsHint'])).toBeNull()

    await act(async () => {
      catalog.resolve({ ok: true, value: {
        default: { provider: 'configured', model: 'one' }, routableProviders: ['configured'], failures: [],
        groups: [{ id: 'configured', name: 'Configured provider', models: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] }],
      } })
    })
    expect(overlay.view.getByText(t('tour.step.home.modelsReady', { count: 2 }))).toBeTruthy()
    expect(overlay.view.queryByText(en['tour.step.home.modelsHint'])).toBeNull()
    expect(overlay.view.queryByRole('button', { name: en['tour.step.home.openModels'] })).toBeNull()

    fireEvent.click(overlay.view.getByRole('button', { name: en['tour.step.customize.label'] }))
    fireEvent.click(overlay.view.getByRole('button', { name: en['tour.finish'] }))
    expect(overlay.view.queryByRole('dialog')).toBeNull()
    expect(store.act).not.toHaveBeenCalledWith('dismissOnboarding', { dismissed: true })
    expect(pill.view.getByRole('button', { name: en['step.model'] }).hasAttribute('disabled')).toBe(true)
  })

  it('marks only live documents, active projects, and open tasks as existing work', async () => {
    const { runtime, store } = await setupShell({})
    const overlay = runtime.renderSlot('shell.overlay', {})
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    const fields = emptyHomeFields()
    const publish = (kind: string, items: readonly unknown[]) => {
      store.publish(kind, { status: 'ready', refreshing: false, byId: new Map(), items })
    }
    act(() => {
      publish('home', [{ id: 'me', ...fields, onboarding: {
        ...fields.onboarding, steps: [...fields.onboarding.steps, { id: 'model', done: true }],
      } }])
      publish('doc', [null, 'invalid', { id: 'trashed-doc', trashed: true }])
      publish('project', [{ id: 'inactive-project', status: 'archived' }])
      publish('task', [{ id: 'trashed-task', trashed: true }, { id: 'archived-task', archived: true }])
    })
    fireEvent.click(pill.view.getByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(pill.view.getByRole('button', { name: en['tour.startButton'] }))
    expect(overlay.view.getByText(en['tour.step.home.modelReadySingle'])).toBeTruthy()
    const docs = overlay.view.getByRole('button', { name: en['tour.step.docs.label'] })
    const projects = overlay.view.getByRole('button', { name: en['tour.step.projects.label'] })
    expect(docs.getAttribute('data-done')).not.toBe('true')
    expect(projects.getAttribute('data-done')).not.toBe('true')

    act(() => {
      publish('doc', [{ id: 'live-doc' }])
      publish('project', [{ id: 'live-project', status: 'active' }])
    })
    expect(docs.getAttribute('data-done')).toBe('true')
    expect(projects.getAttribute('data-done')).not.toBe('true')
    act(() => { publish('task', [{ id: 'open-task', trashed: false, archived: false }]) })
    expect(projects.getAttribute('data-done')).toBe('true')
    fireEvent.click(projects)
    expect(overlay.view.getByText(t('tour.alreadyHave', { count: 2 }))).toBeTruthy()
  })

  it.each(['refused', 'unreachable', 'provider failed'] as const)('clears the missing-model warning when the next catalog read is %s', async (failure) => {
    const empty: ModelCatalog = {
      default: { provider: 'configured', model: 'one' }, routableProviders: [], groups: [], failures: [],
    }
    const pending = Promise.withResolvers<CatalogReply>()
    const modelCatalog = vi.fn<() => Promise<CatalogReply>>().mockResolvedValue({ ok: true, value: empty })
    const { runtime, store } = await setupShell({ modelCatalog })
    await act(async () => {
      store.publish('home', { status: 'ready', refreshing: false, byId: new Map(), items: [{ id: 'me', ...emptyHomeFields() }] })
    })
    const overlay = runtime.renderSlot('shell.overlay', {})
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    fireEvent.click(await pill.view.findByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(pill.view.getByRole('button', { name: en['tour.startButton'] }))
    expect(await overlay.view.findByText(en['tour.step.home.modelsMissing'])).toBeTruthy()
    fireEvent.click(overlay.view.getByRole('button', { name: en['tour.close'] }))

    modelCatalog.mockReturnValue(pending.promise)
    fireEvent.click(pill.view.getByRole('button', { name: en['tour.startButton'] }))
    expect(overlay.view.getByRole('dialog')).toBeTruthy()
    expect(overlay.view.queryByText(en['tour.step.home.modelsMissing'])).toBeNull()
    await act(async () => {
      if (failure === 'unreachable') pending.reject(new Error('Disconnected'))
      else if (failure === 'refused') pending.resolve({ ok: false })
      else pending.resolve({ ok: true, value: {
        ...empty, failures: [{ id: 'configured', name: 'Configured provider', message: 'Catalog unavailable' }],
      } })
    })
    expect(overlay.view.queryByText(en['tour.step.home.modelsMissing'])).toBeNull()
    expect(overlay.view.queryByRole('button', { name: en['tour.step.home.openModels'] })).toBeNull()
  })

  it('creates a doc through workspace actions and reopens the tour from the checklist', async () => {
    const { runtime, store, selectPanel } = await setupShell()
    const overlay = runtime.renderSlot('shell.overlay', {})
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })

    act(() => {
      store.publish('home', { status: 'ready', refreshing: false, byId: new Map(), items: [{ id: 'me', ...emptyHomeFields() }] })
      store.publish('doc', { status: 'ready', refreshing: false, byId: new Map(), items: [] })
    })

    fireEvent.click(pill.view.getByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(pill.view.getByRole('button', { name: en['tour.startButton'] }))
    expect(overlay.view.getByRole('dialog')).toBeTruthy()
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

    fireEvent.click(overlay.view.getByRole('button', { name: en['tour.close'] }))
    expect(overlay.view.queryByRole('dialog')).toBeNull()
    fireEvent.click(pill.view.getByRole('button', { name: en['tour.startButton'] }))
    expect(overlay.view.getByRole('dialog')).toBeTruthy()
    expect(overlay.view.getByText('1 / 5')).toBeTruthy()
  })

  it('keeps the guided tour reachable after checklist dismissal', async () => {
    const { runtime, store } = await setupShell()
    const overlay = runtime.renderSlot('shell.overlay', {})
    const pill = runtime.renderSlot('sidebar.onboarding', { wide: true, checklistHost: null })
    const fields = emptyHomeFields()
    act(() => {
      store.publish('home', { status: 'ready', refreshing: false, byId: new Map(), items: [
        { id: 'me', ...fields, onboarding: { ...fields.onboarding, dismissed: true } },
      ] })
    })
    expect(pill.view.queryByRole('region', { name: en['onboarding.title'] })).toBeNull()
    fireEvent.click(pill.view.getByRole('button', { name: en['tour.reopenButton'] }))
    expect(overlay.view.getByRole('dialog')).toBeTruthy()
  })
})
