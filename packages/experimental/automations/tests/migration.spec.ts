import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { defineDomain, DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AutomationId, AutomationRunId, openRuleDomain, openRunDomain, ruleDomainSpec, runDomainSpec } from '../src/index.ts'
import { ruleInput, START } from './harness.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

async function facility(pool: MemoryMediaPool): Promise<DomainFacility> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  return new DomainFacility(ctx, { backend: 'memory', routes: {} })
}

it('reopens a version 1 run store through its migration and keeps its rows', async () => {
  const pool = new MemoryMediaPool()
  const { runs, pending_external } = runDomainSpec.tables
  const first = defineDomain({ name: runDomainSpec.name, version: 1, tables: { runs, pending_external } })
  const legacy = await (await facility(pool)).open(first)
  const run = {
    id: AutomationRunId('r:e'), ruleId: AutomationId('r'), ruleRevision: 1, eventId: 'e', eventKind: 'record.created' as const,
    startedAt: START.getTime(), outcome: 'succeeded' as const, receipts: [], finishedAt: START.getTime(),
  }
  await legacy.table('runs').put(run.id, run)
  await legacy.close()
  const next = await facility(pool)
  await expect(next.open(runDomainSpec)).rejects.toMatchObject({ code: 'version-mismatch' })
  const upgraded = await openRunDomain(next)
  expect(upgraded.table('runs').get(run.id)).toEqual(run)
})

it('keeps stored rules and revisions when adding the proposal decisions table', async () => {
  const pool = new MemoryMediaPool()
  const { rules, revisions } = ruleDomainSpec.tables
  const legacy = await (await facility(pool)).open(defineDomain({
    name: ruleDomainSpec.name, version: 1, tables: { rules, revisions },
  }))
  const rule = {
    ...ruleInput(), id: AutomationId('retained'), revision: 1, enabled: true,
    trigger: { kind: 'record.created' as const }, conditions: { kind: 'all' as const, of: [] }, createdAt: 1, updatedAt: 1,
  }
  const revision = { rule, savedBy: rule.authorizer }
  await legacy.table('rules').put(rule.id, rule)
  await legacy.table('revisions').put('retained-1', revision)
  await legacy.close()
  const upgraded = await openRuleDomain(await facility(pool))
  expect(upgraded.table('rules').get(rule.id)).toEqual(rule)
  expect(upgraded.table('revisions').get('retained-1')).toEqual(revision)
  expect([...upgraded.table('proposal_decisions').entries()]).toEqual([])
})

it('reads legacy v2 rules without project/notify and persists project/notify updates and clears across reopen', async () => {
  const pool = new MemoryMediaPool()
  const first = await (await facility(pool)).open(ruleDomainSpec)
  const legacyRule = {
    ...ruleInput(), id: AutomationId('legacy-v2'), revision: 1, enabled: true,
    trigger: { kind: 'record.created' as const }, conditions: { kind: 'all' as const, of: [] }, createdAt: 1, updatedAt: 1,
  }
  const withMeta = {
    ...ruleInput(), id: AutomationId('with-meta'), revision: 1, enabled: true,
    trigger: { kind: 'record.created' as const }, conditions: { kind: 'all' as const, of: [] }, project: 'proj-alpha', notify: false, createdAt: 2, updatedAt: 2,
  }
  await first.table('rules').put(legacyRule.id, legacyRule)
  await first.table('rules').put(withMeta.id, withMeta)
  await first.close()

  const reopened = await (await facility(pool)).open(ruleDomainSpec)
  expect(reopened.table('rules').get(legacyRule.id)?.project).toBeUndefined()
  expect(reopened.table('rules').get(legacyRule.id)?.notify).toBeUndefined()
  expect(reopened.table('rules').get(withMeta.id)).toMatchObject({ project: 'proj-alpha', notify: false })
  await reopened.close()
})

it('upgrades a version 2 rule store and keeps its rows readable', async () => {
  const pool = new MemoryMediaPool()
  const legacy = await (await facility(pool)).open(defineDomain({ ...ruleDomainSpec, version: 2 }))
  const rule = {
    ...ruleInput(), id: AutomationId('v2'), revision: 1, enabled: true,
    trigger: { kind: 'webhook' as const, hook: 'h' }, conditions: { kind: 'all' as const, of: [] }, createdAt: 1, updatedAt: 1,
  }
  await legacy.table('rules').put(rule.id, rule)
  await legacy.close()
  const upgraded = await openRuleDomain(await facility(pool))
  expect(upgraded.table('rules').get(rule.id)).toEqual(rule)
})
