// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** The Org & agents page: views, filters, opening peeks, assigning, and creating an agent. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Org } from '../src/client/Org.tsx'
import { applied, controller, model, t, useModelOf } from './support.client.tsx'
import type { OrgModel } from '../src/client/controller.ts'

afterEach(cleanup)
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
})

const page = (value: OrgModel = model, commands = controller(), openPeek = vi.fn()) => ({
  commands, openPeek, ...render(<Org t={t} useModel={useModelOf(value)} commands={commands} openPeek={openPeek} />),
})

/** Opens the Assign menu that shares an ancestor with the vacant Release captain card. */
function assignVacant(): void {
  let node: HTMLElement | null = screen.getByRole('button', { name: 'Release captain · Vacant' })
  while (node !== null && within(node).queryAllByRole('button', { name: 'Assign' }).length === 0) node = node.parentElement
  fireEvent.click(within(node!).getAllByRole('button', { name: 'Assign' })[0]!)
}

describe('Org', () => {
  it('opens the peek of an owner, a holder, a vacant role, and an unassigned person from the chart', () => {
    const { openPeek } = page()
    fireEvent.click(screen.getByRole('button', { name: /^Yuki Lin/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Scout, Researcher' }))
    fireEvent.click(screen.getByRole('button', { name: 'Release captain · Vacant' }))
    fireEvent.click(screen.getByRole('button', { name: 'Relay' }))
    expect(openPeek.mock.calls.map((call: readonly unknown[]) => call[0])).toEqual(['yuki', 'scout', 'role:r-release', 'relay'])
  })

  it('opens peeks from the role table and the roster, including a retired agent', () => {
    const { openPeek } = page()
    fireEvent.click(screen.getByRole('button', { name: 'Roles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Designer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Release captain' }))
    fireEvent.click(screen.getByRole('button', { name: 'Roster' }))
    fireEvent.click(screen.getByRole('button', { name: /^Ming/ }))
    fireEvent.click(screen.getByRole('button', { name: /Pixel/ }))
    expect(openPeek.mock.calls.map((call: readonly unknown[]) => call[0])).toEqual(['ming', 'role:r-release', 'ming', 'pixel'])
  })

  it('shows the graph and activity views and hides the filters on the log', async () => {
    const commands = controller()
    page(model, commands)
    fireEvent.click(screen.getByRole('button', { name: 'Graph' }))
    expect(screen.getByRole('group', { name: 'Org relationship graph' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    await waitFor(() => { expect(commands.activity).toHaveBeenCalled() })
    expect(screen.queryByLabelText('Search')).toBeNull()
    expect(screen.queryByRole('button', { name: 'All teams' })).toBeNull()
  })

  it('assigns a vacant role from the chart menu and reports the result', async () => {
    const commands = controller()
    page(model, commands)
    assignVacant()
    fireEvent.click(await screen.findByRole('option', { name: /Relay/ }))
    await waitFor(() => { expect(commands.assign).toHaveBeenCalledWith('r-release', 'relay') })
    expect(await screen.findByText('Role assigned')).toBeTruthy()
  })

  it('creates an agent from the New menu', async () => {
    const commands = controller()
    page(model, commands)
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Agent' }))
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Echo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => { expect(commands.createAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Echo', model: 'p/sonnet' })) })
    expect(await screen.findByText('Echo created')).toBeTruthy()
  })

  it('shows loading, error, empty, and offline states', () => {
    const commands = controller()
    page({ ...model, status: 'loading' }, commands)
    expect(screen.getByLabelText('Loading the org')).toBeTruthy()
    cleanup()
    page({ ...model, status: 'error' }, commands)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(commands.reload).toHaveBeenCalled()
    cleanup()
    page({ ...model, people: [], teams: [], roles: [] })
    expect(screen.getByText('No teams or agents yet')).toBeTruthy()
    cleanup()
    page({ ...model, online: false })
    expect(screen.getByRole('status').textContent).toContain('offline')
  })

  it('filters by team, kind, and text, and clears them', () => {
    page()
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'zzz' } })
    expect(screen.getByText('No matches')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Scout' } })
    expect(screen.queryByText('No matches')).toBeNull()
    expect(screen.getByText('Scout')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Growth' }))
    expect(screen.queryByText('Designer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByText('Designer')).toBeTruthy()
  })

  it('reports a refused assignment', async () => {
    const commands = controller({ assign: vi.fn(async () => ({ ok: false, key: 'reason.pending' })) })
    page(model, commands)
    assignVacant()
    fireEvent.click(await screen.findByRole('option', { name: /Relay/ }))
    expect(await screen.findByText('Sent to the Inbox for approval. It applies once approved.')).toBeTruthy()
    expect(applied.ok).toBe(true)
  })

  it('moves focus between chart cards with the arrow keys by their position', () => {
    page()
    const cards = [...document.querySelectorAll<HTMLElement>('[data-nav]')]
    const place = (el: HTMLElement, left: number, top: number): void => {
      const box = { left, top, width: 100, height: 40, right: left + 100, bottom: top + 40, x: left, y: top }
      el.getBoundingClientRect = () => ({ ...box, toJSON: () => ({}) })
    }
    cards.forEach((el, index) => { place(el, (index % 3) * 200, Math.floor(index / 3) * 100) })
    const [first, second] = cards
    first!.focus()
    fireEvent.keyDown(first!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(cards[3])
    fireEvent.keyDown(cards[3]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first!, { key: 'a' })
    first!.blur()
    fireEvent.keyDown(document.body.querySelector('[data-nav]')!, { key: 'ArrowRight' })
  })

  it('resets the team filter from its menu and offers undo on the toast of an assignment', async () => {
    const undo = vi.fn(async () => applied)
    const commands = controller({ assign: vi.fn(async () => ({ ok: true, value: null, undo })) })
    page(model, commands)
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Growth' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Growth' }).find(btn => btn.getAttribute('aria-haspopup') === 'menu')!)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'All teams' }))
    expect(screen.getByRole('button', { name: 'All teams' })).toBeTruthy()
    assignVacant()
    fireEvent.click((await screen.findAllByRole('option'))[0]!)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
    expect(await screen.findByText('Undone')).toBeTruthy()
  })

  it('covers chart, roles, and roster filters, empty states, unassigned assign, and missing-team fallbacks', async () => {
    const commands = controller()
    const rich: OrgModel = {
      ...model,
      people: [
        ...model.people,
        { rev: 1, id: 'sam' as never, kind: 'human', name: 'Sam', status: 'active' },
        { rev: 1, id: 'inv-hold' as never, kind: 'human', name: 'InvHold', status: 'invited', roleId: 'r-inv' },
        { rev: 1, id: 'pbot' as never, kind: 'agent', name: 'PBot', status: 'active', roleId: 'r-orphan', paused: true },
      ],
      teams: [
        ...model.teams,
        { rev: 1, id: 'solo-team' as never, name: 'SoloTeam', purpose: '', owner: 'nobody' },
      ],
      roles: [
        ...model.roles,
        { rev: 1, id: 'r-inv' as never, name: 'InvRole', team: 'solo-team', desc: '', holder: 'inv-hold' },
        { rev: 1, id: 'r-orphan' as never, name: 'OrphanRole', team: 'no-team', desc: '', holder: 'pbot' },
        { rev: 1, id: 'r-ghost-vac' as never, name: 'GhostVac', team: 'no-team', desc: '' },
      ],
    }
    const { rerender } = page(rich, commands)
    expect(screen.getByText('Sam')).toBeTruthy()
    // Assign from an unassigned person card in Chart view
    let samCard: HTMLElement | null = screen.getByRole('button', { name: 'Sam' })
    while (samCard !== null && within(samCard).queryAllByRole('button', { name: 'Assign' }).length === 0) samCard = samCard.parentElement
    fireEvent.click(within(samCard!).getByRole('button', { name: 'Assign' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /GhostVac/ }))
    await waitFor(() => { expect(commands.assign).toHaveBeenCalledWith('r-ghost-vac', 'sam') })

    // Filter by kind = People on Chart view
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'People' }))
    expect(screen.getByText('No matching roles')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Sam' } })
    expect(screen.getByText('Sam')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    // Roles view: team filter, kind filter, assign vacant, empty match
    fireEvent.click(screen.getByRole('button', { name: 'Roles' }))
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Product' }))
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    // Assign vacant role from Roles table
    const assignBtns = screen.getAllByRole('button', { name: 'Assign' })
    fireEvent.click(assignBtns[0]!)
    fireEvent.click(await screen.findByRole('option', { name: /Sam/ }))
    await waitFor(() => { expect(commands.assign).toHaveBeenCalled() })
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'no-such-role' } })
    expect(screen.getByText('No matching roles')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    // Roster view: kind filter, team filter (owner + member), missing-team role, empty match
    fireEvent.click(screen.getByRole('button', { name: 'Roster' }))
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'People' }))
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Product' }))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'no-such-person' } })
    expect(screen.getByText('No matching members')).toBeTruthy()

    // Remove the currently filtered team to cover teamLabel fallback
    rerender(<Org t={t} useModel={useModelOf({ ...rich, teams: [] })} commands={commands} openPeek={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Team' })).toBeTruthy()
  })

  it('covers empty unassigned column, empty assign menu, default empty model, invite close, and toast expiry', async () => {
    const commands = controller()
    const noFree: OrgModel = {
      ...model,
      people: model.people.filter(p => p.id === 'yuki' || p.id === 'ming').map(({ model: _m, ...p }) => p),
    }
    page(noFree, commands)
    expect(screen.queryByText('Everyone has a role')).toBeNull()
    expect(screen.queryByLabelText('Unassigned')).toBeNull()
    assignVacant()
    expect(await screen.findByText('Nothing to assign')).toBeTruthy()
    // Open New -> Agent with no model on any person
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Agent' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // Open New -> Invite people and close it
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Invite people' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // Trigger toast under fake timers so onDone fires
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: 'New' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Team' }))
      fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Ops' } })
      fireEvent.click(screen.getByRole('button', { name: /^Create team/ }))
      await act(async () => { await Promise.resolve() })
      act(() => { vi.advanceTimersByTime(10_000) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('places Teams tab strictly between Graph and Roles, excludes Manage teams from New menu, and manages teams in Teams view', async () => {
    const commands = controller()
    const withDefaultTeam: OrgModel = {
      ...model,
      teams: [
        { ...model.teams[0]!, isDefault: true },
        model.teams[1]!,
      ],
    }
    const { openPeek } = page(withDefaultTeam, commands)

    // Verify top-level segmented tab order: Chart, Graph, Teams, Roles, Roster, Activity
    const switcher = screen.getByRole('button', { name: 'Graph' }).parentElement!
    const tabLabels = within(switcher).getAllByRole('button').map(button => button.textContent?.trim())
    expect(tabLabels).toEqual(['Chart', 'Graph', 'Teams', 'Roles', 'Roster', 'Activity'])

    // Verify + New dropdown only has creation items (no "Manage teams…")
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    const menuItems = (await screen.findAllByRole('menuitem')).map(item => item.textContent?.trim())
    expect(menuItems).toEqual(['Agent', 'Role', 'Team', 'Invite people'])
    expect(menuItems.some(label => /Manage teams/i.test(label ?? ''))).toBe(false)

    // Switch to Teams tab and verify table rows, Default badge, search, peek open, and Edit team
    fireEvent.click(within(switcher).getByRole('button', { name: 'Teams' }))
    expect(screen.getByText('Default')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Product' }))
    expect(openPeek).toHaveBeenCalledWith('team:product')

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Growth' } })
    expect(screen.queryByRole('button', { name: 'Product' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Growth' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    // Edit team via row action
    const editButtons = screen.getAllByRole('button', { name: 'Edit team' })
    fireEvent.click(editButtons[0]!)
    expect(await screen.findByText('Edit team')).toBeTruthy()
  })

  it('shows Default grouping with Add role in Chart when no custom teams exist yet', async () => {
    const commands = controller()
    page({ ...model, teams: [], roles: [] }, commands)
    expect(screen.getByRole('region', { name: 'Default' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Unassigned' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add role' }))
    expect(await screen.findByLabelText('Role name')).toBeTruthy()
  })
})
