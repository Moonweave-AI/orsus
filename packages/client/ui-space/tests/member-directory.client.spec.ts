// @vitest-environment jsdom
/** The member directory offers only permitted actions and takes over Space member navigation once adopted. */
import { afterEach, expect, it, vi } from 'vitest'
import { createSpaceMemberDirectory } from '../src/client/member-directory.ts'
import { spaceMemberRights } from '../src/client/member-rights.ts'
import { taskComposerFixture } from './space-api.ts'

const fixtures: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.host.dispose() })

const facts = { hasOtherOwner: false, hasCredential: true, canSaveDescription: true }

it('limits an admin to members and guests and protects the last owner', () => {
  const admin = { role: 'admin' as const, id: 'ada' }
  expect(spaceMemberRights(admin, { principalId: 'gil', role: 'guest', human: true }, facts))
    .toEqual({ setRole: false, rename: true, describe: true, resetPassword: false, remove: true })
  expect(spaceMemberRights(admin, { principalId: 'oona', role: 'owner', human: true }, facts))
    .toEqual({ setRole: false, rename: false, describe: true, resetPassword: false, remove: false })
  expect(spaceMemberRights({ role: 'owner', id: 'oona' }, { principalId: 'oona', role: 'owner', human: true }, facts))
    .toEqual({ setRole: false, rename: true, describe: true, resetPassword: false, remove: false })
  // Another owner does not let an owner change their own role or remove themself; both stay offered for a peer.
  expect(spaceMemberRights({ role: 'owner', id: 'oona' }, { principalId: 'oona', role: 'owner', human: true }, { ...facts, hasOtherOwner: true }))
    .toMatchObject({ setRole: false, remove: false })
  expect(spaceMemberRights({ role: 'owner', id: 'oona' }, { principalId: 'oto', role: 'owner', human: true }, { ...facts, hasOtherOwner: true }))
    .toEqual({ setRole: true, rename: true, describe: true, resetPassword: false, remove: true })
  expect(spaceMemberRights({ role: 'guest', id: 'gil' }, { principalId: 'ada', role: 'admin', human: true }, facts))
    .toEqual({ setRole: false, rename: false, describe: false, resetPassword: false, remove: false })
  const peer = { role: 'member' as const, id: 'mia' }
  expect(spaceMemberRights(peer, { principalId: 'mia', role: 'member', human: true }, facts).describe).toBe(true)
  expect(spaceMemberRights(peer, { principalId: 'noa', role: 'member', human: true }, facts).describe).toBe(false)
  expect(spaceMemberRights(peer, { principalId: 'mia', role: 'member', human: false }, facts).describe).toBe(false)
})

it('commits an invitation through the Host, refuses actions it does not offer, and relocates member navigation', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const directory = createSpaceMemberDirectory(fixture.store, {
    saveDescription: async () => ({ status: 'saved' }),
  })
  expect(directory.getSnapshot()).toBe(directory.getSnapshot())
  const invited = await directory.invite({
    name: 'Newcomer', email: 'newcomer@example.test', password: 'temporary-password', role: 'member',
  })
  expect(invited.ok).toBe(true)
  const added = directory.getSnapshot().members.find(member => member.name === 'Newcomer')
  expect(added).toMatchObject({ role: 'member', human: true })
  expect(invited).toEqual({ ok: true, principalId: added?.principalId })
  expect(await directory.remove('absent')).toBe(false)

  const open = vi.fn()
  const release = directory.adoptPage(open)
  fixture.store.show('members')
  fixture.store.navigate('members-invite')
  // Only the invitation destination asks the adopting page for its invitation form.
  expect(open.mock.calls).toEqual([[false], [true]])
  expect(fixture.store.getSnapshot()).toMatchObject({ membersRelocated: true })
  expect(fixture.store.getSnapshot().surface).not.toBe('members')
  release()
  expect(fixture.store.getSnapshot().membersRelocated).toBeUndefined()
  fixture.store.show('members')
  expect(fixture.store.getSnapshot().surface).toBe('members')
})

type Screen = ReturnType<Parameters<typeof createSpaceMemberDirectory>[0]['getSnapshot']>
type Directory = ReturnType<typeof createSpaceMemberDirectory>

