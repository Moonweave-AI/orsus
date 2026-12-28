/**
 * One rule at a glance: its sentence, its vertical flow preview, next fire time, and its 30-day daily runs.
 */
import type { ReactNode } from 'react'
import { CalendarDays, ListFilter, ListChecks, MessageSquare, Sparkles, Webhook, Zap, type LucideIcon } from 'lucide-react'
import { nextFire } from '@moonweaveai/orsus-experimental-automations/types'
import { localDayOf, Spark, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import type { AutomationHistoryEntry, AutomationItem } from '../controller.ts'
import type { CustomizeT } from '../locales.ts'
import type { AutomationConnection } from './apps.ts'
import {
  MONTH_MS, actionFormOf, actionWords, sentenceStart, conditionWords, factsOf, triggerFormOf, triggerWords,
  type Names, type RuleForm, type TriggerType,
} from './model.ts'
import css from '../Automations.module.css'

const DAY_MS = 86_400_000
const DAYS_30 = 30

/** Bars a rule shows. */
export const BAR_COUNT = 14

/** Display names available to the viewer of a rule. */
export interface RuleNames {
  readonly t: CustomizeT
  readonly connections?: readonly AutomationConnection[] | undefined
  readonly agents?: readonly { readonly id: string; readonly name: string }[] | undefined
}

/**
 * The trigger and the result of a rule in words.
 * @param rule - rule.
 * @param names - copy and names.
 * @returns "when · then".
 */
export function ruleWords(rule: AutomationItem, { t, connections = [], agents = [] }: RuleNames): string {
  const names: Names = { t, connections, agents }
  const when = rule.triggerSpec === undefined ? rule.cadence : triggerWords(triggerFormOf(rule.triggerSpec, rule.cadence), names)
  const then = rule.actions === undefined || rule.actions.length === 0
    ? rule.instruction ?? ''
    : rule.actions.map(action => actionWords(actionFormOf(action), names)).join(` ${t('au.w.then')} `)
  return then === '' ? when : `${when} · ${then}`
}

/**
 * Render {@link ruleWords}.
 * @param props - rule, copy, and names.
 * @returns the sentence.
 */
export function RuleSentence({ rule, ...names }: RuleNames & { readonly rule: AutomationItem }): ReactNode {
  const words = ruleWords(rule, names)
  return <span className={css.sentence} title={words}>{words}</span>
}

/** Reasons an agent did not take a request that have their own words; any other text is shown as recorded. */
const REASONS = [
  'no-route', 'duplicate', 'cooldown', 'daily-cap', 'token-cap', 'concurrency-limit', 'paused', 'lifecycle', 'autonomy-cap', 'quiet-hours',
  'activated', 'coalesced', 'agent-busy', 'waiting-for-you', 'still-running', 'interrupted', 'declined', 'request-expired',
  'not-started', 'stopped', 'token-limit', 'refused-repeatedly', 'blocked', 'step-cap', 'page-not-written', 'already-there', 'daily-limit', 'loop', 'no-access', 'no-connection', 'cancelled',
] as const

/** Start of the detail of a step whose agent reported that there was nothing new. */
export const NOTHING_NEW = 'nothing-new: '

/** Reasons the engine records as sentences, by the code that words them. */
const SENTENCES: Readonly<Record<string, (typeof REASONS)[number]>> = {
  'overlap policy skip: an earlier run is still active': 'still-running',
  'interrupted by a restart before the run finished': 'interrupted',
  'cancelled by a newer run (overlap policy)': 'cancelled',
  'loop guard: the rule fired too often for this record': 'loop',
  'the authorizer no longer has access': 'no-access',
  'the authorizer may not use the connection': 'no-connection',
}

/**
 * Word the detail a step recorded.
 * @param t - copy.
 * @param detail - recorded detail: a reason code or a message.
 * @returns the words.
 */
export function detailWords(t: CustomizeT, detail: string): string {
  // The agent's own sentence follows the code.
  if (detail.startsWith(NOTHING_NEW)) return detail.slice(NOTHING_NEW.length)
  if (detail.startsWith('model-error: ')) return t('au.detail.model-error', { message: detail.slice('model-error: '.length) })
  const known = SENTENCES[detail] ?? REASONS.find(reason => reason === detail)
  return known === undefined ? detail : t(`au.detail.${known}`)
}

/** Step kinds that have their own words. */
const STEP_KINDS = [
  'set-property', 'move', 'create-record', 'assign', 'notify', 'ask-resident', 'mcp-call', 'http', 'a2a-call', 'app-call',
] as const

/**
 * Word what a step did.
 * @param t - copy.
 * @param kind - recorded action kind.
 * @returns the words, or the kind itself when it is unknown.
 */
export function stepWords(t: CustomizeT, kind: string): string {
  const known = STEP_KINDS.find(item => item === kind)
  return known === undefined ? kind : t(`au.did.${known}`)
}

/** The state colour of a run or step: a dot or bar, never coloured text. */
export function toneOf(state: string): 'success' | 'danger' | 'warn' | 'neutral' {
  if (state === 'succeeded' || state === 'done' || state === 'delivered' || state === 'ok') return 'success'
  if (state === 'failed' || state === 'denied' || state === 'dropped') return 'danger'
  return state === 'pending-approval' || state === 'partial' ? 'warn' : 'neutral'
}

/**
 * The latest runs as bars, oldest left; missing runs keep their place so rows line up.
 * @param props - runs newest first, and copy.
 * @returns the bars with their counts as the accessible name.
 */
export function RunBars({ runs, t }: { readonly runs: readonly AutomationHistoryEntry[]; readonly t: CustomizeT }): ReactNode {
  const shown = runs.toSorted((a, b) => a.at - b.at).slice(-BAR_COUNT)
  const tones = shown.map(run => toneOf(run.outcome ?? run.status))
  const label = shown.length === 0
    ? t('au.notRunYet')
    : t('au.bars', { n: shown.length, ok: tones.filter(tone => tone === 'success').length, failed: tones.filter(tone => tone === 'danger').length })
  return (
    <span className={css.bars} role="img" aria-label={label}>
      {Array.from({ length: BAR_COUNT }, (_, at) => {
        const tone = tones[at - (BAR_COUNT - tones.length)]
        return <i key={at} data-tone={tone} />
      })}
    </span>
  )
}

/**
 * When a rule last ran and how it ended, such as "2 h ago" or "Failed today".
 * @param rule - rule.
 * @param t - copy.
 * @param now - current time.
 * @returns the tone of the result and the text.
 */
export function lastRunWords(
  rule: AutomationItem, t: CustomizeT, now: number,
): { readonly tone: ReturnType<typeof toneOf>; readonly text: string } {
  const last = factsOf(rule, now).last
  if (last === undefined) return { tone: 'neutral', text: t('au.never') }
  const tone = toneOf(last.outcome)
  const when = whenWords(last.at, t, now)
  if (tone === 'success') return { tone, text: when }
  const state = last.outcome === 'running' ? 'au.outcome.running' : tone === 'danger' ? 'au.outcome.failed' : 'au.outcome.skipped'
  return { tone, text: t('au.stateWhen', { state: t(state), when }) }
}

/**
 * How long ago something happened, in the words the list uses.
 * @param at - Unix milliseconds.
 * @param t - copy.
 * @param now - current time.
 * @returns minutes or hours ago for today, then yesterday, the weekday, or the date.
 */
export function whenWords(at: number, t: CustomizeT, now: number): string {
  const day = new Date(at)
  const lang = document.documentElement.lang || undefined
  const passed = Math.max(0, now - at)
  if (day.toDateString() === new Date(now).toDateString()) {
    if (passed < 60_000) return t('au.justNow')
    return passed < 3_600_000
      ? t('au.minutesAgo', { n: Math.floor(passed / 60_000) })
      : t('au.hoursAgo', { n: Math.floor(passed / 3_600_000) })
  }
  if (day.toDateString() === new Date(now - DAY_MS).toDateString()) return t('au.yesterday')
  return day.toLocaleDateString(lang, passed < 7 * DAY_MS ? { weekday: 'long' } : { month: 'short', day: 'numeric' })
}

const MARKS: Record<TriggerType, readonly [LucideIcon, CategoryHue]> = {
  schedule: [CalendarDays, 'slate'], integration: [Zap, 'teal'], chat: [MessageSquare, 'indigo'], webhook: [Webhook, 'violet'],
  record: [ListChecks, 'emerald'], other: [Zap, 'slate'],
}

/**
 * The icon and category colour of a trigger type.
 * @param type - trigger kind.
 * @returns icon and category hue.
 */
export function markOf(type: TriggerType): readonly [LucideIcon, CategoryHue] {
  return MARKS[type]
}

/** One span of calendar days and the runs recorded in it. */
export interface RunSpan {
  /** Start of the first day, Unix milliseconds. */
  readonly from: number
  /** Start of the last day, Unix milliseconds. */
  readonly to: number
  readonly count: number
  readonly failed: number
}

/**
 * Runs counted into equal spans of local calendar days ending today, oldest first.
 * @param runs - kept runs.
 * @param now - current time.
 * @param spans - number of spans.
 * @param days - days per span.
 * @returns each span's days and its number of runs and failed runs.
 */
export function runSpans(runs: readonly AutomationHistoryEntry[], now: number, spans: number, days: number): readonly RunSpan[] {
  const today = new Date(now)
  const dayStart = (ahead: number): number => new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead).getTime()
  return Array.from({ length: spans }, (_, at) => {
    const first = 1 - (spans - at) * days
    const from = dayStart(first)
    const end = dayStart(first + days)
    const inside = runs.filter(run => run.at >= from && run.at < end)
    const failed = inside.filter(run => toneOf(run.outcome ?? run.status) === 'danger').length
    return { from, to: dayStart(first + days - 1), count: inside.length, failed }
  })
}

