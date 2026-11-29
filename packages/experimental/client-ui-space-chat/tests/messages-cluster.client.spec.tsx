// @vitest-environment jsdom
/** Messages as an agent cluster: rail sections, pin and hide, search, New command, details, handoffs, and typing states. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { ReactNode } from 'react'
import type { AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'
import { SpaceChat, type ChatWorkReference, type SpaceChatProps } from '../src/chat/SpaceChat.tsx'
import type { SpaceChatPort } from '../src/chat/port.ts'
import { NativeAgentStates } from '../src/chat/NativeRun.tsx'
import { en } from '../src/chat/locales.ts'
import { formatRowTime } from '../src/chat/model.ts'
import type { ChatHandoffView } from '../src/chat/types.ts'
import {
  ANALYST, BUILDER, GENERATED_AT, ME, channel, internal, list, message, ok, port, rejected, timeline,
} from './support.client.ts'

afterEach(cleanup)

type Port = ReturnType<typeof port>

const THIRD = { kind: 'agent' as const, id: 'res-third', name: 'Third' }
const group = (patch: Parameters<typeof channel>[0] = {}) => channel({
  id: 'chan-g', name: 'Release', kind: 'group', scopeKind: 'group', projection: false, members: [ME, ANALYST, BUILDER],
  group: { outcome: 'Ship the release', leadId: ANALYST.id, replyMode: 'lead', maxHops: 8, createdById: 'principal-me' }, ...patch,
})
const dm = (patch: Parameters<typeof channel>[0] = {}) => channel({
  id: 'chan-dm', name: 'Builder', kind: 'dm', scopeKind: 'dm', projection: false, members: [ME, BUILDER], ...patch,
})
const rowOf = (name: string) => ({ name: en['channel.open'].replace('{name}', name) })

async function open(scripted: Port, extra: Partial<SpaceChatProps> = {}) {
  const rendered = render(<SpaceChat port={scripted} t={makeTranslate(en)} {...extra} />)
  await screen.findByRole('heading', { level: 1 })
  return rendered
}

type StatesOwner = { readonly render: (states: Readonly<Record<string, AgentAvatarState>>) => ReactNode }

function hasRender(value: object): value is StatesOwner {
  return 'render' in value && typeof value.render === 'function'
}

/** A slot renderer that answers the states slot with fixed agent states and every other slot with nothing. */
const withStates = (states: Readonly<Record<string, AgentAvatarState>>): NonNullable<SpaceChatProps['renderSlot']> => {
  const slots: NonNullable<SpaceChatProps['renderSlot']> = (slot, owner, options) => {
    if (slot !== 'spaceChat.states') return null
    return hasRender(owner) ? owner.render(states) : options?.fallback ?? null
  }
  return slots
}

