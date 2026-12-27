/**
 * Shared test doubles and fixtures for agent-window unit tests.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/tests/agent-window/fixtures
 */
import { vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type {
  SidebarRightGuideBox,
  SidebarRightTabDefinition,
  SidebarRightTabInfo,
  UseSidebarRightTabInfo,
} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { AppView, DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import type { KindView, StoreResult, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { CustomizeController } from '../../src/client/controller.ts'
import type { AppsModel } from '../../src/client/directory/source.ts'
import { en as customizeEn, zh as customizeZh } from '../../src/client/locales.ts'
import { agentWindowEn, agentWindowZh } from '../../src/client/agent-window/locales.ts'
import {
  createAgentWindowBridge,
  type AgentWindowBridge,
} from '../../src/client/agent-window/services.ts'

export const NOW = new Date('2026-12-24T12:00:00Z').getTime()

/** Build a bilingual `{ en, zh }` text object for integrations fixtures. */
export function localPair(value: string): { readonly en: string; readonly zh: string } {
  return { en: value, zh: value }
}

/** Sample Forgejo app definition with read and send operations. */
export function sampleApp(patch: Partial<AppView> = {}): AppView {
  return {
    id: 'forgejo',
    name: 'Forgejo',
    mark: 'forgejo',
    summary: localPair('Code hosting'),
    family: 'code',
    cost: 'free',
    server: { kind: 'typed', placeholder: 'https://git.acme.lan' },
    auth: [],
    operations: [
      { id: 'issue.list', title: localPair('List issues'), effect: 'read', input: {} },
      { id: 'issue.comment', title: localPair('Post comment'), effect: 'send', input: {} },
    ],
    triggers: [
      {
        id: 'issue.opened',
        title: localPair('An issue is opened'),
        fields: { title: localPair('Title') },
        deliveryOnly: false,
      },
    ],
    polls: true,
    examples: [],
    tested: 'Forgejo 11',
    ...patch,
  }
}

/** Sample connected account with optional repository scope. */
export function sampleConnection(patch: Partial<ConnectionView> = {}): ConnectionView {
  return {
    id: brandString<ConnectionView['id']>('conn-forgejo'),
    app: brandString<ConnectionView['app']>('forgejo'),
    label: 'Forgejo',
    account: 'moonweave',
    baseUrl: 'https://git.acme.lan',
    spaceId: 'space-1',
    ownerId: 'member-1',
    access: 'space',
    method: 'token',
    status: 'ready',
    rules: {},
    scope: ['moonweave/orsus', 'moonweave/docs'],
    watching: true,
    editable: true,
    createdAt: 1,
    ...patch,
  }
}

/** Sample integrations directory containing Forgejo and Zulip connections. */
export function sampleDirectory(patch: Partial<DirectoryView> = {}): DirectoryView {
  const zulipApp = sampleApp({
    id: 'zulip',
    name: 'Zulip',
    mark: 'zulip',
    family: 'messages',
    operations: [{ id: 'message.send', title: localPair('Send message'), effect: 'send', input: {} }],
  })
  const zulipConn = sampleConnection({
    id: brandString<ConnectionView['id']>('conn-zulip'),
    app: brandString<ConnectionView['app']>('zulip'),
    label: 'Zulip',
    account: 'engineering',
    scope: ['#release-notes'],
  })
  return {
    apps: [sampleApp(), zulipApp],
    catalogue: [],
    connections: [sampleConnection(), zulipConn],
    settings: { freeOnly: false, pollSeconds: 60, receiptDays: 30 },
    ...patch,
  }
}

/** Mutable in-memory WorkspaceStore double for reactive view updates and `act` assertions. */
export interface MockWorkspaceStore {
  readonly store: WorkspaceStore
  readonly setKind: (kind: string, items: readonly unknown[], status?: 'idle' | 'loading' | 'ready' | 'error') => void
  readonly setLink: (link: 'connecting' | 'live' | 'reconnecting' | 'closed') => void
  readonly loadCalls: ReturnType<typeof vi.fn<(kind: string) => Promise<void>>>
  readonly refetchCalls: ReturnType<typeof vi.fn<(kind: string) => Promise<void>>>
  readonly actCalls: ReturnType<typeof vi.fn<(action: string, payload: unknown) => Promise<StoreResult>>>
}

/** Create a reactive `WorkspaceStore` test double seeded with standard active member and resident agent rows. */
export function createMockWorkspaceStore(options?: {
  readonly viewer?: boolean
  readonly resident?: boolean
  readonly link?: 'connecting' | 'live' | 'reconnecting' | 'closed'
}): MockWorkspaceStore {
  const listeners = new Set<() => void>()
  const views = new Map<string, KindView<never>>()
  let link: 'connecting' | 'live' | 'reconnecting' | 'closed' = options?.link ?? 'live'
  const notify = (): void => {
    for (const listener of listeners) listener()
  }

  const makeView = (
    items: readonly unknown[],
    status: 'idle' | 'loading' | 'ready' | 'error' = 'ready',
  ): KindView<never> => ({
    status,
    refreshing: false,
    items: items as readonly never[],
    byId: new Map(
      items.flatMap((row) => {
        if (typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string') {
          return [[row.id, row as never]]
        }
        return []
      }),
    ),
  })

  const selfMember = {
    id: 'member-1',
    rev: 1,
    kind: 'human',
    name: 'Chika',
    status: 'active',
    self: true,
    spaceRole: options?.viewer === true ? 'guest' : 'member',
  }
  const residentAgent = {
    id: 'agent-1',
    rev: 1,
    kind: 'agent',
    name: 'Juniper',
    status: 'active',
    model: 'anthropic/claude-sonnet-4-5',
    prompt: 'Keep answers concise.',
    autonomy: 'auto',
  }

  views.set('plugin', makeView([]))
  views.set('skill', makeView([]))
  views.set('person', makeView(options?.resident === false ? [selfMember] : [selfMember, residentAgent]))
  views.set('schedule', makeView([]))
  views.set('automation', makeView([]))
  views.set('project', makeView([]))
  views.set('group', makeView([]))
  views.set('session', makeView(
    options?.resident === false ? [] : [{ id: 'ws-1', rev: 1, sessionId: 'sess-1', agent: 'agent-1' }],
  ))
  views.set('message', makeView([]))

  const loadCalls = vi.fn<(kind: string) => Promise<void>>(async (_kind: string) => undefined)
  const refetchCalls = vi.fn<(kind: string) => Promise<void>>(async (_kind: string) => undefined)
  const actCalls = vi.fn<(action: string, payload: unknown) => Promise<StoreResult>>(
    async (_action: string, _payload: unknown): Promise<StoreResult> => ({ ok: true, value: { ok: true }, id: 'act-1' as never, patches: [] }),
  )

  const store = {
    view: (kind: string) => views.get(kind) ?? makeView([]),
    getSnapshot: () => ({ link, kinds: Object.fromEntries(views) }),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load: loadCalls,
    refetch: refetchCalls,
    act: actCalls,
  } as never as WorkspaceStore

  return {
    store,
    setKind: (kind, items, status = 'ready') => {
      views.set(kind, makeView(items, status))
      notify()
    },
    setLink: (next) => {
      link = next
      notify()
    },
    loadCalls,
    refetchCalls,
    actCalls,
  }
}

/** Lightweight right-sidebar tab registry test double matching `ctx.sidebarRightTabs`. */
export interface MockSidebarRightTabs {
  readonly register: (definition: SidebarRightTabDefinition) => () => void
  readonly entries: () => readonly SidebarRightTabDefinition[]
  readonly guide: () => readonly SidebarRightGuideBox[]
  readonly get: (kind: string) => SidebarRightTabDefinition | undefined
}

/** Create an in-memory `sidebarRightTabs` double for slot registration lifecycle tests. */
export function createMockSidebarRightTabs(): MockSidebarRightTabs {
  const registered = new Map<string, SidebarRightTabDefinition>()
  return {
    register: (definition) => {
      registered.set(definition.kind, definition)
      return () => {
        if (registered.get(definition.kind) === definition) registered.delete(definition.kind)
      }
    },
    entries: () => [...registered.values()],
    guide: () => [...registered.values()]
      .flatMap(def => (def.guide ?? []).map(entry => ({ ...entry, kind: def.kind, providerId: def.id })))
      .toSorted((a, b) => a.order - b.order),
    get: kind => registered.get(kind),
  }
}

/** Build a controllable `useTabInfo` hook double for right-sidebar tab tests. */
export function createMockTabInfo(initialVisible = true): {
  readonly useTabInfo: UseSidebarRightTabInfo
  readonly setVisible: (visible: boolean) => void
  readonly openTabCalls: ReturnType<typeof vi.fn>
  readonly getRefresh: () => (() => void) | undefined
} {
  let visible = initialVisible
  let currentRefresh: (() => void) | undefined
  const openTabCalls = vi.fn()
  const abort = new AbortController()

  const useTabInfo: UseSidebarRightTabInfo = () => ({
    sidebar: { expanded: visible },
    panel: { id: 'pane-1' as SidebarRightTabInfo['panel']['id'] },
    tab: {
      id: 'tab-1' as SidebarRightTabInfo['tab']['id'],
      kind: 'automations',
      contentId: 'automations',
      title: 'Automations',
      visible,
      detached: false,
      navigation: { address: 'automations', params: undefined, revision: 0 },
      signal: abort.signal,
      actions: {
        bindCommands: (commands) => {
          currentRefresh = commands.refresh
          return () => {
            if (currentRefresh === commands.refresh) currentRefresh = undefined
          }
        },
        openResource: vi.fn(),
        openTab: openTabCalls,
        close: vi.fn(),
      },
    },
  })

  return {
    useTabInfo,
    setVisible: (next) => { visible = next },
    openTabCalls,
    getRefresh: () => currentRefresh,
  }
}

/** Build an {@link AgentWindowBridge} over a mock workspace store and mocked browser services. */
export function createTestBridge(options?: {
  readonly mockStore?: MockWorkspaceStore
  readonly locale?: 'en' | 'zh'
  readonly appsStatus?: AppsModel['status']
  readonly directory?: DirectoryView
  readonly services?: Readonly<Record<string, unknown>>
}): {
  readonly bridge: AgentWindowBridge
  readonly mockStore: MockWorkspaceStore
  readonly appsStore: SnapshotStore<AppsModel>
  readonly reloadApps: ReturnType<typeof vi.fn>
  readonly openAutomationsPanel: ReturnType<typeof vi.fn>
  readonly openCustomizeTab: ReturnType<typeof vi.fn>
  readonly setDraft: ReturnType<typeof vi.fn>
  readonly focusComposer: ReturnType<typeof vi.fn>
} {
  const mockStore = options?.mockStore ?? createMockWorkspaceStore()
  const isZh = options?.locale === 'zh'
  const t = makeTranslate(isZh ? agentWindowZh : agentWindowEn)
  const customizeT = makeTranslate(isZh ? customizeZh : customizeEn)
  const appsStore = createSnapshotStore<AppsModel>({
    status: options?.appsStatus ?? 'ready',
    ...(options?.appsStatus === 'error' || options?.appsStatus === 'absent'
      ? {}
      : { data: options?.directory ?? sampleDirectory() }),
  })
  const reloadApps = vi.fn(async () => undefined)
  const openAutomationsPanel = vi.fn()
  const openCustomizeTab = vi.fn()
  const setDraft = vi.fn()
  const focusComposer = vi.fn()

  const defaultServices: Record<string, unknown> = {
    sessions: {
      binding: (id: string) => ({
        ctx: { sessionId: id },
        session: {
          command: vi.fn(async () => ({ ok: true, value: { matched: true } })),
          projections: {
            faceOf: () => ({
              getSnapshot: () => ({ currentValue: 'workspace-write' }),
              subscribe: () => () => undefined,
            }),
          },
        },
      }),
    },
    conversation: {
      input: {
        for: () => ({ setDraft, focus: focusComposer }),
      },
    },
    ...options?.services,
  }

  const fakeCtx = {
    get: (name: string) => defaultServices[name],
    layout: { selectPanel: vi.fn() },
  } as never

  const controller = new CustomizeController(mockStore.store)
  const bridge = createAgentWindowBridge({
    ctx: fakeCtx,
    store: mockStore.store,
    controller,
    deps: {
      controller,
      integrations: {
        source: appsStore,
        commands: { reload: reloadApps } as never,
      },
      openAutomationsPanel,
      openCustomizeTab,
    },
    t,
    customizeT,
  })

  return {
    bridge,
    mockStore,
    appsStore,
    reloadApps,
    openAutomationsPanel,
    openCustomizeTab,
    setDraft,
    focusComposer,
  }
}
