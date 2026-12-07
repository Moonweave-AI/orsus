// @vitest-environment jsdom
/** Client plugin wiring for the floating Overview launcher: store-backed open state and workbench tab opening. */
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'
import type { OverviewLauncherInjected } from '../src/client/OverviewLauncher.tsx'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

interface OverviewHooks {
  readonly open: { getSnapshot(): boolean }
  readonly activeSessionId: unknown
  readonly openTabs: unknown
  readonly jobs: unknown
  readonly shortcuts: unknown
}

interface Harness {
  readonly injected: OverviewLauncherInjected & { readonly hooks: OverviewHooks }
  readonly mounted: ReturnType<typeof createSnapshotStore<SessionId | undefined>>
  readonly sidebarRight: {
    readonly openTab: ReturnType<typeof vi.fn>
    readonly openTabIn: ReturnType<typeof vi.fn>
    readonly focusIn: ReturnType<typeof vi.fn>
    readonly resolveOrCreateSession: ReturnType<typeof vi.fn>
  }
  readonly uiWorkspace: { readonly openSession: ReturnType<typeof vi.fn> }
  readonly layout: { readonly selectPanel: ReturnType<typeof vi.fn> }
  readonly shortcutRun: () => void
}

function mountPlugin(mountedSession: SessionId | undefined): Harness {
  const mounted = createSnapshotStore<SessionId | undefined>(mountedSession)
  const sidebarRight = {
    mounted,
    openTabs: createSnapshotStore([] as const),
    openTab: vi.fn(),
    openTabIn: vi.fn(),
    focusIn: vi.fn(),
    resolveOrCreateSession: vi.fn(async () => 'resolved-session' as SessionId),
  }
  const uiWorkspace = { openSession: vi.fn() }
  const layout = { selectPanel: vi.fn() }
  let overviewInjected: (() => OverviewLauncherInjected & { hooks: OverviewHooks }) | undefined
  let shortcutResolve: (() => { run: () => void }) | undefined
  const shortcutCatalog = createSnapshotStore([] as const)

  const fake = {
    remote: { workspaceFiles: {} },
    locale: { register: () => () => undefined, bind: () => (key: string) => key },
    sidebarRightTabs: { register: () => () => undefined },
    sidebarRight,
    uiWorkspace,
    layout,
    sessions: {},
    workspaces: {},
    conversation: {},
    get: () => undefined,
    effect: (fn: () => unknown) => fn(),
    shortcuts: {
      catalog: shortcutCatalog,
      register: (spec: { id: string; resolve?: () => { run: () => void } }) => {
        if (spec.id === 'sidebar.overview.toggle') shortcutResolve = spec.resolve
        return () => undefined
      },
    },
    slots: {
      inject: (_name: string, fn: () => unknown) => fn(),
      register: (
        meta: { id?: string; inject?: () => OverviewLauncherInjected & { hooks: OverviewHooks } },
      ) => {
        if (meta.id === 'workbench.overview') overviewInjected = meta.inject
        return () => undefined
      },
    },
  } satisfies Record<string, unknown>

  apply(Object.assign(Object.create(null) as Context, fake))
  if (overviewInjected === undefined || shortcutResolve === undefined) throw new Error('Overview registrations missing')
  return {
    injected: overviewInjected(),
    mounted,
    sidebarRight,
    uiWorkspace,
    layout,
    shortcutRun: () => { shortcutResolve?.().run() },
  }
}

describe('session-workbench Overview launcher wiring', () => {
  it('shares one open-state store between the launcher and the overview shortcut', () => {
    const { injected, shortcutRun } = mountPlugin('s1' as SessionId)
    expect(injected.hooks.open.getSnapshot()).toBe(false)
    injected.setOpen(true)
    expect(injected.hooks.open.getSnapshot()).toBe(true)
    shortcutRun()
    expect(injected.hooks.open.getSnapshot()).toBe(false)
  })

  it('opens a workbench tab directly when a session is already mounted', async () => {
    const { injected, sidebarRight, uiWorkspace } = mountPlugin('s1' as SessionId)
    await injected.openWorkbenchTab('files')
    expect(sidebarRight.openTab).toHaveBeenCalledWith('files')
    expect(sidebarRight.resolveOrCreateSession).not.toHaveBeenCalled()
    expect(uiWorkspace.openSession).not.toHaveBeenCalled()
  })

  it('creates and opens a session first, then opens the tab after the next animation frame', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { queueMicrotask(callback); return 1 })
    const { injected, sidebarRight, uiWorkspace } = mountPlugin(undefined)
    await injected.openWorkbenchTab('review')
    expect(uiWorkspace.openSession).toHaveBeenCalledWith('resolved-session')
    expect(sidebarRight.openTabIn).toHaveBeenCalledWith('resolved-session', 'review')
  })

  it('falls back to a timer when requestAnimationFrame is unavailable', async () => {
    vi.stubGlobal('requestAnimationFrame', undefined)
    vi.useFakeTimers()
    const { injected, sidebarRight } = mountPlugin(undefined)
    const opened = injected.openWorkbenchTab('terminal')
    await vi.runAllTimersAsync()
    await opened
    expect(sidebarRight.openTabIn).toHaveBeenCalledWith('resolved-session', 'terminal')
  })

  it('routes plugin, tab focus and subagent actions to the sidebar, layout and workspace services', () => {
    const { injected, sidebarRight, uiWorkspace, layout } = mountPlugin('s1' as SessionId)
    injected.openPlugins()
    expect(layout.selectPanel).toHaveBeenCalledTimes(1)
    injected.focusTab('s1' as SessionId, 'tab-1' as never)
    expect(sidebarRight.focusIn).toHaveBeenCalledWith('s1', 'tab-1')
    injected.openSubagent('s-child' as never)
    expect(uiWorkspace.openSession).toHaveBeenCalledWith('s-child')
  })
})
