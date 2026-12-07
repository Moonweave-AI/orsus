/** The skill kind: stored skills, their assignment to agents, trash and restore, and the skill registry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture(skills = true) {
  const host = await setup({ skills })
  hosts.push(host)
  return host
}

describe('createSkill', () => {
  it('stores a skill, registers it for agents, and undo trashes it', async () => {
    const { act, human, owner, domain, registered, undo, changes } = await fixture()
    const done = await act('createSkill', { name: ['写周报', 'Weekly report'], desc: ['每周', 'Weekly'], body: 'Write it.', scope: 'plugin', from: 'todo' }, human(owner))
    expect(done).toMatchObject({ ok: true, value: 'weekly-report' })
    expect(domain.get('skill', EntityId('weekly-report'), human(owner))).toMatchObject({
      name: ['写周报', 'Weekly report'], desc: ['每周', 'Weekly'], body: 'Write it.', scope: 'plugin', from: 'todo', on: true, agents: [], by: owner, rev: 2,
    })
    expect(registered.get('weekly-report')).toMatchObject({ description: 'Weekly', content: 'Write it.' })
    expect(changes.at(-1)?.patches.map(patch => patch.kind)).toEqual(['skill'])
    expect(await undo(done, human(owner))).toMatchObject({ ok: true })
    expect(registered.has('weekly-report')).toBe(false)
    expect(domain.get('skill', EntityId('weekly-report'), human(owner))).toMatchObject({ trashed: true })
  })

  it('names a plain-text skill in both languages, numbers a repeated id, and keeps a draft or off skill out of the registry', async () => {
    const { act, human, owner, registered, domain } = await fixture()
    expect(await act('createSkill', { name: 'Review', agents: ['ask', 'ask'], draft: true }, human(owner))).toMatchObject({ value: 'review' })
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ name: ['Review', 'Review'], agents: ['ask'], draft: true })
    await act('deleteSkill', { id: 'review' }, human(owner))
    expect(await act('createSkill', { name: 'Review', on: false, from: '' }, human(owner))).toMatchObject({ value: 'review-2' })
    expect(registered.size).toBe(0)
  })

  it('falls back to a plain id for a name without Latin letters', async () => {
    const { act, human, owner } = await fixture()
    expect(await act('createSkill', { name: '周报' }, human(owner))).toMatchObject({ value: 'x' })
  })

  it('refuses an empty or taken name, and ignores a trashed skill when checking', async () => {
    const { act, human, owner, member } = await fixture()
    expect(await act('createSkill', { name: ['  ', ' '] }, human(owner))).toMatchObject({ ok: false, reason: { key: 'skill.name-empty' } })
    await act('createSkill', { name: 'Review' }, human(owner))
    expect(await act('createSkill', { name: 'review' }, human(member))).toMatchObject({ ok: false, reason: { key: 'skill.name-taken' } })
    await act('deleteSkill', { id: 'review' }, human(owner))
    expect(await act('createSkill', { name: 'Review' }, human(owner))).toMatchObject({ ok: true })
  })

  it('serves nothing from another Space and works without a skill registry', async () => {
    const { act, human, owner, registry, domain, ctx } = await fixture(false)
    expect(ctx.get('skills')).toBeUndefined()
    await act('createSkill', { name: 'Review' }, human(owner))
    const other = await registry.createSpace('Other')
    const outsider = (await registry.inviteMember(other.id, null, 'Ola', 'owner', 'password-ola')).principalId
    expect(domain.get('skill', EntityId('review'), human(outsider, other.id))).toBeUndefined()
    expect(domain.query('skill', {}, human(outsider, other.id)).items).toEqual([])
    expect(await act('updateSkill', { id: 'review', on: false }, human(outsider, other.id))).toMatchObject({ reason: { key: 'skill.not-found' } })
  })
})

describe('updateSkill, assignSkill, deleteSkill, and restoreSkill', () => {
  it('edits fields, clears the plugin, and undo writes the prior values back', async () => {
    const { act, human, owner, domain, registered, undo } = await fixture()
    await act('createSkill', { name: 'Review', desc: ['旧', 'Old'], body: 'one', from: 'todo' }, human(owner))
    const updated = await act('updateSkill', { id: 'review', desc: ['新', 'New'], body: 'two', from: '', draft: true, on: false, scope: 'personal' }, human(owner))
    expect(updated).toMatchObject({ ok: true })
    const row = domain.get('skill', EntityId('review'), human(owner))!
    expect(row).toMatchObject({ desc: ['新', 'New'], body: 'two', draft: true, on: false, scope: 'personal' })
    expect(row).not.toHaveProperty('from')
    expect(registered.has('review')).toBe(false)
    expect(await undo(updated, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ desc: ['旧', 'Old'], body: 'one', from: 'todo', draft: false, on: true, scope: 'space' })
    expect(registered.get('review')).toMatchObject({ content: 'one' })
    const retargeted = await act('updateSkill', { id: 'review', from: 'wiki' }, human(owner))
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ from: 'wiki' })
    expect(await undo(retargeted, human(owner))).toMatchObject({ ok: true })
    expect(await act('updateSkill', { id: 'missing', on: true }, human(owner))).toMatchObject({ reason: { key: 'skill.not-found' } })
    expect(await act('updateSkill', { id: 'review', scope: 'team' }, human(owner))).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('assigns and unassigns an agent, and refuses an unknown or retired agent', async () => {
    const { act, human, owner, domain, undo, resident } = await fixture()
    await act('createSkill', { name: 'Review' }, human(owner))
    const assigned = await act('assignSkill', { id: 'review', agent: 'ask' }, human(owner))
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ agents: ['ask'] })
    expect(await undo(assigned, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ agents: [] })
    await act('assignSkill', { id: 'review', agent: 'ask' }, human(owner))
    expect(await act('assignSkill', { id: 'review', agent: 'ask', assign: false }, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ agents: [] })
    resident('gone', 'Gone', 2, 'archived')
    expect(await act('assignSkill', { id: 'review', agent: 'gone' }, human(owner))).toMatchObject({ reason: { key: 'person.not-found' } })
    expect(await act('assignSkill', { id: 'review', agent: 'nobody' }, human(owner))).toMatchObject({ reason: { key: 'person.not-found' } })
  })

  it('moves a skill to the trash and back, for a member and for an agent', async () => {
    const { act, human, agent, owner, domain, registered, undo } = await fixture()
    await act('createSkill', { name: 'Review', body: 'x' }, human(owner))
    const deleted = await act('deleteSkill', { id: 'review' }, agent('ask'))
    expect(deleted).toMatchObject({ ok: true })
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ trashed: true })
    expect(registered.size).toBe(0)
    expect(await undo(deleted, human(owner))).toMatchObject({ ok: true })
    expect(registered.has('review')).toBe(true)
    await act('deleteSkill', { id: 'review' }, human(owner))
    const restored = await act('restoreSkill', { id: 'review' }, human(owner))
    expect(domain.get('skill', EntityId('review'), human(owner))).not.toHaveProperty('trashed')
    expect(await undo(restored, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('skill', EntityId('review'), human(owner))).toMatchObject({ trashed: true })
  })

  it('registers the stored skills again when the plugin starts', async () => {
    const host = await setup({
      skills: true,
      seed: async (domain) => {
        const row = { spaceId: 's', name: ['审阅', 'Review'] as [string, string], desc: ['', 'Look'] as [string, string], body: 'b', scope: 'space' as const, on: true, agents: [], updatedAt: 1, by: 'x' }
        await domain.transaction((tx) => { scopedTxTable(tx.table('skill'), 's').put('review', row) })
      },
    })
    hosts.push(host)
    expect(host.registered.get('review')).toMatchObject({ description: 'Look', content: 'b' })
  })

  it('projects semantic categories/tags, supports up to 64KB bodies, and syncs assignSkill onto Resident charters', async () => {
    const { act, human, owner, domain, registered, residents, undo } = await fixture()
    const admin = human(owner)
    const largeBody = `# Release Playbook\n${'Step details and checklists.\n'.repeat(1200)}`
    expect(largeBody.length).toBeGreaterThan(20_000)
    expect(largeBody.length).toBeLessThan(65_536)

    const created = await act('createSkill', {
      name: 'release-playbook',
      desc: ['发布手册', 'Release deployment playbook'],
      body: largeBody,
      category: 'development',
      agents: ['ask'],
    }, admin)
    expect(created).toMatchObject({ ok: true, value: 'release-playbook' })
    const row = domain.get('skill', EntityId('release-playbook'), admin)
    expect(row).toMatchObject({
      category: 'development',
      agents: ['ask'],
      body: largeBody,
    })
    expect(registered.get('release-playbook')?.content).toBe(largeBody)
    expect(residents.get('ask')?.charter.capabilities?.skills).toContain('release-playbook')
    expect(residents.get('ask')?.charter.capabilities?.plugins).toContain('@moonweaveai/orsus-tool-skill')

    const assignedFull = await act('assignSkill', { id: 'release-playbook', agent: 'full' }, admin)
    expect(assignedFull).toMatchObject({ ok: true })
    expect(residents.get('full')?.charter.capabilities?.skills).toContain('release-playbook')

    expect(await undo(assignedFull, admin)).toMatchObject({ ok: true })
    expect(residents.get('full')?.charter.capabilities?.skills).not.toContain('release-playbook')

    const unassignedAsk = await act('assignSkill', { id: 'release-playbook', agent: 'ask', assign: false }, admin)
    expect(unassignedAsk).toMatchObject({ ok: true })
    expect(residents.get('ask')?.charter.capabilities?.skills).not.toContain('release-playbook')

    const tooLarge = await act('createSkill', {
      name: 'oversized-skill',
      body: 'x'.repeat(65_537),
    }, admin)
    expect(tooLarge).toMatchObject({ ok: false, status: 'invalid' })
  })
})