/** Daily bucket used by {@link Spans} and the overview card. */
export interface DailyRunPoint {
  readonly dayMs: number
  readonly count: number
  readonly failed: number
}

/** The host keys its counts by its own calendar day, which is the day of this computer. */
function storedDaysOf(days: Readonly<Record<string, number>>, now: number): readonly DailyRunPoint[] {
  return runSpans([], now, DAYS_30, 1).map(span => ({ dayMs: span.from, count: days[String(localDayOf(span.from))] ?? 0, failed: 0 }))
}

/**
 * Resolve the 30 single-day run counts of one rule from its retained history or `rule_stats` days.
 * @param rule - rule to inspect.
 * @param now - current epoch milliseconds.
 * @returns 30 daily points when at least one run occurred and every day is known; otherwise undefined.
 */
export function dailyRunsOf(rule: AutomationItem, now: number): readonly DailyRunPoint[] | undefined {
  const total = factsOf(rule, now).runs30d
  if (total <= 0) return undefined
  const kept = rule.history.filter(run => run.at >= now - MONTH_MS).length
  if (kept >= total) {
    const spans = runSpans(rule.history, now, DAYS_30, 1)
    if (spans.every(span => span.count === 0)) return undefined
    return spans.map(span => ({ dayMs: span.from, count: span.count, failed: span.failed }))
  }
  if (rule.runDays !== undefined) {
    const spans = storedDaysOf(rule.runDays, now)
    return spans.every(span => span.count === 0) ? undefined : spans
  }
  return undefined
}

