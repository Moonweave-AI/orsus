// @vitest-environment jsdom
/** Member and invitation drawers send Space commands and organization role changes. */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import type { SpaceMemberDirectory, SpaceMemberEntry } from '@moonweaveai/dsh-client-ui-space/client'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { entityId, type OrgEntity } from '../src/page/entity.ts'
import { en } from '../src/page/locales.ts'
import { ORG_PEEK } from '../src/page/mount.ts'
import { members, roster } from './org.fixture.client.ts'
import { disposeShells, setupShell, type Shell } from './shell.client.ts'
import { ok, refuse } from './support.client.ts'

type DrawerView = ReturnType<Shell['drawer']>

afterEach(async () => {
  await disposeShells()
  vi.restoreAllMocks()
})

const forbidden = refuse(new RemoteError('org-chart/forbidden', 'no', {}))
const signalArg = expect.any(AbortSignal) as AbortSignal
const named = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '')

async function open(entity: OrgEntity, prepare?: (shell: Shell) => void) {
  const shell = await setupShell()
  prepare?.(shell)
  const view = shell.drawer(entityId(entity))
  await act(async () => {})
  return { shell, view }
}

const patch = (shell: Shell, next: Partial<SpaceMemberDirectory>): void => {
  shell.directory.set({ ...shell.directory.getSnapshot(), ...next })
}
const patchMember = (shell: Shell, principalId: string, next: Partial<SpaceMemberEntry>): void => {
  patch(shell, {
    members: shell.directory.getSnapshot().members.map(row => row.principalId === principalId ? { ...row, ...next } : row),
  })
}
const type = (view: DrawerView, label: string, value: string): void => {
  fireEvent.change(view.getByLabelText(label), { target: { value } })
}
const press = async (view: DrawerView, name: string): Promise<void> => {
  await act(async () => { fireEvent.click(view.getByRole('button', { name })) })
}
const submitForm = async (view: DrawerView, label: string): Promise<void> => {
  await act(async () => { fireEvent.submit(view.getByLabelText(label).closest('form') as HTMLFormElement) })
}

