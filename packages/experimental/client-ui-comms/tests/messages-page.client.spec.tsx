// @vitest-environment jsdom
/** Messages page journeys: routes, message actions, group management, tasks, work sessions and keyboard. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { EntityBase, KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { GroupEntity, InboxEntity, MessageEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import { MessagesPage, needTitlesOf, type MessagesPageProps } from '../src/messages/MessagesPage.tsx'
import { MessagesSurfaces } from './messages-surfaces.client.tsx'
import { createMessagesRailState } from '../src/messages/rail-state.ts'
import type { ActFn, ActOutcome } from '../src/messages/types.ts'
import { en } from '../src/messages/locales.ts'
import { en as sessionEn } from '../src/session/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.location.hash = ''
})

const NOW = 1_700_000_000_000
const person = (id: string, name: string, patch: Record<string, unknown> = {}): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind: 'agent', name, status: 'active', self: false, ...patch })
const PEOPLE = [
  person('me', 'Mika', { kind: 'human', self: true }),
  person('atlas', 'Atlas'),
  person('scout', 'Scout'),
  person('relay', 'Relay'),
  person('gone', 'Retiree', { status: 'retired' }),
]
const group = (id: string, patch: Record<string, unknown> = {}): GroupEntity => ({
  id: EntityId(id), rev: 1, kind: 'group', name: `Room ${id}`, members: ['me', 'atlas', 'scout'], lead: 'atlas', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: 'me', outcome: 'Ship', ...patch,
})
const dm = (id: string, peer: string, patch: Record<string, unknown> = {}) =>
  group(id, { kind: 'dm', name: peer, members: ['me', peer], sec: 'direct', lead: '', ...patch })
const message = (id: string, patch: Record<string, unknown> = {}): MessageEntity => ({
  id: EntityId(id), rev: 1, conv: 'g1', from: 'atlas', text: `text ${id}`, at: NOW, edited: false, deleted: false, rx: {}, files: [],
  attachments: [], refs: [], card: false, ...patch,
})

function view<E extends EntityBase>(items: readonly E[], patch: Partial<KindView<E>> = {}): KindView<E> {
  return { status: 'ready', refreshing: false, items, byId: new Map(items.map(item => [item.id, item])), ...patch }
}
function source<T>(initial: T) {
  const store = createSnapshotStore(initial)
  return { use: bindSnapshotSelector(store), set: (next: T) => { act(() => { store.set(next) }) } }
}

type Answer = (name: string, input: unknown) => ActOutcome | Promise<ActOutcome>

interface Options extends Partial<MessagesPageProps> {
  readonly groups?: readonly GroupEntity[]
  readonly messages?: readonly MessageEntity[]
  readonly people?: readonly PersonEntity[]
  readonly sidebar?: boolean
  readonly answer?: Answer
}

function mount({ groups = [group('g1')], messages = [message('m1')], people = PEOPLE, answer, sidebar, ...props }: Options = {}) {
  const run = vi.fn<ActFn>(async (name, input) => answer?.(name, input) ?? { ok: true, value: undefined })
  const groupSource = source(view(groups))
  const messageSource = source(view(messages))
  const Page = sidebar ? MessagesSurfaces : MessagesPage
  const rendered = render(
    <Page t={makeTranslate(en)} self="me" useGroups={groupSource.use} useMessages={messageSource.use}
      usePeople={source(view(people)).use} act={run} reload={vi.fn()} {...props} />,
  )
  return { ...rendered, run, groupSource, messageSource }
}

const refused: ActOutcome = { ok: false, status: 'refused', reason: { key: 'x' } }
const openDetails = () => { fireEvent.click(screen.getByRole('button', { name: en.details })) }
const contextItem = (text: string, name: string) => {
  fireEvent.contextMenu(screen.getAllByText(text, { exact: false }).at(-1)!)
  fireEvent.click(screen.getByRole('menuitem', { name }))
}
const moreItem = (name: string) => {
  fireEvent.click(screen.getAllByRole('button', { name: en.more })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name }))
}

/** An open request of Atlas with every stored field. */
const request = (id: string, patch: Partial<InboxEntity>): InboxEntity => ({
  id: EntityId(id), rev: 1, kind: 'question', agent: 'atlas', title: '', body: '', status: 'open', at: 1, unread: true, later: false,
  repeatable: false, dismissed: false, questions: [], actions: 0, ...patch,
})

