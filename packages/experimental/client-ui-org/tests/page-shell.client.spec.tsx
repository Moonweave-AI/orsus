// @vitest-environment jsdom
/** The page's views, filter, notices, expanded drawers, and headings follow the shared organization data. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import type { SpaceMemberDirectory } from '@moonweaveai/dsh-client-ui-space/client'
import type { AgentRoster, RosterAgent } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import { brandString } from '@moonweaveai/dsh-brand'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartView } from '../src/chart/types.ts'
import { entityId, type OrgEntity } from '../src/page/entity.ts'
import { en, zh } from '../src/page/locales.ts'
import { DETAIL_PANEL_ID, ORG_PEEK, PANEL_ID } from '../src/page/mount.ts'
import { en as governance } from '../src/governance/locales.ts'
import { chart, members } from './org.fixture.client.ts'
import { disposeShells, setupShell, type Shell } from './shell.client.ts'
import { ok, refuse } from './support.client.ts'

afterEach(async () => {
  await disposeShells()
  vi.restoreAllMocks()
})

const offline = refuse(new RemoteError('gateway/internal', 'offline', {}))
const patch = (shell: Shell, next: Partial<SpaceMemberDirectory>): void => {
  shell.directory.set({ ...shell.directory.getSnapshot(), ...next })
}
const press = async (view: ReturnType<Shell['page']>, name: string): Promise<void> => {
  await act(async () => { fireEvent.click(view.getByRole('button', { name })) })
}
const tab = (view: ReturnType<Shell['page']>, name: string): void => {
  fireEvent.click(view.getByRole('tab', { name }))
}
/** Pick an option of a select control through its hidden native select. */
const choose = (view: ReturnType<Shell['page']>, label: string, value: string): void => {
  const trigger = view.getAllByRole('button').find(button => button.getAttribute('aria-label') === label)!
  fireEvent.change(trigger.parentElement!.querySelector('select')!, { target: { value } })
}
/** Open the New menu and choose one entry. */
const create = async (view: ReturnType<Shell['page']>, name: string): Promise<void> => {
  await press(view, en['page.new'])
  await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name })) })
}
const disabled = async (view: ReturnType<Shell['page']>, name: string): Promise<boolean> => {
  await press(view, en['page.new'])
  const item = await screen.findByRole('menuitem', { name })
  const off = item.hasAttribute('disabled') || item.getAttribute('aria-disabled') === 'true'
  fireEvent.keyDown(item, { key: 'Escape' })
  return off
}

const row = (residentId: string, name: string, patch: Partial<RosterAgent>): RosterAgent => ({
  residentId, name, status: 'active', frozen: false, revision: 1, personaPageId: `persona-${residentId}`, roles: [], ...patch,
})

