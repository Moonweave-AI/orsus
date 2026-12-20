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
  groups?: KindView<GroupEntity>
  messages?: readonly MessageEntity[]
  people?: KindView<PersonEntity>
  act?: ActFn
  reload?: () => void
  externalSources?: MessagesPageProps['externalSources']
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
    ...(patch.externalSources === undefined ? {} : { externalSources: patch.externalSources }),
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
    box.textContent = '  ship it  '
    fireEvent.input(box)
    fireEvent.click(screen.getByRole('button', { name: en.send }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('sendMessage', { conv: 'q4', text: 'ship it' }) })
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
    expect(box.textContent).toBe('hi')
  })

  it('creates a direct message from the New sheet', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.new }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: en.to2 }))
    fireEvent.click(screen.getByRole('option', { name: /Relay/ }))
    fireEvent.click(dialog.getByRole('button', { name: en.openDm }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('createDM', { with: 'relay' }) })
  })

  it('creates a group with a name, goal, and lead agent', async () => {
    const { act } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.new }))
    const sheet = within(screen.getByRole('dialog'))
    fireEvent.click(sheet.getByRole('button', { name: en.to2 }))
    fireEvent.click(screen.getByRole('option', { name: /Relay/ }))
    fireEvent.click(screen.getByRole('option', { name: /Scout/ }))
    fireEvent.click(sheet.getByRole('button', { name: en.to2 }))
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
    const dlg = within(screen.getByRole('dialog', { name: en.addMember }))
    fireEvent.click(dlg.getByRole('button', { name: en.addMember }))
    fireEvent.click(screen.getByRole('option', { name: /Relay/ }))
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
      private readonly cb: (entries: { contentRect: { width: number } }[]) => void
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) { this.cb = callback }
      observe(target: Element) { if (target.querySelector('[aria-label="Conversations"]') !== null) notify = this.cb }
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

  it('opens the narrow-viewport rail drawer and renders external WeChat / QQ sources', () => {
    const onConfigure = vi.fn()
    mount({ externalSources: { connected: true, onConfigure } })
    const rail = screen.getByLabelText(en.conversations)
    expect(rail.getAttribute('data-open')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.openConversations }))
    expect(rail.getAttribute('data-open')).toBe('true')
    expect(screen.getByText(en.externalSources)).toBeTruthy()
    expect(screen.getByText(en.externalConnected)).toBeTruthy()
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
              failures: [{ resident: 'atlas', name: 'Atlas', status: 'failed', reason: 'unavailable', detail: 'No model configured' }],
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
          handoffs: [{ threadId: 'th-1', from: SELF, to: 'atlas', hops: 1, state: 'open' }],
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
    render(<MessagesPage {...props} />)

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
      expect(screen.getByRole('alert').textContent).toContain('No model configured')
    })

    // Starting a new DM with one person uses createDM even though self prop started as "".
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.new}`) }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: en.to2 }))
    fireEvent.click(screen.getByRole('option', { name: /Scout/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.openDm }))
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
    window.addEventListener('dsh:open-swarm-wave', onSwarm)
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

      fireEvent.click(screen.getByRole('button', { name: en['wave.expandAria'] }))
      fireEvent.click(screen.getByRole('button', { name: en['wave.openSwarmLane'] }))
      expect(swarmEvents).toHaveLength(1)
      expect(swarmEvents[0]?.detail).toEqual({ waveId: 'w-9', groupId: 'q4' })
    } finally {
      window.removeEventListener('dsh:open-swarm-wave', onSwarm)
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
          },
        }),
      ]),
    })

    const bar = document.querySelector('[data-floor-bar]')
    expect(bar).toBeTruthy()
    expect(bar?.textContent).toContain('Speaking: Atlas (1/3)')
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
    const opener = screen.getByRole('button', { name: new RegExp(en.replies.replace('{length}', '1')) })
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

  it('syncs selected conversation with shared railState across remounts and avoids repeating Agent in DM headers', () => {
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

    const first = render(<MessagesPage {...props} />)
    expect(first.container.querySelector('[data-mid="m3"]')).toBeTruthy()
    expect(first.container.querySelector('[data-mid="m1"]')).toBeNull()
    expect(screen.getByRole('button', { name: /Atlas/ }).getAttribute('aria-current')).toBe('true')

    // Agent DM header shows the Agent badge once and uses Direct as its subtitle.
    const header = screen.getByRole('banner')
    expect(within(header).getAllByText(en.agent)).toHaveLength(1)
    expect(within(header).getByText(en.direct)).toBeTruthy()

    // Unmount and remount: shared railState keeps the active thread synchronized with the rail.
    first.unmount()
    const remounted = render(<MessagesPage {...props} />)
    expect(remounted.container.querySelector('[data-mid="m3"]')).toBeTruthy()
    expect(remounted.container.querySelector('[data-mid="m1"]')).toBeNull()
    expect(screen.getByRole('button', { name: /Atlas/ }).getAttribute('aria-current')).toBe('true')

    // Selecting another thread writes back through railState.
    fireEvent.click(screen.getByRole('button', { name: /Q4 close/ }))
    expect(railState.getSnapshot().selectedChannelId).toBe('q4')
    expect(remounted.container.querySelector('[data-mid="m1"]')).toBeTruthy()
  })
})
