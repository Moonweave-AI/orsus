// @vitest-environment jsdom
/** Team and role drawers send the owner's edits to the Remote and keep refused input next to its form. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartView } from '../src/chart/types.ts'
import { entityId, type OrgEntity } from '../src/page/entity.ts'
import { en } from '../src/page/locales.ts'
import { ORG_PEEK } from '../src/page/mount.ts'
import { chart } from './org.fixture.client.ts'
import { disposeShells, setupShell, type Shell } from './shell.client.ts'
import { ok, refuse } from './support.client.ts'

type DrawerView = ReturnType<Shell['drawer']>

afterEach(async () => {
  await disposeShells()
  vi.restoreAllMocks()
})

const forbidden = refuse(new RemoteError('org-chart/forbidden', 'no', {}))
const signalArg = expect.any(AbortSignal) as AbortSignal

async function open(entity: OrgEntity, prepare?: (shell: Shell) => void | Promise<void>) {
  const shell = await setupShell()
  await prepare?.(shell)
  const view = shell.drawer(entityId(entity))
  await act(async () => {})
  return { shell, view }
}

const type = (view: DrawerView, label: string, value: string): void => {
  fireEvent.change(view.getByLabelText(label), { target: { value } })
}
const press = async (view: DrawerView, name: string): Promise<void> => {
  await act(async () => { fireEvent.click(view.getByRole('button', { name })) })
}
const disabled = (view: DrawerView, name: string): boolean => view.getByRole<HTMLButtonElement>('button', { name }).disabled

/** A chart with an archived team under Product and a hidden role holder. */
const extended: OrgChartView = { canEdit: true, circles: [
  ...chart.circles,
  { id: 'old', revision: 3, coordinatorRoleId: 'old-coordinator', name: 'Old', responsibility: 'Gone', parentId: 'product', archivedAt: 5, roles: [
    { id: 'relic', name: 'Relic', responsibility: 'Keep', filled: false },
  ] },
  { id: 'quiet', revision: 1, coordinatorRoleId: 'quiet-coordinator', name: 'Quiet', responsibility: 'Rest', roles: [] },
  { id: 'sealed', revision: 1, coordinatorRoleId: 'sealed-coordinator', name: 'Sealed', responsibility: 'Hide', roles: [
    { id: 'secret', name: 'Secret', responsibility: 'Hide', filled: true },
  ] },
] }
const useExtended = (shell: Shell): void => { shell.orgChart.getChart.mockResolvedValue(ok(extended)) }

