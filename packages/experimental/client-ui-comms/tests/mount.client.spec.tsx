// @vitest-environment jsdom
/** Client mount, host apply, and workspace-store containers for Messages and Session chrome. */
import type { ComponentType } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { apply as applyHost } from '../src/index.ts'
import { apply as applyClient, inject, MESSAGES_PANEL } from '../src/client/mount.tsx'
import { createMessagesContainer } from '../src/messages/container.ts'
import { createSessionContainer } from '../src/session/container.ts'
import type { GroupEntity, InboxEntity, PersonEntity } from '../src/kinds.ts'

afterEach(cleanup)

function createMockStore(
  people: readonly PersonEntity[] = [],
  inboxItems: readonly InboxEntity[] = [],
  groups: readonly GroupEntity[] = [],
) {
  const load = vi.fn(() => Promise.resolve())
  const refetch = vi.fn(() => Promise.resolve())
  const act = vi.fn((_name: string, _input?: unknown) => Promise.resolve({ ok: true as const, value: 'dm-created-1' }))
  const inboxById = new Map(inboxItems.map(item => [item.id, item]))
  const selectKind = vi.fn((kind: string) => ({
    getSnapshot: () => ({
      status: 'ready' as const,
      refreshing: false,
      items: kind === 'inbox' ? [...inboxItems] : kind === 'group' ? [...groups] : [],
      byId: kind === 'inbox' ? inboxById : new Map(),
    }),
    subscribe: () => () => undefined,
    kind,
  }))
  const project = vi.fn((_kind: string, fn: (item: { id: string }) => unknown) => {
    fn({ id: 'sample' })
    return { getSnapshot: () => [], subscribe: () => () => undefined }
  })
  const selectList = vi.fn((_kind: string, pred: (item: { id: string }) => boolean) => {
    pred({ id: 'sample' })
    return { getSnapshot: () => [], subscribe: () => () => undefined }
  })
  const view = vi.fn((kind: string) => ({
    status: 'ready' as const,
    refreshing: false,
    items: kind === 'inbox' ? [...inboxItems] : kind === 'group' ? [...groups] : [],
    byId: kind === 'inbox' ? inboxById : new Map(),
  }))
  const all = vi.fn((kind: string) => (kind === 'person' ? people : kind === 'inbox' ? inboxItems : kind === 'group' ? groups : []))
  const store = { load, refetch, act, selectKind, project, selectList, all, view }
  return { store: store as never as WorkspaceStore, load, refetch, act, selectKind, project, selectList, all, view }
}

interface SlotRecord {
  readonly meta: {
    readonly name: string
    readonly key?: string
    readonly id?: string
    readonly label?: () => string
    readonly inject?: () => Record<string, unknown>
  }
  readonly component: ComponentType<Record<string, unknown>>
}