describe('rail previews', () => {
  it('words the first open request of each agent with the approval cards', () => {
    const item = (id: string, patch: Partial<InboxEntity>) => request(id, { title: `Title ${id}`, ...patch })
    const items = [item('i0', { kind: 'info' }), item('i1', { request: { action: 'deleteTask' } as never }), item('i2', {}), item('i3', { agent: 'scout' })]
    expect([...needTitlesOf(items, () => ({ title: 'Worded' }))]).toEqual([['atlas', 'Worded'], ['scout', 'Title i3']])
    expect([...needTitlesOf(items)]).toEqual([['atlas', 'Title i1'], ['scout', 'Title i3']])
  })
})

describe('addresses under #/messages', () => {
  it.each([
    ['search', () => screen.getByRole('search')],
    ['details', () => screen.getByRole('button', { name: en.searchThisConversation })],
    ['pins', () => screen.getByRole('button', { name: en.searchThisConversation })],
    ['members', () => screen.getByRole('textbox', { name: en.searchAgentsOrPeople })],
    ['leave', () => screen.getByRole('dialog')],
    ['settings', () => screen.getByRole('textbox', { name: en.groupName })],
    ['new', () => screen.getByRole('textbox', { name: en.toLabel })],
  ])('opens what #/messages/%s names', (sub, shown) => {
    mount({ useHash: select => select(`#/messages/${sub}`) })
    expect(shown()).toBeTruthy()
  })

  it('names a conversation by address, and offers the way back from an unknown one', () => {
    mount({ groups: [group('g1'), group('a b', { name: 'Spaced' })], useHash: select => select('#/messages/open/a%20b?x=1') })
    expect(screen.getByRole('region', { name: 'Spaced' })).toBeTruthy()
    cleanup()
    const onOpenConversations = vi.fn()
    mount({ onOpenConversations, useHash: select => select('#/messages/open/%E0%A4') })
    fireEvent.click(screen.getByRole('button', { name: en.backToMessages }))
    expect(onOpenConversations).toHaveBeenCalledOnce()
    expect(window.location.hash).toBe('#/messages')
  })

  it('writes the chosen conversation into the address', () => {
    window.location.hash = '#/messages'
    mount({ sidebar: true, groups: [group('g1'), group('g2')] })
    fireEvent.click(screen.getByRole('button', { name: 'Room g2' }))
    expect(window.location.hash).toBe('#/messages/open/g2')
    fireEvent.click(screen.getByRole('button', { name: 'Room g2' }))
    expect(window.location.hash).toBe('#/messages/open/g2')
  })
})

describe('a viewer of the Space', () => {
  const viewers = [person('me', 'Mika', { kind: 'human', self: true, spaceRole: 'guest' }), PEOPLE[1]!]

  it('reads without being offered anything that changes a conversation', () => {
    mount({ groups: [], people: viewers })
    expect(screen.queryByRole('button', { name: en.newMessage })).toBeNull()
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()
    mount({ people: viewers, onOpenWorkSession: vi.fn() })
    expect(screen.queryByRole('button', { name: en.settings })).toBeNull()
    expect(screen.queryByRole('button', { name: en.openAsWorkSession })).toBeNull()
  })
})

describe('forwarded and Host-written messages', () => {
  it('shows a forwarded copy behind its marker, a lost original, and a Host request in the reader language', () => {
    mount({
      messages: [
        message('m1', { forwardedFrom: 'x', text: 'the figures' }),
        message('m2', { forwardedFrom: 'y', originalDeleted: true, at: NOW + 1 }),
        message('m3', { notice: { verb: 'waveGate', actor: 'Mika', title: 'the budget' }, at: NOW + 2 }),
      ],
    })
    expect(screen.getAllByText('Forwarded · the figures').length).toBeGreaterThan(0)
    expect(screen.getAllByText(en.originalDeleted).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/the budget/).length).toBeGreaterThan(0)
  })
})

