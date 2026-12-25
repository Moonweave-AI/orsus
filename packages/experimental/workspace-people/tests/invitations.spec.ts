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
    const { id, tempPassword } = invited.value as { id: string; tempPassword: string }
    const status = () => domain.get('person', EntityId(id), human(owner))?.['status']
    expect(status()).toBe('invited')
    registry.verifyInvitation(space.id, 'mira@example.com', tempPassword)
    expect(status()).toBe('invited')
    if (role === 'guest') await expect(act('acceptInvite', { id }, human(id))).resolves.toMatchObject({ ok: false, reason: { key: 'act.viewer' } })

    await registry.login(space.id, 'mira@example.com', tempPassword, permanent)
    await vi.waitFor(() => {
      const announced = changes.flatMap(change => change.patches).findLast(patch => patch.kind === 'person' && String(patch.id) === id)
      expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ status: 'active', rev: Number(announced?.rev) })
    })
    await registry.login(space.id, 'mira@example.com', permanent)
    expect(status()).toBe('active')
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
    ['failing', async () => { throw new Error('storage is closed') }, 'Accepted invitations could not be recorded', { error: new Error('storage is closed') }],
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