describe('page header and filters', () => {
  it('opens each creation drawer, preselecting the filtered team for a new role', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    expect(await disabled(view, en['page.newAgent'])).toBe(true)
    await create(view, en['page.invite'])
    await create(view, en['page.newRole'])
    choose(view, en['filter.team'], 'research')
    await create(view, en['page.newRole'])
    await create(view, en['page.newTeam'])
    expect(shell.sidePeek.open.mock.calls).toEqual([
      [{ kind: ORG_PEEK, id: 'invite:' }], [{ kind: ORG_PEEK, id: 'new-role:' }],
      [{ kind: ORG_PEEK, id: 'new-role:research' }], [{ kind: ORG_PEEK, id: 'new-team:' }],
    ])
    await shell.provideAgents()
    await create(view, en['page.newAgent'])
    expect(shell.agents.create).toHaveBeenCalledExactlyOnceWith({})
  })

  it('searches, filters by kind, toggles labels, and opens graph nodes', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    expect(view.getByRole('group', { name: en['chart.label'] })).toBeTruthy()
    await press(view, 'Team: Product')
    expect(shell.sidePeek.open).toHaveBeenCalledWith({ kind: ORG_PEEK, id: 'team:product' })
    fireEvent.change(view.getByLabelText(en['filter.search']), { target: { value: 'drift' } })
    expect(view.queryByRole('button', { name: 'Team: Product' })).toBeNull()
    expect(view.getByRole('button', { name: 'Unassigned agent: Drifter' })).toBeTruthy()
    fireEvent.change(view.getByLabelText(en['filter.search']), { target: { value: '' } })
    choose(view, en['filter.kind'], 'team')
    expect(view.queryByRole('button', { name: 'Unassigned agent: Drifter' })).toBeNull()
    tab(view, en['tab.graph'])
    const labels = view.getByRole('button', { name: en['graph.labels'] })
    expect(labels.getAttribute('aria-pressed')).toBe('true')
    await press(view, en['graph.labels'])
    expect(labels.getAttribute('aria-pressed')).toBe('false')
    // Without the agent drawers an agent node opens nothing.
    choose(view, en['filter.kind'], 'all')
    await press(view, 'Agent: Analyst')
    expect(shell.agents.open).not.toHaveBeenCalled()
  })

  it('rereads both sources and the member directory on refresh', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    const reads = shell.orgChart.getChart.mock.calls.length
    const refreshes = shell.spaceMembers.refresh.mock.calls.length
    await press(view, en['page.refresh'])
    expect(shell.orgChart.getChart.mock.calls.length).toBe(reads + 1)
    expect(shell.spaceMembers.refresh.mock.calls.length).toBe(refreshes + 1)
  })

  it('shows the signed-in member and offers a switch', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await act(async () => { patch(shell, { signedInName: 'Ada', members: [] }) })
    expect(view.getByText(en['page.signedIn'].replace('{name}', 'Ada'))).toBeTruthy()
    await press(view, en['page.switchMember'])
    expect(shell.spaceMembers.openSignIn).toHaveBeenCalledOnce()
  })

  it('renders the safety controls only while they are open', async () => {
    const shell = await setupShell()
    const view = shell.page()
    expect(view.queryByRole('region', { name: en['page.safety'] })).toBeNull()
    await press(view, en['page.safety'])
    expect(view.getByRole('region', { name: en['page.safety'] })).toBeTruthy()
    await press(view, en['page.safety'])
    expect(view.queryByRole('region', { name: en['page.safety'] })).toBeNull()
  })

  it('keeps the page while the directory is still loading, and ignores setup without a Space plugin', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await act(async () => { patch(shell, { status: 'loading', spaceId: null, members: [] }) })
    expect(view.queryByText(en['page.noSpace'])).toBeNull()
    tab(view, en['tab.roster'])
    expect(view.getByText(en['notice.membersLoading'])).toBeTruthy()
    await act(async () => { patch(shell, { status: 'unavailable', spaceId: 'studio' }) })
    expect(view.getByText(en['notice.membersUnavailable'])).toBeTruthy()
    await act(async () => { patch(shell, { spaceId: null }) })
    await press(view, en['page.setupSpace'])
    expect(view.getByText(en['page.noSpace'])).toBeTruthy()
  })
})

describe('organization notices', () => {
  it('shows loading, then a retryable failure, then keeps the last chart as stale after a failed reread', async () => {
    const shell = await setupShell()
    const gate = Promise.withResolvers<typeof offline>()
    shell.orgChart.getChart.mockReturnValueOnce(gate.promise)
    const view = shell.page()
    expect(view.getByText(en['page.loading'])).toBeTruthy()
    expect(view.getByRole('tabpanel').getAttribute('aria-busy')).toBe('true')
    expect(view.queryByRole('status', { name: en['page.readOnly'] })).toBeNull()
    expect(view.queryByText(en['page.readOnly'])).toBeNull()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => { gate.resolve(offline) })
    expect(logged).toHaveBeenCalled()
    tab(view, en['tab.roles'])
    expect(view.getByRole('alert').textContent).toContain(en['error.generic'])
    await press(view, en['error.retry'])
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.getByRole('button', { name: en['roles.assign'] })).toBeTruthy()
    shell.orgChart.getChart.mockRejectedValue(new Error('socket closed'))
    await press(view, en['page.refresh'])
    expect(view.getByRole('alert').textContent).toContain(en['error.transport'])
    expect(view.getByRole('button', { name: en['roles.assign'] })).toBeTruthy()
    tab(view, en['tab.graph'])
    expect(view.getByRole('alert').textContent).toContain(en['error.transport'])
    expect(view.getByRole('button', { name: 'Team: Product' })).toBeTruthy()
  })

  it.each([
    { error: new RemoteError('org-chart/forbidden', 'no', {}), key: 'notice.chartForbidden' as const },
    { error: new RemoteError('org-chart/unauthenticated', 'no', { reason: 'x' }), key: 'error.unauthenticated' as const },
  ])('withdraws the chart for $error.code without offering a retry', async ({ error, key }) => {
    const shell = await setupShell()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    shell.orgChart.getChart.mockResolvedValue(refuse(error))
    await press(view, en['page.refresh'])
    expect(view.getByRole('status').textContent).toBe(en[key])
    expect(view.queryByRole('button', { name: 'Team: Product' })).toBeNull()
  })

  it.each([
    { error: new RemoteError('resident-profile/forbidden', 'no', { reason: 'x' }), key: 'notice.rosterForbidden' as const },
    { error: new RemoteError('resident-profile/unauthenticated', 'no', { reason: 'x' }), key: 'error.unauthenticated' as const },
    { error: new RemoteError('gateway/internal', 'no', {}), key: 'notice.rosterFailed' as const },
  ])('reports a roster read refused with $error.code on the roster view', async ({ error, key }) => {
    const shell = await setupShell()
    shell.listRoster.mockResolvedValue(refuse(error))
    const view = shell.page()
    await act(async () => {})
    tab(view, en['tab.roster'])
    expect(view.getByText(en[key])).toBeTruthy()
  })
})

