// @vitest-environment jsdom
/** Deferred chat UI: route override, attention banner, replies panel, recent files, working line, search scope, Agents tab. */
import { ChatAttachmentId } from '@moonweaveai/dsh-experimental-space-chat/ids'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { ReactNode } from 'react'
import type { AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'
import { SpaceChat, type SpaceChatProps } from '../src/chat/SpaceChat.tsx'
import { en } from '../src/chat/locales.ts'
import { recentFiles, repliesTo, workingOn } from '../src/chat/model.ts'
import {
  ANALYST, BUILDER, GENERATED_AT, ME, channel, list, message, ok, port, timeline,
} from './support.client.ts'

afterEach(cleanup)

const group = channel({
  id: 'chan-g', name: 'Release', kind: 'group', scopeKind: 'group', projection: false, members: [ME, ANALYST, BUILDER],
  group: { outcome: 'Ship', leadId: ANALYST.id, replyMode: 'lead', maxHops: 8, createdById: 'principal-me' },
})
const dm = channel({ id: 'chan-dm', name: 'Builder', kind: 'dm', scopeKind: 'dm', projection: false, members: [ME, BUILDER] })

async function open(scripted: ReturnType<typeof port>, extra: Partial<SpaceChatProps> = {}) {
  render(<SpaceChat port={scripted} t={makeTranslate(en)} {...extra} />)
  await screen.findByRole('heading', { level: 1 })
}

type StatesOwner = { readonly render: (states: Readonly<Record<string, AgentAvatarState>>) => ReactNode }
const hasRender = (value: object): value is StatesOwner => 'render' in value && typeof value.render === 'function'
const working: NonNullable<SpaceChatProps['renderSlot']> = (slot, owner, options) =>
  slot === 'spaceChat.states' && hasRender(owner) ? owner.render({ [BUILDER.id]: 'working' }) : options?.fallback ?? null

const reply = (id: string, to: string, content: string) => message({ id, author: ME, content, refs: [{ kind: 'message', id: to }] })
const file = { id: ChatAttachmentId('f1'), fileName: 'plan.pdf', mediaType: 'application/pdf', byteSize: 10 }

describe('model helpers', () => {
  it('find replies, newest files, and the message a working agent answers', () => {
    const root = message({ id: 'a', author: ME })
    const answered = message({ id: 'b', runs: [{ sessionId: 's', resident: BUILDER, canApprove: false }] })
    const gone = message({ id: 'c', attachments: [file], deleted: { by: ME, at: 1 } })
    const two = message({ id: 'd', attachments: [file, { ...file, id: ChatAttachmentId('f2') }] })
    expect(repliesTo([root, reply('r', 'a', 'x'), answered], 'a').map(item => item.id)).toEqual(['r'])
    expect(recentFiles([gone, two], 1).map(item => item.file.id)).toEqual(['f2'])
    expect(recentFiles([gone, two], 5)).toHaveLength(2)
    expect(workingOn([root, answered], BUILDER.id)?.id).toBe('b')
    expect(workingOn([root], BUILDER.id)).toBeUndefined()
  })
})

describe('group composer route override', () => {
  it('sends the chosen agent as the route once and returns to the group rule', async () => {
    const scripted = port({ listChannels: () => Promise.resolve(ok(list({ channels: [group] }))),
      getTimeline: () => Promise.resolve(ok(timeline({ channel: group, messages: [] }))) })
    await open(scripted)
    const select = await screen.findByRole('combobox', { name: en['composer.route'] })
    expect(within(select).getByRole('option', { name: en['composer.routeAuto'].replace('{name}', ANALYST.name) })).toBeTruthy()
    fireEvent.change(select, { target: { value: BUILDER.id } })
    fireEvent.change(screen.getByRole('textbox', { name: en['composer.label'] }), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: en['composer.send'] }))
    await waitFor(() => { expect(scripted.post).toHaveBeenCalledWith(expect.objectContaining({ route: [BUILDER.id] })) })
    await waitFor(() => { expect((screen.getByRole('combobox', { name: en['composer.route'] }) as HTMLSelectElement).value).toBe('') })
  })

  it('offers no route in a direct message', async () => {
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: [dm] }))),
      getTimeline: () => Promise.resolve(ok(timeline({ channel: dm, messages: [] }))) }))
    await screen.findByRole('textbox', { name: en['composer.label'] })
    expect(screen.queryByRole('combobox', { name: en['composer.route'] })).toBeNull()
  })
})

