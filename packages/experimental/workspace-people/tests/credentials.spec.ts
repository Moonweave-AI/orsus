/** The credential inventory kind: names, providers, and the plugins that rely on each secret; never a value. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture() {
  const host = await setup({
    bundles: [
      { name: 'pkg-a', installed: true, enabled: true, meta: { title: 'Alpha' } }, { name: 'pkg-b', installed: true, enabled: false },
    ],
    servers: [{ name: 'crm', oauth: true }],
  })
  hosts.push(host)
  return host
}

describe('createCredential', () => {
  it('records a reference with its provider and users, never a value, and undo deletes it', async () => {
    const { act, human, owner, domain, undo, changes } = await fixture()
    const done = await act('createCredential', { name: 'Search key', provider: 'Brave', usedBy: ['pkg-b', 'pkg-b'] }, human(owner))
    expect(done).toMatchObject({ ok: true, value: 'search-key' })
    const row = domain.get('credential', EntityId('search-key'), human(owner))!
    expect(row).toMatchObject({ name: 'Search key', provider: 'Brave', usedBy: ['pkg-b'], by: owner, rev: 2 })
    expect(Object.keys(row).toSorted()).toEqual(['by', 'id', 'name', 'provider', 'rev', 'rotatedAt', 'usedBy'])
    expect(changes.at(-1)?.patches.map(patch => patch.kind)).toEqual(['credential'])
    const gone = await act('deleteCredential', { id: 'search-key' }, human(owner))
    expect(gone).toMatchObject({ ok: false, status: 'in-use', bindings: [{ kind: 'plugin', id: 'pkg-b', label: 'pkg-b' }] })
    // Undo executes with force: true after verifying no intervening edits, cleanly reversing creation even when usedBy bindings exist.
    expect(await undo(done, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('credential', EntityId('search-key'), human(owner))).toBeUndefined()
  })

  it('keeps the secret of an agent request out of the approval', async () => {
    const { domain, agent, inbox, residents } = await fixture()
    const id = [...residents.keys()][0]!
    expect(await domain.act('createCredential', { name: 'Search key', provider: 'Brave', secret: 'sk-1' }, agent(id))).toMatchObject({ status: 'pending' })
    expect(JSON.stringify(inbox.items)).toContain('Search key')
    expect(JSON.stringify(inbox.items)).not.toContain('sk-1')
  })

  it('undoes the creation of an unused credential', async () => {
    const { act, human, owner, domain, undo } = await fixture()
    const done = await act('createCredential', { name: 'Solo', provider: 'X' }, human(owner))
    expect(await undo(done, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('credential', EntityId('solo'), human(owner))).toBeUndefined()
  })

  it('refuses a taken name and an unknown plugin, and isolates credential ids across Spaces', async () => {
    const { act, human, owner, registry, domain } = await fixture()
    await act('createCredential', { name: 'Key', provider: 'X' }, human(owner))
    expect(await act('createCredential', { name: 'KEY', provider: 'X' }, human(owner))).toMatchObject({ reason: { key: 'credential.name-taken' } })
    expect(await act('createCredential', { name: 'Other', provider: 'X', usedBy: ['zzz'] }, human(owner))).toMatchObject({ reason: { key: 'plugin.not-found' } })
    expect(await act('createCredential', { name: '  ', provider: 'X' }, human(owner))).toMatchObject({ ok: false, status: 'invalid' })
    const other = await registry.createSpace('Other')
    const outsider = (await registry.inviteMember(other.id, null, 'Ola', 'owner', 'password-ola')).principalId
    expect(await act('createCredential', { name: 'Key', provider: 'Y' }, human(outsider, other.id))).toMatchObject({ value: 'key' })
    expect(domain.query('credential', {}, human(owner)).items.map(item => item.id)).toEqual(['key'])
    expect(domain.get('credential', EntityId('key'), human(owner))).toMatchObject({ provider: 'X' })
    expect(domain.get('credential', EntityId('key'), human(outsider, other.id))).toMatchObject({ provider: 'Y' })
  })
})

describe('rotateCredential and deleteCredential', () => {
  it('stamps the rotation time and offers undo, and wires secrets to ctx.credentials without exposing them', async () => {
    const { act, undo, human, owner, domain, ctx } = await fixture()
    const set = vi.fn(() => Promise.resolve())
    const rotate = vi.fn(() => Promise.resolve())
    const unset = vi.fn(() => Promise.resolve())
    ctx.provide('credentials' as never, { set, rotate, unset } as never)
    await act('createCredential', { name: 'Key', provider: 'pkg-a', secret: 's3cr3t' }, human(owner))
    expect(set).toHaveBeenCalledWith('ORSUS_CRED_KEY', 's3cr3t')
    const created = domain.get('credential', EntityId('key'), human(owner))!
    expect(created).toMatchObject({ usedBy: ['pkg-a'] })
    expect(created).not.toHaveProperty('secret')
    const before = created['rotatedAt'] as number
    vi.setSystemTime(before + 5000)
    const rotated = await act('rotateCredential', { id: 'key', secret: 'n3w-s3cr3t' }, human(owner))
    expect(rotated).toMatchObject({ ok: true })
    expect(rotate).toHaveBeenCalledWith('ORSUS_CRED_KEY', 'n3w-s3cr3t')
    expect(domain.get('credential', EntityId('key'), human(owner))).toMatchObject({ rotatedAt: before + 5000, rev: 3 })
    expect((await undo(rotated, human(owner))).ok).toBe(true)
    expect(domain.get('credential', EntityId('key'), human(owner))).toMatchObject({ rotatedAt: before })
    expect(await act('rotateCredential', { id: 'nope' }, human(owner))).toMatchObject({ reason: { key: 'credential.not-found' } })
  })

  it('deletes an unused credential at once with undo, and stops on plugins that use it until forced', async () => {
    const { act, undo, human, owner, domain, manager, changes } = await fixture()
    await act('createCredential', { name: 'Used', provider: 'X', usedBy: ['pkg-a', 'pkg-b', 'mcp:crm', 'pkg-a'] }, human(owner))
    const stopped = await act('deleteCredential', { id: 'used' }, human(owner))
    expect(stopped).toMatchObject({ ok: false, status: 'in-use' })
    expect(!stopped.ok && stopped.status === 'in-use' ? stopped.bindings.map(binding => [binding.id, binding.label]) : []).toEqual([
      ['pkg-a', 'Alpha'], ['pkg-b', 'pkg-b'], ['mcp:crm', 'crm'],
    ])
    const done = await act('deleteCredential', { id: 'used' }, human(owner), true)
    expect(done).toMatchObject({ ok: true })
    expect(done).toHaveProperty('undo')
    expect(manager.setBundleEnabled.mock.calls).toEqual([['pkg-a', false]])
    expect(domain.get('credential', EntityId('used'), human(owner))).toBeUndefined()
    expect(domain.get('plugin', EntityId('pkg-a'), human(owner))).toMatchObject({ on: false })
    expect(changes.at(-1)?.patches.map(patch => `${patch.kind}:${patch.op}`).toSorted()).toEqual(['credential:drop', 'plugin:put'])
    expect((await undo(done, human(owner))).ok).toBe(true)
    expect(domain.get('credential', EntityId('used'), human(owner))).toMatchObject({ name: 'Used', provider: 'X' })
    await act('createCredential', { name: 'Free', provider: 'X' }, human(owner))
    expect(await act('deleteCredential', { id: 'free' }, human(owner))).toMatchObject({ ok: true })
  })

  it('names a plugin that is no longer listed by its id', async () => {
    const { act, human, owner } = await fixture()
    await act('createCredential', { name: 'Used', provider: 'X', usedBy: ['pkg-b'] }, human(owner))
    await act('removePlugin', { id: 'pkg-b' }, human(owner))
    expect(await act('deleteCredential', { id: 'used' }, human(owner))).toMatchObject({ bindings: [{ id: 'pkg-b', label: 'pkg-b' }] })
  })

  it('asks a member before an agent deletes a credential', async () => {
    const { act, human, agent, owner, domain } = await fixture()
    await act('createCredential', { name: 'Free', provider: 'X' }, human(owner))
    expect(await act('deleteCredential', { id: 'free' }, agent('ask'))).toMatchObject({ ok: false, status: 'pending' })
    expect(domain.get('credential', EntityId('free'), human(owner))).toBeDefined()
  })
})

describe('who may change credentials', () => {
  it.each(['member', 'guest'] as const)('refuses a %s on create, rotate, and delete', async (role) => {
    const host = await fixture()
    const { act, human, owner, domain } = host
    await act('createCredential', { name: 'Key', provider: 'X' }, human(owner))
    for (const [action, input] of [
      ['createCredential', { name: 'Other', provider: 'X' }],
      ['rotateCredential', { id: 'key' }],
      ['deleteCredential', { id: 'key' }],
    ] as const) expect(await act(action, input, human(host[role]))).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'people.manager-only' } })
    expect(domain.query('credential', {}, human(owner)).items.map(item => item.id)).toEqual(['key'])
  })
})

describe('an agent asked to change credentials', () => {
  it.each(['ask', 'full'] as const)('waits for an owner or admin with %s autonomy, and no member can approve it', async (id) => {
    const host = await fixture()
    const { act, agent, owner, member, inbox, domain, human } = host
    const result = await act('createCredential', { name: 'key', provider: 'X', secret: 's3cret' }, agent(id))
    expect(result).toMatchObject({ ok: false, status: 'pending' })
    expect(domain.query('credential', {}, human(owner)).items).toEqual([])
    const item = inbox.items.at(-1)!
    expect(inbox.policies.map(policy => policy(item, member))).toEqual([false])
    expect(inbox.policies.map(policy => policy(item, owner))).toEqual([true])
    inbox.items[inbox.items.length - 1] = { ...item, state: 'approved', decision: { verdict: 'approved', by: { kind: 'human', principal: member }, at: 2 } }
    expect(await domain.settlePending(item.id, human(member))).toMatchObject({ ok: false, status: 'forbidden' })
    expect(domain.query('credential', {}, human(owner)).items).toEqual([])
  })

  it('also waits before rotating, and applies after the owner approves', async () => {
    const host = await fixture()
    const { act, agent, owner, inbox, domain, human } = host
    const made = await act('createCredential', { name: 'key', provider: 'X', secret: 'one' }, human(owner))
    const id = made.ok ? made.value : ''
    expect(await act('rotateCredential', { id, secret: 'two' }, agent('full'))).toMatchObject({ ok: false, status: 'pending' })
    const item = inbox.items.at(-1)!
    inbox.items[inbox.items.length - 1] = { ...item, state: 'approved', decision: { verdict: 'approved', by: { kind: 'human', principal: owner }, at: 2 } }
    expect(await domain.settlePending(item.id, human(owner))).toMatchObject({ ok: true })
  })
})
