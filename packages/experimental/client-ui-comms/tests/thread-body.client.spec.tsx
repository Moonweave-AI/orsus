// @vitest-environment jsdom
/** Conversation header and message list: menus, handoff banners, waits, linked sessions, attachments and viewer state. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { ThreadBody, ThreadHeader, failureText, type ThreadBodyProps } from '../src/messages/Thread.tsx'
import { createDirectory, dayLabel } from '../src/messages/model.ts'
import { en } from '../src/messages/locales.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/messages/entities.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)
const NOW = 1_700_000_000_000

const person = (id: string, name: string, patch: Record<string, unknown> = {}): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind: 'agent', name, status: 'active', self: false, ...patch })

const dir = createDirectory([
  person('me', 'Chika', { kind: 'human', self: true }),
  person('h2', 'Alex', { kind: 'human', title: 'Designer' }),
  person('a1', 'Atlas'),
  person('a2', 'Nova'),
  person('a3', 'Echo'),
  person('a4', 'Sage', { paused: true }),
  person('a5', 'Oldie', { status: 'retired' }),
])

const group = (patch: Record<string, unknown> = {}): GroupEntity => ({
  id: EntityId('g1'), rev: 1, kind: 'group', name: 'Launch', members: ['me', 'h2', 'a1', 'a2'], lead: 'a1', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: 'me', ...patch,
})

const msg = (id: string, patch: Record<string, unknown> = {}): MessageEntity => ({
  id: EntityId(id), rev: 1, conv: 'g1', from: 'a1', at: NOW, text: `Text ${id}`, rx: {}, edited: false, deleted: false, card: false,
  ...patch,
}) as MessageEntity

const handoff = (threadId: string, state: string, patch: Record<string, unknown> = {}) =>
  ({ threadId, from: 'a1', to: 'a2', hops: 2, state, cap: 4, granted: 0, grantable: 0, ceiling: 8, ...patch })

function body(patch: Partial<ThreadBodyProps> = {}): ThreadBodyProps {
  const messages = patch.messages ?? []
  return {
    t, dir, self: 'me', group: group(), messages, all: messages, editing: undefined, needing: [], onOpenNeed: vi.fn(),
    onReact: vi.fn(), onPin: vi.fn(), onEdit: vi.fn(), onQuote: vi.fn(), onSaveEdit: vi.fn(), onCancelEdit: vi.fn(), onDelete: vi.fn(),
    onRestore: vi.fn(), onThread: vi.fn(), ...patch,
  }
}

const header = (patch: Record<string, unknown>) => (
  <ThreadHeader t={t} dir={dir} self="me" group={group(patch)} detailsOpen={false} onDetails={vi.fn()} pinned={0} onPins={vi.fn()} />
)

describe('conversation header', () => {
  it('keeps names and availability without repeating typing and approval prompts in the header', () => {
    const dm = { kind: 'dm', members: ['me', 'h2'] }
    const { rerender } = render(header(dm))
    expect(screen.getByText('Designer')).toBeTruthy()
    rerender(header({ ...dm, needs: true, attn: 'h2', typingAgents: ['h2'] }))
    expect(screen.getByText('Designer')).toBeTruthy()
    for (const status of [{ needs: true, attn: 'a1' }, { typingAgents: ['a1'] }]) {
      rerender(header({ ...dm, members: ['me', 'a1'], ...status }))
      const banner = screen.getByRole('banner')
      expect(banner.textContent).toContain('Atlas')
      expect(banner.textContent).not.toContain(en.thinking)
      expect(banner.textContent).not.toContain(en.waitingForYou)
    }
    expect(screen.getByRole('banner').textContent).not.toContain(en.online)
    rerender(header({ kind: 'dm', members: ['me', 'a4'], typingAgents: ['a4'] }))
    expect(screen.getByText(en.paused)).toBeTruthy()
    rerender(header({ kind: 'dm', members: ['me', 'a5'], readOnly: true }))
    expect(screen.getByText(en.retired)).toBeTruthy()
    expect(screen.getByRole('banner').textContent).not.toContain(en.online)
    rerender(header({ kind: 'dm', members: [] }))
    expect(screen.getByRole('banner').textContent).not.toContain(en.online)
  })
})

describe('a thread whose messages have not arrived', () => {
  it('shows that it is loading instead of saying that there are none', () => {
    const view = render(<ThreadBody {...body({ messages: [], pending: 'loading' })} />)
    expect(view.queryByText(en.noMessagesYet)).toBeNull()
    expect(view.getByRole('status', { name: en.loadingMessages })).toBeTruthy()
    view.rerender(<ThreadBody {...body({ messages: [], pending: 'failed' })} />)
    expect(view.queryByText(en.noMessagesYet)).toBeNull()
    view.rerender(<ThreadBody {...body({ messages: [] })} />)
    expect(view.getByText(en.noMessagesYet)).toBeTruthy()
  })
})

describe('calendar day dividers', () => {
  it('omits date dividers in empty threads and renders one divider per calendar day', () => {
    const empty = render(<ThreadBody {...body({ messages: [] })} />)
    expect(empty.queryByText(en.today)).toBeNull()
    expect(empty.queryByText(en.yesterday)).toBeNull()
    empty.unmount()

    const now = new Date()
    const todayMorning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 15).getTime()
    const todayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 30).getTime()
    const yesterdayAfternoon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 16, 0).getTime()
    const olderAt = new Date(now.getFullYear() - 1, 4, 10, 11, 0).getTime()
    const expectedOlder = dayLabel(t, olderAt, now.getTime())

    const view = render(<ThreadBody {...body({
      messages: [
        msg('old-1', { at: olderAt }),
        msg('yest-1', { at: yesterdayAfternoon }),
        msg('tod-1', { at: todayMorning }),
        msg('tod-2', { at: todayNoon }),
      ],
    })} />)
    expect(screen.getAllByText(expectedOlder)).toHaveLength(1)
    expect(screen.getAllByText(en.yesterday)).toHaveLength(1)
    expect(screen.getAllByText(en.today)).toHaveLength(1)
    view.unmount()
  })
})

describe('message right-click menu', () => {
  it('quotes, copies, and opens a task or work session from one message', () => {
    const written = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: written } })
    const onQuote = vi.fn()
    const onTask = vi.fn()
    const onStartSession = vi.fn()
    const onDelete = vi.fn()
    const messages = [msg('m1'), msg('gone', { deleted: true })]
    const view = render(<ThreadBody {...body({ messages, onQuote, onTask, onStartSession, onDelete, editing: undefined })} />)
    const open = () => { fireEvent.contextMenu(screen.getByText('Text m1')) }
    const choose = (name: string) => { open(); fireEvent.click(screen.getByRole('menuitem', { name })) }
    choose(en.quoteInComposer)
    expect(onQuote).toHaveBeenCalledWith('Text m1')
    choose(en.copyMessage)
    expect(written).toHaveBeenCalledWith('Text m1')
    choose(en.makeThisATask)
    expect(onTask).toHaveBeenCalledWith(messages[0])
    choose(en.startSessionFromHere)
    expect(onStartSession).toHaveBeenCalledWith(messages[0])
    choose(en.delete)
    expect(onDelete).toHaveBeenCalledWith('m1')

    // A removed message and a text field keep the browser's own menu.
    fireEvent.contextMenu(screen.getByText(en.messageDeletedAgentsThatAlready))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.contextMenu(view.container.querySelector('[data-thread-scroll]')!)
    expect(screen.queryByRole('menu')).toBeNull()

    view.rerender(<ThreadBody {...body({ messages, viewer: true, onTask, onStartSession })} />)
    open()
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en.copyMessage])
  })

  it('leaves an edit box to the browser menu, and saves or cancels the edit', () => {
    const onSaveEdit = vi.fn()
    const onCancelEdit = vi.fn()
    render(<ThreadBody {...body({ messages: [msg('m1', { from: 'me' })], editing: 'm1', onSaveEdit, onCancelEdit })} />)
    const box = screen.getByRole('textbox', { name: en.editMessage })
    fireEvent.contextMenu(box)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.change(box, { target: { value: 'Better' } })
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    expect(onSaveEdit).toHaveBeenCalledWith('m1', 'Better')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onCancelEdit).toHaveBeenCalled()
  })

  it('offers forwarding from the message toolbar, and pin, thread, edit and delete for the writer', () => {
    const onForward = vi.fn()
    const onPin = vi.fn()
    const onThread = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    const messages = [msg('m1', { from: 'me' })]
    render(<ThreadBody {...body({ messages, onForward, onPin, onThread, onEdit, onDelete })} />)
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: en.more }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    choose(en.forwardTo2)
    expect(onForward).toHaveBeenCalledWith(messages[0])
    choose(en.replyInThread)
    expect(onThread).toHaveBeenCalledWith('m1')
    choose(en.pinMessage)
    expect(onPin).toHaveBeenCalledWith(messages[0])
    choose(en.edit)
    expect(onEdit).toHaveBeenCalledWith('m1')
    choose(en.delete)
    expect(onDelete).toHaveBeenCalledWith('m1')
  })

  it('restores a removed message, except for a viewer of the Space', () => {
    const onRestore = vi.fn()
    const messages = [msg('gone', { deleted: true })]
    const view = render(<ThreadBody {...body({ messages, onRestore })} />)
    fireEvent.click(screen.getByRole('button', { name: en.undo }))
    expect(onRestore).toHaveBeenCalledWith('gone')
    view.rerender(<ThreadBody {...body({ messages, onRestore, viewer: true })} />)
    expect(screen.queryByRole('button', { name: en.undo })).toBeNull()
  })
})

describe('handoffs, waits and typing', () => {
  it('stops a running handoff and counts the other agents that wait', () => {
    const onStopHandoff = vi.fn()
    const onOpenNeed = vi.fn()
    const view = render(<ThreadBody {...body({
      group: group({ handoffs: [handoff('t1', 'working'), handoff('t2', 'asking')] }),
      needing: ['a1', 'a2'], onStopHandoff, onOpenNeed,
    })} />)
    fireEvent.click(screen.getAllByRole('button', { name: en.stopHandoff })[0]!)
    expect(onStopHandoff).toHaveBeenCalledWith('t1')
    expect(screen.getByRole('button', { name: /Atlas/ }).textContent).toContain('1')
    view.rerender(<ThreadBody {...body({ group: group({ handoffs: [handoff('t1', 'working')] }) })} />)
    expect(screen.queryByRole('button', { name: en.stopHandoff })).toBeNull()
  })

  it('confirms allowing more handoffs once the record shows it', () => {
    const onAllowHandoffs = vi.fn()
    const capped = handoff('t1', 'capped', { grantable: 2 })
    const view = render(<ThreadBody {...body({ group: group({ handoffs: [capped] }), onAllowHandoffs })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Allow 2 more' }))
    expect(onAllowHandoffs).toHaveBeenCalledWith('t1')
    view.rerender(<ThreadBody {...body({ group: group({ handoffs: [handoff('t1', 'done', { granted: 2 })] }) })} />)
    expect(screen.getByText(en.handoffsAllowed.replace('{count}', '2'))).toBeTruthy()
  })

  it('confirms taking a capped thread over', () => {
    const onStopHandoff = vi.fn()
    const view = render(<ThreadBody {...body({ group: group({ handoffs: [handoff('t1', 'capped', { cap: 8 })] }), onStopHandoff })} />)
    expect(screen.getByText(en.handoffAtCeiling.replace('{cap}', '8'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.takeOver }))
    expect(onStopHandoff).toHaveBeenCalledWith('t1')
    view.rerender(<ThreadBody {...body({ group: group({ handoffs: [handoff('t1', 'stopped')] }) })} />)
    expect(screen.getByText(en.handoffTaken)).toBeTruthy()
  })

  it('names who is thinking, leaving out the viewer and agents already streaming text', () => {
    const activity = (agentId: string, patch: Record<string, unknown>) => ({ agentId, phase: 'idle', updatedAt: NOW, ...patch })
    render(<ThreadBody {...body({
      group: group({
        typingAgents: ['me', 'a1', 'a2', 'a3', 'h2'],
        liveActivities: [
          activity('me', { phase: 'streaming' }),
          activity('a1', { phase: 'planning' }),
          activity('a2', { partialText: 'Half a sentence' }),
          activity('a3', { partialText: '' }),
        ],
      }),
    })} />)
    expect(screen.getByTestId('typing-indicator').textContent).toContain('Echo, Alex')
    expect(screen.getAllByTestId('live-stream-bubble')).toHaveLength(2)
  })

  it('links the thing a direct message waits for to the Inbox', () => {
    const view = render(<ThreadBody {...body({ directNeed: { agent: 'a1', title: 'Approve the send' } })} />)
    expect(screen.getByRole('link').textContent).toContain('Approve the send')
    view.rerender(<ThreadBody {...body({ directNeed: { agent: 'a1', title: undefined } })} />)
    expect(screen.getByRole('link').textContent).toContain(en.waitingForYou)
  })
})

describe('message content', () => {
  it('opens a shared excerpt from its full title and preserves the native copy menu', () => {
    const title = 'Long project name '.repeat(30).trim()
    const excerpt = title + '\n\nuser\n' + 'unbroken'.repeat(80)
    const refs = [{ kind: 'session', id: 'one', excerpt }, { kind: 'session', id: 'unavailable' }]
    const view = render(<ThreadBody {...body({ messages: [msg('m1', { from: 'me', refs })] })} />)
    const details = view.container.querySelector('details')!
    const summary = details.querySelector('summary')!
    expect(summary.textContent).toBe(title)
    expect(summary.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2)
    expect(screen.getByTitle(title).closest('summary')).toBe(summary)
    expect(screen.getByText(en['entity.sessionFallback']).closest('summary')).toBeNull()
    expect(details.open).toBe(false)
    summary.focus()
    expect(document.activeElement).toBe(summary)
    fireEvent.click(summary)
    expect(details.open).toBe(true)
    expect(details.lastElementChild?.textContent).toBe(excerpt.slice(title.length + 2))
    fireEvent.contextMenu(details.lastElementChild!)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(summary)
    expect(details.open).toBe(false)
  })

  it('keeps one toolbar beside the sender text as a legacy quote expands', () => {
    const onPin = vi.fn()
    const legacy = 'user\nQuestion\n\nassistant\nQuoted wording'
    const refs = [{ kind: 'session', id: 'one', excerpt: 'Title\n\n' + legacy }]
    const messages = [msg('m1', { from: 'me', text: 'See this', refs })]
    const view = render(<ThreadBody {...body({ messages, onPin })} />)
    const details = view.container.querySelector('details')!
    const lead = details.previousElementSibling!
    const more = screen.getByRole('button', { name: en.more })
    expect(lead.contains(screen.getByText('See this'))).toBe(true)
    expect(lead.contains(more)).toBe(true)
    fireEvent.click(details.querySelector('summary')!)
    expect(screen.getByText(en.excerptUser)).toBeTruthy()
    expect(screen.getByText(en.excerptAssistant)).toBeTruthy()
    expect(screen.getByText('Quoted wording')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.excerptOriginal }))
    expect(details.lastElementChild?.firstElementChild?.textContent).toBe('Title\n\n' + legacy)
    fireEvent.click(screen.getByRole('button', { name: en.excerptFormatted }))
    expect(screen.getByText(en.excerptAssistant)).toBeTruthy()
    more.focus()
    expect(document.activeElement).toBe(more)
    fireEvent.click(more)
    fireEvent.click(screen.getByRole('menuitem', { name: en.pinMessage }))
    expect(onPin).toHaveBeenCalledWith(messages[0])
    expect(details.open).toBe(true)
  })

  it('does not reinterpret incomplete, multiline or invalidly indexed excerpts as old single exchanges', () => {
    const pair = 'user\nAsk\n\nassistant\nRespond'
    const refs = [
      { kind: 'session', id: 'a', excerpt: pair },
      { kind: 'session', id: 'b', excerpt: 'Title\n\n' + pair + '\nmore' },
      { kind: 'session', id: 'c', excerpt: 'Title\n\n' + pair, excerptRoleOffsets: [2] },
      { kind: 'session', id: 'd', excerpt: 'Title\n\nuser\nAsk\n\nassistant\n  ' },
    ]
    const view = render(<ThreadBody {...body({ messages: [msg('m1', { refs })] })} />)
    const excerpts = [...view.container.querySelectorAll('details')].map(el => el.lastElementChild?.textContent)
    expect(excerpts).toEqual([pair, pair + '\nmore', pair, 'user\nAsk\n\nassistant\n  '])
    expect(screen.queryByText(en.excerptOriginal)).toBeNull()
  })

  it('localizes only indexed turns and leaves pasted role lines inside the original body', () => {
    const title = 'Project 🌙'
    const pasted = 'First paragraph\n\nassistant\nThis line was pasted by the user'
    const excerpt = title + '\n\nuser\n' + pasted + '\n\nassistant\nActual answer'
    const excerptRoleOffsets = [title.length + 2, excerpt.lastIndexOf('assistant')]
    const refs = [
      { kind: 'session', id: 'one', excerpt, excerptRoleOffsets },
      { kind: 'session', id: 'two', excerpt: 'assistant\nUntitled', excerptRoleOffsets: [0] },
      { kind: 'session', id: 'bad', excerpt, excerptRoleOffsets: [title.length + 2, 1] },
    ]
    const view = render(<ThreadBody {...body({ messages: [msg('m1', { refs })] })} />)
    const [shared, untitled, invalid] = view.container.querySelectorAll('details')
    expect(shared?.querySelector('summary')?.textContent).toBe(title)
    expect(shared?.lastElementChild?.textContent).toBe(en.excerptUser + pasted + en.excerptAssistant + 'Actual answer')
    expect(untitled?.querySelector('summary')?.textContent).toBe(en['entity.sessionFallback'])
    expect(untitled?.lastElementChild?.textContent).toBe(en.excerptAssistant + 'Untitled')
    expect(invalid?.lastElementChild?.textContent).toBe(excerpt.slice(title.length + 2))
  })

  it('shows linked work sessions, documents, references, files and the act of a handoff', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<ThreadBody {...body({
      group: group({ sessionLinks: [{ sessionId: 'ses-1' }, { sessionId: 'resident-a1' }, { sessionId: ' ' }] }),
      messages: [
        msg('m1', {
          text: 'See [the site](https://example.com)',
          handoff: { envelopeId: 'e', act: 'request' },
          files: [{ name: 'old.txt', mediaType: 'text/plain' }],
          refs: [{ kind: 'page', id: 'p1' }, { kind: 'task', id: 'T-1' }, { kind: 'task', id: ' ' }],
          traceSteps: [{ tool: 'read_file' }],
        }),
        msg('m2', { handoff: { envelopeId: 'f', to: 'a2' }, attachments: [{ id: 'x', name: 'big.pdf', size: 2048 }] }),
        msg('m3', { handoff: { envelopeId: 'g', from: 'a1' } }),
        msg('m4', {
          from: 'me',
          text: 'Ran it',
          runs: [{ resident: 'a1', sessionId: 'ses-2' }],
          attachments: [{ id: 'u-att', name: 'user-spec.md', size: 1024 }],
          refs: [{ kind: 'task', id: 'T-9' }],
        }),
      ],
    })} />)
    expect(screen.getAllByText(en.linkedSession)).toHaveLength(1)
    expect(screen.getByText(en['busAct.request'])).toBeTruthy()
    expect(screen.getByText('old.txt')).toBeTruthy()
    expect(screen.getByText('text/plain')).toBeTruthy()
    expect(screen.getByText('big.pdf')).toBeTruthy()
    expect(screen.getByText('2.0 KB')).toBeTruthy()
    expect(screen.getByText('user-spec.md')).toBeTruthy()
    expect(screen.getByText('1.0 KB')).toBeTruthy()
    expect(document.querySelectorAll('[data-attachment-card]')).toHaveLength(3)
    fireEvent.click(screen.getByRole('link', { name: 'the site' }))
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer')
  })

  it('draws date dividers across days and aligns reactions with the thread reply pill', () => {
    const onThread = vi.fn()
    const onReact = vi.fn()
    const dayOne = new Date(2026, 11, 20, 10, 0, 0).getTime()
    const dayTwo = new Date(2026, 11, 21, 14, 30, 0).getTime()
    const parent = msg('m1', { at: dayOne, rx: { '👍': ['me'] } })
    const reply = msg('r1', { at: dayTwo, replyTo: 'm1', text: 'Done' })
    const second = msg('m2', { from: 'me', at: dayTwo, text: 'Thanks' })
    render(<ThreadBody {...body({
      messages: [parent, second],
      all: [parent, reply, second],
      onThread,
      onReact,
    })} />)
    // Two distinct local days produce two date dividers.
    expect(screen.getByText(dayLabel(t, dayOne))).toBeTruthy()
    expect(screen.getByText(dayLabel(t, dayTwo))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /1 reply/ }))
    expect(onThread).toHaveBeenCalledWith('m1')
  })

  it('gives an external link and a local path to the page when it takes them', () => {
    const onOpenExternalUrl = vi.fn()
    const onOpenLocalFile = vi.fn()
    render(<ThreadBody {...body({
      messages: [msg('m1', { text: '[web](https://example.com) and [notes](/tmp/notes.md)' })],
      onOpenExternalUrl, onOpenLocalFile,
    })} />)
    fireEvent.click(screen.getByRole('link', { name: 'web' }))
    expect(onOpenExternalUrl).toHaveBeenCalledWith('https://example.com')
    fireEvent.click(screen.getByText('notes'))
    expect(onOpenLocalFile).toHaveBeenCalledWith('/tmp/notes.md')
  })

  it('loads earlier messages on request, and shows all of them to reach a highlighted one', () => {
    const messages = Array.from({ length: 201 }, (_, index) => msg(`m${index}`, { from: 'me' }))
    const view = render(<ThreadBody {...body({ messages })} />)
    expect(screen.queryByText('Text m0')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.loadEarlier }))
    // All 201 are part of the thread now; without a layout only the newest are drawn.
    expect(screen.queryByRole('button', { name: en.loadEarlier })).toBeNull()
    expect(screen.getByText('Text m200').closest('[data-window-row]')?.getAttribute('aria-setsize')).toBe('201')
    view.unmount()
    render(<ThreadBody {...body({ messages, highlightedMessageId: 'm0' })} />)
    expect(screen.getByText('Text m0').closest('[data-mid]')?.getAttribute('data-highlighted')).toBe('true')
  })

  it('places each waiting step under the message that asks for it, and the rest at the end', async () => {
    const step = (stepId: string, status = 'input-required') => ({
      stepId, title: `Gate ${stepId}`, assigneeKind: 'human', assigneeId: 'h2', objective: 'o', status, dependsOn: [],
    })
    const onRespondCollabStep = vi.fn()
    render(<ThreadBody {...body({
      group: group({ activeWave: { waveId: 'w', status: 'input-required', steps: [step('s1'), step('s2'), step('s3')], updatedAt: NOW } }),
      messages: [
        msg('m1', { refs: [{ kind: 'task', id: 'elicitation:w:s1' }, { kind: 'task', id: 'elicitation:s1' }] }),
        msg('m2', { refs: [{ kind: 'task', id: 'T-2' }, { kind: 'task', id: 'elicitation:s2' }] }),
        msg('m3'),
      ],
      onRespondCollabStep,
    })} />)
    const gates = screen.getAllByRole('region', { name: /Gate s/ })
    expect(gates).toHaveLength(3)
    const order = (node: Node, after: Node) => (node.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    expect(order(gates[0]!, screen.getByText('Text m2'))).toBe(true)
    expect(order(screen.getByText('Text m3'), gates[2]!)).toBe(true)
    fireEvent.click(screen.getAllByRole('button', { name: en['elicitation.confirm'] })[2]!)
    await waitFor(() => { expect(onRespondCollabStep).toHaveBeenCalledWith({ waveId: 'w', stepId: 's3', verdict: 'confirm' }) })
  })
})

describe('failure text', () => {
  it('words each refusal the workspace can return, preferring its own detail', () => {
    const text = (key: string, params?: Record<string, string>, status: 'invalid' | 'refused' = 'refused') =>
      failureText(t, { ok: false, status, reason: { key, ...(params === undefined ? {} : { params }) } })
    expect(text('group.dm-self')).toBe(en['err.dmSelf'])
    expect(text('group.not-a-group')).toBe(en['err.notAGroup'])
    expect(text('group.inactive-person')).toBe(en['err.inactivePerson'])
    expect(text('group.already-member')).toBe(en['err.alreadyMember'])
    expect(text('chat.members-invalid')).toBe(en['err.membersInvalid'])
    expect(text('chat.members-invalid', { detail: ' Seven is too many ' })).toBe('Seven is too many')
    expect(text('chat.delivery-failed')).toBe(en['err.deliveryFailed'])
    expect(text('chat.delivery-failed', { message: 'Offline' })).toContain('Offline')
    expect(text('act.invalid-input')).toBe(en.theInputIsNotValid)
    expect(text('act.invalid-input', { detail: 'name' })).toContain('name')
    expect(text('other', { detail: '  ', message: 'Plain words' })).toBe('Plain words')
    expect(text('other', { detail: '  ', message: ' ' })).toBe(en.thisActionWasRefused)
  })
})
