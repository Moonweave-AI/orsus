// @vitest-environment jsdom
/** Client plugin wiring for the floating Overview launcher: store-backed open state and workbench tab opening. */
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, SIDE_CHAT_TAB_ID } from '../src/client/index.ts'
import type { OverviewLauncherInjected } from '../src/client/OverviewLauncher.tsx'
import type { SideChatInjected } from '../src/client/SideChatTab.tsx'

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
  readonly sideChat: SideChatInjected
  readonly mounted: ReturnType<typeof createSnapshotStore<SessionId | undefined>>
  readonly sidebarRight: {
    readonly openTab: ReturnType<typeof vi.fn>
    readonly openTabIn: ReturnType<typeof vi.fn>
    readonly focusIn: ReturnType<typeof vi.fn>
    readonly resolveOrCreateSession: ReturnType<typeof vi.fn>
  }
  readonly uiWorkspace: { readonly openSession: ReturnType<typeof vi.fn> }
  readonly layout: { readonly selectPanel: ReturnType<typeof vi.fn> }
  readonly sessionsCreate: ReturnType<typeof vi.fn>
  readonly sessionsRetain: ReturnType<typeof vi.fn>
  readonly shortcutRun: () => void
}

interface MountOptions {
  readonly workspaces?: readonly { readonly workspaceId: string; readonly sessionIds: readonly SessionId[] }[]
  readonly spaceScope?: {
    readonly activeSpaceId: string | null
    readonly defaultWorkspaceId: string | null
    readonly allowedWorkspaceIds: ReadonlySet<string>
    readonly foreignWorkspaceIds: ReadonlySet<string>
  }
}

function mountPlugin(mountedSession: SessionId | undefined, options: MountOptions = {}): Harness {
  const mounted = createSnapshotStore<SessionId | undefined>(mountedSession)
  const sidebarRight = {
    mounted,
    openTabs: createSnapshotStore([] as const),
    openTab: vi.fn(),
    openTabIn: vi.fn(),
    focusIn: vi.fn(),
    resolveOrCreateSession: vi.fn(async () => 'resolved-session' as SessionId),
  }
  const spaceScope = options.spaceScope === undefined
    ? undefined
    : {
      getSnapshot: () => options.spaceScope!,
      filterWorkspaces: (items: readonly { readonly workspaceId: string }[]) => items.filter(
        item => options.spaceScope!.allowedWorkspaceIds.has(item.workspaceId)
          && !options.spaceScope!.foreignWorkspaceIds.has(item.workspaceId),
      ),
    }
  const uiWorkspace = { openSession: vi.fn(), ...(spaceScope === undefined ? {} : { spaceScope }) }
  const layout = { selectPanel: vi.fn() }
  const sessionsCreate = vi.fn(async () => 'parallel-child' as SessionId)
  const sessionsRetain = vi.fn(async (id: SessionId) => ({ id }))
  let overviewInjected: (() => OverviewLauncherInjected & { hooks: OverviewHooks }) | undefined
  let sideChatInjected: (() => SideChatInjected) | undefined
  let shortcutResolve: (() => { run: () => void }) | undefined
  const shortcutCatalog = createSnapshotStore([] as const)

  const fake = {
    remote: { workspaceFiles: {} },
    locale: { register: () => () => undefined, bind: () => (key: string) => key },
    sidebarRightTabs: { register: () => () => undefined },
    sidebarRight,
    uiWorkspace,
    layout,
    sessions: { create: sessionsCreate, retain: sessionsRetain },
    workspaces: { list: { getSnapshot: () => ({ items: options.workspaces ?? [] }) } },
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
        meta: { id?: string; key?: string; name?: string; inject?: () => unknown },
      ) => {
        if (meta.id === 'workbench.overview') overviewInjected = meta.inject as typeof overviewInjected
        if (meta.name === 'sidebar.right.pane.tab' && meta.key === SIDE_CHAT_TAB_ID) sideChatInjected = meta.inject as typeof sideChatInjected
        return () => undefined
      },
    },
  } satisfies Record<string, unknown>

  apply(Object.assign(Object.create(null) as Context, fake))
  if (overviewInjected === undefined || sideChatInjected === undefined || shortcutResolve === undefined) {
    throw new Error('Workbench registrations missing')
  }
  return {
    injected: overviewInjected(),
    sideChat: sideChatInjected(),
    mounted,
    sidebarRight,
    uiWorkspace,
    layout,
    sessionsCreate,
    sessionsRetain,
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

  it('scopes SideChatTab.openParallelSession to the active Space defaultWorkspaceId and blocks foreign workspaces', async () => {
    const controller = new AbortController()
    const { sideChat, sessionsCreate } = mountPlugin('s-foreign' as SessionId, {
      workspaces: [
        { workspaceId: 'ws-space-a', sessionIds: ['s-foreign' as SessionId] },
        { workspaceId: 'ws-space-b', sessionIds: ['s-local' as SessionId] },
      ],
      spaceScope: {
        activeSpaceId: 'space-b',
        defaultWorkspaceId: 'ws-space-b',
        allowedWorkspaceIds: new Set(['ws-space-b']),
        foreignWorkspaceIds: new Set(['ws-space-a']),
      },
    })

    // Foreign parent workspace -> MUST fall back to active Space's defaultWorkspaceId
    await sideChat.openParallelSession('s-foreign' as SessionId, controller.signal)
    expect(sessionsCreate).toHaveBeenLastCalledWith({ workspaceId: 'ws-space-b' })

    // Unmapped parent session -> MUST fall back to active Space's defaultWorkspaceId
    await sideChat.openParallelSession('s-unmapped' as SessionId, controller.signal)
    expect(sessionsCreate).toHaveBeenLastCalledWith({ workspaceId: 'ws-space-b' })

    // Admitted parent workspace -> uses that admitted workspace
    await sideChat.openParallelSession('s-local' as SessionId, controller.signal)
    expect(sessionsCreate).toHaveBeenLastCalledWith({ workspaceId: 'ws-space-b' })
  })
})
