// @vitest-environment jsdom
/** Client mount, host apply, and workspace-store containers for Messages, Inbox, and Session chrome. */
import type { ComponentType } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { apply as applyHost } from '../src/index.ts'
import { apply as applyClient, INBOX_PANEL, inject, MESSAGES_PANEL } from '../src/client/mount.tsx'
import { createInboxContainer } from '../src/inbox/container.ts'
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

  it('wires the Inbox container sources, actions, and refetch', async () => {
    const { store, load, act, refetch, project } = createMockStore()
    const container = createInboxContainer(store)
    expect(load).toHaveBeenCalledWith('inbox')
    expect(load).toHaveBeenCalledWith('person')
    expect(project).toHaveBeenCalledTimes(2)
    await container.act('allowRequest', { id: 'i1' })
    expect(act).toHaveBeenCalledWith('allowRequest', { id: 'i1' })
    await container.refetch()
    expect(refetch).toHaveBeenCalledWith('inbox')
    expect(refetch).toHaveBeenCalledWith('person')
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
  it('registers dictionaries, panels, icons, badges, notifications, session chrome, and inbox focus', () => {
    expect(inject).toEqual(['slots', 'locale', 'workspaceStore', 'breadcrumbs'])
    const person = { id: 'p-self', rev: 1, kind: 'human', name: 'Self', status: 'active', self: true } as PersonEntity
    const env = createMockContext({ people: [person], hasSettingsNavigation: true, configFormsMode: 'present' })
    applyClient(env.ctx)

    expect(env.registeredLocales).toHaveLength(3)
    expect(env.breadcrumbs.map(b => `${b.id}:${b.label()}`)).toEqual([
      `${MESSAGES_PANEL}:comms-messages:messages`,
      `${INBOX_PANEL}:comms-inbox:inbox`,
    ])

    const mainMessages = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
    expect(mainMessages?.meta.inject?.().self).toBe('p-self')
    expect((mainMessages?.meta.inject?.().cards as { t: (key: string) => string }).t('card.egress')).toBe('approval:card.egress')

    const approvalDock = env.slotRecords.find(r => r.meta.name === 'conversation.input.dock' && r.meta.id === 'comms-session-approval')
    expect((approvalDock?.meta.inject?.().cards as { t: (key: string) => string }).t('card.send')).toBe('approval:card.send')

    const mainInbox = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === INBOX_PANEL)
    const inboxInjected = mainInbox?.meta.inject?.() as {
      onFocusItem: (listener: (id: string) => void) => () => void
      onOpenAllowances?: () => void
      onOpenNotifications?: () => void
    }
    expect(inboxInjected.onOpenAllowances).toBeUndefined()
    inboxInjected.onOpenNotifications?.()
    expect(env.openSection).toHaveBeenCalledWith('general')

    const openInboxItem = env.provided.get('uiCommsOpenInboxItem') as (id: string) => void
    // Trigger before any listener is attached so pendingInboxFocus is buffered
    openInboxItem('item-1')
    expect(env.selectPanel).toHaveBeenCalledWith(INBOX_PANEL)
    const received: string[] = []
    const stopFocus = inboxInjected.onFocusItem((id) => { received.push(id) })
    expect(received).toEqual(['item-1'])
    // Trigger while a listener is attached
    openInboxItem('item-2')
    expect(received).toEqual(['item-1', 'item-2'])
    stopFocus()

    const sidebarMessages = env.slotRecords.find(r => r.meta.name === 'sidebar.panellist' && r.meta.id === MESSAGES_PANEL)
    expect(sidebarMessages?.meta.label?.()).toBe('comms-messages:messages')
    const MessagesIcon = sidebarMessages!.component
    const { unmount: unmountMsg } = render(<MessagesIcon size={16} />)
    unmountMsg()

    const sidebarInbox = env.slotRecords.find(r => r.meta.name === 'sidebar.panellist' && r.meta.id === INBOX_PANEL)
    expect(sidebarInbox?.meta.label?.()).toBe('comms-inbox:inbox')
    const InboxIcon = sidebarInbox!.component
    const { unmount: unmountInbox } = render(<InboxIcon size={16} />)
    unmountInbox()

    const badge = env.slotRecords.find(r => r.meta.name === 'sidebar.panel.badge' && r.meta.id === INBOX_PANEL)
    expect(badge?.meta.inject?.().hooks).toBeTruthy()

    const overlay = env.slotRecords.find(r => r.meta.name === 'shell.overlay' && r.meta.id === 'comms-inbox-notifications')
    const overlayInjected = overlay?.meta.inject?.() as {
      hooks: { enabled: { getSnapshot(): boolean; subscribe(l: () => void): () => void } }
      openInbox: () => void
    }
    expect(overlayInjected.hooks.enabled.getSnapshot()).toBe(true)
    const onEnabled = vi.fn()
    const stopEnabled = overlayInjected.hooks.enabled.subscribe(onEnabled)
    env.setNotificationsEnabled(false)
    expect(onEnabled).toHaveBeenCalledOnce()
    expect(overlayInjected.hooks.enabled.getSnapshot()).toBe(false)
    env.setNotificationsEnabled(undefined)
    expect(overlayInjected.hooks.enabled.getSnapshot()).toBe(true)
    stopEnabled()
    overlayInjected.openInbox()
    expect(env.selectPanel).toHaveBeenCalledWith(INBOX_PANEL)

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

    const mainInbox = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === INBOX_PANEL)
    const inboxInjected = mainInbox?.meta.inject?.() as {
      onFocusItem: (listener: (id: string) => void) => () => void
      onOpenNotifications?: () => void
    }
    expect(inboxInjected.onOpenNotifications).toBeUndefined()
    const received: string[] = []
    const stop = inboxInjected.onFocusItem((id) => { received.push(id) })
    expect(received).toEqual([])
    stop()

    expect(env.slotRecords.find(r => r.meta.name === 'shell.overlay')).toBeUndefined()
  })

  it('routes non-workspace approvals directly to Messages channel, cold Work Session, or subagent Session instead of empty Inbox', () => {
    const base = {
      rev: 1, agent: 'scout', body: 'body', status: 'open' as const, at: 1000, unread: true,
      later: false, repeatable: true, dismissed: false, questions: [], actions: 0,
    }
    const channelApproval: InboxEntity = {
      ...base, id: 'in-chan' as never, kind: 'approval', title: 'Approve dispatch_swarm_wave', channelId: 'ch-swarm',
      toolCall: { toolName: 'dispatch_swarm_wave', sessionId: 'ses-sub-ch' },
    }
    const coldSessionApproval: InboxEntity = {
      ...base, id: 'in-cold' as never, kind: 'approval', title: 'Approve write_file',
      toolCall: { toolName: 'write_file', sessionId: 'ses-cold-1' },
    }
    const subagentSessionApproval: InboxEntity = {
      ...base, id: 'in-sub' as never, kind: 'approval', title: 'Approve dispatch_swarm_wave',
      toolCall: { toolName: 'dispatch_swarm_wave', sessionId: 'ses-sub-1' },
    }
    const domainItem: InboxEntity = {
      ...base, id: 'in-task' as never, kind: 'review', title: 'Review task', category: 'task', task: 'T-1',
    }

    const env = createMockContext({
      inboxItems: [channelApproval, coldSessionApproval, subagentSessionApproval, domainItem],
      sessionsById: {
        'ses-sub-1': { origin: 'subagent', parentId: 'ses-parent-1' },
      },
    })
    applyClient(env.ctx)

    const mainMessages = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
    const messagesInjected = mainMessages?.meta.inject?.() as { onFocusChannel: (l: (id: string) => void) => () => void }
    const focusedChannels: string[] = []
    messagesInjected.onFocusChannel((id) => { focusedChannels.push(id) })

    const mainInbox = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === INBOX_PANEL)
    const inboxInjected = mainInbox?.meta.inject?.() as { onFocusItem: (l: (id: string) => void) => () => void }
    const focusedInbox: string[] = []
    inboxInjected.onFocusItem((id) => { focusedInbox.push(id) })

    const openInboxItem = env.provided.get('uiCommsOpenInboxItem') as (id: string) => void

    // 1. Channel approval -> Messages panel + channel focus (never empty Inbox).
    openInboxItem('in-chan')
    expect(env.selectPanel).toHaveBeenLastCalledWith(MESSAGES_PANEL)
    expect(focusedChannels).toEqual(['ch-swarm'])

    // 2. Cold Work Session approval (no live binding) -> selectPanel(null) + openSession('ses-cold-1').
    openInboxItem('in-cold')
    expect(env.selectPanel).toHaveBeenLastCalledWith(null)
    expect(env.openSession).toHaveBeenLastCalledWith('ses-cold-1')

    // 3. Subagent Session approval -> selectPanel(null) + openSession({ parentSessionId, childSessionId, mode: 'continuable' }).
    openInboxItem('in-sub')
    expect(env.selectPanel).toHaveBeenLastCalledWith(null)
    expect(env.openSession).toHaveBeenLastCalledWith({
      parentSessionId: 'ses-parent-1',
      childSessionId: 'ses-sub-1',
      mode: 'continuable',
    })

    // 4. Domain inbox item -> opens Inbox panel & selects item.
    openInboxItem('in-task')
    expect(env.selectPanel).toHaveBeenLastCalledWith(INBOX_PANEL)
    expect(focusedInbox).toEqual(['in-task'])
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
