// @vitest-environment jsdom
/** U06 in-place level-2 Messages sidebar rail, badge, single NewSheet overlay, and double-rail guard. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/kinds.ts'
import { createMessagesRailState } from '../src/messages/rail-state.ts'
import { MessagesBadge, MessagesNewSheetOverlay, MessagesSidebarView } from '../src/messages/MessagesSidebarView.tsx'
import { MessagesPage } from '../src/messages/MessagesPage.tsx'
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

function kindView<T extends { readonly id: string }>(items: readonly T[]): KindView<T> {
  return { status: 'ready', refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) }
}

const PEOPLE = [person(SELF, 'Mika', 'human'), person('atlas', 'Atlas', 'agent')]
const GROUPS = [
  group('g1', { name: 'Release squad', unread: 2 }),
  group('g2', { name: 'Ops', unread: 3 }),
  group('trashed', { name: 'Old', trashed: true, unread: 9 }),
]
const MESSAGES = [message('m1')]

function makeHooks(railState: ReturnType<typeof createMessagesRailState>) {
  const groupsStore = createSnapshotStore(kindView(GROUPS))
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
  it('highlights threads only when Messages is active, opens channels while keeping rail open, and sums non-trashed unread counts', () => {
    const railState = createMessagesRailState()
    const hooks = makeHooks(railState)
    const onOpenChannel = vi.fn()
    const dismissDrawer = vi.fn()
    const { rerender } = render(
      <>
        <MessagesBadge useGroups={hooks.useGroups} />
        <MessagesSidebarView
          t={t} self={SELF} activePanelId={HOME_PANEL} panelId={MESSAGES_PANEL}
          dismissDrawer={dismissDrawer} railState={railState} onOpenChannel={onOpenChannel}
          {...hooks}
        />
      </>,
    )

    expect(screen.getByText('5')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Release squad' }).getAttribute('aria-current')).toBe('false')
    expect(screen.getByRole('button', { name: 'Ops' }).getAttribute('aria-current')).toBe('false')
    expect(railState.getSnapshot().mountedSidebarViewCount).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'Ops' }))
    expect(onOpenChannel).toHaveBeenCalledWith('g2')
    expect(dismissDrawer).toHaveBeenCalledOnce()
    expect(screen.getByRole('complementary', { name: 'Conversations' })).toBeTruthy()

    railState.setSelectedChannelId('g2')
    rerender(
      <MessagesSidebarView
        t={t} self={SELF} activePanelId={MESSAGES_PANEL} panelId={MESSAGES_PANEL}
        dismissDrawer={dismissDrawer} railState={railState} onOpenChannel={onOpenChannel}
        {...hooks}
      />,
    )
    expect(screen.getByRole('button', { name: 'Ops' }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('button', { name: 'Release squad' }).getAttribute('aria-current')).toBe('false')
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
          railState={railState} onOpenChannel={onOpenChannel}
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

    // Unmounting MessagesSidebarView restores MessagesPage's internal rail immediately.
    rerender(
      <MessagesPage
        t={t} self={SELF} act={act} reload={() => {}}
        useGroups={hooks.useGroups} useMessages={hooks.useMessages} usePeople={hooks.usePeople}
        useRailState={hooks.useRailState} railState={railState}
      />,
    )
    expect(railState.getSnapshot().mountedSidebarViewCount).toBe(0)
    expect(screen.getAllByRole('complementary', { name: 'Conversations' })).toHaveLength(1)
  })
})
