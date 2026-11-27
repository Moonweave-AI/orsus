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
    .toEqual({ setRole: false, rename: true, describe: true, resetPassword: true, remove: false })
  expect(spaceMemberRights({ role: 'guest', id: 'gil' }, { principalId: 'ada', role: 'admin', human: true }, facts))
    .toEqual({ setRole: false, rename: false, describe: false, resetPassword: false, remove: false })
})

it('commits an invitation through the Host, refuses actions it does not offer, and relocates member navigation', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const directory = createSpaceMemberDirectory(fixture.store, {
    saveDescription: async () => ({ status: 'saved' }), openSignIn: vi.fn(),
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
  expect(open).toHaveBeenCalledTimes(2)
  expect(fixture.store.getSnapshot()).toMatchObject({ membersRelocated: true })
  expect(fixture.store.getSnapshot().surface).not.toBe('members')
  release()
  expect(fixture.store.getSnapshot().membersRelocated).toBeUndefined()
  fixture.store.show('members')
  expect(fixture.store.getSnapshot().surface).toBe('members')
})
