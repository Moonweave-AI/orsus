// @vitest-environment jsdom
/** Polymorphic entity adapters (`session`, `group`, `message`) registered by client-ui-comms. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  EntityRegistryService,
  EntityRouterService,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { apply, inject, MESSAGES_PANEL } from '../src/client/mount.tsx'
import { en as messagesEn } from '../src/messages/locales.ts'
import { en as sessionEn } from '../src/session/locales.ts'
import type { GroupEntity, MessageEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'

afterEach(cleanup)

function createTestEntitySurface() {
  const registry = new EntityRegistryService()
  const router = new EntityRouterService(registry)
  return { registry, router }
}

function translate(dict: Readonly<Record<string, string>>) {
  return (key: string, params?: Record<string, string | number>): string => {
    let out = dict[key] ?? key
    if (params !== undefined) {
      for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
    }
    return out
  }
}

describe('comms polymorphic entity adapters', () => {
  it('registers session, group, and message adapters with clean human titles, search, and openers', async () => {
    const ctx = new Context()
    const { registry, router } = createTestEntitySurface()
    const selectPanel = vi.fn()
    const closeSidePeek = vi.fn()
    const openSession = vi.fn()
    const selectSession = vi.fn()
    const focusedChannels: Array<{ readonly channelId: string; readonly messageId?: string | undefined }> = []

    const people: readonly PersonEntity[] = [
      { id: EntityId('u1'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
      { id: EntityId('a1'), rev: 1, kind: 'agent', name: 'Nova', status: 'active', self: false },
    ]
    const sessionsData: readonly SessionEntity[] = [
      { id: EntityId('ws-1'), rev: 1, title: 'Fix token refresh race', agent: 'a1', status: 'running', task: 'CAN-9', sessionId: 'ses-abc12345', created: 1_700_000_000_000 },
      { id: EntityId('ws-2'), rev: 1, title: 'ses-raw-leak-id', agent: 'a1', status: 'idle', sessionId: 'ses-raw-leak-id', created: 1_700_000_000_000 },
      { id: EntityId('ws-res'), rev: 1, title: 'resident-a1-thread', agent: 'a1', status: 'running', sessionId: 'resident-a1-thread', created: 1_700_000_000_000 },
      { id: EntityId('ws-def'), rev: 1, title: 'default-workspace', agent: 'a1', status: 'idle', sessionId: 'ses-default-ws', created: 1_700_000_000_000 },
    ]
    const groupsData: readonly GroupEntity[] = [
      {
        id: EntityId('g-eng'), rev: 1, kind: 'group', name: 'Core Engineering', members: ['u1', 'a1'],
        lead: 'a1', outcome: 'Ship S2 release', left: [], trashed: false, readOnly: false, sec: 'groups', unread: 2, muted: false, needs: false,
      },
      {
        id: EntityId('dm-nova'), rev: 1, kind: 'dm', name: '', members: ['u1', 'a1'],
        left: [], trashed: false, readOnly: false, sec: 'direct', unread: 0, muted: false, needs: false,
      },
    ]
    const messagesData: readonly MessageEntity[] = [
      {
        id: EntityId('m-1'), rev: 1, conv: 'g-eng', from: 'a1', text: 'Deployed the updated auth middleware to staging.',
        at: 1_700_000_000_000, edited: false, deleted: false, rx: {}, files: [], attachments: [], refs: [], card: false,
      },
      {
        id: EntityId('m-rich'), rev: 1, conv: 'g-eng', from: 'a1', text: 'See [Release Plan](orsus://page/p-42) before deploy.',
        at: 1_700_000_000_100, edited: false, deleted: false, rx: {}, files: [], attachments: [], refs: [], card: false,
      },
    ]

    const storeData: Record<string, readonly unknown[]> = {
      person: people,
      session: sessionsData,
      group: groupsData,
      message: messagesData,
      inbox: [],
      allowance: [],
      checkpoint: [],
    }
    const store = {
      load: vi.fn(async () => {}),
      refetch: vi.fn(async () => {}),
      act: vi.fn(async () => ({ ok: true as const })),
      select: vi.fn(() => ({ getSnapshot: () => false, subscribe: () => () => undefined })),
      selectKind: vi.fn((kind: string) => ({
        getSnapshot: () => ({ status: 'ready' as const, refreshing: false, items: storeData[kind] ?? [], byId: new Map() }),
        subscribe: () => () => undefined,
      })),
      project: vi.fn(() => ({ getSnapshot: () => [], subscribe: () => () => undefined })),
      selectList: vi.fn(() => ({ getSnapshot: () => [], subscribe: () => () => undefined })),
      all: vi.fn((kind: string) => storeData[kind] ?? []),
      subscribe: vi.fn(() => () => undefined),
      getSnapshot: () => ({
        link: 'live' as const,
        kinds: Object.fromEntries(
          Object.entries(storeData).map(([k, items]) => [k, { status: 'ready' as const, refreshing: false, items, byId: new Map() }]),
        ),
      }),
    }

    const liveSessions = {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          byId: {
            'ses-live-99': { id: 'ses-live-99', title: 'Live Architecture Review', running: true },
          },
        }),
        subscribe: () => () => undefined,
      },
      selectSession,
    }

    const slotRegisters: Array<{ readonly name: string; readonly key?: string; readonly inject?: () => Record<string, unknown> }> = []
    ctx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: (meta: { readonly name: string; readonly key?: string; readonly inject?: () => Record<string, unknown> }) => {
        slotRegisters.push(meta)
        return () => undefined
      },
    })
    ctx.provide('locale', {
      register: () => () => undefined,
      bind: (ns: string) => (ns === 'comms-session' ? translate(sessionEn) : translate(messagesEn)),
      subscribe: () => () => undefined,
    })
    ctx.provide('breadcrumbs', { register: () => () => undefined })
    ctx.provide('layout', { selectPanel })
    ctx.provide('sidePeek', { close: closeSidePeek })
    ctx.provide('uiWorkspace', { openSession })
    ctx.provide('sessions', liveSessions)
    ctx.provide('workspaceStore', store)
    ctx.provide('entityRegistry', registry)
    ctx.provide('entityRouter', router)

    await ctx.plugin({ inject, apply }).await()

    const messagesSlot = slotRegisters.find(item => item.name === 'main' && item.key === MESSAGES_PANEL)
    const onFocusChannel = messagesSlot?.inject?.().onFocusChannel as (
      (l: (id: string, opts?: { messageId?: string }) => void) => () => void
    ) | undefined
    onFocusChannel?.((channelId, opts) => { focusedChannels.push({ channelId, messageId: opts?.messageId }) })

    expect(registry.listKinds()).toEqual(['group', 'message', 'session'])

    // Session adapter: human title from work session
    expect(registry.readSnapshot({ kind: 'session', id: 'ses-abc12345' })).toMatchObject({
      status: 'ready',
      title: 'Fix token refresh race',
      badge: 'Running',
      statusTone: 'info',
    })

    // Session adapter: human title from live sessions list
    expect(registry.readSnapshot({ kind: 'session', id: 'ses-live-99' })).toMatchObject({
      status: 'ready',
      title: 'Live Architecture Review',
      badge: 'Running',
    })

    // Session adapter: NEVER leaks raw ses-* or UUID even if stored title is opaque or session is missing
    const opaqueSnap = registry.readSnapshot({ kind: 'session', id: 'ses-raw-leak-id' })
    expect(opaqueSnap.title).toBe('Work session')
    expect(opaqueSnap.title).not.toContain('ses-')

    const uuidSnap = registry.readSnapshot({ kind: 'session', id: '550e8400-e29b-41d4-a716-446655440000' })
    expect(uuidSnap.title).toBe('Work session')
    expect(uuidSnap.title).not.toContain('550e8400')

    const defaultWsSnap = registry.readSnapshot({ kind: 'session', id: 'ses-default-ws' })
    expect(defaultWsSnap.title).toBe('Work session')
    expect(defaultWsSnap.title).not.toContain('default-workspace')

    // Clicking a verified session opens the session, closes sidePeek and main panel, and does NOT call dead selectSession
    router.open({ kind: 'session', id: 'ws-1' }, 'peek')
    expect(selectPanel).toHaveBeenCalledWith(null)
    expect(openSession).toHaveBeenCalledWith('ses-abc12345')
    expect(closeSidePeek).toHaveBeenCalled()
    expect(selectSession).not.toHaveBeenCalled()

    // Clicking an internal resident-* or nonexistent session NEVER closes the current main panel or opens a blank session
    selectPanel.mockClear()
    openSession.mockClear()
    router.open({ kind: 'session', id: 'resident-a1-thread' }, 'peek')
    router.open({ kind: 'session', id: '550e8400-e29b-41d4-a716-446655440000' }, 'peek')
    expect(selectPanel).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()

    // Group adapter: group name & DM peer name
    expect(registry.readSnapshot({ kind: 'group', id: 'g-eng' })).toMatchObject({
      status: 'ready',
      title: 'Core Engineering',
      subtitle: 'Ship S2 release',
      icon: 'group',
      statusTone: 'info',
    })
    expect(registry.readSnapshot({ kind: 'group', id: 'dm-nova' })).toMatchObject({
      status: 'ready',
      title: 'Nova',
      badge: 'Direct',
    })

    selectPanel.mockClear()
    focusedChannels.length = 0
    router.open({ kind: 'group', id: 'g-eng' }, 'peek')
    expect(selectPanel).toHaveBeenCalledWith(MESSAGES_PANEL)
    expect(focusedChannels).toEqual([{ channelId: 'g-eng', messageId: undefined }])

    // Message adapter: quote preview + author + opens parent thread with deep-link messageId
    const msgSnap = registry.readSnapshot({ kind: 'message', id: 'm-1' })
    expect(msgSnap).toMatchObject({
      status: 'ready',
      title: 'Deployed the updated auth middleware to staging.',
      subtitle: 'Nova · Core Engineering',
      icon: 'message',
    })
    selectPanel.mockClear()
    focusedChannels.length = 0
    router.open({ kind: 'message', id: 'm-1' }, 'peek')
    expect(selectPanel).toHaveBeenCalledWith(MESSAGES_PANEL)
    expect(focusedChannels).toEqual([{ channelId: 'g-eng', messageId: 'm-1' }])

    // Message adapter rich excerpt: strips raw orsus:// from title and renders EntityRichText in hover card
    const richSnap = registry.readSnapshot({ kind: 'message', id: 'm-rich' })
    expect(richSnap.title).toContain('Release Plan')
    expect(richSnap.title).not.toContain('orsus://')
    const hoverNode = registry.getAdapter('message')?.renderHover?.({
      ref: { kind: 'message', id: 'm-rich' },
      snapshot: richSnap,
      open: vi.fn(),
    })
    expect(hoverNode).toBeTruthy()
    render(<>{hoverNode}</>)
    expect(screen.getByText('Release Plan')).toBeTruthy()
    expect(screen.queryByText(/orsus:\/\//)).toBeNull()

    // Search works across session, group, and message, and excludes resident-* internal sessions
    const sessionMatches = await registry.search('token refresh')
    expect(sessionMatches.some(item => item.kind === 'session' && item.id === 'ses-abc12345')).toBe(true)
    const residentMatches = await registry.search('resident')
    expect(residentMatches.some(item => item.id.startsWith('resident-'))).toBe(false)
    const groupMatches = await registry.search('core engineering')
    expect(groupMatches.some(item => item.kind === 'group' && item.id === 'g-eng')).toBe(true)
    const msgMatches = await registry.search('staging')
    expect(msgMatches.some(item => item.kind === 'message' && item.id === 'm-1')).toBe(true)

    storeData['group'] = [{ ...groupsData[0]!, id: EntityId('g-old'), name: 'Old team', trashed: true }, ...groupsData]
    storeData['message'] = [
      { ...messagesData[0]!, id: EntityId('m-gone'), deleted: true },
      { ...messagesData[0]!, id: EntityId('m-blank'), from: 'nobody', text: '   ' },
      ...messagesData,
    ]
    const groups = registry.getAdapter('group')!
    const listed = await groups.search!('', 10)
    expect(listed.map(item => item.id)).toEqual(['g-eng', 'dm-nova'])
    expect(listed[1]).toMatchObject({ badge: 'Direct', subtitle: '2 members' })
    expect(await groups.search!('', 1)).toHaveLength(1)
    const messages = await registry.getAdapter('message')!.search!('', 10)
    expect(messages.map(item => item.id)).not.toContain('m-gone')
    expect(messages[0]).toMatchObject({
      id: 'm-blank', title: translate(messagesEn)('entity.messageFallback'), subtitle: translate(messagesEn)('member'),
    })

    // The branch seat of a Session reads and changes its worktree through the Host route.
    const answered: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      answered.push(`${init?.method ?? ''} ${input}`)
      return Response.json(init?.method === 'POST' ? { ok: true } : { ok: true, branches: [] })
    }))
    try {
      const faceOf = (id: string): unknown => slotRegisters.find(item => (item as { id?: string }).id === id)!.inject!()
      type States = { getSnapshot(): ReadonlyMap<string, unknown> }
      const header = faceOf('comms-session-worktree') as { hooks: { worktrees: States }; refreshWorktree(id: string): void }
      const seat = faceOf('comms-session') as {
        hooks: { plugins: { getSnapshot(): readonly object[] } }
        runWorktree(id: string, action: { action: 'leave' }): Promise<unknown>
      }
      header.refreshWorktree('s1')
      await vi.waitFor(() => { expect(header.hooks.worktrees.getSnapshot().get('s1')).toEqual({ ok: true, branches: [] }) })
      expect(await seat.runWorktree('s1', { action: 'leave' })).toEqual({ ok: true })
      expect(answered).toContain('POST api/workbench.worktree')

      expect(seat.hooks.plugins.getSnapshot()).toEqual([])
      storeData['plugin'] = [{ id: 'p1', rev: 1, name: 'Git', group: 'Code' }, { id: 'p2', rev: 1, name: 'Mail' }]
      const plugins = seat.hooks.plugins.getSnapshot()
      expect(plugins[0]).toMatchObject({ group: 'Code' })
      expect(plugins[1]).not.toHaveProperty('group')
      delete storeData['plugin']
      expect(seat.hooks.plugins.getSnapshot()).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