describe('rail sections', () => {
  const channels = () => [
    channel({ lastAt: GENERATED_AT - 1000, lastPreview: 'Last channel note' }),
    group({ needsYou: true, lastAt: GENERATED_AT - 2000, unreadCount: 2 }),
    dm({ pinned: true, lastAt: GENERATED_AT - 3 * 86_400_000 }),
    dm({ id: 'chan-old', name: 'Hidden one', hidden: true }),
    group({ id: 'chan-g2', name: 'Plain group' }),
  ]

  it('orders Needs you, Pinned, Groups, Channels, and Direct, with hidden conversations behind a toggle', async () => {
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: channels(), contacts: [{ member: THIRD }] }))) }))
    const names = (section: string) => within(screen.getByRole('region', { name: section }))
      .getAllByRole('button').map(button => button.getAttribute('aria-label')).filter(label => label?.startsWith('Open') === true || label?.startsWith('Message') === true)
    expect(names(en['section.needs'])).toEqual([rowOf('Release').name])
    expect(names(en['section.pinned'])).toEqual([rowOf('Builder').name])
    expect(names(en['section.groups'])).toEqual([rowOf('Plain group').name])
    expect(names(en['section.channels'])).toEqual([rowOf('Product engineering').name])
    expect(names(en['section.direct'])).toEqual([en['contact.open'].replace('{name}', 'Third')])
    expect(screen.getByText('Last channel note')).toBeTruthy()
    expect(screen.queryByRole('button', rowOf('Hidden one'))).toBeNull()
    const toggle = screen.getByRole('button', { name: en['section.hidden'].replace('{count}', '1') })
    fireEvent.click(toggle)
    expect(screen.getByRole('button', rowOf('Hidden one'))).toBeTruthy()
    fireEvent.click(toggle)
    expect(screen.queryByRole('button', rowOf('Hidden one'))).toBeNull()
  })

  it('shows a time for today and a date for earlier days in the app locale', () => {
    const now = new Date(2026, 10, 22, 15).getTime()
    expect(formatRowTime(now - 3600_000, now, 'en')).toMatch(/\d{1,2}:\d{2}/)
    expect(formatRowTime(now - 3 * 86_400_000, now, 'en')).toMatch(/Nov/)
  })

  it('pins and hides through the row menu, and restores the row when the Host refuses', async () => {
    const answers = [() => Promise.resolve(ok({ pinned: true, hidden: false, muted: false })), () => Promise.resolve(rejected('channel-not-found')),
      () => Promise.reject(new Error('offline')), () => Promise.resolve(ok({ pinned: false, hidden: true, muted: false }))]
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ channels: [channel(), dm()] }))),
      setPreference: () => answers.shift()?.() ?? Promise.resolve(internal()),
    })
    await open(scripted)
    const act = async (label: string, item: string) => {
      fireEvent.click(screen.getByRole('button', { name: en['row.actions'].replace('{name}', label) }))
      fireEvent.click(await screen.findByRole('menuitem', { name: item }))
    }
    fireEvent.click(screen.getByRole('button', { name: en['row.actions'].replace('{name}', 'Builder') }))
    fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    await act('Builder', en['row.pin'].replace('{name}', 'Builder'))
    expect(scripted.setPreference).toHaveBeenLastCalledWith({ channelId: 'chan-dm', pinned: true }, undefined)
    expect(within(screen.getByRole('region', { name: en['section.pinned'] })).getByRole('button', rowOf('Builder'))).toBeTruthy()
    await act('Builder', en['row.unpin'].replace('{name}', 'Builder'))
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.channel-not-found'])
    expect(within(screen.getByRole('region', { name: en['section.pinned'] })).getByRole('button', rowOf('Builder'))).toBeTruthy()
    await act('Builder', en['row.unpin'].replace('{name}', 'Builder'))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
    await act('Builder', en['row.hide'].replace('{name}', 'Builder'))
    await waitFor(() => { expect(screen.queryByRole('button', rowOf('Builder'))).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: en['section.hidden'].replace('{count}', '1') }))
    await act('Builder', en['row.unhide'].replace('{name}', 'Builder'))
    expect(scripted.setPreference).toHaveBeenCalledTimes(5)
  })
})

describe('search inside Messages', () => {
  const hit = (patch: object = {}) => ({
    channelId: 'chan-dm', channelName: 'Builder', messageId: 'm1', author: BUILDER, snippet: 'the release plan',
    createdAt: GENERATED_AT, ...patch,
  })
  const openSearch = async (scripted: Port) => {
    const { container } = await open(scripted)
    fireEvent.keyDown(container.querySelector('article') as HTMLElement, { key: 'k', metaKey: true })
    return screen.getByRole('dialog', { name: en['search.title'] })
  }
  const lists = () => ({ listChannels: () => Promise.resolve(ok(list({ channels: [channel(), dm()] }))) })

  it('opens with the command-K shortcut, matches conversation names at once, and opens a result', async () => {
    const scripted = port({ ...lists(), searchMessages: () => Promise.resolve(ok({ items: [hit()], hasMore: true })) })
    const dialog = await openSearch(scripted)
    expect(within(dialog).getByText(en['search.hint'])).toBeTruthy()
    const input = within(dialog).getByRole('textbox', { name: en['search.placeholder'] })
    fireEvent.change(input, { target: { value: 'bu' } })
    expect(within(dialog).getByRole('button', { name: en['search.open'].replace('{name}', 'Builder') })).toBeTruthy()
    await waitFor(() => { expect(scripted.searchMessages).toHaveBeenCalledWith({ query: 'bu' }, expect.any(AbortSignal)) })
    expect(await within(dialog).findByText('the release plan')).toBeTruthy()
    expect(within(dialog).getByText(en['search.more'])).toBeTruthy()
    fireEvent.click(within(dialog).getByText('the release plan'))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['search.title'] })).toBeNull() })
    expect(screen.getByRole('button', rowOf('Builder')).getAttribute('aria-current')).toBe('true')
  })

  it('says when nothing matches and why a search failed, and ignores a plain k', async () => {
    const answers = [() => Promise.resolve(ok({ items: [], hasMore: false })), () => Promise.resolve(rejected('channel-not-found')),
      () => Promise.reject(new Error('offline'))]
    const scripted = port({ ...lists(), searchMessages: () => answers.shift()?.() ?? Promise.resolve(internal()) })
    const { container } = await open(scripted)
    const page = container.querySelector('article') as HTMLElement
    fireEvent.keyDown(page, { key: 'k' })
    fireEvent.keyDown(page, { key: 'k', metaKey: true, shiftKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['list.search'] }))
    const dialog = screen.getByRole('dialog', { name: en['search.title'] })
    const input = within(dialog).getByRole('textbox')
    fireEvent.change(input, { target: { value: 'zz' } })
    expect(await within(dialog).findByText(en['search.none'])).toBeTruthy()
    fireEvent.change(input, { target: { value: 'zzz' } })
    expect((await within(dialog).findByRole('alert')).textContent).toBe(en['reject.channel-not-found'])
    fireEvent.change(input, { target: { value: 'zzzz' } })
    await waitFor(() => { expect(within(dialog).getByRole('alert').textContent).toBe(en['error.generic']) })
    fireEvent.change(input, { target: { value: 'z' } })
    expect(within(dialog).queryByRole('alert')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: en['action.cancel'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens a conversation found by name', async () => {
    const dialog = await openSearch(port(lists()))
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'build' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en['search.open'].replace('{name}', 'Builder') }))
    expect(screen.getByRole('button', rowOf('Builder')).getAttribute('aria-current')).toBe('true')
  })
})