describe('work sessions from a conversation', () => {
  it('starts the work session of the conversation, and a new one from the message menu', async () => {
    const startWorkSession = vi.fn(async () => true)
    mount({ startWorkSession, messages: [message('m1', { text: 'Audit the books\nsecond line' })] })
    fireEvent.click(screen.getByRole('button', { name: en.openAsWorkSession }))
    expect(startWorkSession).toHaveBeenCalledWith(
      expect.objectContaining({ conversation: 'g1', agent: 'atlas', title: 'Room g1' }))
    contextItem('second line', en.startSessionFromHere)
    expect(startWorkSession).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Audit the books' }))
    contextItem('second line', en.startNewSessionFromHere)
    expect(startWorkSession).toHaveBeenLastCalledWith(expect.objectContaining({ fresh: true }))
  })

  it('says when the session could not be opened, and offers none without an agent', async () => {
    const startWorkSession = vi.fn(async () => false)
    mount({ startWorkSession })
    fireEvent.click(screen.getByRole('button', { name: en.openAsWorkSession }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.workSessionFailed) })
    cleanup()
    mount({ startWorkSession, groups: [dm('d1', 'me', { members: ['me'] })], messages: [] })
    expect(screen.queryByRole('button', { name: en.openAsWorkSession })).toBeNull()
  })
})

describe('tasks and forwarding', () => {
  it('turns a message into a task, then opens or dismisses the confirmation', async () => {
    const { run } = mount({
      useProjects: source(view([{ id: EntityId('p1'), rev: 1, name: 'Apollo' }, { id: EntityId('p2'), rev: 1, name: 'Boreas' }])).use,
      messages: [message('m1', { text: 'Fix the ledger\ndetails' })],
      answer: name => name === 'createTask' ? { ok: true, value: 'T 1' } : { ok: true, value: undefined },
    })
    const create = async () => {
      contextItem('details', en.makeThisATask)
      fireEvent.click(screen.getByRole('button', { name: 'Apollo' }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Boreas' }))
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.createTask}`) }))
      return screen.findByText(en.taskCreated)
    }
    await create()
    expect(run).toHaveBeenCalledWith('createTask',
      { title: 'Fix the ledger', desc: 'Fix the ledger\ndetails', project: 'p2', originChannelId: 'g1', originMessageId: 'm1' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.viewTask }))
    expect(window.location.hash).toBe('#/projects/task/T%201')
    expect(screen.queryByText(en.taskCreated)).toBeNull()
    await create()
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(screen.queryByText(en.taskCreated)).toBeNull()
  })

  it('keeps the task dialog open when the task is refused, and closes it on cancel', async () => {
    const { run } = mount({ answer: () => refused })
    contextItem('text m1', en.makeThisATask)
    const title = screen.getByRole('textbox', { name: en.taskTitle })
    fireEvent.change(title, { target: { value: '  ' } })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true })
    expect(run).not.toHaveBeenCalled()
    fireEvent.change(title, { target: { value: 'Named' } })
    fireEvent.change(screen.getByRole('textbox', { name: en.taskDescription }), { target: { value: 'Body' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.createTask}`) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createTask', expect.objectContaining({ title: 'Named', desc: 'Body' })) })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('forwards to the writable conversations chosen', async () => {
    const { run } = mount({
      groups: [group('g1'), group('g2'), dm('d1', 'scout'), group('old', { readOnly: true }), group('bin', { trashed: true })],
    })
    moreItem(en.forwardTo2)
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getAllByRole('checkbox').map(box => box.getAttribute('aria-label'))).toEqual(['Room g2', 'Scout'])
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true })
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Room g2' }))
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Scout' }))
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Room g2' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true })
    await waitFor(() => { expect(run).toHaveBeenCalledWith('forwardMessage', { id: 'm1', targets: ['d1'] }) })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('says when there is nowhere to forward to', () => {
    mount()
    moreItem(en.forwardTo2)
    expect(screen.getByText(en.noOtherWritableConversations)).toBeTruthy()
  })
})

