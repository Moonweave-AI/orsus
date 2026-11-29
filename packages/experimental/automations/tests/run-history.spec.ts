import { afterEach, describe, expect, it, vi } from 'vitest'
import { AutomationRunId } from '../src/index.ts'
import type { AutomationRun } from '../src/index.ts'
import { ada, bootEngine, contexts, createRule, event, SCOPE } from './harness.ts'

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const editor = { principal: ada }

describe('revision history', () => {
  it('reports nothing for an unknown rule and the current rule when no snapshot is stored', async () => {
    const h = await bootEngine()
    expect(h.engine.revisions('missing' as never)).toEqual([])
    const rule = await createRule(h)
    for (const [key] of h.ruleDomain.table('revisions').entries()) await h.ruleDomain.table('revisions').delete(key)
    expect(h.engine.revisions(rule.id)).toEqual([{ rule, savedBy: ada }])
  })

  it('snapshots the revision an update replaced when none was stored, newest first', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    for (const [key] of h.ruleDomain.table('revisions').entries()) await h.ruleDomain.table('revisions').delete(key)
    await h.engine.update(rule.id, { name: 'Second' }, editor)
    const history = h.engine.revisions(rule.id)
    expect(history.map(entry => entry.rule.revision)).toEqual([2, 1])
    expect(history[1]?.rule.name).toBe(rule.name)
  })

  it('removes only the removed rule snapshots', async () => {
    const h = await bootEngine()
    const kept = await createRule(h, { name: 'Kept' })
    const dropped = await createRule(h, { name: 'Dropped' })
    await h.engine.update(kept.id, { name: 'Kept 2' }, editor)
    await h.engine.update(dropped.id, { name: 'Dropped 2' }, editor)
    await h.engine.remove(dropped.id, editor)
    expect(h.engine.revisions(dropped.id)).toEqual([])
    expect(h.engine.revisions(kept.id)).toHaveLength(2)
  })
})

describe('skip overlap bookkeeping', () => {
  interface Busy {
    h: Awaited<ReturnType<typeof bootEngine>>
    ruleId: string
    first: Promise<readonly AutomationRun[]>
    release: () => void
  }

  async function busy(): Promise<Busy> {
    const h = await bootEngine()
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    h.engine.registerExecutor('http', { run: async () => { await gate; return 'sent' } })
    const rule = await createRule(h, {
      actions: [{ kind: 'http', method: 'POST', url: 'https://hooks.example.com/x' }], overlap: 'skip',
    }, true)
    const first = h.engine.ingest(event({ id: 'one' }))
    await vi.waitFor(() => { expect(h.runDomain.table('runs').get(AutomationRunId('id-0:one'))).toBeDefined() })
    return { h, ruleId: rule.id, first, release }
  }

  it('drops a skipped run the caller no longer may start, and a repeated skipped event', async () => {
    const { h, first, release } = await busy()
    expect(await h.engine.ingest(event({ id: 'two' }), undefined, () => false)).toEqual([])
    expect(await h.engine.ingest(event({ id: 'two' }))).toHaveLength(1)
    expect(await h.engine.ingest(event({ id: 'two' }))).toEqual([])
    release()
    await first
  })

  it('records who started a skipped manual run', async () => {
    const { h, ruleId, first, release } = await busy()
    const run = await h.engine.runNow(ruleId as never, editor, 1)
    expect(run).toMatchObject({ outcome: 'skipped', manualBy: ada })
    release()
    await first
  })

  it('records a skipped scheduled run without a page', async () => {
    const h = await bootEngine()
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    h.engine.registerExecutor('http', { run: async () => { await gate; return 'sent' } })
    await createRule(h, {
      trigger: { kind: 'schedule', everyMinutes: 60 }, overlap: 'skip',
      actions: [{ kind: 'http', method: 'POST', url: 'https://hooks.example.com/x' }],
    }, true)
    const schedule = { kind: 'schedule' as const, scopePage: SCOPE, actor: 'system', trust: 'internal' as const, data: { rule: 'id-0' } }
    const first = h.engine.ingest({ ...schedule, id: 's1', at: 0 })
    await vi.waitFor(() => { expect(h.runDomain.table('runs').get(AutomationRunId('id-0:s1'))).toBeDefined() })
    const [skipped] = await h.engine.ingest({ ...schedule, id: 's2', at: 0 })
    expect(skipped).toMatchObject({ outcome: 'skipped' })
    expect(skipped?.pageId).toBeUndefined()
    release()
    await first
  })
})

describe('cancel overlap bookkeeping', () => {
  it('keeps completed receipts of a run whose approval is withdrawn', async () => {
    const h = await bootEngine()
    await createRule(h, {
      actions: [{ kind: 'create-record', title: 'T', recordKind: 'task' }, { kind: 'http', method: 'POST', url: 'https://hooks.example.com/x' }],
      overlap: 'cancel',
    })
    await h.engine.ingest(event({ id: 'one' }))
    await h.engine.ingest(event({ id: 'two' }))
    const first = h.engine.runs().find(run => run.eventId === 'one') as AutomationRun
    expect(first.outcome).toBe('cancelled')
    expect(first.receipts.map(receipt => receipt.status)).toEqual(['done', 'skipped'])
  })
})

describe('creatingRun', () => {
  it('matches a created page recorded only by its detail', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const run: AutomationRun = {
      id: AutomationRunId('legacy'), ruleId: rule.id, ruleRevision: 1, eventId: 'e', eventKind: 'record.created', startedAt: 5, finishedAt: 6,
      outcome: 'succeeded', receipts: [{ index: 0, kind: 'create-record', status: 'done', detail: 'page-9' }],
    }
    await h.runDomain.table('runs').put(run.id, run)
    expect(h.engine.creatingRun('page-9')).toEqual({ ruleId: rule.id, runId: run.id, at: 5 })
    const newer = { ...run, id: AutomationRunId('newer'), startedAt: 9 }
    await h.runDomain.table('runs').put(newer.id, newer)
    expect(h.engine.creatingRun('page-9')).toMatchObject({ runId: newer.id, at: 9 })
    await h.runDomain.table('runs').put(AutomationRunId('older'), { ...run, id: AutomationRunId('older'), startedAt: 1 })
    expect(h.engine.creatingRun('page-9')).toMatchObject({ runId: newer.id })
  })
})