describe('New message command', () => {
  it('opens the sheet when the command arrives before or after the page, and ignores a stale event', async () => {
    const events = new EventTarget()
    const newMessage = { pending: true, events }
    await open(port(), { newMessage })
    expect(screen.getByRole('dialog', { name: en['new.title'] })).toBeTruthy()
    expect(newMessage.pending).toBe(false)
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en['action.cancel'] }).at(-1)!)
    expect(screen.queryByRole('dialog')).toBeNull()
    events.dispatchEvent(new Event('new'))
    expect(screen.queryByRole('dialog')).toBeNull()
    newMessage.pending = true
    events.dispatchEvent(new Event('new'))
    await waitFor(() => { expect(screen.getByRole('dialog', { name: en['new.title'] })).toBeTruthy() })
  })

  it('picks the first match with Enter and removes the last recipient with Backspace', async () => {
    const scripted = port({ listChannels: () => Promise.resolve(ok(list({ candidates: [ANALYST, BUILDER] }))) })
    await open(scripted, { newMessage: { pending: true, events: new EventTarget() } })
    const sheet = screen.getByRole('dialog', { name: en['new.title'] })
    const to = within(sheet).getByLabelText(en['new.to'], { selector: 'input' })
    fireEvent.keyDown(to, { key: 'Enter' })
    expect(within(sheet).queryByRole('button', { name: en['new.remove'].replace('{name}', 'Analyst') })).toBeNull()
    fireEvent.change(to, { target: { value: 'ana' } })
    fireEvent.keyDown(to, { key: 'Enter' })
    expect(within(sheet).getByRole('button', { name: en['new.remove'].replace('{name}', 'Analyst') })).toBeTruthy()
    fireEvent.keyDown(to, { key: 'Backspace' })
    expect(within(sheet).queryByRole('button', { name: en['new.remove'].replace('{name}', 'Analyst') })).toBeNull()
  })

  it('offers the sheet from the empty state', async () => {
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: [] }))) }))
    fireEvent.click(screen.getAllByRole('button', { name: en['list.new'] }).at(-1)!)
    expect(screen.getByRole('dialog', { name: en['new.title'] })).toBeTruthy()
  })
})

