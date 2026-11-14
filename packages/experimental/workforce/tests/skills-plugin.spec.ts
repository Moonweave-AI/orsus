import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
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
})