describe('member drawer', () => {
  it('renames, changes the Space role, and resets the password, rereading the organization each time', async () => {
    const { shell, view } = await open({ type: 'member', id: 'grace' })
    expect(view.getByText(`${en['member.email']} · grace@example.test`)).toBeTruthy()
    type(view, en['member.name'], '  Grace H  ')
    const reads = shell.listRoster.mock.calls.length
    await submitForm(view, en['member.name'])
    expect(shell.spaceMembers.rename).toHaveBeenCalledExactlyOnceWith('grace', 'Grace H')
    expect(shell.listRoster.mock.calls.length).toBeGreaterThan(reads)
    type(view, en['member.spaceRole'], 'admin')
    await act(async () => {})
    expect(shell.spaceMembers.setRole).toHaveBeenCalledExactlyOnceWith('grace', 'admin')
    // A value that is no Space role sends nothing.
    type(view, en['member.spaceRole'], 'nobody')
    await act(async () => {})
    expect(shell.spaceMembers.setRole).toHaveBeenCalledOnce()
    type(view, en['member.password'], 'new-secret')
    await submitForm(view, en['member.password'])
    expect(shell.spaceMembers.resetPassword).toHaveBeenCalledExactlyOnceWith('grace', 'new-secret')
    expect(view.getByText(en['member.passwordReset'])).toBeTruthy()
    expect(view.getByLabelText<HTMLInputElement>(en['member.password']).value).toBe('')
  })

  it('prefers the Host message of a refused Space command', async () => {
    const { shell, view } = await open({ type: 'member', id: 'grace' })
    shell.spaceMembers.rename.mockResolvedValue(false)
    type(view, en['member.name'], 'Other')
    await submitForm(view, en['member.name'])
    expect(view.getByRole('alert').textContent).toBe(en['member.actionFailed'])
    await act(async () => { patch(shell, { error: 'Name is taken.' }) })
    await submitForm(view, en['member.name'])
    expect(view.getByRole('alert').textContent).toBe('Name is taken.')
  })

  it('ends a held role, assigns a vacant one, and opens the role', async () => {
    const { shell, view } = await open({ type: 'member', id: 'ada' })
    await press(view, 'Lead · Product')
    expect(shell.sidePeek.open).toHaveBeenCalledWith({ kind: ORG_PEEK, id: 'role:lead' })
    shell.orgChart.endAssignment.mockResolvedValueOnce(forbidden)
    await press(view, named(en['member.unassign'], { role: 'Lead' }))
    expect(view.getByRole('alert').textContent).toBe(en['error.forbidden'])
    await press(view, named(en['member.unassign'], { role: 'Lead' }))
    expect(shell.orgChart.endAssignment).toHaveBeenLastCalledWith({ roleId: 'lead' }, signalArg)
    const assign = view.getByRole<HTMLButtonElement>('button', { name: en['role.assign'] })
    expect(assign.disabled).toBe(true)
    type(view, en['member.assignVacant'], 'reviewer')
    await act(async () => { fireEvent.click(assign) })
    expect(shell.orgChart.assign).toHaveBeenCalledExactlyOnceWith(
      { roleId: 'reviewer', member: { kind: 'human', id: 'ada' } }, signalArg)
    expect(view.getByLabelText<HTMLSelectElement>(en['member.assignVacant']).value).toBe('')
    shell.orgChart.assign.mockImplementationOnce(async () => {
      shell.setAccess(new AbortController().signal)
      return forbidden
    })
    type(view, en['member.assignVacant'], 'reviewer')
    await press(view, en['role.assign'])
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.getByLabelText<HTMLSelectElement>(en['member.assignVacant']).value).toBe('reviewer')
  })

  it('lists roster roles without role controls while the chart is unreadable', async () => {
    const { view } = await open({ type: 'member', id: 'grace' }, (shell) => {
      shell.orgChart.getChart.mockResolvedValue(forbidden)
      shell.listRoster.mockResolvedValue(ok({ ...roster, humans: [
        { principalId: 'grace', name: 'Grace', spaceRole: 'member', roles: [{ roleId: 'r', role: 'Writer', circleId: 'c', circle: 'Docs' }] },
      ] }))
    })
    expect(view.getByRole('button', { name: 'Writer · Docs' })).toBeTruthy()
    expect(view.queryByRole('button', { name: named(en['member.unassign'], { role: 'Writer' }) })).toBeNull()
    expect(view.queryByLabelText(en['member.assignVacant'])).toBeNull()
  })

  it('shows roles of a role holder who is not a Space member', async () => {
    const { view } = await open({ type: 'member', id: 'ada' }, (shell) => {
      patch(shell, { members: members.filter(row => row.principalId !== 'ada') })
    })
    expect(view.getByRole('heading', { name: 'Ada' })).toBeTruthy()
    expect(view.getByText(en['member.missing'])).toBeTruthy()
    expect(view.getByRole('button', { name: 'Lead · Product' })).toBeTruthy()
  })

  it('offers only the actions the viewer holds', async () => {
    const none = { setRole: false, rename: false, describe: false, resetPassword: false, remove: false }
    const { shell, view } = await open({ type: 'member', id: 'grace' }, (shell) => {
      patch(shell, { members: members.map(({ email: _email, ...row }) => ({ ...row, can: none, roleDescription: 'Keeps notes' })) })
    })
    expect(view.getByText(en['space.role.member'])).toBeTruthy()
    expect(view.getByText('Keeps notes')).toBeTruthy()
    expect(view.getByText(en['member.noOrgRole'])).toBeTruthy()
    for (const label of [en['member.name'], en['member.spaceRole'], en['member.description'], en['member.password']]) {
      expect(view.queryByLabelText(label)).toBeNull()
    }
    expect(view.queryByRole('button', { name: en['member.remove'] })).toBeNull()
    await act(async () => { patchMember(shell, 'grace', { roleDescription: '' }) })
    expect(view.queryByText(en['member.description'])).toBeNull()
  })

  it('removes a member only after confirmation and leaves the drawer', async () => {
    const { shell, view } = await open({ type: 'member', id: 'grace' })
    await press(view, en['member.remove'])
    expect(view.getByText(named(en['member.removeConfirm'], { name: 'Grace' }))).toBeTruthy()
    await press(view, en['form.cancel'])
    expect(shell.spaceMembers.remove).not.toHaveBeenCalled()
    await press(view, en['member.remove'])
    await press(view, en['member.remove'])
    expect(shell.spaceMembers.remove).toHaveBeenCalledExactlyOnceWith('grace')
    expect(shell.sidePeek.back).toHaveBeenCalledOnce()
  })

  it('does not leave another drawer when removal finishes after this one closed', async () => {
    const { shell, view } = await open({ type: 'member', id: 'grace' })
    const gate = Promise.withResolvers<boolean>()
    shell.spaceMembers.remove.mockReturnValueOnce(gate.promise)
    await press(view, en['member.remove'])
    await press(view, en['member.remove'])
    view.unmount()
    await act(async () => { gate.resolve(true) })
    expect(shell.sidePeek.back).not.toHaveBeenCalled()
  })

  it('saves a role description, and keeps the edit through a conflicting change until the viewer decides', async () => {
    const { shell, view } = await open({ type: 'member', id: 'grace' })
    const save = (): HTMLButtonElement => view.getAllByRole<HTMLButtonElement>('button', { name: en['form.save'] })[1]!
    expect(save().disabled).toBe(true)
    type(view, en['member.description'], 'Writes')
    await act(async () => { fireEvent.click(save()) })
    expect(shell.spaceMembers.saveDescription).toHaveBeenCalledExactlyOnceWith('grace', 'Writes', '')
    expect(view.getByText(en['member.descriptionSaved'])).toBeTruthy()

    type(view, en['member.description'], 'Mine')
    expect(view.queryByText(en['member.descriptionSaved'])).toBeNull()
    shell.spaceMembers.saveDescription.mockResolvedValueOnce({ status: 'conflict' })
    await act(async () => { fireEvent.click(save()) })
    expect(view.getByRole('alert').textContent).toBe(en['member.descriptionConflict'])
    shell.spaceMembers.saveDescription.mockResolvedValueOnce({ status: 'failed' })
    await act(async () => { fireEvent.click(save()) })
    expect(view.getByRole('alert').textContent).toBe(en['member.actionFailed'])

    await act(async () => { patchMember(shell, 'grace', { roleDescription: 'Theirs' }) })
    expect(view.getByRole('alert').textContent).toBe(en['member.descriptionConflict'])
    expect(view.getByText(named(en['member.descriptionCurrent'], { text: 'Theirs' }))).toBeTruthy()
    expect(save().disabled).toBe(true)
    await press(view, en['member.descriptionKeep'])
    expect(view.getByLabelText<HTMLTextAreaElement>(en['member.description']).value).toBe('Mine')
    await act(async () => { fireEvent.click(save()) })
    expect(shell.spaceMembers.saveDescription).toHaveBeenLastCalledWith('grace', 'Mine', 'Theirs')
  })
})