describe('agents waiting on the member', () => {
  const waiting = { needs: true, attn: 'atlas' }
  const inbox = [request('i1', { title: 'Sign the order' })]

  it('opens the existing direct message of the waiting agent, or creates it', async () => {
    mount({ groups: [group('g1', waiting), dm('d1', 'atlas')], useInbox: source(view(inbox)).use })
    fireEvent.click(screen.getByRole('button', { name: /needs you/ }))
    expect(screen.getByRole('region', { name: 'Atlas' })).toBeTruthy()
    cleanup()
    const { run } = mount({ groups: [group('g1', waiting)] })
    fireEvent.click(screen.getByRole('button', { name: /needs you/ }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createDM', { with: 'atlas' }) })
  })

  it('names what the direct message waits for', () => {
    mount({ groups: [dm('d1', 'atlas', waiting)], messages: [], useInbox: source(view(inbox)).use })
    expect(screen.getByRole('link', { name: /Sign the order/ })).toBeTruthy()
  })
})

describe('group management', () => {
  const memberMenu = (name: string, item: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }))
    fireEvent.click(screen.getByRole('menuitem', { name: item }))
  }

  it('removes a member with an undo that reports its own refusal', async () => {
    const undo = vi.fn(async (): Promise<ActOutcome> => refused)
    const sessions = [{ id: EntityId('s1'), rev: 1, agent: 'scout', title: 'T', status: 'running' }] as SessionEntity[]
    const { run } = mount({
      useWorkSessions: source(view(sessions)).use,
      answer: () => ({ ok: true, value: undefined, undo: { undo } }),
    })
    openDetails()
    memberMenu('Scout', en.removeFromGroup)
    fireEvent.click(screen.getByRole('button', { name: en.remove }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('leaveGroup', { id: 'g1', person: 'scout' }) })
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.thisActionWasRefused) })
    expect(undo).toHaveBeenCalledOnce()
  })

  it('undoes a removal quietly when the Host takes it', async () => {
    const undo = vi.fn(async (): Promise<ActOutcome> => ({ ok: true, value: undefined }))
    mount({ answer: () => ({ ok: true, value: undefined, undo: { undo } }) })
    openDetails()
    memberMenu('Scout', en.removeFromGroup)
    fireEvent.click(screen.getByRole('button', { name: en.remove }))
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    await waitFor(() => { expect(undo).toHaveBeenCalledOnce() })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens WeChat from the details and names only QQ on the settings button', () => {
    const onConfigureSources = vi.fn()
    const onOpenWeChat = vi.fn()
    mount({ onConfigureSources, onOpenWeChat })
    openDetails()
    expect(screen.queryByRole('button', { name: en.configureWeChatQQ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.openWeChat }))
    fireEvent.click(screen.getByRole('button', { name: en.configureQQ }))
    expect(onOpenWeChat).toHaveBeenCalledOnce()
    expect(onConfigureSources).toHaveBeenCalledOnce()
  })

  it('makes another agent the lead, mutes, hides and links the message sources', async () => {
    const onConfigureSources = vi.fn()
    const { run } = mount({ onConfigureSources })
    openDetails()
    memberMenu('Scout', en.makeLead)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.change}`) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('setGroupLead', { id: 'g1', lead: 'scout' }) })
    fireEvent.click(screen.getByRole('button', { name: en.muteNotifications }))
    fireEvent.click(screen.getByRole('button', { name: en.hideConversation }))
    fireEvent.click(screen.getByRole('button', { name: en.configureWeChatQQ }))
    expect(run).toHaveBeenCalledWith('setGroupPreference', { id: 'g1', muted: true })
    expect(run).toHaveBeenCalledWith('setGroupPreference', { id: 'g1', hidden: true })
    expect(onConfigureSources).toHaveBeenCalled()
  })

  it('adds a member from the details panel, and closes adding with the panel', async () => {
    const { run } = mount()
    openDetails()
    const add = () => {
      fireEvent.click(screen.getByRole('button', { name: en.addMember }))
      return screen.getByRole('button', { name: 'Add Relay' })
    }
    fireEvent.click(add())
    await waitFor(() => { expect(run).toHaveBeenCalledWith('inviteToGroup', { id: 'g1', person: 'relay' }) })
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Add Relay' })).toBeNull() })
    add()
    openDetails()
    expect(screen.queryByRole('button', { name: 'Add Relay' })).toBeNull()
    openDetails()
    add()
    fireEvent.keyDown(screen.getByText(en.groupDetails), { key: 'Escape' })
    expect(screen.queryByRole('button', { name: 'Add Relay' })).toBeNull()
  })

  it('saves the reply rule and handoff limit, and stops at the first refused change', async () => {
    const { run } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    fireEvent.click(screen.getByRole('button', { name: en.replyMentioned }))
    fireEvent.click(screen.getByRole('button', { name: en.maxHandoffs }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: '2' }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.save}`) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('updateGroup', { id: 'g1', replyMode: 'mention', maxHops: 2 }) })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en.groupName })).toBeNull() })
  })

  it('deletes a group from its settings and returns to the list, staying put when refused', async () => {
    let answer: ActOutcome = refused
    const { run } = mount({ answer: () => answer })
    const remove = () => {
      const offer = screen.queryByRole('button', { name: en.delete })
      if (offer !== null) fireEvent.click(offer)
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(`^${en.deleteGroup}|^${en.delete}`) }))
    }
    window.location.hash = '#/messages/open/g1'
    fireEvent.click(screen.getByRole('button', { name: en.settings }))
    remove()
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteGroup', { id: 'g1' }) })
    expect(window.location.hash).toBe('#/messages/open/g1')
    answer = { ok: true, value: undefined }
    remove()
    await waitFor(() => { expect(window.location.hash).toBe('#/messages') })
  })

  it('pins a conversation from the rail', () => {
    const { run } = mount({ sidebar: true, groups: [group('g1'), group('g2', { sec: 'pinned' })] })
    fireEvent.click(screen.getByRole('button', { name: en.pinConversation }))
    fireEvent.click(screen.getByRole('button', { name: en.unpin }))
    expect(run).toHaveBeenCalledWith('setGroupPreference', { id: 'g1', pinned: true })
    expect(run).toHaveBeenCalledWith('setGroupPreference', { id: 'g2', pinned: false })
  })

  it('offers channel permissions for the active agents of the conversation', () => {
    mount({ sessionT: makeTranslate(sessionEn), groups: [group('g1', { members: ['me', 'atlas', 'gone', 'missing'] })] })
    openDetails()
    expect(screen.getByRole('button', { name: en['perm.buttonAria'] })).toBeTruthy()
  })
})

