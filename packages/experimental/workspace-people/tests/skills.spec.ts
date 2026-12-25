/** The skill kind: stored skills, their assignment to agents, trash and restore, and the skill registry. */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SkillRegistry from '@moonweaveai/orsus-skill'
import * as SkillFileSystem from '@moonweaveai/orsus-skill-filesystem'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
const tempDirs: string[] = []
const originalOrsusHome = process.env.ORSUS_HOME

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-skills-spec-'))
  tempDirs.push(dir)
  process.env.ORSUS_HOME = dir
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  if (originalOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = originalOrsusHome
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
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

  it('persists canonical $ORSUS_HOME/skills/<slug>/SKILL.md, toggles built-in plugin skills OFF/ON immediately, and removes disk dir on deleteSkill', async () => {
    const tempHome = process.env.ORSUS_HOME!
    const bundledDir = await mkdtemp(join(tmpdir(), 'orsus-bundled-skills-'))
    tempDirs.push(bundledDir)
    await mkdir(join(bundledDir, 'builtin-helper'), { recursive: true })
    await writeFile(
      join(bundledDir, 'builtin-helper', 'SKILL.md'),
      '---\nname: builtin-helper\ndescription: Built-in bundled skill\n---\n\nAlways help.\n',
      'utf8',
    )

    const host = await setup({
      skills: false,
      beforePlugin: async (ctx) => {
        await ctx.plugin(SkillRegistry)
        await ctx.plugin(SkillFileSystem, {
          orsusHome: tempHome,
          agentsHome: join(tempHome, 'agents'),
          bundledSkillDir: bundledDir,
          watch: false,
        })
      },
    })
    hosts.push(host)
    const admin = host.human(host.owner)

    // 1. User-created skill writes canonical $ORSUS_HOME/skills/<slug>/SKILL.md with full frontmatter and >20KB body.
    const bigBody = `# Audit Guide\n${'Check every edge case thoroughly.\n'.repeat(800)}`
    expect(bigBody.length).toBeGreaterThan(20_000)
    const created = await host.act('createSkill', {
      name: 'audit-guide',
      desc: ['审计指南', 'Audit guide'],
      body: bigBody,
      category: 'development',
      tags: ['audit', 'security'],
    }, admin)
    expect(created).toMatchObject({ ok: true, value: 'audit-guide' })
    const skillPath = join(tempHome, 'skills', 'audit-guide', 'SKILL.md')
    expect(existsSync(skillPath)).toBe(true)
    const diskText = await readFile(skillPath, 'utf8')
    expect(diskText).toContain('name: audit-guide')
    expect(diskText).toContain('enabled: true')
    expect(diskText).toContain('category: "development"')
    expect(diskText).toContain('"audit"')
    expect(diskText).toContain(bigBody.trim())
    expect((await host.ctx.skills.list()).map(item => item.name)).toContain('audit-guide')

    // 2. Toggle user skill OFF -> disk frontmatter updates to enabled: false & skill disappears immediately from ctx.skills.
    const toggledUserOff = await host.act('updateSkill', { id: 'audit-guide', on: false }, admin)
    expect(toggledUserOff).toMatchObject({ ok: true })
    expect(await readFile(skillPath, 'utf8')).toContain('enabled: false')
    expect((await host.ctx.skills.list()).map(item => item.name)).not.toContain('audit-guide')

    // 3. Toggle user skill back ON -> immediately reappears.
    const toggledUserOn = await host.act('updateSkill', { id: 'audit-guide', on: true }, admin)
    expect(toggledUserOn).toMatchObject({ ok: true })
    expect(await readFile(skillPath, 'utf8')).toContain('enabled: true')
    expect((await host.ctx.skills.list()).map(item => item.name)).toContain('audit-guide')

    // 4. Toggle built-in scope: 'plugin' skill OFF without throwing skill.not-found -> immediately disappears from ctx.skills!
    expect((await host.ctx.skills.list()).map(item => item.name)).toContain('builtin-helper')
    const toggledBuiltinOff = await host.act('updateSkill', { id: 'builtin-helper', on: false }, admin)
    expect(toggledBuiltinOff).toMatchObject({ ok: true })
    expect(host.domain.get('skill', EntityId('builtin-helper'), admin)).toMatchObject({ scope: 'plugin', on: false })
    expect((await host.ctx.skills.list()).map(item => item.name)).not.toContain('builtin-helper')

    // 5. Toggle built-in skill back ON -> immediately reappears in ctx.skills!
    const toggledBuiltinOn = await host.act('updateSkill', { id: 'builtin-helper', on: true }, admin)
    expect(toggledBuiltinOn).toMatchObject({ ok: true })
    expect(host.domain.get('skill', EntityId('builtin-helper'), admin)).toMatchObject({ scope: 'plugin', on: true })
    expect((await host.ctx.skills.list()).map(item => item.name)).toContain('builtin-helper')

    // 6. deleteSkill removes $ORSUS_HOME/skills/<slug>/ from disk AND unregisters from ctx.skills cleanly!
    const deleted = await host.act('deleteSkill', { id: 'audit-guide' }, admin)
    expect(deleted).toMatchObject({ ok: true })
    expect(existsSync(join(tempHome, 'skills', 'audit-guide'))).toBe(false)
    expect((await host.ctx.skills.list()).map(item => item.name)).not.toContain('audit-guide')
  })

  it('refuses to overwrite malformed or invalid .disabled.json during toggle (Q02-08)', async () => {
    const { writeDisabledSkillOverride } = await import('../src/skills.ts')
    const tempHome = process.env.ORSUS_HOME!
    const skillsDir = join(tempHome, 'skills')
    const disabledPath = join(skillsDir, '.disabled.json')
    await mkdir(skillsDir, { recursive: true })

    await writeFile(disabledPath, '{corrupt', 'utf8')
    await expect(writeDisabledSkillOverride('new-skill', true, tempHome)).rejects.toThrow(/malformed JSON/i)
    expect(await readFile(disabledPath, 'utf8')).toBe('{corrupt')

    await writeFile(disabledPath, '{"other": true}', 'utf8')
    await expect(writeDisabledSkillOverride('new-skill', true, tempHome)).rejects.toThrow(/invalid format/i)
    expect(await readFile(disabledPath, 'utf8')).toBe('{"other": true}')

    await writeFile(disabledPath, '["kept", 42]', 'utf8')
    await expect(writeDisabledSkillOverride('new-skill', true, tempHome)).rejects.toThrow(/non-string/i)
    expect(await readFile(disabledPath, 'utf8')).toBe('["kept", 42]')

    await writeFile(disabledPath, '["kept"]\n', 'utf8')
    await writeDisabledSkillOverride('new-skill', true, tempHome)
    expect(JSON.parse(await readFile(disabledPath, 'utf8'))).toEqual(['kept', 'new-skill'])
  })

  it('refuses createSkill and deleteSkill without partial canonical SKILL.md mutation when .disabled.json is corrupt (Q02-R2-SKILL-PARTIAL-WRITE)', async () => {
    const tempHome = process.env.ORSUS_HOME!
    const host = await fixture()
    const admin = host.human(host.owner)
    const skillsDir = join(tempHome, 'skills')
    const disabledPath = join(skillsDir, '.disabled.json')

    // Positive control: healthy createSkill succeeds and writes canonical SKILL.md.
    const ok = await host.act('createSkill', { name: 'kept-skill', desc: ['保留', 'Kept'], body: 'original body' }, admin)
    expect(ok).toMatchObject({ ok: true, value: 'kept-skill' })
    const keptPath = join(skillsDir, 'kept-skill', 'SKILL.md')
    const keptBefore = await readFile(keptPath, 'utf8')
    expect(keptBefore).toContain('original body')

    // Corrupt .disabled.json -> createSkill refuses and writes NO SKILL.md directory.
    await writeFile(disabledPath, '{corrupt', 'utf8')
    await expect(host.act('createSkill', { name: 'blocked-skill', desc: ['阻塞', 'Blocked'], body: 'should not exist' }, admin))
      .rejects.toThrow(/malformed JSON/i)
    expect(existsSync(join(skillsDir, 'blocked-skill'))).toBe(false)
    expect(existsSync(join(skillsDir, 'blocked-skill', 'SKILL.md'))).toBe(false)
    expect(await readFile(disabledPath, 'utf8')).toBe('{corrupt')

    // Corrupt .disabled.json -> deleteSkill refuses and leaves existing SKILL.md verbatim.
    await expect(host.act('deleteSkill', { id: 'kept-skill' }, admin))
      .rejects.toThrow(/malformed JSON/i)
    expect(await readFile(keptPath, 'utf8')).toBe(keptBefore)
    expect(await readFile(disabledPath, 'utf8')).toBe('{corrupt')
  })
})
