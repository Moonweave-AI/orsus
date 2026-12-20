/** Schedules and automations kept in a live `ctx.automations` engine: updates, toggles, deletion, refusals, and sample runs. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { setup, type Host } from './harness.ts'

afterEach(() => { vi.useRealTimers() })

interface Rule {
  id: string
  scopePage: string
  authorizer: string
  name: string
  trigger: Record<string, unknown>
  conditions: Record<string, unknown>
  actions: readonly Record<string, unknown>[]
  enabled: boolean
  revision: number
  overlap?: string
  createdAt: number
  updatedAt: number
}

/** An in-memory engine that records the patches it receives and fails on demand. */
function fakeEngine(host: Host) {
  const rules = new Map<string, Rule>()
  const updates: Record<string, unknown>[] = []
  const control: { failWith?: Error | undefined } = {}
  const fail = (): void => { if (control.failWith !== undefined) throw control.failWith }
  const engine = {
    create: (input: Omit<Rule, 'id' | 'revision' | 'createdAt' | 'updatedAt' | 'conditions'> & { conditions?: Record<string, unknown> }) => {
      fail()
      const rule: Rule = {
        ...input, id: `rule-${rules.size + 1}`, conditions: input.conditions ?? { kind: 'all', of: [] }, revision: 1, createdAt: 1, updatedAt: 1,
      }
      rules.set(rule.id, rule)
      return Promise.resolve(rule)
    },
    update: (id: string, patch: Partial<Rule>) => {
      fail()
      updates.push(patch)
      const next = { ...rules.get(id)!, ...patch, revision: rules.get(id)!.revision + 1 }
      rules.set(id, next)
      return Promise.resolve(next)
    },
    remove: (id: string) => { fail(); rules.delete(id); return Promise.resolve() },
    get: (id: string) => rules.get(id),
    list: () => [...rules.values()],
    runs: () => [],
    previewRunNow: () => ({ revision: 1, wouldRun: [], needsApproval: false, disabled: false }),
    runNow: () => Promise.resolve({}),
    test: () => ({ matched: true, conditionsPassed: true, wouldRun: [], needsApproval: false }),
    onRun: () => () => {},
  }
  host.ctx.provide('automations' as never, engine as never)
  return { rules, updates, control, engine }
}

const actorOf = (host: Host) => host.human(host.owner)

