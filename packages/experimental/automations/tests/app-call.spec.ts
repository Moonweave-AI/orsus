import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CallRequest, ConnectionView, IntegrationEvent, IntegrationsService, OperationRule } from '@moonweaveai/orsus-experimental-integrations/types'
import { MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import { localDayOf } from '@moonweaveai/orsus-util-time'
import { AutomationId, AutomationRunId, renderAppCall, runAppCall, runCursor, type AppCallAction } from '../src/index.ts'
import { ada, bootEngine, contexts, createRule, event, START, SCOPE } from './harness.ts'

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const comment: AppCallAction = {
  kind: 'app-call', connection: 'c1', operation: 'issues.comment', input: { number: '{{event.number}}', body: 'Thanks {{ event.actor }}' },
}
const trigger = { kind: 'integration', connection: 'c1', trigger: 'issue.opened' } as const

function fakeApps(rule: OperationRule = 'ask') {
  const calls: CallRequest[] = []
  const watched: string[] = []
  const listeners = new Set<(event: IntegrationEvent) => Promise<void>>()
  const state = { rule, usable: true, requireApproval: false }
  const service: IntegrationsService = {
    connections: () => state.usable ? [{ id: 'c1', app: 'demo', account: 'orsus-bot' } as ConnectionView] : [],
    apps: () => [{ id: 'demo', name: 'Demo', operations: [{ id: 'issues.comment' }], events: { triggers: [{ id: 'issue.opened' }] } }],
    prepare: (request: { input: unknown }) => {
      const digest = JSON.stringify(request.input)
      return { rule: state.rule, operation: { requireApproval: state.requireApproval }, preview: `Comment ${digest}`, digest }
    },
    call: async (request: CallRequest) => {
      calls.push(request)
      return { data: null, url: 'https://git.example/1' }
    },
    watch: (id: string) => {
      watched.push(id)
      return () => { watched.splice(watched.indexOf(id), 1) }
    },
    onEvent: (listener: (event: IntegrationEvent) => Promise<void>) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  } as never
  const emit = async (extra: Partial<IntegrationEvent> = {}) => {
    const event = {
      id: 'e1', app: 'demo', connection: 'c1', spaceId: 'space-1', trigger: 'issue.opened', title: 'T', subject: 'web#7',
      at: START.getTime(), actor: 'bea', data: { number: 7 }, ...extra,
    } as IntegrationEvent
    for (const listener of listeners) await listener(event)
  }
  return { service, calls, watched, state, emit }
}

describe('rules over connected apps', () => {
  it('inserts event values once, as plain values', () => {
    const action = { kind: 'app-call', connection: 'c', operation: 'o', input: { n: '{{event.number}}', t: ['x {{event.text}}'] } } as const
    expect(renderAppCall(action, { number: 7, text: '{{event.number}}' }).input).toEqual({ n: 7, t: ['x {{event.number}}'] })
    expect(() => renderAppCall(action, { number: 7 })).toThrow(/no value 'text'/)
  })

  it('watches while enabled and calls with the standing approval a member gave', async () => {
    const h = await bootEngine()
    const apps = fakeApps()
    h.engine.attachApps(apps.service)
    const rule = await createRule(h, { scopePage: SCOPE, trigger, actions: [comment], conditions: { kind: 'event', field: 'number', op: 'greater', value: 3 } }, true)
    expect(apps.watched).toEqual(['c1'])
    await apps.emit()
    await apps.emit()
    await apps.emit({ id: 'e2', data: { number: 2 } })
    expect(apps.calls).toHaveLength(1)
    expect(apps.calls[0]).toMatchObject({
      automationId: rule.id, idempotencyKey: `${rule.id}:integration:c1:e1:0`, input: { number: 7, body: 'Thanks bea' },
      approval: { digest: '{"number":7,"body":"Thanks bea"}', by: ada },
    })
    await h.engine.update(rule.id, { enabled: false }, { principal: ada })
    expect(apps.watched).toEqual([])
  })

  it('rejects a direct executor call with standing approval or another input digest', async () => {
    const apps = fakeApps()
    apps.state.requireApproval = true
    const actor = { kind: 'human' as const, id: ada, spaceId: 'space-1' }
    const context = {
      approved: true, approver: ada, ruleId: AutomationId('rule'), runId: AutomationRunId('run'), signal: new AbortController().signal,
    }
    await expect(runAppCall(apps.service, actor, comment, context)).rejects.toThrow('Approve this exact operation once')
    await expect(runAppCall(apps.service, actor, comment, { ...context, freshAppDigest: 'other' })).rejects.toThrow('Approve this exact operation once')
    expect(apps.calls).toEqual([])
  })

  it('requires a new exact approval per event even for a rule with a standing grant', async () => {
    const h = await bootEngine()
    const apps = fakeApps()
    h.engine.arm()
    h.engine.attachApps(apps.service)
    await createRule(h, { trigger, actions: [comment] }, true)
    apps.state.requireApproval = true
    await apps.emit()
    expect(apps.calls).toEqual([])
    const item = [...h.inbox.items.values()][0]!
    expect(item.body).toContain("Run 'issues.comment' on connected app c1")
    expect(item.body).toContain('Thanks bea')
    h.inbox.settle(item.id, 'approved')
    await vi.waitFor(() => { expect(apps.calls).toHaveLength(1) })
    await apps.emit({ id: 'e2' })
    expect(h.inbox.items.size).toBe(2)
    expect(apps.calls).toHaveLength(1)
  })

  it.each(['changed', 'standing', 'allowance'] as const)('refuses a %s decision on recovery of a protected operation', async (reason) => {
    const h = await bootEngine()
    const apps = fakeApps()
    apps.state.requireApproval = true
    h.engine.attachApps(apps.service)
    await createRule(h, { trigger, actions: [comment] })
    await apps.emit()
    const item = [...h.inbox.items.values()][0]!
    h.inbox.settle(item.id, 'approved')
    const settled = h.inbox.items.get(item.id)!
    h.inbox.items.set(item.id, {
      ...settled,
      body: reason === 'changed' ? 'Old preview' : settled.body,
      decision: { ...settled.decision!, scope: reason === 'standing' ? 'always' : 'once', storedAllowance: reason === 'allowance' },
    })
    await h.engine.recover()
    expect(apps.calls).toEqual([])
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'denied' })
  })

  it('starts nothing for a change of the connected account itself and denies a lost connection', async () => {
    const h = await bootEngine()
    const apps = fakeApps('allow')
    h.engine.attachApps(apps.service)
    await createRule(h, { trigger, actions: [comment] })
    await apps.emit({ actor: 'Orsus-Bot' })
    expect(h.engine.runs()).toEqual([])
    apps.state.usable = false
    await apps.emit({ id: 'e3' })
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'denied' })
    expect(apps.calls).toEqual([])
  })

  it('asks in the Inbox with the exact content when no member approved, drops the approval on a change, and refuses a block', async () => {
    const h = await bootEngine()
    const apps = fakeApps()
    h.engine.arm()
    h.engine.attachApps(apps.service)
    const rule = await createRule(h, { trigger, actions: [comment] }, true)
    const changed = await h.engine.update(rule.id, { trigger: { ...trigger }, conditions: { kind: 'event', field: 'number', op: 'equals', value: 7 } }, { principal: ada })
    expect(changed.externalApproval).toBeUndefined()
    await apps.emit()
    expect(apps.calls).toEqual([])
    const item = [...h.inbox.items.values()][0]!
    expect(item.body).toBe('Comment {"number":7,"body":"Thanks bea"}')
    h.inbox.settle(item.id, 'approved')
    await vi.waitFor(() => { expect(h.engine.runs()[0]).toMatchObject({ outcome: 'succeeded' }) })
    expect(apps.calls).toHaveLength(1)
    const other = await bootEngine()
    const blocked = fakeApps('block')
    other.engine.attachApps(blocked.service)
    await createRule(other, { trigger, actions: [comment] }, true)
    await blocked.emit()
    expect(other.engine.runs()[0]).toMatchObject({ outcome: 'denied' })
  })

  it.each([false, true])('sends once after reattaching apps to an approved call with requireApproval=%s', async (requireApproval) => {
    const h = await bootEngine()
    const apps = fakeApps()
    apps.state.requireApproval = requireApproval
    const detach = h.engine.attachApps(apps.service)
    await createRule(h, { trigger, actions: [comment] })
    await apps.emit()
    detach()
    const item = [...h.inbox.items.values()][0]!
    h.inbox.settle(item.id, 'approved')
    await h.engine.recover()
    h.engine.arm()
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'pending-approval' })
    expect(h.reported).toEqual([])
    h.engine.attachApps(apps.service)
    await vi.waitFor(() => { expect(h.engine.runs()[0]).toMatchObject({ outcome: 'succeeded' }) })
    expect(apps.calls).toHaveLength(1)
    await h.engine.close()
  })

  it('ends an approved call as failed when the connected apps never return before the approval expires', async () => {
    const h = await bootEngine({ approvalExpiryHours: 1 })
    const apps = fakeApps()
    const detach = h.engine.attachApps(apps.service)
    await createRule(h, { trigger, actions: [comment] })
    await apps.emit()
    detach()
    h.inbox.settle([...h.inbox.items.values()][0]!.id, 'approved')
    await h.engine.recover()
    h.engine.arm()
    await h.clock.advance(3_660_000)
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.receipts[0]).toMatchObject({ status: 'failed' }) })
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toContain('integrations')
    expect(apps.calls).toEqual([])
    await h.engine.close()
  })

  it('says why it cannot run when connected apps are not mounted', async () => {
    const media = new MemoryStorageMedia()
    const h = await bootEngine({ media })
    const apps = fakeApps()
    const detach = h.engine.attachApps(apps.service)
    const rule = await createRule(h, { trigger, actions: [comment] })
    detach()
    expect(apps.watched).toEqual([])
    expect(h.engine.get(rule.id)?.unavailable).toMatch(/not available on this Host/)
    await expect(createRule(h, { trigger, actions: [comment] })).rejects.toThrow(/integrations/)
  })
})