/**
 * Sum 30 daily run counts across a set of rules when every rule's daily breakdown is recorded.
 * @param items - rules in scope.
 * @param now - current epoch milliseconds.
 * @returns 30 daily points oldest first, or undefined when no runs occurred or any rule lacks per-day data.
 */
export function aggregateDailyRuns(items: readonly AutomationItem[], now: number): readonly DailyRunPoint[] | undefined {
  const active = items.filter(item => factsOf(item, now).runs30d > 0)
  if (active.length === 0) return undefined
  const trimmed = active.map(item => item.history.filter(run => run.at >= now - MONTH_MS).length < factsOf(item, now).runs30d)
  const perRule = active.map((item, index) => (trimmed[index] === true && item.runDays !== undefined
    ? storedDaysOf(item.runDays, now)
    : trimmed[index] === true ? undefined : runSpans(item.history, now, DAYS_30, 1).map(span => ({ ...span, dayMs: span.from }))))
  if (perRule.includes(undefined)) return undefined
  // Failures are known only from retained runs, so a sum that needs stored counts states none.
  const known = !trimmed.includes(true)
  const merged = runSpans([], now, DAYS_30, 1).map((span, at) => ({
    dayMs: span.from,
    count: perRule.reduce((sum, list) => sum + (list?.[at]?.count ?? 0), 0),
    failed: known ? perRule.reduce((sum, list) => sum + (list?.[at]?.failed ?? 0), 0) : 0,
  }))
  return merged.every(day => day.count === 0) ? undefined : merged
}

/**
 * Format one {@link DailyRunPoint} date for tooltips and axis ends.
 * @param point - daily run point.
 * @param lang - document language tag.
 * @returns short localized month and day.
 */
export function formatDailyPointDate(point: DailyRunPoint, lang: string | undefined): string {
  return new Date(point.dayMs).toLocaleDateString(lang, { month: 'short', day: 'numeric' })
}

/**
 * True daily columns over the last 30 days, with dates and counts on hover.
 * Nothing is drawn when a rule never ran in the last 30 days or when per-day counts were not recorded.
 * @param props - rule, current time, copy, and whether to draw the wide detail form with axis dates.
 * @returns the picture, or `null`.
 */
export function Spans({ rule, t, now, large }: {
  readonly rule: AutomationItem
  readonly t: CustomizeT
  readonly now: number
  readonly large?: boolean | undefined
}): ReactNode {
  const days = dailyRunsOf(rule, now)
  // In the table, one or two columns say less than the number beside them.
  if (days === undefined || (large !== true && days.filter(day => day.count > 0).length < 3)) return null
  const lang = document.documentElement.lang || undefined
  const points = days.map(day => ({
    value: day.count,
    text: t(day.failed === 0 ? 'au.spanRuns' : 'au.spanFailed', {
      date: formatDailyPointDate(day, lang),
      n: day.count,
      failed: day.failed,
    }),
  }))
  const first = days[0]
  return (
    <Spark
      className={large === true ? css.spansLarge : css.spans}
      height={large === true ? 36 : 22}
      label={t('au.runsByDay')}
      points={points}
      {...large === true && first !== undefined ? { from: formatDailyPointDate(first, lang), to: t('au.today') } : {}}
    />
  )
}

