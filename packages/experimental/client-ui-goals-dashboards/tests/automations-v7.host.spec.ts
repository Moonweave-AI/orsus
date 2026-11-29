/** Schedule drafts, overlap, run receipts, and the next-runs preview. */
import { describe, expect, it } from 'vitest'
import { AutomationId, AutomationRunId, type AutomationRuleView, type AutomationRun } from '@moonweaveai/dsh-experimental-automations/types'
import { draftFromRule } from '../src/automations/draft-from-rule.ts'
import { blankDraft, editOverlap, editTriggerKind } from '../src/automations/edit.ts'
import { toRun } from '../src/automations/project.ts'
import { upcomingRuns } from '../src/automations/schedule-preview.ts'
import { triggerSpecs } from '../src/automations/vocabulary.ts'
import type { EditorDraft } from '../src/automations/types.ts'

const limits = { maxActions: 3, maxConditions: 4, maxFieldChars: 100 }

function rule(patch: Partial<AutomationRuleView>): AutomationRuleView {
  return {
    id: 'a1', scopePage: 'page', authorizer: 'user', name: 'Rule', enabled: true, revision: 1, createdAt: 1, updatedAt: 1,
    trigger: { kind: 'record.created' }, conditions: { kind: 'all', of: [] },
    actions: [{ kind: 'set-property', propertyId: 'status', value: 'done' }], origin: { kind: 'native' }, ...patch,
  } as AutomationRuleView
}

describe('draftFromRule schedule and overlap', () => {
  it('projects interval, weekly, and cron timing and the overlap policy', () => {
    expect(draftFromRule(rule({ trigger: { kind: 'schedule', everyMinutes: 5 } })).triggerFields).toEqual({ mode: 'interval', everyMinutes: '5' })
    const weekly = draftFromRule(rule({
      overlap: 'queue', trigger: { kind: 'schedule', weekly: { days: [1, 5], minute: 545 }, utcOffsetMinutes: 60 },
    }))
    expect(weekly.triggerFields).toEqual({ mode: 'weekly', days: '1,5', time: '09:05', utcOffsetMinutes: '60' })
    expect(weekly.overlap).toBe('queue')
    const cron = draftFromRule(rule({ trigger: { kind: 'schedule', cron: '*/5 * * * *', utcOffsetMinutes: 0 } }))
    expect(cron.triggerFields).toEqual({ mode: 'cron', cron: '*/5 * * * *', utcOffsetMinutes: '0' })
    expect(cron).not.toHaveProperty('overlap')
  })
})

describe('run projection', () => {
  it('keeps duration, session, and the manual starter', () => {
    const run = {
      id: AutomationRunId('r'), ruleId: AutomationId('a1'), ruleRevision: 1, eventId: 'e1', eventKind: 'record.created', outcome: 'cancelled',
      startedAt: 1, manualBy: 'user',
      receipts: [
        { index: 0, kind: 'ask-resident', status: 'done', durationMs: 12, sessionId: 's-1' },
        { index: 1, kind: 'notify', status: 'done' },
      ],
    } satisfies AutomationRun
    expect(toRun(run)).toMatchObject({ manualBy: 'user', receipts: [{ durationMs: 12, sessionId: 's-1' }, { index: 1 }] })
    expect(toRun(run).receipts[1]).not.toHaveProperty('durationMs')
    expect(toRun({ ...run, manualBy: undefined })).not.toHaveProperty('manualBy')
  })
})

describe('editing helpers', () => {
  it('starts a schedule in interval mode, sets and clears the overlap policy', () => {
    const scheduled = editTriggerKind(blankDraft('page'), 'schedule')
    expect(scheduled.triggerFields).toEqual({ mode: 'interval' })
    expect(editTriggerKind(scheduled, 'mention').triggerFields).toEqual({})
    const skipped = editOverlap(scheduled, 'skip')
    expect(skipped.overlap).toBe('skip')
    expect(editOverlap(skipped, '')).not.toHaveProperty('overlap')
  })

  it('shows only the fields of the chosen timing mode', () => {
    const keys = (mode: string | undefined) => triggerSpecs('schedule', mode === undefined ? {} : { mode }).map(spec => spec.key)
    expect(keys(undefined)).toEqual(['mode', 'everyMinutes'])
    expect(keys('weekly')).toEqual(['mode', 'days', 'time', 'utcOffsetMinutes'])
    expect(keys('cron')).toEqual(['mode', 'cron', 'utcOffsetMinutes'])
    expect(keys('other')).toEqual(['mode'])
    expect(triggerSpecs('webhook', {}).map(spec => spec.key)).toEqual(['hook'])
  })
})

describe('upcomingRuns', () => {
  const base: EditorDraft = {
    ...blankDraft('page'), name: 'n', triggerKind: 'schedule',
    actions: [{ kind: 'set-property', fields: { propertyId: 'status', value: 'done' } }],
  }
  it('lists the next fires of a valid schedule and nothing otherwise', () => {
    const weekly = { ...base, triggerFields: { mode: 'weekly', days: '0,1,2,3,4,5,6', time: '10:00', utcOffsetMinutes: '0' } }
    const at = Date.UTC(2030, 0, 1, 9, 0)
    expect(upcomingRuns(weekly, limits, at, 3)).toEqual([Date.UTC(2030, 0, 1, 10), Date.UTC(2030, 0, 2, 10), Date.UTC(2030, 0, 3, 10)])
    expect(upcomingRuns({ ...base, triggerFields: { mode: 'cron', cron: 'bad' } }, limits, at, 3)).toEqual([])
    expect(upcomingRuns({ ...base, triggerKind: 'mention' }, limits, at, 3)).toEqual([])
    expect(upcomingRuns({ ...base, name: '', scopePage: '', triggerFields: { everyMinutes: '60' } }, limits, at, 1)).toEqual([Date.UTC(2030, 0, 1, 10)])
  })
})
