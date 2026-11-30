// @vitest-environment jsdom
/** Messages page: Data, Empty, Loading, and Error states, conversation selection, sending, and message actions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { EntityBase, KindView } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/kinds.ts'
import { MessagesPage, type MessagesPageProps } from '../src/messages/MessagesPage.tsx'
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
  rx: {}, files: [], card: false, ...patch,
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
  groups?: KindView<GroupEntity>
  messages?: readonly MessageEntity[]
  act?: ActFn
  reload?: () => void
} = {}) {
  const act = patch.act ?? vi.fn<ActFn>(async (): Promise<ActOutcome> => ({ ok: true, value: 'created' }))
  const reload = patch.reload ?? vi.fn()
  const props: MessagesPageProps = {
    t: makeTranslate(en),
    self: SELF,
    useGroups: bindSnapshotSelector(createSnapshotStore(patch.groups ?? view(GROUPS))),
    useMessages: bindSnapshotSelector(createSnapshotStore(view(patch.messages ?? MESSAGES))),
    usePeople: bindSnapshotSelector(createSnapshotStore(view(PEOPLE))),
    act,
    reload,
  }
  render(<MessagesPage {...props} />)
  return { act, reload }
}

describe('Messages page states', () => {
  it('shows the rail sections and the first conversation as data', () => {
    mount()
    expect(screen.getByRole('heading', { level: 1, name: en.messages })).toBeTruthy()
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
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Atlas' }))
    expect(screen.getAllByText('Direct hello').length).toBeGreaterThan(1)
    expect(screen.queryAllByText('Hello from Atlas').length).toBe(0)
  })

  it('filters the rail by name', () => {
    mount()
    fireEvent.change(screen.getByRole('textbox', { name: en.search }), { target: { value: 'zzz' } })
    expect(screen.getByText(en.noMatchingConversations)).toBeTruthy()
  })

  it('sends a message through sendMessage and clears the box', async () => {
    const { act } = mount()
    const box = screen.getByRole('textbox', { name: en.message })
    fireEvent.change(box, { target: { value: '  ship it  ' } })
    fireEvent.click(screen.getByRole('button', { name: en.send }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('sendMessage', { conv: 'q4', text: 'ship it' }) })
    await waitFor(() => { expect((box as HTMLTextAreaElement).value).toBe('') })
  })

  it('keeps the text and shows the failure when sending is refused', async () => {
    const act = vi.fn<ActFn>(async (): Promise<ActOutcome> => ({ ok: false, status: 'forbidden', reason: { key: 'x' } }))
    mount({ act })
    const box = screen.getByRole('textbox', { name: en.message })
    fireEvent.change(box, { target: { value: 'hi' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(screen.getAllByRole('alert').length).toBeGreaterThan(0) })
    expect((box as HTMLTextAreaElement).value).toBe('hi')
  })

  it('creates a direct message from the New sheet', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.new }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('option', { name: /Relay/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.openDm }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('createDM', { with: 'relay' }) })
  })

  it('creates a group with a name, goal, and lead agent', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.new }))
    const sheet = within(screen.getByRole('dialog'))
    fireEvent.click(sheet.getByRole('option', { name: /Relay/ }))
    fireEvent.click(sheet.getByRole('option', { name: /Scout/ }))
    fireEvent.change(sheet.getByRole('textbox', { name: en.sharedGoal }), { target: { value: 'Ship it' } })
    fireEvent.click(sheet.getByRole('button', { name: en.createGroup }))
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
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('editMessage', { id: 'm2', text: 'My better question' }) })
  })

  it('does not save an empty edit', () => {
    mount()
    fireEvent.click(screen.getAllByRole('button', { name: en.more })[1] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.edit }))
    fireEvent.change(screen.getByRole('textbox', { name: en.editMessage }), { target: { value: '   ' } })
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
  })

  it('deletes a message after confirmation', async () => {
    const { act } = mount()
    fireEvent.click(screen.getAllByRole('button', { name: en.more })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: en.delete }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('deleteMessage', { id: 'm1' }) })
  })

  it('restores a deleted message from its tombstone', async () => {
    const { act } = mount({ messages: [message('m1', { deleted: true })] })
    fireEvent.click(screen.getByRole('button', { name: en.undo }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('restoreMessage', { id: 'm1' }) })
  })

  it('replies in a thread through replyMessage', async () => {
    const { act } = mount({ messages: [message('m1'), message('r1', { replyTo: 'm1', from: 'scout', text: 'First reply', at: 1_700_000_030_000 })] })
    fireEvent.click(screen.getByRole('button', { name: /1 replies/ }))
    const panel = within(screen.getByRole('complementary', { name: en.thread }))
    expect(panel.getByText('First reply')).toBeTruthy()
    const input = panel.getByRole('textbox', { name: en.replyInThread })
    fireEvent.change(input, { target: { value: 'Second reply' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(act).toHaveBeenCalledWith('replyMessage', { id: 'm1', text: 'Second reply' }) })
  })
})

describe('Messages page group flows', () => {
  it('invites a person from the details panel', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: en.addMember }))
    fireEvent.click(within(screen.getByRole('dialog', { name: en.addMember })).getByRole('button', { name: /Relay/ }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('inviteToGroup', { id: 'q4', person: 'relay' }) })
  })

  it('changes the lead after confirmation in the dialog', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.details }))
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Scout' }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.makeLead }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.change }))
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
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('renameGroup', { id: 'q4', name: 'Q4 final' }) })
  })

  it('deletes the group the viewer created', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    fireEvent.click(within(screen.getAllByRole('dialog').at(-1) as HTMLElement).getByRole('button', { name: en.deleteGroup }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('deleteGroup', { id: 'q4' }) })
  })
})

describe('Messages page width', () => {
  it('collapses the rail below 900px of page width and hides its toggle', () => {
    let notify: ((entries: { contentRect: { width: number } }[]) => void) | undefined
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: typeof notify) { notify = callback }
      observe() {}
      disconnect() { disconnect() }
    })
    try {
      mount()
      expect(screen.getByRole('button', { name: en.collapseConversations })).toBeTruthy()
      act(() => { notify?.([{ contentRect: { width: 800 } }]) })
      expect(screen.queryByRole('button', { name: en.collapseConversations })).toBeNull()
      expect(screen.queryByRole('button', { name: en.expandConversations })).toBeNull()
      act(() => { notify?.([]) })
      act(() => { notify?.([{ contentRect: { width: 1000 } }]) })
      expect(screen.getByRole('button', { name: en.collapseConversations })).toBeTruthy()
      cleanup()
      expect(disconnect).toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })
})