describe('group conversation', () => {
  const handoffs: ChatHandoffView[] = [
    { threadId: 't-ask', from: ANALYST, to: BUILDER, state: 'asking', hops: 1 },
    { threadId: 't-done', from: BUILDER, to: ANALYST, state: 'done', hops: 2 },
    { threadId: 't-you', from: ANALYST, to: THIRD, state: 'needs-you', hops: 2 },
  ]
  const grouped = (extra: Partial<SpaceChatPort> = {}) => port({
    listChannels: () => Promise.resolve(ok(list({ channels: [group()], candidates: [ME, ANALYST, BUILDER, THIRD] }))),
    getTimeline: () => Promise.resolve(ok(timeline({ channel: group(), handoffs, messages: [
      message({ id: 'g1', content: 'Plan', runs: [{ sessionId: 's-1', resident: ANALYST, canApprove: false }] }),
    ] }))),
    ...extra,
  })

  it('shows one pill per exchange, stops an open one, and reports a refusal', async () => {
    const answers = [() => Promise.resolve(ok({ threadId: 't-ask', threadState: 'frozen' as const })), () => Promise.resolve(rejected('thread-closed')),
      () => Promise.reject(new Error('offline'))]
    const scripted = grouped({ stopHandoff: () => answers.shift()?.() ?? Promise.resolve(internal()) })
    await open(scripted)
    const strip = await screen.findByRole('status', { name: en['handoff.region'] })
    expect(within(strip).getAllByRole('listitem')).toHaveLength(3)
    expect(within(strip).getByText(en['handoff.needs-you'].replace('{from}', 'Analyst').replace('{to}', 'Third'))).toBeTruthy()
    expect(within(strip).getAllByRole('button')).toHaveLength(2)
    const stop = within(strip).getByRole('button', { name: en['handoff.stop'].replace('{from}', 'Analyst').replace('{to}', 'Builder') })
    fireEvent.click(stop)
    await waitFor(() => { expect(scripted.stopHandoff).toHaveBeenCalledWith({ channelId: 'chan-g', threadId: 't-ask' }, undefined) })
    fireEvent.click(stop)
    expect(await screen.findByText(en['reject.thread-closed'])).toBeTruthy()
    fireEvent.click(stop)
    expect(await screen.findByText(en['error.generic'])).toBeTruthy()
  })

  it('shows typing pills and stops one agent or all of them', async () => {
    const answers = [() => Promise.resolve(ok({ stopped: [ANALYST] })), () => Promise.resolve(ok({ stopped: [] })),
      () => Promise.resolve(rejected('channel-not-found')), () => Promise.reject(new Error('offline'))]
    const scripted = grouped({ stopAgents: () => answers.shift()?.() ?? Promise.resolve(internal()) })
    await open(scripted, { renderSlot: withStates({ [ANALYST.id]: 'thinking', [BUILDER.id]: 'working', [THIRD.id]: 'idle' }) })
    await screen.findByText('Plan')
    const typing = (await screen.findAllByRole('status')).find(node => node.textContent?.includes('Analyst is thinking')) as HTMLElement
    expect(within(typing).getByText('Builder is working')).toBeTruthy()
    fireEvent.click(within(typing).getByRole('button', { name: en['details.stopAgent'].replace('{name}', 'Analyst') }))
    expect(scripted.stopAgents).toHaveBeenLastCalledWith({ channelId: 'chan-g', residentId: ANALYST.id }, undefined)
    expect(await screen.findByText(en['stop.done'].replace('{count}', '1'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['stop.all'] }))
    expect(scripted.stopAgents).toHaveBeenLastCalledWith({ channelId: 'chan-g' }, undefined)
    expect(await screen.findByText(en['stop.none'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['stop.all'] }))
    expect(await screen.findByText(en['reject.channel-not-found'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['stop.all'] }))
    expect(await screen.findByText(en['error.generic'])).toBeTruthy()
  })

  it('edits the outcome and lead, adds and removes members, and opens a linked session', async () => {
    const withThird = group({ members: [ME, ANALYST, BUILDER, THIRD] })
    const updates = [() => Promise.resolve(ok(group({ group: { outcome: 'Ship it', leadId: ANALYST.id, replyMode: 'lead', maxHops: 8, createdById: 'principal-me' } }))),
      () => Promise.resolve(ok(group({ group: { outcome: 'Ship it', leadId: BUILDER.id, replyMode: 'lead', maxHops: 8, createdById: 'principal-me' } })))]
    const adds = [() => Promise.resolve(rejected('members-invalid')), () => Promise.resolve(ok(withThird))]
    const removes = [() => Promise.reject(new Error('offline')), () => Promise.resolve(ok({ channel: group(), cancelledHandoffs: 2 }))]
    const scripted = grouped({
      updateGroup: () => updates.shift()?.() ?? Promise.resolve(internal()),
      addMember: () => adds.shift()?.() ?? Promise.resolve(internal()),
      removeMember: () => removes.shift()?.() ?? Promise.resolve(internal()),
    })
    const renderSlot = withStates({})
    await open(scripted, { renderSlot })
    await screen.findByText('Plan')
    fireEvent.click(screen.getByRole('button', { name: en['channel.members'].replace('{count}', '3') }))
    const details = screen.getByRole('complementary', { name: en['details.title'] })
    expect(within(details).getByText('Ship the release')).toBeTruthy()
    expect(within(details).getByText(en['details.leadBadge'])).toBeTruthy()
    expect(within(details).getByText(en['details.private'])).toBeTruthy()
    fireEvent.click(within(details).getByRole('button', { name: en['details.edit'] }))
    fireEvent.change(within(details).getByRole('textbox', { name: en['details.outcome'] }), { target: { value: 'Ship it' } })
    fireEvent.click(within(details).getByRole('button', { name: en['details.save'] }))
    await waitFor(() => { expect(scripted.updateGroup).toHaveBeenCalledWith({ channelId: 'chan-g', outcome: 'Ship it' }, undefined) })
    await waitFor(() => { expect(within(details).getByText('Ship it')).toBeTruthy() })
    fireEvent.change(within(details).getByLabelText(en['details.lead']), { target: { value: BUILDER.id } })
    await waitFor(() => { expect(scripted.updateGroup).toHaveBeenLastCalledWith({ channelId: 'chan-g', leadId: BUILDER.id }, undefined) })
    fireEvent.change(within(details).getByLabelText(en['details.addMember']), { target: { value: `agent:${THIRD.id}` } })
    await waitFor(() => { expect(scripted.addMember).toHaveBeenCalledWith({ channelId: 'chan-g', member: { kind: 'agent', id: THIRD.id } }, undefined) })
    expect((await within(details).findByRole('alert')).textContent).toBe(en['reject.members-invalid'])
    fireEvent.click(within(details).getByRole('button', { name: en['details.removeMember'].replace('{name}', 'Analyst') }))
    await waitFor(() => { expect(within(details).getByRole('alert').textContent).toBe(en['error.generic']) })
    fireEvent.change(within(details).getByLabelText(en['details.addMember']), { target: { value: `agent:${THIRD.id}` } })
    await waitFor(() => { expect(within(details).getByRole('button', { name: en['details.removeMember'].replace('{name}', 'Third') })).toBeTruthy() })
    fireEvent.click(within(details).getByRole('button', { name: en['details.removeMember'].replace('{name}', 'Third') }))
    await waitFor(() => { expect(scripted.removeMember).toHaveBeenCalledWith({ channelId: 'chan-g', member: { kind: 'agent', id: THIRD.id } }, undefined) })
    fireEvent.click(within(details).getByRole('button', { name: makeTranslate(en)('run.title', { name: 'Analyst' }) }))
    expect(screen.getByRole('dialog', { name: makeTranslate(en)('run.title', { name: 'Analyst' }) })).toBeTruthy()
    fireEvent.click(within(details).getByRole('button', { name: en['details.hide'] }))
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('lets a direct message show its details without group controls', async () => {
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: [dm()] }))),
      getTimeline: () => Promise.resolve(ok(timeline({ channel: dm(), messages: [] }))) }), { renderSlot: withStates({ [BUILDER.id]: 'working' }) })
    fireEvent.click(await screen.findByRole('button', { name: en['channel.members'].replace('{count}', '2') }))
    const details = screen.getByRole('complementary', { name: en['details.title'] })
    expect(within(details).queryByText(en['details.outcome'])).toBeNull()
    expect(within(details).getByText(en['details.noSessions'])).toBeTruthy()
    expect(within(details).getByRole('button', { name: en['details.stopAgent'].replace('{name}', 'Builder') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['thread.write'] }))
    fireEvent.click(within(details).getByRole('button', { name: en['details.stopAgent'].replace('{name}', 'Builder') }))
    await waitFor(() => { expect(screen.getByText(en['stop.none'])).toBeTruthy() })
  })
})

