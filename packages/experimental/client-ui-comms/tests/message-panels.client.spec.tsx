// @vitest-environment jsdom
/** Panels beside a conversation: details, group flows, search, the new-message sheet, the rail and the address. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { Details } from '../src/messages/Details.tsx'
import { ActivityLog, AddMember, GroupSettings, SearchBar } from '../src/messages/Flows.tsx'
import { NewSheet } from '../src/messages/NewSheet.tsx'
import { Rail } from '../src/messages/Rail.tsx'
import { createDirectory } from '../src/messages/model.ts'
import { hashSource } from '../src/messages/route.ts'
import { en } from '../src/messages/locales.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/messages/entities.ts'

afterEach(() => {
  cleanup()
  window.location.hash = ''
})

const t = makeTranslate(en)
const person = (id: string, name: string, patch: Record<string, unknown> = {}): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind: 'agent', name, status: 'active', self: false, ...patch })
const dir = createDirectory([
  person('me', 'Chika', { kind: 'human', self: true }),
  person('h2', 'Alex', { kind: 'human' }),
  person('a1', 'Atlas', { title: 'Analyst', model: 'fable' }),
  person('a2', 'Nova'),
])
const group = (patch: Record<string, unknown> = {}): GroupEntity => ({
  id: EntityId('g1'), rev: 1, kind: 'group', name: 'Launch', members: ['me', 'a1'], lead: 'a1', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: 'me', outcome: 'Ship', ...patch,
})
const msg = (id: string, text: string): MessageEntity => ({
  id: EntityId(id), rev: 1, conv: 'g1', from: 'a1', at: 1_700_000_000_000, text, rx: {}, edited: false, deleted: false, card: false,
}) as MessageEntity

describe('details panel', () => {
  it('keeps the agent model available in direct message details', () => {
    render(
      <Details t={t} dir={dir} self="me" group={group({ kind: 'dm' })} pins={[]} onClose={vi.fn()}
        onEditOutcome={vi.fn()} onInvite={vi.fn()} onMakeLead={vi.fn()} onRemove={vi.fn()} onUnpin={vi.fn()} onLeave={vi.fn()}
        onSearch={vi.fn()} onMute={vi.fn()} onHide={vi.fn()} sessions={[]} />,
    )
    expect(screen.getByText(en.agentModel).nextElementSibling?.textContent).toBe('fable')
  })

  it('opens the computer of the agent in a direct message', async () => {
    const openComputer = vi.fn(async (): Promise<string | undefined> => undefined)
    render(
      <Details t={t} dir={dir} self="me" group={group({ kind: 'dm' })} pins={[]} onClose={vi.fn()}
        onEditOutcome={vi.fn()} onInvite={vi.fn()} onMakeLead={vi.fn()} onRemove={vi.fn()} onUnpin={vi.fn()} onLeave={vi.fn()}
        onSearch={vi.fn()} onMute={vi.fn()} onHide={vi.fn()} sessions={[]} openComputer={openComputer} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open computer · none yet' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Desktop' })) })
    expect(openComputer).toHaveBeenCalledWith('a1', 'desktop')
  })

  it('opens a linked work session, and words the mute and hide actions by their state', () => {
    const onOpenSession = vi.fn()
    const sessions = [
      { id: EntityId('s1'), rev: 1, agent: 'a1', title: 'Audit', status: 'running', sessionId: 'ses-1' },
      { id: EntityId('s2'), rev: 1, agent: 'a1', title: 'Queued', status: 'idle' },
    ]
    render(
      <Details t={t} dir={dir} self="me" group={group({ muted: true, sec: 'hidden' })} pins={[]} onClose={vi.fn()}
        onEditOutcome={vi.fn()} onInvite={vi.fn()} onMakeLead={vi.fn()} onRemove={vi.fn()} onUnpin={vi.fn()} onLeave={vi.fn()}
        onSearch={vi.fn()} onMute={vi.fn()} onHide={vi.fn()} sessions={sessions as never} onOpenSession={onOpenSession}
        loadActivity={async () => []} />,
    )
    expect(screen.getByRole('button', { name: /Queued/ })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: /Audit/ }))
    expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('ses-1')
    expect(screen.getByRole('button', { name: en.mutedUnmute })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.unhideConversation })).toBeTruthy()
  })
})

describe('adding a member', () => {
  it('labels people and agents, says when nobody is left, and keeps the panel open while composing', () => {
    const onClose = vi.fn()
    const view = render(<AddMember t={t} dir={dir} group={group()} note="" onInvite={vi.fn()} onClose={onClose} />)
    expect(within(screen.getByRole('button', { name: 'Add Alex' })).getByText(en.member)).toBeTruthy()
    const search = screen.getByRole('textbox', { name: en.searchAgentsOrPeople })
    fireEvent.keyDown(search, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(search, { key: 'Escape', keyCode: 229 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.change(search, { target: { value: 'zz' } })
    expect(screen.getByText(en.noResultsFor.replace('{p1}', 'zz'))).toBeTruthy()
    view.rerender(<AddMember t={t} dir={createDirectory([])} group={group()} note="" onInvite={vi.fn()} onClose={onClose} />)
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByText(en.noOneLeftToAdd)).toBeTruthy()
  })
})

describe('group activity log', () => {
  const row = (id: string, key: string, params?: Record<string, string>) =>
    ({ id, actor: { id: 'me' }, text: { key, ...(params === undefined ? {} : { params }) } })

  it('words stopping and continuing agents', async () => {
    const load = async () => [row('1', 'group.continuedAgents', { name: 'Launch' }), row('2', 'group.stoppedAgents', { name: 'Launch' })] as never
    render(<ActivityLog t={t} dir={dir} groupId="g1" load={load} />)
    expect(await screen.findByText(`Chika ${en['act.continuedAgents'].replace('{name}', 'Launch')}`)).toBeTruthy()
    expect(screen.getByText(`Chika ${en['act.stoppedAgents'].replace('{name}', 'Launch')}`)).toBeTruthy()
  })

  it('shows loading, then the changes with person names', async () => {
    const load = vi.fn(async () => [row('1', 'group.invited', { person: 'a2' }), row('2', 'group.unknown')] as never)
    render(<ActivityLog t={t} dir={dir} groupId="g1" load={load} />)
    expect(screen.getByRole('status').textContent).toBe(en.loading)
    expect(await screen.findByText(new RegExp(`Chika ${en['act.invited'].replace('{person}', 'Nova')}`))).toBeTruthy()
    expect(screen.getByText(`Chika ${en['act.other']}`)).toBeTruthy()
  })

  it('says when nothing changed or the history cannot be read, and ignores a late answer', async () => {
    render(<ActivityLog t={t} dir={dir} groupId="g1" load={async () => []} />)
    expect(await screen.findByText(en.noChangesYet)).toBeTruthy()
    cleanup()
    render(<ActivityLog t={t} dir={dir} groupId="g1" load={async () => undefined} />)
    expect(await screen.findByText(en.activityFailed)).toBeTruthy()
    cleanup()
    let answer: (rows: readonly never[]) => void = () => {}
    const view = render(<ActivityLog t={t} dir={dir} groupId="g1" load={() => new Promise((resolve) => { answer = resolve })} />)
    view.unmount()
    await act(async () => { answer([]) })
    expect(screen.queryByText(en.noChangesYet)).toBeNull()
  })
})

describe('group settings', () => {
  const settings = (patch: Record<string, unknown> = {}, load?: () => Promise<never[]>) => {
    const onSave = vi.fn()
    render(<GroupSettings t={t} dir={dir} self="me" group={group(patch)} takenNames={[]} onSave={onSave} onLeave={vi.fn()}
      onDelete={vi.fn()} onClose={vi.fn()} {...(load === undefined ? {} : { loadActivity: load })} />)
    return onSave
  }

  it('saves changed values with Ctrl+Enter, and ignores it while nothing changed', () => {
    const onSave = settings({ maxHopLimit: 4, replyMode: 'all' })
    expect(screen.getByText(en.everyAgentReplies)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox', { name: en.sharedGoal }), { target: { value: 'Ship twice' } })
    fireEvent.keyDown(window, { key: 'Enter' })
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true, keyCode: 229 })
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ outcome: 'Ship twice' })
  })

  it('offers handoff limits up to the configured ceiling and closes the list without choosing', () => {
    settings({ maxHopLimit: 4 })
    const button = screen.getByRole('button', { name: en.maxHandoffs })
    expect(button.textContent).toBe('4')
    fireEvent.click(button)
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['1', '2', '4'])
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('search in a conversation', () => {
  it('walks the results by keyboard and jumps to the chosen one', () => {
    const onJump = vi.fn()
    const onClose = vi.fn()
    render(<SearchBar t={t} dir={dir} messages={[msg('m1', 'alpha one'), msg('m2', 'alpha two')]} onJump={onJump} onClose={onClose} />)
    const box = screen.getByRole('textbox', { name: en.search })
    fireEvent.change(box, { target: { value: 'alpha' } })
    fireEvent.keyDown(box, { key: 'Escape', keyCode: 229 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'ArrowDown', isComposing: true })
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onJump).toHaveBeenCalledExactlyOnceWith('m2')
    expect(onClose).toHaveBeenCalled()
  })
})

describe('new message sheet', () => {
  const sheet = (groups: readonly GroupEntity[] = []) => {
    const onCreate = vi.fn()
    render(<NewSheet t={t} dir={dir} self="me" groups={groups} onCreate={onCreate} onClose={vi.fn()} />)
    return { onCreate, field: screen.getByRole('textbox', { name: en.toLabel }) }
  }

  it('keeps the highlighted suggestion in view and shows what each person is', () => {
    const into = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: into })
    const { field, onCreate } = sheet([group({ needs: true, attn: 'a1' })])
    field.focus()
    fireEvent.keyDown(field, { key: 'Backspace' })
    fireEvent.keyDown(field, { key: 'ArrowDown', isComposing: true })
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(into).toHaveBeenCalled()
    fireEvent.mouseEnter(screen.getByRole('option', { name: /Atlas/ }))
    expect(screen.getByRole('option', { name: /Atlas/ }).getAttribute('data-active')).toBe('true')
    expect(screen.getByRole('option', { name: /Atlas/ }).textContent).toContain(`Analyst · fable${en.waitingForYou}`)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true })
    expect(onCreate).not.toHaveBeenCalled()
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('opens the existing direct message of a chosen person', () => {
    const { field, onCreate } = sheet([group({ kind: 'dm', members: ['me', 'h2'] })])
    fireEvent.change(field, { target: { value: 'alex' } })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    expect(screen.queryByText(en.existingDm)).toBeNull()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByText(en.existingDm)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: `${en.openDm}Ctrl+Enter` }))
    expect(onCreate).toHaveBeenCalledWith(['h2'], '', '')
  })
})

describe('a new group without an agent', () => {
  it('asks for an agent to lead it, and keeps quiet when the search has no one to highlight', () => {
    const humans = createDirectory([
      person('me', 'Chika', { kind: 'human', self: true }), person('h2', 'Alex', { kind: 'human' }), person('h3', 'Bea', { kind: 'human' }),
    ])
    render(<NewSheet t={t} dir={humans} self="me" groups={[]} onCreate={vi.fn()} onClose={vi.fn()} />)
    const field = screen.getByRole('textbox', { name: en.toLabel })
    for (const name of ['alex', 'bea']) {
      fireEvent.change(field, { target: { value: name } })
      fireEvent.keyDown(field, { key: 'Enter' })
    }
    expect(screen.getByText(en.addAnAgentToLead)).toBeTruthy()
    cleanup()
    render(<NewSheet t={t} dir={humans} self="me" groups={[]} onCreate={vi.fn()} onClose={vi.fn()} />)
    const again = screen.getByRole('textbox', { name: en.toLabel })
    again.focus()
    again.blur()
    fireEvent.mouseEnter(screen.getByRole('option', { name: /Bea/ }))
    expect(screen.getByRole('option', { name: /Bea/ }).getAttribute('data-active')).toBe('true')
    again.focus()
    fireEvent.change(again, { target: { value: 'zz' } })
    expect(screen.queryByRole('option')).toBeNull()
  })
})

describe('conversation rail', () => {
  const rail = (patch: Partial<Parameters<typeof Rail>[0]>) => (
    <Rail t={t} dir={dir} self="me" groups={[]} lastByConv={new Map()} selected="" onSelect={vi.fn()} query="" onQuery={vi.fn()}
      {...patch} />
  )

  it('offers to start a conversation or clear the search when nothing is listed', () => {
    const onNew = vi.fn()
    const onQuery = vi.fn()
    const view = render(rail({ onNew, onQuery }))
    fireEvent.click(screen.getByRole('button', { name: en.startConversation }))
    expect(onNew).toHaveBeenCalled()
    view.rerender(rail({ onQuery, query: 'zz' }))
    expect(screen.getByText(en.noMatchingConversations)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.clearSearch }))
    expect(onQuery).toHaveBeenCalledWith('')
    view.rerender(rail({}))
    expect(screen.getByText(en.noConversationsYet)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.startConversation })).toBeNull()
  })
})

describe('the address source', () => {
  it('reports the fragment and its changes until unsubscribed', async () => {
    const listener = vi.fn()
    const stop = hashSource.subscribe(listener)
    window.location.hash = '#/messages/search'
    await waitFor(() => { expect(listener).toHaveBeenCalled() })
    expect(hashSource.getSnapshot()).toBe('#/messages/search')
    stop()
    listener.mockClear()
    await act(async () => { window.location.hash = '#/messages'; await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(listener).not.toHaveBeenCalled()
  })
})
