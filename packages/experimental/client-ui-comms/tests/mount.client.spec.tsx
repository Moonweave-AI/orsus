// @vitest-environment jsdom
/** Client mount, host apply, and workspace-store containers for Messages and Session chrome. */
import type { ComponentType } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { apply as applyHost } from '../src/index.ts'
import { apply as applyClient, inject, MESSAGES_PANEL } from '../src/client/mount.tsx'
import { createMessagesContainer } from '../src/messages/container.ts'
import { createSessionContainer } from '../src/session/container.ts'
import type { GroupEntity, InboxEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import type { SessionAgentNameSource } from '@moonweaveai/orsus-client-ui-conversation/client'

type CommandResult =
  | { readonly ok: true; readonly value: { readonly matched: boolean } }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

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
  const storeListeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    storeListeners.add(listener)
    return () => { storeListeners.delete(listener) }
  }
  const select = vi.fn(() => ({ getSnapshot: () => false, subscribe: () => () => undefined }))
  const store = { load, refetch, act, selectKind, select, project, selectList, all, view, subscribe }
  return { store: store as never as WorkspaceStore, load, refetch, act, selectKind, project, selectList, all, view, storeListeners }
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
  /** Services that replace the defaults; a key present with `undefined` leaves the service unprovided. */
  services?: Readonly<Record<string, unknown>>
} = {}) {
  const { store, act, load, storeListeners, selectKind } = createMockStore(options.people, options.inboxItems, options.groups)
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

  const agentNameSources: SessionAgentNameSource[] = []
  const conversation = {
    agentNames: {
      provide: (source: SessionAgentNameSource) => {
        agentNameSources.push(source)
        return () => { agentNameSources.splice(agentNameSources.indexOf(source), 1) }
      },
    },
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
      if (options.services !== undefined && key in options.services) return options.services[key]
      if (key === 'layout') return { selectPanel }
      if (key === 'sidePeek') return { close: closeSidePeek }
      if (key === 'settingsNavigation') return options.hasSettingsNavigation ? { openSection } : undefined
      if (key === 'environmentViewTab') return options.environmentViewTab
      if (key === 'configForms') return options.configFormsMode === 'undefined' ? undefined : configForms
      if (key === 'uiWorkspace') return { openSession }
      if (key === 'conversation') return conversation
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
    agentNameSources,
    storeListeners,
    selectKind,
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
  it('names the agent working in a Session for Conversation copy, and withdraws the source on disposal', () => {
    const agent = { id: 'p-reviewer', rev: 1, kind: 'agent', name: 'Reviewer', status: 'active' } as PersonEntity
    const env = createMockContext({ people: [agent] })
    applyClient(env.ctx)

    expect(env.agentNameSources).toHaveLength(1)
    const source = env.agentNameSources[0]!
    // No agent is assigned yet, so Orsus answers; the first agent of the Space is not named.
    expect(source.nameOf('s1' as SessionId)).toBe('Orsus')
    const session = { id: 'w1', rev: 1, sessionId: 's1', agent: 'p-reviewer' } as SessionEntity
    vi.spyOn(env.ctx.workspaceStore, 'all').mockImplementation(((kind: string) => kind === 'session' ? [session] : kind === 'person' ? [agent] : []))
    expect(source.nameOf('s1' as SessionId)).toBe('Reviewer')
    const listener = vi.fn()
    const stop = source.subscribe(listener)
    for (const notify of env.storeListeners) notify()
    expect(listener).toHaveBeenCalled()
    stop()
    listener.mockClear()
    for (const notify of env.storeListeners) notify()
    expect(listener).not.toHaveBeenCalled()
    for (const dispose of env.cleanups) dispose()
    expect(env.agentNameSources).toHaveLength(0)
  })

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

    expect(env.slotRecords.some(r => r.meta.id === 'comms-session-floats')).toBe(false)
    const sessionChrome = env.slotRecords.find(r => r.meta.name === 'conversation.composer.location')
    expect(sessionChrome?.meta.id).toBe('comms-session')
    expect(sessionChrome?.meta.inject?.().hooks).toBeTruthy()
    const permissionSeat = env.slotRecords.find(r => r.meta.name === 'conversation.input.permission')
    expect(permissionSeat?.meta).toMatchObject({ priority: -10 })
    expect(permissionSeat?.meta.inject?.().hooks).toBeTruthy()
    // The side question field shows the same control over its own Session.
    const sideSeat = env.slotRecords.find(r => r.meta.name === 'conversation.side.permission')
    expect(sideSeat).toMatchObject({ component: permissionSeat?.component, meta: { priority: -10 } })
    expect(sideSeat?.meta.inject).toBe(permissionSeat?.meta.inject)

    for (const dispose of env.cleanups) dispose()
  })

  it('offers Open in takeover on the browser of the approval\'s Session when the Environment tab plugin is loaded', () => {
    const takeoverOf = (env: ReturnType<typeof createMockContext>) => {
      const mainMessages = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
      return (mainMessages?.meta.inject?.().cards as { onOpenTakeover?: (item: InboxEntity) => void }).onOpenTakeover
    }
    const without = createMockContext({ services: { workspaces: undefined } })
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

type Face = Record<string, never> & {
  hooks: { archived: { getSnapshot(): boolean; subscribe(listener: () => void): () => void } }
}

const injectedOf = (env: ReturnType<typeof createMockContext>, slot: string, id?: string, sessionId = 's1') => {
  const record = env.slotRecords.find(r => r.meta.name === slot && (id === undefined || r.meta.id === id))
  const inject = record?.meta.inject as ((sessionId: string) => Record<string, unknown>) | undefined
  return inject!(sessionId)
}

describe('services the Session seats read', () => {
  it('reads a Session as archived from the workspace list, and none without that list', () => {
    const stop = vi.fn()
    const subscribe = vi.fn(() => stop)
    const env = createMockContext({
      services: { workspaces: { list: { getSnapshot: () => ({ items: [], archivedSessionIds: ['s1'] }), subscribe } } },
    })
    applyClient(env.ctx)
    const archived = (id: string) => (injectedOf(env, 'conversation.chat.turnNote', undefined, id) as never as Face).hooks.archived
    expect(archived('s1').getSnapshot()).toBe(true)
    expect(archived('s2').getSnapshot()).toBe(false)
    expect(archived('s1').subscribe(() => {})).toBe(stop)
    const without = createMockContext({ services: { workspaces: undefined } })
    applyClient(without.ctx)
    const none = (injectedOf(without, 'conversation.chat.turnNote') as never as Face).hooks.archived
    expect(none.getSnapshot()).toBe(false)
    const unsubscribe = none.subscribe(() => {})
    expect(() => { unsubscribe() }).not.toThrow()
  })

  it('leaves the model alone without a model directory, or while the Session scope is missing', async () => {
    const none = createMockContext()
    applyClient(none.ctx)
    const throwing = createMockContext({ services: { modelDirectories: { directoryFor: () => { throw new Error('no scope') } } } })
    applyClient(throwing.ctx)
    for (const env of [none, throwing]) {
      const seat = injectedOf(env, 'conversation.hero.agentPreset') as {
        onSyncSessionModel: (id: string, model: string) => Promise<boolean>
        modelCatalogOf: (id: string) => unknown
      }
      await expect(seat.onSyncSessionModel('s1', 'fable')).resolves.toBe(false)
      expect(seat.modelCatalogOf('s1')).toBeUndefined()
    }
  })

  it('hands the Session header the provider catalog of the Session', () => {
    const groups = [{ provider: 'p', models: [] }]
    const stop = vi.fn()
    const env = createMockContext({
      services: { modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({ groups }), subscribe: () => stop } }) } },
    })
    applyClient(env.ctx)
    const seat = injectedOf(env, 'conversation.hero.agentPreset') as {
      modelCatalogOf: (id: string) => { getSnapshot(): unknown; subscribe(listener: () => void): unknown }
    }
    expect(seat.modelCatalogOf('s1').getSnapshot()).toBe(groups)
    expect(seat.modelCatalogOf('s1').subscribe(() => {})).toBe(stop)
  })

  it('wires the status, note and checkpoint seats to the Session copy', async () => {
    const env = createMockContext()
    applyClient(env.ctx)
    const dock = injectedOf(env, 'conversation.input.dock') as { lockReason: () => string }
    expect(dock.lockReason()).toContain('onlyDeciders')
    for (const slot of ['conversation.session.header.status', 'conversation.session.archivedNote']) {
      expect(injectedOf(env, slot)).toHaveProperty('hooks')
    }
    const changes = env.slotRecords.find(r => r.meta.name === 'workbench.summary.changes')!.meta.inject!() as {
      start: { available(id: string): Promise<boolean> }
    }
    await expect(changes.start.available('s1')).resolves.toBe(false)
  })

  it('reads the restore points and the open Session through the connected services', async () => {
    const restorePoints = vi.fn(async () => ({ ok: true, value: { points: [] } }))
    const env = createMockContext({
      services: {
        'remote.session': { restorePoints },
        sessions: { binding: () => ({ session: { getSnapshot: () => ({ running: true }) } }) },
      },
    })
    applyClient(env.ctx)
    const changes = env.slotRecords.find(r => r.meta.name === 'workbench.summary.changes')!.meta.inject!() as {
      start: { available(id: string): Promise<boolean> }
    }
    await changes.start.available('s1')
    expect(restorePoints).toHaveBeenCalledWith({ sessionId: 's1' })
  })

  it('opens, forks, reviews and re-permits a Session from the composer seat', async () => {
    const openSession = vi.fn()
    const fork = vi.fn(async () => 'child-1')
    const command = vi.fn<(line: string) => Promise<CommandResult>>(async () => ({ ok: true, value: { matched: true } }))
    const show = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    const openTabIn = vi.fn()
    const env = createMockContext({
      services: {
        uiWorkspace: { openSession },
        sessions: { fork, binding: (id: string) => id === 's1' ? { session: { command } } : undefined },
        conversation: { changesViews: { show }, agentNames: { provide: () => () => {} }, blocks: { guard: () => () => {} } },
        sidebarRight: { openTabIn },
      },
    })
    applyClient(env.ctx)
    const seat = injectedOf(env, 'conversation.input.permission') as {
      openSession(id: string): void
      forkSession(id: string): Promise<void>
      reviewChanges(id: string): void
      setSessionPermissionPreset(id: string, preset: string): Promise<void>
    }
    seat.openSession('s2')
    expect(openSession).toHaveBeenCalledWith('s2')
    await seat.forkSession('s1')
    expect(fork).toHaveBeenCalledWith({ sessionId: 's1', increaseTitle: true })
    expect(openSession).toHaveBeenLastCalledWith('child-1')
    seat.reviewChanges('s1')
    expect(openTabIn).not.toHaveBeenCalled()
    seat.reviewChanges('s1')
    expect(openTabIn).toHaveBeenCalledWith('s1', 'review')
    await seat.setSessionPermissionPreset('s1', 'ask')
    await expect(seat.setSessionPermissionPreset('other', 'ask')).rejects.toThrow('not materialized')
    expect(command).toHaveBeenCalledExactlyOnceWith('/permission ask')
    command.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/internal', message: 'refused' } })
    await expect(seat.setSessionPermissionPreset('s1', 'ask')).rejects.toThrow('gateway/internal: refused')
    command.mockResolvedValueOnce({ ok: true, value: { matched: false } })
    await expect(seat.setSessionPermissionPreset('s1', 'ask')).rejects.toThrow('no /permission command')
  })

  it('forks nothing and refuses a new access mode while no Session service is loaded', async () => {
    const conversation = { changesViews: { show: () => false }, agentNames: { provide: () => () => {} } }
    const env = createMockContext({ services: { sessions: undefined, uiWorkspace: undefined, conversation } })
    applyClient(env.ctx)
    const seat = injectedOf(env, 'conversation.composer.location') as {
      openSession(id: string): void
      forkSession(id: string): Promise<void>
      reviewChanges(id: string): void
      setSessionPermissionPreset(id: string, preset: string): Promise<void>
      openAgentPermissions?: (agent: string) => void
    }
    seat.openSession('s1')
    await expect(seat.forkSession('s1')).resolves.toBeUndefined()
    await expect(seat.setSessionPermissionPreset('s1', 'ask')).rejects.toThrow('not materialized')
    seat.reviewChanges('s1')
    seat.openAgentPermissions?.('atlas')
    expect(env.selectPanel).toHaveBeenLastCalledWith('org-chart')
  })

  it('offers agent permissions only while a destination exists', () => {
    const env = createMockContext({ services: { layout: undefined } })
    applyClient(env.ctx)
    expect(injectedOf(env, 'conversation.composer.location')['openAgentPermissions']).toBeUndefined()
    const seat = injectedOf(env, 'conversation.hero.agentPreset')
    expect(seat['onOpenPeople']).toBeUndefined()
  })

  it('opens the organisation page from the agent seat', () => {
    const env = createMockContext()
    applyClient(env.ctx)
    const seat = injectedOf(env, 'conversation.hero.agentPreset') as { onOpenPeople(): void }
    seat.onOpenPeople()
    expect(env.selectPanel).toHaveBeenLastCalledWith('org-chart')
  })

  it('opens the bridge settings through plugin navigation, else the customize page', () => {
    const configure = (env: ReturnType<typeof createMockContext>) => {
      const main = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)!
      ;(main.meta.inject!() as { onConfigureSources(): void }).onConfigureSources()
    }
    const openBundle = vi.fn()
    const navigated = createMockContext({ services: { pluginNavigation: { openBundle } } })
    applyClient(navigated.ctx)
    configure(navigated)
    expect(openBundle).toHaveBeenCalledWith('@moonweaveai/orsus-experimental-messages-profile')
    const plain = createMockContext()
    applyClient(plain.ctx)
    configure(plain)
    expect(plain.selectPanel).toHaveBeenLastCalledWith('customize')
  })

  it('offers the WeChat page only while it is installed', () => {
    const face = (env: ReturnType<typeof createMockContext>) => {
      applyClient(env.ctx)
      const main = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)!
      return main.meta.inject!() as { onOpenWeChat?: () => void }
    }
    const open = vi.fn()
    face(createMockContext({ services: { uiWechat: { open } } })).onOpenWeChat?.()
    expect(open).toHaveBeenCalledOnce()
    expect(face(createMockContext()).onOpenWeChat).toBeUndefined()
  })

  it('words a stored request with the name of the person it mentions', () => {
    const agent = { id: 'a1', rev: 1, kind: 'agent', name: 'Atlas', status: 'active' } as PersonEntity
    const env = createMockContext({ people: [agent] })
    env.store.selectList = (() => ({ getSnapshot: () => [agent], subscribe: () => () => {} })) as never
    applyClient(env.ctx)
    const main = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)!
    const { cards } = main.meta.inject!() as { cards: { words(request: unknown): { title: string; detail?: string } } }
    // The mock translate returns keys, so the worded request is its own dictionary key.
    expect(cards.words({ text: { key: 'people.handoff', params: { from: 'a1', to: 'gone' } } }).title).toContain('request.people.handoff')
  })
})

