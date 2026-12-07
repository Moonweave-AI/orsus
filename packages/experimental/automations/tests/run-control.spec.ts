import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  AutomationRunId, AutomationInvalid, AutomationRevisionConflict, isRecurringTask, ownerAgentRule, recurringTaskRule,
} from '../src/index.ts'
import type { AutomationAction, AutomationRun } from '../src/index.ts'
import { ada, bootEngine, contexts, createRule, event, MINUTE, SCOPE, START } from './harness.ts'

const http: AutomationAction = { kind: 'http', method: 'POST', url: 'https://hooks.example.com/x' }

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const editor = { principal: ada }

function release(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

describe('cron and weekly triggers', () => {
  it('fires a weekly rule at its local time and does not replay missed occurrences', async () => {
    const h = await bootEngine()
    h.engine.arm()
    // START is Friday 09:00 UTC; Friday 09:02 in UTC is the rule's minute.
    await createRule(h, {
      trigger: { kind: 'schedule', weekly: { days: [5], minute: 9 * 60 + 2 }, utcOffsetMinutes: 0 },
      actions: [{ kind: 'create-record', title: 'Report', recordKind: 'content' }],
    })
    await h.clock.advance(MINUTE)
    expect(h.space.executed).toHaveLength(0)
    await h.clock.advance(MINUTE)
    await vi.waitFor(() => { expect(h.space.executed).toHaveLength(1) })
    await h.clock.advance(5 * MINUTE)
    await h.engine.close()
    expect(h.space.executed).toHaveLength(1)
    expect(h.reported).toEqual([])
  })

  it('fires a cron rule on every matching minute', async () => {
    const h = await bootEngine()
    h.engine.arm()
    await createRule(h, {
      trigger: { kind: 'schedule', cron: '*/2 * * * *', utcOffsetMinutes: 0 },
      actions: [{ kind: 'create-record', title: 'Report', recordKind: 'content' }],
    })
    await h.clock.advance(4 * MINUTE)
    await vi.waitFor(() => { expect(h.space.executed.length).toBeGreaterThanOrEqual(2) })
    await h.engine.close()
  })

  it('refuses an invalid cron expression', async () => {
    const h = await bootEngine()
    await expect(createRule(h, { trigger: { kind: 'schedule', cron: '61 * * * *', utcOffsetMinutes: 0 } })).rejects.toBeInstanceOf(AutomationInvalid)
  })
})

describe('overlap policy', () => {
  it('stores and updates the policy and rejects an unknown one', async () => {
    const h = await bootEngine()
    const rule = await createRule(h, { overlap: 'skip' })
    expect(rule.overlap).toBe('skip')
    const kept = await h.engine.update(rule.id, { name: 'Renamed' }, editor)
    expect(kept.overlap).toBe('skip')
    const changed = await h.engine.update(rule.id, { overlap: 'cancel' }, editor)
    expect(changed.overlap).toBe('cancel')
    await expect(h.engine.update(rule.id, { overlap: 'bogus' as never }, editor)).rejects.toBeInstanceOf(AutomationInvalid)
  })

  it('skips a run while an earlier run is still dispatching', async () => {
    const h = await bootEngine()
    const gate = release()
    h.engine.registerExecutor('http', { run: async () => { await gate.promise; return 'sent' } })
    await createRule(h, { actions: [http], overlap: 'skip' }, true)
    const first = h.engine.ingest(event({ id: 'one' }))
    await vi.waitFor(() => { expect(h.runDomain.table('runs').get(AutomationRunId('id-0:one'))).toBeDefined() })
    const second = await h.engine.ingest(event({ id: 'two' }))
    expect(second[0]?.outcome).toBe('skipped')
    expect(second[0]?.reason).toContain('overlap')
    gate.resolve()
    expect((await first)[0]?.outcome).toBe('succeeded')
    expect(await h.engine.ingest(event({ id: 'two' }))).toEqual([])
  })

  it('skips while an approval is open', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http], overlap: 'skip' })
    const waiting = (await h.engine.ingest(event({ id: 'one' })))[0]
    expect(waiting?.outcome).toBe('pending-approval')
    expect((await h.engine.ingest(event({ id: 'two' })))[0]?.outcome).toBe('skipped')
  })

  it('cancels an earlier run before its next action', async () => {
    const h = await bootEngine()
    const gate = release()
    let calls = 0
    h.engine.registerExecutor('http', { run: async () => { calls += 1; await gate.promise; return 'sent' } })
    await createRule(h, { actions: [http, { kind: 'move', parentId: null }], overlap: 'cancel' }, true)
    const first = h.engine.ingest(event({ id: 'one' }))
    await vi.waitFor(() => { expect(calls).toBe(1) })
    const second = h.engine.ingest(event({ id: 'two' }))
    gate.resolve()
    const [older] = await first
    expect(older?.outcome).toBe('cancelled')
    expect(older?.receipts[1]?.detail).toContain('cancelled')
    expect((await second)[0]?.outcome).toBe('succeeded')
  })

  it('cancels a run that waits for approval and withdraws its request', async () => {
    const h = await bootEngine()
    const expired: string[] = []
    h.inbox.service.expireRetiredRequests = (prefix) => { expired.push(prefix); return Promise.resolve() }
    await createRule(h, { actions: [http], overlap: 'cancel' })
    await h.engine.ingest(event({ id: 'one', kind: 'record.created' }))
    expect(h.runDomain.table('pending_external').get('inbox-1')).toBeDefined()
    await h.engine.ingest(event({ id: 'two' }))
    const first = h.engine.runs().find(run => run.eventId === 'one') as AutomationRun
    expect(first.outcome).toBe('cancelled')
    expect(first.receipts[0]?.status).toBe('skipped')
    expect(h.runDomain.table('pending_external').get('inbox-1')).toBeUndefined()
    expect(expired).toEqual(['record.created:one@id-0'])
  })

  it('reports a failed withdrawal and still cancels', async () => {
    const h = await bootEngine()
    h.inbox.service.expireRetiredRequests = () => Promise.reject(new Error('inbox down'))
    await createRule(h, { actions: [http], overlap: 'cancel' })
    await h.engine.ingest(event({ id: 'one' }))
    await h.engine.ingest(event({ id: 'two' }))
    expect(h.reported).toHaveLength(1)
    expect(h.engine.runs().find(run => run.eventId === 'one')?.outcome).toBe('cancelled')
  })

  it('lets allow-policy runs overlap', async () => {
    const h = await bootEngine()
    const gate = release()
    let active = 0
    let peak = 0
    h.engine.registerExecutor('http', { run: async () => { active += 1; peak = Math.max(peak, active); await gate.promise; active -= 1; return 'sent' } })
    await createRule(h, { actions: [http], overlap: 'allow' }, true)
    const runs = Promise.all([h.engine.ingest(event({ id: 'one' })), h.engine.ingest(event({ id: 'two' }))])
    await vi.waitFor(() => { expect(peak).toBe(2) })
    gate.resolve()
    await runs
  })
})

