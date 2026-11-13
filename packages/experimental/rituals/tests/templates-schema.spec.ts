import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  RitualActionFailed, RitualCircleNotFound, RitualClosed, RitualInvalid, RitualNoActionSink, RitualNotFound,
  RitualRunClosed, RitualRunNotFound,
} from '../src/errors.ts'
import { parkedKey, parkedSchema, ritualDomainSpec, ritualSchema, runSchema } from '../src/schema.ts'
import { buildTemplate, buildTemplates, checkPageTemplate, kindTitle, renderPage, type TemplateSettings } from '../src/templates.ts'
import { CircleId } from '@moonweaveai/dsh-experimental-org/types'
import { PAGE_PLACEHOLDERS, RITUAL_KINDS, RitualId, RitualRunId, ritualRunId } from '../src/types.ts'

const settings: TemplateSettings = {
  timeZone: 'UTC', anchorDate: '2026-11-09', standupLines: 3, sprintWeeks: 2, standupTime: '09:30', weeklyReviewTime: '16:00',
  monthlyObjectivesTime: '10:00', sprintPlanningTime: '10:00', sprintReviewTime: '15:00', retroTime: '16:00', facilitatorDelayMinutes: 30,
}

describe('templates', () => {
  it('builds one template per kind with two phases', () => {
    const templates = buildTemplates(settings)
    expect(templates.map(template => template.kind)).toEqual([...RITUAL_KINDS])
    for (const template of templates) {
      expect(template.phases).toHaveLength(2)
      expect(template.title).toBe(kindTitle(template.kind))
      expect(() => checkPageTemplate(template.pageTemplate)).not.toThrow()
    }
  })

  it('schedules stand-ups on working days and war rooms by hand', () => {
    expect(buildTemplate('standup', settings).schedule).toEqual({ kind: 'weekly', time: '09:30', timeZone: 'UTC', weekdays: [1, 2, 3, 4, 5] })
    expect(buildTemplate('incident', settings).schedule).toEqual({ kind: 'manual' })
    expect(buildTemplate('monthly-objectives', settings).schedule).toMatchObject({ kind: 'monthly', dayOfMonth: 1 })
    expect(buildTemplate('retro', settings).schedule).toMatchObject({ kind: 'every-weeks', weekday: 5, intervalWeeks: 2 })
  })

  it('orders the stand-up phases by the facilitator delay and names the line count', () => {
    const phases = buildTemplate('standup', { ...settings, standupLines: 5, facilitatorDelayMinutes: 45 }).phases
    expect(phases.map(phase => [phase.audience, phase.offsetMinutes])).toEqual([['participants', 0], ['facilitator', 45]])
    expect(phases[0]?.instruction).toContain('exactly 5 lines')
  })

  it('names the three MAST categories on the retrospective page', () => {
    const page = buildTemplate('retro', settings).pageTemplate
    expect(page).toMatch(/Specification/)
    expect(page).toMatch(/Inter-agent misalignment/)
    expect(page).toMatch(/Verification/)
  })

  it('rejects an unknown kind', () => {
    expect(() => buildTemplate('nope' as never, settings)).toThrow(/unreachable variant/)
  })
})

describe('page templates', () => {
  it('renders every placeholder and tolerates inner spaces', () => {
    const values = Object.fromEntries(PAGE_PLACEHOLDERS.map(name => [name, `<${name}>`])) as Record<(typeof PAGE_PLACEHOLDERS)[number], string>
    expect(renderPage('{{date}} {{ ritual }} {{circle}} {{lines}} {{participants}} {{facilitator}}', values))
      .toBe('<date> <ritual> <circle> <lines> <participants> <facilitator>')
  })

  it('rejects blank text and unknown placeholders', () => {
    expect(() => checkPageTemplate('  ')).toThrow(/blank/)
    expect(() => checkPageTemplate('{{nope}}')).toThrow(/unknown placeholder 'nope'/)
    expect(() => checkPageTemplate('{{}}')).toThrow(/unknown placeholder ''/)
    expect(() => checkPageTemplate('{{date}}')).not.toThrow()
  })
})

