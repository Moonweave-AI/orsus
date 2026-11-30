/** Host tests for the `run`, `schedule`, and `automation` kinds and actions in workspace-work. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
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
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('creates, updates, pauses, runs manually, deletes, and undoes schedules and automations', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const sc = await h.domain.act('createSchedule', { id: 'sc-1', title: 'Morning brief', every: 'Daily 09:00', notify: true }, actor)
      expect(sc.ok).toBe(true)
      expect((await h.domain.act('updateSchedule', { id: 'sc-1', patch: { title: 'Daily brief', overlap: 'skip' } }, actor)).ok).toBe(true)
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
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})
