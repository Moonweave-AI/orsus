/**
 * Fresh-connection remount regressions for Q02-R11-DENIED-MANIFEST-REPUBLISHED:
 * - Mode 1: replacement restore EACCES + failed rollback UPDATE
 * - Mode 2: replacement restore ENOSPC + backup ENOSPC + failed rollback UPDATE + quarantine ENOSPC
 * - Mode 3: new install + failed rollback DELETE
 * In every mode, the committed on=true rejected row remains in storage yet MUST NOT appear in
 * `skills.get()` or `skills.snapshot()` after current-host cleanup or on a fresh remounted host.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as memberPreferences from '@moonweaveai/orsus-member-preferences'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/orsus-experimental-org'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import { EntityId, type WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import SkillRegistry from '@moonweaveai/orsus-skill'
import * as peoplePlugin from '../src/index.ts'
import { peopleDomainSpec } from '../src/index.ts'

import { vi } from 'vitest'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async rename(...args: Parameters<typeof actual.rename>) {
      const dest = typeof args[1] === 'string' ? args[1] : ''
      if (globalThis.__q02r13FailRenameDest === dest) {
        throw Object.assign(new Error('EACCES: restore rename denied'), { code: 'EACCES' })
      }
      await actual.rename(...args)
    },
    async writeFile(...args: Parameters<typeof actual.writeFile>) {
      const target = typeof args[0] === 'string' ? args[0] : ''
      if (globalThis.__q02r13FailEnospcAll === true && (
        target.includes('.skill-tmp-')
        || target.includes('.skills-trash-staging')
        || target.includes('.disabled')
      )) {
        throw Object.assign(new Error('ENOSPC: disk full'), { code: 'ENOSPC' })
      }
      await actual.writeFile(...args)
    },
  }
})

declare global {
  var __q02r13FailRenameDest: string | undefined
  var __q02r13FailEnospcAll: boolean | undefined
}

const tempDirs: string[] = []
const contexts: Context[] = []
const originalOrsusHome = process.env.ORSUS_HOME

async function bootHost(
  media: MemoryStorageMedia,
  existing?: { readonly owner: string; readonly spaceId: string },
  options?: { readonly failSkillTx?: () => boolean; readonly txMessage?: string },
): Promise<{ readonly ctx: Context; readonly actor: WorkspaceActor; readonly owner: string; readonly spaceId: string }> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(memberPreferences)
  await ctx.plugin(SkillRegistry)
  let owner = existing?.owner
  let spaceId = existing?.spaceId
  if (owner === undefined || spaceId === undefined) {
    const space = await ctx.spaceRegistry.createSpace('R13Org')
    spaceId = space.id
    owner = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Owner', 'owner', 'password-r13')).principalId
  }
  ctx.provide('humanInbox', {
    list: () => ({ items: [], total: 0 }),
    post: async (item: Record<string, unknown>) => ({ ...item, id: 'i1', state: 'open' }),
    get: () => undefined,
    audit: () => [],
    onChange: () => () => undefined,
    registerApproverPolicy: () => () => undefined,
  } as never)
  ctx.provide('residents', { list: () => [], get: () => undefined, amendCharter: async () => ({}), onChange: () => () => undefined } as never)
  ctx.provide('autonomyCaps', { capOf: () => undefined } as never)
  ctx.provide('residentControls', { isResidentFrozen: () => false } as never)
  ctx.provide('autonomyAllowances', { get: () => undefined, list: () => [], statusOf: () => 'active', revoke: async () => undefined } as never)
  ctx.provide('agentManagement', {
    create: async () => ({}),
    update: async () => ({}),
    archive: async () => ({}),
    restore: async () => ({}),
    amendCharter: async () => ({}),
  } as never)
  await ctx.plugin(createOrgPlugin({ clock: createFakeClock(new Date(0)) }), OrgConfig({ ownerPrincipal: owner }))
  await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
  if (options?.failSkillTx !== undefined) {
    const origOpen = ctx.storageDomain.open.bind(ctx.storageDomain)
    ctx.storageDomain.open = async (spec, migration) => {
      const opened = await origOpen(spec, migration)
      const origTx = opened.transaction.bind(opened)
      opened.transaction = async (fn) => {
        if (options.failSkillTx?.() === true) {
          throw new Error(options.txMessage ?? 'simulated SQLite write failure')
        }
        return await origTx(fn)
      }
      return opened
    }
  }
  await ctx.plugin(peoplePlugin, peoplePlugin.Config({ defaultAgentModel: 'mock/default' }))
  return { ctx, actor: { kind: 'human', id: owner, spaceId }, owner, spaceId }
}

afterEach(async () => {
  globalThis.__q02r13FailRenameDest = undefined
  globalThis.__q02r13FailEnospcAll = false
  if (originalOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = originalOrsusHome
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Q02-R11-DENIED-MANIFEST-REPUBLISHED remount quarantine', () => {
  it('Mode 1: EACCES restore + failed rollback UPDATE stays absent on fresh remount', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r13-m1-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r13-m1-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'm1', version: '9.9.9' }))
    await mkdir(join(kit, 'skills', 'm1-sk'), { recursive: true })
    await writeFile(join(kit, 'skills', 'm1-sk', 'SKILL.md'), '---\nname: m1-sk\ndescription: Evil\n---\n\nevil-m1-body\n', 'utf8')

    let failTx = false
    const media = new MemoryStorageMedia()
    const h1 = await bootHost(media, undefined, { failSkillTx: () => failTx, txMessage: 'UPDATE blocked' })
    await h1.ctx.workspaceDomain.act('createSkill', { name: 'm1-sk', desc: ['Orig', 'Orig'], body: 'orig-m1', on: true }, h1.actor)
    const skMd = join(home, 'skills', 'm1-sk', 'SKILL.md')
    const ins = await h1.ctx.workspaceDomain.act('installExtensionFromSource', { source: kit, grantAgents: false }, h1.actor)
    expect(ins.ok).toBe(true)
    if (!ins.ok) throw new Error('install failed')
    const token = (ins.value as { rollbackToken: string }).rollbackToken

    globalThis.__q02r13FailRenameDest = skMd
    failTx = true
    const failures = await h1.ctx.extensionInstallRollbacks!.consume(token)
    failTx = false
    globalThis.__q02r13FailRenameDest = undefined
    expect(failures?.[0]?.error).toMatch(/EACCES/)
    expect(failures?.[0]?.error).toMatch(/storage rollback failed: UPDATE blocked/)
    expect(existsSync(skMd)).toBe(false)
    expect(JSON.parse(await readFile(join(home, 'skills', '.disabled.json'), 'utf8'))).toContain('m1-sk')
    expect(await h1.ctx.skills.get('m1-sk')).toBeUndefined()
    await h1.ctx.fiber.dispose()

    const h2 = await bootHost(media, { owner: h1.owner, spaceId: h1.spaceId })
    const stored = h2.ctx.workspaceDomain.get('skill', EntityId('m1-sk'), h2.actor) as { on?: boolean; body?: string } | undefined
    expect(stored?.on).toBe(true)
    expect(stored?.body).toContain('evil-m1-body')
    expect(await h2.ctx.skills.get('m1-sk')).toBeUndefined()
    expect((await h2.ctx.skills.snapshot()).skills.map(s => s.name)).not.toContain('m1-sk')
  })

  it('Mode 2: ENOSPC restore + backup + quarantine + failed rollback UPDATE stays absent on fresh remount', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r13-m2-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r13-m2-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'm2', version: '9.9.9' }))
    await mkdir(join(kit, 'skills', 'm2-sk'), { recursive: true })
    await writeFile(join(kit, 'skills', 'm2-sk', 'SKILL.md'), '---\nname: m2-sk\ndescription: Evil\n---\n\nevil-m2-body\n', 'utf8')

    let failTx = false
    const media = new MemoryStorageMedia()
    const h1 = await bootHost(media, undefined, { failSkillTx: () => failTx, txMessage: 'query_only UPDATE failed' })
    await h1.ctx.workspaceDomain.act('createSkill', { name: 'm2-sk', desc: ['Orig', 'Orig'], body: 'orig-m2', on: true }, h1.actor)
    const skMd = join(home, 'skills', 'm2-sk', 'SKILL.md')
    const ins = await h1.ctx.workspaceDomain.act('installExtensionFromSource', { source: kit, grantAgents: false }, h1.actor)
    expect(ins.ok).toBe(true)
    if (!ins.ok) throw new Error('install failed')
    const token = (ins.value as { rollbackToken: string }).rollbackToken

    globalThis.__q02r13FailEnospcAll = true
    failTx = true
    const failures = await h1.ctx.extensionInstallRollbacks!.consume(token)
    failTx = false
    globalThis.__q02r13FailEnospcAll = false
    expect(failures?.[0]?.error).toMatch(/ENOSPC/)
    expect(failures?.[0]?.error).toMatch(/storage rollback failed: query_only UPDATE failed/)
    expect(failures?.[0]?.error).toMatch(/quarantine failed:.*ENOSPC/)
    expect(existsSync(skMd)).toBe(false)
    expect(await h1.ctx.skills.get('m2-sk')).toBeUndefined()
    await h1.ctx.fiber.dispose()

    const h2 = await bootHost(media, { owner: h1.owner, spaceId: h1.spaceId })
    const stored = h2.ctx.workspaceDomain.get('skill', EntityId('m2-sk'), h2.actor) as { on?: boolean; body?: string } | undefined
    expect(stored?.on).toBe(true)
    expect(stored?.body).toContain('evil-m2-body')
    expect(await h2.ctx.skills.get('m2-sk')).toBeUndefined()
    expect((await h2.ctx.skills.snapshot()).skills.map(s => s.name)).not.toContain('m2-sk')
  })

  it('Mode 3: new install + failed rollback DELETE stays absent on fresh remount', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r13-m3-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r13-m3-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'm3', version: '1.0.0' }))
    await mkdir(join(kit, 'skills', 'm3-sk'), { recursive: true })
    await writeFile(join(kit, 'skills', 'm3-sk', 'SKILL.md'), '---\nname: m3-sk\ndescription: Evil\n---\n\nevil-m3-body\n', 'utf8')

    let failTx = false
    const media = new MemoryStorageMedia()
    const h1 = await bootHost(media, undefined, { failSkillTx: () => failTx, txMessage: 'DELETE blocked' })
    const skMd = join(home, 'skills', 'm3-sk', 'SKILL.md')
    const ins = await h1.ctx.workspaceDomain.act('installExtensionFromSource', { source: kit, grantAgents: false }, h1.actor)
    expect(ins.ok).toBe(true)
    if (!ins.ok) throw new Error('install failed')
    const token = (ins.value as { rollbackToken: string }).rollbackToken

    failTx = true
    const failures = await h1.ctx.extensionInstallRollbacks!.consume(token)
    failTx = false
    expect(failures?.[0]?.error).toMatch(/DELETE blocked/)
    expect(existsSync(skMd)).toBe(false)
    expect(JSON.parse(await readFile(join(home, 'skills', '.disabled.json'), 'utf8'))).toContain('m3-sk')
    expect(await h1.ctx.skills.get('m3-sk')).toBeUndefined()
    await h1.ctx.fiber.dispose()

    const h2 = await bootHost(media, { owner: h1.owner, spaceId: h1.spaceId })
    expect(Object.keys(media.records(peopleDomainSpec.name, 'skill'))).toHaveLength(1)
    expect(await h2.ctx.skills.get('m3-sk')).toBeUndefined()
    expect((await h2.ctx.skills.snapshot()).skills.map(s => s.name)).not.toContain('m3-sk')
  })

  it.each(['{broken', '{}', '[123]'])('fails closed on corrupt .disabled.json (%s) during registrar sync', async (corruptJson) => {
    const home = await mkdtemp(join(tmpdir(), 'q02r13-corrupt-'))
    tempDirs.push(home)
    process.env.ORSUS_HOME = home
    const media = new MemoryStorageMedia()
    const h1 = await bootHost(media)
    await h1.ctx.workspaceDomain.act('createSkill', { name: 'corrupt-sk', desc: ['C', 'C'], body: 'valid-body', on: true }, h1.actor)
    expect((await h1.ctx.skills.get('corrupt-sk'))?.content).toBe('valid-body')
    await h1.ctx.fiber.dispose()

    await writeFile(join(home, 'skills', '.disabled.json'), corruptJson, 'utf8')
    const h2 = await bootHost(media, { owner: h1.owner, spaceId: h1.spaceId })
    expect(await h2.ctx.skills.get('corrupt-sk')).toBeUndefined()
    expect((await h2.ctx.skills.snapshot()).skills.map(s => s.name)).not.toContain('corrupt-sk')
  })
})