describe('linked work sessions', () => {
  const link = { sessionId: 's-1', linkedAt: GENERATED_AT, by: ME }
  const chipLabel = (state: string) => en['session.chip'].replace('{name}', 'Mika').replace('{state}', en[`state.${state}` as 'state.idle'])

  it('shows the Session state as a chip in the header and the details, and opens the Session', async () => {
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ sessions: [link] }))) })
    const openSession = vi.fn()
    await open(scripted, { renderSlot: withStates({ 'session:s-1': 'working' }), openSession })
    const chips = await screen.findAllByRole('button', { name: chipLabel('working') })
    expect(chips).toHaveLength(1)
    fireEvent.click(chips[0]!)
    expect(openSession).toHaveBeenCalledWith('s-1')
    fireEvent.click(screen.getByRole('button', { name: en['channel.members'].replace('{count}', '3') }))
    expect(screen.getAllByRole('button', { name: chipLabel('working') })).toHaveLength(2)
    expect(screen.queryByText(en['details.noSessions'])).toBeNull()
  })

  it('shows an idle chip as plain text where the Client cannot open Sessions', async () => {
    await open(port({ getTimeline: () => Promise.resolve(ok(timeline({ sessions: [link] }))) }))
    expect((await screen.findByText(chipLabel('idle'))).tagName).toBe('SPAN')
  })

  it('links the Session the Client opened, then rereads the conversation, and reports a refusal', async () => {
    const answers = [() => Promise.resolve(ok({ ...link })), () => Promise.resolve(rejected('not-member')), () => Promise.reject(new Error('offline'))]
    const scripted = port({ linkSession: () => answers.shift()?.() ?? Promise.resolve(internal()) })
    const startWorkSession = vi.fn<(context: ChatWorkReference) => void>()
    await open(scripted, { startWorkSession })
    await screen.findByText('Plain text')
    const start = async (): Promise<void> => {
      fireEvent.click(screen.getByRole('button', { name: en['work.start'] }))
      await waitFor(() => { expect(startWorkSession).toHaveBeenCalled() })
    }
    await start()
    const loads = scripted.getTimeline.mock.calls.length
    startWorkSession.mock.calls[0]![0].onSession?.('s-9')
    await waitFor(() => { expect(scripted.linkSession).toHaveBeenCalledWith({ channelId: 'chan-1', sessionId: 's-9' }, undefined) })
    await waitFor(() => { expect(scripted.getTimeline.mock.calls.length).toBeGreaterThan(loads) })
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en['work.start'] }).disabled).toBe(false) })
    await start()
    startWorkSession.mock.calls[1]![0].onSession?.('s-10')
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.not-member'])
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en['work.start'] }).disabled).toBe(false) })
    await start()
    startWorkSession.mock.calls[2]![0].onSession?.('s-11')
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
  })
})

