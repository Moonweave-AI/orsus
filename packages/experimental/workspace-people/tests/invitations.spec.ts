/** An invited member joins with the first sign-in; until then the person reads as invited. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable } from '@moonweaveai/orsus-storage-domain'
import { peopleDomainSpec } from '../src/schema.ts'
import { setup as boot, type Host } from './harness.ts'

const permanent = 'a-permanent-password'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function setup(options: Parameters<typeof boot>[0] = {}): Promise<Host> {
  const host = await boot(options)
  hosts.push(host)
  return host
}

describe('invited members', () => {
  it.each(['member', 'guest'] as const)('reads a %s as invited until the first sign-in, then as joined', async (role) => {
    const { act, human, owner, domain, registry, space, changes } = await setup()
    const invited = await act('inviteMember', { email: 'mira@example.com', role }, human(owner))
    if (!invited.ok) throw new Error('not invited')
    const { id, inviteToken } = invited.value as { id: string; inviteToken: string }
    const status = (targetId: string) => domain.get('person', EntityId(targetId), human(owner))?.['status']
    expect(status(id)).toBe('invited')
    expect(registry.lookupInvitationByToken(inviteToken)).toMatchObject({
      spaceId: space.id,
      email: 'mira@example.com',
      role,
      inviteToken,
    })
    expect(status(id)).toBe('invited')
    if (role === 'guest') await expect(act('acceptInvite', { id }, human(id))).resolves.toMatchObject({ ok: false, reason: { key: 'act.viewer' } })

    const joined = await registry.acceptInvitationByToken(inviteToken, {
      userId: `mira-${role}`,
      name: 'Mira',
      email: 'mira@example.com',
    })
    await vi.waitFor(() => {
      const dropped = changes.flatMap(change => change.patches).findLast(patch => patch.kind === 'person' && String(patch.id) === id)
      const announced = changes.flatMap(change => change.patches).findLast(patch => patch.kind === 'person' && String(patch.id) === joined.principalId)
      expect(dropped).toMatchObject({ kind: 'person', id: EntityId(id), op: 'drop' })
      expect(domain.get('person', EntityId(id), human(owner))).toBeUndefined()
      expect(domain.get('person', EntityId(joined.principalId), human(owner))).toMatchObject({
        status: 'active',
        email: 'mira@example.com',
        spaceRole: role,
        rev: Number(announced?.rev),
      })
    })
    expect(registry.lookupInvitationByToken(inviteToken)).toBeUndefined()
    expect(status(joined.principalId)).toBe('active')
  })

  it('migrates held org roles and profile fields onto the account that redeems an email or open-link invitation', async () => {
    const { act, human, owner, domain, registry, changes, clock } = await setup()
    const teamRes = await act('createTeam', { name: 'Support' }, human(owner))
    const teamId = (teamRes as { value: string }).value
    const emailRoleRes = await act('createRole', { name: 'Responder', team: teamId }, human(owner))
    const emailRoleId = (emailRoleRes as { value: string }).value
    const openRoleRes = await act('createRole', { name: 'Triage', team: teamId }, human(owner))
    const openRoleId = (openRoleRes as { value: string }).value

    const emailInvite = await act('inviteMember', { email: 'noor@example.com', roleId: emailRoleId }, human(owner))
    if (!emailInvite.ok) throw new Error('not invited')
    const { id: emailPlaceholderId, inviteToken: emailToken } = emailInvite.value as { id: string; inviteToken: string }
    await act('updateMember', { id: emailPlaceholderId, patch: { title: 'Support Lead' } }, human(owner))

    await clock.advance(10)
    const emailJoined = await registry.acceptInvitationByToken(emailToken, {
      userId: 'noor',
      name: 'Noor',
      email: 'noor@example.com',
    })
    await vi.waitFor(() => {
      expect(domain.get('person', EntityId(emailJoined.principalId), human(owner))).toMatchObject({
        status: 'active',
        title: 'Support Lead',
        roleId: emailRoleId,
      })
      expect(domain.get('role', EntityId(emailRoleId), human(owner))).toMatchObject({ holder: emailJoined.principalId })
    })

    const openInvite = await act('inviteMember', { role: 'member', roleId: openRoleId }, human(owner))
    if (!openInvite.ok) throw new Error('open invite failed')
    const { id: openPlaceholderId, inviteToken: openToken } = openInvite.value as { id: string; inviteToken: string }
    await clock.advance(10)
    const openJoined = await registry.acceptInvitationByToken(openToken, {
      userId: 'tariq',
      name: 'Tariq',
      email: 'tariq@example.com',
    })
    await vi.waitFor(() => {
      const dropped = changes.flatMap(change => change.patches).findLast(patch => patch.kind === 'person' && String(patch.id) === openPlaceholderId)
      expect(dropped).toMatchObject({ kind: 'person', id: EntityId(openPlaceholderId), op: 'drop' })
      expect(domain.get('person', EntityId(openJoined.principalId), human(owner))).toMatchObject({
        status: 'active',
        roleId: openRoleId,
      })
    })
  })

  it('never gives the roles prepared for a withdrawn open link to someone who joins by their own address', async () => {
    const { act, human, owner, domain, registry, clock } = await setup()
    const roleRes = await act('createRole', { name: 'Triage' }, human(owner))
    const openRoleId = (roleRes as { value: string }).value
    const openInvite = await act('inviteMember', { role: 'member', roleId: openRoleId }, human(owner))
    const emailInvite = await act('inviteMember', { email: 'noor@example.com' }, human(owner))
    if (!openInvite.ok || !emailInvite.ok) throw new Error('not invited')
    const { id: openPlaceholderId } = openInvite.value as { id: string }
    const { inviteToken } = emailInvite.value as { inviteToken: string }
    await clock.advance(10)
    // Both changes reach the reconciliation in one pass.
    const [joined] = await Promise.all([
      registry.acceptInvitationByToken(inviteToken, { userId: 'noor', name: 'Noor', email: 'noor@example.com' }),
      registry.removeMember(human(owner).spaceId, human(owner).id, openPlaceholderId),
    ])
    await vi.waitFor(() => {
      expect(domain.get('person', EntityId(joined.principalId), human(owner))).toMatchObject({ status: 'active' })
      expect(domain.get('person', EntityId(openPlaceholderId), human(owner))).toBeUndefined()
    })
    expect(domain.get('person', EntityId(joined.principalId), human(owner))).not.toMatchObject({ roleId: openRoleId })
  })

  it('keeps an invitation pending when another member of the Space changes', async () => {
    const { act, human, owner, member, domain } = await setup()
    const invited = await act('inviteMember', { email: 'mira@example.com' }, human(owner))
    if (!invited.ok) throw new Error('not invited')
    const { id } = invited.value as { id: string }
    expect((await act('updateMember', { id: member, patch: { role: 'guest' } }, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ status: 'invited' })
  })

  const joinedEarlier = async (ctx: Context, email = 'mira@example.com'): Promise<string> => {
    const [space] = ctx.spaceRegistry.listSpaces()
    const owner = ctx.spaceRegistry.listMembers(space!.id).find(row => row.role === 'owner')!
    const row = await ctx.spaceRegistry.inviteMember(space!.id, owner.principalId, 'Mira', 'member', 'temporary-1', email)
    await ctx.spaceRegistry.login(space!.id, email, 'temporary-1', permanent)
    const stored = await ctx.storageDomain.open(peopleDomainSpec)
    await scopedTable(stored.table('invitation'), space!.id).put(row.principalId, {
      spaceId: space!.id, principalId: row.principalId, email, state: 'invited', invitedBy: owner.principalId, invitedAt: 1,
    })
    await stored.close()
    return row.principalId
  }

  it('records a member who signed in while the plugin was not loaded', async () => {
    let id = ''
    const { domain, human, owner } = await setup({ beforePlugin: async (ctx) => { id = await joinedEarlier(ctx) } })
    await vi.waitFor(() => { expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ status: 'active' }) })
  })

  it.each([
    ['refused', async () => ({ ok: false, status: 'refused' }), 'An accepted invitation could not be recorded', { status: 'refused' }],
    ['failing', async () => { throw new Error('storage is closed') }, 'Accepted invitations or identity reconciliation could not be recorded', { error: new Error('storage is closed') }],
  ])('reports a %s record and leaves the invitation pending', async (_name, answer, message, detail) => {
    let id = ''
    const warn = vi.fn()
    const { domain, human, owner } = await setup({
      beforePlugin: async (ctx) => {
        id = await joinedEarlier(ctx)
        vi.spyOn(ctx.workspaceDomain, 'act').mockImplementation(answer as typeof ctx.workspaceDomain.act)
        vi.spyOn(ctx.logger, 'warn').mockImplementation(warn)
      },
    })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(message, detail) })
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ status: 'invited' })
  })
  it('stops after the acceptance being written when the plugin is unloaded', async () => {
    const written = Promise.withResolvers<undefined>()
    let act: ReturnType<typeof vi.fn> | undefined
    const { ctx } = await setup({
      beforePlugin: async (host) => {
        await joinedEarlier(host)
        await joinedEarlier(host, 'noor@example.com')
        act = vi.spyOn(host.workspaceDomain, 'act').mockImplementation(async () => {
          await written.promise
          return { ok: false, status: 'refused' } as never
        }) as never
      },
    })
    await vi.waitFor(() => { expect(act).toHaveBeenCalledOnce() })
    const unloaded = ctx.fiber.dispose()
    written.resolve(undefined)
    await unloaded
    expect(act).toHaveBeenCalledOnce()
  })
})