describe('team drawer', () => {
  it('saves edited fields against the revision the viewer saw, then clears the draft', async () => {
    const { shell, view } = await open({ type: 'team', id: 'research' })
    expect(disabled(view, en['form.save'])).toBe(true)
    type(view, en['team.name'], 'Discovery')
    type(view, en['team.responsibility'], 'Find out')
    type(view, en['team.parent'], '')
    await press(view, en['form.save'])
    expect(shell.orgChart.updateCircle).toHaveBeenCalledExactlyOnceWith(
      { circleId: 'research', expectedRevision: 2, name: 'Discovery', responsibility: 'Find out', parentId: null }, signalArg)
    expect(view.getByLabelText<HTMLInputElement>(en['team.name']).value).toBe('Research')
  })

  it('keeps refused input, and never offers a team or its sub-teams as its own parent', async () => {
    const { shell, view } = await open({ type: 'team', id: 'product' }, useExtended)
    const options = [...view.getByLabelText<HTMLSelectElement>(en['team.parent']).options].map(option => option.text)
    expect(options).toEqual([en['team.noParent'], 'Quiet', 'Sealed'])
    shell.orgChart.updateCircle.mockResolvedValue(forbidden)
    type(view, en['team.name'], 'Renamed')
    type(view, en['team.parent'], 'quiet')
    await act(async () => { fireEvent.submit(view.getByLabelText(en['team.name']).closest('form') as HTMLFormElement) })
    expect(shell.orgChart.updateCircle.mock.calls[0]?.[0]).toMatchObject({ parentId: 'quiet' })
    expect(view.getByRole('alert').textContent).toBe(en['error.forbidden'])
    expect(view.getByLabelText<HTMLInputElement>(en['team.name']).value).toBe('Renamed')
  })

  it('blocks saving a draft whose team changed elsewhere until the viewer takes the current fields', async () => {
    const { shell, view } = await open({ type: 'team', id: 'product' })
    type(view, en['team.name'], 'Mine')
    const [product, research] = chart.circles
    shell.orgChart.getChart.mockResolvedValue(ok({ canEdit: true, circles: [
      { ...product!, revision: 9, name: 'Theirs' }, research!,
    ] }))
    await shell.provideAgents()
    await act(async () => { shell.changeAgents() })
    expect(view.getByText(en['team.changed'])).toBeTruthy()
    expect(disabled(view, en['form.save'])).toBe(true)
    await press(view, en['team.useCurrent'])
    expect(view.getByLabelText<HTMLInputElement>(en['team.name']).value).toBe('Theirs')
    expect(view.queryByText(en['team.changed'])).toBeNull()
  })

  it('opens its roles, sub-teams, and the creation drawers for both', async () => {
    const { shell, view } = await open({ type: 'team', id: 'product' }, useExtended)
    expect(view.getByText('Ada')).toBeTruthy()
    expect(view.getByText(en['roles.vacant'])).toBeTruthy()
    for (const name of ['Lead', en['team.newRole'], en['team.newSubteam'], 'Research']) await press(view, name)
    expect(shell.sidePeek.open.mock.calls).toEqual([
      [{ kind: ORG_PEEK, id: 'role:lead' }], [{ kind: ORG_PEEK, id: 'new-role:product' }],
      [{ kind: ORG_PEEK, id: 'new-team:product' }], [{ kind: ORG_PEEK, id: 'team:research' }],
    ])
  })

  it('labels a hidden holder as filled and reports a team without roles', async () => {
    const sealed = await open({ type: 'team', id: 'sealed' }, useExtended)
    expect(sealed.view.getByText(en['roles.filled'])).toBeTruthy()
    sealed.view.unmount()
    const quiet = sealed.shell.drawer(entityId({ type: 'team', id: 'quiet' }))
    expect(quiet.getByText(en['team.noRoles'])).toBeTruthy()
  })

  it('archives only after confirmation, and keeps the refusal reason', async () => {
    const { shell, view } = await open({ type: 'team', id: 'research' })
    await press(view, en['team.archive'])
    expect(view.getByText(en['team.archiveConfirm'].replace('{name}', 'Research'))).toBeTruthy()
    await press(view, en['form.cancel'])
    expect(shell.orgChart.archiveCircle).not.toHaveBeenCalled()
    shell.orgChart.archiveCircle.mockResolvedValueOnce(
      refuse(new RemoteError('org-chart/circle-change-refused', 'no', { reason: 'held-roles' })))
    await press(view, en['team.archive'])
    await press(view, en['team.archive'])
    expect(view.getByRole('alert').textContent).toBe(en['team.refused.held-roles'])
    await press(view, en['team.archive'])
    await press(view, en['team.archive'])
    expect(shell.orgChart.archiveCircle).toHaveBeenLastCalledWith({ circleId: 'research', expectedRevision: 2 }, signalArg)
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('restores an archived team and offers no edits while archived', async () => {
    const { shell, view } = await open({ type: 'team', id: 'old' }, useExtended)
    expect(view.getByText(en['team.archived'])).toBeTruthy()
    expect(view.queryByRole('button', { name: en['form.save'] })).toBeNull()
    expect(view.queryByRole('button', { name: en['team.newRole'] })).toBeNull()
    await press(view, en['team.restore'])
    expect(shell.orgChart.restoreCircle).toHaveBeenCalledExactlyOnceWith({ circleId: 'old', expectedRevision: 3 }, signalArg)
  })

  it('discards the result of a save or archive once member access changed', async () => {
    const { shell, view } = await open({ type: 'team', id: 'research' })
    shell.orgChart.updateCircle.mockImplementationOnce(async () => {
      shell.setAccess(new AbortController().signal)
      return forbidden
    })
    type(view, en['team.name'], 'Draft')
    await press(view, en['form.save'])
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.getByLabelText<HTMLInputElement>(en['team.name']).value).toBe('Draft')
    shell.orgChart.archiveCircle.mockImplementationOnce(async () => {
      shell.setAccess(new AbortController().signal)
      return forbidden
    })
    await press(view, en['team.archive'])
    await press(view, en['team.archive'])
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.getByText(en['team.archiveConfirm'].replace('{name}', 'Research'))).toBeTruthy()
  })
})