function scripted(patch: object = {}) {
  const member = (principalId: string, role: string, extra: object = {}) =>
    ({ principalId, role, status: 'active', roleDescription: `${principalId} duty`, ...extra })
  let screen = {
    spaceId: 'space', actorId: 'ada', memberName: 'Ada', status: 'ready', error: null,
    spaces: [{ id: 'space', title: 'Research' }],
    snapshot: {
      space: { id: 'space' },
      members: [member('ada', 'owner'), member('bot', 'member'), member('gil', 'guest'), member('gone', 'member', { status: 'removed' })],
      principals: [{ id: 'ada', kind: 'account', displayName: 'Ada' }, { id: 'bot', kind: 'service', displayName: 'Bot' },
        { id: 'gil', kind: 'local-user', displayName: 'Gil' }],
      credentials: [{ principalId: 'ada', email: 'ada@example.test', pendingInvitation: false }, { principalId: 'gil' }],
    },
    ...patch,
  } as object as Screen
  const listeners = new Set<() => void>()
  const publish = (next: object) => { screen = { ...screen, ...next }; for (const listener of listeners) listener() }
  const store = {
    getSnapshot: () => screen,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    refresh: vi.fn(async () => {}),
    invite: vi.fn(async () => true),
    setRole: vi.fn(async () => true),
    setDisplayName: vi.fn(async () => true),
    resetPassword: vi.fn(async () => true),
    removeMember: vi.fn(async () => true),
    adoptMemberPage: vi.fn(() => () => {}),
  }
  const saveDescription = vi.fn(async () => ({ status: 'saved' as const }))
  return { store, publish, saveDescription, directory: createSpaceMemberDirectory(store, { saveDescription }) }
}

it('describes active members with the facts and rights of the signed-in viewer', () => {
  const { directory } = scripted()
  const snapshot = directory.getSnapshot()
  expect(snapshot).toMatchObject({ status: 'ready', spaceTitle: 'Research', signedInName: 'Ada', canInvite: true,
    identity: JSON.stringify(['space', 'ada']) })
  expect(snapshot.members.map(row => [row.name, row.human, row.self, row.email, row.pendingInvitation])).toEqual([
    ['Ada', true, true, 'ada@example.test', false], ['Bot', false, false, undefined, undefined], ['Gil', true, false, undefined, undefined]])
  expect(snapshot.members[0]!.can).toMatchObject({ setRole: false, remove: false, resetPassword: false })
})

it('says why no Space can be opened, only after the Host listed them', () => {
  const { directory, publish } = scripted({ spaceId: null, snapshot: null, spaces: [], status: 'loading' })
  expect(directory.getSnapshot().noSpace).toBe(false)
  publish({ status: 'error', error: 'offline' })
  expect(directory.getSnapshot().noSpace).toBe(false)
  publish({ status: 'ready', error: null, noneOpen: true })
  expect(directory.getSnapshot().noSpace).toBe('none')
  // Creating a Space failed, and there is still none.
  publish({ status: 'error', error: 'refused' })
  expect(directory.getSnapshot().noSpace).toBe('none')
  publish({ spaces: [{ id: 'space', title: 'Research', archived: true }] })
  expect(directory.getSnapshot().noSpace).toBe('archived')
  expect(scripted().directory.getSnapshot().noSpace).toBe(false)
})

it('treats a viewer without sign-in as the local owner and never names an unknown principal by id', () => {
  const { directory } = scripted({ actorId: null, snapshot: { space: { id: 'space' }, principals: [], credentials: [],
    members: [{ principalId: 'owner', role: 'owner', status: 'active', roleDescription: '' },
      { principalId: 'second', role: 'owner', status: 'active', roleDescription: '' }] } })
  expect(directory.getSnapshot().members.map(row => [row.name, row.self, row.can.setRole]))
    .toEqual([['Unnamed member', true, false], ['Unnamed member', false, true]])
  expect(directory.getSnapshot().canInvite).toBe(true)
})

it('marks the member the Host binds to a viewer without sign-in, also when the binding arrives after the Space', () => {
  const { store } = scripted({ actorId: null })
  const bound = new Map<string, string>()
  let changed = () => {}
  const stopped = vi.fn()
  const directory = createSpaceMemberDirectory(store, { saveDescription: async () => ({ status: 'saved' }) }, {
    getPrincipalId: spaceId => bound.get(spaceId),
    getSnapshot: () => undefined,
    subscribe: (listener) => { changed = listener; return stopped },
  })
  const listener = vi.fn()
  const stop = directory.subscribe(listener)
  expect(directory.getSnapshot().members.some(row => row.self)).toBe(false)
  expect(directory.getSnapshot().canInvite).toBe(false)
  bound.set('space', 'gil')
  changed()
  expect(listener).toHaveBeenCalledTimes(1)
  expect(directory.getSnapshot().members.filter(row => row.self).map(row => row.name)).toEqual(['Gil'])
  expect(directory.getSnapshot().canInvite).toBe(false)
  expect(directory.getSnapshot().members.find(row => row.principalId === 'ada')?.can.remove).toBe(false)
  bound.set('space', 'ada')
  changed()
  expect(listener).toHaveBeenCalledTimes(2)
  expect(directory.getSnapshot().members.filter(row => row.self).map(row => row.name)).toEqual(['Ada'])
  expect(directory.getSnapshot().canInvite).toBe(true)
  expect(directory.getSnapshot()).toBe(directory.getSnapshot())
  stop()
  expect(stopped).toHaveBeenCalledTimes(1)
})

