/**
 * Ritual templates: default schedule, page, and delivery phases per kind, and page rendering.
 * @module @moonweaveai/dsh-experimental-rituals/templates
 */

import { assertNever } from '@moonweaveai/dsh-util-values'
import { RitualInvalid } from './errors.ts'
import { PAGE_PLACEHOLDERS, RITUAL_KINDS } from './types.ts'
import type { RitualKind, RitualPhaseSpec, RitualSchedule, RitualTemplate } from './types.ts'

/** Tunable template inputs. The plugin `Config` supplies them. */
export interface TemplateSettings {
  /** IANA zone of the template schedules. */
  readonly timeZone: string
  /** Local date `YYYY-MM-DD` that anchors the sprint cadence. */
  readonly anchorDate: string
  /** Lines each stand-up participant writes. */
  readonly standupLines: number
  /** Weeks in a sprint. */
  readonly sprintWeeks: number
  readonly standupTime: string
  readonly weeklyReviewTime: string
  readonly monthlyObjectivesTime: string
  readonly sprintPlanningTime: string
  readonly sprintReviewTime: string
  readonly retroTime: string
  /** Minutes from the occurrence to the facilitator phase. */
  readonly facilitatorDelayMinutes: number
}

const TITLES: Readonly<Record<RitualKind, string>> = {
  'standup': 'Daily stand-up',
  'weekly-review': 'Weekly review',
  'monthly-objectives': 'Monthly objectives review',
  'sprint-planning': 'Sprint planning',
  'sprint-review': 'Sprint review',
  'incident': 'War room',
  'retro': 'Retrospective',
}

const PAGES: Readonly<Record<RitualKind, string>> = {
  'standup': [
    '# {{ritual}} {{date}} ({{circle}})',
    'Facilitator: {{facilitator}}',
    'Participants: {{participants}}',
    '',
    '{{lines}}',
  ].join('\n'),
  'weekly-review': [
    '# {{ritual}} {{date}} ({{circle}})',
    'Facilitator: {{facilitator}}',
    'Participants: {{participants}}',
    '',
    '## Pre-read',
    '## Decision log',
  ].join('\n'),
  'monthly-objectives': [
    '# {{ritual}} {{date}} ({{circle}})',
    'Facilitator: {{facilitator}}',
    'Participants: {{participants}}',
    '',
    '## Objectives and key results',
    '## Risks',
    '## Decision log',
  ].join('\n'),
  'sprint-planning': [
    '# {{ritual}} {{date}} ({{circle}})',
    'Facilitator: {{facilitator}}',
    'Participants: {{participants}}',
    '',
    '## Sprint goal',
    '## Capacity and commitments',
    '## Backlog',
  ].join('\n'),
  'sprint-review': [
    '# {{ritual}} {{date}} ({{circle}})',
    'Facilitator: {{facilitator}}',
    'Participants: {{participants}}',
    '',
    '## Delivered',
    '## Not delivered and why',
    '## Feedback',
  ].join('\n'),
  'incident': [
    '# {{ritual}} {{date}} ({{circle}})',
    'Facilitator: {{facilitator}}',
    'Participants: {{participants}}',
    '',
    '## Status',
    '## Timeline',
    '## Next update',
  ].join('\n'),
  'retro': [
    '# {{ritual}} {{date}} ({{circle}})',
    'Facilitator: {{facilitator}}',
    'Participants: {{participants}}',
    '',
    '## Specification (unclear goals, constraints, or roles)',
    '## Inter-agent misalignment (handoffs, ignored messages, conflicting assumptions)',
    '## Verification (missing or weak checks before accepting work)',
    '## Action items',
  ].join('\n'),
}