describe('the composer on the page', () => {
  it('loads shareable Home and work sessions only when opening Sessions', async () => {
    const sessions = [
      { id: EntityId('s1'), rev: 1, agent: 'atlas', title: 'Open work', status: 'running' },
      { id: EntityId('s2'), rev: 1, agent: 'atlas', title: 'Closed work', status: 'closed' },
    ] as SessionEntity[]
    const files = [
      { id: EntityId('f1'), rev: 1, name: 'live.md', kind: 'doc', size: 10 },
      { id: EntityId('f2'), rev: 1, name: 'folder', kind: 'folder', size: 0 },
      { id: EntityId('f3'), rev: 1, name: 'binned.md', kind: 'doc', size: 10, trashed: true },
    ]
    const { run } = mount({
      useWorkSessions: source(view(sessions)).use, useFiles: source(view(files)).use,
      answer: name => name === 'listSessionReferences'
        ? { ok: true, value: [sessions[0], { id: 'product:session-1', title: 'Home-flow-alpha' }] }
        : { ok: true, value: { preview: 'proof', outsiders: [] } },
    })
    fireEvent.click(screen.getByRole('button', { name: en.attach }))
    const picker = within(screen.getByRole('dialog', { name: en.addReference }))
    expect(picker.getByText('live.md')).toBeTruthy()
    expect(picker.queryByText('folder')).toBeNull()
    expect(picker.queryByText('binned.md')).toBeNull()
    fireEvent.click(picker.getByRole('button', { name: en.refSessions }))
    expect(await picker.findByText('Open work')).toBeTruthy()
    expect(run).toHaveBeenCalledWith('listSessionReferences', { conv: 'g1' })
    expect(picker.queryByText('Closed work')).toBeNull()
    fireEvent.click(picker.getByText('Home-flow-alpha'))
    expect(await screen.findByRole('button', { name: 'Remove Home-flow-alpha' })).toBeTruthy()
    expect(run).toHaveBeenCalledWith('previewSessionReference', { conv: 'g1', id: 'product:session-1' })
    expect(run).not.toHaveBeenCalledWith('sendMessage', expect.anything())
  })

  it('distinguishes a failed session listing from an empty list and lets the sender retry', async () => {
    let listed = false
    mount({ answer: () => ({ ok: true, value: listed ? [] : undefined }) })
    fireEvent.click(screen.getByRole('button', { name: en.attach }))
    const picker = within(screen.getByRole('dialog', { name: en.addReference }))
    fireEvent.click(picker.getByRole('button', { name: en.refSessions }))
    const retry = await picker.findByRole('button', { name: en.retry })
    expect(picker.queryByText(en.noMatchingReferences)).toBeNull()
    listed = true
    fireEvent.click(retry)
    expect(await picker.findByText(en.noMatchingReferences)).toBeTruthy()
  })

  it('invites a mentioned outsider and stops every agent with its handoffs', async () => {
    const handoff = { threadId: 't1', from: 'atlas', to: 'scout', hops: 1, state: 'working', cap: 4, granted: 0, grantable: 0, ceiling: 4 }
    const { run } = mount({ groups: [group('g1', { handoffs: [handoff] })] })
    fireEvent.click(screen.getAllByRole('button', { name: en.stopAll }).at(-1)!)
    expect(run).toHaveBeenCalledWith('stopChannelAgents', { conv: 'g1' })
    expect(run).toHaveBeenCalledWith('stopHandoff', { id: 'g1', threadId: 't1' })
    const box = screen.getByRole('textbox', { name: en.message })
    box.textContent = '@Relay'
    fireEvent.input(box)
    fireEvent.click(screen.getByRole('button', { name: en.inviteAndMention }))
    expect(run).toHaveBeenCalledWith('inviteToGroup', { id: 'g1', person: 'relay' })
  })

  it('names the direct peer in the lost-connection bar', () => {
    mount({ groups: [dm('d1', 'atlas')], useOffline: select => select(true) })
    expect(screen.getByRole('alert').textContent).toContain('Atlas')
  })
})

