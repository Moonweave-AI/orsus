// @vitest-environment jsdom
/** The shell hash router, Work tabs, and sidebar use the same Projects panel. */
import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SlotTestRuntime, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { attachHashRouting } from '@moonweaveai/orsus-client-ui-layout/src/client/hash-routing.ts'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { apply as applySidebar, inject as sidebarInject } from '@moonweaveai/orsus-client-ui-sidebar/client'
import { apply, inject } from '../src/client/index.ts'
import { project, stateOf, task } from './support.client.ts'

usePinnedBrowserLanguages('en-US')

let runtime: SlotTestRuntime | undefined
let routing: ReturnType<typeof attachHashRouting> | undefined
let publishedHash: { readonly getSnapshot: () => string } | undefined

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const id = (value: string): never => value as never

afterEach(async () => {
  routing?.dispose()
  routing = undefined
  try {
    await runtime?.dispose()
  } finally {
    runtime = undefined
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
  }
})

async function openWorkspace(hash: string, kinds: Parameters<typeof stateOf>[0] = {}) {
  window.history.replaceState(null, '', hash)
  const client = await SlotTestRuntime.create()
  runtime = client
  const { ctx, slots, panelInfo } = client
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  slots.installLocale(locale)
  const selectPanel = (id: MainPanelId | null): void => { panelInfo.set({ activePanelId: id }) }
  const shellHash = createSnapshotStore(window.location.hash)
  publishedHash = shellHash
  ctx.provide('layout', { panelInfo, hash: shellHash, selectPanel, toggleSidebar: vi.fn() })
  ctx.provide('uiWorkspace', {
    startSession: vi.fn(), newSessionTarget: createSnapshotStore(undefined),
    searchEntry: createSnapshotStore(undefined), searchRequested: createSnapshotStore(false), openSearch: vi.fn(),
  })
  ctx.provide('shortcuts', { catalog: createSnapshotStore([]), registerFixed: () => () => {}, observeFixedInput: () => () => {} })
  ctx.provide('breadcrumbs', { register: () => () => {} })
  const state = stateOf(kinds)
  ctx.provide('workspaceStore', {
    getSnapshot: () => state,
    subscribe: () => () => {},
    load: async () => {},
    refetch: async () => {},
    activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
  })
  const children = { main: { kind: 'keyed', scope: 'root' }, sidebar: { kind: 'single', scope: 'root' } } as const
  await client.root.declare(children, ({ renderSlot, usePanelInfo }) => {
    const active = usePanelInfo(value => value.activePanelId)
    return (
      <kit.LabToastContext.Provider value={() => {}}>
        {renderSlot('sidebar', { collapsed: false, width: 300 })}
        {active !== null && renderSlot('main', {}, { entryKey: active })}
      </kit.LabToastContext.Provider>
    )
  })
  await client.mount({ apply: applySidebar, inject: sidebarInject })
  await client.mount({ apply, inject })
  await client.mount({
    inject: ['slots'],
    apply: (scope: typeof ctx) => {
      scope.effect(() => scope.slots.register({ name: 'main', key: 'goals' }, () => <div>Standalone Goals</div>))
      scope.effect(() => scope.provide('uiGoalsWorkspaceComponent', () => <div>Embedded Goals</div>))
    },
  })
  routing = attachHashRouting({
    selectPanel,
    hasPanel: id => slots.entries('main').some(entry => entry.options.key === id),
    subscribePanel: listener => panelInfo.subscribe(listener),
    getActivePanel: () => panelInfo.getSnapshot().activePanelId,
    onHashChange: (value) => { shellHash.set(value) },
  })
  return client.renderRoot()
}

const routes = [
  ['#/projects', 'tasks'],
  ['#/projects/overview', 'projects'],
  ['#/projects/goals', 'goals'],
  ['#/projects/calendar', 'calendar'],
] as const