describe('runNow', () => {
  it('previews, confirms, runs a disabled rule once, and records who started it', async () => {
    const h = await bootEngine()
    const rule = await createRule(h, { enabled: false, actions: [{ kind: 'create-record', title: 'T', recordKind: 'task' }] })
    const preview = h.engine.previewRunNow(rule.id)
    expect(preview).toEqual({ revision: 1, wouldRun: ['create-record'], needsApproval: false, disabled: true })
    const run = await h.engine.runNow(rule.id, editor, preview.revision)
    expect(run.manualBy).toBe(ada)
    expect(run.outcome).toBe('succeeded')
    expect(run.receipts[0]).toMatchObject({ kind: 'create-record', status: 'done', createdPageId: 'new-1', durationMs: 0 })
    expect(h.engine.creatingRun('new-1')).toMatchObject({ ruleId: rule.id, runId: run.id })
    expect(h.engine.creatingRun('missing')).toBeUndefined()
  })

  it('refuses a stale confirmation and a foreign editor', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    await h.engine.update(rule.id, { name: 'Edited' }, editor)
    await expect(h.engine.runNow(rule.id, editor, 1)).rejects.toBeInstanceOf(AutomationRevisionConflict)
    await expect(h.engine.runNow(rule.id, { principal: 'bob' }, 2)).rejects.toMatchObject({ name: expect.stringContaining('Forbidden') as string })
  })

  it('runs schedule rules without a record and record rules about a given record', async () => {
    const h = await bootEngine()
    const scheduled = await createRule(h, {
      trigger: { kind: 'schedule', everyMinutes: 60 }, actions: [{ kind: 'create-record', title: 'T', recordKind: 'content' }],
    })
    expect((await h.engine.runNow(scheduled.id, editor, 1)).outcome).toBe('succeeded')
    const recordRule = await createRule(h, { name: 'Other' })
    const run = await h.engine.runNow(recordRule.id, editor, 1, 'r1')
    expect(run.pageId).toBe('r1')
    expect(h.space.executed.at(-1)?.operation).toMatchObject({ kind: 'set-property', pageId: 'r1' })
  })

  it('reports a run that did not start', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    await expect(h.engine.runNow(rule.id, editor, 1, 'missing-page')).rejects.toBeInstanceOf(AutomationInvalid)
  })

  it('waits for approval of an external action and runs it after approval of a disabled rule', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', { run: () => Promise.resolve('sent') })
    const rule = await createRule(h, { enabled: false, trigger: { kind: 'schedule', everyMinutes: 60 }, actions: [http] })
    expect(h.engine.previewRunNow(rule.id).needsApproval).toBe(true)
    const run = await h.engine.runNow(rule.id, editor, 1)
    expect(run.outcome).toBe('pending-approval')
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('succeeded') })
    await h.engine.close()
  })

  it('records the session an agent action reached', async () => {
    const h = await bootEngine()
    const rule = await createRule(h, {
      actions: [{ kind: 'ask-resident', resident: ResidentId('atlas'), instruction: 'Go', autonomyCap: 1, budgetCap: 5 }],
    })
    const run = await h.engine.runNow(rule.id, editor, 1, 'r1')
    expect(run.receipts[0]).toMatchObject({ status: 'delivered', sessionId: 'session' })
  })
})

