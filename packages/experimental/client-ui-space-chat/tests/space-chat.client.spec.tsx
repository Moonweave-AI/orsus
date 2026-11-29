// @vitest-environment jsdom
/** Chat page: channel list, selection, narrow panes, thread loading, posting, and failures. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { SpaceChat, type ChatWorkReference, type SpaceChatProps } from '../src/chat/SpaceChat.tsx'
import { en, zh } from '../src/chat/locales.ts'
import { formatTime } from '../src/chat/model.ts'
import { formatDayTime } from '../src/chat/model.ts'
import type { ChatDeliveryView, ChatTimeline } from '../src/chat/types.ts'
import {
  ANALYST, BUILDER, GENERATED_AT, ME, card, channel, internal, list, message, ok, port, rejected, timeline, unauthenticated,
} from './support.client.ts'

afterEach(cleanup)

type Port = ReturnType<typeof port>

async function open(scripted: Port, locale: typeof en | typeof zh = en) {
  const rendered = render(<SpaceChat port={scripted} t={makeTranslate(locale)} />)
  await screen.findByRole('heading', { level: 1 })
  return rendered
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const messageText = (text: string) => screen.getByText(text)

describe('channels', () => {
  it('shows a spinner first, then the title, every channel as a row, and the selected thread', async () => {
    const pending = deferred<RemoteResult<ReturnType<typeof list>>>()
    const scripted = port({ listChannels: () => pending.promise })
    render(<SpaceChat port={scripted} t={makeTranslate(en)} />)
    expect(screen.getByRole('status', { name: en['page.loading'] })).toBeTruthy()
    const other = channel({ id: 'chan-2', name: 'Knowledge', scopeKind: 'project', projection: false, canConvert: false, members: [ME] })
    pending.resolve(ok(list({ channels: [channel(), other] })))
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en['panel'])
    const open = screen.getByRole('button', { name: en['channel.open'].replace('{name}', 'Product engineering') })
    expect(open.getAttribute('aria-current')).toBe('true')
    expect(open.getAttribute('title')).toBe(`${en['channel.scope.space']} · ${en['channel.members'].replace('{count}', '3')}`)
    const second = screen.getByRole('button', { name: en['channel.open'].replace('{name}', 'Knowledge') })
    expect(second.getAttribute('aria-current')).toBeNull()
    expect(second.getAttribute('title')).toContain(en['channel.scope.project'])
    await screen.findByText('Plain text')
    expect(scripted.getTimeline).toHaveBeenCalledWith({ channelId: 'chan-1' }, expect.any(AbortSignal))
  })

  it('opens another channel, loads its own timeline, and moves between the list and the thread panes', async () => {
    const other = channel({ id: 'chan-2', name: 'Knowledge' })
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ channels: [channel(), other] }))),
      getTimeline: request => Promise.resolve(ok(request.channelId === 'chan-2'
        ? timeline({ channel: other, messages: [message({ id: 'k1', content: 'Library note' })] })
        : timeline())),
    })
    const { container } = await open(scripted)
    const page = container.querySelector('article') as HTMLElement
    expect(page.getAttribute('data-pane')).toBe('list')
    fireEvent.click(screen.getByRole('button', { name: en['channel.open'].replace('{name}', 'Knowledge') }))
    expect(page.getAttribute('data-pane')).toBe('thread')
    await screen.findByText('Library note')
    expect(screen.queryByText('Plain text')).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Knowledge' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['thread.back'] }))
    expect(page.getAttribute('data-pane')).toBe('list')
  })

  it('says so when the member belongs to no channel', async () => {
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: [] }))) }))
    expect(screen.getByText(en['page.empty'])).toBeTruthy()
    expect(screen.getByText(en['list.emptyTitle'])).toBeTruthy()
  })

  it('opens or reuses a direct message when the To field holds one recipient', async () => {
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ candidates: [BUILDER, ANALYST] }))),
      openDirect: () => Promise.resolve(ok(channel({ id: 'chan-dm', name: ANALYST.name, kind: 'dm', scopeKind: 'dm', members: [ME, ANALYST] }))),
    })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['list.new'] }))
    const sheet = screen.getByRole('dialog', { name: en['new.title'] })
    expect(within(sheet).getByRole<HTMLButtonElement>('button', { name: en['new.title'] }).disabled).toBe(true)
    fireEvent.click(within(sheet).getByRole('button', { name: /^Analyst/ }))
    expect(within(sheet).queryByLabelText(/Group name/)).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: en['new.dm'].replace('{name}', 'Analyst') }))
    await waitFor(() => { expect(scripted.openDirect).toHaveBeenCalledWith({ peerKind: 'agent', peerId: ANALYST.id }, undefined) })
    expect((await screen.findByRole('button', rowOf('Analyst'))).getAttribute('aria-current')).toBe('true')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('creates a group from two or more recipients with a name, an outcome, and a lead agent', async () => {
    const created = channel({
      id: 'chan-created', name: 'release', kind: 'group', scopeKind: 'group', members: [ME, ANALYST, BUILDER],
      group: { outcome: 'Ship the release', leadId: BUILDER.id, replyMode: 'lead', maxHops: 4, createdById: ME.id },
    })
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ candidates: [ANALYST, BUILDER] }))),
      createGroup: () => Promise.resolve(ok(created)),
      getTimeline: request => Promise.resolve(ok(timeline({ channel: request.channelId === created.id ? created : channel() }))),
    })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['list.new'] }))
    const sheet = screen.getByRole('dialog', { name: en['new.title'] })
    fireEvent.click(within(sheet).getByRole('button', { name: /^Analyst/ }))
    fireEvent.click(within(sheet).getByRole('button', { name: /^Builder/ }))
    const submit = within(sheet).getByRole<HTMLButtonElement>('button', { name: en['new.createGroup'] })
    expect(submit.disabled).toBe(true)
    expect(within(sheet).getByLabelText<HTMLInputElement>(/Group name/).value).toBe('Analyst, Builder')
    fireEvent.change(within(sheet).getByLabelText(/Group name/), { target: { value: 'release' } })
    fireEvent.change(within(sheet).getByLabelText(/^Outcome/), { target: { value: 'Ship the release' } })
    fireEvent.change(within(sheet).getByLabelText(en['new.lead']), { target: { value: BUILDER.id } })
    fireEvent.click(submit)
    await waitFor(() => { expect(scripted.createGroup).toHaveBeenCalledWith({
      name: 'release', outcome: 'Ship the release', leadId: BUILDER.id,
      members: [{ kind: 'agent', id: ANALYST.id }, { kind: 'agent', id: BUILDER.id }],
    }, expect.any(AbortSignal)) })
    expect((await screen.findByRole('button', rowOf('release'))).getAttribute('aria-current')).toBe('true')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the sheet open with the reason when the Host refuses the group, and caps recipients', async () => {
    const answers = [() => Promise.resolve(rejected('group-invalid')), () => Promise.reject(new Error('offline'))]
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ candidates: [ANALYST, BUILDER], maxGroupRecipients: 2 }))),
      createGroup: () => answers.shift()?.() ?? Promise.resolve(internal()),
    })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['list.new'] }))
    const sheet = screen.getByRole('dialog', { name: en['new.title'] })
    fireEvent.click(within(sheet).getByRole('button', { name: /^Analyst/ }))
    fireEvent.click(within(sheet).getByRole('button', { name: /^Builder/ }))
    fireEvent.change(within(sheet).getByLabelText(/^Outcome/), { target: { value: 'Ship' } })
    fireEvent.click(within(sheet).getByRole('button', { name: en['new.createGroup'] }))
    expect((await within(sheet).findByRole('alert')).textContent).toBe(en['reject.group-invalid'])
    fireEvent.click(within(sheet).getByRole('button', { name: en['new.createGroup'] }))
    await waitFor(() => { expect(within(sheet).getByRole('alert').textContent).toBe(en['error.generic']) })
    fireEvent.click(within(sheet).getByRole('button', { name: en['new.remove'].replace('{name}', 'Builder') }))
    expect(within(sheet).queryByLabelText(/Group name/)).toBeNull()
  })

  it('hands a linked delivery to native transcript and approval slots and opens the run sheet', async () => {
    const run = { sessionId: 'sess-release', resident: ANALYST, canApprove: true }
    const delivered = message({ id: 'msg-delivered', runs: [run] })
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [delivered] }))) })
    const slots: NonNullable<SpaceChatProps['renderSlot']> = (slot, _owner, options) =>
      slot === 'spaceChat.states' ? options?.fallback ?? null : null
    const registry = { slots }
    const renderSlot = vi.spyOn(registry, 'slots')
    render(<SpaceChat port={scripted} t={makeTranslate(en)} renderSlot={registry.slots} />)
    const button = await screen.findByRole('button', { name: en['run.open'] })
    const target = { channelId: 'chan-1', messageId: delivered.id, run }
    expect(renderSlot).toHaveBeenCalledWith('spaceChat.run', { ...target, region: 'transcript' })
    expect(renderSlot).toHaveBeenCalledWith('spaceChat.approval', expect.objectContaining({ runs: [target] }), expect.anything())
    fireEvent.click(button)
    expect(screen.getByRole('dialog', { name: makeTranslate(en)('run.title', { name: ANALYST.name }) })).toBeTruthy()
    expect(renderSlot).toHaveBeenCalledWith('spaceChat.run', { ...target, region: 'full' })
  })

  it('shows localized Chinese copy', async () => {
    await open(port(), zh)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(zh['panel'])
  })
})

const agentDm = channel({ id: 'chan-dm', name: ANALYST.name, kind: 'dm', scopeKind: 'dm', projection: false, members: [ME, ANALYST] })
const contacts = [{ member: ANALYST }, { member: { kind: 'human' as const, id: 'ada', name: 'Ada' } }]
const named = (name: string) => ({ name: en['contact.open'].replace('{name}', name) })
const rowOf = (name: string) => ({ name: en['channel.open'].replace('{name}', name) })

describe('direct messages', () => {
  it('lists channels and contacts in two sections, with an existing conversation, an earlier duplicate, and an agent tag', async () => {
    const duplicate = { ...agentDm, id: 'chan-old', name: 'Analyst earlier' }
    await open(port({ listChannels: () => Promise.resolve(ok(list({
      channels: [channel(), agentDm, duplicate], contacts: [{ member: ANALYST, channelId: 'chan-dm' }, { member: BUILDER }],
    }))) }))
    const section = screen.getByRole('region', { name: en['section.direct'] })
    expect(within(section).getAllByRole('button').map(button => button.getAttribute('aria-label')).filter(label => label?.startsWith('Open') === true || label?.startsWith('Message') === true)).toEqual([
      rowOf('Analyst').name, rowOf('Analyst earlier').name, named('Builder').name,
    ])
    expect(within(section).getAllByText(en['member.agent'])).toHaveLength(1)
    expect(within(section).queryByText('Product engineering')).toBeNull()
  })

  it('opens a contact once through the Host, selects the conversation, and offers no mention list in it', async () => {
    const pending = deferred<RemoteResult<ReturnType<typeof channel>>>()
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ channels: [], contacts }))),
      openDirect: () => pending.promise,
      getTimeline: () => Promise.resolve(ok(timeline({ channel: agentDm }))),
    })
    await open(scripted)
    const contact = screen.getByRole('button', named('Analyst'))
    expect(contact.getAttribute('tabindex')).toBe('0')
    expect(screen.getByRole('button', named('Ada')).getAttribute('tabindex')).toBe('-1')
    fireEvent.click(contact)
    fireEvent.click(contact)
    expect(scripted.openDirect).toHaveBeenCalledExactlyOnceWith({ peerKind: 'agent', peerId: ANALYST.id }, undefined)
    pending.resolve(ok(agentDm))
    const row = await screen.findByRole('button', rowOf('Analyst'))
    expect(row.getAttribute('aria-current')).toBe('true')
    expect(screen.queryByRole('button', named('Analyst'))).toBeNull()
    expect(screen.getByRole('button', named('Ada'))).toBeTruthy()
    await screen.findByText('Plain text')
    expect(screen.queryByRole('button', { name: new RegExp(en['composer.mention']) })).toBeNull()
    expect(screen.getByText(en['composer.hintDirect'])).toBeTruthy()
    const text = screen.getByRole('textbox')
    fireEvent.change(text, { target: { value: '@An', selectionStart: 3 } })
    expect(text.getAttribute('aria-controls')).toBeNull()
  })

  it('shows why a contact could not be opened, and drops an answer that arrives after the page closed', async () => {
    const answers = [
      () => Promise.resolve(rejected('members-invalid')),
      () => Promise.reject(new Error('offline')),
    ]
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ channels: [], contacts }))),
      openDirect: () => answers.shift()?.() ?? Promise.resolve(ok(agentDm)),
    })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', named('Analyst')))
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.members-invalid'])
    fireEvent.click(screen.getByRole('button', named('Analyst')))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
    cleanup()
    for (const settle of ['resolve', 'reject'] as const) {
      const late = deferred<RemoteResult<ReturnType<typeof channel>>>()
      const closing = port({
        listChannels: () => Promise.resolve(ok(list({ channels: [], contacts }))), openDirect: () => late.promise,
      })
      const { unmount } = await open(closing)
      fireEvent.click(screen.getByRole('button', named('Analyst')))
      unmount()
      if (settle === 'resolve') late.resolve(ok(agentDm))
      else late.reject(new Error('offline'))
      await Promise.resolve()
      expect(closing.getTimeline).not.toHaveBeenCalled()
    }
  })

  it('says that quiet hours left a direct message undelivered, and when to send it again', async () => {
    const until = Date.UTC(2026, 10, 11, 6)
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ channels: [agentDm], contacts: [{ member: ANALYST, channelId: 'chan-dm' }] }))),
      getTimeline: () => Promise.resolve(ok(timeline({ channel: agentDm }))),
      post: () => Promise.resolve(ok({ message: message({ id: 'msg-1' }), deliveries: [
        { status: 'skipped', resident: ANALYST, reason: 'deferred', until },
      ] })),
    })
    await open(scripted)
    await screen.findByText('Plain text')
    const text = screen.getByRole('textbox')
    fireEvent.change(text, { target: { value: 'hello' } })
    fireEvent.keyDown(text, { key: 'Enter' })
    expect(await screen.findByText(en['delivery.skipped'].replace('{name}', 'Analyst')
      .replace('{reason}', en['skip.dm-quiet-hours'].replace('{time}', formatDayTime(until, en['locale.tag']))), { exact: false })).toBeTruthy()
    expect(document.body.textContent).not.toContain('2026-11-11T')
  })
})

describe('work sessions', () => {
  const start = (extra: Partial<SpaceChatProps>, scripted: Port) =>
    render(<SpaceChat port={scripted} t={makeTranslate(en)} {...extra} />)

  it('offers no work session where the Client cannot open one', async () => {
    await open(port())
    await screen.findByText('Plain text')
    expect(screen.queryByRole('button', { name: en['work.start'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['work.fromMessage'] })).toBeNull()
  })

  it('opens a draft quoting the conversation from the header or one message, once per pending read', async () => {
    const pending = deferred<RemoteResult<{ prompt: string }>>()
    const answers = [() => pending.promise]
    const scripted = port({ workContext: () => answers.shift()?.() ?? Promise.resolve(ok({ prompt: 'from message' })) })
    const startWorkSession = vi.fn()
    const snapshot = { revision: 1, signal: new AbortController().signal }
    start({ startWorkSession, memberAccess: { subscribe: () => () => {}, getSnapshot: () => snapshot } }, scripted)
    await screen.findByText('Plain text')
    const header = screen.getByRole<HTMLButtonElement>('button', { name: en['work.start'] })
    fireEvent.click(header)
    expect(header.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['work.fromMessage'] }))
    expect(scripted.workContext).toHaveBeenCalledExactlyOnceWith({ channelId: 'chan-1' }, expect.any(AbortSignal))
    pending.resolve(ok({ prompt: 'whole conversation' }))
    await waitFor(() => {
      expect(startWorkSession).toHaveBeenCalledWith(withSession('whole conversation',
        en['work.contextConversation'].replace('{name}', 'Product engineering')))
    })
    await waitFor(() => { expect(header.disabled).toBe(false) })
    fireEvent.click(screen.getByRole('button', { name: en['work.fromMessage'] }))
    await waitFor(() => {
      expect(startWorkSession).toHaveBeenCalledWith(withSession('from message',
        en['work.contextMessage'].replace('{name}', 'Product engineering')))
    })
    expect(scripted.workContext).toHaveBeenLastCalledWith({ channelId: 'chan-1', messageId: 'msg-1' }, expect.any(AbortSignal))
  })

  it('shows a refused or failed quotation and starts nothing', async () => {
    const answers = [() => Promise.resolve(rejected('channel-not-found')), () => Promise.reject(new Error('offline'))]
    const startWorkSession = vi.fn()
    start({ startWorkSession }, port({ workContext: () => answers.shift()?.() ?? Promise.resolve(internal()) }))
    await screen.findByText('Plain text')
    const header = screen.getByRole<HTMLButtonElement>('button', { name: en['work.start'] })
    fireEvent.click(header)
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.channel-not-found'])
    await waitFor(() => { expect(header.disabled).toBe(false) })
    fireEvent.click(header)
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
    expect(startWorkSession).not.toHaveBeenCalled()
  })

  it('starts nothing when the member leaves the conversation before the quotation arrives', async () => {
    for (const settle of ['resolve', 'reject'] as const) {
      const late = deferred<RemoteResult<{ prompt: string }>>()
      const startWorkSession = vi.fn()
      const { unmount } = start({ startWorkSession }, port({ workContext: () => late.promise }))
      await screen.findByText('Plain text')
      fireEvent.click(screen.getByRole('button', { name: en['work.start'] }))
      unmount()
      if (settle === 'resolve') late.resolve(ok({ prompt: 'late' }))
      else late.reject(new Error('offline'))
      await Promise.resolve()
      await Promise.resolve()
      expect(startWorkSession).not.toHaveBeenCalled()
    }
  })
})

describe('replying', () => {
  it('quotes the chosen message above the composer and drops the quote when it is cancelled', async () => {
    await open(port())
    await screen.findByText('Plain text')
    fireEvent.click(screen.getAllByRole('button', { name: en['message.reply'] })[0]!)
    const cancel = screen.getByRole('button', { name: en['message.replyCancel'] })
    expect(screen.getByText(new RegExp(en['message.replyTo'].replace('{name}', '.+')))).toBeTruthy()
    fireEvent.click(cancel)
    expect(screen.queryByRole('button', { name: en['message.replyCancel'] })).toBeNull()
  })
})

describe('member access', () => {
  type Spaces = NonNullable<SpaceChatProps['spaces']>
  type Directory = ReturnType<Spaces['getSnapshot']>
  const withdrawn = (): NonNullable<SpaceChatProps['memberAccess']> => {
    const signal = new AbortController()
    signal.abort()
    const snapshot = { revision: 1, signal: signal.signal }
    return { subscribe: () => () => {}, getSnapshot: () => snapshot }
  }
  const directory = (snapshot: Partial<Directory>) => {
    const refresh = vi.fn(() => Promise.resolve())
    const spaces = { subscribe: () => () => {}, getSnapshot: () => snapshot as Directory, refresh } as Partial<Spaces> as Spaces
    return { spaces, refresh }
  }

  it('asks the member to sign in while access is withdrawn, rereading the Spaces once', () => {
    const { spaces, refresh } = directory({ spaceId: 'space-1', status: 'ready' })
    render(<SpaceChat port={port()} t={makeTranslate(en)} memberAccess={withdrawn()} spaces={spaces} />)
    expect(screen.getByRole('status').textContent).toBe(en['error.unauthenticated'])
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('leads a member without a Space to set one up, and keeps asking for sign-in while the Spaces load', () => {
    const setupSpace = vi.fn()
    const missing = directory({ spaceId: null, status: 'ready' })
    render(<SpaceChat port={port()} t={makeTranslate(en)} memberAccess={withdrawn()} spaces={missing.spaces} setupSpace={setupSpace} />)
    fireEvent.click(screen.getByRole('button', { name: en['space.setup'] }))
    expect(setupSpace).toHaveBeenCalledOnce()
    expect(screen.getByText(en['space.none'])).toBeTruthy()
    cleanup()
    const loading = directory({ spaceId: null, status: 'loading' })
    render(<SpaceChat port={port()} t={makeTranslate(en)} memberAccess={withdrawn()} spaces={loading.spaces} setupSpace={setupSpace} />)
    expect(screen.getByRole('status').textContent).toBe(en['error.unauthenticated'])
    cleanup()
    render(<SpaceChat port={port()} t={makeTranslate(en)} memberAccess={withdrawn()} spaces={missing.spaces} />)
    expect(screen.getByRole('status').textContent).toBe(en['error.unauthenticated'])
  })
})

describe('loading failures', () => {
  it('asks an unauthenticated member to sign in and recovers on Retry', async () => {
    let attempts = 0
    const scripted = port({ listChannels: () => Promise.resolve(++attempts === 1 ? unauthenticated() : ok(list())) })
    render(<SpaceChat port={scripted} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.unauthenticated'])
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    await screen.findByRole('heading', { level: 1 })
    expect(scripted.listChannels).toHaveBeenCalledTimes(2)
  })

  it('words a thrown call generically, disables Retry while it reloads, and keeps failing visibly', async () => {
    const retry = deferred<RemoteResult<ReturnType<typeof list>>>()
    let attempts = 0
    const scripted = port({ listChannels: () => ++attempts === 1 ? Promise.reject(new Error('offline')) : retry.promise })
    render(<SpaceChat port={scripted} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en['page.retry'] }).disabled).toBe(true) })
    retry.resolve(internal())
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en['page.retry'] }).disabled).toBe(false) })
    expect(screen.getByRole('alert').textContent).toBe(en['error.generic'])
  })

  it('keeps the channels and shows the reason when a refresh fails, then recovers', async () => {
    let attempts = 0
    const scripted = port({
      listChannels: () => Promise.resolve(++attempts === 2 ? rejected('not-member') : ok(list())),
    })
    await open(scripted)
    await screen.findByText('Plain text')
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    const alert = await screen.findByText(en['reject.not-member'])
    expect(alert.getAttribute('role')).toBe('alert')
    expect(screen.getByRole('button', { name: en['channel.open'].replace('{name}', 'Product engineering') })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en['page.retry'] })[0] as HTMLElement)
    await waitFor(() => { expect(screen.queryByText(en['reject.not-member'])).toBeNull() })
  })

  it('drops late answers after the page unmounts', async () => {
    const slow = deferred<RemoteResult<ReturnType<typeof list>>>()
    const first = render(<SpaceChat port={port({ listChannels: () => slow.promise })} t={makeTranslate(en)} />)
    first.unmount()
    slow.resolve(ok(list()))
    const broken = deferred<RemoteResult<ReturnType<typeof list>>>()
    const second = render(<SpaceChat port={port({ listChannels: () => broken.promise })} t={makeTranslate(en)} />)
    second.unmount()
    broken.reject(new Error('late'))
    await Promise.resolve()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('thread', () => {
  it('shows a spinner while loading and a retryable failure for the first load', async () => {
    const slow = deferred<RemoteResult<ChatTimeline>>()
    let attempts = 0
    const scripted = port({ getTimeline: () => ++attempts === 1 ? slow.promise : Promise.resolve(ok(timeline())) })
    await open(scripted)
    expect(screen.getByRole('status', { name: en['thread.loading'] })).toBeTruthy()
    slow.resolve(rejected('channel-not-found'))
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.channel-not-found'])
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    await screen.findByText('Plain text')
  })

  it('words a thrown timeline call generically', async () => {
    await open(port({ getTimeline: () => Promise.reject(new Error('offline')) }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
  })

  it('shows messages with bylines, mentions, references, the empty copy, and the truncation hint', async () => {
    const scripted = port({
      getTimeline: () => Promise.resolve(ok(timeline({
        truncated: true,
        messages: [
          message({ id: 'a', content: 'ping @agent:res-builder now', refs: [{ kind: 'page', id: 'p9' }] }),
          message({ id: 'b', author: ME, content: 'mine', editedAt: GENERATED_AT, taskId: 'task-1', refs: [{ kind: 'task', id: 'task-1' }] }),
          message({ id: 'c', author: { kind: 'human', id: 'ada', name: 'Ada' }, content: 'from ada' }),
        ],
      }))),
    })
    await open(scripted)
    await screen.findByText('mine')
    expect(screen.getByText('@Builder').tagName).toBe('SPAN')
    expect(screen.getByText(en['thread.truncated'].replace('{count}', '3'))).toBeTruthy()
    expect(screen.getByText(en['message.you'])).toBeTruthy()
    expect(screen.getByText('Ada')).toBeTruthy()
    expect(screen.getByText(en['message.edited'])).toBeTruthy()
    expect(screen.getByText(en['card.ref.page'].replace('{id}', 'p9'))).toBeTruthy()
    expect(screen.getByText(en['card.ref.task'].replace('{id}', 'task-1'))).toBeTruthy()
    expect(screen.getAllByText(formatTime(GENERATED_AT - 60_000, GENERATED_AT, en['locale.tag'])).length).toBeGreaterThan(0)
    expect(screen.getByRole('log', { name: en['thread.log'].replace('{name}', 'Product engineering') })).toBeTruthy()
  })

  it('shows the empty thread copy', async () => {
    await open(port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [] }))) }))
    expect(await screen.findByText(en['thread.empty'])).toBeTruthy()
  })

  it('keeps the messages and shows the reason when a reload fails, then recovers', async () => {
    let attempts = 0
    const scripted = port({ getTimeline: () => Promise.resolve(++attempts === 2 ? internal() : ok(timeline())) })
    await open(scripted)
    await screen.findByText('Plain text')
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    await waitFor(() => { expect(scripted.getTimeline).toHaveBeenCalledTimes(2) })
    expect(await screen.findByText(en['error.generic'])).toBeTruthy()
    expect(messageText('Plain text')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en['page.retry'] })[0] as HTMLElement)
    await waitFor(() => { expect(screen.queryByText(en['error.generic'])).toBeNull() })
  })

  it('drops late timelines after the channel changes or the page unmounts', async () => {
    const slow = deferred<RemoteResult<ChatTimeline>>()
    const scripted = port({ getTimeline: () => slow.promise })
    const { unmount } = await open(scripted)
    unmount()
    slow.resolve(ok(timeline()))
    const broken = deferred<RemoteResult<ChatTimeline>>()
    const second = await open(port({ getTimeline: () => broken.promise }))
    second.unmount()
    broken.reject(new Error('late'))
    await Promise.resolve()
    expect(screen.queryByText('Plain text')).toBeNull()
  })
})

describe('posting', () => {
  const delivered: ChatDeliveryView = { status: 'delivered', resident: ANALYST, mode: 'followup' }
  const failed: ChatDeliveryView = { status: 'failed', resident: { kind: 'agent', id: 'res-other', name: 'Other' }, phase: 'deliver', outcome: 'unknown', message: 'steer threw' }
  const skipped: ChatDeliveryView = { status: 'skipped', resident: BUILDER, reason: 'paused', detail: 'duty paused' }
  const skippedText = en['delivery.skipped'].replace('{name}', 'Builder').replace('{reason}', en['skip.paused'])

  async function post(scripted: Port, text = 'hi @agent:res-analyst') {
    await open(scripted)
    await screen.findByText('Plain text')
    const area = screen.getByLabelText(en['composer.label']) as HTMLTextAreaElement
    fireEvent.change(area, { target: { value: text } })
    fireEvent.keyDown(area, { key: 'Enter' })
    return area
  }

  it('posts, reloads, clears the draft, and keeps undelivered results next to the message, failures as an alert', async () => {
    const sent = message({ id: 'plain-1', author: ME, content: 'hi' })
    let reads = 0
    const scripted = port({
      getTimeline: () => Promise.resolve(ok(timeline({ messages: ++reads === 1 ? [message()] : [message(), sent] }))),
      post: () => Promise.resolve(ok({ message: sent, deliveries: [delivered, skipped, failed] })),
    })
    const area = await post(scripted)
    expect(scripted.post).toHaveBeenCalledWith({ channelId: 'chan-1', content: 'hi @agent:res-analyst' })
    const alert = await screen.findByRole('alert', { name: en['delivery.title'] })
    expect(within(alert).getAllByRole('listitem')).toHaveLength(2)
    expect(within(alert).getByText(skippedText)).toBeTruthy()
    expect(alert.textContent).not.toContain('duty')
    const failure = within(alert).getByText(/Sending to Other failed/)
    expect(failure.textContent).toContain(en['delivery.outcome.unknown'])
    expect(failure.textContent).toContain('steer threw')
    expect(area.value).toBe('')
    expect(scripted.getTimeline).toHaveBeenCalledTimes(2)
    fireEvent.click(within(alert).getByRole('button', { name: en['delivery.dismiss'] }))
    expect(screen.queryByRole('alert', { name: en['delivery.title'] })).toBeNull()
  })

  it('announces a skip as a status and shows an unknown skip reason generically', async () => {
    const odd: ChatDeliveryView = { status: 'skipped', resident: BUILDER, reason: 'novel' }
    const scripted = port({
      post: () => Promise.resolve(ok({ message: message({ id: 'plain-1', author: ME }), deliveries: [delivered, odd] })),
      getTimeline: () => Promise.resolve(ok(timeline({ messages: [message({ id: 'plain-1', author: ME })] }))),
    })
    await open(scripted)
    await screen.findByText('Plain text')
    const area = screen.getByLabelText(en['composer.label'])
    fireEvent.change(area, { target: { value: 'x' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    const status = await screen.findByRole('status', { name: en['delivery.title'] })
    expect(within(status).getByText(en['delivery.skipped'].replace('{name}', 'Builder').replace('{reason}', en['skip.other']))).toBeTruthy()
  })

  it('shows nothing when every targeted agent received the message', async () => {
    const scripted = port({ post: () => Promise.resolve(ok({ message: message(), deliveries: [delivered] })) })
    await post(scripted)
    await waitFor(() => { expect(scripted.getTimeline).toHaveBeenCalledTimes(2) })
    expect(screen.queryByRole('status', { name: en['delivery.title'] })).toBeNull()
    expect(screen.queryByRole('alert', { name: en['delivery.title'] })).toBeNull()
  })

  it('shows no delivery section when nobody was targeted', async () => {
    const scripted = port()
    await post(scripted, 'plain')
    await waitFor(() => { expect(scripted.getTimeline).toHaveBeenCalledTimes(2) })
    expect(screen.queryByRole('status', { name: en['delivery.title'] })).toBeNull()
    expect(screen.queryByRole('alert', { name: en['delivery.title'] })).toBeNull()
  })

  it('keeps the draft and shows the refusal when the post is refused', async () => {
    const scripted = port({ post: () => Promise.resolve(rejected('pair-rate', 'bus')) })
    const area = await post(scripted)
    expect((await screen.findByText(en['reject.pair-rate'])).getAttribute('role')).toBe('alert')
    expect(area.value).toBe('hi @agent:res-analyst')
  })

  it('keeps the draft and words a thrown post generically', async () => {
    const area = await post(port({ post: () => Promise.reject(new Error('offline')) }))
    expect((await screen.findByText(en['error.generic'])).getAttribute('role')).toBe('alert')
    expect(area.value).toBe('hi @agent:res-analyst')
  })

  it('does not reload when the page unmounts before the post finishes', async () => {
    const slow = deferred<RemoteResult<{ message: ReturnType<typeof message>; deliveries: ChatDeliveryView[] }>>()
    const scripted = port({ post: () => slow.promise })
    const { unmount } = await open(scripted)
    await screen.findByText('Plain text')
    const area = screen.getByLabelText(en['composer.label'])
    fireEvent.change(area, { target: { value: 'x' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    unmount()
    slow.resolve(ok({ message: message(), deliveries: [delivered] }))
    await Promise.resolve()
    await Promise.resolve()
    expect(scripted.getTimeline).toHaveBeenCalledTimes(1)
  })
})

describe('channel switches', () => {
  const other = channel({ id: 'chan-2', name: 'Knowledge' })
  const two = () => port({
    listChannels: () => Promise.resolve(ok(list({ channels: [channel(), other] }))),
    getTimeline: request => Promise.resolve(ok(request.channelId === 'chan-2' ? timeline({ channel: other, messages: [] }) : timeline())),
  })
  const failure: ChatDeliveryView = { status: 'failed', resident: ANALYST, phase: 'deliver', outcome: 'unknown', message: 'steer threw' }
  const goto = (name: string): void => {
    fireEvent.click(screen.getByRole('button', { name: en['channel.open'].replace('{name}', name) }))
  }

  it('keeps a failed delivery that resolves after the member left, marks the channel, and shows it on return', async () => {
    const slow = deferred<RemoteResult<{ message: ReturnType<typeof message>; deliveries: ChatDeliveryView[] }>>()
    const scripted = two()
    scripted.post.mockImplementation(() => slow.promise)
    await open(scripted)
    await screen.findByText('Plain text')
    const area = screen.getByLabelText(en['composer.label'])
    fireEvent.change(area, { target: { value: 'hello' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    goto('Knowledge')
    await screen.findByText(en['thread.empty'])
    slow.resolve(ok({ message: message({ id: 'sent-1', author: ME, content: 'hello' }), deliveries: [failure] }))
    const alert = await screen.findByText(en['notice.deliveryFailed'].replace('{name}', 'Product engineering'))
    expect(alert.getAttribute('role')).toBe('alert')
    expect(within(screen.getByRole('button', { name: en['channel.open'].replace('{name}', 'Product engineering') })).getByLabelText(en['channel.deliveryBadge'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['notice.view'].replace('{name}', 'Product engineering') }))
    await screen.findByText('Plain text')
    expect(screen.queryByText(en['notice.deliveryFailed'].replace('{name}', 'Product engineering'))).toBeNull()
  })

  it('shows kept results under their message after returning and forgets them once dismissed', async () => {
    const sent = message({ id: 'sent-1', author: ME, content: 'hello' })
    const scripted = two()
    scripted.post.mockResolvedValue(ok({ message: sent, deliveries: [failure] }))
    scripted.getTimeline.mockImplementation(request => Promise.resolve(ok(request.channelId === 'chan-2'
      ? timeline({ channel: other, messages: [] })
      : timeline({ messages: [message(), sent] }))))
    await open(scripted)
    await screen.findByText('Plain text')
    const area = screen.getByLabelText(en['composer.label'])
    fireEvent.change(area, { target: { value: 'hello' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    await screen.findByRole('alert', { name: en['delivery.title'] })
    goto('Knowledge')
    await screen.findByText(en['thread.empty'])
    goto('Product engineering')
    fireEvent.click(await screen.findByRole('button', { name: en['delivery.dismiss'] }))
    expect(screen.queryByRole('alert', { name: en['delivery.title'] })).toBeNull()
    goto('Knowledge')
    goto('Product engineering')
    await screen.findByText('hello')
    expect(screen.queryByRole('alert', { name: en['delivery.title'] })).toBeNull()
  })

  it('keeps each channel\'s draft across switches', async () => {
    await open(two())
    await screen.findByText('Plain text')
    fireEvent.change(screen.getByLabelText(en['composer.label']), { target: { value: 'unsent' } })
    goto('Knowledge')
    await screen.findByText(en['thread.empty'])
    expect(screen.getByLabelText<HTMLTextAreaElement>(en['composer.label']).value).toBe('')
    goto('Product engineering')
    await screen.findByText('Plain text')
    expect(screen.getByLabelText<HTMLTextAreaElement>(en['composer.label']).value).toBe('unsent')
  })

  it('does not clear a draft the member changed while the post was pending', async () => {
    const slow = deferred<RemoteResult<{ message: ReturnType<typeof message>; deliveries: ChatDeliveryView[] }>>()
    const scripted = two()
    scripted.post.mockImplementation(() => slow.promise)
    await open(scripted)
    await screen.findByText('Plain text')
    const area = screen.getByLabelText(en['composer.label'])
    fireEvent.change(area, { target: { value: 'first' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    goto('Knowledge')
    await screen.findByText(en['thread.empty'])
    goto('Product engineering')
    await screen.findByText('Plain text')
    fireEvent.change(screen.getByLabelText(en['composer.label']), { target: { value: 'second' } })
    slow.resolve(ok({ message: message({ id: 'sent-1', author: ME }), deliveries: [] }))
    await Promise.resolve()
    await Promise.resolve()
    expect(screen.getByLabelText<HTMLTextAreaElement>(en['composer.label']).value).toBe('second')
  })
})

describe('structured cards', () => {
  it('shows every card field and no action for a plain message of a channel that cannot convert', async () => {
    const scripted = port({
      getTimeline: () => Promise.resolve(ok(timeline({
        channel: channel({ canConvert: false }),
        messages: [
          message({ id: 'plain' }),
          message({ id: 'cfp', card: card({ act: 'cfp', priority: 'urgent', deadline: '2026-11-20' }) }),
          message({ id: 'low', card: card({ act: 'inform', priority: 'low' }) }),
          message({ id: 'norm', card: card({ act: 'award', priority: 'normal' }) }),
          message({ id: 'froze', card: card({ act: 'escalate', threadState: 'frozen', frozenReason: 'loop' }) }),
          message({ id: 'closed', card: card({ act: 'meeting', threadState: 'closed' }) }),
        ],
      }))),
    })
    await open(scripted)
    await screen.findByText(en['card.act.cfp'])
    expect(screen.getByText(en['card.priority.urgent'])).toBeTruthy()
    expect(screen.getByText(en['card.priority.low'])).toBeTruthy()
    expect(screen.queryByText(en['card.priority.normal'])).toBeNull()
    expect(screen.getByText(en['card.deadline'].replace('{date}', '2026-11-20'))).toBeTruthy()
    expect(screen.getByText(en['card.frozen'].replace('{reason}', 'loop'))).toBeTruthy()
    expect(screen.getByText(en['card.locked'].replace('{state}', en['card.state.frozen']))).toBeTruthy()
    expect(screen.getByText(en['card.locked'].replace('{state}', en['card.state.closed']))).toBeTruthy()
    expect(screen.getAllByRole('group').length).toBe(5)
    const frozenGroup = screen.getByRole('group', { name: en['action.group'].replace('{act}', en['card.act.escalate']) })
    for (const button of within(frozenGroup).getAllByRole('button')) expect((button as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('keyboard and long timelines', () => {
  const other = () => channel({ id: 'chan-2', name: 'Knowledge', scopeKind: 'project', projection: false, canConvert: false, members: [ME] })
  const third = () => channel({ id: 'chan-3', name: 'Support', scopeKind: 'project', projection: false, canConvert: false, members: [ME] })
  const rows = () => screen.getAllByRole('button').filter(node => node.getAttribute('aria-label')?.startsWith('Open '))

  async function openMany() {
    await open(port({ listChannels: () => Promise.resolve(ok(list({ channels: [channel(), other(), third()] }))) }))
  }

  it('keeps one tab stop in the channel list and moves it with arrow keys, Home, and End', async () => {
    await openMany()
    const nav = screen.getByRole('navigation', { name: en['panel'] })
    expect(rows().map(node => node.tabIndex)).toEqual([0, -1, -1])
    const list = nav.querySelector('ul')!
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(rows().map(node => node.tabIndex)).toEqual([-1, 0, -1])
    expect(document.activeElement).toBe(rows()[1])
    fireEvent.keyDown(list, { key: 'End' })
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows()[2])
    fireEvent.keyDown(list, { key: 'ArrowUp' })
    fireEvent.keyDown(list, { key: 'Home' })
    expect(document.activeElement).toBe(rows()[0])
    expect(rows()[0]?.getAttribute('aria-current')).toBe('true')
  })

  it('ignores modified and unrelated keys and keeps selection until a row is opened', async () => {
    await openMany()
    const list = screen.getByRole('navigation', { name: en['panel'] }).querySelector('ul')!
    fireEvent.keyDown(list, { key: 'ArrowDown', ctrlKey: true })
    fireEvent.keyDown(list, { key: 'ArrowDown', metaKey: true })
    fireEvent.keyDown(list, { key: 'ArrowDown', altKey: true })
    fireEvent.keyDown(list, { key: 'q' })
    expect(rows().map(node => node.tabIndex)).toEqual([0, -1, -1])
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    fireEvent.click(rows()[1]!)
    expect(rows()[1]?.getAttribute('aria-current')).toBe('true')
  })

  it('marks long timelines and leaves short ones alone', async () => {
    const many = Array.from({ length: 3 }, (_, index) => message({ id: `m${String(index)}`, content: `Line ${String(index)}` }))
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: many }))) })
    render(<SpaceChat port={scripted} t={makeTranslate(en)} longListThreshold={2} />)
    await screen.findByText('Line 2')
    expect(screen.getByRole('log').querySelector('ol')?.getAttribute('data-long')).toBe('true')
    cleanup()
    render(<SpaceChat port={scripted} t={makeTranslate(en)} longListThreshold={3} />)
    await screen.findByText('Line 2')
    expect(screen.getByRole('log').querySelector('ol')?.hasAttribute('data-long')).toBe(false)
  })

  it('rejects an invalid threshold and ships focus and long-list styles', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => render(<SpaceChat port={port()} t={makeTranslate(en)} longListThreshold={0} />)).toThrow(/positive integer/)
    quiet.mockRestore()
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/chat/SpaceChat.module.css'), 'utf8')
    expect(sheet).toMatch(/:focus-visible[^{]*\{[^}]*outline:[^;]*solid/)
    expect(sheet).toContain('content-visibility: auto')
    expect(sheet).toContain('@container (width <')
  })
})

/** Matches a work-session request whose `onSession` callback is any function. */
function withSession(prompt: string, label: string): ChatWorkReference {
  return { prompt, label, onSession: expect.any(Function) as ChatWorkReference['onSession'] }
}
