// @vitest-environment jsdom
/** The organization page and its drawers, registered in the shell against scripted Remotes and member directory. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { entityId } from '../src/page/entity.ts'
import { en } from '../src/page/locales.ts'
import { DETAIL_PANEL_ID, ORG_PEEK, PANEL_ID } from '../src/page/mount.ts'
import { disposeShells, setupShell as setup } from './shell.client.ts'

afterEach(disposeShells)

const tab = (view: Awaited<ReturnType<typeof setup>>['page'] extends () => infer V ? V : never, name: string) => {
  fireEvent.click(view.getByRole('tab', { name }))
}

describe('organization page', () => {
  it('registers its panels, takes over member management, and offers agent hiring once agent drawers load', async () => {
    const shell = await setup()
    expect(shell.runtime.slots.entries('main').map(entry => 'key' in entry.options ? entry.options.key : undefined))
      .toEqual([DETAIL_PANEL_ID, PANEL_ID])
    expect(shell.runtime.ctx.get('uiHireAgent')).toBeUndefined()
    await shell.provideAgents()
    await waitFor(() => { expect(shell.runtime.ctx.get('uiHireAgent')).toBeDefined() })
    expect(shell.runtime.ctx.get('uiHireAgent')?.()).toBe(true)
    expect(shell.agents.create).toHaveBeenCalledOnce()
    shell.adopted[0]?.()
    expect(shell.layout.selectPanel).toHaveBeenCalledWith(PANEL_ID)
    await shell.handle.dispose()
    expect(shell.adopted).toEqual([])
    expect(shell.runtime.slots.entries('main')).toHaveLength(0)
  })

  it('opens a vacant role, a standalone agent, and a member without a role from each view', async () => {
    const shell = await setup()
    await shell.provideAgents()
    const view = shell.page()
    fireEvent.click(await view.findByRole('button', { name: 'Vacant role: Reviewer' }))
    fireEvent.click(view.getByRole('button', { name: 'Unassigned agent: Drifter' }))
    fireEvent.click(view.getByRole('button', { name: 'Unassigned member: Grace' }))
    expect(shell.sidePeek.open.mock.calls).toEqual([
      [{ kind: ORG_PEEK, id: 'role:reviewer' }], [{ kind: ORG_PEEK, id: 'member:grace' }],
    ])
    expect(shell.agents.open).toHaveBeenCalledWith('res-2')
    tab(view, en['tab.roles'])
    expect(view.getByRole('button', { name: en['roles.assign'] })).toBeTruthy()
    tab(view, en['tab.roster'])
    fireEvent.click(view.getByRole('button', { name: 'Drifter' }))
    expect(shell.agents.open).toHaveBeenCalledTimes(2)
    const kind = view.getAllByRole('button').find(button => button.getAttribute('aria-label') === en['filter.kind'])!
    fireEvent.change(kind.parentElement!.querySelector('select')!, { target: { value: 'archived' } })
    expect(view.getByRole('button', { name: 'Retired' })).toBeTruthy()
    // A kind the next view cannot apply falls back to everything.
    tab(view, en['tab.graph'])
    expect(kind.textContent).toContain(en['kind.all'])
  })

  it('withdraws organization data when member access ends', async () => {
    const shell = await setup()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    await act(async () => { shell.withdraw() })
    expect(view.queryByRole('button', { name: 'Team: Product' })).toBeNull()
    expect(view.getByText(en['error.unauthenticated'])).toBeTruthy()
  })

  it('offers sign-in only without member access, and a switch only when someone else can sign in', async () => {
    const shell = await setup()
    const view = shell.page()
    await view.findByRole('button', { name: 'Team: Product' })
    expect(view.queryByRole('button', { name: en['page.signIn'] })).toBeNull()
    await act(async () => {
      shell.directory.set({ ...shell.directory.getSnapshot(), members: [] })
    })
    expect(view.queryByRole('button', { name: en['page.switchMember'] })).toBeNull()
    await act(async () => { shell.withdraw() })
    fireEvent.click(view.getByRole('button', { name: en['page.signIn'] }))
    expect(shell.spaceMembers.openSignIn).toHaveBeenCalledOnce()
  })

  it('leads to creating or choosing a Space before one exists', async () => {
    const shell = await setup()
    const navigate = vi.fn()
    shell.runtime.ctx.provide('uiSpaceNavigateSetup', navigate)
    const view = shell.page()
    await act(async () => {
      shell.directory.set({ ...shell.directory.getSnapshot(), status: 'unavailable', spaceId: null, members: [] })
    })
    expect(view.getByText(en['page.noSpace'])).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['page.setupSpace'] }))
    expect(navigate).toHaveBeenCalledWith('home')
  })

  it('creates a team from its name and responsibility, then shows it', async () => {
    const shell = await setup()
    const view = shell.drawer(entityId({ type: 'new-team' }))
    fireEvent.change(await view.findByLabelText(en['team.name']), { target: { value: 'Support' } })
    const create = view.getByRole('button', { name: en['form.create'] })
    expect(create).toHaveProperty('disabled', true)
    fireEvent.change(view.getByLabelText(en['team.responsibility']), { target: { value: 'Help customers' } })
    await act(async () => { fireEvent.click(create) })
    expect(shell.orgChart.createCircle).toHaveBeenCalledWith(
      { name: 'Support', responsibility: 'Help customers' }, expect.any(AbortSignal))
    expect(shell.sidePeek.back).toHaveBeenCalledOnce()
    expect(shell.sidePeek.open).toHaveBeenCalledWith({ kind: ORG_PEEK, id: 'team:support' })
  })

  it('invites a member, assigns the chosen vacant role, and keeps the sign-in details', async () => {
    const shell = await setup()
    const view = shell.drawer(entityId({ type: 'invite' }))
    fireEvent.change(view.getByLabelText(en['invite.name']), { target: { value: 'New Person' } })
    fireEvent.change(view.getByLabelText(en['invite.email']), { target: { value: 'new@example.test' } })
    fireEvent.change(view.getByLabelText(en['invite.password']), { target: { value: 'temporary-password' } })
    fireEvent.change(await view.findByLabelText(en['invite.orgRole']), { target: { value: 'reviewer' } })
    await act(async () => { fireEvent.click(view.getByRole('button', { name: en['invite.submit'] })) })
    expect(shell.spaceMembers.invite).toHaveBeenCalledWith(
      { name: 'New Person', email: 'new@example.test', password: 'temporary-password', role: 'member' })
    expect(shell.orgChart.assign).toHaveBeenCalledWith(
      { roleId: 'reviewer', member: { kind: 'human', id: 'new' } }, expect.any(AbortSignal))
    const ready = await view.findByRole('heading', { name: en['invite.ready'] })
    expect(within(ready.parentElement as HTMLElement).getByText('temporary-password')).toBeTruthy()
  })
})