describe('role list and roster rows', () => {
  const sealed: OrgChartView = { canEdit: true, circles: [
    ...chart.circles,
    { id: 'quiet', revision: 1, coordinatorRoleId: 'quiet-coordinator', name: 'Quiet', responsibility: 'Rest', roles: [] },
    { id: 'sealed', revision: 1, coordinatorRoleId: 'sealed-coordinator', name: 'Sealed', responsibility: 'Hide', roles: [
      { id: 'secret', name: 'Secret', responsibility: 'Hide', filled: true },
    ] },
    { id: 'old', revision: 1, coordinatorRoleId: 'old-coordinator', name: 'Old', responsibility: 'Gone', archivedAt: 1, roles: [] },
  ] }

  it('opens roles, teams, and holders, and lists teams without roles and archived teams', async () => {
    const shell = await setupShell()
    shell.orgChart.getChart.mockResolvedValue(ok(sealed))
    await shell.provideAgents()
    const view = shell.page()
    await act(async () => {})
    tab(view, en['tab.roles'])
    for (const name of ['Lead', 'Product', 'Ada', 'Analyst', en['roles.assign'], 'Quiet', en['team.newRole'], 'Old']) {
      fireEvent.click(view.getAllByRole('button', { name }).at(name === en['team.newRole'] ? -1 : 0)!)
    }
    const secret = view.getByRole('button', { name: 'Secret' }).closest('tr') as HTMLTableRowElement
    expect(within(secret).getByText(en['roles.hidden'])).toBeTruthy()
    expect(within(secret).getByText(en['roles.filled'])).toBeTruthy()
    fireEvent.click(within(secret).getByRole('button', { name: en['roles.manage'] }))
    expect(shell.sidePeek.open.mock.calls.map(call => call[0].id)).toEqual([
      'role:lead', 'team:product', 'member:ada', 'role:reviewer', 'team:quiet', 'new-role:quiet', 'team:old', 'role:secret',
    ])
    expect(shell.agents.open).toHaveBeenCalledWith('res-1')
    fireEvent.change(view.getByLabelText(en['filter.search']), { target: { value: 'zzz' } })
    expect(view.getByText(en['roles.empty'])).toBeTruthy()
    fireEvent.change(view.getByLabelText(en['filter.search']), { target: { value: '' } })
    choose(view, en['filter.team'], 'quiet')
    expect(view.getAllByRole('button', { name: en['team.newRole'] })).toHaveLength(1)
    expect(view.queryByRole('button', { name: 'Lead' })).toBeNull()
    choose(view, en['filter.kind'], 'agent')
    expect(view.getByText(en['roles.empty'])).toBeTruthy()
    tab(view, en['tab.roster'])
    expect(view.getByText(en['roster.empty'])).toBeTruthy()
  })

  it('labels every agent state and daily spend, and each member state', async () => {
    const shell = await setupShell()
    const agents: AgentRoster = { canManage: true, humans: [], agents: [
      row('a', 'Frozen', { frozen: true, dailySpendUsd: 2 }),
      row('b', 'Paused', { paused: true, dailySpendUsd: 5, dailyBudgetUsd: 4 }),
      row('c', 'Idle', { dailySpendUsd: 1, dailyBudgetUsd: 0 }),
      row('d', 'Trial', { status: 'restoring' }),
    ] }
    shell.orgChart.getChart.mockResolvedValue(ok({ canEdit: true, circles: [{
      id: 'team', revision: 1, name: 'Team', responsibility: 'Work', coordinatorRoleId: 'ghost', roles: [
        { id: 'ghost', name: 'Ghost', responsibility: 'x', filled: true, holder: { kind: 'agent', id: 'gone', name: 'Gone' } },
        { id: 'former', name: 'Former', responsibility: 'x', filled: true, holder: { kind: 'human', id: 'left', name: 'Left' } },
      ],
    }] }))
    shell.listRoster.mockResolvedValue(ok(agents))
    await act(async () => { patch(shell, { members: members.map((member, index) => ({ ...member, pendingInvitation: index === 1 })) }) })
    const view = shell.page()
    await act(async () => {})
    tab(view, en['tab.roster'])
    const cells = (name: string): string => view.getByRole('button', { name }).closest('tr')?.textContent ?? ''
    expect(cells('Frozen')).toContain(en['agent.status.frozen'])
    expect(cells('Frozen')).toContain('$2.00')
    expect(cells('Paused')).toContain(en['agent.status.paused'])
    expect(view.getByRole('progressbar').getAttribute('data-over')).toBe('true')
    expect(view.getByRole('progressbar').getAttribute('value')).toBe('4')
    expect(cells('Idle')).toContain(en['agent.status.active'])
    expect(cells('Idle')).toContain('$1.00')
    expect(cells('Trial')).toContain(en['agent.status.restoring'])
    expect(cells('Trial')).toContain(en['spend.none'])
    expect(cells('Gone')).toContain(en['agent.status.unknown'])
    expect(cells('Left')).toContain(en['agent.status.unknown'])
    expect(cells('Grace')).toContain(en['roster.invitePending'])
    expect(cells('Ada')).toContain(en['space.role.owner'])
    expect(cells('Ada')).toContain(en['roster.you'])
  })

  it('opens a member from the roster', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await act(async () => {})
    tab(view, en['tab.roster'])
    await press(view, 'Grace')
    expect(shell.sidePeek.open).toHaveBeenCalledWith({ kind: ORG_PEEK, id: 'member:grace' })
  })
})