function phases(kind: RitualKind, settings: TemplateSettings): readonly RitualPhaseSpec[] {
  const delay = settings.facilitatorDelayMinutes
  switch (kind) {
    case 'standup':
      return [
        {
          name: 'write', audience: 'participants', offsetMinutes: 0,
          instruction: `Write exactly ${String(settings.standupLines)} lines into the stand-up page: what you finished, what you do next, and what blocks you.`,
        },
        {
          name: 'collect', audience: 'facilitator', offsetMinutes: delay,
          instruction: 'Read the stand-up page, turn each blocker into a task with an owner, and note who did not write.',
        },
      ]
    case 'weekly-review':
      return [
        {
          name: 'pre-read', audience: 'facilitator', offsetMinutes: 0,
          instruction: 'Compile the pre-read from the sections below into the page, then post the decisions taken to the decision log page.',
        },
        {
          name: 'react', audience: 'participants', offsetMinutes: delay,
          instruction: 'Read the pre-read and add clarifying questions, reactions, or objections to the parked decisions.',
        },
      ]
    case 'monthly-objectives':
      return [
        {
          name: 'pre-read', audience: 'facilitator', offsetMinutes: 0,
          instruction: 'Compile the monthly pre-read from the sections below: objective progress, risks, and parked decisions.',
        },
        {
          name: 'react', audience: 'participants', offsetMinutes: delay,
          instruction: 'Read the pre-read and add questions, reactions, or objections to the objectives and parked decisions.',
        },
      ]
    case 'sprint-planning':
      return [
        {
          name: 'commit', audience: 'participants', offsetMinutes: 0,
          instruction: 'Write your capacity for the sprint and the work you commit to into the planning page.',
        },
        {
          name: 'plan', audience: 'facilitator', offsetMinutes: delay,
          instruction: 'Read the commitments, resolve overlaps, and write the sprint goal and backlog into the planning page.',
        },
      ]
    case 'sprint-review':
      return [
        {
          name: 'report', audience: 'participants', offsetMinutes: 0,
          instruction: 'Write what you delivered this sprint, with evidence, and what you did not deliver and why.',
        },
        {
          name: 'summarize', audience: 'facilitator', offsetMinutes: delay,
          instruction: 'Compile the reports into the review page and list the follow-up tasks.',
        },
      ]
    case 'incident':
      return [
        {
          name: 'join', audience: 'facilitator', offsetMinutes: 0,
          instruction: 'Open the war room page, assign roles, and post the first status update.',
        },
        {
          name: 'status', audience: 'participants', offsetMinutes: 0,
          instruction: 'Join the war room: write what you know and what you are checking into the page.',
        },
      ]
    case 'retro':
      return [
        {
          name: 'reflect', audience: 'participants', offsetMinutes: 0,
          instruction: 'Write what went wrong under the page headings: specification, inter-agent misalignment, and verification.',
        },
        {
          name: 'actions', audience: 'facilitator', offsetMinutes: delay,
          instruction: 'Group the notes by category and record each action item as a task or a charter proposal.',
        },
      ]
    /* v8 ignore next 2 -- buildTemplate evaluates schedule() first, so an unknown kind throws there. */
    default:
      return assertNever(kind, 'ritual kind')
  }
}

function schedule(kind: RitualKind, settings: TemplateSettings): RitualSchedule {
  const { timeZone } = settings
  switch (kind) {
    case 'standup':
      return { kind: 'weekly', time: settings.standupTime, timeZone, weekdays: [1, 2, 3, 4, 5] }
    case 'weekly-review':
      return { kind: 'weekly', time: settings.weeklyReviewTime, timeZone, weekdays: [5] }
    case 'monthly-objectives':
      return { kind: 'monthly', time: settings.monthlyObjectivesTime, timeZone, dayOfMonth: 1 }
    case 'sprint-planning':
      return { kind: 'every-weeks', time: settings.sprintPlanningTime, timeZone, weekday: 1, intervalWeeks: settings.sprintWeeks, anchorDate: settings.anchorDate }
    case 'sprint-review':
      return { kind: 'every-weeks', time: settings.sprintReviewTime, timeZone, weekday: 5, intervalWeeks: settings.sprintWeeks, anchorDate: settings.anchorDate }
    case 'incident':
      return { kind: 'manual' }
    case 'retro':
      return { kind: 'every-weeks', time: settings.retroTime, timeZone, weekday: 5, intervalWeeks: settings.sprintWeeks, anchorDate: settings.anchorDate }
    default:
      return assertNever(kind, 'ritual kind')
  }
}

/**
 * Build the template of one kind.
 * @param kind - ritual kind.
 * @param settings - configured times, zone, and counts.
 * @returns the template.
 */
export function buildTemplate(kind: RitualKind, settings: TemplateSettings): RitualTemplate {
  return { kind, title: TITLES[kind], schedule: schedule(kind, settings), pageTemplate: PAGES[kind], phases: phases(kind, settings) }
}

/**
 * Build the templates of every kind.
 * @param settings - configured times, zone, and counts.
 * @returns one template per kind in {@link RITUAL_KINDS} order.
 */
export function buildTemplates(settings: TemplateSettings): readonly RitualTemplate[] {
  return RITUAL_KINDS.map(kind => buildTemplate(kind, settings))
}

/**
 * Read the title of a kind.
 * @param kind - ritual kind.
 * @returns the human-readable title.
 */
export function kindTitle(kind: RitualKind): string {
  return TITLES[kind]
}

const PLACEHOLDER = /\{\{\s*([^{}\s]*)\s*\}\}/g

/**
 * Check that a page template uses only known placeholders.
 * @param template - page text.
 * @throws RitualInvalid when the text is blank or names an unknown placeholder.
 */
export function checkPageTemplate(template: string): void {
  if (template.trim().length === 0) throw new RitualInvalid('pageTemplate is blank')
  template.replace(PLACEHOLDER, (whole, name: string) => {
    if (!(PAGE_PLACEHOLDERS as readonly string[]).includes(name)) throw new RitualInvalid(`pageTemplate uses unknown placeholder '${name}'`)
    return whole
  })
}

/**
 * Render a checked page template.
 * @param template - page text that passed {@link checkPageTemplate}.
 * @param values - text for each placeholder.
 * @returns the page with every placeholder replaced.
 */
export function renderPage(template: string, values: Readonly<Record<(typeof PAGE_PLACEHOLDERS)[number], string>>): string {
  return template.replace(PLACEHOLDER, (_whole, name: (typeof PAGE_PLACEHOLDERS)[number]) => values[name])
}