const fill = (view: DrawerView): void => {
  type(view, en['invite.name'], ' New Person ')
  type(view, en['invite.email'], ' new@example.test ')
  type(view, en['invite.password'], 'temporary-password')
}

describe('invitation', () => {
  it('generates a password, copies the sign-in details, and starts over or finishes', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    onTestFinished(() => { Reflect.deleteProperty(navigator, 'clipboard') })
    const { shell, view } = await open({ type: 'invite' })
    fill(view)
    await press(view, en['invite.generate'])
    const password = view.getByLabelText<HTMLInputElement>(en['invite.password']).value
    expect(password).toMatch(/^[\da-f]{16}$/)
    type(view, en['invite.spaceRole'], 'admin')
    await submitForm(view, en['invite.name'])
    expect(shell.spaceMembers.invite).toHaveBeenCalledExactlyOnceWith(
      { name: 'New Person', email: 'new@example.test', password, role: 'admin' })
    expect(shell.orgChart.assign).not.toHaveBeenCalled()
    expect(view.queryByRole('alert')).toBeNull()
    await press(view, en['invite.copy'])
    expect(writeText).toHaveBeenCalledWith(
      `${en['invite.email']}: new@example.test\n${en['invite.password']}: ${password}`)
    expect(view.getByText(en['invite.copied'])).toBeTruthy()
    writeText.mockRejectedValueOnce(new Error('denied'))
    await press(view, en['invite.copy'])
    expect(view.getByText(en['invite.copyFailed'])).toBeTruthy()
    await press(view, en['invite.another'])
    expect(view.getByLabelText<HTMLInputElement>(en['invite.name']).value).toBe('')
    fill(view)
    await press(view, en['invite.submit'])
    await press(view, en['invite.done'])
    expect(shell.sidePeek.back).toHaveBeenCalledOnce()
  })

  it('sends nothing while incomplete, and shows why an invitation was refused', async () => {
    const { shell, view } = await open({ type: 'invite' })
    type(view, en['invite.name'], 'Only a name')
    await submitForm(view, en['invite.name'])
    expect(shell.spaceMembers.invite).not.toHaveBeenCalled()
    fill(view)
    shell.spaceMembers.invite.mockResolvedValueOnce({ ok: false, error: null })
    await press(view, en['invite.submit'])
    expect(view.getByRole('alert').textContent).toBe(en['member.actionFailed'])
    shell.spaceMembers.invite.mockResolvedValueOnce({ ok: false, error: 'Already invited.' })
    await press(view, en['invite.submit'])
    expect(view.getByRole('alert').textContent).toBe('Already invited.')
  })

  it.each([
    { reason: 'the new member cannot be identified', result: { ok: true as const }, refused: false },
    { reason: 'the assignment is refused', result: { ok: true as const, principalId: 'new' }, refused: true },
  ])('reports an unassigned role when $reason', async ({ result, refused }) => {
    const { shell, view } = await open({ type: 'invite' })
    fill(view)
    type(view, en['invite.orgRole'], 'reviewer')
    shell.spaceMembers.invite.mockResolvedValueOnce(result)
    if (refused) shell.orgChart.assign.mockResolvedValueOnce(forbidden)
    await press(view, en['invite.submit'])
    expect(view.getByRole('alert').textContent).toBe(en['invite.roleNotAssigned'])
    expect(shell.orgChart.assign).toHaveBeenCalledTimes(refused ? 1 : 0)
  })

  it('keeps the temporary password when the invitation finishes after the drawer closed', async () => {
    const { shell, view } = await open({ type: 'invite' })
    fill(view)
    const gate = Promise.withResolvers<{ ok: true; principalId: string }>()
    shell.spaceMembers.invite.mockReturnValueOnce(gate.promise)
    await press(view, en['invite.submit'])
    view.unmount()
    await act(async () => { gate.resolve({ ok: true, principalId: 'new' }) })
    const again = shell.drawer(entityId({ type: 'invite' }))
    expect(again.getByText('temporary-password')).toBeTruthy()
  })

  it('hides role choices without a readable chart and refuses a viewer who may not invite', async () => {
    const { shell, view } = await open({ type: 'invite' }, (shell) => {
      shell.orgChart.getChart.mockResolvedValue(forbidden)
    })
    expect(view.queryByLabelText(en['invite.orgRole'])).toBeNull()
    await act(async () => { patch(shell, { canInvite: false, invitableRoles: [] }) })
    expect(view.getByText(en['invite.forbidden'])).toBeTruthy()
  })
})