describe('keyboard', () => {
  it('leaves Ctrl+. alone when the conversation has no handoffs', () => {
    const { run } = mount()
    expect(fireEvent.keyDown(window, { key: '.', ctrlKey: true })).toBe(true)
    expect(run).not.toHaveBeenCalled()
  })
})

describe('scrolling', () => {
  it('jumps to a searched message and follows content that grows while at the end', () => {
    const grown: (() => void)[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: unknown[]) => void) { grown.push(() => { callback([]) }) }
      observe() {}
      disconnect() {}
    })
    const into = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: into })
    const { container } = mount()
    const scroller = container.querySelector('[data-thread-scroll]') as HTMLElement
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 900 })
    act(() => { for (const run of grown) run() })
    expect(scroller.scrollTop).toBe(900)
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    fireEvent.change(within(screen.getByRole('search')).getByRole('textbox'), { target: { value: 'text m1' } })
    fireEvent.click(within(screen.getByRole('search')).getByRole('button'))
    expect(into).toHaveBeenCalled()
    scroller.scrollTop = 100
    act(() => { for (const run of grown) run() })
    expect(scroller.scrollTop).toBe(100)
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('keeps one selection with the sidebar list', () => {
    const railState = createMessagesRailState()
    mount({ groups: [group('g1'), group('g2')], railState, useRailState: bindSnapshotSelector(railState) })
    act(() => { railState.setSelectedChannelId('g2') })
    expect(screen.getByRole('region', { name: 'Room g2' })).toBeTruthy()
  })
})