function validTimeZone(zone: string | undefined): string | undefined {
  if (zone === undefined || zone === '') return undefined
  try {
    Intl.DateTimeFormat(undefined, { timeZone: zone })
  } catch (_rangeError) {
    // Unrecognized stored IANA zones fall back to the local zone or UTC offset.
    return undefined
  }
  return zone
}

/**
 * Compute the next scheduled fire timestamp for an enabled schedule rule.
 * @param rule - candidate automation item.
 * @param now - current epoch milliseconds.
 * @returns next fire timestamp in epoch milliseconds, or undefined for disabled or event rules.
 */
export function nextRuleFire(rule: AutomationItem, now: number): number | undefined {
  if (!rule.on) return undefined
  const spec = rule.triggerSpec
  if (spec === undefined || spec['kind'] !== 'schedule') return undefined
  if (typeof spec['everyMinutes'] === 'number' && Number.isFinite(spec['everyMinutes']) && spec['everyMinutes'] >= 1) {
    return nextFire({ everyMinutes: spec['everyMinutes'] }, now)
  }
  const rawZone = typeof spec['timeZone'] === 'string' ? validTimeZone(spec['timeZone']) : undefined
  const fallbackZone = validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
  const timeZone = rawZone ?? (typeof spec['utcOffsetMinutes'] === 'number' ? undefined : fallbackZone)
  const utcOffsetMinutes = typeof spec['utcOffsetMinutes'] === 'number' && Number.isFinite(spec['utcOffsetMinutes'])
    ? spec['utcOffsetMinutes']
    : -new Date(now).getTimezoneOffset()
  try {
    if (typeof spec['cron'] === 'string' && spec['cron'].trim() !== '') {
      return nextFire({ cron: spec['cron'], utcOffsetMinutes, ...(timeZone === undefined ? {} : { timeZone }) }, now)
    }
    const weekly = spec['weekly']
    if (typeof weekly === 'object' && weekly !== null && !Array.isArray(weekly)) {
      const days = Array.isArray(weekly['days']) ? weekly['days'].filter((d): d is number => typeof d === 'number') : []
      const minute = typeof weekly['minute'] === 'number' ? weekly['minute'] : undefined
      if (days.length > 0 && minute !== undefined) {
        return nextFire({ weekly: { days, minute }, utcOffsetMinutes, ...(timeZone === undefined ? {} : { timeZone }) }, now)
      }
    }
  } catch (_cronError) {
    // Unparseable cron expressions have no next fire time.
    return undefined
  }
  return undefined
}

/**
 * Tidy top-to-bottom preview of a rule's trigger, conditions, and steps.
 * @param props - rule form and localized names.
 * @returns vertical flow preview.
 */
export function FlowPreview({ form, names }: { readonly form: RuleForm; readonly names: Names }): ReactNode {
  const { t } = names
  const [TriggerMark] = markOf(form.trigger.type)
  const when = triggerWords(form.trigger, names)
  const only = form.conditionsKept ? t('au.conditionsKeptShort') : conditionWords(form, names)
  return (
    <ol className={css.flowList} aria-label={t('au.flowPreview')}>
      <li className={css.flowNode}>
        <div className={css.flowNodeHead}>
          <TriggerMark size={14} aria-hidden="true" />
          <span>{t('au.startsWhen')}</span>
        </div>
        <div className={css.flowNodeBody}>{when}</div>
      </li>
      {form.trigger.type !== 'schedule' && (
        <li className={css.flowNode} data-quiet={only === '' || undefined}>
          <div className={css.flowNodeHead}>
            <ListFilter size={14} aria-hidden="true" />
            <span>{t('au.onlyIf')}</span>
          </div>
          <div className={css.flowNodeBody}>{only === '' ? t('au.flowAlways') : only}</div>
        </li>
      )}
      {form.actions.map((action, index) => {
        const detail = action.kind === 'ask-resident'
          ? action.instruction.trim()
          : action.kind === 'notify'
            ? action.text.trim()
            : ''
        return (
          <li key={index} className={css.flowNode}>
            <div className={css.flowNodeHead}>
              <Sparkles size={14} aria-hidden="true" />
              <span>{t('au.step', { n: index + 1 })}</span>
            </div>
            <div className={css.flowNodeBody}>{sentenceStart(actionWords(action, names))}</div>
            {detail !== '' && <div className={css.flowNodeNote}>{detail}</div>}
          </li>
        )
      })}
    </ol>
  )
}