it.each([...routes, ['#/goals', 'goals'], ['#/calendar', 'calendar']] as const)(
  'opens %s on the %s tab and highlights Projects & tasks in the sidebar',
  async (hash, tab) => {
    const view = await openWorkspace(hash)
    const tabs = within(view.getByRole('tablist', { name: 'Projects & tasks' }))
    expect(tabs.getAllByRole('tab')).toHaveLength(4)
    expect(tabs.getByRole('tab', { selected: true }).getAttribute('data-testid')).toBe(`pj-tab-${tab}`)
    const sidebar = within(view.getByRole('navigation', { name: 'Shortcuts' }))
    expect(sidebar.getByRole('button', { name: 'Projects & tasks' }).getAttribute('aria-current')).toBe('page')
    if (tab === 'goals') expect(view.getByText('Embedded Goals')).toBeTruthy()
  },
)

it('writes the canonical hash on tab clicks and restores tabs through Back and Forward', async () => {
  const view = await openWorkspace('#/projects')
  const tabs = within(view.getByRole('tablist', { name: 'Projects & tasks' }))
  const assertSelected = (tab: string) => waitFor(() => {
    expect(tabs.getByRole('tab', { selected: true }).getAttribute('data-testid')).toBe(`pj-tab-${tab}`)
  })
  for (const [hash, tab] of [...routes.slice(1), routes[0]]) {
    fireEvent.click(tabs.getByTestId(`pj-tab-${tab}`))
    expect(window.location.hash).toBe(hash)
    await assertSelected(tab)
  }

  window.history.back()
  await assertSelected('calendar')
  expect(window.location.hash).toBe('#/projects/calendar')
  window.history.forward()
  await assertSelected('tasks')
  expect(window.location.hash).toBe('#/projects')
})

it('opens a linked project as a full page and follows the task link when one of its tasks opens', async () => {
  const view = await openWorkspace('#/projects/project/launch', {
    project: ready([project({ name: 'Launch Q2' })]),
    task: ready([task({ id: id('CAN-2'), title: 'Polish docs', status: 'progress' })]),
  })
  const page = await view.findByRole('region', { name: 'Launch Q2' })
  expect(within(view.getByRole('navigation', { name: 'Projects' })).getByText('Launch Q2')).toBeTruthy()
  fireEvent.click(within(page).getByText('Polish docs'))
  expect(window.location.hash).toBe('#/projects/CAN-2')
  await waitFor(() => { expect(publishedHash?.getSnapshot()).toBe('#/projects/CAN-2') })
  const tabs = within(view.getByRole('tablist', { name: 'Projects & tasks' }))
  expect(tabs.getByRole('tab', { selected: true }).getAttribute('data-testid')).toBe('pj-tab-tasks')
  const taskDrawer = await view.findByRole('complementary', { name: 'Task details' })
  expect(within(taskDrawer).getByText(/(^|· )CAN-2$/)).toBeTruthy()
})

it('keeps the tab for links without an entity id or outside the workspace', async () => {
  const view = await openWorkspace('#/projects/overview')
  const tabs = within(view.getByRole('tablist', { name: 'Projects & tasks' }))
  const visit = async (hash: string, tab: string): Promise<void> => {
    window.location.hash = hash
    await waitFor(() => { expect(publishedHash?.getSnapshot()).toBe(hash) })
    expect(tabs.getByRole('tab', { selected: true }).getAttribute('data-testid')).toBe(`pj-tab-${tab}`)
  }
  await visit('#/projects/project/', 'projects')
  await visit('#/projects//CAN-1', 'projects')
  await visit('#/projects/tasks', 'tasks')
  await visit('#/home', 'tasks')
})

it('opens the task peek from a #/projects/task/<id> link', async () => {
  const view = await openWorkspace('#/projects/task/CAN-2', {
    task: ready([task({ id: id('CAN-2'), title: 'Polish docs', status: 'progress' })]),
  })
  const drawer = await view.findByRole('complementary', { name: 'Task details' })
  expect(within(drawer).getByText(/(^|· )CAN-2$/)).toBeTruthy()
})
