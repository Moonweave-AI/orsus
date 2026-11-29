// @vitest-environment jsdom
/** A member who is not the owner reads the structure; the owner also sets a team's coordinator. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartView } from '../src/chart/types.ts'
import { entityId, type OrgEntity } from '../src/page/entity.ts'
import { en } from '../src/page/locales.ts'
import { buildOrgModel, coordinatorOf } from '../src/page/model.ts'
import { chart } from './org.fixture.client.ts'
import { disposeShells, setupShell } from './shell.client.ts'
import { ok, refuse } from './support.client.ts'

afterEach(async () => {
  await disposeShells()
  vi.restoreAllMocks()
})

const signalArg = expect.any(AbortSignal) as AbortSignal
const viewerChart: OrgChartView = { ...chart, canEdit: false }
const press = async (view: { getByRole: (role: string, options: { name: string }) => HTMLElement }, name: string): Promise<void> => {
  await act(async () => { fireEvent.click(view.getByRole('button', { name })) })
}

async function drawer(entity: OrgEntity, owned: boolean) {
  const shell = await setupShell()
  shell.orgChart.getChart.mockResolvedValue(ok(owned ? chart : viewerChart))
  const view = shell.drawer(entityId(entity))
  await act(async () => {})
  return { shell, view }
}

describe('read-only organization', () => {
  it('offers a non-owner no structure edits and says why', async () => {
    const shell = await setupShell()
    shell.orgChart.getChart.mockResolvedValue(ok(viewerChart))
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    expect(view.getByText(en['page.readOnly'])).toBeTruthy()
    await press(view, en['page.new'])
    expect(screen.queryByRole('menuitem', { name: en['page.newTeam'] })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: en['page.newRole'] })).toBeNull()
    expect(screen.getByRole('menuitem', { name: en['page.invite'] })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menuitem', { name: en['page.invite'] }), { key: 'Escape' })
    fireEvent.click(view.getByRole('tab', { name: en['tab.roles'] }))
    expect(view.getAllByRole('button', { name: en['roles.view'] }).length).toBeGreaterThan(0)
    expect(view.queryByRole('button', { name: en['roles.assign'] })).toBeNull()
  })

  it('withholds New agent from a viewer who cannot manage agents', async () => {
    const shell = await setupShell()
    shell.orgChart.getChart.mockResolvedValue(ok(viewerChart))
    shell.listRoster.mockResolvedValue(ok({ canManage: false, humans: [], agents: [] }))
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    await act(async () => {})
    await press(view, en['page.new'])
    expect(screen.queryByRole('menuitem', { name: en['page.newAgent'] })).toBeNull()
  })

  it('shows a team read-only, with its coordinator and no edit controls', async () => {
    const { shell, view } = await drawer({ type: 'team', id: 'product' }, false)
    expect(view.getByLabelText<HTMLInputElement>(en['team.name']).disabled).toBe(true)
    expect(view.getByText(en['drawer.readOnly'])).toBeTruthy()
    for (const name of [en['form.save'], en['team.archive'], en['team.newRole'], en['team.newSubteam'], en['role.assign']]) {
      expect(view.queryByRole('button', { name })).toBeNull()
    }
    expect(shell.orgChart.listAssignmentCandidates).not.toHaveBeenCalled()
  })

  it('shows a role read-only', async () => {
    const { shell, view } = await drawer({ type: 'role', id: 'lead' }, false)
    expect(view.getByLabelText<HTMLInputElement>(en['role.name']).disabled).toBe(true)
    expect(view.getByText(en['drawer.readOnly'])).toBeTruthy()
    for (const name of [en['form.save'], en['role.unassign'], en['role.handoff'], en['role.assign']]) {
      expect(view.queryByRole('button', { name })).toBeNull()
    }
    expect(shell.orgChart.listAssignmentCandidates).not.toHaveBeenCalled()
  })

  it.each(['new-team', 'new-role'] as const)('replaces the %s form with the owner-only notice', async (type) => {
    const { view } = await drawer({ type }, false)
    expect(view.getByText(en['drawer.readOnly'])).toBeTruthy()
    expect(view.queryByRole('button', { name: en['form.create'] })).toBeNull()
  })
})

describe('team coordinator', () => {
  const withCoordinator: OrgChartView = {
    ...chart,
    circles: chart.circles.map(circle => circle.id === 'product'
      ? { ...circle, coordinatorRoleId: 'lead' } : circle),
  }

  it('reads the coordinator from the coordinator role holder', () => {
    const model = buildOrgModel(withCoordinator, undefined, [])
    const [product, research] = model.teams
    expect(coordinatorOf(model, product!)?.name).toBe('Ada')
    expect(coordinatorOf(model, research!)).toBeUndefined()
    expect(model.roles.find(role => role.id === 'lead')?.coordinator).toBe(true)
  })

  it('names the coordinator and tags the coordinator role', async () => {
    const shell = await setupShell()
    shell.orgChart.getChart.mockResolvedValue(ok(withCoordinator))
    const team = shell.drawer(entityId({ type: 'team', id: 'product' }))
    await act(async () => {})
    expect(team.getByText('Ada', { selector: 'p' })).toBeTruthy()
    const role = shell.drawer(entityId({ type: 'role', id: 'lead' }))
    await act(async () => {})
    expect(role.getByText(en['role.coordinatorTag'])).toBeTruthy()
  })

  it('shows that a team has no coordinator', async () => {
    const { view } = await drawer({ type: 'team', id: 'research' }, true)
    expect(view.getByText(en['team.noCoordinator'])).toBeTruthy()
  })

  it('sets and clears the coordinator through the Remote', async () => {
    const shell = await setupShell()
    shell.orgChart.getChart.mockResolvedValue(ok(withCoordinator))
    const view = shell.drawer(entityId({ type: 'team', id: 'product' }))
    await act(async () => {})
    fireEvent.change(view.getByLabelText(en['team.coordinator']), { target: { value: 'human:grace' } })
    await press(view, en['role.assign'])
    expect(shell.orgChart.setCoordinator).toHaveBeenLastCalledWith(
      { circleId: 'product', member: { kind: 'human', id: 'grace' } }, signalArg)
    await press(view, en['role.unassign'])
    expect(shell.orgChart.setCoordinator).toHaveBeenLastCalledWith({ circleId: 'product' }, signalArg)
  })

  it('drops a coordinator result that arrives after the member session changed', async () => {
    const { shell, view } = await drawer({ type: 'team', id: 'research' }, true)
    shell.orgChart.setCoordinator.mockImplementationOnce(() => {
      shell.setAccess(new AbortController().signal)
      return Promise.resolve(ok({ id: 'research-coordinator' }))
    })
    fireEvent.change(view.getByLabelText(en['team.coordinator']), { target: { value: 'agent:res-2' } })
    await press(view, en['role.assign'])
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.getByLabelText(en['team.coordinator'])).toHaveProperty('value', 'agent:res-2')
  })

  it('reports a refused change', async () => {
    const { shell, view } = await drawer({ type: 'team', id: 'research' }, true)
    shell.orgChart.setCoordinator.mockResolvedValueOnce(refuse(new RemoteError('org-chart/invalid-assignment', 'no', {})))
    fireEvent.change(view.getByLabelText(en['team.coordinator']), { target: { value: 'agent:res-2' } })
    await press(view, en['role.assign'])
    expect(view.getByRole('alert').textContent).toBe(en['role.assignmentInvalid'])
  })
})
