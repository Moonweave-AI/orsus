/** Host tests for the `run`, `schedule`, and `automation` kinds and actions in workspace-work. */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { EntityId, schemaKit } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ACCESS, Changes } from '../src/kernel.ts'
import { apply as workApply, Config as workConfig, inject as workInject, resolveSpaceWorkspaceDir } from '../src/index.ts'
import { AutomationCompensationError, registerAutomations, type AutomationsServicePort } from '../src/automations.ts'
import { workDomainSpec } from '../src/schema.ts'
import { automationsOf, ok, setup } from './harness.ts'

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

const idOf = (result: { readonly ok: boolean; readonly value?: unknown }): string =>
  result.ok && typeof result.value === 'string' ? result.value : ''

describe('runs, schedules, and automations', () => {
  it('saves tool-created schedules and rules off and forwards agent authorship for subsequent commands', async () => {
    const h = await setup()
    try {
      const actor = { ...h.human(h.owner), agentAuthored: true as const }
      const engine = automationsOf(h.ctx)
      const create = vi.spyOn(engine, 'create')
      const editor = { principal: actor.id, byAgent: true }
      const schedule = await h.domain.act('createSchedule', { title: 'Digest', every: 'Daily', paused: false }, actor)
      expect(schedule).toMatchObject({ ok: true, value: { paused: true } })
      expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }), editor)
      const actions = [{ kind: 'http', method: 'POST', url: 'https://example.invalid' }]
      const made = await h.domain.act('createAutomation', {
        title: 'Review', trigger: 'record.created', actions, on: true, approveExternal: true,
      }, actor)
      expect(made).toMatchObject({ ok: true, value: { on: false } })
      expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }), editor)
      const id = made.ok ? (made.value as { id: string }).id : ''
      const update = vi.spyOn(engine, 'update')
      const remove = vi.spyOn(engine, 'remove')
      const run = vi.spyOn(engine, 'runNow')
      update.mockRejectedValueOnce(new Error('Member activation required'))
      expect((await h.domain.act('setAutomationOn', { id, on: true, approveExternal: true }, actor)).ok).toBe(false)
      expect(update).toHaveBeenLastCalledWith(id, { enabled: true }, editor, 1)
      await h.domain.act('updateAutomation', { id, patch: { title: 'Edited' } }, actor)
      expect(update).toHaveBeenLastCalledWith(id, expect.objectContaining({ name: 'Edited' }), editor, 1)
      run.mockRejectedValueOnce(new Error('Rule disabled'))
      await h.domain.act('runNow', { kind: 'automation', id }, actor)
      expect(run).toHaveBeenCalledWith(id, editor, 2)
      await h.domain.act('deleteAutomation', { id }, actor)
      expect(remove).toHaveBeenCalledWith(id, editor, 2)
      expect((await h.domain.act('createWebhookSecret', {}, actor)).ok).toBe(false)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('writes a run on the calendar at its real local time and day, and ends it when the run stops', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    // 16:15 on 24 December in Los Angeles, when it is already the 25th in UTC.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-25T00:15:00Z') })
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const block = () => h.domain.query('block', {}, actor).items.find(row => row['run'] === 'run-late')
      expect((await h.domain.act('startRun', { id: 'run-late', agent: 'scout', title: 'Audit repo' }, actor)).ok).toBe(true)
      expect(block()).toMatchObject({ day: Date.parse('2026-12-24') / 86_400_000, from: 16.25, to: 17.25 })
      vi.setSystemTime(Date.parse('2026-12-25T02:45:00Z'))
      expect((await h.domain.act('stopRun', { id: 'run-late' }, actor)).ok).toBe(true)
      expect(block()).toMatchObject({ from: 16.25, to: 18.75, state: 'canceled' })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('starts and stops a run and updates its calendar block', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const started = await h.domain.act('startRun', { id: 'run-1', agent: 'scout', title: 'Audit repo' }, actor)
      expect(started.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-1'), actor)?.['status']).toBe('running')
      const blocks = h.domain.query('block', {}, actor).items
      expect(blocks.some(block => block['run'] === 'run-1' && block['state'] === 'running')).toBe(true)

      const stopped = await h.domain.act('stopRun', { id: 'run-1' }, actor)
      expect(stopped.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-1'), actor)?.['status']).toBe('stopped')
      expect(h.domain.query('block', {}, actor).items.some(block => block['run'] === 'run-1' && block['state'] === 'canceled')).toBe(true)
      if (stopped.ok) {
        expect((await h.domain.undo(stopped.id, actor)).ok).toBe(true)
        expect(h.domain.get('run', EntityId('run-1'), actor)?.['status']).toBe('running')
        expect(h.domain.query('block', {}, actor).items.some(block => block['run'] === 'run-1' && block['state'] === 'running')).toBe(true)
        expect((await h.domain.act('stopRun', { id: 'run-1' }, actor)).ok).toBe(true)
      }

      // Defaults: actor as agent, human-readable fallback title without task, and task/project/session inheritance.
      const bare = await h.domain.act('startRun', {}, actor)
      expect(bare.ok).toBe(true)
      if (bare.ok) expect(bare.value).toMatchObject({ agent: h.owner, title: 'Ada: run' })

      const proj = await h.domain.act('createProject', { name: 'Alpha' }, actor)
      expect(proj.ok).toBe(true)
      const projId = proj.ok ? (proj.value as string) : ''
      const task = await h.domain.act('createTask', { title: 'Ship build', project: projId }, actor)
      expect(task.ok).toBe(true)
      const taskId = task.ok ? (task.value as string) : ''
      const linked = await h.domain.act('startRun', { task: taskId, session: 'sess-1' }, actor)
      expect(linked.ok).toBe(true)
      if (linked.ok) {
        expect(linked.value).toMatchObject({ agent: h.owner, task: taskId, project: projId, session: 'sess-1', title: `${taskId}: Ship build` })
        const linkedId = (linked.value as { id: string }).id
        expect(h.domain.query('block', {}, actor).items.some(block => block['run'] === linkedId && block['task'] === taskId && block['project'] === projId && block['title'] === `${taskId}: Ship build`)).toBe(true)
      }

      // Exercise ACCESS.run.remove directly via Changes.removing on a fresh work domain.
      const mem = new Context()
      try {
        await mountMemoryStorageDomain(mem)
        const workDomain = await mem.storageDomain.open(workDomainSpec)
        const row = { id: 'run-tmp', spaceId: h.space.id, agent: h.owner, title: 'Tmp', status: 'running' as const, startedAt: 1, rev: 1 }
        await new Changes(workDomain).put('run', ACCESS.run, undefined, row).apply(null)
        await new Changes(workDomain).removing('run', ACCESS.run, row).apply(null)
        expect(ACCESS.run.get(workDomain, h.space.id, 'run-tmp')).toBeUndefined()
      } finally {
        await mem.fiber.dispose()
      }
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('creates, updates, pauses, runs manually, deletes, and undoes schedules and automations via ctx.automations', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const sc = await h.domain.act('createSchedule', { title: 'Morning brief', every: 'Daily 09:00', notify: true, project: 'proj-1', instruction: 'Summarize status' }, actor)
      expect(sc.ok).toBe(true)
      const scId = sc.ok ? (sc.value as { id: string }).id : ''
      expect((await h.domain.act('updateSchedule', { id: scId, patch: { title: 'Daily brief', overlap: 'skip', project: 'proj-2', instruction: 'Updated' } }, actor)).ok).toBe(true)
      expect((await h.domain.act('runNow', { kind: 'schedule', id: scId }, actor)).ok).toBe(true)
      const paused = await h.domain.act('setSchedulePaused', { id: scId, paused: true }, actor)
      expect(paused.ok).toBe(true)
      if (paused.ok) {
        expect(h.domain.get('schedule', EntityId(scId), actor)?.['paused']).toBe(true)
        expect((await h.domain.undo(paused.id, actor)).ok).toBe(true)
        expect(h.domain.get('schedule', EntityId(scId), actor)?.['paused']).toBe(false)
      }
      expect((await h.domain.act('runNow', { kind: 'schedule', id: scId }, actor)).ok).toBe(true)
      const scHistory = h.domain.get('schedule', EntityId(scId), actor)?.['history'] as { durationMs?: number }[]
      expect(scHistory).toHaveLength(2)
      expect(scHistory[0]?.durationMs).toBe(0)
      expect((await h.domain.act('deleteSchedule', { id: scId }, actor)).ok).toBe(true)
      expect(h.domain.get('schedule', EntityId(scId), actor)).toBeUndefined()

      const au = await h.domain.act('createAutomation', { title: 'Triage alerts', trigger: 'On alert' }, actor)
      expect(au.ok).toBe(true)
      const auId = au.ok ? (au.value as { id: string }).id : ''
      expect((await h.domain.act('updateAutomation', { id: auId, patch: { trigger: 'On critical alert' } }, actor)).ok).toBe(true)
      expect((await h.domain.act('runNow', { kind: 'automation', id: auId }, actor)).ok).toBe(true)
      const disabled = await h.domain.act('setAutomationOn', { id: auId, on: false }, actor)
      expect(disabled.ok).toBe(true)
      if (disabled.ok) {
        expect(h.domain.get('automation', EntityId(auId), actor)?.['on']).toBe(false)
        expect((await h.domain.undo(disabled.id, actor)).ok).toBe(true)
        expect(h.domain.get('automation', EntityId(auId), actor)?.['on']).toBe(true)
      }
      expect((await h.domain.act('runNow', { kind: 'automation', id: auId }, actor)).ok).toBe(true)
      const auHistory = h.domain.get('automation', EntityId(auId), actor)?.['history'] as { durationMs?: number }[]
      expect(auHistory).toHaveLength(2)
      expect((await h.domain.act('deleteAutomation', { id: auId }, actor)).ok).toBe(true)
      expect(h.domain.get('automation', EntityId(auId), actor)).toBeUndefined()

      expect(h.domain.query('run', {}, actor).items).toHaveLength(0)
      expect((await h.domain.act('createSchedule', { title: 'Auto SC', every: 'Mondays', agent: 'scout', note: 'n' }, actor)).ok).toBe(true)
      expect((await h.domain.act('createAutomation', { title: 'Auto AU', trigger: 'Event', agent: 'scout', note: 'n' }, actor)).ok).toBe(true)
      expect(h.domain.query('schedule', {}, actor).items).toHaveLength(1)
      expect(h.domain.query('automation', {}, actor).items).toHaveLength(1)
      const autoRun = await h.domain.act('startRun', { agent: 'scout', title: 'Auto run', day: 20000, start: 600, dur: 45 }, actor)
      expect(autoRun.ok).toBe(true)
      expect(h.domain.query('run', {}, actor).items).toHaveLength(1)
      if (autoRun.ok) expect((await h.domain.act('stopRun', { id: (autoRun.value as { id: string }).id }, actor)).ok).toBe(true)

      // Standalone Calendar block accepts null task/run/repeat cleanly.
      const standaloneBlock = await h.domain.act('createBlock', {
        title: 'Deep work', day: 20000, from: 9, to: 11, task: null, run: null, repeat: null,
      }, actor)
      expect(standaloneBlock.ok).toBe(true)
      if (standaloneBlock.ok) {
        const stored = h.domain.get('block', EntityId(standaloneBlock.value as string), actor)
        expect(stored).toMatchObject({ title: 'Deep work', from: 9, to: 11 })
        expect(stored).not.toHaveProperty('task')
        expect(stored).not.toHaveProperty('repeat')
      }
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('publishes newer revisions through a full history page, an edit and a deletion', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const engine = automationsOf(h.ctx)
      let runRevision = 0
      engine.stats = () => ({ runRevision, runs30d: Math.floor(runRevision / 2) })
      ok(await h.domain.act('createSchedule', { title: 'Timer', every: 'Daily 09:00' }, actor))
      const listed = () => h.domain.query('schedule', {}, actor).items[0]!
      const id = listed().id
      const latest = () => h.changes.flatMap(change => change.patches).filter(patch => patch.id === id).at(-1)!
      let previous = listed().rev
      expect(previous).toBeGreaterThan(1020)
      for (let i = 1; i <= 22; i++) {
        runRevision += 2
        await engine.runNow(id, { principal: h.owner }, engine.previewRunNow(id).revision)
        const entity = h.domain.get('schedule', id, actor)!
        expect(entity.rev).toBe(previous + 2)
        expect(entity['history']).toHaveLength(Math.min(20, i))
        expect(listed().rev).toBe(entity.rev)
        expect(latest()).toMatchObject({ rev: entity.rev, op: 'put' })
        previous = entity.rev
      }
      const edited = ok(await h.domain.act('updateSchedule', { id, patch: { title: 'Changed' } }, actor))
      const current = listed().rev
      expect(current).toBeGreaterThan(previous)
      expect(edited.value).toMatchObject({ rev: current })
      expect(latest().rev).toBe(current)
      ok(await h.domain.act('deleteSchedule', { id }, actor))
      expect(latest().op).toBe('drop')
      expect(latest().rev).toBeGreaterThan(current)
      expect(h.domain.get('schedule', id, actor)).toBeUndefined()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('fails closed on every schedule and automation action when ctx.automations is unmounted', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = h.human(h.owner)
      expect(h.domain.query('schedule', {}, actor)).toEqual({ items: [], nextCursor: null })
      expect(h.domain.query('automation', {}, actor)).toEqual({ items: [], nextCursor: null })
      expect(h.domain.get('schedule', EntityId('sc-1'), actor)).toBeUndefined()
      expect(h.domain.get('automation', EntityId('au-1'), actor)).toBeUndefined()
      const calls: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
        ['createSchedule', { title: 'Morning', every: 'Daily 09:00' }],
        ['updateSchedule', { id: 'sc-1', patch: { title: 'Renamed' } }],
        ['setSchedulePaused', { id: 'sc-1', paused: true }],
        ['deleteSchedule', { id: 'sc-1' }],
        ['createAutomation', { title: 'Alert', trigger: 'webhook:alert' }],
        ['updateAutomation', { id: 'au-1', patch: { title: 'Renamed' } }],
        ['setAutomationOn', { id: 'au-1', on: false }],
        ['deleteAutomation', { id: 'au-1' }],
        ['runNow', { kind: 'schedule', id: 'sc-1' }],
        ['testAutomation', { id: 'au-1' }],
      ]
      for (const [action, input] of calls) {
        expect(await h.domain.act(action, input, actor))
          .toMatchObject({ ok: false, reason: { key: 'automation.engine-unavailable' } })
      }
      expect(ACCESS.schedule.rows(h.workDomain)).toEqual([])
      expect(ACCESS.automation.rows(h.workDomain)).toEqual([])
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('bridges schedules and automations to live ctx.automations with onRun SSE announcements and testAutomation', async () => {
    const h = await setup({ automations: false })
    try {
      const actor = h.human(h.owner)
      const rules = new Map<string, {
        id: string
        scopePage: string
        authorizer: string
        name: string
        trigger: Record<string, unknown>
        conditions: Record<string, unknown>
        actions: Record<string, unknown>[]
        enabled: boolean
        revision: number
        overlap?: string
        createdAt: number
        updatedAt: number
      }>()
      const runsList: Array<{
        id: string
        ruleId: string
        ruleRevision: number
        eventId: string
        eventKind: string
        startedAt: number
        finishedAt?: number
        outcome: string
        manualBy?: string
        receipts: Array<{ index: number; kind: string; status: string; detail?: string }>
      }> = []
      const runListeners = new Set<(change: { runId: string; ruleId: string }) => void>()
      const createEditors: Array<{ principal: string; approveExternal?: boolean }> = []
      const drafts = new Set<Parameters<NonNullable<AutomationsServicePort['onDraftChange']>>[0]>()
      const fakeAutomations = {
        onDraftChange(listener: Parameters<NonNullable<AutomationsServicePort['onDraftChange']>>[0]) {
          drafts.add(listener)
          return () => { drafts.delete(listener) }
        },
        async create(
          input: {
            scopePage: string
            authorizer: string
            name: string
            trigger: Record<string, unknown>
            conditions?: Record<string, unknown>
            actions: readonly Record<string, unknown>[]
            enabled?: boolean
            overlap?: string
          },
          editor: { principal: string; approveExternal?: boolean },
        ) {
          createEditors.push(editor)
          const hasExternal = input.actions.some(a => a['kind'] === 'http' || a['kind'] === 'mcp-call' || a['kind'] === 'a2a-call')
          if (editor.approveExternal === true && !hasExternal) {
            throw new Error('approveExternal needs an external action')
          }
          const rule = {
            id: `rule-${rules.size + 1}`,
            scopePage: input.scopePage,
            authorizer: input.authorizer,
            name: input.name,
            trigger: input.trigger,
            conditions: input.conditions ?? { kind: 'all', of: [] },
            actions: [...input.actions],
            enabled: input.enabled ?? false,
            revision: 1,
            ...(input.overlap === undefined ? {} : { overlap: input.overlap }),
            createdAt: 100,
            updatedAt: 100,
          }
          rules.set(rule.id, rule)
          return rule
        },
        async update(
          id: string,
          patch: {
            name?: string
            trigger?: Record<string, unknown>
            enabled?: boolean
            actions?: readonly Record<string, unknown>[]
          },
        ) {
          const rule = rules.get(id)!
          const next = {
            ...rule,
            ...(patch.name === undefined ? {} : { name: patch.name }),
            ...(patch.trigger === undefined ? {} : { trigger: patch.trigger }),
            ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
            ...(patch.actions === undefined ? {} : { actions: [...patch.actions] }),
            revision: rule.revision + 1,
            updatedAt: 200,
          }
          rules.set(id, next)
          return next
        },
        async remove(id: string) { rules.delete(id) },
        get: (id: string) => rules.get(id),
        list: (scopePage?: string) => [...rules.values()].filter(r => scopePage === undefined || r.scopePage === scopePage),
        previewRunNow: (id: string) => ({ revision: rules.get(id)!.revision, wouldRun: ['http'], needsApproval: false, disabled: false }),
        async runNow(id: string, editor: { principal: string }) {
          const rule = rules.get(id)!
          const run = {
            id: `run-${runsList.length + 1}`,
            ruleId: id,
            ruleRevision: rule.revision,
            eventId: 'evt-1',
            eventKind: String(rule.trigger['kind']),
            startedAt: 500,
            finishedAt: 542,
            outcome: 'succeeded',
            manualBy: editor.principal,
            receipts: [{ index: 0, kind: 'http', status: 'done', detail: 'HTTP 200 ok' }],
          }
          runsList.unshift(run)
          for (const listener of runListeners) listener({ runId: run.id, ruleId: id })
          return run
        },
        test: () => ({ matched: true, conditionsPassed: true, wouldRun: ['http'], needsApproval: false }),
        runs: (q?: { ruleId?: string }) => runsList.filter(r => q?.ruleId === undefined || r.ruleId === q.ruleId),
        onRun: (listener: (change: { runId: string; ruleId: string }) => void) => {
          runListeners.add(listener)
          return () => { runListeners.delete(listener) }
        },
      }
      h.ctx.provide('automations' as never, fakeAutomations as never)
      const created = await h.domain.act('createAutomation', {
        title: 'QQ Relay',
        trigger: 'chat.message:qq',
        triggerSpec: { kind: 'chat.message', channel: 'qq' },
        actions: [{ kind: 'http', method: 'POST', url: 'https://bot.example/send', body: '{"msg":"hi"}' }],
      }, actor)
      expect(created.ok).toBe(true)
      const listed = h.domain.query('automation', {}, actor).items
      expect(listed).toHaveLength(1)
      const ruleId = listed[0]!.id
      for (const listener of drafts) listener({ spaceId: actor.spaceId, id: ruleId, revision: 1, schedule: false, removed: false })
      expect(h.changes.at(-1)).toMatchObject({ spaceId: actor.spaceId, patches: [{ kind: 'automation', id: ruleId, op: 'put' }] })
      for (const listener of drafts) listener({ spaceId: actor.spaceId, id: 'draft', revision: 2, schedule: true, removed: true })
      expect(h.changes.at(-1)).toMatchObject({ spaceId: actor.spaceId, patches: [{ kind: 'schedule', id: 'draft', op: 'drop' }] })
      // An outside action is approved only when a member says so; an agent never approves its own rule.
      const outside = { trigger: 'webhook:x', actions: [{ kind: 'http', method: 'POST', url: 'https://bot.example/send' }] }
      await h.domain.act('createAutomation', { title: 'Member yes', ...outside, approveExternal: true }, actor)
      await h.domain.act('createAutomation', { title: 'Agent yes', ...outside, approveExternal: true }, h.agent('full'))
      expect(createEditors.map(editor => editor.approveExternal)).toEqual([undefined, true, undefined])
      for (const [key, rule] of rules) if (rule.name !== 'QQ Relay') rules.delete(key)
      const ran = await h.domain.act('runNow', { kind: 'automation', id: ruleId }, actor)
      expect(ran.ok).toBe(true)
      const fetched = h.domain.get('automation', ruleId, actor)
      expect(fetched?.['history']).toEqual([
        expect.objectContaining({
          id: 'run-1',
          status: 'ok',
          receipts: [expect.objectContaining({ kind: 'http', status: 'done', detail: 'HTTP 200 ok' })],
        }),
      ])
      for (const listener of runListeners) listener({ runId: 'run-1', ruleId })
      expect(h.domain.get('automation', ruleId, actor)!.rev).toBeGreaterThan(fetched!.rev)
      const tested = await h.domain.act('testAutomation', { id: ruleId, eventKind: 'chat.message', data: { channel: 'qq', text: 'hello' } }, actor)
      expect(tested).toMatchObject({ ok: true, value: { matched: true, conditionsPassed: true } })

      // Strict scheduleTriggerSchema shapes (no `mode` field) & notify recipient normalization.
      const schedDaily = await h.domain.act('createSchedule', {
        title: 'Daily Digest',
        every: 'Daily 09:30',
        actions: [{ kind: 'notify', to: [], text: 'Digest ready' }],
      }, actor)
      expect(schedDaily.ok).toBe(true)
      const dailyRule = [...rules.values()].find(r => r.name === 'Daily Digest')!
      expect(dailyRule.trigger).toEqual({
        kind: 'schedule',
        weekly: { days: [0, 1, 2, 3, 4, 5, 6], minute: 570 },
      })
      expect(dailyRule.actions).toEqual([{ kind: 'notify', to: [actor.id], text: 'Digest ready' }])

      const schedInterval = await h.domain.act('createSchedule', { title: 'Heartbeat', every: 'Every 30m' }, actor)
      expect(schedInterval.ok).toBe(true)
      const intervalRule = [...rules.values()].find(r => r.name === 'Heartbeat')!
      expect(intervalRule.trigger).toEqual({ kind: 'schedule', everyMinutes: 30 })

      const schedCron = await h.domain.act('createSchedule', { title: 'Weekday Cron', every: '15 8 * * 1-5' }, actor)
      expect(schedCron.ok).toBe(true)
      const cronRule = [...rules.values()].find(r => r.name === 'Weekday Cron')!
      expect(cronRule.trigger).toEqual({ kind: 'schedule', cron: '15 8 * * 1-5' })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('launches a real bound agent session on startRun, dispatches the task prompt, supports updateRun, and lets agents operate tasks/blocks', async () => {
    const h = await setup()
    try {
      const createdSessions: { sessionId: string; cwd?: string }[] = []
      const boundPairs: [string, string][] = []
      const dispatchedMessages: { sessionId: string; text: string; source: Record<string, unknown> }[] = []

      const liveAgents = new Map<
        string,
        { id: string; followup: (msg: { content: readonly { text: string }[]; source: Record<string, unknown> }) => void }
      >()
      h.ctx.provide('workspaceRegistry' as never, { list: () => [{ cwd: '/tmp/orsus-test-space' }] } as never)
      h.ctx.provide('residentBindings' as never, {
        boundResidentId: (sid: string) => boundPairs.find(([s]) => s === sid)?.[1],
        registerSessionBinding: (sid: string, rid: string) => {
          boundPairs.push([sid, rid])
          return () => {}
        },
      } as never)
      h.ctx.provide('agents' as never, {
        get: (sid: string) => liveAgents.get(sid),
        create: async (opts: { sessionId: string; meta?: { cwd?: string } }) => {
          createdSessions.push({ sessionId: opts.sessionId, ...(opts.meta?.cwd === undefined ? {} : { cwd: opts.meta.cwd }) })
          const agentObj = {
            id: opts.sessionId,
            followup: (msg: { content: readonly { text: string }[]; source: Record<string, unknown> }) => {
              dispatchedMessages.push({ sessionId: opts.sessionId, text: msg.content[0]?.text ?? '', source: msg.source })
            },
          }
          liveAgents.set(opts.sessionId, agentObj)
          return { agent: agentObj }
        },
      } as never)

      const agentActor = h.agent('full')
      const proj = await h.domain.act('createProject', { name: 'AgentOps', description: 'Autonomous shipping' }, agentActor)
      expect(proj.ok).toBe(true)
      const projectId = proj.ok ? (proj.value as string) : ''
      expect((await h.domain.act('updateProject', { id: projectId, patch: { lead: 'full' } }, agentActor)).ok).toBe(true)
      expect((await h.domain.act('createMilestone', { project: projectId, title: 'M1', at: 20010 }, agentActor)).ok).toBe(true)

      const task = await h.domain.act('createTask', { title: 'Automate release', project: projectId, assignee: 'full', desc: 'Ship v7 cleanly' }, agentActor)
      expect(task.ok).toBe(true)
      const taskId = task.ok ? (task.value as string) : ''
      expect((await h.domain.act('addSubtask', { id: taskId, title: 'Run smoke tests' }, agentActor)).ok).toBe(true)
      expect((await h.domain.act('toggleSubtask', { id: taskId, index: 0, done: true }, agentActor)).ok).toBe(true)

      const started = await h.domain.act('startRun', { id: 'run-live-1', task: taskId, agent: 'full' }, agentActor)
      expect(started.ok).toBe(true)
      const launchedSession = started.ok ? (started.value as { session?: string }).session : undefined
      expect(typeof launchedSession).toBe('string')
      expect(createdSessions).toEqual([{ sessionId: launchedSession!, cwd: '/tmp/orsus-test-space' }])
      expect(boundPairs).toContainEqual([launchedSession!, 'full'])
      expect(h.domain.get('run', EntityId('run-live-1'), agentActor)?.['session']).toBe(launchedSession)
      expect(h.domain.get('task', EntityId(taskId), agentActor)?.['sessionId']).toBe(launchedSession)
      expect(h.domain.query('block', {}, agentActor).items.some(b => b['run'] === 'run-live-1' && b['session'] === launchedSession)).toBe(true)

      // Allow microtask prompt dispatch to flush
      await Promise.resolve()
      expect(dispatchedMessages).toHaveLength(1)
      expect(dispatchedMessages[0]!.sessionId).toBe(launchedSession)
      expect(dispatchedMessages[0]!.text).toContain('Automate release')
      expect(dispatchedMessages[0]!.text).toContain('Ship v7 cleanly')
      expect(dispatchedMessages[0]!.text).toContain('Run smoke tests')
      expect(dispatchedMessages[0]!.text).toContain('run-live-1')

      // updateRun persists a rebound session on run, block, and task
      const updated = await h.domain.act('updateRun', { id: 'run-live-1', session: 'ses-rebound-99' }, agentActor)
      expect(updated.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-live-1'), agentActor)?.['session']).toBe('ses-rebound-99')
      expect(h.domain.get('task', EntityId(taskId), agentActor)?.['sessionId']).toBe('ses-rebound-99')
      expect(h.domain.query('block', {}, agentActor).items.some(b => b['run'] === 'run-live-1' && b['session'] === 'ses-rebound-99')).toBe(true)

      // Agent operating calendar blocks (createBlock with session, moveBlock, updateBlock, deleteBlock)
      const blk = await h.domain.act('createBlock', {
        title: 'Scheduled agent sweep', day: 20005, from: 10, to: 11, who: 'full', kind: 'run', state: 'planned', session: 'ses-blk-1',
      }, agentActor)
      expect(blk.ok).toBe(true)
      const blkId = blk.ok ? (blk.value as string) : ''
      expect(h.domain.get('block', EntityId(blkId), agentActor)?.['session']).toBe('ses-blk-1')
      expect((await h.domain.act('moveBlock', { id: blkId, day: 20006, from: 14 }, agentActor)).ok).toBe(true)
      expect(h.domain.get('block', EntityId(blkId), agentActor)).toMatchObject({ day: 20006, from: 14, to: 15 })
      expect((await h.domain.act('deleteBlock', { id: blkId }, agentActor)).ok).toBe(true)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('resolveSpaceWorkspaceDir reads WorkspaceRecord.path and prefers space mountWorkspaceId', async () => {
    const h = await setup()
    try {
      const wsDefault = { id: 'ws-default', path: '/srv/default-repo' }
      const wsMounted = { id: 'ws-mounted', path: '/srv/mounted-repo' }
      const byId = new Map([
        [wsDefault.id, wsDefault],
        [wsMounted.id, wsMounted],
      ])
      h.ctx.provide('workspaceRegistry' as never, {
        get: (id: string) => byId.get(id),
        list: () => [wsDefault, wsMounted],
      } as never)

      // Without a space mount, uses the first workspace's `.path`.
      expect(resolveSpaceWorkspaceDir(h.ctx, h.space.id)).toBe('/srv/default-repo')

      // With space mountWorkspaceId set, resolves the mounted workspace's `.path`.
      await h.registry.setMount(h.space.id, 'ws-mounted')
      expect(resolveSpaceWorkspaceDir(h.ctx, h.space.id)).toBe('/srv/mounted-repo')
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('finds the mounted Workspace by id in the list, and falls back to the first Workspace with a path when the mount has none', async () => {
    const h = await setup()
    try {
      const listed = { workspaceId: 'ws-listed', path: '/srv/listed-repo' }
      const pathless = { id: 'ws-pathless' }
      h.ctx.provide('workspaceRegistry' as never, { list: () => [listed, pathless] } as never)
      await h.registry.setMount(h.space.id, 'ws-listed')
      expect(resolveSpaceWorkspaceDir(h.ctx, h.space.id)).toBe('/srv/listed-repo')
      // A mount the registry does not know resolves like an unmounted Space.
      await h.registry.setMount(h.space.id, 'ws-unknown')
      expect(resolveSpaceWorkspaceDir(h.ctx, h.space.id)).toBe('/srv/listed-repo')
      // A mounted Workspace without a path resolves like an unmounted Space.
      await h.registry.setMount(h.space.id, 'ws-pathless')
      expect(resolveSpaceWorkspaceDir(h.ctx, h.space.id)).toBe('/srv/listed-repo')
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('makes a Space directory under the configured data home when no Workspace holds the Space', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orsus-work-home-'))
    const ctx = new Context()
    try {
      vi.stubEnv('HOME', join(home, 'user'))
      vi.stubEnv('ORSUS_HOME', ` ${join(home, 'data')} `)
      vi.stubEnv('DSH_HOME', join(home, 'older'))
      expect(resolveSpaceWorkspaceDir(ctx, 'space-1')).toBe(join(home, 'data', 'workspaces', 'space-1'))
      vi.stubEnv('ORSUS_HOME', '  ')
      expect(resolveSpaceWorkspaceDir(ctx, 'space-1')).toBe(join(home, 'older', 'workspaces', 'space-1'))
      vi.stubEnv('DSH_HOME', '')
      const fallback = resolveSpaceWorkspaceDir(ctx, 'space-1')
      expect(fallback).toBe(join(home, 'user', '.orsus', 'workspaces', 'space-1'))
      expect((await stat(fallback)).isDirectory()).toBe(true)
    } finally {
      vi.unstubAllEnvs()
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('names the mount as the Workspace of a new Session when the mounted record carries no id', async () => {
    const h = await setup()
    try {
      h.ctx.provide('workspaceRegistry' as never, { get: () => ({ path: '/srv/anonymous' }), list: () => [] } as never)
      const create = vi.fn(() => Promise.resolve({ sessionId: 'ses-anonymous' }))
      h.ctx.provide('sessionController' as never, { create } as never)
      h.ctx.provide('agents' as never, { get: () => undefined } as never)
      await h.registry.setMount(h.space.id, 'ws-anonymous')
      const started = await h.domain.act('startRun', { id: 'run-anonymous', agent: 'full', title: 'Anonymous mount' }, h.human(h.owner))
      expect(started.ok).toBe(true)
      expect(create).toHaveBeenCalledWith({ workspaceId: 'ws-anonymous' })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('hands the mounted Workspace directory of the Space to the collaboration work node of a started run', async () => {
    const h = await setup()
    try {
      const workNodes: Array<Record<string, unknown>> = []
      h.ctx.provide('workspaceRegistry' as never, { get: (id: string) => id === 'ws-prod' ? { id, path: '/repo/product' } : undefined, list: () => [] } as never)
      h.ctx.provide('collabCoordinator' as never, {
        executeWorkNode: vi.fn((node: Record<string, unknown>) => { workNodes.push(node); return Promise.resolve() }),
        onWaveChange: () => () => {},
      } as never)
      await h.registry.setMount(h.space.id, 'ws-prod')
      const actor = h.human(h.owner)
      const created = await h.domain.act('createTask', { title: 'Mounted run', assignee: 'full' }, actor)
      const taskId = created.ok ? (created.value as string) : ''
      expect((await h.domain.act('startRun', { id: 'run-mounted', task: taskId, agent: 'full', session: 'ses-mounted' }, actor)).ok).toBe(true)
      expect(workNodes).toEqual([expect.objectContaining({ workspaceDir: '/repo/product' })])
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('creates a visible product Session with workspace, binding, title, and prompt instead of hidden residents.openThread', async () => {
    const h = await setup()
    try {
      const openThread = vi.fn(async () => ({ id: 'hidden-thread-99' }))
      Object.assign(h.ctx.residents, { openThread })
      const sessionCreates: Array<{ workspaceId?: string; cwd?: string }> = []
      const sessionRenames: Array<{ sessionId: string; title: string }> = []
      const boundActions: Array<{ sessionId: string; agent: string; title?: string }> = []
      const dispatched: Array<{ sessionId: string; text: string }> = []
      const liveAgents = new Map<string, {
        id: string
        status: string
        followup: (msg: { content: readonly { text: string }[] }) => void
      }>()

      await h.registry.setMount(h.space.id, 'ws-prod')
      const wsProd = { id: 'ws-prod', path: '/repo/product' }
      h.ctx.provide('workspaceRegistry' as never, {
        get: (id: string) => id === 'ws-prod' ? wsProd : id === 'ws-next' ? { id, path: '/repo/next' } : undefined,
        list: () => [wsProd],
      } as never)
      const resolveAgent = vi.fn(async (session: string) => ({ agent: liveAgents.get(session) }))
      const items = new Map<string, string>()
      h.ctx.provide('sessionController' as never, {
        resolveAgent,
        forWork: async (req: { kind: string; ref: string; workspaceId?: string; cwd?: string; keep?: string }) => {
          const key = `${req.kind}:${req.ref}`
          const known = req.keep ?? items.get(key)
          if (known !== undefined) return { sessionId: known, created: false }
          sessionCreates.push(req.workspaceId === undefined ? {} : { workspaceId: req.workspaceId })
          const sid = `ses-visible-${sessionCreates.length}`
          items.set(key, sid)
          liveAgents.set(sid, {
            id: sid,
            status: 'idle',
            followup: (msg) => { dispatched.push({ sessionId: sid, text: msg.content[0]?.text ?? '' }) },
          })
          return { sessionId: sid, created: true }
        },
        rename: async (req: { sessionId: string; title: string }) => {
          sessionRenames.push(req)
          return { title: req.title, seq: 1 }
        },
      } as never)
      h.ctx.provide('agents' as never, {
        get: (sid: string) => liveAgents.get(sid),
      } as never)
      h.domain.registerAction('bindSessionAgent', {
        authority: 'routine',
        input: z.object({ sessionId: z.string(), agent: z.string(), title: z.string().optional() }),
        plan(input: { sessionId: string; agent: string; title?: string }) {
          return {
            target: { kind: 'session', id: EntityId(input.sessionId), label: input.title ?? input.agent },
            text: { key: 'session.agent-bound', params: { agent: input.agent } },
            apply: () => {
              boundActions.push(input)
              return { value: input.sessionId, patches: [] }
            },
          }
        },
      } as never)

      const actor = h.human(h.owner)
      const proj = await h.domain.act('createProject', { name: 'Launch' }, actor)
      const projectId = proj.ok ? (proj.value as string) : ''
      const task = await h.domain.act('createTask', { title: '测试', project: projectId, assignee: 'full' }, actor)
      const taskId = task.ok ? (task.value as string) : ''

      const started = await h.domain.act('startRun', { id: 'run-prod-1', task: taskId, agent: 'full' }, actor)
      expect(started.ok).toBe(true)
      expect(openThread).not.toHaveBeenCalled()
      expect(sessionCreates).toEqual([{ workspaceId: 'ws-prod' }])
      expect(boundActions).toEqual([{ sessionId: 'ses-visible-1', agent: 'full', title: '测试' }])
      expect(sessionRenames).toEqual([{ sessionId: 'ses-visible-1', title: '测试' }])
      expect(h.domain.get('run', EntityId('run-prod-1'), actor)?.['session']).toBe('ses-visible-1')

      // P7: Agent writes carrying forMember record the agent as author and preserve forMember across Resident and unbound sessions.
      const agentForMember = { kind: 'agent' as const, id: 'full', spaceId: actor.spaceId, forMember: h.owner }
      const agentTask = await h.domain.act('createTask', { title: 'Agent authored', project: projectId }, agentForMember)
      expect(agentTask.ok).toBe(true)
      const storedAgentTask = h.domain.get('task', EntityId(idOf(agentTask)), actor)
      expect(storedAgentTask).toMatchObject({ by: 'full', forMember: h.owner })
      const unboundAgent = { kind: 'human' as const, id: h.owner, spaceId: actor.spaceId, agentAuthored: true as const, forMember: h.owner }
      const agentBlock = await h.domain.act('createBlock', { title: 'Agent focus', day: 0, from: 10, to: 11 }, unboundAgent)
      expect(agentBlock.ok).toBe(true)
      const storedAgentBlock = h.domain.get('block', EntityId(idOf(agentBlock)), actor)
      expect(storedAgentBlock).toMatchObject({ by: h.owner, byAgent: true, forMember: h.owner })

      await Promise.resolve()
      expect(dispatched).toHaveLength(1)
      expect(dispatched[0]!.sessionId).toBe('ses-visible-1')
      expect(dispatched[0]!.text).toContain(`Task ${taskId}: 测试`)
      const run = async (id: string, fields: Record<string, string>) => {
        expect((await h.domain.act('startRun', { id, agent: 'full', ...fields }, actor)).ok).toBe(true)
        return h.domain.get('run', EntityId(id), actor)?.['session']
      }
      expect(await run('repeat', { task: taskId })).toBe('ses-visible-1')
      expect(dispatched).toHaveLength(2)
      expect(await run('project', { project: projectId })).toBe('ses-visible-2')
      expect(await run('project-repeat', { project: projectId })).toBe('ses-visible-2')
      expect(await run('reassigned', { task: taskId, agent: 'other' })).toBe('ses-visible-3')
      expect(await run('explicit', { task: taskId, session: 'ses-visible-2' })).toBe('ses-visible-2')
      expect(await run('original', { task: taskId })).toBe('ses-visible-1')
      const previous = liveAgents.get('ses-visible-1')
      liveAgents.delete('ses-visible-1')
      resolveAgent.mockResolvedValueOnce({ agent: previous })
      expect(await run('cold', { task: taskId })).toBe('ses-visible-1')
      expect(resolveAgent).toHaveBeenCalledWith('ses-visible-1')
      expect(await h.domain.act('startRun', { id: 'offline', task: taskId, agent: 'full' }, actor))
        .toMatchObject({ ok: false, reason: { key: 'run.agent-unavailable' } })
      expect(h.domain.get('run', EntityId('offline'), actor)).toBeUndefined()
      expect(sessionCreates).toHaveLength(3)
      const second = (await h.registry.inviteMember(h.space.id, h.owner, 'Bob', 'admin', 'password-bob')).principalId
      const other = h.human(second)
      ok(await h.domain.act('startRun', { id: 'member', task: taskId, agent: 'full' }, other))
      expect(h.domain.get('run', EntityId('member'), other)?.['session']).toBe('ses-visible-4')
      // An agent working for Bob keeps to Bob's Session and never continues the owner's.
      const forBob = { kind: 'agent' as const, id: 'full', spaceId: h.space.id, forMember: second }
      ok(await h.domain.act('startRun', { id: 'for-bob', task: taskId, agent: 'full' }, forBob))
      expect(h.domain.get('run', EntityId('for-bob'), other)?.['session']).toBe('ses-visible-4')
      const foreign = h.human(h.stranger, h.other.id)
      expect(h.ctx.spaceRoot.spaceOfSession('ses-visible-4')).toBe(h.space.id)
      expect(h.ctx.spaceRoot.starterOfSession('ses-visible-4')).toBe(second)
      expect(await h.domain.act('startRun', { id: 'foreign', agent: 'full', session: 'ses-visible-4' }, foreign))
        .toMatchObject({ ok: false, reason: { key: 'run.agent-unavailable' } })
      // An unrecorded Host Session belongs to the Host owner: another member cannot prompt it via startRun or updateRun,
      // while a task startRun without an explicit session opens that member's own Session instead.
      const unrecordedHostSession = 'ses-unrecorded-host'
      liveAgents.set(unrecordedHostSession, {
        id: unrecordedHostSession,
        status: 'idle',
        followup: (msg: { content: readonly { text?: string }[] }) => {
          dispatched.push({ sessionId: unrecordedHostSession, text: msg.content[0]?.text ?? '' })
        },
      })
      expect(h.ctx.spaceRoot.starterOfSession(unrecordedHostSession)).toBeUndefined()
      expect(await h.domain.act('startRun', { id: 'member-hijack', agent: 'full', session: unrecordedHostSession }, other))
        .toMatchObject({
          ok: false,
          reason: { key: 'run.agent-unavailable', params: { detail: 'This conversation belongs to another member.' } },
        })
      expect(await h.domain.act('startRun', { id: 'agent-hijack', agent: 'full', session: unrecordedHostSession }, forBob))
        .toMatchObject({
          ok: false,
          reason: { key: 'run.agent-unavailable', params: { detail: 'This conversation belongs to another member.' } },
        })
      expect(await h.domain.act('updateRun', { id: 'member', patch: { session: unrecordedHostSession } }, other))
        .toMatchObject({
          ok: false,
          reason: { key: 'run.agent-unavailable', params: { detail: 'This conversation belongs to another member.' } },
        })
      expect(await h.domain.act('startRun', { id: 'guest-hijack', agent: 'full', session: unrecordedHostSession }, h.human(h.guest)))
        .toMatchObject({ ok: false })
      const former = (await h.registry.inviteMember(h.space.id, h.owner, 'Cara', 'member', 'password-cara')).principalId
      await h.registry.removeMember(h.space.id, h.owner, former)
      expect(await h.domain.act('startRun', { id: 'left-hijack', agent: 'full', session: unrecordedHostSession }, h.human(former)))
        .toMatchObject({ ok: false })
      expect((await h.domain.act('startRun', { id: 'owner-unrecorded', agent: 'full', session: unrecordedHostSession }, actor)).ok)
        .toBe(true)
      const unrecordedTask = await h.domain.act('createTask', { title: 'Unrecorded work item', project: projectId }, actor)
      const unrecordedTaskId = idOf(unrecordedTask)
      items.set(`task:${JSON.stringify([h.space.id, unrecordedTaskId])}`, unrecordedHostSession)
      ok(await h.domain.act('startRun', { id: 'member-own-work', task: unrecordedTaskId, agent: 'full' }, other))
      const memberOwnSession = h.domain.get('run', EntityId('member-own-work'), other)?.['session']
      expect(memberOwnSession).toBeDefined()
      expect(memberOwnSession).not.toBe(unrecordedHostSession)
      expect(h.ctx.spaceRoot.starterOfSession(memberOwnSession as string)).toBe(second)
      // Ids repeat between Spaces, so the item names its Space; a moved Space folder gets a Session in the new one.
      expect([...items.keys()][0]).toBe(`task:${JSON.stringify([h.space.id, taskId])}`)
      await h.registry.setMount(h.space.id, 'ws-next')
      expect(await run('moved', { task: taskId })).toBe('ses-visible-6')
      expect(sessionCreates.at(-1)).toEqual({ workspaceId: 'ws-next' })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('settles RunRecord and linked calendar blocks on session/event turn/end, turn/error, and agent/disposed', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const emit = h.ctx.emit.bind(h.ctx) as (event: string, ...args: unknown[]) => void

      expect((await h.domain.act('startRun', { id: 'run-ok', agent: 'full', session: 'ses-ok', title: 'Clean turn' }, actor)).ok).toBe(true)
      expect((await h.domain.act('startRun', { id: 'run-err', agent: 'full', session: 'ses-err', title: 'Errored turn' }, actor)).ok).toBe(true)
      expect((await h.domain.act('startRun', { id: 'run-abort', agent: 'full', session: 'ses-abort', title: 'Aborted turn' }, actor)).ok).toBe(true)
      expect((await h.domain.act('startRun', { id: 'run-disp', agent: 'full', session: 'ses-disp', title: 'Disposed agent' }, actor)).ok).toBe(true)

      emit('session/event', { id: 'ses-ok' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
      emit('session/event', { id: 'ses-err' }, { type: 'turn/error', data: { turn: 1, error: 'rate limit' } })
      emit('session/event', { id: 'ses-abort' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
      emit('agent/disposed', { agent: { id: 'ses-disp' } })

      // Flush serialized settlement queue
      await new Promise<void>((resolve) => { setTimeout(resolve, 20) })

      expect(h.domain.get('run', EntityId('run-ok'), actor)?.['status']).toBe('done')
      expect(h.domain.query('block', {}, actor).items.some(b => b['run'] === 'run-ok' && b['state'] === 'done')).toBe(true)

      expect(h.domain.get('run', EntityId('run-err'), actor)?.['status']).toBe('stopped')
      expect(h.domain.query('block', {}, actor).items.some(b => b['run'] === 'run-err' && b['state'] === 'canceled')).toBe(true)

      expect(h.domain.get('run', EntityId('run-abort'), actor)?.['status']).toBe('stopped')
      expect(h.domain.query('block', {}, actor).items.some(b => b['run'] === 'run-abort' && b['state'] === 'canceled')).toBe(true)

      expect(h.domain.get('run', EntityId('run-disp'), actor)?.['status']).toBe('stopped')
      expect(h.domain.query('block', {}, actor).items.some(b => b['run'] === 'run-disp' && b['state'] === 'canceled')).toBe(true)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('sweeps orphaned persisted running runs to stopped on startup while keeping actively running live sessions', async () => {
    const restartCtx = new Context()
    try {
      await mountMemoryStorageDomain(restartCtx)
      const spaceId = 'space-restart'
      // Pre-seed persisted runs directly into storageDomain before workspace-work starts up.
      const seedDomain = await restartCtx.storageDomain.open(workDomainSpec)
      const zombieNoAgent = { id: 'run-zombie-1', spaceId, agent: 'full', title: 'Stale task', session: 'ses-dead-1', status: 'running' as const, startedAt: 10, rev: 1 }
      const zombieIdleAgent = { id: 'run-zombie-2', spaceId, agent: 'full', title: 'Idle task', session: 'ses-idle-2', status: 'running' as const, startedAt: 20, rev: 1 }
      const activeRun = { id: 'run-active-3', spaceId, agent: 'full', title: 'Live task', session: 'ses-live-3', status: 'running' as const, startedAt: 30, rev: 1 }
      const zombieBlock = { id: 'b-zombie-1', spaceId, title: 'Stale task', day: 20000, from: 11, to: 12, who: 'full', kind: 'run' as const, state: 'running' as const, run: 'run-zombie-1', session: 'ses-dead-1', rev: 1 }
      await new Changes(seedDomain)
        .put('run', ACCESS.run, undefined, zombieNoAgent)
        .put('run', ACCESS.run, undefined, zombieIdleAgent)
        .put('run', ACCESS.run, undefined, activeRun)
        .put('block', ACCESS.block, undefined, zombieBlock)
        .apply(null)
      await seedDomain.close()

      const announcements: Array<{ spaceId: string; patches: readonly unknown[] }> = []
      const adapters = new Map<string, { get(id: EntityId, actor: { kind: 'human'; id: string; spaceId: string }): Record<string, unknown> | undefined }>()
      restartCtx.provide('workspaceDomain', {
        schemaKit,
        registerKind: (kind: string, adapter: { get(id: EntityId, actor: { kind: 'human'; id: string; spaceId: string }): Record<string, unknown> | undefined }) => {
          adapters.set(kind, adapter)
          return () => { adapters.delete(kind) }
        },
        registerAction: () => () => {},
        listActions: () => [],
        announce: (targetSpace: string, patches: readonly unknown[]) => { announcements.push({ spaceId: targetSpace, patches }) },
      } as never)
      restartCtx.provide('agents' as never, {
        get: (sid: string) => {
          if (sid === 'ses-idle-2') return { id: sid, status: 'idle' }
          if (sid === 'ses-live-3') return { id: sid, status: 'running' }
          return undefined
        },
      } as never)
      await restartCtx.plugin({ name: 'workspace-work-restart', inject: workInject, apply: workApply, Config: workConfig }, workConfig({})).await()

      const viewer = { kind: 'human' as const, id: 'owner-1', spaceId }
      expect(adapters.get('run')?.get(EntityId('run-zombie-1'), viewer)?.['status']).toBe('stopped')
      expect(adapters.get('block')?.get(EntityId('b-zombie-1'), viewer)?.['state']).toBe('canceled')
      expect(adapters.get('run')?.get(EntityId('run-zombie-2'), viewer)?.['status']).toBe('stopped')
      expect(adapters.get('run')?.get(EntityId('run-active-3'), viewer)?.['status']).toBe('running')
      expect(announcements.length).toBeGreaterThanOrEqual(2)
    } finally {
      await restartCtx.fiber.dispose()
    }
  })

  it('resolves human-readable run and calendar block titles for UUID agents, linked sessions, and UUID-prefixed inputs', async () => {
    const h = await setup()
    try {
      const residentUuid = 'a266921a-db47-44a9-b873-84c52a167502'
      const unknownUuid = '11111111-2222-3333-4444-555555555555'
      const prevGet = h.ctx.residents.get.bind(h.ctx.residents)
      vi.spyOn(h.ctx.residents, 'get').mockImplementation((id: string) => {
        if (id === residentUuid) {
          return {
            name: 'Scout',
            state: 'active',
            charter: { personaPage: { spaceId: h.space.id }, autonomy: { 'write-domain': 3, task: 3, workforce: 3 } },
          } as never
        }
        return prevGet(id as never)
      })
      const liveSessionMap = new Map<string, { readonly id: string }>([
        ['ses-named-1', { id: 'ses-named-1' }],
        ['ses-generic-2', { id: 'ses-generic-2' }],
      ])
      h.ctx.provide('sessions' as never, { get: (sid: string) => liveSessionMap.get(sid) } as never)
      h.ctx.provide('sessionTitle' as never, {
        get: (session: { id: string }) => {
          if (session.id === 'ses-named-1') return { title: '排查登录超时' }
          if (session.id === 'ses-generic-2') return { title: '新会话' }
          return undefined
        },
      } as never)

      const actor = h.human(h.owner)
      const proj = await h.domain.act('createProject', { name: 'Ops' }, actor)
      const projectId = proj.ok ? (proj.value as string) : ''
      const task = await h.domain.act('createTask', { title: '测试', project: projectId, assignee: residentUuid }, actor)
      const taskId = task.ok ? (task.value as string) : ''

      // 1. UUID agent + task without explicit title -> clean task title, never raw UUID.
      const taskRun = await h.domain.act('startRun', { id: 'run-uuid-task', agent: residentUuid, task: taskId }, actor)
      expect(taskRun.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-uuid-task'), actor)?.['title']).toBe(`${taskId}: 测试`)
      expect(h.domain.query('block', {}, actor).items.find(b => b['run'] === 'run-uuid-task')?.['title']).toBe(`${taskId}: 测试`)

      // 2. UUID agent + linked Session with real title -> prefers linked Session title on both run & block.
      const namedSessionRun = await h.domain.act('startRun', {
        id: 'run-uuid-session', agent: residentUuid, task: taskId, session: 'ses-named-1',
      }, actor)
      expect(namedSessionRun.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-uuid-session'), actor)?.['title']).toBe('排查登录超时')
      expect(h.domain.query('block', {}, actor).items.find(b => b['run'] === 'run-uuid-session')?.['title']).toBe('排查登录超时')

      // 3. Generic placeholder session title ('新会话') is ignored in favor of clean task title.
      const genericSessionRun = await h.domain.act('startRun', {
        id: 'run-generic-session', agent: residentUuid, task: taskId, session: 'ses-generic-2',
      }, actor)
      expect(genericSessionRun.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-generic-session'), actor)?.['title']).toBe(`${taskId}: 测试`)

      // 4. UUID agent without task -> uses Resident display name, never raw UUID; unknown UUID falls back to 'Agent: run'.
      const residentNoTask = await h.domain.act('startRun', { id: 'run-resident-only', agent: residentUuid }, actor)
      expect(residentNoTask.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-resident-only'), actor)?.['title']).toBe('Scout: run')

      const unknownNoTask = await h.domain.act('startRun', { id: 'run-unknown-uuid', agent: unknownUuid }, actor)
      expect(unknownNoTask.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-unknown-uuid'), actor)?.['title']).toBe('Agent: run')

      // 5. Explicit UUID-prefixed title replaces UUID with Resident name.
      const prefixedRun = await h.domain.act('startRun', {
        id: 'run-prefixed', agent: residentUuid, title: `${residentUuid}: 自定义巡检`,
      }, actor)
      expect(prefixedRun.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-prefixed'), actor)?.['title']).toBe('Scout: 自定义巡检')
      expect(h.domain.query('block', {}, actor).items.find(b => b['run'] === 'run-prefixed')?.['title']).toBe('Scout: 自定义巡检')
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('propagates session/title events to linked RunRecord and Calendar BlockRecord while ignoring opaque or generic titles', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const emit = h.ctx.emit.bind(h.ctx) as (event: string, ...args: unknown[]) => void
      const started = await h.domain.act('startRun', {
        id: 'run-sync-1', agent: 'full', session: 'ses-rename-1', title: 'CAN-1: 初始标题',
      }, actor)
      expect(started.ok).toBe(true)

      // Opaque / generic / empty title events must be ignored.
      emit('session/event', { id: 'ses-rename-1' }, { type: 'session/title', data: { title: '新会话' } })
      emit('session/event', { id: 'ses-rename-1' }, { type: 'session/title', data: { title: 'New session' } })
      emit('session/event', { id: 'ses-rename-1' }, { type: 'session/title', data: { title: 'a266921a-db47-44a9-b873-84c52a167502' } })
      emit('session/event', { id: 'ses-rename-1' }, { type: 'session/title', data: { title: 'ses-1234-abcd' } })
      await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
      expect(h.domain.get('run', EntityId('run-sync-1'), actor)?.['title']).toBe('CAN-1: 初始标题')
      expect(h.domain.query('block', {}, actor).items.find(b => b['run'] === 'run-sync-1')?.['title']).toBe('CAN-1: 初始标题')

      // Real renamed Session title propagates to both RunRecord and Calendar BlockRecord and announces patches.
      const beforeChanges = h.changes.length
      emit('session/event', { id: 'ses-rename-1' }, { type: 'session/title', data: { title: '修复日历会话名称同步' } })
      await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
      expect(h.domain.get('run', EntityId('run-sync-1'), actor)?.['title']).toBe('修复日历会话名称同步')
      expect(h.domain.query('block', {}, actor).items.find(b => b['run'] === 'run-sync-1')?.['title']).toBe('修复日历会话名称同步')
      expect(h.changes.length).toBeGreaterThan(beforeChanges)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('heals persisted UUID-prefixed and opaque run and block titles on startup', async () => {
    const healCtx = new Context()
    try {
      await mountMemoryStorageDomain(healCtx)
      const spaceId = 'space-heal'
      const agentUuid = 'a266921a-db47-44a9-b873-84c52a167502'
      const seedDomain = await healCtx.storageDomain.open(workDomainSpec)
      const taskRow = {
        id: 'CAN-7', spaceId, title: '测试', status: 'progress' as const, prio: 2, assignee: agentUuid,
        project: 'p1', labels: [], start: null, due: null, created: 20000, rev: 1,
      }
      const legacyRunWithSession = {
        id: 'run-legacy-1', spaceId, agent: agentUuid, task: 'CAN-7', session: 'ses-legacy-1',
        title: `${agentUuid}: 测试`, status: 'done' as const, startedAt: 100, rev: 1,
      }
      const legacyBlockWithSession = {
        id: 'b-legacy-1', spaceId, title: `${agentUuid}: 测试`, day: 20000, from: 11, to: 12,
        who: agentUuid, kind: 'run' as const, state: 'done' as const, run: 'run-legacy-1', task: 'CAN-7', session: 'ses-legacy-1', rev: 1,
      }
      const legacyOpaqueBlock = {
        id: 'b-legacy-2', spaceId, title: 'session-deadbeef', day: 20000, from: 13, to: 14,
        who: agentUuid, kind: 'run' as const, state: 'done' as const, task: 'CAN-7', rev: 1,
      }
      const legacyUuidNoTask = {
        id: 'run-legacy-3', spaceId, agent: agentUuid,
        title: `${agentUuid}: 自动巡检`, status: 'done' as const, startedAt: 200, rev: 1,
      }
      const healthyBlock = {
        id: 'b-healthy', spaceId, title: 'Sprint planning', day: 20000, from: 9, to: 10,
        who: 'owner-1', kind: 'meeting' as const, rev: 1,
      }
      await new Changes(seedDomain)
        .put('task', ACCESS.task, undefined, taskRow)
        .put('run', ACCESS.run, undefined, legacyRunWithSession)
        .put('block', ACCESS.block, undefined, legacyBlockWithSession)
        .put('block', ACCESS.block, undefined, legacyOpaqueBlock)
        .put('run', ACCESS.run, undefined, legacyUuidNoTask)
        .put('block', ACCESS.block, undefined, healthyBlock)
        .apply(null)
      await seedDomain.close()

      const announcements: Array<{ spaceId: string; patches: readonly unknown[] }> = []
      const adapters = new Map<string, { get(id: EntityId, actor: { kind: 'human'; id: string; spaceId: string }): Record<string, unknown> | undefined }>()
      healCtx.provide('workspaceDomain', {
        schemaKit,
        registerKind: (kind: string, adapter: { get(id: EntityId, actor: { kind: 'human'; id: string; spaceId: string }): Record<string, unknown> | undefined }) => {
          adapters.set(kind, adapter)
          return () => { adapters.delete(kind) }
        },
        registerAction: () => () => {},
        listActions: () => [],
        query: (kind: string) => {
          if (kind === 'session') {
            return { items: [{ id: 'ses_work_1', sessionId: 'ses-legacy-1', title: '真实会话名称' }], nextCursor: null }
          }
          return { items: [], nextCursor: null }
        },
        announce: (targetSpace: string, patches: readonly unknown[]) => { announcements.push({ spaceId: targetSpace, patches }) },
      } as never)
      healCtx.provide('residents' as never, {
        get: (id: string) => (id === agentUuid ? { name: '小助手' } : undefined),
      } as never)

      await healCtx.plugin({ name: 'workspace-work-heal', inject: workInject, apply: workApply, Config: workConfig }, workConfig({})).await()

      const viewer = { kind: 'human' as const, id: 'owner-1', spaceId }
      expect(adapters.get('run')?.get(EntityId('run-legacy-1'), viewer)?.['title']).toBe('真实会话名称')
      expect(adapters.get('block')?.get(EntityId('b-legacy-1'), viewer)?.['title']).toBe('真实会话名称')
      expect(adapters.get('block')?.get(EntityId('b-legacy-2'), viewer)?.['title']).toBe('CAN-7: 测试')
      expect(adapters.get('run')?.get(EntityId('run-legacy-3'), viewer)?.['title']).toBe('小助手: 自动巡检')
      expect(adapters.get('block')?.get(EntityId('b-healthy'), viewer)?.['title']).toBe('Sprint planning')
      expect(announcements.length).toBeGreaterThanOrEqual(1)
    } finally {
      await healCtx.fiber.dispose()
    }
  })

  it('sanitizes opaque and UUID-prefixed titles in createBlock, updateBlock, schedules, automations, and startup healing', async () => {
    const h = await setup()
    try {
      const residentUuid = 'a266921a-db47-44a9-b873-84c52a167502'
      const prevGet = h.ctx.residents.get.bind(h.ctx.residents)
      vi.spyOn(h.ctx.residents, 'get').mockImplementation((id: string) => {
        if (id === residentUuid) {
          return {
            name: 'Scout',
            state: 'active',
            charter: { personaPage: { spaceId: h.space.id }, autonomy: { 'write-domain': 3, task: 3, workforce: 3 } },
          } as never
        }
        return prevGet(id as never)
      })
      const actor = h.human(h.owner)
      const proj = await h.domain.act('createProject', { name: 'Ops' }, actor)
      const projectId = proj.ok ? (proj.value as string) : ''
      const task = await h.domain.act('createTask', { title: 'Daily check', project: projectId, assignee: residentUuid }, actor)
      const taskId = task.ok ? (task.value as string) : ''

      // createBlock / updateBlock never store raw UUID, run_xxx, or ses_xxx titles.
      const blkRunOpaque = await h.domain.act('createBlock', {
        title: 'run_deadbeef01', day: 20001, from: 9, to: 10, who: residentUuid, kind: 'run', task: taskId,
      }, actor)
      expect(blkRunOpaque.ok).toBe(true)
      const blkId1 = blkRunOpaque.ok ? (blkRunOpaque.value as string) : ''
      expect(h.domain.get('block', EntityId(blkId1), actor)?.['title']).toBe(`${taskId}: Daily check`)

      const blkSesOpaque = await h.domain.act('createBlock', {
        title: 'ses_abcdef99', day: 20001, from: 10, to: 11, who: residentUuid, kind: 'run',
      }, actor)
      expect(blkSesOpaque.ok).toBe(true)
      const blkId2 = blkSesOpaque.ok ? (blkSesOpaque.value as string) : ''
      expect(h.domain.get('block', EntityId(blkId2), actor)?.['title']).toBe('Scout: run')

      const blkUpdated = await h.domain.act('updateBlock', {
        id: blkId2,
        patch: { title: `${residentUuid}: 巡检报表` },
      }, actor)
      expect(blkUpdated.ok).toBe(true)
      expect(h.domain.get('block', EntityId(blkId2), actor)?.['title']).toBe('Scout: 巡检报表')

      // createSchedule / updateSchedule / createAutomation / updateAutomation sanitize opaque & UUID-prefixed titles.
      const scCreated = await h.domain.act('createSchedule', {
        title: `${residentUuid}: 早报汇总`, owner: residentUuid, every: 'Daily 09:00',
      }, actor)
      expect(scCreated.ok).toBe(true)
      const scCleanId = scCreated.ok ? (scCreated.value as { id: string }).id : ''
      expect(h.domain.get('schedule', EntityId(scCleanId), actor)?.['title']).toBe('Scout: 早报汇总')

      const scUpdated = await h.domain.act('updateSchedule', {
        id: scCleanId, patch: { title: 'run_8899aabb' },
      }, actor)
      expect(scUpdated.ok).toBe(true)
      expect(h.domain.get('schedule', EntityId(scCleanId), actor)?.['title']).toBe('Scout: run')

      const auCreated = await h.domain.act('createAutomation', {
        title: 'ses_abc12345', owner: residentUuid, trigger: 'webhook:deploy',
      }, actor)
      expect(auCreated.ok).toBe(true)
      const auCleanId = auCreated.ok ? (auCreated.value as { id: string }).id : ''
      expect(h.domain.get('automation', EntityId(auCleanId), actor)?.['title']).toBe('Scout: run')

      const auUpdated = await h.domain.act('updateAutomation', {
        id: auCleanId, patch: { title: `${residentUuid}: 告警分流` },
      }, actor)
      expect(auUpdated.ok).toBe(true)
      expect(h.domain.get('automation', EntityId(auCleanId), actor)?.['title']).toBe('Scout: 告警分流')

      // createBlock linked to a live ctx.automations rule with an opaque input inherits the clean rule title.
      const blkLinkedAuto = await h.domain.act('createBlock', {
        title: 'run_opaque_auto_1', day: 20001, from: 11, to: 12, who: residentUuid, kind: 'run', run: auCleanId,
      }, actor)
      expect(blkLinkedAuto.ok).toBe(true)
      const blkAutoId = blkLinkedAuto.ok ? (blkLinkedAuto.value as string) : ''
      expect(h.domain.get('block', EntityId(blkAutoId), actor)?.['title']).toBe('Scout: 告警分流')

      // Startup healing also repairs automation/schedule blocks and rule names via ctx.automations.
      const healCtx = new Context()
      try {
        await mountMemoryStorageDomain(healCtx)
        const spaceId = 'space-auto-heal'
        const seedDomain = await healCtx.storageDomain.open(workDomainSpec)
        await new Changes(seedDomain)
          .put('block', ACCESS.block, undefined, {
            id: 'b-auto-1', spaceId, title: 'run_998877', day: 20002, from: 20, to: 21,
            who: residentUuid, kind: 'run', state: 'done', run: 'sc-heal-1', rev: 1,
          })
          .apply(null)
        await seedDomain.close()

        let healRules = [{
          id: 'sc-heal-1', scopePage: spaceId, authorizer: residentUuid, name: `${residentUuid}: 晚间巡检`,
          trigger: { kind: 'schedule' }, conditions: {}, actions: [], enabled: true, revision: 1,
          createdAt: 1, updatedAt: 1,
        }]
        healCtx.provide('automations' as never, {
          list: () => healRules,
          get: (id: string) => healRules.find(rule => rule.id === id),
          create: async () => { throw new Error('unused') },
          update: async (id: string, patch: { name?: string }, _editor: unknown, expectedRevision?: number) => {
            const current = healRules.find(rule => rule.id === id)
            if (current === undefined) throw new Error(`missing rule ${id}`)
            if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('rev mismatch')
            const next = { ...current, ...patch, revision: current.revision + 1 }
            healRules = healRules.map(rule => (rule.id === id ? next : rule))
            return next
          },
          remove: async () => {},
          previewRunNow: () => ({ revision: 1, wouldRun: [], needsApproval: false, disabled: false }),
          runNow: async () => { throw new Error('unused') },
          test: () => ({ matched: false, conditionsPassed: false, wouldRun: [], needsApproval: false }),
          runs: () => [],
          onRun: () => () => {},
        } as never)

        const adapters = new Map<string, { get(id: EntityId, viewer: { kind: 'human'; id: string; spaceId: string }): Record<string, unknown> | undefined }>()
        healCtx.provide('workspaceDomain', {
          schemaKit,
          registerKind: (kind: string, adapter: { get(id: EntityId, viewer: { kind: 'human'; id: string; spaceId: string }): Record<string, unknown> | undefined }) => {
            adapters.set(kind, adapter)
            return () => { adapters.delete(kind) }
          },
          registerAction: () => () => {},
          listActions: () => [],
          announce: () => {},
        } as never)
        healCtx.provide('residents' as never, {
          get: (id: string) => (id === residentUuid ? { name: 'Scout' } : undefined),
        } as never)

        await healCtx.plugin({ name: 'workspace-work-auto-heal', inject: workInject, apply: workApply, Config: workConfig }, workConfig({})).await()
        const viewer = { kind: 'human' as const, id: 'owner-1', spaceId }
        expect(healRules.find(rule => rule.id === 'sc-heal-1')?.name).toBe('Scout: 晚间巡检')
        expect(adapters.get('block')?.get(EntityId('b-auto-1'), viewer)?.['title']).toBe('Scout: 晚间巡检')
      } finally {
        await healCtx.fiber.dispose()
      }
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('notifies collabCoordinator.executeWorkNode on startRun and syncs completed wave steps into task.subs without clobbering user subtasks', async () => {
    const h = await setup()
    try {
      const workNodes: Array<Record<string, unknown>> = []
      const waveListeners = new Set<(wave: {
        readonly spaceId: string
        readonly threadId: string
        readonly sourceKind: 'task' | 'goal' | 'group' | 'dm' | 'session'
        readonly sourceId: string
        readonly steps: readonly { readonly title: string; readonly status: string }[]
      }) => void>()
      h.ctx.provide('collabCoordinator' as never, {
        executeWorkNode: vi.fn(async (node: Record<string, unknown>) => {
          workNodes.push(node)
        }),
        onWaveChange: (listener: (wave: {
          readonly spaceId: string
          readonly threadId: string
          readonly sourceKind: 'task' | 'goal' | 'group' | 'dm' | 'session'
          readonly sourceId: string
          readonly steps: readonly { readonly title: string; readonly status: string }[]
        }) => void) => {
          waveListeners.add(listener)
          return () => { waveListeners.delete(listener) }
        },
      } as never)

      const actor = h.human(h.owner)
      const proj = await h.domain.act('createProject', { name: 'SwarmOps' }, actor)
      const projectId = proj.ok ? (proj.value as string) : ''
      const createdTask = await h.domain.act('createTask', {
        title: 'Launch v7',
        desc: 'Coordinate release checks and publish notes',
        project: projectId,
        assignee: 'full',
        subs: [
          { title: 'User authored checklist', done: false },
          { title: 'Run integration tests', done: false },
          { title: 'Already done by human', done: true },
        ],
      }, actor)
      expect(createdTask.ok).toBe(true)
      const taskId = createdTask.ok ? (createdTask.value as string) : ''

      const started = await h.domain.act('startRun', {
        id: 'run-worknode-1', task: taskId, agent: 'full', session: 'ses-wave-1',
      }, actor)
      expect(started.ok).toBe(true)
      expect(workNodes).toEqual([
        expect.objectContaining({
          spaceId: h.space.id,
          sourceKind: 'task',
          sourceId: taskId,
          sourceLabel: `${taskId}: Launch v7`,
          title: `${taskId}: Launch v7`,
          objective: 'Coordinate release checks and publish notes',
          author: { kind: 'human', principal: h.owner },
          assignees: [{ kind: 'agent', resident: 'full' }],
          leadAgentId: 'full',
          threadId: 'ses-wave-1',
          parentWorkNodeId: projectId,
        }),
      ])

      // Emit team/task and team/wave completed step events on the linked Session.
      const emit = h.ctx.emit.bind(h.ctx) as (event: string, ...args: unknown[]) => void
      emit('session/event', { id: 'ses-wave-1' }, {
        type: 'team/task',
        data: { version: 2, teamId: 'ses-wave-1', task: { id: 't1', subject: 'Run integration tests', status: 'completed' } },
      })
      emit('session/event', { id: 'ses-wave-1' }, {
        type: 'team/wave',
        data: {
          version: 2,
          teamId: 'ses-wave-1',
          wave: {
            id: 'wave-1',
            label: 'Verification wave',
            status: 'completed',
            taskIds: ['t1', 't2'],
            completedSteps: ['Publish release notes', 'run_ignored_opaque'],
          },
        },
      })
      // Also verify collabCoordinator.onWaveChange syncs completed steps directly for task waves.
      for (const listener of waveListeners) {
        listener({
          spaceId: h.space.id,
          threadId: 'ses-wave-1',
          sourceKind: 'task',
          sourceId: taskId,
          steps: [
            { title: 'Verify staging smoke', status: 'done' },
            { title: 'Pending follow-up', status: 'running' },
          ],
        })
      }
      await new Promise<void>((resolve) => { setTimeout(resolve, 25) })

      const syncedTask = h.domain.get('task', EntityId(taskId), actor)
      expect(syncedTask?.['subs']).toEqual([
        { title: 'User authored checklist', done: false },
        { title: 'Run integration tests', done: true },
        { title: 'Already done by human', done: true },
        { title: 'Publish release notes', done: true },
        { title: 'Verify staging smoke', done: true },
      ])
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('persists project and notify on the engine rule so fresh registerAutomations retains and clears them (Q04-R06-AUTOMATION-METADATA)', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const sc = await h.domain.act('createSchedule', {
        title: 'Pinned schedule', every: 'Daily 08:00', project: 'proj-1', notify: false,
      }, actor)
      expect(sc.ok).toBe(true)
      const scId = sc.ok ? (sc.value as { id: string }).id : ''

      const au = await h.domain.act('createAutomation', {
        title: 'Pinned automation', trigger: 'On alert', project: 'proj-2', notify: false,
      }, actor)
      expect(au.ok).toBe(true)
      const auId = au.ok ? (au.value as { id: string }).id : ''

      // Verify the bridged entity reads project/notify straight from the engine.
      expect(h.domain.get('schedule', EntityId(scId), actor)).toMatchObject({ project: 'proj-1', notify: false })
      expect(h.domain.get('automation', EntityId(auId), actor)).toMatchObject({ project: 'proj-2', notify: false })

      // Re-mount registerAutomations against the same engine over the same stored rows (a restart).
      const engine = automationsOf(h.ctx)
      const freshCtx = new Context()
      const registeredKinds = new Map<string, {
        get(id: EntityId, viewer: typeof actor): Record<string, unknown> | undefined
        list(filter: Record<string, unknown>, viewer: typeof actor): { items: readonly Record<string, unknown>[] }
      }>()
      const disposeFresh = registerAutomations(
        {
          schemaKit: h.domain.schemaKit,
          registerKind: (kind: string, adapter: never) => {
            registeredKinds.set(kind, adapter)
            return () => { registeredKinds.delete(kind) }
          },
          registerAction: () => () => {},
          announce: () => {},
        } as never,
        h.workDomain,
        () => Date.now(),
        () => engine,
      )
      try {
        expect(registeredKinds.get('schedule')?.get(EntityId(scId), actor)).toMatchObject({ project: 'proj-1', notify: false })
        expect(registeredKinds.get('automation')?.get(EntityId(auId), actor)).toMatchObject({ project: 'proj-2', notify: false })

        // Clearing project via null removes it from the engine and the stored label row does not restore it.
        expect((await h.domain.act('updateSchedule', { id: scId, patch: { project: null } }, actor)).ok).toBe(true)
        expect(h.domain.get('schedule', EntityId(scId), actor)).not.toHaveProperty('project')
        expect(registeredKinds.get('schedule')?.get(EntityId(scId), actor)).not.toHaveProperty('project')
        expect(h.domain.get('schedule', EntityId(scId), actor)?.['notify']).toBe(false)
      } finally {
        disposeFresh()
        await freshCtx.fiber.dispose()
      }
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('keeps the written schedule and event text across a restart and refuses text it cannot read', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const sc = ok(await h.domain.act('createSchedule', { title: 'Report', every: '每月 1 日' }, actor)).value as { id: string }
      const au = ok(await h.domain.act('createAutomation', { title: 'Mail', trigger: 'New customer email' }, actor)).value as { id: string }
      const engine = automationsOf(h.ctx)
      const trigger = engine.get(sc.id)!.trigger

      const kinds = new Map<string, { get(id: EntityId, viewer: typeof actor): Record<string, unknown> | undefined }>()
      const dispose = registerAutomations(
        {
          schemaKit: h.domain.schemaKit,
          registerKind: (kind: string, adapter: never) => {
            kinds.set(kind, adapter)
            return () => { kinds.delete(kind) }
          },
          registerAction: () => () => {},
          announce: () => {},
        } as never,
        h.workDomain,
        () => Date.now(),
        () => engine,
      )
      expect(kinds.get('schedule')?.get(EntityId(sc.id), actor)?.['every']).toBe('每月 1 日')
      expect(kinds.get('automation')?.get(EntityId(au.id), actor)?.['trigger']).toBe('New customer email')
      dispose()

      // Saving the label back unchanged leaves the trigger alone.
      ok(await h.domain.act('updateSchedule', { id: sc.id, patch: { every: '每月 1 日', title: 'Monthly report' } }, actor))
      expect(engine.get(sc.id)!.trigger).toEqual(trigger)

      expect(await h.domain.act('updateSchedule', { id: sc.id, patch: { every: 'now and then' } }, actor))
        .toMatchObject({ ok: false, reason: { key: 'automation.schedule-unparsed' } })
      expect(await h.domain.act('createSchedule', { title: 'Vague', every: '每月' }, actor))
        .toMatchObject({ ok: false, reason: { key: 'automation.schedule-unparsed' } })
      expect(engine.get(sc.id)!.trigger).toEqual(trigger)

      // A trigger changed outside this bridge no longer matches the stored wording.
      await engine.update(sc.id, { trigger: { kind: 'schedule', everyMinutes: 60 } }, { principal: actor.id })
      expect(h.domain.get('schedule', EntityId(sc.id), actor)?.['every']).toBe('Every 1h')
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('duplicates schedules and automations as paused/disabled copies and pauses all Space rules atomically (VG#34)', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const sc = await h.domain.act('createSchedule', {
        title: 'Daily brief', every: 'Daily 08:00', project: 'proj-1', notify: false,
      }, actor)
      expect(sc.ok).toBe(true)
      const scId = sc.ok ? (sc.value as { id: string }).id : ''

      const au = await h.domain.act('createAutomation', {
        title: 'Triage alert', trigger: 'On alert', project: 'proj-2', notify: true,
      }, actor)
      expect(au.ok).toBe(true)
      const auId = au.ok ? (au.value as { id: string }).id : ''

      const dupSc = await h.domain.act('duplicateSchedule', { id: scId }, actor)
      expect(dupSc.ok).toBe(true)
      const dupScId = dupSc.ok ? (dupSc.value as { id: string }).id : ''
      expect(dupScId).not.toBe(scId)
      expect(h.domain.get('schedule', EntityId(dupScId), actor)).toMatchObject({
        title: 'Daily brief (copy)', paused: true, project: 'proj-1', notify: false,
      })

      const dupAu = await h.domain.act('duplicateAutomation', { id: auId }, actor)
      expect(dupAu.ok).toBe(true)
      const dupAuId = dupAu.ok ? (dupAu.value as { id: string }).id : ''
      expect(dupAuId).not.toBe(auId)
      expect(h.domain.get('automation', EntityId(dupAuId), actor)).toMatchObject({
        title: 'Triage alert (copy)', on: false, project: 'proj-2', notify: true,
      })

      // Undo removes duplicate copy cleanly.
      if (dupSc.ok && dupSc.undo !== undefined) {
        expect((await h.domain.undo(dupSc.undo.id, actor)).ok).toBe(true)
        expect(h.domain.get('schedule', EntityId(dupScId), actor)).toBeUndefined()
      }

      // Mid-loop failure during pauseAllAutomations rolls back earlier paused rules.
      const engine = automationsOf(h.ctx)
      let failSecond = true
      const origUpdate = engine.update.bind(engine)
      const spy = vi.spyOn(engine, 'update').mockImplementation(async (id, patch, editor, rev) => {
        if (id === auId && patch.enabled === false && failSecond) {
          failSecond = false
          throw new Error('pause boom')
        }
        return await origUpdate(id, patch, editor, rev)
      })
      const failedPause = await h.domain.act('pauseAllAutomations', {}, actor)
      spy.mockRestore()
      expect(failedPause.ok).toBe(false)
      expect(h.domain.get('schedule', EntityId(scId), actor)).toMatchObject({ paused: false })
      expect(h.domain.get('automation', EntityId(auId), actor)).toMatchObject({ on: true })

      // When rollback of an already-paused rule also fails, pauseAllAutomations throws AutomationCompensationError.
      const compSpy = vi.spyOn(engine, 'update').mockImplementation(async (id, patch, editor, rev) => {
        if (id === auId && patch.enabled === false) throw new Error('pause boom 2')
        if (id === scId && patch.enabled === true) throw new Error('rollback boom')
        return await origUpdate(id, patch, editor, rev)
      })
      let pauseCompErr: unknown
      try {
        await h.domain.act('pauseAllAutomations', {}, actor)
      } catch (error: unknown) {
        pauseCompErr = error
      }
      compSpy.mockRestore()
      expect(pauseCompErr).toBeInstanceOf(AutomationCompensationError)
      expect(pauseCompErr).toMatchObject({
        action: 'pauseAllAutomations',
        unresolvedRuleIds: [scId],
      })
      await origUpdate(scId, { enabled: true }, { principal: actor.id })

      // Healthy pauseAllAutomations pauses both enabled rules and leaves already-disabled copies untouched.
      const pausedAll = await h.domain.act('pauseAllAutomations', {}, actor)
      expect(pausedAll.ok).toBe(true)
      if (pausedAll.ok) {
        expect(pausedAll.value).toMatchObject({ count: 2 })
      }
      expect(h.domain.get('schedule', EntityId(scId), actor)).toMatchObject({ paused: true })
      expect(h.domain.get('automation', EntityId(auId), actor)).toMatchObject({ on: false })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('keeps the zone of an explicit schedule and duplicates a rule the engine holds without metadata', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const engine = (h.ctx as { get(name: string): AutomationsServicePort | undefined }).get('automations')!
      const create = async (title: string, triggerSpec: Record<string, unknown>) => {
        const made = await h.domain.act('createSchedule', { title, every: 'Daily 09:00', triggerSpec }, actor)
        expect(made.ok).toBe(true)
        return engine.list(h.space.id).find(rule => rule.name === title)!
      }
      const cron = await create('Zoned cron', { kind: 'schedule', cron: '0 9 * * *', timeZone: 'Asia/Shanghai' })
      expect(cron.trigger).toMatchObject({ cron: '0 9 * * *', timeZone: 'Asia/Shanghai' })
      const weekly = await create('Zoned weekly', { kind: 'schedule', weekly: { days: [2], minute: 60 }, timeZone: 'Asia/Shanghai' })
      expect(weekly.trigger).toMatchObject({ weekly: { days: [2], minute: 60 }, timeZone: 'Asia/Shanghai' })
      const dayless = await create('UTC weekly', { kind: 'schedule', weekly: { days: [], minute: 60 }, utcOffsetMinutes: 0 })
      expect(dayless.trigger).toEqual({ kind: 'schedule', weekly: { days: [1], minute: 60 }, utcOffsetMinutes: 0 })
      const bare = await engine.create({ scopePage: h.space.id, authorizer: h.owner, name: 'Engine only', trigger: cron.trigger, conditions: [], actions: [], enabled: true, overlap: 'skip' } as never, { principal: h.owner })
      expect((await h.domain.act('duplicateSchedule', { id: bare.id }, actor)).ok).toBe(true)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('undoes updateRun acceptance cleanly by clearing the acceptance basis', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const started = await h.domain.act('startRun', { id: 'run-acc-undo', agent: 'scout', title: 'Audit' }, actor)
      expect(started.ok).toBe(true)
      const updated = await h.domain.act('updateRun', { id: 'run-acc-undo', patch: { acceptance: 'Totals match' } }, actor)
      expect(updated.ok).toBe(true)
      expect(h.domain.get('run', EntityId('run-acc-undo'), actor)?.['acceptance']).toBe('Totals match')
      if (updated.ok) {
        expect((await h.domain.undo(updated.id, actor)).ok).toBe(true)
        expect(h.domain.get('run', EntityId('run-acc-undo'), actor)?.['acceptance']).toBeUndefined()
      }
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})

describe('the Workspace of a Space without a resolved root', () => {
  it('takes the mounted Workspace, found by id in the list when the registry cannot look it up', async () => {
    const ctx = new Context()
    try {
      const listed = { workspaceId: 'ws-listed', path: '/srv/listed' }
      ctx.provide('spaceRegistry' as never, { getSpace: () => ({ mountWorkspaceId: 'ws-listed' }) } as never)
      ctx.provide('workspaceRegistry' as never, { list: () => [{ id: 'ws-other', path: '/srv/other' }, listed] } as never)
      expect(resolveSpaceWorkspaceDir(ctx, 'space-1')).toBe('/srv/listed')
      // A record that carries no id of its own is still the mounted Workspace.
      const byMount = new Context()
      byMount.provide('spaceRegistry' as never, { getSpace: () => ({ mountWorkspaceId: 'ws-bare' }) } as never)
      byMount.provide('workspaceRegistry' as never, { get: () => ({ path: '/srv/bare' }) } as never)
      expect(resolveSpaceWorkspaceDir(byMount, 'space-1')).toBe('/srv/bare')
      await byMount.fiber.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('hands a collaboration run the first Workspace with a path when nothing is mounted', async () => {
    const h = await setup()
    try {
      const workNodes: Array<Record<string, unknown>> = []
      h.ctx.provide('workspaceRegistry' as never, { list: () => [{ id: 'ws-first', path: '/srv/first' }] } as never)
      h.ctx.provide('collabCoordinator' as never, {
        executeWorkNode: vi.fn(async (node: Record<string, unknown>) => { workNodes.push(node) }),
        onWaveChange: () => () => {},
      } as never)
      const actor = h.human(h.owner)
      const taskId = ok(await h.domain.act('createTask', { title: 'Unmounted run', assignee: 'full' }, actor)).value as string
      ok(await h.domain.act('startRun', { id: 'run-first', task: taskId, agent: 'full', session: 'ses-first' }, actor))
      expect(workNodes).toEqual([expect.objectContaining({ workspaceDir: '/srv/first' })])
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})
