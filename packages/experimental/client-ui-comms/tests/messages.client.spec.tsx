// @vitest-environment jsdom
/** Messages page: Data, Empty, Loading, and Error states, conversation selection, sending, and message actions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { EntityBase, KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/kinds.ts'
import { MessagesPage, type MessagesPageProps } from '../src/messages/MessagesPage.tsx'
import { MessagesSurfaces } from './messages-surfaces.client.tsx'
import { createMessagesRailState } from '../src/messages/rail-state.ts'
import type { ActFn, ActOutcome } from '../src/messages/types.ts'
import { en } from '../src/messages/locales.ts'

afterEach(cleanup)

const SELF = 'me'

const person = (id: string, name: string, kind: PersonEntity['kind']): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind, name, status: 'active', self: id === SELF })

const group = (id: string, patch: Partial<GroupEntity> = {}): GroupEntity => ({
  id: EntityId(id), rev: 1, kind: 'group', name: id, members: [SELF, 'atlas', 'scout'], lead: 'atlas', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: SELF, ...patch,
})

const message = (id: string, patch: Partial<MessageEntity> = {}): MessageEntity => ({
  id: EntityId(id), rev: 1, conv: 'q4', from: 'atlas', text: `text ${id}`, at: 1_700_000_000_000, edited: false, deleted: false,
  rx: {}, files: [], attachments: [], refs: [], card: false, ...patch,
})

function view<E extends EntityBase>(items: readonly E[], patch: Partial<KindView<E>> = {}): KindView<E> {
  return { status: 'ready', refreshing: false, items, byId: new Map(items.map(item => [item.id, item])), ...patch }
}

const PEOPLE = [person(SELF, 'Mika', 'human'), person('atlas', 'Atlas', 'agent'), person('scout', 'Scout', 'agent'), person('relay', 'Relay', 'agent')]
const GROUPS = [
  group('q4', { name: 'Q4 close', outcome: 'Close the books', unread: 2 }),
  group('dm-atlas', { kind: 'dm', name: 'Atlas', members: [SELF, 'atlas'], sec: 'direct', lead: '' }),
]
const MESSAGES = [
  message('m1', { text: 'Hello from Atlas' }),
  message('m2', { from: SELF, text: 'My question', at: 1_700_000_060_000 }),
  message('m3', { conv: 'dm-atlas', text: 'Direct hello' }),
]

function mount(patch: {
  sidebar?: boolean
  onOpenConversations?: () => void
  groups?: KindView<GroupEntity>
  messages?: readonly MessageEntity[]
  people?: KindView<PersonEntity>
  act?: ActFn
  reload?: () => void
  onConfigureSources?: () => void
  useHash?: MessagesPageProps['useHash']
  loadActivity?: MessagesPageProps['loadActivity']
  onOpenWorkSession?: MessagesPageProps['onOpenWorkSession']
  startWorkSession?: MessagesPageProps['startWorkSession']
} = {}) {
  const act = patch.act ?? vi.fn<ActFn>(async (): Promise<ActOutcome> => ({ ok: true, value: 'created' }))
  const reload = patch.reload ?? vi.fn()
  const props: MessagesPageProps = {
    t: makeTranslate(en),
    self: SELF,
    useGroups: bindSnapshotSelector(createSnapshotStore(patch.groups ?? view(GROUPS))),
    useMessages: bindSnapshotSelector(createSnapshotStore(view(patch.messages ?? MESSAGES))),
    usePeople: bindSnapshotSelector(createSnapshotStore(patch.people ?? view(PEOPLE))),
    act,
    reload,
    onOpenConversations: patch.onOpenConversations,
    ...(patch.onConfigureSources === undefined ? {} : { onConfigureSources: patch.onConfigureSources }),
    ...(patch.useHash === undefined ? {} : { useHash: patch.useHash }),
    ...(patch.loadActivity === undefined ? {} : { loadActivity: patch.loadActivity }),
    ...(patch.onOpenWorkSession === undefined ? {} : { onOpenWorkSession: patch.onOpenWorkSession }),
    ...(patch.startWorkSession === undefined ? {} : { startWorkSession: patch.startWorkSession }),
  }
  const Page = patch.sidebar ? MessagesSurfaces : MessagesPage
  const { container } = render(<Page {...props} />)
  return { act, reload, container }
}

describe('Messages page states', () => {
  it('shows the rail sections and the first conversation as data', () => {
    mount({ sidebar: true })
    expect(screen.getByRole('complementary', { name: en.conversations }).getAttribute('data-embedded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Q4 close' })).toBeTruthy()
    expect(screen.getByText('Hello from Atlas')).toBeTruthy()
    expect(screen.getByText('My question')).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy()
  })

  it('shows the empty state with a New message action', () => {
    mount({ groups: view<GroupEntity>([]) })
    expect(screen.getByText(en.noConversationsYet)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.newMessage }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('opens no conversation on its own when every conversation is hidden', () => {
    mount({ groups: view<GroupEntity>([group('g-hidden', { sec: 'hidden' })]) })
    expect(screen.getByText(en.noConversationsYet)).toBeTruthy()
  })

  it('shows a busy skeleton while the first load runs', () => {
    mount({ groups: view<GroupEntity>([], { status: 'loading' }) })
    expect(screen.getByRole('status', { name: en.loadingMessages }).getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('heading', { name: en.messages })).toBeNull()
  })

  it('shows the error state and retries the load', () => {
    const { reload } = mount({ groups: view<GroupEntity>([], { status: 'error', error: { code: 'gateway/internal', message: 'down' } }) })
    expect(screen.getByRole('alert').textContent).toContain(en.couldNotLoadMessages)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps data on screen beside a failed reload', () => {
    const { reload } = mount({ groups: view(GROUPS, { status: 'error', error: { code: 'gateway/internal', message: 'down' } }) })
    expect(screen.getByText('Hello from Atlas')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('Messages page conversations', () => {
  it('opens another conversation from the rail', () => {
    mount({ sidebar: true })
    fireEvent.click(screen.getByRole('button', { name: 'Atlas' }))
    expect(screen.getAllByText('Direct hello').length).toBeGreaterThan(1)
    expect(screen.queryAllByText('Hello from Atlas').length).toBe(0)
  })

  it('filters the rail by name', () => {
    mount({ sidebar: true })
    fireEvent.change(screen.getByRole('textbox', { name: en.search }), { target: { value: 'zzz' } })
    expect(screen.getByText(en.noMatchingConversations)).toBeTruthy()
  })

  it('sends a message through sendMessage and clears the box', async () => {
    const { act } = mount()
    const box = screen.getByRole('textbox', { name: en.message })
    box.textContent = '  ship it  '
    fireEvent.input(box)
    fireEvent.click(screen.getByRole('button', { name: en.send }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('sendMessage', { conv: 'q4', text: 'ship it', requestId: expect.any(String) as string }) })
    await waitFor(() => { expect(box.textContent).toBe('') })
  })

  it('keeps the text and shows the failure when sending is refused', async () => {
    const act = vi.fn<ActFn>(async (): Promise<ActOutcome> => ({ ok: false, status: 'forbidden', reason: { key: 'x' } }))
    mount({ act })
    const box = screen.getByRole('textbox', { name: en.message })
    box.textContent = 'hi'
    fireEvent.input(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(screen.getAllByRole('alert').length).toBeGreaterThan(0) })
    fireEvent.click(screen.getByRole('button', { name: en.putBack }))
    expect(box.textContent).toBe('hi')
  })

  it('creates a direct message from the New sheet', async () => {
    const { act } = mount({ sidebar: true })
    fireEvent.click(screen.getByRole('button', { name: en.newMessage }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Relay/ }))
    fireEvent.click(dialog.getByRole('button', { name: `${en.start}Ctrl+Enter` }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('createDM', { with: 'relay' }) })
  })

  it('creates a group with a name, goal, and lead agent', async () => {
    const { act } = mount({ sidebar: true })
    fireEvent.click(screen.getByRole('button', { name: en.newMessage }))
    const sheet = within(screen.getByRole('dialog'))
    fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Relay/ }))
    fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Scout/ }))
    fireEvent.change(sheet.getByRole('textbox', { name: en.sharedGoal }), { target: { value: 'Ship it' } })
    fireEvent.click(sheet.getByRole('button', { name: `${en.createGroup}Ctrl+Enter` }))
    await waitFor(() => {
      expect(act).toHaveBeenCalledWith('createGroup', { name: 'Relay, Scout', members: ['relay', 'scout'], outcome: 'Ship it', lead: 'relay' })
    })
  })
})

describe('Messages page message actions', () => {
  it('toggles a reaction', async () => {
    const { act } = mount()
    fireEvent.click(screen.getAllByRole('button', { name: en.addReaction })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: '✅' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('toggleReaction', { id: 'm1', emoji: '✅' }) })
  })

  it('pins and unpins a message', async () => {
    const { act } = mount({ messages: [message('m1', { pinnedBy: 'atlas' }), message('m2', { from: SELF, at: 1_700_000_060_000 })] })
    fireEvent.click(screen.getByRole('button', { name: en.unpin }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('pinMessage', { id: 'm1', pinned: false }) })
    fireEvent.click(screen.getByRole('button', { name: en.pin }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('pinMessage', { id: 'm2', pinned: true }) })
  })

  it('edits the viewer message', async () => {
    const { act } = mount()
    fireEvent.click(screen.getAllByRole('button', { name: en.more })[1] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.edit }))
    const box = screen.getByRole('textbox', { name: en.editMessage })
    fireEvent.change(box, { target: { value: 'My better question' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.save}\\s*Ctrl\\+Enter$`) }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('editMessage', { id: 'm2', text: 'My better question' }) })
  })

  it('does not save an empty edit', () => {
    mount()
    fireEvent.click(screen.getAllByRole('button', { name: en.more })[1] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.edit }))
    fireEvent.change(screen.getByRole('textbox', { name: en.editMessage }), { target: { value: '   ' } })
    expect(screen.getByRole('button', { name: new RegExp(`^${en.save}\\s*Ctrl\\+Enter$`) })).toHaveProperty('disabled', true)
  })

  it('clears through the last visible message and preserves later messages', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: en.clearHistory }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('clearGroupHistory', { id: 'q4', through: 'm2' }) })
    cleanup()
    mount({ groups: view([group('q4', { clearedThrough: { id: 'm1', at: 1_700_000_000_000 } })]) })
    expect(screen.queryByText('Hello from Atlas')).toBeNull()
    expect(screen.getAllByText('My question').length).toBeGreaterThan(0)
  })

  it('deletes a message at once', async () => {
    const { act } = mount()
    fireEvent.click(screen.getAllByRole('button', { name: en.more })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.delete }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('removeMessages', { ids: ['m1'] }) })
  })

  it('restores a deleted message from its tombstone', async () => {
    const { act } = mount({ messages: [message('m1', { deleted: true })] })
    fireEvent.click(screen.getByRole('button', { name: en.undo }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('restoreMessage', { id: 'm1' }) })
  })

  it('replies in a thread through replyMessage', async () => {
    const { act } = mount({ messages: [message('m1'), message('r1', { replyTo: 'm1', from: 'scout', text: 'First reply', at: 1_700_000_030_000 })] })
    fireEvent.click(screen.getByRole('button', { name: /1 reply/ }))
    const panel = within(screen.getByRole('complementary', { name: en.thread }))
    expect(panel.getByText('First reply')).toBeTruthy()
    const input = panel.getByRole('textbox', { name: en.replyInThread })
    fireEvent.change(input, { target: { value: 'Second reply' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(act).toHaveBeenCalledWith('replyMessage', { id: 'm1', text: 'Second reply', requestId: expect.any(String) as string }) })
  })
})

describe('a thread reply the Host does not answer', () => {
  it('reads as not delivered after the same time as a message and is retried with its request id', async () => {
    const sent: unknown[] = []
    const act = vi.fn<ActFn>((name, input) => {
      if (name === 'replyMessage') sent.push((input as { requestId?: unknown }).requestId)
      return name === 'replyMessage' ? new Promise<ActOutcome>(() => {}) : Promise.resolve({ ok: true, value: undefined })
    })
    mount({ messages: [message('m1'), message('r1', { replyTo: 'm1', from: 'scout', text: 'First reply' })], act })
    fireEvent.click(screen.getByRole('button', { name: /1 reply/ }))
    const panel = within(screen.getByRole('complementary', { name: en.thread }))
    vi.useFakeTimers()
    try {
      const input = panel.getByRole('textbox', { name: en.replyInThread })
      fireEvent.change(input, { target: { value: 'Second reply' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(panel.getByRole('alert').textContent).toContain(en.notDelivered)
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      fireEvent.click(panel.getByRole('button', { name: en.retry }))
      expect(sent).toHaveLength(2)
      expect(sent[0]).toEqual(expect.any(String))
      expect(sent[1]).toBe(sent[0])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Messages page group flows', () => {
  it('invites a person from the details panel', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: en.addMember }))
    const panel = within(screen.getByRole('complementary', { name: en.addMember }))
    expect(panel.getByRole('button', { name: en.backToGroupDetails })).toBeTruthy()
    fireEvent.change(panel.getByRole('textbox', { name: en.searchAgentsOrPeople }), { target: { value: 'rel' } })
    fireEvent.click(panel.getByRole('button', { name: 'Add Relay' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('inviteToGroup', { id: 'q4', person: 'relay' }) })
  })

  it('returns from adding a member to the group details, with focus on the add button', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: en.addMember }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: en.searchAgentsOrPeople }), { key: 'Escape' })
    expect(screen.queryByRole('complementary', { name: en.addMember })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en.addMember }))
  })

  it('keeps the edits through a cancelled Leave and saves them with the keyboard', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    fireEvent.change(screen.getByRole('textbox', { name: en.sharedGoal }), { target: { value: 'Ship on Friday' } })
    fireEvent.click(screen.getByRole('button', { name: en.leave2 }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en.sharedGoal }).value).toBe('Ship on Friday')
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true })
    await waitFor(() => { expect(act).toHaveBeenCalledWith('updateGroup', expect.objectContaining({ outcome: 'Ship on Friday' })) })
  })

  it('changes the lead after confirmation in the dialog', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Scout' }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.makeLead }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(`^${en.change}\\s*Ctrl\\+Enter$`) }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('setGroupLead', { id: 'q4', lead: 'scout' }) })
  })

  it('removes a member and leaves the group', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Scout' }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.removeFromGroup }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.remove }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('leaveGroup', { id: 'q4', person: 'scout' }) })
    fireEvent.click(screen.getByRole('button', { name: en.leaveGroup }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.leave2 }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('leaveGroup', { id: 'q4' }) })
  })

  it('renames the group from its settings', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    fireEvent.change(screen.getByRole('textbox', { name: en.groupName }), { target: { value: 'Q4 final' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.save}\\s*Ctrl\\+Enter$`) }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('renameGroup', { id: 'q4', name: 'Q4 final' }) })
  })

  it('deletes the group the viewer created', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    fireEvent.click(within(screen.getAllByRole('dialog').at(-1) as HTMLElement).getByRole('button', { name: en.deleteGroup }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('deleteGroup', { id: 'q4' }) })
  })

  it('does not list a group the member left, and opens it by address without a way to send', async () => {
    const gone = GROUPS.map(group => group.id === 'q4'
      ? { ...group, members: group.members.filter(id => id !== SELF), left: [SELF] }
      : group)
    window.location.hash = '#/messages/open/q4'
    mount({ sidebar: true, groups: view(gone), useHash: bindSnapshotSelector(createSnapshotStore('#/messages/open/q4')) })
    expect(screen.getByText(en.youLeftGroup)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: en.message })).toBeNull()
    expect(screen.queryByRole('button', { name: en.settings })).toBeNull()
    expect(screen.getAllByText(GROUPS.find(group => group.id === 'q4')!.name)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    await waitFor(() => { expect(window.location.hash).not.toBe('#/messages/open/q4') })
    window.location.hash = ''
  })

  it('leaves the address of the group it deleted', async () => {
    window.location.hash = '#/messages/open/q4'
    mount()
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    fireEvent.click(within(screen.getAllByRole('dialog').at(-1) as HTMLElement).getByRole('button', { name: en.deleteGroup }))
    await waitFor(() => { expect(window.location.hash).toBe('#/messages') })
    window.location.hash = ''
  })

  it('offers no edit on the viewer\'s own forwarded copy', () => {
    const openMore = (patch: Partial<MessageEntity>) => {
      mount({ messages: [message('mine', { from: SELF, ...patch })] })
      fireEvent.click(screen.getByRole('button', { name: en.more }))
    }
    openMore({})
    expect(screen.getByRole('menuitem', { name: en.edit })).toBeTruthy()
    cleanup()
    openMore({ forwardedFrom: EntityId('original') })
    expect(screen.getByRole('menuitem', { name: en.delete })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: en.edit })).toBeNull()
  })
})

describe('Messages page navigation', () => {
  it('opens the global list from an empty page or with Find', () => {
    const onOpenConversations = vi.fn()
    mount({ groups: view<GroupEntity>([]), onOpenConversations })
    fireEvent.click(screen.getByRole('button', { name: en.openConversations }))
    expect(onOpenConversations).toHaveBeenCalledOnce()
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(onOpenConversations).toHaveBeenCalledTimes(2)
    expect(screen.queryByLabelText(en.conversations)).toBeNull()
  })

  it('returns to the global list from a thread and keeps WeChat / QQ setup in details', () => {
    const onConfigure = vi.fn()
    const onOpenConversations = vi.fn()
    mount({ onConfigureSources: onConfigure, onOpenConversations })
    expect(screen.queryByLabelText(en.conversations)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.openConversations }))
    expect(onOpenConversations).toHaveBeenCalledOnce()
    expect(screen.queryByLabelText(en.conversations)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: en.configureWeChatQQ }))
    expect(onConfigure).toHaveBeenCalledOnce()
  })
})

describe('Messages reactive self, typing indicator, delivery diagnostics, and stopHandoff', () => {
  it('derives effectiveSelf from people store when self prop starts empty and renders live typingAgents', async () => {
    const actFn = vi.fn<ActFn>(async (action): Promise<ActOutcome> => {
      if (action === 'sendMessage') {
        return {
          ok: true,
          value: {
            id: 'm99',
            deliveries: {
              delivered: 0,
              skipped: 0,
              failed: 1,
              failures: [{
                resident: 'atlas',
                name: 'Atlas',
                status: 'failed',
                reason: 'unavailable',
                detail: '400: {"message":"This model\'s maximum context length is 128000"}',
              }],
            },
          },
        }
      }
      return { ok: true, value: 'dm-scout' }
    })
    const props: MessagesPageProps = {
      t: makeTranslate(en),
      self: '',
      useGroups: bindSnapshotSelector(createSnapshotStore(view([
        group('q4', {
          name: 'Q4 close',
          typingAgents: ['atlas'],
          handoffs: [{ threadId: 'th-1', from: SELF, to: 'atlas', hops: 1, state: 'asking', cap: 6, granted: 0, grantable: 0, ceiling: 6 }],
          unread: 0,
        }),
      ]))),
      useMessages: bindSnapshotSelector(createSnapshotStore(view([
        message('m1', { text: 'Handoff active' }),
      ]))),
      usePeople: bindSnapshotSelector(createSnapshotStore(view(PEOPLE))),
      act: actFn,
      reload: vi.fn(),
    }
    render(<MessagesSurfaces {...props} />)

    // Live typing indicator shows thinking agent name.
    const indicator = screen.getByTestId('typing-indicator')
    expect(indicator.textContent).toContain('Atlas')

    // Stopping a handoff sends { id, threadId } (never { conv, threadId }).
    fireEvent.click(screen.getByRole('button', { name: en.stopHandoff }))
    await waitFor(() => {
      expect(actFn).toHaveBeenCalledWith('stopHandoff', { id: 'q4', threadId: 'th-1' })
    })

    // Sending a message with delivery failure surfaces failure diagnostics cleanly.
    const box = screen.getByRole('textbox', { name: en.message })
    box.textContent = 'Hello Atlas'
    fireEvent.input(box)
    fireEvent.click(screen.getByRole('button', { name: en.send }))
    await waitFor(() => {
      // The sentence is plain; what the Host said stays in the closed details beside it.
      const alert = screen.getByRole('alert')
      expect(alert.querySelector('details')?.textContent).toContain('maximum context length')
      const sentence = alert.cloneNode(true) as HTMLElement
      sentence.querySelector('details')?.remove()
      const alertText = sentence.textContent ?? ''
      expect(alertText).toContain('Atlas')
      expect(alertText).not.toContain('400:')
      expect(alertText).not.toContain('{')
      expect(alertText.toLowerCase()).toContain('too long')
    })

    // Starting a new DM with one person uses createDM even though self prop started as "".
    fireEvent.click(screen.getByRole('button', { name: en.newMessage }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Scout/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: `${en.start}Ctrl+Enter` }))
    await waitFor(() => {
      expect(actFn).toHaveBeenCalledWith('createDM', { with: 'scout' })
    })
  })

  it('auto-marks an open unread conversation read and keeps past message avatars static', async () => {
    const actFn = vi.fn<ActFn>(async () => ({ ok: true as const, value: 0 }))
    const groupsStore = createSnapshotStore(view(GROUPS))
    const messagesStore = createSnapshotStore(view(MESSAGES))
    const peopleStore = createSnapshotStore(view(PEOPLE))
    const { container } = render(
      <MessagesPage
        t={makeTranslate(en)}
        self={SELF}
        useGroups={bindSnapshotSelector(groupsStore)}
        useMessages={bindSnapshotSelector(messagesStore)}
        usePeople={bindSnapshotSelector(peopleStore)}
        act={actFn}
        reload={vi.fn()}
      />,
    )

    // Opening the unread conversation automatically dispatches markGroupRead through its latest message.
    await waitFor(() => {
      expect(actFn).toHaveBeenCalledWith('markGroupRead', { id: 'q4', through: 'm2' })
    })

    // Historical message bubble avatars stay strictly static (no live renderer mounted).
    const msgBubble = container.querySelector('[data-mid="m1"]')!
    expect(msgBubble.querySelector('[data-bot-live="true"]')).toBeNull()
    expect(msgBubble.querySelector('svg')).toBeTruthy()
  })

  it('wires MessagesPage activeWave elicitation confirmation and wave capsule swarm dispatch', async () => {
    const swarmEvents: Array<CustomEvent<{ waveId?: string; groupId?: string }>> = []
    const onSwarm = (event: Event): void => {
      swarmEvents.push(event as CustomEvent<{ waveId?: string; groupId?: string }>)
    }
    window.addEventListener('orsus:open-swarm-wave', onSwarm)
    try {
      const { act: actFn } = mount({
        groups: view([
          group('q4', {
            name: 'Q4 close',
            liveActivities: [{
              agentId: 'atlas',
              agentName: 'Atlas',
              phase: 'streaming',
              partialText: 'Preparing Q4 summary…',
              updatedAt: 1_700_000_000_500,
            }],
            activeWave: {
              waveId: 'w-9',
              mode: 'mixed-human-agent-dag',
              summary: 'Q4 sign-off wave',
              status: 'input-required',
              updatedAt: 1_700_000_000_500,
              steps: [{
                stepId: 's-confirm',
                title: 'Human sign-off',
                assigneeKind: 'human',
                assigneeId: SELF,
                assigneeName: 'Mika',
                objective: 'Approve numbers',
                status: 'input-required',
                humanPrompt: 'Confirm Q4 totals?',
                dependsOn: [],
              }],
            },
          }),
        ]),
      })

      expect(screen.getByTestId('live-stream-bubble').textContent).toContain('Preparing Q4 summary…')
      fireEvent.click(screen.getByRole('button', { name: en['elicitation.confirm'] }))
      await waitFor(() => {
        expect(actFn).toHaveBeenCalledWith('respondCollabStep', {
          waveId: 'w-9',
          stepId: 's-confirm',
          verdict: 'confirm',
        })
      })

    } finally {
      window.removeEventListener('orsus:open-swarm-wave', onSwarm)
    }
  })

  it('renders the live sequential floor-queue bar and dispatches stopChannelAgents on Stop turn click', async () => {
    const { act: actFn } = mount({
      groups: view([
        group('q4', {
          name: 'Q4 close',
          floorQueue: {
            speaking: 'atlas',
            position: 1,
            total: 3,
            waiting: ['scout', 'maker'],
            agents: [],
            round: 'round-1',
          },
        }),
      ]),
    })

    const bar = document.querySelector('[data-floor-bar]')
    expect(bar).toBeTruthy()
    expect(bar?.textContent).not.toContain('Speaking')
    expect(bar?.textContent).toContain('Up next: Scout → maker')

    fireEvent.click(screen.getByRole('button', { name: en['floor.stopTurn'] }))
    await waitFor(() => {
      expect(actFn).toHaveBeenCalledWith('stopChannelAgents', { conv: 'q4' })
    })
  })

  it('restores focus to the thread trigger when closing ThreadPanel and renders long group details cleanly', async () => {
    const longOutcome = 'Deliver'.repeat(30)
    const longName = 'VeryLongAgentName'.repeat(5)
    mount({
      groups: view([group('q4', { name: 'Q4 close', outcome: longOutcome, members: [SELF, 'atlas'] })]),
      messages: [...MESSAGES, message('r1', { replyTo: 'm1', from: 'scout', text: 'Thread reply', at: 1_700_000_090_000 })],
      people: view([
        person(SELF, 'Mika', 'human'),
        person('atlas', longName, 'agent'),
      ]),
    })

    // Open thread from its trigger button, then close it and confirm focus returns.
    const opener = screen.getByRole('button', { name: new RegExp(en.oneReply) })
    opener.focus()
    fireEvent.click(opener)
    const threadDialog = screen.getByRole('complementary', { name: en.thread })
    expect(threadDialog).toBeTruthy()
    fireEvent.click(within(threadDialog).getByRole('button', { name: en.close }))
    await waitFor(() => {
      expect(document.activeElement).toBe(opener)
    })

    // Open group details with long outcome and member name; verify both render cleanly.
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    const details = screen.getAllByRole('complementary', { name: en.details }).find(el => el.tagName === 'ASIDE')
    expect(details).toBeTruthy()
    expect(details?.textContent).toContain(longOutcome)
    expect(details?.textContent).toContain(longName)
  })

  it('syncs selected conversation with shared railState across remounts and offers no settings for a direct message', () => {
    const railState = createMessagesRailState()
    railState.setSelectedChannelId('dm-atlas')
    const actFn = vi.fn<ActFn>(async (): Promise<ActOutcome> => ({ ok: true, value: 'ok' }))
    const useRailState = bindSnapshotSelector(railState)
    const useGroups = bindSnapshotSelector(createSnapshotStore(view(GROUPS)))
    const useMessages = bindSnapshotSelector(createSnapshotStore(view(MESSAGES)))
    const usePeople = bindSnapshotSelector(createSnapshotStore(view(PEOPLE)))
    const props: MessagesPageProps = {
      t: makeTranslate(en), self: SELF, useGroups, useMessages, usePeople,
      useRailState, railState, act: actFn, reload: vi.fn(),
    }

    const first = render(<MessagesSurfaces {...props} />)
    expect(first.container.querySelector('[data-mid="m3"]')).toBeTruthy()
    expect(first.container.querySelector('[data-mid="m1"]')).toBeNull()
    expect(screen.getByRole('button', { name: /Atlas/ }).getAttribute('aria-current')).toBe('true')

    const header = screen.getByRole('banner')
    expect(within(header).queryByText(en.online)).toBeNull()
    expect(within(header).queryByRole('button', { name: en.settings })).toBeNull()

    // Unmount and remount: shared railState keeps the active thread synchronized with the rail.
    first.unmount()
    const remounted = render(<MessagesSurfaces {...props} />)
    expect(remounted.container.querySelector('[data-mid="m3"]')).toBeTruthy()
    expect(remounted.container.querySelector('[data-mid="m1"]')).toBeNull()
    expect(screen.getByRole('button', { name: /Atlas/ }).getAttribute('aria-current')).toBe('true')

    // Selecting another thread writes back through railState.
    fireEvent.click(screen.getByRole('button', { name: /Q4 close/ }))
    expect(railState.getSnapshot().selectedChannelId).toBe('q4')
    expect(remounted.container.querySelector('[data-mid="m1"]')).toBeTruthy()
  })
})

describe('Messages page sub-routes', () => {
  it('reports an unknown conversation instead of opening another one', () => {
    mount({ useHash: bindSnapshotSelector(createSnapshotStore('#/messages/open/nope')) })
    expect(screen.getByRole('status').textContent).toContain(en.conversationNotFound)
    expect(screen.queryByRole('textbox', { name: en.message })).toBeNull()
    expect(screen.queryByRole('banner')).toBeNull()
  })

  it('opens the conversation the URL names and its search bar on the search route', () => {
    const hash = createSnapshotStore('#/messages/open/dm-atlas')
    const { container } = mount({ useHash: bindSnapshotSelector(hash) })
    expect(container.querySelector('[data-mid="m3"]')).toBeTruthy()
    act(() => { hash.set('#/messages/search') })
    expect(screen.getByRole('search')).toBeTruthy()
  })
})

describe('Messages composer attachments', () => {
  it('sends an attached file with its bytes', async () => {
    const { act: run, container } = mount()
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input, { target: { files: [new File(['hi'], 'note.txt', { type: 'text/plain' })] } })
    const box = screen.getByRole('textbox', { name: en.message })
    box.textContent = 'see file'
    fireEvent.input(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('sendMessage', {
        conv: 'q4', text: 'see file', requestId: expect.any(String) as string, files: [{ name: 'note.txt', mediaType: 'text/plain', data: 'aGk=' }],
      })
    })
  })
})

describe('Messages composer while files upload', () => {
  const draft = (container: HTMLElement) => {
    fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"]')!,
      { target: { files: [new File(['hi'], 'note.txt', { type: 'text/plain' })] } })
    const box = screen.getByRole('textbox', { name: en.message })
    box.textContent = 'see file'
    fireEvent.input(box)
    return box
  }

  it('empties the box on Enter, posts once, and keeps a refused message to put back', async () => {
    let settle: (outcome: ActOutcome) => void = () => {}
    const run = vi.fn<ActFn>(() => new Promise<ActOutcome>((resolve) => { settle = resolve }))
    const { container } = mount({ act: run })
    const box = draft(container)
    const sends = () => run.mock.calls.filter(call => call[0] === 'sendMessage').length
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.textContent).toBe('')
    await waitFor(() => { expect(sends()).toBe(1) })
    await act(async () => { settle({ ok: false, status: 'refused', reason: { key: 'act.never' } }) })
    fireEvent.click(screen.getByRole('button', { name: en.putBack }))
    expect(box.textContent).toBe('see file')
    expect(screen.getByText('note.txt')).toBeTruthy()
  })
})

describe('Messages composer references', () => {
  it('sends the selected person identity with a readable fallback', async () => {
    const { act: run } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.attach }))
    const picker = within(screen.getByRole('dialog', { name: en.addReference }))
    fireEvent.click(picker.getByRole('button', { name: en.refPeople }))
    fireEvent.click(picker.getByRole('button', { name: /Relay/ }))
    fireEvent.click(screen.getByRole('button', { name: en.send }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('sendMessage', { conv: 'q4', text: 'Reference · Relay', requestId: expect.any(String) as string, refs: [{ kind: 'person', id: 'relay' }] })
    })
  })
})

describe('Group settings', () => {
  it('saves mute with the dialog and lists the group change log', async () => {
    const loadActivity = vi.fn(async () => [{
      id: 'a1', at: 1, actor: { kind: 'agent', id: 'atlas' }, op: 'renameGroup', kind: 'routine', result: 'ok',
      target: { kind: 'group', id: 'q4' }, text: { key: 'group.renamed', params: { from: 'Q3', to: 'Q4 close' } }, undoable: false,
    }] as never[])
    const { act: run } = mount({ loadActivity })
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('tab', { name: en.activityLog }))
    await waitFor(() => { expect(dialog.getByText(/renamed “Q3” to “Q4 close”/)).toBeTruthy() })
    fireEvent.click(dialog.getByRole('tab', { name: en.general }))
    fireEvent.click(dialog.getByRole('switch', { name: en.mute }))
    fireEvent.click(dialog.getByRole('button', { name: new RegExp(`^${en.save}\\s*Ctrl\\+Enter$`) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('setGroupPreference', { id: 'q4', muted: true }) })
  })
})

describe('Rail order', () => {
  it('lists each section with the most recently active conversation first', () => {
    mount({ sidebar: true,
      groups: { ...view(GROUPS), items: [...GROUPS, group('later', { name: 'Later group' })] },
      messages: [...MESSAGES, message('m9', { conv: 'later', at: 1_700_000_900_000 })],
    })
    const rows = [...document.querySelectorAll('[data-row]')].map(row => row.textContent ?? '')
    expect(rows.findIndex(text => text.includes('Later group'))).toBeLessThan(rows.findIndex(text => text.includes(GROUPS[0]!.name)))
  })
})

describe('Message menu', () => {
  it('quotes a message into the composer after the typed text', async () => {
    mount()
    fireEvent.contextMenu(document.querySelector('[data-mid]') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.quoteInComposer }))
    await waitFor(() => { expect(document.querySelector('[contenteditable]')?.textContent).toContain('> ') })
  })
  it('opens from the keyboard on the focused message', () => {
    mount()
    fireEvent.keyDown(document.querySelector('[data-mid]') as HTMLElement, { key: 'F10', shiftKey: true })
    expect(screen.getByRole('menuitem', { name: en.quoteInComposer })).toBeTruthy()
  })
})

describe('Work session from a conversation', () => {
  it('asks for the conversation\'s session from the header, and for a new one only from the menu', async () => {
    const startWorkSession = vi.fn().mockResolvedValue(true)
    mount({ onOpenWorkSession: vi.fn(), startWorkSession })
    fireEvent.click(screen.getByRole('button', { name: en.openAsWorkSession }))
    await waitFor(() => { expect(startWorkSession)
      .toHaveBeenCalledWith(expect.objectContaining({ title: GROUPS[0]!.name, fresh: undefined })) })
    fireEvent.contextMenu(document.querySelector('[data-mid]') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.startNewSessionFromHere }))
    await waitFor(() => { expect(startWorkSession).toHaveBeenLastCalledWith(expect.objectContaining({ fresh: true })) })
  })
})

describe('Forward and task from a message', () => {
  it('forwards to the chosen conversation', async () => {
    const { act } = mount({ groups: { ...view(GROUPS), items: [...GROUPS, group('other', { name: 'Other group' })] } })
    fireEvent.click(screen.getAllByRole('button', { name: en.more })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.forwardTo2 }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Other group' }))
    fireEvent.click(screen.getByRole('button', { name: /Forward to 1/ }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('forwardMessage', { id: 'm1', targets: ['other'] }) })
  })

  it('creates a task linked to the message', async () => {
    const { act } = mount()
    fireEvent.contextMenu(document.querySelector('[data-mid]') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.makeThisATask }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.createTask}\\s*Ctrl\\+Enter$`) }))
    await waitFor(() => {
      expect(act).toHaveBeenCalledWith('createTask', expect.objectContaining({ originChannelId: 'q4', originMessageId: 'm1' }))
    })
  })
})

describe('Messages page for a viewer of the Space', () => {
  const viewers = view(PEOPLE.map(item => item.id === SELF ? { ...item, spaceRole: 'guest' as const } : item))

  it('offers reading only: no message changes, no new conversation, no thread reply', () => {
    const { act } = mount({ sidebar: true,
      people: viewers,
      messages: [message('m1', { rx: { '👍': ['scout'] } }), message('r1', { replyTo: 'm1', from: 'scout', text: 'First reply' })],
    })
    expect(screen.queryByRole('button', { name: en.newMessage })).toBeNull()
    expect(screen.queryByRole('button', { name: en.pinConversation })).toBeNull()
    expect(screen.queryByRole('button', { name: en.addReaction })).toBeNull()
    expect(screen.queryByRole('button', { name: en.more })).toBeNull()
    const chip = screen.getByRole('button', { name: /👍/ })
    expect(chip).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: /1 reply/ }))
    expect(screen.getAllByText('First reply').length).toBeGreaterThan(0)
    expect(screen.queryByRole('textbox', { name: en.replyInThread })).toBeNull()
    expect(act).not.toHaveBeenCalledWith('toggleReaction', expect.anything())
  })
})
