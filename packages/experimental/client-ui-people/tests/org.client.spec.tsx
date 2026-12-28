// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** The Org & agents page: views, filters, opening peeks, assigning, and creating an agent. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { Org } from '../src/client/Org.tsx'
import { zh, type PeopleT } from '../src/client/locales.ts'
import { applied, controller, model, t, detailText, useModelOf, useSwitchOfferedOf } from './support.client.tsx'
import type { OrgModel } from '../src/client/controller.ts'

/** A button name with or without the keyboard hint the Button appends to it. */
const hinted = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*Ctrl\\+Enter|\\s*N)?$`)

afterEach(() => {
  cleanup()
  kit.clearAgentActivity('scout')
  kit.clearAgentActivity('relay')
})
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
})

const page = (value: OrgModel = model, commands = controller(), openMessages?: (id?: string) => void) => ({
  commands, ...render(
    <Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(value)} commands={commands} openMessages={openMessages} />,
  ),
})

/** Opens the Fill role picker that shares an ancestor with the vacant Release captain card. */
function assignVacant(): void {
  let node: HTMLElement | null = screen.getByRole('button', { name: 'Release captain · Vacant' })
  while (node !== null && within(node).queryAllByRole('button', { name: 'Fill role' }).length === 0) node = node.parentElement
  fireEvent.click(within(node!).getAllByRole('button', { name: 'Fill role' })[0]!)
}

describe('Org', () => {
  it('offers Switch member only where there is someone to switch between', () => {
    const openMemberSignIn = vi.fn()
    const props = { t, commands: controller(), useModel: useModelOf(model), openMemberSignIn }
    const { rerender } = render(<Org {...props} useSwitchOffered={useSwitchOfferedOf()} />)
    expect(screen.queryByRole('button', { name: /^(Sign in|Switch member)$/ })).toBeNull()
    rerender(<Org {...props} useSwitchOffered={useSwitchOfferedOf(true)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Switch member' }))
    expect(openMemberSignIn).toHaveBeenCalledTimes(1)
  })

  it('hides Invite people from non-manager members and renders CliMark logos across Chart, Graph, Roles, and Roster', async () => {
    const memberSelfModel: OrgModel = {
      ...model,
      people: model.people.map((person) => {
        if (person.id === 'ming') return { ...person, self: true, spaceRole: 'member' as const }
        if (person.id === 'scout') return { ...person, harnessId: 'codex' }
        if (person.id === 'relay') return { ...person, harnessId: 'claude-code' }
        return person
      }),
    }
    const view = render(
      <Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(memberSelfModel)} commands={controller()} />,
    )
    // Chart view shows CliMark for HeldRoleCard (scout -> codex) and FreeCard (relay -> claude-code)
    expect(view.container.querySelector('[data-cli-mark="codex"]')).not.toBeNull()
    expect(view.container.querySelector('[data-cli-mark="claude-code"]')).not.toBeNull()

    // Non-admin member does not see Invite people in + New menu
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    const items = (await screen.findAllByRole('menuitem')).map(item => item.textContent?.trim())
    expect(items).toEqual(['Agent', 'Role', 'Team'])

    // Graph view shows CliMark on CLI agent cards
    fireEvent.click(screen.getByRole('tab', { name: 'Graph' }))
    expect(view.container.querySelector('[data-cli-mark="codex"]')).not.toBeNull()

    // Roles view shows CliMark on held roles
    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))
    expect(view.container.querySelector('[data-cli-mark="codex"]')).not.toBeNull()

    // Roster view shows CliMark on CLI agent rows
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    expect(view.container.querySelector('[data-cli-mark="codex"]')).not.toBeNull()
    expect(view.container.querySelector('[data-cli-mark="claude-code"]')).not.toBeNull()
  })

  it('asks for an agent cluster from the page when the host supplies no launcher of its own', () => {
    const launched = vi.fn()
    const listener = (event: Event) => { launched((event as CustomEvent).detail) }
    window.addEventListener('orsus:launch-org-swarm', listener)
    page()
    fireEvent.click(screen.getByRole('button', { name: 'Agent cluster' }))
    window.removeEventListener('orsus:launch-org-swarm', listener)
    expect(launched).toHaveBeenCalledExactlyOnceWith({ mode: 'session' })
  })

  it('offers no member sign-in without a Space member directory', () => {
    page()
    expect(screen.queryByRole('button', { name: /^(Sign in|Switch member)$/ })).toBeNull()
  })

  it.each(['默认', 'default'])('shows Default for a recorded team with provisioning name %s', async (name) => {
    const commands = controller()
    page({
      ...model,
      teams: [{ ...model.teams[0]!, name, isDefault: true, nameKey: 'team.default' }],
    }, commands)
    expect(within(screen.getByRole('region', { name: 'Default' })).getByRole('heading', { name: 'Default' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Default' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Teams' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit team' }))
    expect(screen.getByRole('textbox', { name: 'Team name' })).toHaveProperty('value', 'Default')
    fireEvent.click(screen.getByRole('button', { name: hinted('Save team') }))
    expect(commands.renameTeam).not.toHaveBeenCalled()
  })

  it('offers localized role assignments from the folded default group', async () => {
    const commands = controller()
    const defaultTeam = { ...model.teams[0]!, name: '默认', nameKey: 'team.default', isDefault: true } as const
    page({
      ...model,
      teams: [defaultTeam, model.teams[1]!],
      roles: [...model.roles, {
        rev: 1, id: brandString<EntityId>('r-orphan'), team: 'missing', name: 'Orphan role', desc: '',
      }],
    }, commands)
    const relay = within(screen.getByRole('region', { name: 'Default' })).getByRole('button', { name: 'Relay' })
    fireEvent.click(within(relay.parentElement!).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByRole('menuitem', { name: 'Orphan role ·' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Release captain · Default' }))
    expect(commands.assign).toHaveBeenCalledWith('r-release', 'relay')
  })

  it('messages an unassigned agent directly from the chart', () => {
    const openMessages = vi.fn()
    page(model, controller(), openMessages)
    const relay = within(screen.getByRole('region', { name: 'Unassigned' })).getByRole('button', { name: 'Relay' })
    fireEvent.click(within(relay.parentElement!).getByRole('button', { name: 'Message' }))
    expect(openMessages).toHaveBeenCalledWith('relay')
  })

  it('uses the localized parent name in the team table and in the role merge picker', async () => {
    const commands = controller()
    const parent = { ...model.teams[0]!, name: '默认', nameKey: 'team.default', isDefault: true } as const
    page({
      ...model,
      teams: [parent, { ...model.teams[1]!, parent: parent.id }],
    }, commands)
    fireEvent.click(screen.getByRole('tab', { name: 'Teams' }))
    const child = screen.getByRole('button', { name: 'Growth' }).closest('tr')!
    expect(within(child).getByText('· Default')).toBeTruthy()
    fireEvent.click(within(child).getByRole('button', { name: 'Delete team' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete team “Growth”?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move roles (1) to' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Default' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete team' }))
    await waitFor(() => { expect(commands.deleteTeam).toHaveBeenCalledWith('growth', 'product') })
    expect(await screen.findByText('Deleted team Growth')).toBeTruthy()
  })

  it('uses the renamed default team and leaves an ordinary team named 默认 as entered', () => {
    page({
      ...model,
      teams: [
        { ...model.teams[0]!, name: '默认', isDefault: false },
        { ...model.teams[1]!, name: 'Core Squad', isDefault: true },
      ],
    })
    expect(within(screen.getByRole('region', { name: 'Core Squad' })).getByRole('button', { name: 'Relay' })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '默认' })).getByRole('heading', { name: '默认' })).toBeTruthy()
  })

  it('keeps an ordinary team named default separate from unassigned members', () => {
    page({ ...model, teams: [{ ...model.teams[0]!, name: 'default', isDefault: false }] })
    expect(within(screen.getByRole('region', { name: 'Unassigned' })).getByRole('button', { name: 'Relay' })).toBeTruthy()
  })

  it('inflects each English subtitle count in folded and unfolded views', () => {
    const people = model.people.filter(person => person.id === 'scout' || person.id === 'yuki')
    const defaultTeam = { ...model.teams[0]!, isDefault: true }
    page({ ...model, people, teams: [defaultTeam] })
    expect(screen.getByText('1 team · 1 agent · 1 person · 1 vacant')).toBeTruthy()

    cleanup()
    page({ ...model, people, teams: model.teams })
    expect(screen.getByText('2 teams · 1 agent · 1 person · 1 vacant · 0 unassigned')).toBeTruthy()

    cleanup()
    page(model)
    expect(screen.getByText('2 teams · 2 agents · 3 people · 1 vacant · 2 unassigned')).toBeTruthy()
  })

  it('uses the same Chinese count wording for one and many', () => {
    const tZh: PeopleT = (key, params) => zh[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''))
    const people = model.people.filter(person => person.id === 'scout' || person.id === 'yuki')
    const single = { ...model, people, teams: [model.teams[0]!] }
    const props = { t: tZh, commands: controller(), useSwitchOffered: useSwitchOfferedOf() }
    const { rerender } = render(<Org {...props} useModel={useModelOf(single)} />)
    expect(screen.getByText('1 个团队 · 1 个智能体 · 1 位成员 · 1 个空缺 · 0 个未分配')).toBeTruthy()
    rerender(<Org {...props} useModel={useModelOf(model)} />)
    expect(screen.getByText('2 个团队 · 2 个智能体 · 3 位成员 · 1 个空缺 · 2 个未分配')).toBeTruthy()
  })

  it('shows an owner, a holder, a vacant role, and an unassigned person beside the chart', () => {
    page()
    for (const [name, shown] of [
      [/^Yuki Lin/, 'Yuki Lin'], ['Scout, Researcher', 'Scout'], ['Release captain · Vacant', 'Release captain'], ['Relay', 'Relay'],
    ] as const) {
      fireEvent.click(screen.getAllByRole('button', { name })[0]!)
      expect(detailText()).toContain(shown)
    }
  })

  it('shows details from the role table and the roster, including a retired agent', () => {
    page()
    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Designer' }))
    expect(detailText()).toContain('Ming')
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    fireEvent.click(screen.getByRole('button', { name: /Pixel/ }))
    expect(detailText()).toContain('Pixel')
  })

  it('lists an agent\'s commands in the ⋯ menu beside its name', () => {
    const { commands } = page()
    fireEvent.click(screen.getByRole('button', { name: 'Relay' }))
    const panel = screen.getByRole('complementary', { name: 'Org & agents' })
    fireEvent.click(within(panel).getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pause' }))
    expect(commands.updateAgent).toHaveBeenCalledWith('relay', { paused: true })
  })

  it('closes the detail panel with Escape', async () => {
    page()
    fireEvent.click(screen.getByRole('button', { name: 'Relay' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Org & agents' })).toBeNull() })
  })

  it.each([
    ['#/org/new-agent', 'New agent'],
    ['#/org/invite', 'Invite people'],
  ])('opens the dialog addressed by %s and returns to the page address', (hash, title) => {
    window.location.hash = hash
    page()
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
    expect(window.location.hash).toBe('#/org')
  })

  it.each(['#/org/peek/scout', '#/org/peek-human/yuki'])('shows the person addressed by %s', (hash) => {
    window.location.hash = hash
    page()
    expect(detailText()).toContain(hash.endsWith('scout') ? 'Scout' : 'Yuki Lin')
  })

  it('ignores a sub-route that names nobody', () => {
    window.location.hash = '#/org/peek/nobody'
    page()
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('shows the graph and activity views and hides the filters on the log', async () => {
    const commands = controller()
    page(model, commands)
    fireEvent.click(screen.getByRole('tab', { name: 'Graph' }))
    expect(screen.getByRole('group', { name: 'Org relationship graph' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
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
    fireEvent.click(screen.getByRole('button', { name: hinted('Create') }))
    await waitFor(() => { expect(commands.createAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Echo', model: 'p/sonnet' })) })
    expect(await screen.findByText('Echo created')).toBeTruthy()
  })

  it('shows loading, error and empty states', () => {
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
  })

  it('starts a first team from the empty organization', () => {
    page({ ...model, people: [], teams: [], roles: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Create team' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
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
    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Product' }))
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    // Assign vacant role from Roles table
    const assignBtns = screen.getAllByRole('button', { name: 'Fill role' })
    fireEvent.click(assignBtns[0]!)
    fireEvent.click(await screen.findByRole('option', { name: /Sam/ }))
    await waitFor(() => { expect(commands.assign).toHaveBeenCalled() })
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'no-such-role' } })
    expect(screen.getByText('No matching roles')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    // Roster view: kind filter, team filter (owner + member), missing-team role, empty match
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'People' }))
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Product' }))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'no-such-person' } })
    expect(screen.getByText('No matching members')).toBeTruthy()

    // Remove the currently filtered team to cover teamLabel fallback
    rerender(<Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf({ ...rich, teams: [] })} commands={commands} />)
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
    page(withDefaultTeam, commands)

    // Verify top-level view tab order: Chart, Graph, Teams, Roles, Roster, Activity
    const switcher = screen.getByRole('tab', { name: 'Graph' }).parentElement!
    const tabLabels = within(switcher).getAllByRole('tab').map(button => button.textContent?.trim())
    expect(tabLabels).toEqual(['Chart', 'Graph', 'Teams', 'Roles', 'Roster', 'Activity'])

    // Verify + New dropdown only has creation items (no "Manage teams…")
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    const menuItems = (await screen.findAllByRole('menuitem')).map(item => item.textContent?.trim())
    expect(menuItems).toEqual(['Agent', 'Role', 'Team', 'Invite people'])
    expect(menuItems.some(label => /Manage teams/i.test(label ?? ''))).toBe(false)

    // Switch to Teams tab and verify table rows, Default badge, search, peek open, and Edit team
    fireEvent.click(within(switcher).getByRole('tab', { name: 'Teams' }))
    expect(screen.getByText('Default')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Product' }))
    expect(detailText()).toContain('Product')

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

  it('reports paused agents with singular and plural counts, including a partial failure', async () => {
    let failRelay = false
    const commands = controller({
      updateAgent: vi.fn(async (id: string) => failRelay && id === 'relay' ? { ok: false, key: 'reason.pending' } : applied),
    })
    page(model, commands)
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    const pause = async (names: readonly string[], text: string): Promise<void> => {
      for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }))
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
      expect(await screen.findByText(text)).toBeTruthy()
    }
    await pause(['Scout'], 'Paused 1 agent')
    await pause(['Scout', 'Relay'], 'Paused 2 agents')
    failRelay = true
    await pause(['Scout', 'Relay'], 'Paused 1 agent, 1 failed')
    await pause(['Relay'], 'Sent to the Inbox for approval. It applies once approved.')
  })

  it('undoes the pause of every agent of a batch, and reports the one that could not be resumed', async () => {
    const undone: string[] = []
    const commands = controller({
      updateAgent: vi.fn(async (id: string) => ({
        ok: true,
        value: null,
        undo: async () => {
          undone.push(id)
          return id === 'relay' && undone.length > 2 ? { ok: false, key: 'reason.undo.changed-since' } : { ok: true, value: null }
        },
      })),
    })
    page(model, commands)
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    const pauseBoth = async (): Promise<void> => {
      for (const name of ['Scout', 'Relay']) fireEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }))
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
      expect(await screen.findByText('Paused 2 agents')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    }
    await pauseBoth()
    expect(await screen.findByText('Undone')).toBeTruthy()
    expect(undone).toEqual(['scout', 'relay'])
    await pauseBoth()
    expect(await screen.findByText('Cannot undo because later changes were made.')).toBeTruthy()
    expect(undone).toHaveLength(4)
  })

  it('counts one and several roles per team', () => {
    page()
    fireEvent.click(screen.getByRole('tab', { name: 'Teams' }))
    expect(screen.getAllByText('2 roles').length).toBeGreaterThan(0)
    expect(screen.getAllByText('1 role').length).toBeGreaterThan(0)
  })
})

describe('dialogs opened from the page', () => {
  const openRelay = (): void => {
    fireEvent.click(screen.getByRole('button', { name: 'Relay' }))
  }

  afterEach(() => { window.location.hash = '' })

  it('keeps the peek open for Escape typed into the search field and closes it for Escape on the page', () => {
    page()
    openRelay()
    expect(detailText()).toContain('No role yet')
    fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'Escape' })
    expect(detailText()).toContain('No role yet')
    fireEvent.keyDown(window, { key: 'a' })
    expect(detailText()).toContain('No role yet')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('complementary', { name: 'Org & agents' })).toBeNull()
  })

  it('creates an agent on the first catalog model when the workspace sets no default', async () => {
    const commands = controller()
    const { defaultModel: _default, ...noDefault } = model
    page(noDefault, commands)
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Agent' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: hinted('Create') })) })
    expect(commands.createAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Echo', model: 'p/sonnet' }))
  })

  it('opens the profile named by a configure address and returns to the page address', async () => {
    window.location.hash = '#/org/configure/scout?from=inbox'
    page()
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(window.location.hash).toBe('#/org')
  })

  it('shows no profile for a requested agent that is not on the roster', () => {
    let request: ((req: { agentId: string }) => void) | undefined
    render(<Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(model)} commands={controller()}
      profileTrigger={{ subscribe: (listener) => { request = listener; return () => undefined } }} />)
    act(() => { request!({ agentId: 'gone' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { request!({ agentId: 'scout' }) })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('retires, restores, and deletes from the profile and reports each on a toast', async () => {
    let request: ((req: { agentId: string; tab?: never }) => void) | undefined
    const commands = controller()
    const { modelOptions: _options, ...noCatalog } = model
    render(<Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(noCatalog)} commands={commands}
      profileTrigger={{ subscribe: (listener) => { request = listener; return () => undefined } }} />)
    const profile = (agentId: string): HTMLElement => {
      act(() => { request!({ agentId }) })
      return screen.getByRole('dialog')
    }
    const press = (container: HTMLElement, name: RegExp): void => { fireEvent.click(within(container).getAllByRole('button', { name })[0]!) }
    const confirm = async (name: string): Promise<void> => {
      await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: hinted(name) }).at(-1)!) })
    }
    const danger = (agentId: string, open: RegExp): void => {
      const dialog = profile(agentId)
      const tab = within(dialog).queryByRole('tab', { name: /Advanced|Danger/ })
      if (tab !== null) fireEvent.click(tab)
      press(dialog, open)
    }
    danger('scout', /Deactivate|Retire/)
    await confirm('Retire')
    expect(commands.retire).toHaveBeenCalled()
    danger('pixel', /Restore/)
    await confirm('Restore')
    expect(await screen.findByText('Pixel restored (configuration only)')).toBeTruthy()
    danger('scout', /Delete/)
    await confirm('Delete permanently')
    expect(await screen.findByText('Scout deleted')).toBeTruthy()

    // Each dialog can also be left without doing anything.
    for (const [agentId, open] of [['scout', /Deactivate|Retire/], ['pixel', /Restore/], ['scout', /Delete/]] as const) {
      danger(agentId, open)
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  })

  it('edits a role from the roles table and closes the editor', async () => {
    page()
    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0]!)
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the only team while roles still belong to it, and deletes it once it has none', async () => {
    const commands = controller()
    const only = [model.teams[0]!]
    const { rerender } = page({ ...model, teams: only, roles: [model.roles[0]!] }, commands)
    fireEvent.click(screen.getByRole('tab', { name: 'Teams' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit team' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    rerender(
      <Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf({ ...model, teams: only, roles: [] })} commands={commands} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete team' }))
    // A role added by someone else while the confirmation is open blocks the deletion.
    const oneRole = { ...model, teams: only, roles: [model.roles[0]!] }
    rerender(<Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(oneRole)} commands={commands} />)
    const dialog = screen.getByRole('dialog', { name: 'Delete team “Product”?' })
    expect(within(dialog).getByRole('alert')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete team' }))
    expect(commands.deleteTeam).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(
      <Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf({ ...model, teams: only, roles: [] })} commands={commands} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete team' }))
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete team' })) })
    expect(commands.deleteTeam).toHaveBeenCalledWith('product', undefined)
  })

  it('moves the roles to a team that appears while the deletion is being confirmed', async () => {
    const commands = controller()
    const only = { ...model, teams: [model.teams[0]!], roles: [] }
    const { rerender } = page(only, commands)
    fireEvent.click(screen.getByRole('tab', { name: 'Teams' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete team' }))
    rerender(<Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(model)} commands={commands} />)
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete team' })) })
    expect(commands.deleteTeam).toHaveBeenCalledWith('product', 'growth')
  })
})

describe('a viewer of the Space', () => {
  it('is offered no new agent, role, team, or invitation', () => {
    page({ ...model, people: [...model.people, { rev: 1, id: 'me' as never, kind: 'human', name: 'Me', status: 'active', self: true, spaceRole: 'guest' }] })
    expect(screen.queryByRole('button', { name: /^New$/ })).toBeNull()
  })
})

describe('team and role rows', () => {
  const pictured = model.people.map(person => person.kind === 'agent' || person.id === 'ming'
    ? { ...person, kind: 'agent' as const, avatar: '#ff0000' } : person)
  // A resting face is one image whose address holds the drawing.
  const chosenColor = (within: Element) => [...within.querySelectorAll<HTMLImageElement>('[data-k="agent"] img')]
    .map(face => decodeURIComponent(face.src)).join('')

  it('opens a team from its row, adds a role from it, and says when the search matches no team', () => {
    page({ ...model, people: pictured })
    fireEvent.click(screen.getByRole('tab', { name: 'Teams' }))
    const row = screen.getByRole('button', { name: 'Product' }).closest('tr')!
    expect(chosenColor(row)).toContain('#ff0000')
    fireEvent.click(within(row).getByRole('button', { name: 'Add role' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.click(row)
    expect(detailText()).toContain('Product')
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'zzz' } })
    expect(screen.queryByRole('button', { name: 'Product' })).toBeNull()
    expect(screen.getByText('No matching teams')).toBeTruthy()
  })

  it.each([
    [{ waiting: [{ id: 'w1' }] }],
    [{ state: 'blocked' }],
  ])('messages a holding agent that needs attention from its role row (%j)', (held) => {
    const openMessages = vi.fn()
    page({
      ...model, people: model.people.map(person => person.id === 'scout' ? { ...person, ...held } as typeof person : person),
    }, controller(), openMessages)
    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))
    const row = screen.getByRole('button', { name: 'Researcher' }).closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: 'Message' }))
    expect(openMessages).toHaveBeenCalledExactlyOnceWith('scout')
    fireEvent.click(row)
    expect(detailText()).toContain('Scout')
  })

  it('shows the chosen look of an agent offered for a vacant role', async () => {
    page({ ...model, people: pictured })
    assignVacant()
    const option = await screen.findByRole('option', { name: /Relay/ })
    expect(chosenColor(option)).toContain('#ff0000')
  })

  it('reflects live session activity across Chart, Roles, and Roster instead of forcing Idle', () => {
    page(model)
    act(() => {
      kit.setAgentActivity('scout', 'tool')
      kit.setAgentActivity('relay', 'thinking')
    })
    const scoutCard = screen.getByRole('button', { name: 'Scout, Researcher' })
    const relayCard = screen.getByRole('button', { name: 'Relay' })
    expect(scoutCard.textContent).toContain('Working')
    expect(scoutCard.querySelector('[data-k="agent"]')?.getAttribute('data-act')).toBe('tool')
    expect(relayCard.textContent).toContain('Thinking')
    expect(relayCard.querySelector('[data-k="agent"]')?.getAttribute('data-act')).toBe('thinking')

    fireEvent.click(screen.getByRole('tab', { name: 'Roles' }))
    const researcherRow = screen.getByRole('button', { name: 'Researcher' }).closest('tr')!
    expect(researcherRow.textContent).toContain('Working')

    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    expect(screen.getByRole('button', { name: /Scout/ }).textContent).toContain('Working')
    expect(screen.getByRole('button', { name: /Relay/ }).textContent).toContain('Thinking')
  })

  it('moves the face of an agent on a card only while it works', () => {
    page(model)
    const face = (name: string): Element | null => screen.getByRole('button', { name }).querySelector('[data-bot-live]')
    act(() => { kit.setAgentActivity('relay', 'approval') })
    expect(face('Relay')).toBeNull()
    act(() => { kit.setAgentActivity('relay', 'thinking') })
    expect(face('Relay')).not.toBeNull()
    act(() => { kit.setAgentActivity('relay', 'idle') })
    expect(face('Relay')).toBeNull()
  })

  it('excludes removed Space members from active counts, unassigned chart cards, rosters, and role pickers', () => {
    const withRemoved: OrgModel = {
      ...model,
      people: [
        ...model.people,
        { rev: 1, id: brandString<EntityId>('ex-member'), kind: 'human', name: 'Former Member', status: 'removed', email: 'ex@acme.co' },
      ],
    }
    page(withRemoved)
    expect(screen.getByText('2 teams · 2 agents · 3 people · 1 vacant · 2 unassigned')).toBeTruthy()
    expect(screen.queryByText('Former Member')).toBeNull()
    assignVacant()
    expect(screen.queryByRole('option', { name: /Former Member/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    expect(screen.queryByText('Former Member')).toBeNull()
  })
})

describe('Org Undo and the next action', () => {
  it('takes its notice away when another action starts', async () => {
    let started: () => void = () => undefined
    page(model, controller({
      assign: vi.fn(async () => ({ ok: true, value: null, undo: vi.fn(async () => applied) })),
      onPersonAction: vi.fn((listener: () => void) => { started = listener; return () => undefined }),
    }))
    assignVacant()
    fireEvent.click((await screen.findAllByRole('option'))[0]!)
    await screen.findByRole('button', { name: 'Undo' })
    act(() => { started() })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})

describe('bulk retire of selected agents', () => {
  const page = (commands: ReturnType<typeof controller>) => {
    render(<Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(model)} commands={commands} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    for (const name of ['Scout', 'Relay']) fireEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }))
    const bar = screen.getByRole('toolbar', { name: '2 selected' })
    expect(within(bar).getByText('Acts on agents only; people are not changed')).toBeTruthy()
    fireEvent.click(within(bar).getByRole('button', { name: 'Retire…' }))
    return screen.getByRole('dialog', { name: 'Retire the selected agents?' })
  }

  it('retires every selected agent after one confirmation that names them all', async () => {
    const commands = controller()
    const dialog = page(commands)
    expect(within(dialog).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Scout', 'Relay'])
    expect(commands.retire).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retire' }))
    expect(await screen.findByText('Agents retired: 2')).toBeTruthy()
    expect(vi.mocked(commands.retire).mock.calls).toEqual([['scout', null, false], ['relay', null, false]])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names what could not be retired, keeps it selected, and forces only the ones still in use', async () => {
    const retire = vi.fn(async (id: string, _to: string | null, force?: boolean) =>
      id === 'scout' && force !== true ? { ok: false, key: 'reason.in-use', bindings: ['Weekly brief'] }
        : id === 'relay' ? { ok: false, key: 'reason.pending' } : applied)
    const dialog = page(controller({ retire }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retire' }))
    expect(await screen.findByText('Scout: Weekly brief')).toBeTruthy()
    expect(screen.getByText('Relay: Sent to the Inbox for approval. It applies once approved.')).toBeTruthy()
    for (const name of ['Scout', 'Relay']) {
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: `Select ${name}`, hidden: true }).checked).toBe(true)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Stop and retire' }))
    expect(await screen.findByText('Agents retired: 1')).toBeTruthy()
    expect(retire).toHaveBeenLastCalledWith('scout', null, true)
    expect(retire).toHaveBeenCalledTimes(3)
    expect(screen.getByText('Relay: Sent to the Inbox for approval. It applies once approved.')).toBeTruthy()
  })
})
