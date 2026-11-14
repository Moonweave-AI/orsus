import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { createProbationPlugin, ProbationConfig } from '../src/probation-plugin.ts'
import { roleTemplateDomainSpec } from '../src/assembly-schema.ts'
import { RoleTemplateRegistry } from '../src/assembly-registry.ts'
import { SEED_ROLE_TEMPLATES } from '../src/assembly-templates.ts'
import { RequisitionId, type ProbationResult, type WorkforceRecord, type WorkforceService } from '../src/types.ts'
import { files, tools, runRecord } from './probation-harness.ts'

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
const residentId = ResidentId('resident')
const record: WorkforceRecord = { residentId, requisitionId: RequisitionId('req'), circleId: CircleId('circle'),
  role: 'Analyst', state: 'probation', kind: 'standing', hiredAt: 0, since: 0, history: [] }
async function host() {
  const root = await mkdtemp(join(tmpdir(), 'probation-plugin-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  const domain = await ctx.storageDomain.open(roleTemplateDomainSpec)
  const templates = new RoleTemplateRegistry(domain, 100)
  await templates.seed(SEED_ROLE_TEMPLATES)
  ctx.provide('roleTemplates', templates)
  ctx.provide('workforce', {
    record: (_residentId: ResidentId): WorkforceRecord | undefined => record,
    completeProbation: async (_residentId: ResidentId, _result: ProbationResult) => record,
  } as WorkforceService)
  ctx.effect(() => () => domain.close(), 'probation.test.domain')
  return { ctx, root, domain, templates }
}

describe('probation plugin lifecycle', () => {
  it('validates mode and home, and resolves retention explicitly', () => {
    expect(ProbationConfig({ temporaryRoot: '/private/tmp/private-home', mode: 'replay' })).toEqual({
      temporaryRoot: '/private/tmp/private-home', mode: 'replay', retainHomes: false,
    })
    for (const config of [{}, { mode: 'replay' }, { temporaryRoot: '/tmp' },
      { temporaryRoot: '', mode: 'replay' }, { temporaryRoot: '/tmp', mode: 'invalid' }]) {
      expect(() => ProbationConfig(config as never)).toThrow()
    }
  })

  it('resolves the pinned template, provides the runner, and removes it on disposal', async () => {
    const { ctx, root, domain } = await host()
    const seed = SEED_ROLE_TEMPLATES[0]!
    expect(ctx.roleTemplates.forAssembly(record.requisitionId)).toBeUndefined()
    await domain.transaction((tx) => { tx.table('assembly_progress').put(record.requisitionId, {
      requisitionId: record.requisitionId, template: { id: seed.id, version: seed.version },
    }) })
    expect(ctx.roleTemplates.forAssembly(record.requisitionId)?.version).toBe(seed.version)
    const plugin = createProbationPlugin({ files, tools, execution: { run: async () => runRecord() } })
    expect(plugin.name).toBe('workforce-probation')
    expect(plugin.inject).toEqual(['workforce', 'roleTemplates'])
    const fiber = await ctx.plugin(plugin, { temporaryRoot: root, mode: 'replay' })
    const runner = ctx.probation
    expect(await runner.run(residentId)).toMatchObject({ status: 'concluded', passRate: 1 })
    await fiber.dispose()
    expect(ctx.get('probation')).toBeUndefined()
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'closed' })
  })

  it('rejects missing assembly or missing historical template instead of using the latest', async () => {
    const { ctx, root, domain } = await host()
    await ctx.plugin(createProbationPlugin({ files, tools, execution: { run: async () => runRecord() } }), {
      temporaryRoot: root, mode: 'replay',
    })
    await expect(ctx.probation.run(residentId)).rejects.toMatchObject({ code: 'state' })
    const seed = SEED_ROLE_TEMPLATES[0]!
    await domain.transaction((tx) => { tx.table('assembly_progress').put(record.requisitionId, {
      requisitionId: record.requisitionId, template: { id: seed.id, version: 100 },
    }) })
    await expect(ctx.probation.run(residentId)).rejects.toMatchObject({ code: 'state' })
  })
})
