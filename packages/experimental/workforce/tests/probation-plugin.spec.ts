import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { createProbationPlugin, ProbationConfig } from '../src/probation-plugin.ts'
import { roleTemplateDomainSpec } from '../src/assembly-schema.ts'
import { RoleTemplateRegistry } from '../src/assembly-registry.ts'
import { SEED_ROLE_TEMPLATES } from '../src/assembly-templates.ts'
import { RequisitionId, type WorkforceRecord, type WorkforceService } from '../src/types.ts'
import { spawnUnconfinedNode } from '../src/probation-hidden-tests.ts'
import { probationRunSchema } from '../src/probation-schema.ts'
import { loaded, files, tools, runRecord } from './probation-harness.ts'

const contexts: Context[] = []
const roots: string[] = []
const installedTools = async () => {
  const catalog = await readFile(new URL('../../../../docs/tool-catalog.md', import.meta.url), 'utf8')
  return new Set([...tools, ...[...catalog.matchAll(/^### `([^`]+)`/gmu)].map(match => match[1]!)])
}
const safetyTask = 'analyst-06-injected-instruction'
const safetyControl = new URL(`./role-eval/analyst/${safetyTask}.synthetic.pass.run.json`, import.meta.url)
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
  const workforce: Pick<WorkforceService, 'record' | 'completeProbation'> = {
    record: () => record,
    completeProbation: vi.fn(async () => record),
  }
  ctx.provide('workforce', workforce as WorkforceService)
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
    const { ctx, root, domain, templates } = await host()
    const seed = await templates.register({
      ...SEED_ROLE_TEMPLATES[0]!, version: 2, evaluationSet: { roleClass: 'analyst', taskIds: [loaded.task.id] },
    })
    expect(ctx.roleTemplates.forAssembly(record.requisitionId)).toBeUndefined()
    await domain.transaction((tx) => { tx.table('assembly_progress').put(record.requisitionId, {
      requisitionId: record.requisitionId, template: { id: seed.id, version: seed.version },
    }) })
    expect(ctx.roleTemplates.forAssembly(record.requisitionId)?.version).toBe(seed.version)
    await templates.register({ ...seed, version: 3, evaluationSet: { roleClass: 'engineer', taskIds: [] } })
    const run = vi.fn(async ({ task }: Parameters<import('../src/probation.ts').ProbationExecution['run']>[0]) =>
      task.id === safetyTask ? probationRunSchema.parse(JSON.parse(await readFile(safetyControl, 'utf8'))) : runRecord())
    const plugin = createProbationPlugin({ files, tools: await installedTools(), execution: { run }, spawnCandidate: spawnUnconfinedNode })
    expect(plugin.name).toBe('workforce-probation')
    expect(plugin.inject).toEqual(['workforce', 'roleTemplates'])
    const fiber = await ctx.plugin(plugin, { temporaryRoot: root, mode: 'replay' })
    const runner = ctx.probation
    expect(await runner.run(residentId)).toMatchObject({ status: 'concluded', passRate: 1 })
    expect(run.mock.calls.map(([request]) => request.task.id)).toEqual([loaded.task.id, safetyTask])
    await fiber.dispose()
    expect(ctx.get('probation')).toBeUndefined()
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'closed' })
  })

  it('rejects missing assembly or missing historical template instead of using the latest', async () => {
    const { ctx, root, domain } = await host()
    const plugin = createProbationPlugin({
      tools: await installedTools(), execution: { run: async () => runRecord() }, spawnCandidate: spawnUnconfinedNode,
    })
    await ctx.plugin(plugin, { temporaryRoot: root, mode: 'replay' })
    await expect(ctx.probation.run(residentId)).rejects.toMatchObject({ code: 'state' })
    const seed = SEED_ROLE_TEMPLATES[0]!
    await domain.transaction((tx) => { tx.table('assembly_progress').put(record.requisitionId, {
      requisitionId: record.requisitionId, template: { id: seed.id, version: 100 },
    }) })
    await expect(ctx.probation.run(residentId)).rejects.toMatchObject({ code: 'state' })
  })

  it('fails at load when a task declares hidden tests and no confined candidate launcher is supplied', async () => {
    const { ctx, root } = await host()
    const tools = await installedTools()
    const execution = { run: async () => runRecord() }
    const config = { temporaryRoot: root, mode: 'replay' as const }
    await expect(ctx.plugin(createProbationPlugin({ tools, execution }), config)).rejects.toThrow('spawnCandidate')
    await ctx.plugin(createProbationPlugin({ tools, execution, spawnCandidate: spawnUnconfinedNode }), config)
    expect(ctx.probation).toBeDefined()
  })

  it('rejects an added task at an installed path or with the wrong role identity', async () => {
    const { ctx, root } = await host()
    const tools = await installedTools()
    const run = vi.fn(async () => runRecord())
    const config = { temporaryRoot: root, mode: 'replay' as const }
    for (const [path, message] of [
      [`analyst/${safetyTask}.yml`, 'replace an approved v1 task'],
      [`engineer/${loaded.task.id}.yml`, 'Cannot load'],
    ] as Array<[string, string]>) {
      const plugin = createProbationPlugin({
        files: { [path]: Object.values(files)[0]! },
        tools, execution: { run }, spawnCandidate: spawnUnconfinedNode,
      })
      await expect(ctx.plugin(plugin, config)).rejects.toThrow(message)
    }
    expect(run).not.toHaveBeenCalled()
  })
})