describe('new team drawer', () => {
  it('creates under the preselected parent and shows the new team only while still open', async () => {
    const { shell, view } = await open({ type: 'new-team', parentId: 'product' })
    expect(view.getByLabelText<HTMLSelectElement>(en['team.parent']).value).toBe('product')
    type(view, en['team.name'], 'Support')
    type(view, en['team.responsibility'], 'Help')
    const gate = Promise.withResolvers<ReturnType<typeof ok<{ id: string }>>>()
    shell.orgChart.createCircle.mockReturnValueOnce(gate.promise)
    await act(async () => { fireEvent.submit(view.getByLabelText(en['team.name']).closest('form') as HTMLFormElement) })
    // A second submission while the first is pending is ignored.
    await act(async () => { fireEvent.submit(view.getByLabelText(en['team.name']).closest('form') as HTMLFormElement) })
    view.unmount()
    await act(async () => { gate.resolve(ok({ id: 'support' })) })
    expect(shell.orgChart.createCircle).toHaveBeenCalledExactlyOnceWith(
      { name: 'Support', responsibility: 'Help', parentId: 'product' }, signalArg)
    expect(shell.sidePeek.open).not.toHaveBeenCalled()
  })

  it('shows a refusal, and an unknown outcome when the call ends without a Remote result', async () => {
    const { shell, view } = await open({ type: 'new-team' })
    type(view, en['team.name'], 'Support')
    type(view, en['team.responsibility'], 'Help')
    shell.orgChart.createCircle.mockResolvedValueOnce(refuse(new RemoteError('org-chart/invalid-circle', 'bad', {})))
    await press(view, en['form.create'])
    expect(view.getByRole('alert').textContent).toBe(en['team.invalid'])
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    shell.orgChart.createCircle.mockRejectedValueOnce(new Error('socket closed'))
    await press(view, en['form.create'])
    expect(view.getByRole('alert').textContent).toBe(en['error.unknownOutcome'])
    expect(logged).toHaveBeenCalled()
    shell.orgChart.createCircle.mockImplementationOnce(async () => {
      shell.setAccess(new AbortController().signal)
      return ok({ id: 'late' })
    })
    await press(view, en['form.create'])
    expect(shell.sidePeek.open).not.toHaveBeenCalled()
    expect(view.queryByRole('alert')).toBeNull()
  })
})

