/** Host tests for the `run`, `schedule`, and `automation` kinds and actions in workspace-work. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { ACCESS, Changes } from '../src/kernel.ts'
import { workDomainSpec } from '../src/schema.ts'
import { setup } from './harness.ts'

afterEach(() => { vi.useRealTimers() })

describe('runs, schedules, and automations', () => {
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
      expect(h.domain.query('block', {}, actor).items.some(block => block['run'] === 'run-1' && block['state'] === 'done')).toBe(true)

      // Defaults: actor as agent, fallback title without task, and task/project/session inheritance.
      const bare = await h.domain.act('startRun', {}, actor)
      expect(bare.ok).toBe(true)
      if (bare.ok) expect(bare.value).toMatchObject({ agent: h.owner, title: `${h.owner}: run` })

      const proj = await h.domain.act('createProject', { name: 'Alpha' }, actor)
      expect(proj.ok).toBe(true)
      const projId = proj.ok ? (proj.value as string) : ''
      const task = await h.domain.act('createTask', { title: 'Ship build', project: projId }, actor)
      expect(task.ok).toBe(true)
      const taskId = task.ok ? (task.value as string) : ''
      const linked = await h.domain.act('startRun', { task: taskId, session: 'sess-1' }, actor)
      expect(linked.ok).toBe(true)
      if (linked.ok) {
        expect(linked.value).toMatchObject({ agent: h.owner, task: taskId, project: projId, session: 'sess-1', title: `${h.owner}: Ship build` })
        const linkedId = (linked.value as { id: string }).id
        expect(h.domain.query('block', {}, actor).items.some(block => block['run'] === linkedId && block['task'] === taskId && block['project'] === projId)).toBe(true)
      }

      // Exercise ACCESS.run.remove directly via Changes.removing on a fresh work domain.
      const mem = new Context()
      try {
        await mountMemoryStorageDomain(mem)
        const workDomain = await mem.storageDomain.open(workDomainSpec)
        const row = { id: 'run-tmp', spaceId: h.space.id, agent: h.owner, title: 'Tmp', status: 'running' as const, startedAt: 1, rev: 1 }
        await new Changes(workDomain).put('run', ACCESS.run, undefined, row).apply(null)
        await new Changes(workDomain).removing('run', ACCESS.run, row).apply(null)
        expect(ACCESS.run.get(workDomain, 'run-tmp')).toBeUndefined()
      } finally {
        await mem.fiber.dispose()
      }
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('creates, updates, pauses, runs manually, deletes, and undoes schedules and automations', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const sc = await h.domain.act('createSchedule', { id: 'sc-1', title: 'Morning brief', every: 'Daily 09:00', notify: true, project: 'proj-1', instruction: 'Summarize status' }, actor)
      expect(sc.ok).toBe(true)
      expect((await h.domain.act('updateSchedule', { id: 'sc-1', patch: { title: 'Daily brief', overlap: 'skip', project: 'proj-2', instruction: 'Updated' } }, actor)).ok).toBe(true)
      expect((await h.domain.act('runNow', { kind: 'schedule', id: 'sc-1' }, actor)).ok).toBe(true)
      expect((await h.domain.act('setSchedulePaused', { id: 'sc-1', paused: true }, actor)).ok).toBe(true)
      const pausedRun = await h.domain.act('runNow', { kind: 'schedule', id: 'sc-1' }, actor)
      expect(pausedRun.ok).toBe(false)
      const scDel = await h.domain.act('deleteSchedule', { id: 'sc-1' }, actor)
      expect(scDel.ok).toBe(true)
      if (scDel.ok) expect((await h.domain.undo(scDel.id, actor)).ok).toBe(true)

      const au = await h.domain.act('createAutomation', { id: 'au-1', title: 'Triage alerts', trigger: 'On alert' }, actor)
      expect(au.ok).toBe(true)
      expect((await h.domain.act('updateAutomation', { id: 'au-1', patch: { trigger: 'On critical alert' } }, actor)).ok).toBe(true)
      expect((await h.domain.act('runNow', { kind: 'automation', id: 'au-1', fail: true }, actor)).ok).toBe(true)
      expect((await h.domain.act('setAutomationOn', { id: 'au-1', on: false }, actor)).ok).toBe(true)
      expect((await h.domain.act('runNow', { kind: 'automation', id: 'au-1' }, actor)).ok).toBe(false)
      const auDel = await h.domain.act('deleteAutomation', { id: 'au-1' }, actor)
      expect(auDel.ok).toBe(true)
      if (auDel.ok) expect((await h.domain.undo(auDel.id, actor)).ok).toBe(true)
      expect(h.domain.query('run', {}, actor).items).toHaveLength(0)
      expect(h.domain.query('schedule', {}, actor).items).toHaveLength(1)
      expect(h.domain.query('automation', {}, actor).items).toHaveLength(1)
      // Cover resume/enable, duplicate id errors, auto-id generation, and run with optional fields.
      expect((await h.domain.act('setSchedulePaused', { id: 'sc-1', paused: false }, actor)).ok).toBe(true)
      expect((await h.domain.act('setAutomationOn', { id: 'au-1', on: true }, actor)).ok).toBe(true)
      expect((await h.domain.act('createSchedule', { id: 'sc-1', title: 'Dup', every: 'Daily' }, actor)).ok).toBe(false)
      expect((await h.domain.act('createAutomation', { id: 'au-1', title: 'Dup', trigger: 'On' }, actor)).ok).toBe(false)
      expect((await h.domain.act('createSchedule', { title: 'Auto SC', every: 'Weekly', agent: 'scout', note: 'n' }, actor)).ok).toBe(true)
      expect((await h.domain.act('createAutomation', { title: 'Auto AU', trigger: 'Event', agent: 'scout', note: 'n' }, actor)).ok).toBe(true)
      const autoRun = await h.domain.act('startRun', { agent: 'scout', title: 'Auto run', day: 20000, start: 600, dur: 45 }, actor)
      expect(autoRun.ok).toBe(true)
      expect(h.domain.query('run', {}, actor).items).toHaveLength(1)
      if (autoRun.ok) expect((await h.domain.act('stopRun', { id: (autoRun.value as { id: string }).id }, actor)).ok).toBe(true)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})
