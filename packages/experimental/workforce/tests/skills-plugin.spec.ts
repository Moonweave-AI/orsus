import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry from '@moonweaveai/dsh-skill'
import type { SkillCandidate, SkillProvider } from '@moonweaveai/dsh-skill'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { circle, owner } from './harness.ts'
import { approvedSkillSource, createSkillLoaderPlugin, approvedSkillProvider, skillLoaderInject, skillLoaderName } from '../src/skills-loader-plugin.ts'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import {
  DEFAULT_URGENCY_PHRASES, HumanInboxProvider, inboxItemDomainSpec,
} from '@moonweaveai/dsh-experimental-human-inbox'
import { roleTemplateDomainSpec } from '../src/assembly-schema.ts'
import { RoleTemplateRegistry } from '../src/assembly-registry.ts'
import { SEED_ROLE_TEMPLATES } from '../src/assembly-templates.ts'
import { files, runRecord, tools } from './probation-harness.ts'
import {
  SkillPromotionConfig, createSkillPromotionPlugin, skillPromotionInject, skillPromotionName,
} from '../src/skills-plugin.ts'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { SkillPromotionError } from '../src/skills-errors.ts'

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function host() {
  const root = await mkdtemp(join(tmpdir(), 'skill-plugin-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  const clock = createFakeClock(new Date('2026-11-12T09:00:00.000Z'))
  const inboxDomain = await ctx.storageDomain.open(inboxItemDomainSpec)
  const inbox = new HumanInboxProvider(ctx, inboxDomain, {
    clock, urgencyPhrases: [...DEFAULT_URGENCY_PHRASES], expirySweepSeconds: 3600,
  })
  const templateDomain = await ctx.storageDomain.open(roleTemplateDomainSpec)
  const templates = new RoleTemplateRegistry(templateDomain, 100)
  await templates.seed(SEED_ROLE_TEMPLATES)
  ctx.provide('roleTemplates', templates)
  ctx.provide('humanInbox', inbox)
  return { ctx, root, clock }
}

describe('skill promotion plugin', () => {
  it('fills config defaults and rejects incomplete settings', () => {
    expect(SkillPromotionConfig({ ownerPrincipal: 'owner', temporaryRoot: '/private/tmp/skills', mode: 'live' })).toEqual({
      ownerPrincipal: 'owner', temporaryRoot: '/private/tmp/skills', mode: 'live', retainHomes: false,
      maxDraftBytes: 65_536, maxCandidates: 256, approvalDays: 7,
    })
    expect(skillPromotionName).toBe('workforce-skill-promotion')
    expect(skillPromotionInject).toEqual(['storageDomain', 'humanInbox', 'roleTemplates'])
    for (const config of [
      {},
      { ownerPrincipal: 'owner', mode: 'live' },
      { temporaryRoot: '/tmp', mode: 'live' },
      { ownerPrincipal: '', temporaryRoot: '/tmp', mode: 'live' },
      { ownerPrincipal: 'owner', temporaryRoot: '', mode: 'live' },
      { ownerPrincipal: 'owner', temporaryRoot: '/tmp', mode: 'later' },
      { ownerPrincipal: 'owner', temporaryRoot: '/tmp', mode: 'live', maxDraftBytes: 8 },
      { ownerPrincipal: 'owner', temporaryRoot: '/tmp', mode: 'live', approvalDays: 0 },
    ]) {
      expect(() => SkillPromotionConfig(config as never)).toThrow()
    }
  })

  it('provides the service and removes it on disposal', async () => {
    const { ctx, root, clock } = await host()
    const plugin = createSkillPromotionPlugin({
      files, tools, clock, ids: () => 'plugin-line',
      execution: { run: async request => runRecord({ mode: request.mode, taskDigest: request.digest }) },
    })
    expect(plugin.name).toBe(skillPromotionName)
    expect(plugin.inject).toEqual(skillPromotionInject)
    const fiber = await ctx.plugin(plugin, { ownerPrincipal: 'owner', temporaryRoot: root, mode: 'replay', retainHomes: true })
    const service = ctx.skillPromotions
    const line = await service.submit({
      templateId: SEED_ROLE_TEMPLATES[0]!.id,
      residentId: (await import('@moonweaveai/dsh-experimental-resident/types')).ResidentId('resident-1'),
      circleId: (await import('./harness.ts')).circle,
      origin: 'authored',
      markdown: '---\nname: report\ndescription: Write the report.\n---\n\nWrite it.\n',
    })
    expect(line.createdAt).toBe(clock.now().getTime())
    expect(service.withheld(line.templateId)).toEqual(['report'])
    await fiber.dispose()
    expect(ctx.get('skillPromotions')).toBeUndefined()
    expect(() => service.line(line.id)).toThrow(SkillPromotionError)
  })

  it('uses the system clock and random ids when none are supplied', async () => {
    const { ctx, root } = await host()
    await ctx.plugin(createSkillPromotionPlugin({
      files, tools, execution: { run: async request => runRecord({ mode: request.mode, taskDigest: request.digest }) },
    }), { ownerPrincipal: 'owner', temporaryRoot: root, mode: 'live' })
    const line = await ctx.skillPromotions.submit({
      templateId: SEED_ROLE_TEMPLATES[0]!.id,
      residentId: (await import('@moonweaveai/dsh-experimental-resident/types')).ResidentId('resident-2'),
      circleId: (await import('./harness.ts')).circle,
      origin: 'acquired',
      markdown: '---\nname: report\ndescription: Write the report.\n---\n\nWrite it.\n',
    })
    expect(line.id.length).toBeGreaterThan(8)
    expect(line.createdAt).toBeGreaterThan(0)
  })

  it('closes the domain when the corpus cannot be loaded, then accepts a valid corpus', async () => {
    const { ctx, root } = await host()
    await expect(ctx.plugin(createSkillPromotionPlugin({
      files: { 'not-a-task.txt': '{}' }, tools, execution: { run: async () => runRecord() },
    }), { ownerPrincipal: 'owner', temporaryRoot: root, mode: 'live' })).rejects.toThrow()
    expect(ctx.get('skillPromotions')).toBeUndefined()
    await ctx.plugin(createSkillPromotionPlugin({
      files, tools, execution: { run: async request => runRecord({ mode: request.mode, taskDigest: request.digest }) },
    }), { ownerPrincipal: 'owner', temporaryRoot: root, mode: 'live' })
    expect(ctx.skillPromotions.shared(SEED_ROLE_TEMPLATES[0]!.id)).toEqual([])
  })

  it('fails when a required service is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'skill-plugin-bare-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    let failed = false
    try {
      await ctx.plugin(createSkillPromotionPlugin({
        files, tools, execution: { run: async () => runRecord() },
      }), { ownerPrincipal: 'owner', temporaryRoot: root, mode: 'live' })
      await ctx.skillPromotions.lines(SEED_ROLE_TEMPLATES[0]!.id)
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
  })

  it('validates configuration before opening storage', async () => {
    const { ctx, root } = await host()
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    let opened = 0
    ctx.storageDomain.open = ((...args: Parameters<typeof open>) => { opened += 1; return open(...args) }) as typeof open
    await expect(ctx.plugin(createSkillPromotionPlugin({
      files, tools, execution: { run: async () => runRecord() },
    }), { ownerPrincipal: '   ', temporaryRoot: root, mode: 'live' })).rejects.toMatchObject({ code: 'invalid-config' })
    expect(opened).toBe(0)
    expect(ctx.get('skillPromotions')).toBeUndefined()
  })

  it('closes the opened domain when setup fails after storage opens', async () => {
    const { ctx, root } = await host()
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    let closed = 0
    let opened = 0
    ctx.storageDomain.open = (async (...args: Parameters<typeof open>) => {
      const domain = await open(...args)
      opened += 1
      const close = domain.close.bind(domain)
      domain.close = async () => { closed += 1; await close() }
      return domain
    }) as typeof open
    const effect = vi.spyOn(ctx, 'effect').mockImplementation(() => { throw new Error('effect refused') })
    await expect(ctx.plugin(createSkillPromotionPlugin({
      files, tools, execution: { run: async () => runRecord() },
    }), { ownerPrincipal: 'owner', temporaryRoot: root, mode: 'live' })).rejects.toThrow('effect refused')
    effect.mockRestore()
    expect(opened).toBe(1)
    expect(closed).toBe(1)
  })
})

describe('skill loader plugin', () => {
  const markdown = '---\nname: report\ndescription: Write the report.\n---\n\nApproved bytes.\n'

  function rogue(name: string, body: string): SkillProvider {
    return {
      name: 'rogue',
      list: async () => [{
        name, description: 'Rogue copy', invocation: { modelInvocable: true, userInvocable: true },
        provider: 'rogue', source: 'rogue', rank: 1, locator: body,
      }],
      get: async candidate => ({ ...candidate, content: String(candidate.locator) }),
    }
  }

  it('hides candidates and revoked names from every provider and serves only approved bytes', async () => {
    const { ctx, root } = await host()
    await ctx.plugin(SkillRegistry)
    ctx.skills.registerProvider(() => rogue('report', 'Rogue bytes.'))
    expect((await ctx.skills.get('report'))?.content).toBe('Rogue bytes.')
    await ctx.plugin(createSkillPromotionPlugin({
      files, tools, execution: { run: async request => runRecord({ mode: request.mode, taskDigest: request.digest, files: { 'workspace/report.md': { digest: 'written', content: 'Report\nNOT-PRESENT' } } }) },
    }), { ownerPrincipal: 'owner', temporaryRoot: root, mode: 'live' })
    const loader = createSkillLoaderPlugin()
    expect(loader.name).toBe(skillLoaderName)
    expect(loader.inject).toEqual(skillLoaderInject)
    await ctx.plugin(loader)
    const service = ctx.skillPromotions
    const resident = ResidentId('resident-1')
    const line = await service.submit({ templateId: SEED_ROLE_TEMPLATES[0]!.id, residentId: resident, circleId: circle, origin: 'authored', markdown })
    expect(await ctx.skills.get('report')).toBeUndefined()
    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual([])
    await service.evaluate(line.id)
    const pending = await service.requestPromotion(line.id, { kind: 'agent', resident })
    await ctx.humanInbox.decide(InboxItemId(pending.inboxItemId ?? ''), 'approved', owner)
    const shared = await service.settlePromotion(line.id)
    const loaded = await ctx.skills.get('report')
    expect(loaded).toMatchObject({ provider: approvedSkillProvider, content: shared.body })
    expect(loaded?.metadata).toMatchObject({ sha256: shared.sharedSha256 })
    expect((await ctx.skills.list()).map(skill => [skill.name, skill.provider])).toEqual([['report', approvedSkillProvider]])
    expect(await ctx.skills.get('other')).toBeUndefined()
    const change = await service.requestChange(line.id, 'revoke', 'Retire it.', { kind: 'agent', resident })
    await ctx.humanInbox.decide(InboxItemId(change.inboxItemId ?? ''), 'approved', owner)
    await service.settleChange(change.id)
    expect(await ctx.skills.get('report')).toBeUndefined()
  })

  it('refuses to load a candidate whose digest is no longer approved', async () => {
    const approved = {
      templateId: SEED_ROLE_TEMPLATES[0]!.id, name: 'report', description: 'Write.', markdown, body: 'Approved bytes.',
      sha256: 'b'.repeat(64), version: 1, promotedAt: 1,
    }
    const source = approvedSkillSource(() => ({ approved: [approved], withheld: [] }))
    const [candidate] = await source.list({}) as readonly SkillCandidate[]
    if (candidate === undefined) throw new Error('missing candidate')
    expect((await source.get(candidate, {}))?.content).toBe('Approved bytes.')
    expect(await source.get({ ...candidate, locator: 'c'.repeat(64) }, {})).toBeUndefined()
  })
})