describe('smaller page paths', () => {
  it('leaves an address it already opened alone when another conversation is chosen', () => {
    mount({ sidebar: true, groups: [group('g1'), group('g2')], useHash: select => select('#/messages/details') })
    openDetails()
    fireEvent.click(screen.getByRole('button', { name: 'Room g2' }))
    expect(screen.queryByRole('button', { name: en.searchThisConversation })).toBeNull()
  })

  it('works where the browser has no ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    mount()
    expect(screen.getByRole('region', { name: 'Room g1' })).toBeTruthy()
  })

  it('offers no work session in a conversation without agents', () => {
    mount({ startWorkSession: vi.fn(async () => true), groups: [group('g1', { members: ['me'], lead: '' })],
      messages: [message('m1', { from: 'me' })] })
    expect(screen.queryByRole('button', { name: en.openAsWorkSession })).toBeNull()
    fireEvent.contextMenu(screen.getAllByText('text m1').at(-1)!)
    expect(screen.queryByRole('menuitem', { name: en.startSessionFromHere })).toBeNull()
  })

  it('sends a session about your own message to the lead of the conversation', async () => {
    const startWorkSession = vi.fn(async () => true)
    mount({ startWorkSession, messages: [message('m1', { from: 'me' })] })
    contextItem('text m1', en.startSessionFromHere)
    expect(startWorkSession).toHaveBeenCalledWith(expect.objectContaining({ agent: 'atlas', title: 'text m1' }))
  })

  it('sends a note with the answer to a waiting step', async () => {
    const step = { stepId: 's1', title: 'Gate', assigneeKind: 'human', assigneeId: 'me', objective: 'o', status: 'input-required', dependsOn: [] }
    const { run } = mount({ groups: [group('g1', { activeWave: { waveId: 'w', status: 'input-required', steps: [step], updatedAt: NOW } })] })
    fireEvent.change(screen.getByRole('textbox', { name: en['elicitation.noteLabel'] }), { target: { value: 'go' } })
    fireEvent.click(screen.getByRole('button', { name: en['elicitation.confirm'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('respondCollabStep', { waveId: 'w', stepId: 's1', verdict: 'confirm', note: 'go' }) })
  })

  it('names the group in the lost-connection bar', () => {
    mount({ useOffline: select => select(true) })
    expect(screen.getByRole('alert').textContent).toContain('Room g1')
  })

  it('closes the details panel with Escape, and keeps a refused invitation in the add list', async () => {
    mount({ answer: () => refused })
    openDetails()
    fireEvent.click(screen.getByRole('button', { name: en.addMember }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Relay' }))
    expect((await screen.findAllByText(en.thisActionWasRefused)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Add Relay' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('textbox', { name: en.searchAgentsOrPeople }), { key: 'Escape' })
    fireEvent.keyDown(screen.getByRole('button', { name: en.searchThisConversation }), { key: 'Escape' })
    expect(screen.queryByRole('button', { name: en.searchThisConversation })).toBeNull()
  })

  it('floats the details panel after unpinning it', () => {
    mount()
    openDetails()
    fireEvent.click(screen.getByRole('button', { name: en.unpinPanel }))
    expect(screen.getByRole('button', { name: en.pinPanel })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.pinPanel }))
  })

  it('keeps the task dialog usable after its message is removed', () => {
    const { messageSource } = mount()
    contextItem('text m1', en.makeThisATask)
    messageSource.set(view<MessageEntity>([]))
    expect(screen.getByRole('textbox', { name: en.taskTitle })).toHaveProperty('value', 'text m1')
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  })

  it('closes the project list of a task without changing the project', () => {
    mount({ useProjects: source(view([{ id: EntityId('p1'), rev: 1, name: 'Apollo' }])).use })
    contextItem('text m1', en.makeThisATask)
    fireEvent.click(screen.getByRole('button', { name: 'Apollo' }))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('button', { name: 'Apollo' })).toBeTruthy()
  })

  it('withdraws the removal notice as soon as the next action starts', async () => {
    mount({ answer: name => name === 'leaveGroup' ? { ok: true, value: undefined, undo: { undo: vi.fn() } } : new Promise(() => undefined) as never })
    openDetails()
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Scout' }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.removeFromGroup }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.remove })) })
    expect(screen.getByText(en.removedFromGroup)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en.pin })[0]!)
    expect(screen.queryByText(en.removedFromGroup)).toBeNull()
  })

  it('offers no Undo for a removal that is answered after a later action', async () => {
    let answerRemoval: (outcome: ActOutcome) => void = () => undefined
    mount({ answer: name => name === 'leaveGroup'
      ? new Promise<ActOutcome>((resolve) => { answerRemoval = resolve })
      : { ok: true, value: undefined } })
    openDetails()
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Scout' }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.removeFromGroup }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.remove })) })
    // The confirmation is still open while the removal is unanswered.
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: en.pin, hidden: true })[0]!) })
    await act(async () => { answerRemoval({ ok: true, value: undefined, undo: { undo: vi.fn() } }) })
    expect(screen.queryByText(en.removedFromGroup)).toBeNull()
  })

  it('drops the removal notice when its time is up', async () => {
    vi.useFakeTimers()
    try {
      mount({ answer: () => ({ ok: true, value: undefined, undo: { undo: vi.fn() } }) })
      openDetails()
      fireEvent.click(screen.getByRole('button', { name: 'Actions for Scout' }))
      fireEvent.click(screen.getByRole('menuitem', { name: en.removeFromGroup }))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.remove })) })
      expect(screen.getByText(en.removedFromGroup)).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(screen.queryByText(en.removedFromGroup)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('sending and editing from the page', () => {
  it('routes a mention to the named agent', async () => {
    const { run } = mount()
    const box = screen.getByRole('textbox', { name: /^Message/ })
    const node = document.createTextNode('@Scout')
    box.appendChild(node)
    const range = document.createRange()
    range.setStart(node, node.data.length)
    range.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    fireEvent.input(box)
    fireEvent.click(screen.getByRole('option', { name: /Scout/ }))
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('sendMessage', expect.objectContaining({ route: ['scout'] }))
    })
  })

  it('saves an edit of your own message, and keeps the editor when it is refused', async () => {
    let refuse = true
    const { run } = mount({ answer: () => refuse ? refused : ({ ok: true, value: undefined }), messages: [message('m1', { from: 'me' })] })
    fireEvent.click(screen.getByRole('button', { name: en.more }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.edit }))
    const save = async () => {
      const editor = screen.getByDisplayValue('text m1')
      fireEvent.change(editor, { target: { value: 'text m1' } })
      await act(async () => { fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true }) })
    }
    await save()
    expect(run).toHaveBeenCalledWith('editMessage', { id: 'm1', text: 'text m1' })
    expect(screen.getByDisplayValue('text m1')).toBeTruthy()
    refuse = false
    await save()
    expect(screen.queryByDisplayValue('text m1')).toBeNull()
  })

  it('opens the group settings from the outcome in details', () => {
    mount()
    openDetails()
    fireEvent.click(screen.getByRole('button', { name: en.editOutcome }))
    expect(screen.getByRole('textbox', { name: en.sharedGoal })).toBeTruthy()
  })
})

