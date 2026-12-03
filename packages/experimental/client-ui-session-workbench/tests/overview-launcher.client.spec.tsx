// @vitest-environment jsdom
/** Floating Overview Panel trigger and popover behavior. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { JobsSnapshot } from '@moonweaveai/dsh-api-job-controller/client'
import type { SessionListState } from '@moonweaveai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { GlobalStandardProps } from '@moonweaveai/dsh-client-ui-slots'
import { allowAllAccess } from '@moonweaveai/dsh-client-test-runtime'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import { OverviewLauncher, type OverviewLauncherProps } from '../src/client/OverviewLauncher.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const SESSION = 's-overview' as SessionId
const unused = (): never => { throw new Error('Unused hook in OverviewLauncher test') }

function makeSessionsState(): SessionListState {
  return {
    phase: 'ready',
    ids: [SESSION, 's-child' as SessionId],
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
    },
    error: null,
  } as never
}

describe('OverviewLauncher', () => {
  it('toggles floating Overview popover, shows diff stats and counts, opens workbench tabs, and dismisses on Escape', async () => {
    const openStore = createSnapshotStore(false)
    const sessionStore = createSnapshotStore<SessionId | undefined>(SESSION)
    const tabsStore = createSnapshotStore([] as const)
    const jobsStore = createSnapshotStore<JobsSnapshot>({ rows: {}, observed: {} })
    const sessionsState = makeSessionsState()

    const openWorkbenchTab = vi.fn()
    const openPlugins = vi.fn()
    const focusTab = vi.fn()
    const openSubagent = vi.fn()
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      isRepo: true,
      branch: 'org/v7/integration',
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [{ path: 'a.ts', status: 'M', added: 12, deleted: 4 }],
      unstaged: [{ path: 'b.ts', status: 'M', added: 5, deleted: 1 }],
      untracked: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))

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
    expect(document.querySelector('[data-workbench-overview-section="subagents"]')?.textContent).toContain('Research Worker')

    const filesItem = document.querySelector<HTMLButtonElement>('[data-workbench-overview-item="files"]')!
    act(() => { fireEvent.click(filesItem) })
    expect(openWorkbenchTab).toHaveBeenCalledWith('files')
    expect(document.querySelector('[data-workbench-overview-panel]')).toBeNull()

    act(() => { fireEvent.click(trigger) })
    expect(document.querySelector('[data-workbench-overview-panel]')).not.toBeNull()
    act(() => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(document.querySelector('[data-workbench-overview-panel]')).toBeNull()
  })
})
