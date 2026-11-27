// @vitest-environment jsdom
/** The organization page and its drawers, registered in the shell against scripted Remotes and member directory. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceMemberDirectory } from '@moonweaveai/dsh-client-ui-space/client'
import { pagesInject, registerPages } from '../src/client/pages.ts'
import { entityId } from '../src/page/entity.ts'
import { en } from '../src/page/locales.ts'
import { DETAIL_PANEL_ID, ORG_PEEK, PANEL_ID } from '../src/page/mount.ts'
import { chart, members as memberRows, roster } from './org.fixture.client.ts'
import { ok } from './support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const orgChart = {
    getChart: vi.fn(async () => ok(chart)),
    createCircle: vi.fn(async () => ok({ id: 'support' })),
    assign: vi.fn(async () => ok({ roleId: 'reviewer', memberKind: 'human', memberId: 'new', since: 1 })),
    listAssignmentCandidates: vi.fn(async () => ok([{ kind: 'agent', id: 'res-2', name: 'Drifter' }])),
  }
  const listRoster = vi.fn(async () => ok(roster))
  runtime.remote.provideNamespaces({ orgChart, residentProfile: { listRoster } })
  let access = { signal: new AbortController().signal as AbortSignal | undefined, revision: 0 }
  const accessListeners = new Set<() => void>()
  runtime.ctx.provide('uiSpaceMemberAccess', {
    getSnapshot: () => access,
    subscribe: (listener: () => void) => {
      accessListeners.add(listener)
      return () => { accessListeners.delete(listener) }
    },
  })
  const withdraw = (): void => {
    access = { signal: undefined, revision: 1 }
    for (const listener of accessListeners) listener()
  }
  const directory = createSnapshotStore<SpaceMemberDirectory>({
    status: 'ready', spaceId: 'studio', spaceTitle: 'Studio', identity: 'studio:ada', signedInName: null,
    members: [...memberRows], canInvite: true, invitableRoles: ['owner', 'admin', 'member', 'guest'], error: null,
  })
  const adopted: (() => void)[] = []
  const spaceMembers = {
    getSnapshot: () => directory.getSnapshot(),
    subscribe: (listener: () => void) => directory.subscribe(listener),
    refresh: vi.fn(async () => {}),
    invite: vi.fn(async () => ({ ok: true as const, principalId: 'new' })),
    openSignIn: vi.fn(),
    adoptPage: vi.fn((open: () => void) => {
      adopted.push(open)
      return () => { adopted.splice(adopted.indexOf(open), 1) }
    }),
  }
  runtime.ctx.provide('uiSpaceMembers', spaceMembers as never)
  const layout = { selectPanel: vi.fn() }
  runtime.ctx.provide('layout', layout as never)
  const sidePeek = { register: vi.fn(() => () => {}), open: vi.fn(() => true), back: vi.fn(() => true) }
  runtime.ctx.provide('sidePeek', sidePeek as never)
  runtime.ctx.provide('breadcrumbs', { register: vi.fn(() => () => {}) } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'shell.peek': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...pagesInject], apply: registerPages })
  const agents = { open: vi.fn(() => true), create: vi.fn(() => true), subscribe: vi.fn(() => () => {}) }
  const provideAgents = async (): Promise<void> => {
    await act(async () => { runtime.ctx.provide('uiResidentAgents', agents) })
  }
  const page = () => runtime.renderSlot('main', {}, { entryKey: PANEL_ID }).view
  const drawer = (id: ReturnType<typeof entityId>) => runtime.renderSlot('shell.peek', { id }, { entryKey: ORG_PEEK }).view
  return {
    runtime, handle, directory, orgChart, listRoster, spaceMembers, adopted, layout, sidePeek, agents,
    provideAgents, page, drawer, withdraw,
  }
}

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
    fireEvent.click(view.getByRole('button', { name: en['kind.archived'] }))
    expect(view.getByRole('button', { name: 'Retired' })).toBeTruthy()
    // A chip the next view cannot apply falls back to everything.
    tab(view, en['tab.graph'])
    expect(view.getByRole('button', { name: en['kind.all'] }).getAttribute('aria-pressed')).toBe('true')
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