describe('ids and errors', () => {
  it('derives one run id per ritual and instant', () => {
    expect(ritualRunId(RitualId('r'), 5)).toBe('r@5')
    expect(RitualRunId('x')).toBe('x')
  })

  it('carries a stable code and the failed subject', () => {
    const id = RitualId('r')
    const run = RitualRunId('r@1')
    const errors = [
      new RitualClosed(), new RitualInvalid('why'), new RitualNotFound(id), new RitualCircleNotFound(CircleId('c')),
      new RitualRunNotFound(run), new RitualRunClosed(run), new RitualNoActionSink(), new RitualActionFailed(run, new Error('x')),
    ]
    expect(errors.map(error => error.code)).toEqual([
      'closed', 'invalid', 'ritual-not-found', 'circle-not-found', 'run-not-found', 'run-closed', 'no-action-sink', 'action-failed',
    ])
    expect(errors.map(error => error.name)).toContain('RitualActionFailed')
    expect((errors[7] as RitualActionFailed).cause).toBeInstanceOf(Error)
  })
})

describe('stored schemas', () => {
  const human = { kind: 'human', principal: 'ada' }
  const ritual = {
    id: 'r', kind: 'standup', circleId: 'c', schedule: { kind: 'weekly', time: '09:30', timeZone: 'UTC', weekdays: [1] },
    participants: [human, { kind: 'agent', resident: 'res' }], facilitator: human, pageTemplate: 'x', facilitatorDelayMinutes: 30,
    enabled: true, createdAt: 1,
  }

  it('parses a ritual and rejects a malformed schedule', () => {
    expect(ritualSchema.parse(ritual).participants[1]).toEqual({ kind: 'agent', resident: ResidentId('res') })
    for (const schedule of [
      { kind: 'every-weeks', time: '10:00', timeZone: 'UTC', weekday: 1, intervalWeeks: 2, anchorDate: '2026-11-09' },
      { kind: 'monthly', time: '10:00', timeZone: 'UTC', dayOfMonth: 8 },
      { kind: 'manual' },
    ]) expect(ritualSchema.safeParse({ ...ritual, schedule }).success).toBe(true)
    for (const intervalWeeks of [0, 53, 100000]) {
      const schedule = { kind: 'every-weeks', time: '10:00', timeZone: 'UTC', weekday: 1, intervalWeeks, anchorDate: '2026-11-09' }
      expect(ritualSchema.safeParse({ ...ritual, schedule }).success).toBe(false)
    }
    expect(ritualSchema.safeParse({ ...ritual, schedule: { kind: 'weekly', time: '9', timeZone: 'UTC', weekdays: [1] } }).success).toBe(false)
  })

  it('parses a run with deliveries, a decision log, and items', () => {
    const run = {
      id: 'r@1', ritualId: 'r', scheduledFor: 1, startedAt: 2, reason: 'why', page: '', state: 'open',
      phases: [{
        name: 'write', audience: 'participants', dueAt: 1, deliveredAt: 2,
        deliveries: [{ member: human, outcome: 'delivered' }, { member: human, outcome: 'dropped', detail: 'no-route' }],
      }],
      decisionLog: [{ decision: 'd', summary: 's', at: 3 }],
      items: [{ text: 't', disposition: 'task', category: 'verification', owner: human, ref: 'task-1', at: 4 }],
    }
    expect(runSchema.safeParse(run).success).toBe(true)
    expect(runSchema.safeParse({ ...run, phases: [{ ...run.phases[0], deliveries: [{ member: human, outcome: 'failed' }] }] }).success).toBe(false)
  })

  it('parses a parked decision and keys it by ritual and decision', () => {
    expect(parkedSchema.safeParse({ ritualId: 'r', decision: 'd', note: 'n', at: 1 }).success).toBe(true)
    expect(parkedKey(RitualId('r'), 'd' as never)).toBe('r:d')
    expect(ritualDomainSpec.name).toBe('ritual')
  })
})
