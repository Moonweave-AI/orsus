/**
 * The "Works on its own" setting of an agent, stored in its charter: the `heartbeat` section holds what to look
 * after, how often, and the working hours; the `works-alone` duty holds the switch, the events, what the agent may
 * do without asking, and the daily limit. Heartbeat and duty admission run it.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/works-alone
 */

import { DutyId, type AutonomyLevel, type Charter, type CharterDraft } from '@moonweaveai/orsus-experimental-resident'
import type { WorksAloneAllow, WorksAloneEvent, WorksAloneSettings } from './types.ts'

/** Charter duty this setting writes; heartbeat leaves an agent whose duty of this id has no heartbeat trigger alone. */
const WORKS_ALONE_DUTY_ID = 'works-alone'

/** Longest text of one thing to look after, and most such lines; the charter stores one line each. */
export const WORKS_ALONE_LINE_CHARS = 280
/** Most lines of {@link WorksAloneSettings.instructions}. */
export const WORKS_ALONE_MAX_LINES = 24

/** `space/changed` reasons that each event choice listens to. */
export const WORKS_ALONE_REASONS: Readonly<Record<WorksAloneEvent, readonly string[]>> = {
  task: ['task-transition', 'task-reopened', 'task-bulk', 'run-submitted'],
  comment: ['comment-added'],
}

const LEVELS: Readonly<Record<WorksAloneAllow, AutonomyLevel>> = { tell: 1, ask: 2, act: 3 }
const EVENT_TRIGGER = 'on-change'

const DEFAULTS: WorksAloneSettings = {
  enabled: false, instructions: '', everyMinutes: 240, events: [], hours: { start: '09:00', end: '18:00' },
  timeZone: 'UTC', allow: 'ask', dailyLimit: 6,
}

/**
 * Split the person's text into the lines the charter stores.
 * @param instructions - free text.
 * @returns non-empty trimmed lines.
 */
export function instructionLines(instructions: string): string[] {
  return instructions.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '')
}

/** What heartbeat resolved from a charter section: its own defaults fill what the section leaves out. */
export interface ResolvedLooks {
  readonly intervalMinutes: number
  readonly timeZone: string
  readonly activeHours?: { readonly start: string; readonly end: string } | undefined
}

/**
 * Read the setting in force out of a charter: the "Works on its own" duty if it has one, else a role duty that
 * already looks around on a heartbeat, as heartbeat chooses it.
 * @param charter - current charter.
 * @param resolved - heartbeat's reading of the section; omit on a Host without heartbeat.
 * @returns the settings in force, or the defaults of an agent that does not look around and was never set up.
 */
export function readWorksAlone(charter: Charter, resolved?: ResolvedLooks): WorksAloneSettings {
  const duty = charter.duties.find(entry => entry.id === WORKS_ALONE_DUTY_ID)
    ?? charter.duties.find(entry => entry.triggers.some(trigger => trigger.kind === 'heartbeat'))
  const section = charter.heartbeat
  if (duty === undefined || section === undefined) return DEFAULTS
  const hours = section.activeHours ?? resolved?.activeHours
  const listened = duty.triggers.find(trigger => trigger.kind === EVENT_TRIGGER)?.config['events']
  return {
    enabled: duty.triggers.some(trigger => trigger.kind === 'heartbeat'),
    // A role duty without a checklist is described by its own procedure.
    instructions: (section.checklist ?? []).join('\n') || (duty.id === WORKS_ALONE_DUTY_ID ? ''
      : typeof duty.procedure === 'string' ? duty.procedure : duty.procedure.skill),
    everyMinutes: section.intervalMinutes ?? resolved?.intervalMinutes ?? DEFAULTS.everyMinutes,
    events: (Object.keys(WORKS_ALONE_REASONS) as WorksAloneEvent[])
      .filter(event => Array.isArray(listened) && listened.includes(event)),
    hours: hours === undefined ? null : { start: hours.start, end: hours.end },
    timeZone: section.timeZone ?? resolved?.timeZone ?? DEFAULTS.timeZone,
    allow: duty.autonomy >= 3 ? 'act' : duty.autonomy === 2 ? 'ask' : 'tell',
    dailyLimit: duty.maxActivationsPerDay,
  }
}

function keptSection(charter: Charter): Omit<NonNullable<Charter['heartbeat']>, 'activeHours'> {
  const { activeHours: _replaced, ...kept } = charter.heartbeat ?? {}
  return kept
}

/**
 * Build the charter amendment that stores the settings, keeping every other duty.
 * @param charter - current charter.
 * @param settings - validated settings.
 * @returns the fields to amend.
 */
export function writeWorksAlone(charter: Charter, settings: WorksAloneSettings): Partial<CharterDraft> {
  const triggers = [
    ...settings.enabled ? [{ kind: 'heartbeat', config: {} }] : [],
    ...settings.events.length === 0 ? [] : [{ kind: EVENT_TRIGGER, config: { events: [...settings.events] } }],
  ]
  return {
    heartbeat: {
      // Fields this form does not show are kept.
      ...keptSection(charter),
      intervalMinutes: settings.everyMinutes,
      jitterMinutes: Math.min(5, Math.floor(settings.everyMinutes / 10)),
      timeZone: settings.timeZone,
      ...settings.hours === null ? {} : { activeHours: settings.hours },
      checklist: instructionLines(settings.instructions),
    },
    duties: [
      // First, so duty admission routes the tick to this duty and applies its limits.
      {
        id: DutyId(WORKS_ALONE_DUTY_ID),
        kind: 'watch',
        triggers,
        procedure: 'Look after what the checklist names. Do not repeat what you already reported.',
        output: 'message',
        autonomy: LEVELS[settings.allow],
        topicKey: { template: '{topicHint}' },
        cooldownMs: 0,
        maxActivationsPerDay: settings.dailyLimit,
      },
      ...charter.duties.filter(duty => duty.id !== WORKS_ALONE_DUTY_ID),
    ],
  }
}
