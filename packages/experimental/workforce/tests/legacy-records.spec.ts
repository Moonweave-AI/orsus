/** Stored lifecycle records keep refusing residents after a restart, with no process that can advance them. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import * as workforcePlugin from '../src/index.ts'
import {
  RequisitionId, requisitionSchema, roleTemplateDomainSpec, workforceRecordDomainSpec, type WorkforceRecord, type WorkforceState,
} from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

type Disk = Awaited<ReturnType<typeof makeDisk>>

async function seeded(disk: Disk, write: (ctx: Context) => Promise<void>): Promise<void> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: disk.media })
  await write(ctx)
  await ctx.fiber.dispose()
}

async function restarted(disk: Disk) {
  const { ctx } = await bootHost(disk)
  contexts.push(ctx)
  const fiber = await ctx.plugin(workforcePlugin, {})
  return { ctx, fiber }
}

describe('stored lifecycle records', () => {
  it.each([
    ['archived after a failed probation', 'archived', false],
    ['stopped partway through offboarding', 'offboarding', false],
    ['still in probation', 'probation', true],
    ['still in assembly', 'assembly', true],
  ] as const)('a resident %s takes no outside work', async (_case, state: WorkforceState, threads) => {
    const disk = await makeDisk()
    const first = await bootHost(disk)
    const id = (await first.ctx.residents.provision(provisionRequest('Ada'), approval)).id
    await first.ctx.fiber.dispose()
    const record: WorkforceRecord = {
      residentId: id, state, kind: 'standing', role: 'Analyst', circleId: CircleId('circle'),
      requisitionId: RequisitionId('req-1'), hiredAt: 1, since: 2,
      probation: { passRate: 0, evaluated: 4, passed: false, threshold: 0.75 },
      history: [{ kind: 'transition', seq: 1, from: 'probation', to: state, at: 2,
        by: { kind: 'human', principal: 'owner' }, approvalRequestId: 'decision-1' }],
    }
    await seeded(disk, async (ctx) => {
      const domain = await ctx.storageDomain.open(workforceRecordDomainSpec)
      await domain.table('records').put(id, record)
      await domain.close()
    })
    const { ctx } = await restarted(disk)
    expect(ctx.workforce.record(id)).toEqual(record)
    expect(ctx.workforce.records()).toEqual([record])
    expect(ctx.workforceAdmission.refusal(id, 'assignment')).toBe(`Resident workforce state is ${state}.`)
    const opened = ctx.residents.openThread(id, TopicKey('main'))
    if (threads) await expect(opened).resolves.toBeDefined()
    else await expect(opened).rejects.toMatchObject({ code: 'admission-denied' })
  })

  it('refuses outside work to the resident of an unfinished assembly and keeps other stored template rows', async () => {
    const disk = await makeDisk()
    const personaPage = { spaceId: 'space', pageId: 'persona' }
    const first = await bootHost(disk)
    const request = provisionRequest('Ada')
    const id = (await first.ctx.residents.provision(
      { ...request, charter: { ...request.charter, personaPage } }, approval)).id
    const other = (await first.ctx.residents.provision(provisionRequest('Bob'), approval)).id
    await first.ctx.fiber.dispose()
    const template = { id: 'analyst', version: 1 }
    await seeded(disk, async (ctx) => {
      const records = await ctx.storageDomain.open(workforceRecordDomainSpec)
      await records.table('assemblies').put(RequisitionId('req-1'), requisitionSchema.parse({
        id: 'req-1', role: 'Analyst', circleId: 'circle', purpose: 'p', accountabilities: [], skills: [], tools: [],
        scopes: [], kpis: [], budget: {}, justification: 'j', kind: 'standing', revision: 1, createdAt: 1,
        draftedBy: { kind: 'human', principal: 'owner' }, request: { revision: 1, inboxItemId: 'item' }, state: 'assembly',
        approval: { decision: 'approved', by: { kind: 'human', principal: 'owner' }, at: 2, revision: 1 },
      }))
      await records.close()
      const progress = await ctx.storageDomain.open(roleTemplateDomainSpec)
      await progress.table('templates').put('analyst@1', template)
      await progress.table('assembly_progress').put('req-1', { requisitionId: 'req-1', personaPage, template })
      await progress.close()
    })
    const { ctx, fiber } = await restarted(disk)
    expect(ctx.workforceAdmission.refusal(id, 'assignment')).toBe('Resident workforce assembly has not finished.')
    expect(ctx.workforceAdmission.refusal(other, 'assignment')).toBeUndefined()
    await fiber.dispose()
    const progress = await ctx.storageDomain.open(roleTemplateDomainSpec)
    expect(progress.table('templates').get('analyst@1')).toEqual(template)
    expect(progress.table('assembly_progress').get('req-1')).toMatchObject({ template })
    await progress.close()
  })
})