describe('the viewer, stored approvals and the composer block', () => {
  it('blocks the composer while the member is a viewer of the Space', () => {
    let people: PersonEntity[] = []
    const listeners = new Set<() => void>()
    const release = vi.fn()
    const guard = vi.fn(() => release)
    const env = createMockContext({
      services: { conversation: { agentNames: { provide: () => () => {} }, blocks: { guard } } },
    })
    env.selectKind.mockImplementation(((kind: string) => ({
      getSnapshot: () => ({ status: 'ready', items: kind === 'person' ? people : [], byId: new Map() }),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      kind,
    })) as never)
    env.store.selectList = (() => ({
      getSnapshot: () => people,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    })) as never
    applyClient(env.ctx)
    expect(guard).not.toHaveBeenCalled()
    const viewer = { id: 'me', self: true, spaceRole: 'guest' } as never as PersonEntity
    people = [viewer]
    for (const notify of listeners) notify()
    for (const notify of listeners) notify()
    expect(guard).toHaveBeenCalledExactlyOnceWith({ reason: 'comms-session:viewerComposer', lockStop: true, exceptSessions: [] })
    // An approved request excepts that Session alone; the new block is raised before the old one is released.
    people = [{ ...viewer, grantedSessions: ['s1'] }]
    for (const notify of listeners) notify()
    expect(guard).toHaveBeenLastCalledWith({ reason: 'comms-session:viewerComposer', lockStop: true, exceptSessions: ['s1'] })
    expect(release).toHaveBeenCalledOnce()
    expect(guard.mock.invocationCallOrder[1]).toBeLessThan(release.mock.invocationCallOrder[0]!)
    people = [viewer]
    for (const notify of listeners) notify()
    expect(guard).toHaveBeenLastCalledWith({ reason: 'comms-session:viewerComposer', lockStop: true, exceptSessions: [] })
    release.mockClear()
    people = []
    for (const notify of listeners) notify()
    expect(release).toHaveBeenCalledOnce()
    people = [viewer]
    for (const notify of listeners) notify()
    for (const dispose of env.cleanups) dispose()
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('publishes stored approvals as a Session status below a running one', () => {
    const publish = vi.fn(() => () => {})
    let precedence: (() => number) | undefined
    const item = { id: 'i1', kind: 'permission', status: 'open', agent: 'a1', toolCall: { toolName: 'bash', sessionId: 's1' } }
    const env = createMockContext({
      inboxItems: [item as never],
      services: { uiSession: { registerPendingInteraction: (order: () => number) => { precedence = order; return publish } } },
    })
    applyClient(env.ctx)
    expect(precedence?.()).toBe(-1)
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1' }), expect.any(Function))
    const none = createMockContext({ services: { uiSession: {} } })
    expect(() => { applyClient(none.ctx) }).not.toThrow()
  })
})

describe('the Messages container', () => {
  it('reads the change log of a group, reporting an unreadable one, and survives absent optional kinds', async () => {
    const { store, load } = createMockStore()
    load.mockImplementation(((kind: string) => kind === 'file' ? Promise.reject(new Error('absent')) : Promise.resolve()) as never)
    const activity = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { items: ['entry'] } })
      .mockResolvedValue({ ok: false })
    Object.assign(store, { activity })
    const container = createMessagesContainer(store)
    await expect(container.loadActivity('g1')).resolves.toEqual(['entry'])
    await expect(container.loadActivity('g1')).resolves.toBeUndefined()
    expect(activity).toHaveBeenCalledWith({ entityKind: 'group', entityId: 'g1', limit: 12 })
  })
})

describe('the sidebar Messages view', () => {
  it('opens the global conversation list without navigating away from the active thread', () => {
    const openView = vi.fn()
    const env = createMockContext({ services: { sidebarNavigation: { openView } } })
    applyClient(env.ctx)
    const page = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === MESSAGES_PANEL)
    const props = page?.meta.inject?.() as { onOpenConversations: () => void }
    props.onOpenConversations()
    expect(openView).toHaveBeenCalledWith(MESSAGES_PANEL)
    expect(env.selectPanel).not.toHaveBeenCalled()
  })

  it('reads the conversations, people and Inbox from the stores', () => {
    const env = createMockContext()
    applyClient(env.ctx)
    const hooks = injectedOf(env, 'sidebar.panel.view').hooks as Record<string, unknown>
    expect(Object.keys(hooks)).toEqual(expect.arrayContaining(['groups', 'messages', 'people', 'railState']))
  })
})