describe('drawer commands', () => {
  it('reports an unknown outcome when a Space command ends without a result', async () => {
    const { shell, view } = await open({ type: 'member', id: 'grace' })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    shell.spaceMembers.rename.mockRejectedValueOnce(new Error('socket closed'))
    type(view, en['member.name'], 'Other')
    await submitForm(view, en['member.name'])
    expect(view.getByRole('alert').textContent).toBe(en['error.unknownOutcome'])
    const gate = Promise.withResolvers<boolean>()
    shell.spaceMembers.rename.mockReturnValueOnce(gate.promise)
    await submitForm(view, en['member.name'])
    view.unmount()
    await act(async () => { gate.reject(new Error('socket closed')) })
    expect(logged).toHaveBeenCalledTimes(2)
  })

  it('ignores candidates read under earlier member access', async () => {
    const { view } = await open({ type: 'new-role' }, (shell) => {
      shell.orgChart.listAssignmentCandidates.mockImplementationOnce(async () => {
        shell.setAccess(new AbortController().signal)
        return forbidden
      })
    })
    expect(view.queryByText(en['role.candidatesFailed'])).toBeNull()
  })

  it('selects no Space role when the default one cannot be granted', async () => {
    const { view } = await open({ type: 'invite' }, (shell) => { patch(shell, { invitableRoles: [] }) })
    expect(view.getByLabelText<HTMLSelectElement>(en['invite.spaceRole']).value).toBe('')
    fill(view)
    expect(view.getByRole<HTMLButtonElement>('button', { name: en['invite.submit'] }).disabled).toBe(true)
  })
})