describe('templates', () => {
  it('builds a recurring task and an owner-agent rule', async () => {
    const h = await bootEngine()
    const recurring = recurringTaskRule({
      project: SCOPE, authorizer: ada, name: 'Weekly review', title: 'Review', parentId: 'r1',
      timing: { weekly: { days: [1], minute: 540 }, utcOffsetMinutes: 0 }, enabled: true,
    })
    expect(recurring.overlap).toBe('skip')
    expect(isRecurringTask(recurring)).toBe(true)
    const stored = await h.engine.create(recurring, editor)
    expect(isRecurringTask(stored)).toBe(true)
    const plain = recurringTaskRule({ project: SCOPE, authorizer: ada, name: 'n', title: 't', timing: { everyMinutes: 5 } })
    expect(plain.actions[0]).toEqual({ kind: 'create-record', title: 't', recordKind: 'task' })
    const owner = ownerAgentRule({
      project: SCOPE, authorizer: ada, name: 'Digest', owner: ResidentId('atlas'), instruction: 'Summarize', autonomyCap: 2, budgetCap: 3,
      timing: { cron: '0 9 * * 1', utcOffsetMinutes: 0 }, overlap: 'queue', enabled: false,
    })
    expect(owner.actions[0]).toMatchObject({ kind: 'ask-resident', autonomyCap: 2 })
    expect(owner).toMatchObject({ overlap: 'queue', enabled: false })
    expect(ownerAgentRule({
      project: SCOPE, authorizer: ada, name: 'x', owner: ResidentId('a'), instruction: 'i', autonomyCap: 0, budgetCap: 1, timing: { everyMinutes: 5 },
    }).overlap).toBeUndefined()
    expect(isRecurringTask({ trigger: { kind: 'record.created' }, actions: recurring.actions })).toBe(false)
    expect(START.getTime()).toBeGreaterThan(0)
  })
})