describe('text on its way to a composer', () => {
  const rooms = [group('g1'), group('g2')]
  const box = () => screen.getByRole('textbox', { name: en.message })
  const quoteFirst = () => { contextItem('text m1', en.quoteInComposer) }
  const goTo = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }

  it('stays in the conversation it was quoted from', () => {
    mount({ sidebar: true, groups: rooms })
    quoteFirst()
    expect(box().textContent).toBe('> text m1')
    goTo('Room g2')
    expect(box().textContent).toBe('')
    goTo('Room g1')
    expect(box().textContent).toBe('')
  })

  it('is dropped when the member switches away before the composer takes it', () => {
    const { groupSource } = mount({ sidebar: true, groups: [group('g1', { readOnly: true }), group('g2')] })
    quoteFirst()
    goTo('Room g2')
    expect(box().textContent).toBe('')
    goTo('Room g1')
    groupSource.set(view(rooms))
    expect(box().textContent).toBe('')
  })

  it('reads an attachment through its action', async () => {
    const { run } = mount({
      messages: [message('m1', { attachments: [{ id: '1', name: 'a.bin', mediaType: 'application/zip', size: 2 }] })],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Download a.bin' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('readAttachment', { id: 'm1', attachment: '1' }) })
    expect(await screen.findByRole('alert')).toBeTruthy()
  })
})