describe('run queries', () => {
  it('advances on start and settlement of the same run and resumes from stored and legacy counters', async () => {
    const media = new MemoryStorageMedia()
    const first = await bootEngine({ media })
    const rule = await createRule(first)
    await first.runDomain.table('rule_stats').put(rule.id, { days: {} })
    await first.engine.close()
    await first.ruleDomain.close()
    await first.runDomain.close()

    for (const offset of [0, 2]) {
      const h = await bootEngine({ media })
      expect(h.engine.stats(rule.id).runRevision).toBe(offset)
      const seen: [number, string | undefined][] = []
      h.engine.onRun(({ ruleId }) => {
        const stats = h.engine.stats(ruleId)
        seen.push([stats.runRevision, stats.lastRun?.outcome])
      })
      await h.engine.ingest(event())
      expect(seen).toEqual([[offset + 1, 'running'], [offset + 2, 'succeeded']])
      expect(h.engine.stats(rule.id).runs30d).toBe(offset / 2 + 1)
      await h.engine.close()
      await h.ruleDomain.close()
      await h.runDomain.close()
    }
  })

  it('filters and pages runs, and keeps the last run and the 30-day count after pruning', async () => {
    const h = await bootEngine({ maxRunsRetained: 2, loopWindowSeconds: 1 })
    const rule = await createRule(h)
    for (const id of ['a', 'b', 'c', 'd']) {
      await h.clock.advance(1000)
      await h.engine.ingest({ id, kind: 'record.created', pageId: 'r1', actor: ada, at: START.getTime(), trust: 'internal', data: {} })
    }
    const [newest, older] = h.engine.runs()
    expect(h.engine.runs()).toHaveLength(2)
    expect(h.engine.runs({ limit: 1, cursor: runCursor(newest!) })).toEqual([older])
    expect(h.engine.runs({ since: newest!.startedAt })).toEqual([newest])
    expect(h.engine.runs({ until: newest!.startedAt, status: 'succeeded' })).toEqual([older])
    const dayKey = String(localDayOf(newest!.startedAt))
    expect(h.engine.stats(rule.id)).toEqual({
      runs30d: 4,
      runRevision: 8,
      days: { [dayKey]: 4 },
      lastRun: { id: newest!.id, at: newest!.startedAt, outcome: 'succeeded' },
    })
    await h.clock.advance(31 * 86_400_000)
    expect(h.engine.stats(rule.id).runs30d).toBe(0)
    expect(h.engine.stats(rule.id).days).toBeUndefined()
  })

  it('counts a run on the local calendar day on both sides of midnight', async () => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    try {
      const h = await bootEngine({ loopWindowSeconds: 1 })
      const rule = await createRule(h)
      const run = (id: string) => h.engine.ingest({
        id, kind: 'record.created', pageId: 'r1', actor: ada, at: START.getTime(), trust: 'internal', data: {},
      })
      // 23:59 and 00:01 in Shanghai, both on one UTC day.
      await h.clock.advance(Date.UTC(2026, 10, 13, 15, 59) - START.getTime())
      await run('before')
      await h.clock.advance(2 * 60_000)
      await run('after')
      const day = Date.UTC(2026, 10, 13) / 86_400_000
      expect(h.engine.stats(rule.id).days).toEqual({ [String(day)]: 1, [String(day + 1)]: 1 })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