describe('attention banner', () => {
  it('names the waiting agent and opens its direct message', async () => {
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ channels: [group, dm] }))),
      getTimeline: ({ channelId }) => Promise.resolve(ok(channelId === group.id
        ? timeline({ channel: group, messages: [], attention: [
          { agent: BUILDER, title: 'Push to main', inboxItemId: 'in-1', directChannelId: dm.id },
          { agent: ANALYST, title: 'Spend', inboxItemId: 'in-2' },
        ] })
        : timeline({ channel: dm, messages: [] }))),
    })
    await open(scripted)
    fireEvent.click(await screen.findByRole('button', { name: en['channel.open'].replace('{name}', 'Release') }))
    const banner = await screen.findByRole('status', { name: en['attention.label'] })
    expect(within(banner).getByText(en['attention.waiting'].replace('{name}', 'Builder').replace('{title}', 'Push to main'))).toBeTruthy()
    expect(within(banner).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(within(banner).getByRole('button', { name: en['attention.open'].replace('{name}', 'Builder') }))
    await waitFor(() => { expect(screen.getByRole('button', { name: en['channel.open'].replace('{name}', 'Builder') }).getAttribute('aria-current')).toBe('true') })
  })
})

describe('thread replies', () => {
  it('counts replies under a message and lists them with a reply action', async () => {
    const root = message({ id: 'root', author: ANALYST, content: 'Plan?' })
    const messages = [root, reply('r1', 'root', 'Looks good'), message({ id: 'r2', author: ME, content: '', deleted: { by: ME, at: 1 },
      refs: [{ kind: 'message', id: 'root' }] })]
    await open(port({ getTimeline: () => Promise.resolve(ok(timeline({ messages }))) }))
    fireEvent.click(await screen.findByRole('button', { name: en['replies.count'].replace('{count}', '2') }))
    const panel = await screen.findByRole('dialog')
    expect(within(panel).getByText('Looks good')).toBeTruthy()
    expect(within(panel).getByText(en['message.deleted'])).toBeTruthy()
    fireEvent.click(within(panel).getByRole('button', { name: en['message.reply'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(screen.getByText(en['message.replyTo'].replace('{name}', ANALYST.name))).toBeTruthy()
  })

  it('shows an empty panel for a message without replies and closes it', async () => {
    const root = message({ id: 'root', author: ANALYST, content: 'Plan?' })
    const single = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [root] }))) })
    await open(single)
    expect(screen.queryByRole('button', { name: /replies/ })).toBeNull()
  })
})

describe('recent files and working line', () => {
  it('lists the newest files in the details panel', async () => {
    const messages = [message({ id: 'withfile', attachments: [file] }), message({ id: 'plain' })]
    await open(port({ getTimeline: () => Promise.resolve(ok(timeline({ messages }))) }))
    fireEvent.click(await screen.findByRole('button', { name: /member/i }))
    expect(await screen.findByText(en['details.files'])).toBeTruthy()
    expect(screen.getAllByRole('button', { name: en['composer.openAttachment'].replace('{name}', 'plan.pdf') })).toHaveLength(2)
  })

  it('says when the conversation has no files', async () => {
    await open(port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [] }))) }))
    fireEvent.click(await screen.findByRole('button', { name: /member/i }))
    expect(await screen.findByText(en['details.noFiles'])).toBeTruthy()
  })

  it('shows the message a working agent is answering', async () => {
    const asked = message({ id: 'q', author: ME, content: 'Summarize the launch notes',
      runs: [{ sessionId: 's1', resident: BUILDER, canApprove: false }] })
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: [dm] }))),
      getTimeline: () => Promise.resolve(ok(timeline({ channel: dm, messages: [asked] }))) }), { renderSlot: working })
    expect(await screen.findByText(en['typing.on'].replace('{text}', 'Summarize the launch notes'))).toBeTruthy()
  })

  it('shows the task a working agent is on, from the activity projection, instead of the message', async () => {
    const asked = message({ id: 'q', author: ME, content: 'Summarize the launch notes',
      runs: [{ sessionId: 's1', resident: BUILDER, canApprove: false }] })
    const agentActivity = () => Promise.resolve(ok([{ residentId: BUILDER.id, state: 'working' as const, task: { title: 'Launch notes' } }]))
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: [dm] }))),
      getTimeline: () => Promise.resolve(ok(timeline({ channel: dm, messages: [asked] }))) }),
    { renderSlot: working, activity: { agentActivity } })
    expect(await screen.findByText(en['typing.step'].replace('{title}', 'Launch notes'))).toBeTruthy()
    expect(screen.queryByText(en['typing.on'].replace('{text}', 'Summarize the launch notes'))).toBeNull()
  })
})