describe('role drawer', () => {
  it('saves edited fields and opens the team and holder', async () => {
    const { shell, view } = await open({ type: 'role', id: 'lead' }, async (shell) => { await shell.provideAgents() })
    await press(view, 'Product')
    await press(view, en['role.openHolder'].replace('{name}', 'Ada'))
    expect(shell.sidePeek.open.mock.calls).toEqual([
      [{ kind: ORG_PEEK, id: 'team:product' }], [{ kind: ORG_PEEK, id: 'member:ada' }],
    ])
    expect(disabled(view, en['form.save'])).toBe(true)
    type(view, en['role.name'], 'Chief')
    type(view, en['role.responsibility'], 'Choose')
    await press(view, en['form.save'])
    expect(shell.orgChart.updateRole).toHaveBeenCalledExactlyOnceWith(
      { roleId: 'lead', name: 'Chief', responsibility: 'Choose' }, signalArg)
    expect(view.getByLabelText<HTMLInputElement>(en['role.name']).value).toBe('Lead')
  })

  it('keeps refused edits and ignores a result that arrives after member access changed', async () => {
    const { shell, view } = await open({ type: 'role', id: 'lead' })
    type(view, en['role.name'], 'Chief')
    shell.orgChart.updateRole.mockResolvedValueOnce(forbidden)
    await act(async () => { fireEvent.submit(view.getByLabelText(en['role.name']).closest('form') as HTMLFormElement) })
    expect(view.getByRole('alert').textContent).toBe(en['error.forbidden'])
    shell.orgChart.updateRole.mockImplementationOnce(async () => {
      shell.setAccess(new AbortController().signal)
      return forbidden
    })
    await press(view, en['form.save'])
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.getByLabelText<HTMLInputElement>(en['role.name']).value).toBe('Chief')
  })

  it('hands a filled role to someone other than its holder', async () => {
    const { shell, view } = await open({ type: 'role', id: 'scout' })
    const picker = view.getByLabelText<HTMLSelectElement>(en['role.assignee'])
    expect([...picker.options].map(option => option.value)).toEqual(['', 'agent:res-2', 'human:grace'])
    expect(disabled(view, en['role.handoff'])).toBe(true)
    type(view, en['role.assignee'], 'human:grace')
    shell.orgChart.handoffAssignment.mockResolvedValueOnce(
      refuse(new RemoteError('org-chart/invalid-assignment', 'bad', {})))
    await press(view, en['role.handoff'])
    expect(view.getByRole('alert').textContent).toBe(en['role.assignmentInvalid'])
    await press(view, en['role.handoff'])
    expect(shell.orgChart.handoffAssignment).toHaveBeenLastCalledWith(
      { roleId: 'scout', to: { kind: 'human', id: 'grace' } }, signalArg)
    expect(picker.value).toBe('')
    shell.orgChart.handoffAssignment.mockImplementationOnce(async () => {
      shell.setAccess(new AbortController().signal)
      return forbidden
    })
    type(view, en['role.assignee'], 'human:grace')
    await press(view, en['role.handoff'])
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('assigns a vacant role, offers agent creation only with agent drawers, and ends an assignment', async () => {
    const { shell, view } = await open({ type: 'role', id: 'reviewer' })
    expect(disabled(view, en['role.createAgent'])).toBe(true)
    await shell.provideAgents()
    await press(view, en['role.createAgent'])
    expect(shell.agents.create).toHaveBeenCalledWith({ roleId: 'reviewer' })
    type(view, en['role.assignee'], 'agent:res-2')
    await press(view, en['role.assign'])
    expect(shell.orgChart.assign).toHaveBeenCalledExactlyOnceWith(
      { roleId: 'reviewer', member: { kind: 'agent', id: 'res-2' } }, signalArg)
    view.unmount()
    const filled = shell.drawer(entityId({ type: 'role', id: 'scout' }))
    await act(async () => {})
    await press(filled, en['role.openHolder'].replace('{name}', 'Analyst'))
    expect(shell.agents.open).toHaveBeenCalledWith('res-1')
    shell.orgChart.endAssignment.mockResolvedValueOnce(forbidden)
    await press(filled, en['role.unassign'])
    expect(filled.getByRole('alert').textContent).toBe(en['error.forbidden'])
    await press(filled, en['role.unassign'])
    expect(shell.orgChart.endAssignment).toHaveBeenLastCalledWith({ roleId: 'scout' }, signalArg)
    expect(filled.queryByRole('alert')).toBeNull()
  })

  it('shows a hidden holder, an unreadable candidate list, and a role of an archived team as read-only', async () => {
    const { shell, view } = await open({ type: 'role', id: 'secret' }, (shell) => {
      useExtended(shell)
      shell.orgChart.listAssignmentCandidates.mockResolvedValue(forbidden)
    })
    expect(view.getByText(en['roles.hidden'])).toBeTruthy()
    expect(view.getByText(en['role.candidatesFailed'])).toBeTruthy()
    expect(view.getByLabelText<HTMLSelectElement>(en['role.assignee']).disabled).toBe(true)
    view.unmount()
    const relic = shell.drawer(entityId({ type: 'role', id: 'relic' }))
    await act(async () => {})
    expect(relic.getByText(en['team.refused.archived'])).toBeTruthy()
    expect(relic.queryByRole('button', { name: en['form.save'] })).toBeNull()
    expect(relic.queryByLabelText(en['role.assignee'])).toBeNull()
  })
})

describe('new role drawer', () => {
  const fill = (view: DrawerView): void => {
    type(view, en['role.team'], 'product')
    type(view, en['role.name'], 'QA')
    type(view, en['role.responsibility'], 'Check')
  }

  it('creates a role with a holder and replaces itself with the role', async () => {
    const { shell, view } = await open({ type: 'new-role' })
    expect(disabled(view, en['form.create'])).toBe(true)
    fill(view)
    type(view, en['role.optionalHolder'], 'agent:res-2')
    await press(view, en['form.create'])
    expect(shell.orgChart.createRole).toHaveBeenCalledExactlyOnceWith(
      { circleId: 'product', name: 'QA', responsibility: 'Check' }, signalArg)
    expect(shell.orgChart.assign).toHaveBeenCalledExactlyOnceWith(
      { roleId: 'created', member: { kind: 'agent', id: 'res-2' } }, signalArg)
    expect(shell.sidePeek.open).toHaveBeenCalledWith({ kind: ORG_PEEK, id: 'role:created' })
  })

  it('creates a vacant role without assigning, and reports a refused creation', async () => {
    const { shell, view } = await open({ type: 'new-role', teamId: 'research' })
    expect(view.getByLabelText<HTMLSelectElement>(en['role.team']).value).toBe('research')
    type(view, en['role.name'], 'QA')
    type(view, en['role.responsibility'], 'Check')
    shell.orgChart.createRole.mockResolvedValueOnce(refuse(new RemoteError('org-chart/invalid-role', 'bad', {})))
    await act(async () => { fireEvent.submit(view.getByLabelText(en['role.name']).closest('form') as HTMLFormElement) })
    expect(view.getByRole('alert').textContent).toBe(en['role.invalid'])
    await press(view, en['form.create'])
    expect(shell.orgChart.assign).not.toHaveBeenCalled()
    expect(shell.sidePeek.back).toHaveBeenCalled()
  })

  it('never creates a second role after the holder assignment fails', async () => {
    const { shell, view } = await open({ type: 'new-role' })
    fill(view)
    type(view, en['role.optionalHolder'], 'human:grace')
    shell.orgChart.assign.mockResolvedValueOnce(forbidden)
    await press(view, en['form.create'])
    expect(view.getByRole('alert').textContent).toBe(en['role.createdUnassigned'])
    expect(view.queryByRole('button', { name: en['form.create'] })).toBeNull()
    await press(view, en['roles.manage'])
    expect(shell.sidePeek.open).toHaveBeenCalledWith({ kind: ORG_PEEK, id: 'role:created' })
    expect(shell.orgChart.createRole).toHaveBeenCalledOnce()
  })

  it('reports the role as unassigned when the chosen holder is no longer offered', async () => {
    const { shell, view } = await open({ type: 'new-role' })
    fill(view)
    type(view, en['role.optionalHolder'], 'human:grace')
    shell.orgChart.listAssignmentCandidates.mockResolvedValue(ok([]))
    shell.orgChart.getChart.mockResolvedValue(ok({ canEdit: true, circles: [...chart.circles] }))
    await shell.provideAgents()
    await act(async () => { shell.changeAgents() })
    await press(view, en['form.create'])
    expect(shell.orgChart.assign).not.toHaveBeenCalled()
    expect(view.getByRole('alert').textContent).toBe(en['role.createdUnassigned'])
  })

  it.each(['createRole', 'assign'] as const)('stops when member access changes during %s', async (method) => {
    const { shell, view } = await open({ type: 'new-role' })
    fill(view)
    type(view, en['role.optionalHolder'], 'human:grace')
    shell.orgChart[method].mockImplementationOnce(async () => {
      shell.setAccess(new AbortController().signal)
      return forbidden
    })
    await press(view, en['form.create'])
    expect(shell.sidePeek.open).not.toHaveBeenCalled()
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('does not navigate or keep a failed holder after the drawer closed', async () => {
    const { shell, view } = await open({ type: 'new-role' })
    fill(view)
    type(view, en['role.optionalHolder'], 'human:grace')
    const gate = Promise.withResolvers<typeof forbidden>()
    shell.orgChart.assign.mockReturnValueOnce(gate.promise)
    await press(view, en['form.create'])
    view.unmount()
    await act(async () => { gate.resolve(forbidden) })
    expect(shell.sidePeek.open).not.toHaveBeenCalled()
  })

  it('does not navigate after a successful creation once closed', async () => {
    const { shell, view } = await open({ type: 'new-role' })
    fill(view)
    const gate = Promise.withResolvers<ReturnType<typeof ok<{ id: string }>>>()
    shell.orgChart.createRole.mockReturnValueOnce(gate.promise)
    await press(view, en['form.create'])
    view.unmount()
    await act(async () => { gate.resolve(ok({ id: 'created' })) })
    expect(shell.sidePeek.open).not.toHaveBeenCalled()
  })

  it('explains that a role needs a team first', async () => {
    const { view } = await open({ type: 'new-role' }, (shell) => {
      shell.orgChart.getChart.mockResolvedValue(ok({ canEdit: true, circles: [] }))
    })
    expect(view.getByText(en['role.noTeams'])).toBeTruthy()
  })
})