describe('engine-backed schedules', () => {
  it('creates with a requested id, updates cadence and fields, toggles, and deletes, with undo for create and toggle', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      const { updates, rules } = fakeEngine(h)
      const created = await h.domain.act('createSchedule', { id: 'requested', title: 'Digest', every: 'Daily 09:30', owner: 'scout', conditions: { kind: 'all', of: [] } }, actor)
      expect(created.ok).toBe(true)
      const id = [...rules.keys()][0]!

      expect((await h.domain.act('updateSchedule', { id, patch: { instruction: null, notify: null } }, actor)).ok).toBe(true)
      expect((await h.domain.act('updateSchedule', { id, patch: { title: 'Evening digest', every: 'Every 2h', project: 'proj' } }, actor)).ok).toBe(true)
      expect(updates.at(-1)).toMatchObject({ name: 'Evening digest', trigger: { kind: 'schedule', everyMinutes: 120 } })
      expect((await h.domain.act('updateSchedule', { id, patch: { instruction: 'Summarize', notify: false, project: null } }, actor)).ok).toBe(true)
      expect(updates.at(-1)).toHaveProperty('actions')
      expect((await h.domain.act('updateSchedule', { id, patch: { owner: 'maker', overlap: 'allow', conditions: { kind: 'all', of: [] } } }, actor)).ok).toBe(true)
      expect(updates.at(-1)).toMatchObject({ overlap: 'allow', conditions: { kind: 'all', of: [] } })
      expect((await h.domain.act('updateSchedule', { id, patch: { triggerSpec: { kind: 'schedule', everyMinutes: 5 }, actions: [{ kind: 'notify', to: [h.owner], text: 'x' }] } }, actor)).ok).toBe(true)
      expect(updates.at(-1)).toMatchObject({ trigger: { kind: 'schedule', everyMinutes: 5 } })
      expect((await h.domain.act('updateSchedule', { id, patch: { overlap: null } }, actor)).ok).toBe(true)

      const paused = await h.domain.act('setSchedulePaused', { id, paused: true }, actor)
      expect(paused.ok).toBe(true)
      expect(rules.get(id)?.enabled).toBe(false)
      if (paused.ok) expect((await h.domain.undo(paused.id, actor)).ok).toBe(true)
      expect(rules.get(id)?.enabled).toBe(true)

      const deleted = await h.domain.act('deleteSchedule', { id }, actor)
      expect(deleted.ok).toBe(true)
      expect(rules.has(id)).toBe(false)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('undoes a creation by deleting the rule', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      const { rules } = fakeEngine(h)
      const created = await h.domain.act('createSchedule', { title: 'Digest', every: 'Daily' }, actor)
      expect(rules.size).toBe(1)
      if (created.ok) expect((await h.domain.undo(created.id, actor)).ok).toBe(true)
      expect(rules.size).toBe(0)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('refuses unknown rules, rules of the other kind, and rules of another Space', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      const { rules } = fakeEngine(h)
      await h.domain.act('createAutomation', { title: 'Hook', trigger: 'webhook:deploy' }, actor)
      const automationId = [...rules.keys()][0]!
      await h.domain.act('createSchedule', { title: 'Digest', every: 'Daily' }, actor)
      const scheduleId = [...rules.keys()][1]!
      rules.set('foreign', { ...rules.get(scheduleId)!, id: 'foreign', scopePage: 'another-space' })

      const refused = async (action: string, input: Record<string, unknown>) => (await h.domain.act(action, input, actor))
      expect(await refused('updateSchedule', { id: 'missing', patch: {} })).toMatchObject({ ok: false, reason: { key: 'schedule.not-found' } })
      expect(await refused('updateSchedule', { id: automationId, patch: {} })).toMatchObject({ ok: false, reason: { key: 'schedule.not-found' } })
      expect(await refused('updateAutomation', { id: scheduleId, patch: {} })).toMatchObject({ ok: false, reason: { key: 'automation.not-found' } })
      expect(await refused('setSchedulePaused', { id: 'foreign', paused: true })).toMatchObject({ ok: false, reason: { key: 'schedule.not-found' } })
      expect(await refused('deleteAutomation', { id: scheduleId })).toMatchObject({ ok: false, reason: { key: 'automation.not-found' } })
      expect(await refused('runNow', { kind: 'schedule', id: 'foreign' })).toMatchObject({ ok: false, reason: { key: 'schedule.not-found' } })
      expect(await refused('testAutomation', { id: 'foreign' })).toMatchObject({ ok: false, reason: { key: 'automation.not-found' } })
      expect(await refused('testAutomation', { id: 'missing' })).toMatchObject({ ok: false, reason: { key: 'automation.not-found' } })
      expect(h.domain.get('schedule', EntityId('foreign'), actor)).toBeUndefined()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('reports an engine failure as an invalid action for every operation', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      const { rules, control } = fakeEngine(h)
      await h.domain.act('createSchedule', { title: 'Digest', every: 'Daily' }, actor)
      const id = [...rules.keys()][0]!
      control.failWith = new Error('engine offline')
      const detail = { key: 'automation.invalid', params: { detail: 'engine offline' } }
      expect(await h.domain.act('createSchedule', { title: 'Again', every: 'Daily' }, actor)).toMatchObject({ ok: false, reason: detail })
      expect(await h.domain.act('updateSchedule', { id, patch: { title: 'New' } }, actor)).toMatchObject({ ok: false, reason: detail })
      expect(await h.domain.act('setSchedulePaused', { id, paused: true }, actor)).toMatchObject({ ok: false, reason: detail })
      expect(await h.domain.act('deleteSchedule', { id }, actor)).toMatchObject({ ok: false, reason: detail })
      control.failWith = undefined
      expect(rules.has(id)).toBe(true)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})

describe('engine-backed automations', () => {
  it('updates the trigger and toggles and deletes the rule', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      const { rules, updates } = fakeEngine(h)
      await h.domain.act('createAutomation', { title: 'Hook', trigger: 'webhook:deploy', on: false }, actor)
      const id = [...rules.keys()][0]!
      expect((await h.domain.act('updateAutomation', { id, patch: { trigger: 'record.created' } }, actor)).ok).toBe(true)
      expect(updates.at(-1)).toMatchObject({ trigger: { kind: 'record.created' } })
      expect((await h.domain.act('updateAutomation', { id, patch: { title: 'Renamed' } }, actor)).ok).toBe(true)
      expect(updates.at(-1)).not.toHaveProperty('trigger')
      const on = await h.domain.act('setAutomationOn', { id, on: true }, actor)
      expect(on.ok).toBe(true)
      if (on.ok) expect((await h.domain.undo(on.id, actor)).ok).toBe(true)
      expect(rules.get(id)?.enabled).toBe(false)
      expect((await h.domain.act('deleteAutomation', { id }, actor)).ok).toBe(true)
      expect(rules.size).toBe(0)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('samples a rule with the kind of its trigger, an explicit kind, or the webhook default', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      const { rules, engine } = fakeEngine(h)
      const test = vi.spyOn(engine, 'test')
      await h.domain.act('createAutomation', { title: 'Hook', trigger: 'record.created' }, actor)
      const id = [...rules.keys()][0]!
      expect((await h.domain.act('testAutomation', { id }, actor)).ok).toBe(true)
      expect(test).toHaveBeenLastCalledWith(id, expect.objectContaining({ kind: 'record.created' }))
      expect((await h.domain.act('testAutomation', { id, eventKind: 'mention' }, actor)).ok).toBe(true)
      expect(test).toHaveBeenLastCalledWith(id, expect.objectContaining({ kind: 'mention' }))
      rules.set(id, { ...rules.get(id)!, trigger: {} })
      expect((await h.domain.act('testAutomation', { id }, actor)).ok).toBe(true)
      expect(test).toHaveBeenLastCalledWith(id, expect.objectContaining({ kind: 'webhook' }))
      expect(h.domain.get('automation', EntityId(id), actor)).toBeDefined()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})

describe('rules of an engine that predate this host', () => {
  it('derives the cadence of an update from the stored trigger when only the trigger spec changes', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      const { rules, updates } = fakeEngine(h)
      rules.set('legacy', {
        id: 'legacy', scopePage: h.space.id, authorizer: h.owner, name: 'Legacy', trigger: { kind: 'schedule', everyMinutes: 10 },
        conditions: { kind: 'all', of: [] }, actions: [], enabled: true, revision: 1, createdAt: 1, updatedAt: 1,
      })
      expect((await h.domain.act('updateSchedule', { id: 'legacy', patch: { triggerSpec: { kind: 'schedule', everyMinutes: 20 } } }, actor)).ok).toBe(true)
      expect(updates.at(-1)).toMatchObject({ trigger: { kind: 'schedule', everyMinutes: 20 } })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})

describe('unmounted automation engine', () => {
  it('fails closed without writing local schedule or automation rows', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = actorOf(h)
      expect(await h.domain.act('createAutomation', { id: 'local-au', title: 'Local', trigger: 'webhook:x' }, actor))
        .toMatchObject({ ok: false, reason: { key: 'automation.engine-unavailable' } })
      expect(await h.domain.act('testAutomation', { id: 'local-au' }, actor))
        .toMatchObject({ ok: false, reason: { key: 'automation.engine-unavailable' } })
      expect(h.domain.query('automation', {}, actor)).toEqual({ items: [], nextCursor: null })
      expect(h.domain.get('automation', EntityId('local-au'), actor)).toBeUndefined()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})