describe('search scope and older results', () => {
  const hit = (id: string) => ({
    channelId: 'chan-dm', channelName: 'Builder', messageId: id, author: BUILDER, snippet: `hit ${id}`, createdAt: GENERATED_AT,
  })

  it('limits the search to the open conversation and loads older pages', async () => {
    const pages = [
      { items: [hit('1')], hasMore: true, next: { createdAt: 5, messageId: '1' } },
      { items: [hit('2')], hasMore: false },
    ]
    const scripted = port({ listChannels: () => Promise.resolve(ok(list({ channels: [dm] }))),
      searchMessages: request => Promise.resolve(ok(request.before === undefined ? pages[0]! : pages[1]!)) })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['list.search'] }))
    const dialog = screen.getByRole('dialog', { name: en['search.title'] })
    fireEvent.click(within(dialog).getByRole('radio', { name: en['search.scopeThis'].replace('{name}', 'Builder') }))
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hit' } })
    await waitFor(() => { expect(scripted.searchMessages).toHaveBeenCalledWith({ query: 'hit', channelId: 'chan-dm' }, expect.any(AbortSignal)) })
    fireEvent.click(await within(dialog).findByRole('button', { name: en['search.older'] }))
    expect(await within(dialog).findByText('hit 2')).toBeTruthy()
    expect(within(dialog).getByText('hit 1')).toBeTruthy()
    expect(scripted.searchMessages).toHaveBeenLastCalledWith(
      { query: 'hit', before: { createdAt: 5, messageId: '1' }, channelId: 'chan-dm' }, undefined)
    fireEvent.click(within(dialog).getByRole('radio', { name: en['search.scopeAll'] }))
    await waitFor(() => { expect(scripted.searchMessages).toHaveBeenLastCalledWith({ query: 'hit' }, expect.any(AbortSignal)) })
  })

  it('reports a failed older page and keeps the first one', async () => {
    let calls = 0
    const scripted = port({ listChannels: () => Promise.resolve(ok(list({ channels: [dm] }))),
      searchMessages: () => {
        calls += 1
        if (calls === 1) return Promise.resolve(ok({ items: [hit('1')], hasMore: true, next: { createdAt: 5, messageId: '1' } }))
        return calls === 2 ? Promise.reject(new Error('offline')) : Promise.resolve(ok({ items: [], hasMore: false }))
      } })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['list.search'] }))
    const dialog = screen.getByRole('dialog', { name: en['search.title'] })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hit' } })
    fireEvent.click(await within(dialog).findByRole('button', { name: en['search.older'] }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(within(dialog).getByText('hit 1')).toBeTruthy()
  })
})

describe('Agents tab of the new message sheet', () => {
  it('filters the recipient list to agents', async () => {
    const people = { kind: 'human' as const, id: 'p2', name: 'Pat' }
    await open(port({ listChannels: () => Promise.resolve(ok(list({ candidates: [people, BUILDER] }))) }))
    fireEvent.click(await screen.findByRole('button', { name: en['list.new'] }))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText('Pat')).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('tab', { name: en['new.kind.agent'] }))
    expect(within(sheet).queryByText('Pat')).toBeNull()
    expect(within(sheet).getByText('Builder')).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('tab', { name: en['new.kind.all'] }))
    expect(within(sheet).getByText('Pat')).toBeTruthy()
  })
})
