// @vitest-environment jsdom
/** Comprehensive branch and interaction tests for the Messages page components and helpers. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/messages/entities.ts'
import { en } from '../src/messages/locales.ts'
import { countText, createDirectory, dmPeer, leadOf, reactionsOf, repliesOf } from '../src/messages/model.ts'
import { ConvFace } from '../src/messages/Faces.tsx'
import { Details } from '../src/messages/Details.tsx'
import { Rail } from '../src/messages/Rail.tsx'
import { DeleteDialog, EditBox, MsgActions, MsgMarks, ReactPicker, Reactions, ThreadPanel } from '../src/messages/Msgx.tsx'
import { AddMember, GroupSettings, LeadDialog, RemoveDialog, SearchBar } from '../src/messages/Flows.tsx'
import { NewSheet } from '../src/messages/NewSheet.tsx'
import { ThreadBody, ThreadComposer, ThreadHeader, failureText } from '../src/messages/Thread.tsx'
import { MessagesPage } from '../src/messages/MessagesPage.tsx'
import type { ActFn, ActOutcome, UseKindView } from '../src/messages/types.ts'

// jsdom has no CSS.escape, which react-aria's Select popover calls.
if (typeof globalThis.CSS === 'undefined') {
  Object.defineProperty(globalThis, 'CSS', { value: { escape: (value: string) => value }, configurable: true })
}

afterEach(cleanup)

const t = makeTranslate(en)
const NOW = 1_700_000_000_000

it('words one agent or member in the singular', () => {
  expect([0, 1, 2].map(count => countText(t, 'count.agents', count))).toEqual(['0 agents', '1 agent', '2 agents'])
  expect([0, 1, 2].map(count => countText(t, 'count.members', count))).toEqual(['0 members', '1 member', '2 members'])
})

const person = (id: string, name: string, kind: PersonEntity['kind'] = 'agent', self = false): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind, name, status: 'active', self })

const group = (id: string, patch: Record<string, unknown> = {}): GroupEntity => ({
  id: EntityId(id), rev: 1, kind: 'group', name: `Group ${id}`, members: ['me', 'a1'],
  lead: 'a1', sec: 'groups', unread: 0, needs: false, readOnly: false, trashed: false, by: 'me',
  left: [], muted: false,
  ...patch,
})

const msg = (id: string, conv: string, patch: Record<string, unknown> = {}): MessageEntity => ({
  id: EntityId(id), rev: 1, conv, from: 'a1', at: NOW, text: `Text ${id}`,
  rx: {}, edited: false, deleted: false, card: false,
  ...patch,
} as MessageEntity)

const PEOPLE: readonly PersonEntity[] = [
  person('me', 'Chika', 'human', true),
  person('h2', 'Alex', 'human'),
  person('a1', 'Atlas', 'agent'),
  person('a2', 'Nova', 'agent'),
  person('a3', 'Echo', 'agent'),
  person('a4', 'Kira', 'agent'),
  person('a5', 'Orion', 'agent'),
  person('a6', 'Vega', 'agent'),
]

const dir = createDirectory(PEOPLE)

function hookOf<T extends { readonly id: EntityId; readonly rev: number }>(items: readonly T[], status: 'ready' | 'error' | 'loading' = 'ready'): UseKindView<T> {
  const view = { status, refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) }
  return <S,>(select: (v: typeof view) => S): S => select(view)
}

describe('messages model and faces', () => {
  it('covers directory fallbacks, dmPeer, leadOf, repliesOf, reactionsOf, and ConvFace', () => {
    expect(dir.name('missing')).toBe('missing')
    expect(dmPeer(group('d1', { kind: 'dm', members: ['me'] }), 'me')).toBe('me')
    expect(leadOf(group('g1', { lead: undefined, members: ['a1'] }))).toBe('a1')
    expect(leadOf(group('g2', { lead: undefined, members: [] }))).toBe('')
    const r1 = msg('r1', 'g1', { replyTo: 'm1', at: NOW + 2000 })
    const r2 = msg('r2', 'g1', { replyTo: 'm1', at: NOW + 1000 })
    expect(repliesOf([r1, r2], 'm1').map(r => r.id)).toEqual(['r2', 'r1'])
    expect(reactionsOf(msg('m1', 'g1', { rx: { '👍': ['me'], '✅': [] } }))).toEqual([['👍', ['me']]])

    render(
      <>
        <ConvFace group={group('d-need', { kind: 'dm', members: ['me', 'a1'], needs: true, attn: 'a1' })} dir={dir} self="me" />
        <ConvFace group={group('d-empty', { kind: 'dm', members: [] })} dir={dir} self="me" />
        <ConvFace group={group('g-self', { kind: 'group', members: ['me'] })} dir={dir} self="me" />
        <ConvFace group={group('g-one', { kind: 'group', members: ['me', 'a1'] })} dir={dir} self="me" />
      </>,
    )
    expect(screen.getAllByText('C').length).toBeGreaterThan(0)
  })
})

describe('presence dot of a direct message', () => {
  it('shows reported waiting, thinking, and paused states without inventing online presence', () => {
    const people: PersonEntity[] = [
      { id: EntityId('active'), rev: 1, kind: 'agent', name: 'active', status: 'active', self: false },
      { id: EntityId('held'), rev: 1, kind: 'agent', name: 'held', status: 'active', self: false, paused: true },
      { id: EntityId('retired'), rev: 1, kind: 'agent', name: 'retired', status: 'retired', self: false },
    ]
    const testDir = createDirectory(people)
    const { container } = render(
      <>
        <div id="active">
          <ConvFace group={group('dm-active', { kind: 'dm', members: ['me', 'active'] })} dir={testDir} self="me" />
        </div>
        <div id="thinking">
          <ConvFace group={group('dm-thinking', { kind: 'dm', members: ['me', 'active'], typingAgents: ['active'] })} dir={testDir} self="me" />
        </div>
        <div id="held">
          <ConvFace group={group('dm-held', { kind: 'dm', members: ['me', 'held'] })} dir={testDir} self="me" />
        </div>
        <div id="retired">
          <ConvFace group={group('dm-retired', { kind: 'dm', members: ['me', 'retired'], readOnly: true })} dir={testDir} self="me" />
        </div>
      </>,
    )
    expect(container.querySelector('#active [data-k="agent"]')?.getAttribute('data-online') ?? null).toBeNull()
    expect(container.querySelector('#active [role="img"]')).toBeNull()
    expect(container.querySelector('#thinking [data-k="agent"]')?.getAttribute('data-act')).toBe('thinking')
    expect(container.querySelector('#held [data-k="agent"]')?.getAttribute('data-act')).toBe('paused')
    expect(container.querySelector('#retired [data-k="agent"]')?.getAttribute('data-online') ?? null).toBeNull()
    expect(container.querySelector('#retired [role="img"]')).toBeNull()
  })
})

describe('Details, Rail, and Msgx', () => {
  it('renders Details for DM agent, DM human, DM empty, full group, pins, and member menu close', () => {
    const onUnpin = vi.fn()
    const base = {
      t, dir, self: 'me', pins: [], onClose: vi.fn(), onEditOutcome: vi.fn(), onInvite: vi.fn(),
      onMakeLead: vi.fn(), onRemove: vi.fn(), onUnpin, onLeave: vi.fn(),
      onSearch: vi.fn(), onMute: vi.fn(), onHide: vi.fn(), sessions: [],
    }
    const { rerender } = render(<Details {...base} group={group('dm1', { kind: 'dm', members: ['me', 'a1'] })} />)
    expect(screen.getAllByText('Agent').length).toBeGreaterThan(0)

    rerender(<Details {...base} group={group('dm2', { kind: 'dm', members: ['me', 'h2'] })} />)
    expect(screen.getAllByText('Member').length).toBeGreaterThan(0)

    rerender(<Details {...base} group={group('dm3', { kind: 'dm', members: [] })} />)
    expect(screen.getByText('Details')).toBeTruthy()

    rerender(<Details {...base} group={group('g-one-agent', { members: ['me', 'a1'] })} />)

    const pinnedMsg = msg('p1', 'g1', { pinnedBy: 'me', text: 'Pinned note' })
    rerender(
      <Details {...base} pins={[pinnedMsg]} group={group('g1', {
        outcome: '', members: ['me', 'h2', 'a1', 'a2', 'a3', 'a4'], humanLead: 'me',
      })} />,
    )
    expect(screen.getByRole('button', { name: en.fullRemoveOneFirst })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }))
    expect(onUnpin).toHaveBeenCalledWith(pinnedMsg)

    const actionsBtn = screen.getByRole('button', { name: 'Actions for Atlas' })
    fireEvent.click(actionsBtn)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.click(actionsBtn)
    fireEvent.click(actionsBtn)
  })

  it('covers Rail sections, collapsed state, previews, section toggle, and keyboard walk', () => {
    const groups: GroupEntity[] = [
      group('n1', { sec: 'needs', needs: true, attn: 'a1' }),
      group('p1', { sec: 'pinned', readOnly: true }),
      group('g1', { sec: 'groups' }),
      group('d1', { kind: 'dm', sec: 'direct', members: ['me', 'a1'] }),
      group('h1', { sec: 'hidden' }),
    ]
    const { rerender } = render(
      <Rail t={t} dir={dir} self="me" groups={groups} lastByConv={new Map()} selected="n1"
        onSelect={vi.fn()} onNew={vi.fn()} query="" onQuery={vi.fn()} collapsed={false} onToggle={vi.fn()} onTogglePin={vi.fn()} />,
    )
    expect(screen.getByText('Read-only history')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Hidden/ }))
    const rows = screen.getAllByRole('button', { name: /Group|Atlas/ })
    const firstRow = rows[0] as HTMLElement
    firstRow.focus()
    fireEvent.keyDown(firstRow, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' })
    fireEvent.keyDown(firstRow, { key: 'a' })

    rerender(
      <Rail t={t} dir={dir} self="me" groups={groups} lastByConv={new Map()} selected="n1"
        onSelect={vi.fn()} onNew={vi.fn()} query="" onQuery={vi.fn()} collapsed onToggle={vi.fn()} onTogglePin={vi.fn()} />,
    )
    expect(screen.getByRole('button', { name: 'Expand conversations' })).toBeTruthy()
  })

  it('covers Msgx reactions, picker Escape, card actions, edited marks, EditBox, DeleteDialog, and ThreadPanel', () => {
    const onToggle = vi.fn()
    const onClose = vi.fn()
    const onSave = vi.fn()
    const onCancel = vi.fn()
    const onReply = vi.fn()
    render(
      <>
        <Reactions t={t} dir={dir} self="me" message={msg('m1', 'g1', { rx: { '👍': ['me', 'a1'] } })} replies={[]}
          onToggle={onToggle} onOpenThread={vi.fn()} />
        <ReactPicker t={t} onPick={vi.fn()} onClose={onClose} />
        <MsgActions t={t} message={msg('m2', 'g1', { card: true })} mine onReact={vi.fn()} onThread={vi.fn()}
          onPin={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />
        <MsgActions t={t} message={msg('m3', 'g1')} mine onReact={vi.fn()} onThread={vi.fn()}
          onPin={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />
        <MsgMarks t={t} dir={dir} message={msg('m4', 'g1', { edited: true })} />
        <EditBox t={t} initial="Hello" onSave={onSave} onCancel={onCancel} />
        <DeleteDialog t={t} who="Atlas" replyCount={2} pinned onConfirm={vi.fn()} onClose={vi.fn()} />
        <ThreadPanel t={t} dir={dir} parent={undefined} replies={[]} onReply={onReply} onClose={vi.fn()} />
      </>,
    )
    fireEvent.click(screen.getAllByRole('button', { name: /👍/ })[0] as HTMLElement)
    expect(onToggle).toHaveBeenCalledWith('👍')

    const picker = screen.getByRole('dialog', { name: 'Add reaction' })
    fireEvent.keyDown(picker, { key: 'a' })
    fireEvent.keyDown(picker, { key: 'Escape', keyCode: 229 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(picker, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()

    // Open and close overflow menu on m3
    const moreBtn = screen.getAllByRole('button', { name: 'More' }).at(-1) as HTMLElement
    fireEvent.click(moreBtn)
    fireEvent.mouseDown(document.body)
    fireEvent.pointerDown(document.body)
    if (screen.queryByRole('menu') === null) fireEvent.click(moreBtn)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    // EditBox: Ctrl+Enter when empty, Meta+Enter when filled, Escape, unrelated key
    const editArea = screen.getByRole('textbox', { name: 'Edit message' })
    fireEvent.change(editArea, { target: { value: '   ' } })
    fireEvent.keyDown(editArea, { key: 'Enter', ctrlKey: true })
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.change(editArea, { target: { value: 'Updated' } })
    // Keys that belong to an input method neither save nor cancel.
    fireEvent.keyDown(editArea, { key: 'Enter', metaKey: true, keyCode: 229 })
    fireEvent.keyDown(editArea, { key: 'Escape', keyCode: 229 })
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.keyDown(editArea, { key: 'a' })
    fireEvent.keyDown(editArea, { key: 'Enter', metaKey: true })
    expect(onSave).toHaveBeenCalledWith('Updated')
    fireEvent.keyDown(editArea, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledOnce()

    // ThreadPanel: empty Enter and non-Enter
    const replyInput = screen.getByRole('textbox', { name: 'Reply in thread' })
    fireEvent.keyDown(replyInput, { key: 'a' })
    fireEvent.change(replyInput, { target: { value: 'ni' } })
    fireEvent.keyDown(replyInput, { key: 'Enter', keyCode: 229 })
    expect(onReply).not.toHaveBeenCalled()
    fireEvent.change(replyInput, { target: { value: '' } })
    fireEvent.keyDown(replyInput, { key: 'Enter' })
    expect(onReply).not.toHaveBeenCalled()

    cleanup()
    render(
      <ThreadPanel t={t} dir={dir} parent={msg('p1', 'g1')}
        replies={[msg('r1', 'g1', { replyTo: 'p1', deleted: true })]} onReply={onReply} onClose={vi.fn()} />,
    )
    expect(screen.getByText('Message deleted')).toBeTruthy()
  })
})

describe('Flows and NewSheet', () => {
  it('covers AddMember, RemoveDialog last agent, LeadDialog, GroupSettings validation, and SearchBar', () => {
    const onClose = vi.fn()
    const onConfirm = vi.fn()
    const onApply = vi.fn()
    const onSave = vi.fn()

    const { rerender } = render(
      <AddMember t={t} dir={dir} group={group('g1', { members: ['me', 'h2', 'a1', 'a2', 'a3', 'a4'] })}
        note="Invite failed" onInvite={vi.fn()} onClose={onClose} />,
    )
    expect(screen.getByText('Invite failed')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()

    rerender(<RemoveDialog t={t} busy={0} dir={dir} group={group('g1', { members: ['me', 'a1'] })} who="a1" onConfirm={onConfirm} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(onConfirm).not.toHaveBeenCalled()

    rerender(<LeadDialog t={t} dir={dir} group={group('g1', { lead: undefined, members: ['a1'] })} initial="a1" onApply={onApply} onClose={vi.fn()} />)
    // Trigger Dialog onSubmit while pick === current
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
    expect(onApply).not.toHaveBeenCalled()

    rerender(<LeadDialog t={t} dir={dir} group={group('g1', { lead: undefined, members: [] })} initial="" onApply={onApply} onClose={vi.fn()} />)

    rerender(
      <GroupSettings t={t} dir={dir} self="me" group={group('g1', { lead: undefined, members: ['me', 'a1', 'a2'], by: 'other' })}
        takenNames={['taken']} onSave={onSave} onLeave={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()} />,
    )
    const nameInput = screen.getByRole('textbox', { name: 'Group name' })
    fireEvent.change(nameInput, { target: { value: '' } })
    fireEvent.change(nameInput, { target: { value: 'Taken' } })
    fireEvent.change(nameInput, { target: { value: 'a'.repeat(61) } })
    fireEvent.change(nameInput, { target: { value: 'Group g1' } })
    // Change lead only and save
    fireEvent.click(screen.getByRole('button', { name: /Lead agent/i }))
    fireEvent.click(screen.getByRole('option', { name: /Nova/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Save\s*Ctrl\+Enter$/ }))
    expect(onSave).toHaveBeenCalledWith({ lead: 'a2' })

    rerender(
      <GroupSettings t={t} dir={dir} self="me" group={group('g1', { lead: undefined, members: [] })}
        takenNames={[]} onSave={onSave} onLeave={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()} />,
    )

    const onSearchClose = vi.fn()
    rerender(
      <SearchBar t={t} dir={dir} messages={[msg('m1', 'g1', { text: 'Find this' }), msg('m2', 'g1', { text: 'Find gone', deleted: true })]}
        onClose={onSearchClose} />,
    )
    const sbInput = screen.getByRole('textbox', { name: 'Search' })
    fireEvent.change(sbInput, { target: { value: 'zzzz' } })
    expect(screen.getByText(/No results/)).toBeTruthy()
    fireEvent.change(sbInput, { target: { value: 'Find' } })
    fireEvent.click(screen.getByRole('button', { name: /Find this/ }))
    expect(onSearchClose).toHaveBeenCalledOnce()
    fireEvent.keyDown(sbInput, { key: 'a' })
    fireEvent.keyDown(sbInput, { key: 'Escape' })
    expect(onSearchClose).toHaveBeenCalledTimes(2)
  })

  it('covers the recipients field: keyboard picking, the member limit, group validation, chip removal and an empty directory', () => {
    const onCreate = vi.fn()
    const { rerender } = render(
      <NewSheet t={t} dir={dir} self="me" groups={[group('ex', { name: 'Taken' })]} onCreate={onCreate} onClose={vi.fn()} />,
    )
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
    expect(onCreate).not.toHaveBeenCalled()

    const field = screen.getByRole('textbox', { name: en.toLabel })
    fireEvent.change(field, { target: { value: 'zzzz' } })
    expect(within(screen.getByRole('listbox', { name: en.suggestions })).queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByText(en.noAgentNamed.replace('{p1}', 'zzzz'))).toBeTruthy()
    fireEvent.change(field, { target: { value: '' } })

    fireEvent.keyDown(field, { key: 'ArrowDown' })
    fireEvent.keyDown(field, { key: 'ArrowUp' })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByRole('button', { name: /^Remove / })).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Backspace' })
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()

    for (let i = 0; i < 6; i++) {
      const option = screen.queryByRole('listbox', { name: en.suggestions })?.querySelector('[role=option]') ?? undefined
      if (option !== undefined) fireEvent.click(option)
    }
    const gName = screen.getByRole('textbox', { name: 'Group name' })
    fireEvent.change(gName, { target: { value: '' } })
    expect(screen.getByText(en.aNameIsRequired)).toBeTruthy()
    fireEvent.change(gName, { target: { value: 'Taken' } })
    expect(screen.getByText(en.aGroupWithThisName)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove Alex' }))

    rerender(<NewSheet t={t} dir={createDirectory([])} self="me" groups={[]} onCreate={onCreate} onClose={vi.fn()} />)
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('keeps recipients and focus intact when pressing Backspace or Enter inside Group name or Shared goal', () => {
    render(<NewSheet t={t} dir={dir} self="me" groups={[]} onCreate={vi.fn()} onClose={vi.fn()} />)
    const opts = within(screen.getByRole('listbox', { name: en.suggestions })).getAllByRole('option')
    fireEvent.click(opts[0] as HTMLElement)
    fireEvent.click(opts[1] as HTMLElement)

    const groupName = screen.getByRole('textbox', { name: 'Group name' })
    const sharedGoal = screen.getByRole('textbox', { name: 'Shared goal' })
    groupName.focus()
    fireEvent.keyDown(groupName, { key: 'Backspace' })
    fireEvent.keyDown(groupName, { key: 'Enter' })
    fireEvent.keyDown(groupName, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(groupName)
    expect(screen.getByRole('textbox', { name: 'Group name' })).toBe(groupName)
    expect(screen.getByText('3/6')).toBeTruthy()

    sharedGoal.focus()
    fireEvent.keyDown(sharedGoal, { key: 'Backspace' })
    fireEvent.keyDown(sharedGoal, { key: 'Enter' })
    expect(document.activeElement).toBe(sharedGoal)
    expect(screen.getByText('3/6')).toBeTruthy()
  })
})

describe('Thread components and MessagesPage interactions', () => {
  it('covers failureText, rich messages, human author, composer mentions, readOnly, and routing', async () => {
    for (const status of ['pending', 'in-use', 'refused', 'invalid', 'forbidden', 'unavailable'] as const) {
      expect(failureText(t, { ok: false, status, reason: { key: 'err' } })).toBeTruthy()
    }

    const onReact = vi.fn()
    const onOpenConv = vi.fn()
    const rich = msg('m1', 'g1', {
      from: 'h2',
      text: '[step:Preparing]\n[handoff:Atlas:Check diff]\n[run:CI:Tests]\n[file:README.md]\nPlain line',
      rx: { '👍': ['me'] },
    })
    const { rerender } = render(
      <>
        <ThreadHeader t={t} dir={dir} self="me" group={group('dm-h', { kind: 'dm', members: ['me', 'h2'] })}
          detailsOpen={false} onDetails={vi.fn()} pinned={0} onPins={vi.fn()} onSettings={vi.fn()} />
        <ThreadBody t={t} dir={dir} self="me" group={group('g1', { needs: true, attn: 'a1', readOnly: true })}
          messages={[]} all={[]} editing={undefined} needing={['a1']}
          onOpenNeed={onOpenConv} onReact={onReact} onQuote={vi.fn()} onPin={vi.fn()} onEdit={vi.fn()} onSaveEdit={vi.fn()}
          onCancelEdit={vi.fn()} onDelete={vi.fn()} onRestore={vi.fn()} onThread={vi.fn()} />
      </>,
    )
    expect(screen.getByText(/No messages yet/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Atlas needs you/ }))
    expect(onOpenConv).toHaveBeenCalledWith('a1')
    onOpenConv.mockClear()

    const richWithStruct = {
      ...rich,
      runs: [{ resident: 'a1', sessionId: 'sess-1', via: 'direct' as const }],
      handoff: { envelopeId: 'env-1', from: 'a1', to: 'a2', act: 'delegate' },
      attachments: [{ id: 'att-1', name: 'README.md', mediaType: 'text/markdown', size: 120 }],
    }
    rerender(
      <ThreadBody t={t} dir={dir} self="me" group={group('g1', { needs: true, attn: 'a1' })}
        messages={[richWithStruct]} all={[richWithStruct]} editing={undefined} needing={['a1']}
        onOpenNeed={onOpenConv} onReact={onReact} onQuote={vi.fn()} onPin={vi.fn()} onEdit={vi.fn()} onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()} onDelete={vi.fn()} onRestore={vi.fn()} onThread={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Atlas needs you/ }))
    expect(onOpenConv).toHaveBeenCalledWith('a1')
    // Human messages never render ExecutionTraceBar ("Steps (1)") above triggering prompts.
    expect(screen.queryByRole('button', { name: en['trace.toggleAria'] })).toBeNull()
    expect(screen.getByText('delegate')).toBeTruthy()
    expect(screen.getAllByText(/README\.md/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getAllByRole('button', { name: /👍/ })[0] as HTMLElement)
    expect(onReact).toHaveBeenCalledWith('m1', '👍')
    fireEvent.click(screen.getByRole('button', { name: 'Add reaction' }))
    fireEvent.click(screen.getByRole('button', { name: '✅' }))
    expect(onReact).toHaveBeenCalledWith('m1', '✅')

    const onSend = vi.fn((): Promise<ActOutcome> => Promise.resolve({ ok: true, value: undefined }))
    rerender(<ThreadComposer t={t} dir={dir} self="me" group={group('dm-empty', { kind: 'dm', members: [], readOnly: true })} onSend={onSend} />)
    const lockedBox = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.keyDown(lockedBox, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()

    rerender(<ThreadComposer t={t} dir={dir} self="me" viewer group={group('g1', { members: ['me', 'a1', 'a2'] })} onSend={onSend} />)
    const viewerBox = screen.getByRole('textbox', { name: 'Message' })
    expect(viewerBox.getAttribute('contenteditable')).toBe('false')
    expect(viewerBox.getAttribute('data-placeholder')).toBe('You are a viewer: you can read but not send.')

    rerender(<ThreadComposer t={t} dir={dir} self="me" group={group('g1', { members: ['me', 'a1', 'a2'] })} onSend={onSend} />)
    const box = screen.getByRole('textbox', { name: 'Message' })
    const setEditorText = (el: HTMLElement, text: string): void => {
      el.textContent = text
      const child = el.firstChild
      if (child !== null && child.nodeType === Node.TEXT_NODE) {
        const range = document.createRange()
        range.setStart(child, (child as Text).data.length)
        range.collapse(true)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
      }
      fireEvent.input(el)
    }
    expect(box.getAttribute('data-empty')).toBe('true')
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    setEditorText(box, 'Hey @No')
    fireEvent.click(screen.getByRole('option', { name: /Nova/ }))
    // Popup closes immediately and Nova chip is rendered inline; removing it restores lead text
    expect(screen.queryByRole('listbox', { name: 'Mention' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove Nova' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Nova' }))
    setEditorText(box, 'Hey @Ec')
    expect(screen.getByText('Not in group')).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /Echo/ }))

    setEditorText(box, 'Hey @Echo ')
    fireEvent.click(screen.getByRole('button', { name: /^Reply · / }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Nova' }))
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(onSend).toHaveBeenCalledWith('g1', 'Hey @Echo', ['a2']) })

    // A typed mention of someone outside the group offers to invite them.
    cleanup()
    const onInvite = vi.fn((): Promise<ActOutcome> => Promise.resolve({ ok: true, value: undefined }))
    render(<ThreadComposer t={t} dir={dir} self="me" group={group('g1', { members: ['me'] })} onSend={vi.fn()} onInvite={onInvite} />)
    const outsiderBox = screen.getByRole('textbox', { name: 'Message' })
    outsiderBox.textContent = `Hey @${dir.name('a1')}`
    fireEvent.input(outsiderBox)
    fireEvent.click(screen.getByRole('button', { name: 'Invite and mention' }))
    expect(onInvite).toHaveBeenCalledWith('a1')
  })

  it('renders inline @mention avatar chips in bubbles, replies, and inline-flow composer with dedup, multi-line, backspace, and IME guard', async () => {
    const prefixPeople: readonly PersonEntity[] = [
      person('me', 'Chika', 'human', true),
      person('r1', 'test role', 'agent'),
      person('r2', 'test role 2', 'agent'),
      person('r3', 'test role 3', 'agent'),
    ]
    const prefixDir = createDirectory(prefixPeople)
    const userMsg = msg('u1', 'g1', { from: 'me', text: 'Hi @test role 2 and @test role please check' })
    const agentMsg = msg('a1', 'g1', { from: 'r1', text: 'Ack @test role 2, looping in @Chika' })
    const replyMsg = msg('rp1', 'g1', { from: 'r2', replyTo: 'u1', text: 'On it @test role' })

    const { container } = render(
      <>
        <ThreadBody t={t} dir={prefixDir} self="me" group={group('g1', { members: ['me', 'r1', 'r2', 'r3'], lead: 'r1' })}
          messages={[userMsg, agentMsg]} all={[userMsg, agentMsg, replyMsg]} editing={undefined} needing={[]} onOpenNeed={vi.fn()}
          onReact={vi.fn()} onQuote={vi.fn()} onPin={vi.fn()} onEdit={vi.fn()} onSaveEdit={vi.fn()}
          onCancelEdit={vi.fn()} onDelete={vi.fn()} onRestore={vi.fn()} onThread={vi.fn()} />
        <ThreadPanel t={t} dir={prefixDir} parent={userMsg} replies={[replyMsg]} onReply={vi.fn()} onClose={vi.fn()} />
      </>,
    )

    // Both user and agent bubbles + ThreadPanel render inline mention chips without splitting "@test role 2"
    const chips = container.querySelectorAll('[class*="mentionChip"]')
    expect(chips.length).toBe(7)
    expect(chips[0]?.querySelector('svg')).toBeTruthy()
    expect(chips[0]?.lastElementChild?.textContent).toBe('test role 2')
    expect(chips[1]?.lastElementChild?.textContent).toBe('test role')
    expect(chips[2]?.lastElementChild?.textContent).toBe('test role 2')
    expect(chips[3]?.lastElementChild?.textContent).toBe('Chika')

    cleanup()
    const onSend = vi.fn((): Promise<ActOutcome> => Promise.resolve({ ok: true, value: undefined }))
    const rendered = render(
      <ThreadComposer t={t} dir={prefixDir} self="me" group={group('g1', { members: ['me', 'r1', 'r2', 'r3'], lead: 'r1' })} onSend={onSend} />,
    )
    const box = screen.getByRole('textbox', { name: 'Message' }) as HTMLDivElement
    expect(box.getAttribute('aria-multiline')).toBe('true')
    expect(box.getAttribute('data-empty')).toBe('true')

    const appendText = (text: string): void => {
      const last = box.lastChild
      if (last !== null && last.nodeType === Node.TEXT_NODE) {
        ;(last as Text).data += text
        const range = document.createRange()
        range.setStart(last, (last as Text).data.length)
        range.collapse(true)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
      } else {
        const node = document.createTextNode(text)
        box.appendChild(node)
        const range = document.createRange()
        range.setStart(node, node.data.length)
        range.collapse(true)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
      }
      fireEvent.input(box)
    }

    // Picking @test role 2 via ArrowDown + Enter inserts a non-editable inline chip and dismisses popup
    appendText('Ping @test role')
    expect(box.getAttribute('data-empty')).toBeNull()
    expect(screen.getByRole('listbox', { name: 'Mention' })).toBeTruthy()
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.queryByRole('listbox', { name: 'Mention' })).toBeNull()
    const r2Chip = rendered.container.querySelector('[data-mention-chip="r2"]') as HTMLSpanElement
    expect(r2Chip).toBeTruthy()
    expect(r2Chip.contentEditable).toBe('false')

    // Picking the same resident (@test role 2) a second time deduplicates and strips stray @query
    appendText('@test role 2')
    expect(screen.getByRole('listbox', { name: 'Mention' })).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(rendered.container.querySelectorAll('[data-mention-chip="r2"]').length).toBe(1)
    expect(box.textContent).not.toContain('@test role 2')

    // Add a second distinct chip (@test role 3), then pop it cleanly with Backspace immediately after chip
    appendText('and @test role 3')
    fireEvent.keyDown(box, { key: 'Tab' })
    expect(rendered.container.querySelector('[data-mention-chip="r3"]')).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Backspace' })
    expect(rendered.container.querySelector('[data-mention-chip="r3"]')).toBeNull()

    // Re-add @test role 3 via the @ toolbar button + click so both chips are present
    fireEvent.click(screen.getByRole('button', { name: 'Mention' }))
    expect(screen.getByRole('listbox', { name: 'Mention' })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /test role 3/ }))
    expect(rendered.container.querySelector('[data-mention-chip="r3"]')).toBeTruthy()

    // Escape dismisses popup without creating a chip
    appendText('@test')
    expect(screen.getByRole('listbox', { name: 'Mention' })).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox', { name: 'Mention' })).toBeNull()
    // Remove the unpicked '@test' token and paste multi-line plain text
    const trailing = box.lastChild as Text
    trailing.data = trailing.data.replace(/@test$/, '')
    const pasteRange = document.createRange()
    pasteRange.setStart(trailing, trailing.data.length)
    pasteRange.collapse(true)
    const pasteSel = window.getSelection()
    pasteSel?.removeAllRanges()
    pasteSel?.addRange(pasteRange)
    fireEvent.input(box)
    fireEvent.paste(box, { clipboardData: { getData: () => 'review PR' } })
    box.appendChild(document.createElement('br'))
    appendText('line two')

    // CJK IME composition guard: Enter while composing must NOT send
    fireEvent.compositionStart(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.compositionEnd(box)

    // Plain Enter sends serialized multi-line text with both explicit mentioned route targets
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('g1', 'Ping @test role 2 and @test role 3 review PR\nline two', ['r2', 'r3'])
    })
    expect(rendered.container.querySelector('[data-mention-chip]')).toBeNull()
    expect(box.getAttribute('data-empty')).toBe('true')
  })

  it('renders Intelligent Markdown widgets and research cards alongside inline @mention chips in Messages', () => {
    const richAgentMsg = msg('iui-1', 'g1', {
      from: 'a1',
      text: [
        'Hi @Chika, please check this budget comparison:',
        '',
        '```ui',
        JSON.stringify({
          type: 'interactive-selector',
          title: 'Plan Picker',
          options: [
            { id: 'basic', label: 'Basic Plan', result: { title: 'Starter', price: '$10', summary: 'Good for small teams.' } },
            { id: 'pro', label: 'Pro Plan', result: { title: 'Growth', price: '$49', summary: 'Full automation suite.' } },
          ],
        }),
        '```',
      ].join('\n'),
    })

    const { container } = render(
      <ThreadBody
        t={t}
        dir={dir}
        self="me"
        group={group('g1', { members: ['me', 'a1'], lead: 'a1' })}
        messages={[richAgentMsg]}
        all={[richAgentMsg]}
        editing={undefined}
        needing={[]} onOpenNeed={vi.fn()}
        onReact={vi.fn()}
        onQuote={vi.fn()}
        onPin={vi.fn()}
        onEdit={vi.fn()}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onDelete={vi.fn()}
        onRestore={vi.fn()}
        onThread={vi.fn()}
      />,
    )

    // Inline @mention chip preserved inside Markdown paragraph.
    const chips = container.querySelectorAll('[class*="mentionChip"]')
    expect(chips.length).toBe(1)
    expect(chips[0]?.lastElementChild?.textContent).toBe('Chika')

    // Interactive widget rendered and updates live on click.
    expect(container.querySelector('[data-intelligent-widget="interactive-selector"]')).toBeTruthy()
    expect(screen.getByText('Starter')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /Pro Plan/ }))
    expect(screen.getByText('Growth')).toBeTruthy()
    expect(screen.getByText('$49')).toBeTruthy()
  })

  it('covers MessagesPage resize drag/keys, rail toggle, search bar, edit failure, settings changes, and delete fallback', async () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    try {
      let failNext = false
      const actFn = vi.fn(async (): Promise<ActOutcome> => {
        if (failNext) return { ok: false, status: 'refused', reason: { key: 'err' } }
        return { ok: true, value: undefined }
      })

      const g1 = group('g1', { needs: true, attn: 'a1', members: ['me', 'a1', 'a2'] })
      const g2 = group('g2', { name: 'Other Group', members: ['me', 'a1'] })
      const dm1 = group('dm1', { kind: 'dm', sec: 'direct', members: ['me', 'a1'] })
      const mNew = msg('m2', 'g1', { from: 'me', at: NOW + 2000, text: 'Mine', pinnedBy: 'me' })
      const mOld = msg('m1', 'g1', { from: 'a1', at: NOW + 1000, text: 'Older' })

      const { rerender } = render(
        <MessagesPage t={t} self="me" useGroups={hookOf([g1, g2, dm1])} useMessages={hookOf([mNew, mOld])}
          usePeople={hookOf(PEOPLE)} act={actFn} reload={vi.fn()} />,
      )

      // Toggle rail collapse
      fireEvent.click(screen.getByRole('button', { name: en.collapseConversations }))

      // Open NewSheet and cancel, then create DM with failed outcome to hit created(outcome) false branch
      fireEvent.click(screen.getByRole('button', { name: 'New message' }))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      fireEvent.click(screen.getByRole('button', { name: 'New message' }))
      fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Alex/ }))
      fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Atlas/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Remove Atlas' }))
      failNext = true
      fireEvent.click(screen.getByRole('button', { name: `${en.start}Ctrl+Enter` }))
      await waitFor(() => { expect(actFn).toHaveBeenCalledWith('createDM', { with: 'h2' }) })
      failNext = false

      // Open SearchBar from header and close it
      fireEvent.click(screen.getByRole('button', { name: en.details }))
      fireEvent.click(screen.getByRole('button', { name: 'Search this conversation' }))
      expect(screen.getByRole('search')).toBeTruthy()
      fireEvent.keyDown(screen.getByPlaceholderText('Search this conversation'), { key: 'Escape' })

      // Open Details via pinned button, resize via pointer and keyboard, edit outcome, close details
      fireEvent.click(screen.getByRole('button', { name: /pinned/i }))
      const sep = screen.getByRole('separator', { name: 'Resize details' })
      fireEvent.pointerDown(sep, { clientX: 400 })
      fireEvent.pointerMove(window, { clientX: 350 })
      fireEvent.pointerUp(window)
      fireEvent.keyDown(sep, { key: 'ArrowLeft' })
      fireEvent.keyDown(sep, { key: 'ArrowRight' })
      fireEvent.keyDown(sep, { key: 'a' })
      fireEvent.click(screen.getByRole('button', { name: 'Edit outcome' }))

      // GroupSettings: save lead only, then fail rename, then click Leave
      fireEvent.click(screen.getByRole('button', { name: /Lead agent/i }))
      fireEvent.click(screen.getByRole('option', { name: /Nova/ }))
      fireEvent.click(screen.getByRole('button', { name: /^Save\s*Ctrl\+Enter$/ }))
      await waitFor(() => { expect(actFn).toHaveBeenCalledWith('setGroupLead', { id: 'g1', lead: 'a2' }) })

      fireEvent.click(screen.getByRole('button', { name: 'Edit outcome' }))
      const nameField = screen.getByRole('textbox', { name: 'Group name' })
      fireEvent.change(nameField, { target: { value: 'Renamed' } })
      failNext = true
      fireEvent.click(screen.getByRole('button', { name: /^Save\s*Ctrl\+Enter$/ }))
      await waitFor(() => { expect(actFn).toHaveBeenCalledWith('renameGroup', { id: 'g1', name: 'Renamed' }) })
      failNext = false
      fireEvent.click(screen.getByRole('button', { name: 'Leave' }))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      // Cancelling Leave returns to the settings dialog.
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))

      // Close details
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))

      // Edit own message: cancel, then save with failure
      fireEvent.click(screen.getAllByRole('button', { name: 'More' })[1] as HTMLElement)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
      fireEvent.click(screen.getByRole('button', { name: /^Cancel\s*Esc$/ }))
      fireEvent.click(screen.getAllByRole('button', { name: 'More' })[1] as HTMLElement)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
      failNext = true
      fireEvent.click(screen.getByRole('button', { name: /^Save\s*Ctrl\+Enter$/ }))
      await waitFor(() => { expect(actFn).toHaveBeenCalledWith('editMessage', { id: 'm2', text: 'Mine' }) })
      failNext = false
      fireEvent.click(screen.getByRole('button', { name: /^Cancel\s*Esc$/ }))

      // Open thread panel and close it
      fireEvent.click(screen.getAllByRole('button', { name: 'Reply in thread' })[0] as HTMLElement)
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))

      // Open delete dialog, then rerender with messages=[] so target === undefined, then confirm with failure (doneThen false)
      fireEvent.click(screen.getAllByRole('button', { name: 'More' })[1] as HTMLElement)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
      rerender(
        <MessagesPage t={t} self="me" useGroups={hookOf([g1, g2, dm1])} useMessages={hookOf([])}
          usePeople={hookOf(PEOPLE)} act={actFn} reload={vi.fn()} />,
      )
      failNext = true
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      await waitFor(() => { expect(actFn).toHaveBeenCalledWith('deleteMessage', { id: 'm2' }) })
      failNext = false
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

      // Send to the agent chosen in the reply menu
      const box = screen.getByRole('textbox', { name: 'Message' })
      fireEvent.click(screen.getByRole('button', { name: /^Reply · / }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Nova' }))
      const msgNode = document.createTextNode('Routed msg')
      box.appendChild(msgNode)
      fireEvent.input(box)
      fireEvent.keyDown(box, { key: 'Enter' })
      await waitFor(() => { expect(actFn).toHaveBeenCalledWith('sendMessage', { conv: 'g1', text: 'Routed msg', route: ['a2'] }) })

      // Create human-only group (agent === undefined branch in MessagesPage:167)
      const twoHumans = [person('me', 'Chika', 'human', true), person('h2', 'Alex', 'human'), person('h3', 'Sam', 'human')]
      rerender(
        <MessagesPage t={t} self="me" useGroups={hookOf([g1])} useMessages={hookOf([])}
          usePeople={hookOf(twoHumans)} act={actFn} reload={vi.fn()} />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'New message' }))
      fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Alex/ }))
      fireEvent.click(within(screen.getByRole('listbox', { name: en.suggestions })).getByRole('option', { name: /Sam/ }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Shared goal' }), { target: { value: 'Plan' } })
      fireEvent.click(screen.getByRole('button', { name: 'Create groupCtrl+Enter' }))
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('createGroup', { name: 'Alex, Sam', members: ['h2', 'h3'], outcome: 'Plan' })
    } finally {
      vi.unstubAllGlobals()
    }
  }, 15_000)

  it('supports the reply target, @ autocomplete, WaveActivityCapsule, LiveStreamBubble, and ElicitationGateCard', async () => {
    const onSend = vi.fn((): Promise<ActOutcome> => Promise.resolve({ ok: true, value: undefined }))
    const onRespondCollabStep = vi.fn((): Promise<ActOutcome> => Promise.resolve({ ok: true, value: null }))
    const swarmEvents: Array<CustomEvent<{ waveId?: string; groupId?: string }>> = []
    const onSwarmEvent = (event: Event): void => {
      swarmEvents.push(event as CustomEvent<{ waveId?: string; groupId?: string }>)
    }
    window.addEventListener('orsus:open-swarm-wave', onSwarmEvent)
    try {
      const waveGroup = group('g-wave', {
        members: ['me', 'h2', 'a1', 'a2'],
        lead: 'a1',
        liveActivities: [
          {
            agentId: 'a1',
            agentName: 'Atlas',
            phase: 'streaming',
            partialText: 'Drafting **live** response for @Alex',
            updatedAt: NOW,
          },
          {
            agentId: 'a2',
            agentName: 'Nova',
            phase: 'tool',
            currentToolLabel: 'web_search',
            updatedAt: NOW,
          },
        ],
        activeWave: {
          waveId: 'wave-42',
          mode: 'mixed-human-agent-dag',
          summary: 'Parallel design & human sign-off',
          status: 'input-required',
          updatedAt: NOW,
          steps: [
            {
              stepId: 'step-1',
              title: 'Research pricing',
              assigneeKind: 'agent',
              assigneeId: 'a1',
              assigneeName: 'Atlas',
              objective: 'Compare tiers',
              status: 'done',
              dependsOn: [],
            },
            {
              stepId: 'step-2',
              title: 'Search references',
              assigneeKind: 'agent',
              assigneeId: 'a2',
              assigneeName: 'Nova',
              objective: 'Gather citations',
              status: 'running',
              dependsOn: [],
            },
            {
              stepId: 'step-3',
              title: 'Approve final budget',
              assigneeKind: 'human',
              assigneeId: 'h2',
              assigneeName: 'Alex',
              objective: 'Confirm cap before dispatch',
              status: 'input-required',
              humanPrompt: 'Should we lock the Q4 budget at $12k?',
              dependsOn: ['step-1'],
            },
          ],
        },
      })
      const elicitMsg = msg('m-elicit', 'g-wave', {
        from: 'a1',
        text: 'Need Alex to sign off on the budget.',
        refs: [{ kind: 'task', id: 'elicitation:step-3' }],
      })

      render(
        <>
          <ThreadBody
            t={t}
            dir={dir}
            self="me"
            group={waveGroup}
            messages={[elicitMsg]}
            all={[elicitMsg]}
            editing={undefined}
            needing={[]} onOpenNeed={vi.fn()}
            onReact={vi.fn()}
            onQuote={vi.fn()}
            onPin={vi.fn()}
            onEdit={vi.fn()}
            onSaveEdit={vi.fn()}
            onCancelEdit={vi.fn()}
            onDelete={vi.fn()}
            onRestore={vi.fn()}
            onThread={vi.fn()}
            onRespondCollabStep={onRespondCollabStep}
          />
          <ThreadComposer t={t} dir={dir} self="me" group={waveGroup} onSend={onSend} />
        </>,
      )

      // Live streaming agent bubbles render partial markdown and tool status pills.
      const bubbles = screen.getAllByTestId('live-stream-bubble')
      expect(bubbles).toHaveLength(2)
      expect(bubbles[0]?.textContent).toContain('Atlas')
      expect(bubbles[0]?.textContent).toContain('Drafting live response')
      expect(bubbles[1]?.textContent).toContain('Nova')
      expect(bubbles[1]?.textContent).toContain('Calling web_search')

      // Inline elicitation gate card renders target human, prompt, note input, and 3 verdict buttons.
      const card = screen.getByRole('region', { name: /Approve final budget/ })
      expect(card.textContent).toContain('For Alex')
      expect(card.textContent).toContain('Should we lock the Q4 budget at $12k?')
      const noteInput = screen.getByRole('textbox', { name: en['elicitation.noteLabel'] })
      fireEvent.change(noteInput, { target: { value: 'Approved with 10% buffer' } })
      fireEvent.click(screen.getByRole('button', { name: en['elicitation.revise'] }))
      await waitFor(() => {
        expect(onRespondCollabStep).toHaveBeenCalledWith({
          waveId: 'wave-42',
          stepId: 'step-3',
          verdict: 'revise',
          note: 'Approved with 10% buffer',
        })
      })
      fireEvent.change(noteInput, { target: { value: '' } })
      fireEvent.click(screen.getByRole('button', { name: en['elicitation.confirm'] }))
      await waitFor(() => {
        expect(onRespondCollabStep).toHaveBeenCalledWith({
          waveId: 'wave-42',
          stepId: 'step-3',
          verdict: 'confirm',
        })
      })
      fireEvent.click(screen.getByRole('button', { name: en['elicitation.abort'] }))
      await waitFor(() => {
        expect(onRespondCollabStep).toHaveBeenCalledWith({
          waveId: 'wave-42',
          stepId: 'step-3',
          verdict: 'abort',
        })
      })

      // Collapsible wave capsule expands step rows and dispatches orsus:open-swarm-wave.
      const capsuleBtn = screen.getByRole('button', { name: en['wave.expandAria'] })
      expect(capsuleBtn.getAttribute('aria-expanded')).toBe('false')
      expect(capsuleBtn.textContent).toContain(en['wave.capsuleTitle'])
      fireEvent.click(capsuleBtn)
      expect(capsuleBtn.getAttribute('aria-expanded')).toBe('true')
      const panel = screen.getByTestId('wave-activity-panel')
      expect(panel.textContent).toContain('Research pricing')
      expect(panel.textContent).toContain('Approve final budget')
      fireEvent.click(screen.getByRole('button', { name: en['wave.openSwarmLane'] }))
      expect(swarmEvents).toHaveLength(1)
      expect(swarmEvents[0]?.detail).toEqual({ waveId: 'wave-42', groupId: 'g-wave' })

      // One reply-target control names who answers.
      expect(screen.getByRole('button', { name: 'Reply · Atlas' })).toBeTruthy()

      // Typing @ lists people and agents by name.
      const box = screen.getByRole('textbox', { name: 'Message' })
      fireEvent.click(screen.getByRole('button', { name: 'Mention' }))
      const listbox = screen.getByRole('listbox', { name: 'Mention' })
      expect(listbox.textContent).toContain('Alex')
      expect(listbox.textContent).toContain('Atlas')
      expect(listbox.textContent).toContain(en.notInGroup)

      // A human mention passes no route override.
      fireEvent.click(screen.getByRole('option', { name: /Alex/ }))
      fireEvent.keyDown(box, { key: 'Enter' })
      await waitFor(() => {
        expect(onSend).toHaveBeenCalledWith('g-wave', '@Alex', undefined)
      })
    } finally {
      window.removeEventListener('orsus:open-swarm-wave', onSwarmEvent)
    }
  })
})

describe('MessagesPage keyboard shortcuts and self resolution', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const handoff = (state: 'asking' | 'needs-you' | 'working' | 'done' | 'capped', extra: { cap?: number; granted?: number; grantable?: number } = {}) => ({
    threadId: `th-${state}`, from: 'me', to: 'a1', hops: 1, state, cap: 6, granted: 0, grantable: 0, ceiling: 6, ...extra,
  })

  interface PageOptions {
    readonly act?: ActFn
    readonly handoffs?: readonly ReturnType<typeof handoff>[]
  }

  function renderPage(options: PageOptions = {}) {
    const actFn = options.act ?? vi.fn(async (): Promise<ActOutcome> => ({ ok: true, value: undefined }))
    const view = render(
      <MessagesPage t={t} self="me"
        useGroups={hookOf([group('g1', { unread: 0, ...(options.handoffs === undefined ? {} : { handoffs: options.handoffs }) })])}
        useMessages={hookOf([msg('m1', 'g1')])}
        usePeople={hookOf(PEOPLE)} act={actFn} reload={vi.fn()} />,
    )
    return { actFn, view }
  }

  it('opens the new-conversation sheet with Ctrl+N and opens conversation SearchBar with Cmd/Ctrl+F', () => {
    renderPage()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(window, { key: 'f', metaKey: true })
    expect(document.activeElement).toBe(screen.getByPlaceholderText(en.searchThisConversation))
  })

  it('toggles the conversation rail with Ctrl+Shift+\\ and ignores keys without a modifier', () => {
    renderPage()
    fireEvent.keyDown(window, { key: 'n' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: en.collapseConversations })).toBeTruthy()
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true, shiftKey: true })
    expect(screen.queryByRole('button', { name: en.collapseConversations })).toBeNull()
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true, shiftKey: true })
    expect(screen.getByRole('button', { name: en.collapseConversations })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'x', ctrlKey: true })
  })

  it('stops every active handoff with Ctrl+. and reports a refused stop', async () => {
    const actFn = vi.fn(async (_name: string, input: unknown): Promise<ActOutcome> => (
      (input as { threadId?: string }).threadId === 'th-working'
        ? { ok: false, status: 'refused', reason: { key: 'chat.delivery-failed', params: { detail: 'Handoff already finished' } } }
        : { ok: true, value: undefined }
    ))
    renderPage({ act: actFn, handoffs: [handoff('asking'), handoff('working'), handoff('done')] })
    fireEvent.keyDown(window, { key: '.', ctrlKey: true })
    await waitFor(() => { expect(actFn).toHaveBeenCalledWith('stopHandoff', { id: 'g1', threadId: 'th-working' }) })
    expect(actFn).toHaveBeenCalledWith('stopHandoff', { id: 'g1', threadId: 'th-asking' })
    expect(actFn).not.toHaveBeenCalledWith('stopHandoff', { id: 'g1', threadId: 'th-done' })
    expect((await screen.findByRole('alert')).textContent).toContain('Handoff already finished')
  })

  it('lists asking and needs-you handoffs and stops each', async () => {
    const { actFn } = renderPage({ handoffs: [handoff('asking'), handoff('needs-you')] })
    expect(screen.getAllByRole('button', { name: en.stopHandoff })).toHaveLength(2)
    fireEvent.keyDown(window, { key: '.', ctrlKey: true })
    await waitFor(() => { expect(actFn).toHaveBeenCalledWith('stopHandoff', { id: 'g1', threadId: 'th-needs-you' }) })
    expect(actFn).toHaveBeenCalledWith('stopHandoff', { id: 'g1', threadId: 'th-asking' })
  })

  it('offers more handoffs on a capped thread while the deployment limit allows', () => {
    const { actFn } = renderPage({ handoffs: [handoff('capped', { cap: 2, grantable: 2 })] })
    fireEvent.click(screen.getByRole('button', { name: en.allowMoreHandoffs.replace('{count}', '2') }))
    expect(actFn).toHaveBeenCalledWith('allowHandoffs', { id: 'g1', threadId: 'th-capped' })
  })

  it('says why nothing more can be allowed at the deployment limit', () => {
    renderPage({ handoffs: [handoff('capped')] })
    expect(screen.queryByRole('button', { name: en.allowMoreHandoffs.replace('{count}', '2') })).toBeNull()
    expect(screen.getByText(en.handoffAtCeiling.replace('{cap}', '6'))).toBeTruthy()
  })

  it('does nothing on Ctrl+. when no handoff is active', () => {
    const { actFn } = renderPage({ handoffs: [handoff('done')] })
    fireEvent.keyDown(window, { key: '.', ctrlKey: true })
    expect(actFn).not.toHaveBeenCalledWith('stopHandoff', expect.anything())
  })

  it('falls back to the configured self id when no person is flagged as self', () => {
    render(
      <MessagesPage t={t} self="me"
        useGroups={hookOf([group('dm1', { kind: 'dm', sec: 'direct', members: ['me', 'a1'], unread: 0 })])}
        useMessages={hookOf([])}
        usePeople={hookOf(PEOPLE.map(item => ({ ...item, self: false })))} act={vi.fn()} reload={vi.fn()} />,
    )
    expect(screen.getByRole('textbox', { name: 'Message' }).getAttribute('data-placeholder') ?? document.body.textContent).toContain('Message Atlas')
  })
})

describe('Thread body and composer edge content', () => {
  const noopHandlers = {
    editing: undefined,
    needing: [], onOpenNeed: vi.fn(),
    onReact: vi.fn(),
    onPin: vi.fn(),
    onEdit: vi.fn(),
    onSaveEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onDelete: vi.fn(),
    onRestore: vi.fn(),
    onQuote: vi.fn(),
    onThread: vi.fn(),
  }

  it('lists legacy file names for messages that carry no structured attachments', () => {
    const legacy = msg('m-legacy', 'g1', { files: [{ name: 'legacy-notes.txt', mediaType: 'text/plain' }] })
    render(<ThreadBody t={t} dir={dir} self="me" group={group('g1')} messages={[legacy]} all={[legacy]} {...noopHandlers} />)
    expect(screen.getByText(/legacy-notes\.txt/)).toBeTruthy()
  })

  it('keeps messages without references in the thread while a wave waits for human input', () => {
    const waitingGroup = group('g-wait', {
      activeWave: {
        waveId: 'wave-1',
        mode: 'mixed-human-agent-dag',
        summary: 'Sign-off',
        status: 'input-required',
        updatedAt: NOW,
        steps: [{
          stepId: 'step-1',
          title: 'Approve budget',
          assigneeKind: 'human',
          assigneeId: 'h2',
          assigneeName: 'Alex',
          objective: 'Confirm cap',
          status: 'input-required',
          humanPrompt: 'Lock the budget?',
          dependsOn: [],
        }],
      },
    })
    const plain = msg('m-plain', 'g-wait', { text: 'No references here' })
    render(<ThreadBody t={t} dir={dir} self="me" group={waitingGroup} messages={[plain]} all={[plain]} {...noopHandlers} />)
    expect(screen.getByText('No references here')).toBeTruthy()
    expect(screen.getAllByText(/Lock the budget\?/).length).toBeGreaterThan(0)
  })

  it('clears a leftover line break once the composer text is emptied', () => {
    render(<ThreadComposer t={t} dir={dir} self="me" group={group('g1')} onSend={vi.fn()} />)
    const box = screen.getByRole('textbox', { name: 'Message' })
    box.textContent = 'draft'
    fireEvent.input(box)
    expect(box.getAttribute('data-empty')).toBeNull()
    box.innerHTML = '<br>'
    fireEvent.input(box)
    expect(box.querySelector('br')).toBeNull()
    expect(box.getAttribute('data-empty')).toBe('true')
  })
})