describe('message actions', () => {
  it('copies the text with mentions resolved, and reports a refused clipboard', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    writeText.mockResolvedValueOnce(undefined)
    await open(port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [message({ content: 'Hello' })] }))) }))
    await screen.findByText('Hello')
    fireEvent.click(screen.getByRole('button', { name: en['message.copy'] }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith('Hello') })
    await waitFor(() => { expect(screen.getByRole('button', { name: en['message.copy'] })).toBeTruthy() })
    writeText.mockRejectedValueOnce(new Error('denied'))
    fireEvent.click(screen.getByRole('button', { name: en['message.copy'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
  })
})

describe('agent states', () => {
  it('derives blocked, waiting, working, done, and idle from the shared Session status', () => {
    const run = (id: string, session: string, frozenReason?: string) => ({
      channelId: 'c', messageId: `m-${id}`, run: { sessionId: session, resident: { kind: 'agent' as const, id, name: id }, canApprove: false, ...(frozenReason === undefined ? {} : { frozenReason }) },
    })
    const status = new Map<string, object>([['s-wait', { pendingInteraction: {} }], ['s-work', { running: true }], ['s-done', { completionUnread: true }]])
    const seen: Record<string, AgentAvatarState>[] = []
    const component = NativeAgentStates({
      runs: [run('a', 's-1', 'loop'), run('b', 's-wait'), run('c', 's-work'), run('d', 's-done'), run('e', 's-none'), run('a', 's-old')],
      render: (states: Record<string, AgentAvatarState>) => { seen.push({ ...states }); return null },
      useSessionStatus: (select: (value: Map<string, object>) => string) => select(status),
    } as never)
    expect(component).toBeNull()
    expect(seen[0]).toEqual({ a: 'blocked', b: 'waiting', c: 'working', d: 'done', e: 'idle' })
  })
})