describe('agent roster availability', () => {
  it('reports an absent roster, then reads it once its Remote appears', async () => {
    const shell = await setupShell({ roster: false })
    const view = shell.page()
    await act(async () => {})
    tab(view, en['tab.roster'])
    expect(view.getByText(en['notice.rosterUnavailable'])).toBeTruthy()
    await act(async () => { shell.provideRoster() })
    await view.findByRole('button', { name: 'Drifter' })
    expect(view.queryByText(en['notice.rosterUnavailable'])).toBeNull()
  })

  it('rereads after the agent drawers report a change, and withdraws their commands when they unload', async () => {
    const shell = await setupShell()
    shell.page()
    const unload = await shell.provideAgents()
    const reads = shell.listRoster.mock.calls.length
    await act(async () => { shell.changeAgents() })
    expect(shell.listRoster.mock.calls.length).toBe(reads + 1)
    await act(async () => { await unload() })
    expect(shell.runtime.ctx.get('uiHireAgent')).toBeUndefined()
    await act(async () => { shell.changeAgents() })
    expect(shell.listRoster.mock.calls.length).toBe(reads + 1)
  })
})

describe('drawers, expanded pages, and headings', () => {
  const heading = (shell: Shell, entity: OrgEntity | string): string => {
    const id = typeof entity === 'string' ? brandString<PeekId>(entity) : entityId(entity)
    return shell.peeks[0]!.crumbs(id).getSnapshot().at(-1)!.label
  }

  it('titles every drawer from current data and follows the locale', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    expect([
      heading(shell, { type: 'team', id: 'product' }), heading(shell, { type: 'team', id: 'none' }),
      heading(shell, { type: 'role', id: 'lead' }), heading(shell, { type: 'role', id: 'none' }),
      heading(shell, { type: 'member', id: 'ada' }), heading(shell, { type: 'member', id: 'none' }),
      heading(shell, { type: 'new-team' }), heading(shell, { type: 'new-role' }), heading(shell, { type: 'invite' }),
      heading(shell, 'garbage'),
    ]).toEqual([
      'Product', en['team.kind'], 'Lead', en['role.kind'], 'Ada', en['member.kind'],
      en['team.new'], en['role.new'], en['invite.title'], en.panel,
    ])
    const team = shell.peeks[0]!.crumbs(entityId({ type: 'new-team' }))
    expect(shell.peeks[0]!.crumbs(entityId({ type: 'new-team' }))).toBe(team)
    await act(async () => { shell.locale.setLocale('zh') })
    expect(team.getSnapshot().at(-1)!.label).toBe(zh['team.new'])
    expect(shell.crumbs.get(PANEL_ID)!.getSnapshot().at(-1)!.label).toBe(zh.panel)
  })

  it('expands a drawer into a page that swaps and dismisses itself', async () => {
    const shell = await setupShell()
    const detail = shell.detail()
    expect(detail.getByText(en['drawer.missing'])).toBeTruthy()
    expect(shell.crumbs.get(DETAIL_PANEL_ID)!.getSnapshot()).toEqual([])
    await act(async () => { shell.peeks[0]!.expand(entityId({ type: 'new-team' })) })
    expect(shell.layout.selectPanel).toHaveBeenCalledWith(DETAIL_PANEL_ID)
    expect(shell.crumbs.get(DETAIL_PANEL_ID)!.getSnapshot().at(-1)!.label).toBe(en['team.new'])
    fireEvent.change(detail.getByLabelText(en['team.name']), { target: { value: 'Support' } })
    fireEvent.change(detail.getByLabelText(en['team.responsibility']), { target: { value: 'Help' } })
    shell.orgChart.createCircle.mockResolvedValueOnce(ok({ id: 'research' }))
    await act(async () => { fireEvent.click(detail.getByRole('button', { name: en['form.create'] })) })
    expect(detail.getByRole('heading', { name: 'Research' })).toBeTruthy()
    await act(async () => { shell.peeks[0]!.expand(entityId({ type: 'member', id: 'grace' })) })
    await act(async () => { fireEvent.click(detail.getByRole('button', { name: en['member.remove'] })) })
    await act(async () => { fireEvent.click(detail.getByRole('button', { name: en['member.remove'] })) })
    expect(shell.layout.selectPanel).toHaveBeenLastCalledWith(PANEL_ID)
  })

  it('opens nothing new when the side peek refuses to leave the finished drawer', async () => {
    const shell = await setupShell()
    const view = shell.drawer(entityId({ type: 'new-team' }))
    fireEvent.change(await view.findByLabelText(en['team.name']), { target: { value: 'Support' } })
    fireEvent.change(view.getByLabelText(en['team.responsibility']), { target: { value: 'Help' } })
    shell.sidePeek.back.mockReturnValueOnce(false)
    await act(async () => { fireEvent.click(view.getByRole('button', { name: en['form.create'] })) })
    expect(shell.sidePeek.open).not.toHaveBeenCalled()
  })

  it('keeps unsaved input across a reopen and drops it when another member signs in', async () => {
    const shell = await setupShell()
    const first = shell.drawer(entityId({ type: 'new-team' }))
    fireEvent.change(await first.findByLabelText(en['team.name']), { target: { value: 'Kept' } })
    first.unmount()
    const second = shell.drawer(entityId({ type: 'new-team' }))
    expect(second.getByLabelText<HTMLInputElement>(en['team.name']).value).toBe('Kept')
    await act(async () => { patch(shell, { spaceTitle: 'Renamed' }) })
    expect(second.getByLabelText<HTMLInputElement>(en['team.name']).value).toBe('Kept')
    await act(async () => { patch(shell, { identity: 'studio:grace' }) })
    expect(second.getByLabelText<HTMLInputElement>(en['team.name']).value).toBe('')
  })

  it('says why a drawer has no subject: loading, a retryable or final read failure, or a missing record', async () => {
    const shell = await setupShell()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const gate = Promise.withResolvers<typeof offline>()
    shell.orgChart.getChart.mockReturnValueOnce(gate.promise)
    const view = shell.drawer(entityId({ type: 'team', id: 'nowhere' }))
    expect(view.getByText(en['page.loading'])).toBeTruthy()
    await act(async () => { gate.resolve(offline) })
    await press(view, en['error.retry'])
    expect(view.getByText(en['drawer.missing'])).toBeTruthy()
    shell.orgChart.getChart.mockResolvedValue(refuse(new RemoteError('org-chart/forbidden', 'no', {})))
    await act(async () => { shell.setAccess(new AbortController().signal) })
    expect(view.getByText(en['notice.chartForbidden'])).toBeTruthy()
    expect(view.queryByRole('button', { name: en['error.retry'] })).toBeNull()
  })

  it.each([
    { entity: { type: 'role', id: 'none' } as const },
    { entity: { type: 'new-team' } as const },
    { entity: { type: 'new-role' } as const },
    { entity: { type: 'team', id: 'product' } as const },
    { entity: { type: 'role', id: 'lead' } as const },
  ])('shows no $entity.type form without a readable chart', async ({ entity }) => {
    const shell = await setupShell()
    shell.orgChart.getChart.mockResolvedValue(refuse(new RemoteError('org-chart/forbidden', 'no', {})))
    const view = shell.drawer(entityId(entity))
    await act(async () => {})
    expect(view.getByText(en['notice.chartForbidden'])).toBeTruthy()
    expect(view.queryByRole('textbox')).toBeNull()
  })

  it('reports an unknown member or a malformed identity', async () => {
    const shell = await setupShell()
    const view = shell.drawer(entityId({ type: 'member', id: 'nobody' }))
    await act(async () => {})
    expect(view.getByText(en['member.missing'])).toBeTruthy()
    view.unmount()
    const broken = shell.drawer(brandString<PeekId>('role:'))
    expect(broken.getByText(en['drawer.missing'])).toBeTruthy()
  })

  it('returns to a clean roster when Space member management is opened', async () => {
    const shell = await setupShell()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    fireEvent.change(view.getByLabelText(en['filter.search']), { target: { value: 'x' } })
    await act(async () => { shell.adopted[0]?.() })
    expect(view.getByRole('tab', { name: en['tab.roster'] }).getAttribute('aria-selected')).toBe('true')
    expect(view.getByLabelText<HTMLInputElement>(en['filter.search']).value).toBe('')
  })

  it('draws the sidebar glyph', async () => {
    const shell = await setupShell()
    const entry = shell.runtime.slots.entries('sidebar.panellist')[0]!
    const view = shell.runtime.renderSlot('sidebar.panellist', { size: 18, active: false })
    expect(view.container.querySelector('svg')?.getAttribute('width')).toBe('18')
    const options = entry.options
    expect('label' in options && typeof options.label === 'function' ? options.label() : undefined).toBe(en.nav)
  })
})

describe('safety controls', () => {
  const board = { circles: [], targets: [], threads: [], alerts: [], watchdogAvailable: false }

  it.each([{ workspace: true }, { workspace: false }])('mounts the Bus board with native chat: $workspace', async ({ workspace }) => {
    const shell = await setupShell()
    const startSession = vi.fn()
    if (workspace) shell.runtime.ctx.provide('uiWorkspace', { startSession } as never)
    const getBoard = vi.fn(async () => ok({
      ...board, targets: [{ id: 'r', name: 'Operator', circleIds: [], canDispatch: true }],
    }))
    await act(async () => { shell.runtime.remote.provideNamespaces({ orgGovernance: { getBoard } }) })
    const view = shell.page()
    await press(view, en['page.safety'])
    expect(await view.findByRole('heading', { name: governance['panel.title'] })).toBeTruthy()
    expect(getBoard).toHaveBeenCalledOnce()
    const chat = view.queryByRole('button', { name: governance['dispatch.chat'] })
    expect(chat !== null).toBe(workspace)
    if (chat !== null) fireEvent.click(chat)
    expect(startSession).toHaveBeenCalledTimes(workspace ? 1 : 0)
  })
})
