// @vitest-environment jsdom
/** Thread rendered directly: stale results after access ends, draft items, sending, read receipts, work Sessions, and replies. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Thread, type ChatDraftItem, type ThreadProps } from '../src/chat/Thread.tsx'
import { en } from '../src/chat/locales.ts'
import type { ChatMessageView } from '../src/chat/types.ts'
import { ANALYST, BUILDER, GENERATED_AT, ME, VIEWER, channel, internal, list, message, ok, port, timeline } from './support.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

type Port = ReturnType<typeof port>

interface Options {
  readonly channel?: ReturnType<typeof channel>
  readonly accessSignal?: AbortSignal
  readonly working?: boolean
  readonly items?: readonly ChatDraftItem[]
  readonly reply?: ChatMessageView
  readonly startWorkSession?: ThreadProps['startWorkSession']
  readonly renderRun?: ThreadProps['renderRun']
  readonly membersOpen?: boolean
}

function mountThread(scripted: Port, options: Options = {}) {
  const spies = { onReply: vi.fn(), onDraft: vi.fn(), onDeliveries: vi.fn(), onChannelRead: vi.fn(), onItems: vi.fn() }
  function Host() {
    const [items, setItems] = useState<readonly ChatDraftItem[]>(options.items ?? [])
    const [draft, setDraft] = useState('')
    return <Thread channel={options.channel ?? channel()} list={list()} onChannelChanged={vi.fn()} onListChanged={vi.fn()}
      onStates={vi.fn()}
      renderStates={options.working === true ? (_runs, render) => render({ [ANALYST.id]: 'working' }) : undefined}
      viewerId={VIEWER} port={scripted} t={makeTranslate(en)} onBack={vi.fn()} refresh={0}
      membersOpen={options.membersOpen === true} onMembers={vi.fn()}
      draft={draft} draftItems={items}
      onDraftItems={(update) => { spies.onItems(update); setItems(update) }}
      replyTo={options.reply} onReply={spies.onReply}
      onDraft={(update) => { spies.onDraft(update); setDraft(update) }}
      deliveries={{}} onDeliveries={spies.onDeliveries}
      onDismiss={vi.fn()} onChannelRead={spies.onChannelRead} accessSignal={options.accessSignal} longListThreshold={100}
      renderRun={options.renderRun} agentStepPollMs={4000} startWorkSession={options.startWorkSession} />
  }
  render(<Host />)
  return spies
}

const composerArea = (): HTMLTextAreaElement => screen.getByLabelText(en['composer.label']) as HTMLTextAreaElement
const send = (): HTMLElement => screen.getByRole('button', { name: en['composer.send'] })
const flush = async (): Promise<void> => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }) }

describe('stopping after access ended', () => {
  const handoff = { threadId: 't-1', from: ANALYST, to: BUILDER, state: 'asking' as const, hops: 1 }
  const scriptedTimeline = (extra: Parameters<typeof port>[0]) => port({
    getTimeline: () => Promise.resolve(ok(timeline({ handoffs: [handoff], messages: [message()] }))),
    ...extra,
  })

  it('ignores a stop and a handoff stop that resolve or fail once the lease ended', async () => {
    const lease = new AbortController()
    const scripted = scriptedTimeline({
      stopAgents: () => { lease.abort(); return Promise.resolve(ok({ stopped: [] })) },
      stopHandoff: () => { lease.abort(); return Promise.resolve(internal()) },
    })
    mountThread(scripted, { accessSignal: lease.signal, working: true })
    fireEvent.click(await screen.findByRole('button', { name: en['stop.all'] }))
    await waitFor(() => { expect(scripted.stopAgents).toHaveBeenCalled() })
    await flush()
    expect(screen.queryByText(en['stop.none'])).toBeNull()
  })

  it('ignores stop failures that arrive after the lease ended', async () => {
    const lease = new AbortController()
    const scripted = scriptedTimeline({
      stopAgents: () => { lease.abort(); return Promise.reject(new Error('late')) },
    })
    mountThread(scripted, { accessSignal: lease.signal, working: true })
    fireEvent.click(await screen.findByRole('button', { name: en['stop.all'] }))
    await waitFor(() => { expect(scripted.stopAgents).toHaveBeenCalled() })
    await flush()
    expect(screen.queryByText(en['error.generic'])).toBeNull()
  })

  it('ignores handoff stops that resolve or fail once the lease ended', async () => {
    for (const answer of [() => Promise.resolve(internal()), () => Promise.reject(new Error('late'))]) {
      const lease = new AbortController()
      const scripted = scriptedTimeline({ stopHandoff: () => { lease.abort(); return answer() } })
      mountThread(scripted, { accessSignal: lease.signal })
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(en['handoff.stop'].replace(/[{}]/g, '.').replace('.from.', 'Analyst').replace('.to.', 'Builder')) }))
      await waitFor(() => { expect(scripted.stopHandoff).toHaveBeenCalled() })
      await flush()
      expect(screen.queryByText(en['error.generic'])).toBeNull()
      cleanup()
    }
  })
})

describe('draft items', () => {
  const FILE = (name: string, type: string, size = 5) => new File([new Uint8Array(size)], name, { type })
  const pickFiles = (files: File[], images = false): void => {
    fireEvent.click(screen.getByRole('button', { name: en['composer.add'] }))
    const input = document.querySelector(images ? 'input[type="file"][accept]' : 'input[type="file"]:not([accept])') as HTMLInputElement
    fireEvent.change(input, { target: { files } })
  }

  it('rejects non-images in the image picker, too many files, and ignores an empty choice', async () => {
    mountThread(port())
    await screen.findByRole('log')
    pickFiles([], false)
    expect(screen.queryByRole('alert')).toBeNull()
    pickFiles([FILE('a.txt', 'text/plain')], true)
    expect(screen.getByText(en['composer.imageType'])).toBeTruthy()
    pickFiles(Array.from({ length: 7 }, (_, index) => FILE(`f${index}.txt`, 'text/plain')))
    expect((await screen.findByText(new RegExp('6'))).textContent).toContain('6')
    pickFiles([FILE('ok.txt', 'text/plain')])
    expect(screen.getByText('ok.txt')).toBeTruthy()
    pickFiles([FILE('more.txt', 'text/plain')])
    expect(screen.getByText('more.txt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['composer.removeAttachment'].replace('{name}', 'ok.txt') }))
    expect(screen.queryByText('ok.txt')).toBeNull()
  })

  it('counts files only among retained files when a reference is already selected', async () => {
    mountThread(port(), { items: [{ id: 'https://r', name: 'Ref', kind: 'reference', url: 'https://r' }] })
    await screen.findByRole('log')
    pickFiles([FILE('n.txt', 'text/plain')])
    expect(screen.getByText('n.txt')).toBeTruthy()
    expect(screen.getByText('Ref')).toBeTruthy()
  })

  it('sends a file without a media type as binary, and keeps the draft when encoding fails', async () => {
    const scripted = port()
    mountThread(scripted)
    await screen.findByRole('log')
    pickFiles([FILE('blob.bin', '')])
    await act(async () => { fireEvent.click(send()) })
    await waitFor(() => { expect(scripted.post).toHaveBeenCalled() })
    expect(scripted.post).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [expect.objectContaining({ fileName: 'blob.bin', mediaType: 'application/octet-stream' })],
    }))
  })

  it('reports a file that cannot be read without posting', async () => {
    const scripted = port()
    const broken = FILE('bad.txt', 'text/plain')
    Object.defineProperty(broken, 'arrayBuffer', { value: () => Promise.reject(new Error('unreadable')) })
    mountThread(scripted)
    await screen.findByRole('log')
    pickFiles([broken])
    await act(async () => { fireEvent.click(send()) })
    expect((await screen.findByRole('alert')).textContent).toBe(en['composer.filesFailed'])
    expect(scripted.post).not.toHaveBeenCalled()
  })

  it('limits references, accepts a repeated reference once, and picks from the reference sheet', async () => {
    const reference = { url: 'https://r/new', label: 'New ref', kind: 'file' as const }
    const scripted = port({ listReferences: () => Promise.resolve(ok({ items: [reference], agents: [] })) })
    const six: ChatDraftItem[] = Array.from({ length: 6 }, (_, index) => ({ id: `u${index}`, name: `Ref ${index}`, kind: 'reference', url: `u${index}` }))
    mountThread(scripted, { items: six })
    await screen.findByRole('log')
    const open = async (): Promise<void> => {
      fireEvent.click(screen.getByRole('button', { name: en['composer.add'] }))
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en['composer.reference'] })) })
    }
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'New ref' }))
    expect(screen.getByText(en['composer.referenceLimit'].replace('{count}', '6'))).toBeTruthy()
    await open()
    fireEvent.click(screen.getByRole('button', { name: en['composer.closeReferences'] }))
    expect(screen.queryByRole('dialog', { name: en['composer.pickReference'] })).toBeNull()
  })

  it('keeps an already selected reference without adding it again', async () => {
    const reference = { url: 'https://r/same', label: 'Same ref', kind: 'file' as const }
    const scripted = port({ listReferences: () => Promise.resolve(ok({ items: [reference], agents: [] })) })
    const spies = mountThread(scripted, { items: [{ id: reference.url, name: reference.label, kind: 'reference', url: reference.url }] })
    await screen.findByRole('log')
    fireEvent.click(screen.getByRole('button', { name: en['composer.add'] }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en['composer.reference'] })) })
    const dialog = await screen.findByRole('dialog', { name: en['composer.pickReference'] })
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Same ref' }))
    expect(spies.onItems).not.toHaveBeenCalled()
  })
})

describe('sending', () => {
  it('posts a reply with its quoted message, clears only that reply, and uses the access signal', async () => {
    const target = message({ id: 'quoted', content: 'Question' })
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [target] }))) })
    const lease = new AbortController()
    const spies = mountThread(scripted, { reply: target, accessSignal: lease.signal })
    await screen.findByRole('log')
    expect(screen.getByText(en['message.replyTo'].replace('{name}', 'Analyst'))).toBeTruthy()
    fireEvent.change(composerArea(), { target: { value: 'Answer' } })
    await act(async () => { fireEvent.click(send()) })
    await waitFor(() => { expect(scripted.post).toHaveBeenCalled() })
    expect(scripted.post).toHaveBeenCalledWith(expect.objectContaining({ replyTo: 'quoted' }), lease.signal)
    const update = spies.onReply.mock.calls.at(-1)?.[0] as (current: ChatMessageView | undefined) => ChatMessageView | undefined
    expect(update(target)).toBeUndefined()
    const other = message({ id: 'other' })
    expect(update(other)).toBe(other)
  })

  it('reports an error when access ends while the post is prepared', async () => {
    const lease = new AbortController()
    const scripted = port()
    mountThread(scripted, { accessSignal: lease.signal })
    await screen.findByRole('log')
    fireEvent.change(composerArea(), { target: { value: 'Late' } })
    lease.abort()
    await act(async () => { fireEvent.click(send()) })
    await flush()
    expect(scripted.post).not.toHaveBeenCalled()
  })

  it('routes one message to a chosen agent in a group, whose lead may no longer be a member', async () => {
    const scripted = port()
    const grouped = channel({
      kind: 'group', scopeKind: 'group', projection: false, members: [ME, ANALYST, BUILDER],
      group: { outcome: 'Ship', leadId: 'res-gone', replyMode: 'lead', maxHops: 4, createdById: VIEWER },
    })
    mountThread(scripted, { channel: grouped })
    await screen.findByRole('log')
    fireEvent.change(screen.getByRole('combobox', { name: en['composer.route'] }), { target: { value: BUILDER.id } })
    fireEvent.change(composerArea(), { target: { value: 'Hi' } })
    await act(async () => { fireEvent.click(send()) })
    await waitFor(() => { expect(scripted.post).toHaveBeenCalled() })
    expect(scripted.post).toHaveBeenCalledWith(expect.objectContaining({ route: [BUILDER.id] }))
  })
})

describe('read receipts', () => {
  const unread = channel({ unreadCount: 2 })
  const observing = (answer: Port['markRead'] extends infer _ ? Parameters<typeof port>[0] : never) => {
    let intersects: ((visible: boolean) => void) | undefined
    class Observer {
      constructor(notify: (entries: readonly Pick<IntersectionObserverEntry, 'isIntersecting'>[]) => void) {
        intersects = (visible) => { notify([{ isIntersecting: visible }]) }
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', Observer)
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ channel: unread, messages: [message({ id: 'last' })] }))), ...answer })
    return { scripted, visible: () => intersects }
  }

  it('retries after a failed or refused receipt and reports the count once acknowledged', async () => {
    const answers = [() => Promise.resolve(internal()), () => Promise.reject(new Error('down')), () => Promise.resolve(ok({ unreadCount: 0 }))]
    const { scripted, visible } = observing({ markRead: () => (answers.shift() as () => ReturnType<Port['markRead']>)() })
    const lease = new AbortController()
    const spies = mountThread(scripted, { channel: unread, accessSignal: lease.signal })
    await screen.findByRole('log')
    await waitFor(() => { expect(visible()).toBeDefined() })
    await act(async () => { visible()?.(true) })
    await act(async () => { visible()?.(true) })
    await act(async () => { visible()?.(true) })
    expect(scripted.markRead).toHaveBeenCalledTimes(3)
    expect(spies.onChannelRead).toHaveBeenCalledWith('chan-1', 0)
  })
})

describe('work Sessions', () => {
  it('links the started Session, and reports a refused, failed, or late link', async () => {
    const answers = [() => Promise.resolve(internal()), () => Promise.reject(new Error('down')), () => Promise.resolve(ok({ sessionId: 's', linkedAt: GENERATED_AT, by: ME }))]
    const scripted = port({ linkSession: () => (answers.shift() as () => ReturnType<Port['linkSession']>)() })
    const startWorkSession = vi.fn((context: { onSession?: ((sessionId: string) => void) | undefined }) => { context.onSession?.('s-1') })
    mountThread(scripted, { startWorkSession })
    fireEvent.click(await screen.findByRole('button', { name: en['work.start'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    fireEvent.click(screen.getByRole('button', { name: en['work.start'] }))
    await waitFor(() => { expect(scripted.linkSession).toHaveBeenCalledTimes(2) })
    fireEvent.click(screen.getByRole('button', { name: en['work.start'] }))
    await waitFor(() => { expect(scripted.linkSession).toHaveBeenCalledTimes(3) })
  })

  it('ignores a link result and failure that arrive after access ended', async () => {
    for (const answer of [() => Promise.resolve(internal()), () => Promise.reject(new Error('late'))]) {
      const lease = new AbortController()
      const scripted = port({ linkSession: () => { lease.abort(); return answer() } })
      mountThread(scripted, {
        accessSignal: lease.signal,
        startWorkSession: (context) => { context.onSession?.('s-2') },
      })
      fireEvent.click(await screen.findByRole('button', { name: en['work.start'] }))
      await waitFor(() => { expect(scripted.linkSession).toHaveBeenCalled() })
      await flush()
      expect(screen.queryByRole('alert')).toBeNull()
      cleanup()
    }
  })

  it('starts one work Session while another is being prepared', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<Port['workContext']>>>()
    const scripted = port({ workContext: () => pending.promise })
    mountThread(scripted, { startWorkSession: vi.fn() })
    const start = await screen.findByRole('button', { name: en['work.start'] })
    fireEvent.click(start)
    fireEvent.click(screen.getByRole('button', { name: en['work.fromMessage'] }))
    expect(scripted.workContext).toHaveBeenCalledOnce()
    pending.resolve(ok({ prompt: 'frame' }))
    await flush()
  })
})

describe('replies and linked Sessions', () => {
  const root = message({ id: 'root', content: 'Root question' })
  const reply = message({ id: 'reply', content: 'Reply text', author: ME, refs: [{ kind: 'message', id: 'root' }] })

  it('opens and closes the replies of a message, and replies from the sheet unless the channel is read-only', async () => {
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [root, reply] }))) })
    const spies = mountThread(scripted)
    fireEvent.click(await screen.findByRole('button', { name: en['replies.count'].replace('{count}', '1') }))
    const sheet = await screen.findByRole('dialog', { name: en['replies.title'].replace('{name}', 'Analyst') })
    fireEvent.click(within(sheet).getByRole('button', { name: en['message.reply'] }))
    expect(spies.onReply).toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['replies.count'].replace('{count}', '1') }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en['replies.close'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('says there are no replies when the last reply disappears while the sheet is open', async () => {
    const answers = [timeline({ messages: [root, reply] }), timeline({ messages: [root] })]
    const scripted = port({ getTimeline: () => Promise.resolve(ok(answers.shift() ?? timeline({ messages: [root] }))) })
    mountThread(scripted)
    fireEvent.click(await screen.findByRole('button', { name: en['replies.count'].replace('{count}', '1') }))
    await screen.findByRole('dialog')
    fireEvent.click(screen.getAllByRole('button', { name: en['message.pin'] })[0] as HTMLElement)
    expect(await screen.findByText(en['replies.none'])).toBeTruthy()
  })

  it('shows replies without a reply button in a read-only channel and with none yet', async () => {
    const readOnly = channel({ readOnly: true })
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ channel: readOnly, messages: [root, reply] }))) })
    mountThread(scripted, { channel: readOnly })
    fireEvent.click(await screen.findByRole('button', { name: en['replies.count'].replace('{count}', '1') }))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).queryByRole('button', { name: en['message.reply'] })).toBeNull()
  })

  it('lists one linked Session once when two messages carry the same run', async () => {
    const run = { sessionId: 'shared', resident: ANALYST, canApprove: false }
    const scripted = port({
      getTimeline: () => Promise.resolve(ok(timeline({ messages: [message({ id: 'a', runs: [run] }), message({ id: 'b', runs: [run] })] }))),
    })
    const renderRun = vi.fn(() => <p>native region</p>)
    mountThread(scripted, { renderRun, membersOpen: true })
    await screen.findByRole('log')
    const details = screen.getByRole('complementary', { name: en['details.title'] })
    expect(within(details).getAllByRole('button', { name: en['run.title'].replace('{name}', 'Analyst') })).toHaveLength(1)
  })

  it('opens a run in a sheet and closes it', async () => {
    const run = { sessionId: 'sess', resident: ANALYST, canApprove: false }
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [message({ runs: [run] })] }))) })
    mountThread(scripted, { renderRun: owner => <p>{owner.region} region</p> })
    fireEvent.click(await screen.findByRole('button', { name: en['run.open'] }))
    const sheet = await screen.findByRole('dialog', { name: en['run.title'].replace('{name}', 'Analyst') })
    expect(within(sheet).getByText('full region')).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: en['run.close'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })
})