it.each([
  ['a load in progress', { snapshot: null, status: 'loading' }, 'loading'],
  ['a snapshot of another Space', { snapshot: { space: { id: 'other' }, members: [] } }, 'unavailable'],
  ['no selected Space', { spaceId: null, spaces: [] }, 'unavailable'],
])('offers no members during %s', (_name, patch, status) => {
  const { directory } = scripted(patch)
  expect(directory.getSnapshot()).toMatchObject({ status, members: [], canInvite: false })
})

it('forwards only offered member commands and follows the screen', async () => {
  const view = scripted()
  const { directory, store } = view
  const listener = vi.fn()
  const stop = directory.subscribe(listener)
  await directory.refresh()
  expect(store.refresh).toHaveBeenCalledTimes(1)
  expect(await directory.setRole('gil', 'member')).toBe(true)
  expect(await directory.rename('gil', 'Gilbert')).toBe(true)
  expect(await directory.remove('gil')).toBe(true)
  // Password reset is offered to no viewer, not even for their own sign-in.
  expect(await directory.resetPassword('ada', 'next-password')).toBe(false)
  expect(await directory.remove('ada')).toBe(false)
  expect(await directory.saveDescription('gil', 'next', 'gil duty')).toEqual({ status: 'saved' })
  expect(store.setRole).toHaveBeenCalledWith('gil', 'member')
  expect(store.setDisplayName).toHaveBeenCalledWith('gil', 'Gilbert')
  expect(store.removeMember).toHaveBeenCalledExactlyOnceWith('gil')
  expect(store.resetPassword).not.toHaveBeenCalled()

  expect(await directory.setRole('ada', 'guest')).toBe(false)
  expect(await directory.resetPassword('bot', 'password')).toBe(false)
  expect(await directory.rename('absent', 'x')).toBe(false)
  expect(await directory.saveDescription('bot', 'next', '')).toEqual({ status: 'failed' })
  expect(view.saveDescription).toHaveBeenCalledTimes(1)
  const reads = store.refresh.mock.calls.length
  directory.retry()
  expect(store.refresh).toHaveBeenCalledTimes(reads + 1)
  const before = directory.getSnapshot()
  view.publish({ error: 'Refused' })
  expect(directory.getSnapshot()).not.toBe(before)
  expect(directory.getSnapshot().error).toBe('Refused')
  expect(listener).toHaveBeenCalledTimes(1)
  stop()
})

it('reports a refused, unidentified or unoffered invitation', async () => {
  const view = scripted()
  const invitation = { name: 'New', email: 'new@example.test', password: 'password-1', role: 'member' as const }
  view.store.invite.mockImplementationOnce(async () => { view.publish({ error: 'Email taken' }); return false })
  expect(await view.directory.invite(invitation)).toEqual({ ok: false, error: 'Email taken' })
  expect(await view.directory.invite(invitation)).toEqual({ ok: true })
  view.store.invite.mockImplementationOnce(async () => { view.publish({ actorId: 'gil' }); return true })
  expect(await view.directory.invite(invitation)).toEqual({ ok: true })
  expect(view.directory.getSnapshot().canInvite).toBe(false)
  expect(await view.directory.invite(invitation)).toEqual({ ok: false, error: null })
  const admin = scripted({ actorId: 'gil' , snapshot: { space: { id: 'space' }, principals: [], credentials: [],
    members: [{ principalId: 'gil', role: 'admin', status: 'active', roleDescription: '' }] } })
  const owner: Parameters<Directory['invite']>[0] = { ...invitation, role: 'owner' }
  expect(await admin.directory.invite(owner)).toEqual({ ok: false, error: null })
  expect(admin.store.invite).not.toHaveBeenCalled()
})
