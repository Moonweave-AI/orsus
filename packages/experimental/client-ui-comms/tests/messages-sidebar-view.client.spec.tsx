// @vitest-environment jsdom
/** U06 in-place level-2 Messages sidebar rail, badge, single NewSheet overlay, and double-rail guard. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { EntityBase, KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/kinds.ts'
import { createMessagesRailState } from '../src/messages/rail-state.ts'
import { MessagesBadge, MessagesNewSheetOverlay, MessagesSidebarView } from '../src/messages/MessagesSidebarView.tsx'
import { MessagesPage, needTitlesOf } from '../src/messages/MessagesPage.tsx'
import type { ActFn } from '../src/messages/types.ts'
import { en } from '../src/messages/locales.ts'

afterEach(cleanup)

const SELF = 'me'
const MESSAGES_PANEL = 'comms-messages' as MainPanelId
const HOME_PANEL = 'home' as MainPanelId
const t = makeTranslate(en)

const person = (id: string, name: string, kind: PersonEntity['kind']): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind, name, status: 'active', self: id === SELF })

const group = (id: string, patch: Partial<GroupEntity> = {}): GroupEntity => ({
  id: EntityId(id), rev: 1, kind: 'group', name: id, members: [SELF, 'atlas'], lead: 'atlas', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: SELF, ...patch,
})

const message = (id: string, patch: Partial<MessageEntity> = {}): MessageEntity => ({
  id: EntityId(id), rev: 1, conv: 'g1', from: 'atlas', text: `msg ${id}`, at: 1_700_000_000_000, edited: false, deleted: false,
  rx: {}, files: [], attachments: [], refs: [], card: false, ...patch,
})

function kindView<T extends EntityBase>(items: readonly T[]): KindView<T> {
  return { status: 'ready', refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) }
}

const PEOPLE = [person(SELF, 'Mika', 'human'), person('atlas', 'Atlas', 'agent')]
const GROUPS = [
  group('g1', { name: 'Release squad', unread: 2 }),
  group('g2', { name: 'Ops', unread: 3 }),
  group('trashed', { name: 'Old', trashed: true, unread: 9 }),
]
const MESSAGES = [message('m1')]

function makeHooks(railState: ReturnType<typeof createMessagesRailState>, groups = GROUPS) {
  const groupsStore = createSnapshotStore(kindView(groups))
  const messagesStore = createSnapshotStore(kindView(MESSAGES))
  const peopleStore = createSnapshotStore(kindView(PEOPLE))
  return {
    useGroups: bindSnapshotSelector(groupsStore),
    useMessages: bindSnapshotSelector(messagesStore),
    usePeople: bindSnapshotSelector(peopleStore),
    useRailState: bindSnapshotSelector(railState),
  }
}

describe('U06 MessagesSidebarView', () => {
  it('neither loads forever nor offers a new conversation to a window without a member', () => {
    const railState = createMessagesRailState()
    const loading = createSnapshotStore<KindView<GroupEntity>>({ ...kindView<GroupEntity>([]), status: 'loading' })
    const view = (unbound: boolean) => <MessagesSidebarView
      t={t} self="" activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL} railState={railState} act={vi.fn()} onOpenChannel={vi.fn()}
      {...makeHooks(railState)} useGroups={bindSnapshotSelector(loading)} useUnbound={select => select(unbound)}
    />
    const { rerender } = render(view(false))
    expect(screen.getByRole('status', { name: en.loadingMessages })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.newMessage })).toBeTruthy()
    rerender(view(true))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText(en.noConversationsYet)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.newMessage })).toBeNull()
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN', metaKey: true })
    expect(railState.getSnapshot().newSheetOpen).toBe(false)
  })

  it('highlights threads only when Messages is active, opens channels while keeping rail open, and sums non-trashed unread counts', () => {
    const railState = createMessagesRailState()
    const hooks = makeHooks(railState)
    const act: ActFn = vi.fn(() => Promise.resolve({ ok: true as const, value: null }))
    const onOpenChannel = vi.fn()
    const dismissDrawer = vi.fn()
    const { rerender } = render(
      <>
        <MessagesBadge useGroups={hooks.useGroups} />
        <MessagesSidebarView
          t={t} self={SELF} activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL}
          dismissDrawer={dismissDrawer} railState={railState} act={act} onOpenChannel={onOpenChannel}
          {...hooks}
        />
      </>,
    )

    expect(screen.getByText('5')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Release squad' }).getAttribute('aria-current')).toBe('false')
    expect(screen.getByRole('button', { name: 'Ops' }).getAttribute('aria-current')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Ops' }))
    expect(onOpenChannel).toHaveBeenCalledWith('g2')
    expect(dismissDrawer).toHaveBeenCalledOnce()
    expect(screen.getByRole('complementary', { name: 'Conversations' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New message' }))
    expect(dismissDrawer).toHaveBeenCalledTimes(2)
    expect(railState.getSnapshot().newSheetOpen).toBe(true)
    railState.setNewSheetOpen(false)

    railState.setSelectedChannelId('g2')
    rerender(
      <MessagesSidebarView
        t={t} self={SELF} activePanelId={MESSAGES_PANEL} panelId={MESSAGES_PANEL}
        dismissDrawer={dismissDrawer} railState={railState} act={act} onOpenChannel={onOpenChannel}
        {...hooks}
      />,
    )
    expect(screen.getByRole('button', { name: 'Ops' }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('button', { name: 'Release squad' }).getAttribute('aria-current')).toBe('false')
  })

  it('draws entries of other places below the list and hands them the drawer dismissal', () => {
    const railState = createMessagesRailState()
    const dismissDrawer = vi.fn()
    const renderSlot = vi.fn((key: string, owner: { dismissDrawer?: () => void }) => key === 'messages.sidebar.footer'
      ? <button type="button" onClick={owner.dismissDrawer}>Further place</button> : null)
    render(
      <MessagesSidebarView
        t={t} self={SELF} activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL} dismissDrawer={dismissDrawer} railState={railState}
        act={vi.fn(() => Promise.resolve({ ok: true as const, value: null }))} onOpenChannel={vi.fn()}
        renderSlot={renderSlot as never} {...makeHooks(railState)}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Further place' }))
    expect(dismissDrawer).toHaveBeenCalledOnce()
  })

  it('marks a muted conversation with a bell and in its accessible name', () => {
    const railState = createMessagesRailState()
    render(
      <MessagesSidebarView
        t={t} self={SELF} activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL} dismissDrawer={vi.fn()} railState={railState}
        act={vi.fn(() => Promise.resolve({ ok: true as const, value: null }))} onOpenChannel={vi.fn()}
        {...makeHooks(railState, [group('g1', { name: 'Release squad', muted: true }), group('g2', { name: 'Ops' })])}
      />,
    )
    expect(screen.getByRole('button', { name: 'Release squad · Muted' }).querySelector('.lucide-bell-off')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Ops' }).querySelector('.lucide-bell-off')).toBeNull()
  })

  it('claims presence only for agents and closes the new-message dialog when another page opens', () => {
    const railState = createMessagesRailState()
    const hooks = makeHooks(railState)
    const people = [...PEOPLE, person('noor', 'Noor', 'human'), { ...person('sage', 'Sage', 'agent'), paused: true }]
    location.hash = '#/messages'
    railState.setNewSheetOpen(true)
    render(
      <MessagesNewSheetOverlay
        t={t} self={SELF} railState={railState} onOpenChannel={vi.fn()}
        act={vi.fn(() => Promise.resolve({ ok: true as const, value: null }))}
        useGroups={hooks.useGroups} useRailState={hooks.useRailState}
        usePeople={bindSnapshotSelector(createSnapshotStore(kindView(people)))}
      />,
    )
    const offered = (name: string) => screen.getByRole('option', { name: new RegExp(name) }).textContent
    expect(offered('Atlas')).not.toContain(en.online)
    expect(offered('Noor')).not.toContain(en.online)
    expect(offered('Sage')).toContain(en.paused)

    const visit = (hash: string) => { act(() => { history.replaceState(null, '', hash); fireEvent(window, new Event('hashchange')) }) }
    visit('#/messages/g1')
    expect(screen.queryByRole('dialog')).not.toBeNull()
    visit('#/projects/goals')
    expect(screen.queryByRole('dialog')).toBeNull()
    history.replaceState(null, '', '#')
  })

  it('opens the shared NewSheet overlay on Cmd/Ctrl+N outside Messages and guards against double rails', () => {
    const railState = createMessagesRailState()
    const hooks = makeHooks(railState)
    const act: ActFn = vi.fn(() => Promise.resolve({ ok: true as const, value: 'dm-atlas' }))
    const onOpenChannel = vi.fn()

    const { rerender } = render(
      <>
        <MessagesSidebarView
          t={t} self={SELF} activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL}
          railState={railState} act={act} onOpenChannel={onOpenChannel}
          {...hooks}
        />
        <MessagesNewSheetOverlay
          t={t} self={SELF} railState={railState} act={act} onOpenChannel={onOpenChannel}
          useGroups={hooks.useGroups} usePeople={hooks.usePeople} useRailState={hooks.useRailState}
        />
        <MessagesPage
          t={t} self={SELF} act={act} reload={() => {}}
          useGroups={hooks.useGroups} useMessages={hooks.useMessages} usePeople={hooks.usePeople}
          useRailState={hooks.useRailState} railState={railState}
        />
      </>,
    )

    // Only one Conversations rail renders (the sidebar-hosted rail).
    expect(screen.getAllByRole('complementary', { name: 'Conversations' })).toHaveLength(1)

    fireEvent.keyDown(window, { key: 'n', code: 'KeyN', metaKey: true })
    expect(screen.getByRole('dialog')).toBeTruthy()

    rerender(
      <MessagesPage
        t={t} self={SELF} act={act} reload={() => {}}
        useGroups={hooks.useGroups} useMessages={hooks.useMessages} usePeople={hooks.usePeople}
        useRailState={hooks.useRailState} railState={railState}
      />,
    )
    expect(screen.queryByRole('complementary', { name: en.conversations })).toBeNull()
    expect(document.querySelector('[data-row]')).toBeNull()
    expect(screen.getByRole('region', { name: 'Release squad' })).toBeTruthy()
  })
})

describe('the sidebar rail keys and rows', () => {
  const mount = (patch: { people?: readonly PersonEntity[]; active?: MainPanelId; selected?: string } = {}) => {
    const railState = createMessagesRailState()
    if (patch.selected !== undefined) railState.setSelectedChannelId(patch.selected)
    const replies = [
      message('r1', { replyTo: 'm1', at: 1_800_000_000_000 }),
      message('old', { at: 1 }),
      message('new', { at: 1_700_000_000_001, text: 'newest line' }),
      message('older', { at: 2 }),
    ]
    const act: ActFn = vi.fn(() => Promise.resolve({ ok: true as const, value: null }))
    render(
      <MessagesSidebarView
        t={t} self={SELF} activePanelId={patch.active ?? HOME_PANEL} panelId={MESSAGES_PANEL}
        railState={railState} act={act} onOpenChannel={vi.fn()}
        useGroups={bindSnapshotSelector(createSnapshotStore(kindView([...GROUPS, group('g3', { sec: 'pinned' })])))}
        useMessages={bindSnapshotSelector(createSnapshotStore(kindView(replies)))}
        usePeople={bindSnapshotSelector(createSnapshotStore(kindView(patch.people ?? PEOPLE)))}
        useRailState={bindSnapshotSelector(railState)}
      />,
    )
    return { railState, act }
  }
  const press = (patch: Record<string, unknown> = {}) => fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true, ...patch })

  it('ignores Ctrl+N with another modifier, key, IME composition, or an open dialog', () => {
    const { railState } = mount()
    press({ ctrlKey: false })
    press({ shiftKey: true })
    press({ altKey: true })
    press({ keyCode: 229 })
    press({ code: 'KeyM' })
    press({ repeat: true })
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'dialog')
    press()
    expect(railState.getSnapshot().newSheetOpen).toBe(false)
    dialog.remove()
    press()
    expect(railState.getSnapshot().newSheetOpen).toBe(true)
  })

  it('offers a viewer of the Space no new message, pin or shortcut', () => {
    const { railState } = mount({ people: [{ ...PEOPLE[0]!, spaceRole: 'guest' }, PEOPLE[1]!] })
    press()
    expect(railState.getSnapshot().newSheetOpen).toBe(false)
    expect(screen.queryByRole('button', { name: en.newMessage })).toBeNull()
    expect(screen.queryByRole('button', { name: en.pinConversation })).toBeNull()
  })

  it('previews the newest top-level message, pins rows, and selects the default conversation on Messages', () => {
    const { act } = mount({ active: MESSAGES_PANEL })
    expect(screen.getByRole('button', { name: 'Release squad' }).textContent).toContain('newest line')
    expect(screen.getByRole('button', { name: 'Release squad' }).getAttribute('aria-current')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: en.unpin }))
    fireEvent.click(screen.getAllByRole('button', { name: en.pinConversation })[0]!)
    expect(act).toHaveBeenCalledWith('setGroupPreference', { id: 'g3', pinned: false })
    expect(act).toHaveBeenCalledWith('setGroupPreference', { id: 'g1', pinned: true })
  })

  it('previews an Agent\'s line about a turn that ended early in the reader\'s language', () => {
    const railState = createMessagesRailState()
    const stopped = message('stopped', { from: 'atlas', at: 5, text: 'Reply was cancelled before completion.' })
    render(
      <MessagesSidebarView
        t={t} self={SELF} activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL}
        railState={railState} act={vi.fn()} onOpenChannel={vi.fn()}
        useGroups={bindSnapshotSelector(createSnapshotStore(kindView(GROUPS)))}
        useMessages={bindSnapshotSelector(createSnapshotStore(kindView([stopped])))}
        usePeople={bindSnapshotSelector(createSnapshotStore(kindView(PEOPLE)))}
        useRailState={bindSnapshotSelector(railState)}
      />,
    )
    expect(screen.getByRole('button', { name: 'Release squad' }).textContent).toContain(en['turnNotice.cancelled'])
  })

  it('selects no row for a conversation that no longer exists', () => {
    mount({ active: MESSAGES_PANEL, selected: 'gone' })
    for (const name of ['Release squad', 'Ops', 'g3']) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-current')).toBe('false')
    }
  })
})

it('selects nothing on Messages before there is any conversation, with the Inbox connected', () => {
  const railState = createMessagesRailState()
  render(
    <MessagesSidebarView
      t={t} self={SELF} activePanelId={MESSAGES_PANEL} panelId={MESSAGES_PANEL}
      railState={railState} act={vi.fn()} onOpenChannel={vi.fn()}
      useGroups={bindSnapshotSelector(createSnapshotStore(kindView<GroupEntity>([])))}
      useMessages={bindSnapshotSelector(createSnapshotStore(kindView<MessageEntity>([])))}
      usePeople={bindSnapshotSelector(createSnapshotStore(kindView(PEOPLE)))}
      useInbox={bindSnapshotSelector(createSnapshotStore(kindView<never>([])))}
      useRailState={bindSnapshotSelector(railState)}
    />,
  )
  expect(screen.getByText(en.noConversationsYet)).toBeTruthy()
})

describe('the preview of a direct message that needs the viewer', () => {
  afterEach(() => { document.documentElement.lang = '' })

  it('names a gated tool in the reader\'s language instead of the stored approval title', () => {
    document.documentElement.lang = 'zh'
    const item = { status: 'open', kind: 'approval', agent: 'atlas', title: 'Approve bash', toolCall: { toolName: 'bash' } }
    expect(needTitlesOf([item] as never).get('atlas')).not.toMatch(/Approve|^bash$/u)
  })
})

describe('before the conversations have arrived', () => {
  it.each([
    { status: 'idle' as const, note: en.loadingMessages },
    { status: 'loading' as const, note: en.loadingMessages },
    { status: 'error' as const, note: en.couldNotLoadMessages },
  ])('does not read a $status list as having no conversations', ({ status, note }) => {
    const railState = createMessagesRailState()
    const groups = createSnapshotStore<KindView<GroupEntity>>({ ...kindView<GroupEntity>([]), status })
    render(
      <MessagesSidebarView
        t={t} self={SELF} activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL} dismissDrawer={vi.fn()} railState={railState}
        act={vi.fn<ActFn>()} onOpenChannel={vi.fn()} {...makeHooks(railState)} useGroups={bindSnapshotSelector(groups)}
      />,
    )
    expect(screen.queryByText(en.noConversationsYet)).toBeNull()
    expect(screen.getByRole('status').getAttribute('aria-label') ?? screen.getByRole('status').textContent).toBe(note)

    act(() => { groups.set(kindView<GroupEntity>([])) })
    expect(screen.getByText(en.noConversationsYet)).toBeTruthy()
  })
})