function createMockContext(options: {
  people?: readonly PersonEntity[]
  inboxItems?: readonly InboxEntity[]
  groups?: readonly GroupEntity[]
  hasSettingsNavigation?: boolean
  configFormsMode?: 'present' | 'undefined'
  environmentViewTab?: { open: (options: { sessionId?: string; surface: 'browser' }) => Promise<void> }
  sessionsById?: Readonly<Record<string, { readonly origin?: string; readonly parentId?: string } | undefined>>
} = {}) {
  const { store, act, load } = createMockStore(options.people, options.inboxItems, options.groups)
  const cleanups: (() => void)[] = []
  const registeredLocales: string[] = []
  const breadcrumbs: { id: string; label: () => string }[] = []
  const slotRecords: SlotRecord[] = []
  const provided = new Map<string, unknown>()
  const selectPanel = vi.fn()
  const closeSidePeek = vi.fn()
  const openSection = vi.fn()
  const openSession = vi.fn()
  let notificationsEnabled: boolean | undefined = true
  const formListeners = new Set<() => void>()
  const configForms = {
    get: vi.fn(() => ({
      getSnapshot: () => ({ value: notificationsEnabled === undefined ? undefined : { inboxNotificationsEnabled: notificationsEnabled } }),
      subscribe: (listener: () => void) => {
        formListeners.add(listener)
        return () => { formListeners.delete(listener) }
      },
    })),
  }

  const slots = {
    inject: (_name: string, fn: () => () => void) => { cleanups.push(fn()) },
    register: (meta: SlotRecord['meta'], component: SlotRecord['component']) => {
      slotRecords.push({ meta, component })
      return () => undefined
    },
  }

  const ctx = {
    workspaceStore: store,
    locale: {
      register: (ns: string) => { registeredLocales.push(ns); return () => undefined },
      bind: (ns: string) => (key: string) => `${ns}:${key}`,
      subscribe: () => () => undefined,
    },
    breadcrumbs: {
      register: (id: string, source: { getSnapshot(): readonly { label: string }[] }) => {
        breadcrumbs.push({ id, label: () => source.getSnapshot()[0]?.label ?? '' })
        return () => undefined
      },
    },
    slots,
    effect: (fn: () => (() => void) | undefined) => {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    provide: (key: string, value: unknown) => {
      provided.set(key, value)
      return () => { provided.delete(key) }
    },
    get: (key: string) => {
      if (key === 'layout') return { selectPanel }
      if (key === 'sidePeek') return { close: closeSidePeek }
      if (key === 'settingsNavigation') return options.hasSettingsNavigation ? { openSection } : undefined
      if (key === 'environmentViewTab') return options.environmentViewTab
      if (key === 'configForms') return options.configFormsMode === 'undefined' ? undefined : configForms
      if (key === 'uiWorkspace') return { openSession }
      if (key === 'sessions') return { list: { getSnapshot: () => ({ byId: options.sessionsById ?? {} }) } }
      return undefined
    },
    inject: (_deps: readonly string[], fn: (scope: ClientContext) => void) => {
      fn(ctx as never as ClientContext)
    },
  }

  return {
    ctx: ctx as never as ClientContext,
    store,
    act,
    load,
    cleanups,
    registeredLocales,
    breadcrumbs,
    slotRecords,
    provided,
    selectPanel,
    closeSidePeek,
    openSection,
    openSession,
    configForms,
    setNotificationsEnabled: (v: boolean | undefined) => {
      notificationsEnabled = v
      for (const listener of formListeners) listener()
    },
  }
}

describe('host entry and containers', () => {
  it('exposes the no-op host apply entrypoint', () => {
    expect(() => { applyHost() }).not.toThrow()
  })

  it('wires the Messages container sources, default viewer, act, and reload', async () => {
    const { store, load, act, refetch } = createMockStore()
    const defaultContainer = createMessagesContainer(store)
    expect(defaultContainer.self).toBe('')
    expect(load).toHaveBeenCalledWith('group')
    expect(load).toHaveBeenCalledWith('message')
    expect(load).toHaveBeenCalledWith('person')
    expect(load).toHaveBeenCalledWith('inbox')
    await defaultContainer.act('sendMessage', { body: 'hi' })
    expect(act).toHaveBeenCalledWith('sendMessage', { body: 'hi' })
    defaultContainer.reload()
    expect(refetch).toHaveBeenCalledOnce()

    let current = 'p1'
    const customContainer = createMessagesContainer(store, () => current)
    expect(customContainer.self).toBe('p1')
    current = 'p2'
    expect(customContainer.self).toBe('p2')
  })

  it('wires the Session container sources and act', async () => {
    const { store, load, act, selectList } = createMockStore()
    const container = createSessionContainer(store)
    expect(load).toHaveBeenCalledWith('session')
    expect(load).toHaveBeenCalledWith('checkpoint')
    expect(load).toHaveBeenCalledWith('allowance')
    expect(load).toHaveBeenCalledWith('person')
    expect(selectList).toHaveBeenCalledTimes(3)
    await container.act('closeSession', { id: 's1' }, { undo: 'revert' } as never)
    expect(act).toHaveBeenCalledWith('closeSession', { id: 's1' }, { undo: 'revert' })
  })
})

describe('client mount', () => {
  it('registers dictionaries, Messages panel, sidebar icon, SessionApprovalBar, and session chrome without owning Inbox', () => {
    expect(inject).toEqual(['slots', 'locale', 'workspaceStore', 'breadcrumbs'])
    const person = { id: 'p-self', rev: 1, kind: 'human', name: 'Self', status: 'active', self: true } as PersonEntity
    const env = createMockContext({ people: [person], hasSettingsNavigation: true, configFormsMode: 'present' })
    applyClient(env.ctx)

    expect(env.registeredLocales).toHaveLength(2)
    expect(env.breadcrumbs.map(b => `${b.id}:${b.label()}`)).toEqual([
      `${MESSAGES_PANEL}:comms-messages:messages`,
    ])

    const mainMessages = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
    expect(mainMessages?.meta.inject?.().self).toBe('p-self')
    expect((mainMessages?.meta.inject?.().cards as { t: (key: string) => string }).t('card.egress')).toBe('approval:card.egress')
    expect(env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === 'comms-inbox')).toBeUndefined()
    expect(env.provided.has('uiCommsOpenInboxItem')).toBe(false)

    const approvalDock = env.slotRecords.find(r => r.meta.name === 'conversation.input.dock' && r.meta.id === 'comms-session-approval')
    expect((approvalDock?.meta.inject?.().cards as { t: (key: string) => string }).t('card.send')).toBe('approval:card.send')
    expect((approvalDock?.meta.inject?.().hooks as { items: unknown }).items).toBeTruthy()

    const sidebarMessages = env.slotRecords.find(r => r.meta.name === 'sidebar.panellist' && r.meta.id === MESSAGES_PANEL)
    expect(sidebarMessages?.meta.label?.()).toBe('comms-messages:messages')
    const MessagesIcon = sidebarMessages!.component
    const { unmount: unmountMsg } = render(<MessagesIcon size={16} />)
    unmountMsg()

    const sessionChrome = env.slotRecords.find(r => r.meta.name === 'conversation.session.header.utilities')
    expect(sessionChrome?.meta.inject?.().hooks).toBeTruthy()

    for (const dispose of env.cleanups) dispose()
  })

  it('offers Open in takeover on the browser of the approval\'s Session when the Environment tab plugin is loaded', () => {
    const takeoverOf = (env: ReturnType<typeof createMockContext>) => {
      const mainMessages = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
      return (mainMessages?.meta.inject?.().cards as { onOpenTakeover?: (item: InboxEntity) => void }).onOpenTakeover
    }
    const without = createMockContext()
    applyClient(without.ctx)
    expect(takeoverOf(without)).toBeUndefined()
    const open = vi.fn(() => Promise.resolve())
    const loaded = createMockContext({ environmentViewTab: { open } })
    applyClient(loaded.ctx)
    const onOpenTakeover = takeoverOf(loaded)
    onOpenTakeover?.({ toolCall: { sessionId: 'session-9' } } as InboxEntity)
    expect(open).toHaveBeenLastCalledWith({ sessionId: 'session-9', surface: 'browser' })
    onOpenTakeover?.({} as InboxEntity)
    expect(open).toHaveBeenLastCalledWith({ surface: 'browser' })
  })

  it('handles missing self person, missing settingsNavigation, and missing configForms', () => {
    const env = createMockContext({ people: [], hasSettingsNavigation: false, configFormsMode: 'undefined' })
    applyClient(env.ctx)

    const mainMessages = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
    expect(mainMessages?.meta.inject?.().self).toBe('')
    expect(env.slotRecords.find(r => r.meta.name === 'shell.overlay' && r.meta.id === 'comms-inbox-notifications')).toBeUndefined()
    expect(env.slotRecords.find(r => r.meta.name === 'shell.overlay' && r.meta.id === 'comms-messages-new-sheet')).toBeDefined()
    expect(env.slotRecords.find(r => r.meta.name === 'sidebar.panel.view' && r.meta.id === MESSAGES_PANEL)).toBeDefined()
    expect(env.slotRecords.find(r => r.meta.name === 'sidebar.panel.badge' && r.meta.id === MESSAGES_PANEL)).toBeDefined()
  })

  it('provides uiCommsOpenChannel with messageId deep-link and uiCommsOpenDm finding or creating a DM', async () => {
    const existingDm: GroupEntity = {
      id: 'dm-existing' as never,
      rev: 1,
      kind: 'dm',
      name: 'Nova',
      members: ['u1', 'a-existing'],
      left: [],
      trashed: false,
      readOnly: false,
      sec: 'direct',
      unread: 0,
      muted: false,
      needs: false,
    }
    const env = createMockContext({
      people: [
        { id: 'u1' as never, rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
        { id: 'a-existing' as never, rev: 1, kind: 'agent', name: 'Nova', status: 'active', self: false },
        { id: 'a-new' as never, rev: 1, kind: 'agent', name: 'Echo', status: 'active', self: false },
      ],
      groups: [existingDm],
    })
    applyClient(env.ctx)

    const mainMessages = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
    const messagesInjected = mainMessages?.meta.inject?.() as {
      onFocusChannel: (l: (id: string, opts?: { messageId?: string }) => void) => () => void
    }
    const received: Array<{ readonly id: string; readonly messageId?: string | undefined }> = []
    messagesInjected.onFocusChannel((id, opts) => { received.push({ id, messageId: opts?.messageId }) })

    const openChannel = env.provided.get('uiCommsOpenChannel') as (id: string, opts?: { messageId?: string }) => void
    const openDm = env.provided.get('uiCommsOpenDm') as (personId: string) => Promise<void>

    // Deep-link channel + messageId
    openChannel('ch-1', { messageId: 'm-99' })
    expect(env.closeSidePeek).toHaveBeenCalledTimes(1)
    expect(env.selectPanel).toHaveBeenLastCalledWith(MESSAGES_PANEL)
    expect(received).toEqual([{ id: 'ch-1', messageId: 'm-99' }])

    // Existing DM: opens without calling createDM
    received.length = 0
    await openDm('a-existing')
    expect(env.load).toHaveBeenCalledWith('group')
    expect(env.act).not.toHaveBeenCalledWith('createDM', expect.anything())
    expect(received).toEqual([{ id: 'dm-existing', messageId: undefined }])

    // Missing DM: calls createDM and opens the returned channel id
    received.length = 0
    await openDm('a-new')
    expect(env.act).toHaveBeenCalledWith('createDM', { with: 'a-new' })
    expect(env.closeSidePeek).toHaveBeenCalled()
    expect(received).toEqual([{ id: 'dm-created-1', messageId: undefined }])
  })
})
