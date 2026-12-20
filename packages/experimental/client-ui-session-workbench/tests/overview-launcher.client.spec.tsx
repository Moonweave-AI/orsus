// @vitest-environment jsdom
/** Floating Overview Panel trigger and popover behavior. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { JobsSnapshot, JobView } from '@moonweaveai/orsus-api-job-controller/client'
import type { SidebarRightOpenTab, TabId } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { allowAllAccess } from '@moonweaveai/orsus-client-test-runtime'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { OverviewLauncher, type OverviewLauncherProps } from '../src/client/OverviewLauncher.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const SESSION = 's-overview' as SessionId
const unused = (): never => { throw new Error('Unused hook in OverviewLauncher test') }

function makeSessionsState(): SessionListState {
  return {
    phase: 'ready',
    ids: [SESSION, 's-child' as SessionId, 's-uuid-child' as SessionId, 'resident-internal' as SessionId],
    byId: {
      [SESSION]: {
        id: SESSION,
        displayTitle: 'Main',
        origin: 'main',
        blank: false,
        retainedBy: { mainView: 1 },
      } as never,
      ['s-child' as SessionId]: {
        id: 's-child' as SessionId,
        parentId: SESSION,
        displayTitle: 'Research Worker',
        origin: 'subagent',
        blank: false,
        subagent: { mode: 'continuable' },
        retainedBy: {},
      } as never,
      ['s-uuid-child' as SessionId]: {
        id: 's-uuid-child' as SessionId,
        parentId: SESSION,
        displayTitle: '550e8400-e29b-41d4-a716-446655440000',
        origin: 'subagent',
        blank: false,
        subagent: { mode: 'continuable' },
        retainedBy: {},
      } as never,
      ['resident-internal' as SessionId]: {
        id: 'resident-internal' as SessionId,
        parentId: SESSION,
        displayTitle: 'resident-internal',
        origin: 'subagent',
        blank: false,
        subagent: { mode: 'continuable' },
        retainedBy: {},
      } as never,
    },
    error: null,
  } as never
}

const GIT_STATUS_BODY = JSON.stringify({
  ok: true,
  isRepo: true,
  branch: 'org/v7/integration',
  upstream: null,
  ahead: 0,
  behind: 0,
  staged: [{ path: 'a.ts', status: 'M', added: 12, deleted: 4 }],
  unstaged: [{ path: 'b.ts', status: 'M', added: 5, deleted: 1 }],
  untracked: [],
})

interface LauncherOptions {
  readonly tabs?: readonly SidebarRightOpenTab[]
  readonly jobs?: JobsSnapshot
  readonly openWorkbenchTab?: OverviewLauncherProps['openWorkbenchTab']
}

function renderLauncher(options: LauncherOptions = {}) {
  const openStore = createSnapshotStore(false)
  const sessionStore = createSnapshotStore<SessionId | undefined>(SESSION)
  const tabsStore = createSnapshotStore<readonly SidebarRightOpenTab[]>(options.tabs ?? [])
  const jobsStore = createSnapshotStore<JobsSnapshot>(options.jobs ?? { rows: {}, observed: {} })
  const sessionsState = makeSessionsState()

  const openWorkbenchTab = options.openWorkbenchTab ?? vi.fn()
  const openPlugins = vi.fn()
  const focusTab = vi.fn()
  const openSubagent = vi.fn()
  const fetcher = vi.fn(async () => new Response(GIT_STATUS_BODY, { status: 200, headers: { 'content-type': 'application/json' } }))

  const standard: GlobalStandardProps = {
    usePanelInfo: unused,
    useSessions: selector => selector(sessionsState),
    useSessionStatus: unused,
    useSessionRetainInfo: unused,
    useResource: unused,
    useWorkspaces: unused,
    ...allowAllAccess,
  }

  const useOpen: OverviewLauncherProps['useOpen'] = selector =>
    selector(useSyncExternalStore(listener => openStore.subscribe(listener), () => openStore.getSnapshot()))
  const useActiveSessionId: OverviewLauncherProps['useActiveSessionId'] = selector =>
    selector(useSyncExternalStore(listener => sessionStore.subscribe(listener), () => sessionStore.getSnapshot()))
  const useOpenTabs: OverviewLauncherProps['useOpenTabs'] = selector =>
    selector(useSyncExternalStore(listener => tabsStore.subscribe(listener), () => tabsStore.getSnapshot()))
  const useJobs: OverviewLauncherProps['useJobs'] = selector =>
    selector(useSyncExternalStore(listener => jobsStore.subscribe(listener), () => jobsStore.getSnapshot()))

  const dict: Readonly<Record<string, string>> = en
  const t: OverviewLauncherProps['t'] = (key, params) => {
    const template = dict[key] ?? key
    if (params === undefined) return template
    return Object.entries(params).reduce((acc, [name, value]) => acc.replace(`{${name}}`, String(value)), template)
  }

  const view = render(
    <OverviewLauncher
      {...standard}
      useOpen={useOpen}
      useActiveSessionId={useActiveSessionId}
      useOpenTabs={useOpenTabs}
      useJobs={useJobs}
      useShortcuts={selector => selector([])}
      setOpen={(next) => { openStore.set(next) }}
      openWorkbenchTab={openWorkbenchTab}
      openPlugins={openPlugins}
      focusTab={focusTab}
      openSubagent={openSubagent}
      fetcher={fetcher}
      t={t}
    />,
  )
  const trigger = view.container.querySelector<HTMLButtonElement>('[data-workbench-overview-toggle]')!
  return { view, trigger, openWorkbenchTab, openPlugins, focusTab, openSubagent }
}

const openTab = (kind: string, tabId: string): SidebarRightOpenTab =>
  ({ sessionId: SESSION, tabId: tabId as TabId, kind, contentId: `sidebar://${kind}/${tabId}` })

describe('OverviewLauncher', () => {
  it('toggles floating Overview popover, shows diff stats and counts, opens workbench tabs, and dismisses on Escape', async () => {
    const { view, trigger, openWorkbenchTab } = renderLauncher()
    expect(view.container.querySelector('[data-workbench-overview-toggle]')).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[data-workbench-overview-panel]')).toBeNull()

    act(() => { fireEvent.click(trigger) })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('data-active')).toBe('true')
    const panel = document.querySelector('[data-workbench-overview-panel]')
    expect(panel).not.toBeNull()

    await waitFor(() => {
      expect(document.querySelector('[data-workbench-overview-diff]')?.textContent).toBe('+17-5')
    })
    const subagentText = document.querySelector('[data-workbench-overview-section="subagents"]')?.textContent ?? ''
    expect(subagentText).toContain('Research Worker')
    expect(subagentText).toContain(en['overview.subagentFallback'])
    expect(subagentText).not.toContain('550e8400')
    expect(subagentText).not.toContain('resident-internal')

    const filesItem = document.querySelector<HTMLButtonElement>('[data-workbench-overview-item="files"]')!
    act(() => { fireEvent.click(filesItem) })
    expect(openWorkbenchTab).toHaveBeenCalledWith('files')
    expect(document.querySelector('[data-workbench-overview-panel]')).toBeNull()

    act(() => { fireEvent.click(trigger) })
    act(() => { fireEvent.click(document.querySelector<HTMLButtonElement>('[data-workbench-overview-item="environment"]')!) })
    expect(openWorkbenchTab).toHaveBeenCalledWith('environment')

    act(() => { fireEvent.click(trigger) })
    expect(document.querySelector('[data-workbench-overview-panel]')).not.toBeNull()
    act(() => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(document.querySelector('[data-workbench-overview-panel]')).toBeNull()
  })

  it('lists open side-question and terminal tabs plus jobs, focusing existing tabs and closing the popover', () => {
    const job: JobView = { id: 'job-1' as JobView['id'], kind: 'shell', label: 'build', status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } }
    const { trigger, focusTab, openWorkbenchTab } = renderLauncher({
      tabs: [openTab('side-chat', 'side-1'), openTab('terminal', 'term-1')],
      jobs: { rows: { [SESSION]: [job] }, observed: {} },
    })
    act(() => { fireEvent.click(trigger) })
    const sideSection = document.querySelector('[data-workbench-overview-section="side-questions"]')!
    expect(sideSection.textContent).toContain('#1')
    expect(sideSection.querySelector('[data-workbench-overview-item="side-chat"]')).toBeNull()

    act(() => { fireEvent.click(sideSection.querySelector('button')!) })
    expect(focusTab).toHaveBeenCalledWith(SESSION, 'side-1')
    expect(document.querySelector('[data-workbench-overview-panel]')).toBeNull()

    act(() => { fireEvent.click(trigger) })
    const taskSection = document.querySelector('[data-workbench-overview-section="background-tasks"]')!
    const taskRows = Array.from(taskSection.querySelectorAll('button'))
    expect(taskRows.map(row => row.textContent)).toEqual(expect.arrayContaining(['Terminal #1', 'build']))
    act(() => { fireEvent.click(taskRows.find(row => row.textContent === 'Terminal #1')!) })
    expect(focusTab).toHaveBeenCalledWith(SESSION, 'term-1')

    act(() => { fireEvent.click(trigger) })
    const jobRow = Array.from(document.querySelectorAll('[data-workbench-overview-section="background-tasks"] button'))
      .find(row => row.textContent === 'build')!
    act(() => { fireEvent.click(jobRow) })
    expect(openWorkbenchTab).toHaveBeenCalledWith('terminal')
  })

  it('reports a rejected workbench action without leaving the popover open', async () => {
    const failure = new Error('session unavailable')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { trigger } = renderLauncher({ openWorkbenchTab: () => Promise.reject(failure) })
    act(() => { fireEvent.click(trigger) })
    act(() => { fireEvent.click(document.querySelector<HTMLButtonElement>('[data-workbench-overview-item="files"]')!) })
    await waitFor(() => {
      expect(consoleError).toHaveBeenCalledWith('Overview workbench action failed:', failure)
    })
    expect(document.querySelector('[data-workbench-overview-panel]')).toBeNull()
    consoleError.mockRestore()
  })

  it('aligns overview popover surface, radius, width, weight cap, and narrow container query', () => {
    const css = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-session-workbench/src/client/Workbench.module.css'), 'utf8')
    expect(css).toMatch(/\.overviewPopover \{[^}]*width: min\(326px/u)
    expect(css).toMatch(/\.overviewPopover \{[^}]*--dsw-radius-16/u)
    expect(css).toMatch(/\.overviewPopover \{[^}]*--dsw-bg-float/u)
    expect(css).toContain('@container (max-width: 340px)')
    expect(css).not.toMatch(/font-weight:\s*(?:600|700|800|bold)\b/u)
  })
})
