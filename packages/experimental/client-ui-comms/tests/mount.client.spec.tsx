// @vitest-environment jsdom
/** Client mount, host apply, and workspace-store containers for Messages, Inbox, and Session chrome. */
import type { ComponentType } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { apply as applyHost } from '../src/index.ts'
import { apply as applyClient, INBOX_PANEL, inject, MESSAGES_PANEL } from '../src/client/mount.tsx'
import { createInboxContainer } from '../src/inbox/container.ts'
import { createMessagesContainer } from '../src/messages/container.ts'
import { createSessionContainer } from '../src/session/container.ts'
import type { InboxEntity, PersonEntity } from '../src/kinds.ts'

afterEach(cleanup)

function createMockStore(people: readonly PersonEntity[] = []) {
  const load = vi.fn(() => Promise.resolve())
  const refetch = vi.fn(() => Promise.resolve())
  const act = vi.fn(() => Promise.resolve({ ok: true as const }))
  const selectKind = vi.fn((kind: string) => ({
    getSnapshot: () => ({ status: 'ready' as const, refreshing: false, items: [], byId: new Map() }),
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
  const all = vi.fn((kind: string) => (kind === 'person' ? people : []))
  const store = { load, refetch, act, selectKind, project, selectList, all }
  return { store: store as never as WorkspaceStore, load, refetch, act, selectKind, project, selectList, all }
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
  hasSettingsNavigation?: boolean
  configFormsMode?: 'present' | 'undefined'
  environmentViewTab?: { open: (options: { sessionId?: string; surface: 'browser' }) => Promise<void> }
} = {}) {
  const { store } = createMockStore(options.people)
  const cleanups: (() => void)[] = []
  const registeredLocales: string[] = []
  const breadcrumbs: { id: string; label: () => string }[] = []
  const slotRecords: SlotRecord[] = []
  const provided = new Map<string, unknown>()
  const selectPanel = vi.fn()
  const openSection = vi.fn()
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
      if (key === 'settingsNavigation') return options.hasSettingsNavigation ? { openSection } : undefined
      if (key === 'environmentViewTab') return options.environmentViewTab
      if (key === 'configForms') return options.configFormsMode === 'undefined' ? undefined : configForms
      return undefined
    },
    inject: (_deps: readonly string[], fn: (scope: ClientContext) => void) => {
      fn(ctx as never as ClientContext)
    },
  }

  return {
    ctx: ctx as never as ClientContext,
    store,
    cleanups,
    registeredLocales,
    breadcrumbs,
    slotRecords,
    provided,
    selectPanel,
    openSection,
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

    const approvalDock = env.slotRecords.find(r => r.meta.name === 'conversation.composer.dock' && r.meta.id === 'comms-session-approval')
    expect((approvalDock?.meta.inject?.().cards as { t: (key: string) => string }).t('card.send')).toBe('approval:card.send')

    const mainInbox = env.slotRecords.find(r => r.meta.name === 'main' && r.meta.key === INBOX_PANEL)
    const inboxInjected = mainInbox?.meta.inject?.() as {
      onFocusItem: (listener: (id: string) => void) => () => void
      onOpenNotifications?: () => void
      cards: { t: (key: string) => string }
    }
    expect(inboxInjected.cards.t('card.publish')).toBe('approval:card.publish')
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
    expect(overlayInjected.hooks.enabled.getSnapshot()).toBe(false)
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
})
