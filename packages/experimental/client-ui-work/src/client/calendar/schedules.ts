/**
 * Calendar domain projections: category hues, agent run status, multi-day project phase and milestone bands,
 * and upcoming occurrence expansion for `schedule` automation entities.
 */

import { CATEGORY_HUES, categoryHueOf, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import type { Block, Id, Milestone, Project, Run, Task } from '../projects/model.tsx'
const DAY_MS = 86_400_000
const DEFAULT_MINUTE = 9 * 60
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6] as const
const WEEKDAYS = [1, 2, 3, 4, 5] as const
const ENGLISH_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const ENGLISH_DAY_RE = /^(sun|mon|tue|wed|thu|fri|sat)(?:s|(?:day|sday|nesday|rsday|urday)s?)?$/
const CHINESE_DAYS: Readonly<Record<string, number>> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

/** Schedule record with optional host-projected `triggerSpec`. */
export interface CalendarScheduleInput {
  readonly id: string
  readonly title: string
  readonly owner: string
  readonly every: string
  readonly paused: boolean
  readonly project?: string | undefined
  readonly instruction?: string | undefined
  readonly triggerSpec?: Readonly<Record<string, unknown>> | undefined
}

/** One projected future automation occurrence rendered as an outline in the agent lane. */
export interface PlannedScheduleRun {
  readonly id: string
  readonly scheduleId: string
  readonly title: string
  readonly owner: string
  readonly every: string
  readonly project?: string | undefined
  readonly instruction?: string | undefined
  readonly day: number
  readonly from: number
  readonly to: number
}

/** Multi-day all-day band representing a dated milestone or active project phase across a range. */
export interface CalendarBand {
  readonly id: string
  readonly kind: 'milestone' | 'phase'
  readonly projectId: Id
  readonly title: string
  readonly hue: CategoryHue
  readonly startCol: number
  readonly spanCols: number
  readonly row: number
  readonly milestone?: Milestone | undefined
}

const KNOWN_PROJECT_HUES: Readonly<Record<string, CategoryHue>> = {
  launch: 'orange', finance: 'emerald', onboard: 'sky', kb: 'amber',
}

/**
 * Resolve a `CategoryHue` for a project from its stored hue token or stable id.
 * @param project - project entity, if found.
 * @param fallbackId - fallback project id when the entity is absent.
 * @returns a theme category hue.
 */
export function projectCategoryHue(project: Project | undefined, fallbackId = ''): CategoryHue {
  const id = project?.id ?? fallbackId
  const known = KNOWN_PROJECT_HUES[id]
  if (known !== undefined) return known
  const raw = project?.hue ?? ''
  for (const hue of CATEGORY_HUES) if (raw.includes(`cat-${hue}`)) return hue
  if (raw.includes('success')) return 'emerald'
  if (raw.includes('info')) return 'sky'
  if (raw.includes('warn')) return 'amber'
  if (raw.includes('danger')) return 'rose'
  return id === '' ? 'indigo' : categoryHueOf(id)
}

/**
 * Resolve a `CategoryHue` for a calendar time block.
 * @param block - calendar block.
 * @param projects - workspace projects for linked project tinting.
 * @param tasks - workspace tasks for indirect project lookup.
 * @returns the category hue used to paint the block.
 */
export function blockCategoryHue(
  block: Pick<Block, 'id' | 'kind' | 'project' | 'task' | 'repeat'>,
  projects: readonly Project[],
  tasks: readonly Task[],
): CategoryHue {
  if (block.kind === 'run') return 'indigo'
  if (block.kind === 'focus') return 'sky'
  const projectId = block.project ?? (block.task === undefined ? undefined : tasks.find(item => item.id === block.task)?.project)
  if (projectId !== undefined) return projectCategoryHue(projects.find(item => item.id === projectId), projectId)
  return block.repeat !== undefined ? 'teal' : 'amber'
}

/**
 * Resolve the effective execution status of a calendar run block from its linked `Run` record and block state.
 * @param block - calendar run block.
 * @param runs - loaded run entities.
 * @returns `'planned'`, `'running'`, `'done'`, `'stopped'`, or `undefined` when unrecorded.
 */
export function effectiveBlockRunState(
  block: Pick<Block, 'state' | 'run'>,
  runs: readonly Run[],
): 'planned' | 'running' | 'done' | 'stopped' | undefined {
  const matchedRun = block.run === undefined ? undefined : runs.find(item => item.id === block.run)
  if (matchedRun?.status === 'stopped' || block.state === 'canceled') return 'stopped'
  if (matchedRun?.status === 'done' || block.state === 'done') return 'done'
  if (matchedRun?.status === 'running' || block.state === 'running') return 'running'
  if (matchedRun?.status === 'planned' || block.state === 'planned') return 'planned'
  return undefined
}

/**
 * Compute unclamped checklist subtask counts and percentage for a block's linked task when subtasks exist.
 * @param block - calendar block.
 * @param tasks - loaded task entities.
 * @returns done count and total count, or `undefined` when no subtasks exist.
 */
export function blockSubtaskProgress(
  block: Pick<Block, 'task'>,
  tasks: readonly Task[],
): { readonly done: number; readonly total: number } | undefined {
  const linkedTask = block.task === undefined ? undefined : tasks.find(item => item.id === block.task)
  const subs = linkedTask?.subs
  if (subs === undefined || subs.length === 0) return undefined
  const done = subs.filter(sub => sub.done).length
  return { done, total: subs.length }
}

/**
 * Pack multi-day bands into non-overlapping rows across `[startOff, endOff]`.
 * @param options - projects, tasks, milestones, visible day range, and maximum track rows.
 * @returns packed bands ready for CSS Grid placement.
 */
export function projectBandsForRange(options: {
  readonly projects: readonly Project[]
  readonly tasks: readonly Task[]
  readonly milestones: readonly Milestone[]
  readonly startOff: number
  readonly endOff: number
  readonly maxRows?: number | undefined
  readonly projectFilter?: ((projectId: Id) => boolean) | undefined
  readonly includePhases?: boolean | undefined
}): readonly CalendarBand[] {
  const { projects, tasks, milestones, startOff, endOff, maxRows = 3, projectFilter, includePhases = true } = options
  const totalCols = endOff - startOff + 1
  if (totalCols <= 0) return []
  const projectById = new Map(projects.map(project => [project.id, project]))
  const candidates: Omit<CalendarBand, 'row'>[] = []
  const coveredProjects = new Set<Id>()

  const visibleMilestones = milestones
    .filter(ms => ms.at >= startOff && ms.at <= endOff && (projectFilter === undefined || projectFilter(ms.project)))
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))

  for (const ms of visibleMilestones) {
    const hue = projectCategoryHue(projectById.get(ms.project), ms.project)
    const leadTasks = tasks.filter(task =>
      task.project === ms.project && task.status !== 'canceled' && task.start !== null && task.start <= ms.at
      && (task.milestone === ms.id || (task.due !== null && task.due >= startOff && task.due <= ms.at + 3)))
    const earliest = leadTasks.reduce((min, task) => Math.min(min, task.start ?? ms.at), ms.at)
    const clampedStart = Math.max(startOff, Math.min(ms.at, earliest))
    coveredProjects.add(ms.project)
    candidates.push({
      id: `ms:${ms.id}`, kind: 'milestone', projectId: ms.project, title: ms.title[0], hue,
      startCol: clampedStart - startOff, spanCols: ms.at - clampedStart + 1, milestone: ms,
    })
  }

  if (includePhases) {
    for (const proj of projects) {
      if (proj.status !== 'active' || coveredProjects.has(proj.id)) continue
      if (projectFilter !== undefined && !projectFilter(proj.id)) continue
      const dated = tasks.filter(task =>
        task.project === proj.id && task.status !== 'canceled' && task.status !== 'done'
        && task.start !== null && task.due !== null && task.start <= endOff && task.due >= startOff)
      if (dated.length === 0) continue
      const s = Math.max(startOff, dated.reduce((min, task) => Math.min(min, task.start ?? endOff), endOff))
      const e = Math.min(endOff, dated.reduce((max, task) => Math.max(max, task.due ?? startOff), startOff))
      if (e < s || (totalCols > 1 && e - s < 1)) continue
      candidates.push({
        id: `phase:${proj.id}:${String(startOff)}`, kind: 'phase', projectId: proj.id, title: proj.name[0],
        hue: projectCategoryHue(proj, proj.id), startCol: s - startOff, spanCols: e - s + 1,
      })
    }
  }

  const rowEnds: number[] = []
  const out: CalendarBand[] = []
  for (const band of candidates) {
    let row = rowEnds.findIndex(lastEnd => lastEnd <= band.startCol)
    if (row < 0) {
      if (rowEnds.length >= maxRows) continue
      row = rowEnds.length
      rowEnds.push(0)
    }
    rowEnds[row] = band.startCol + band.spanCols
    out.push({ ...band, row })
  }
  return out
}

interface ParsedRule { readonly matchesDay: (date: Date) => boolean; readonly hours: readonly number[] }

function parseCronField(raw: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>()
  for (const part of raw.split(',')) {
    const [range = '', stepStr, extra] = part.split('/')
    if (extra !== undefined || range === '') return null
    const step = stepStr === undefined ? 1 : Number(stepStr)
    if (!Number.isInteger(step) || step < 1) return null
    let lo = min; let hi = max
    if (range !== '*') {
      const [a = '', b, more] = range.split('-')
      if (more !== undefined || !/^\d+$/.test(a)) return null
      lo = Number(a)
      hi = b === undefined ? (stepStr === undefined ? lo : max) : (/^\d+$/.test(b) ? Number(b) : -1)
      if (lo < min || hi > max || lo > hi) return null
    }
    for (let v = lo; v <= hi; v += step) out.add(v === 7 && max === 7 ? 0 : v)
  }
  return out.size > 0 ? out : null
}

function parseCronRule(expr: string): ParsedRule | null {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const mins = parseCronField(parts[0] ?? '', 0, 59)
  const hrs = parseCronField(parts[1] ?? '', 0, 23)
  const dom = parseCronField(parts[2] ?? '', 1, 31)
  const mon = parseCronField(parts[3] ?? '', 1, 12)
  const dow = parseCronField(parts[4] ?? '', 0, 7)
  if (mins === null || hrs === null || dom === null || mon === null || dow === null) return null
  const domAny = parts[2] === '*'; const dowAny = parts[4] === '*'
  const hours = [...hrs].sort((a, b) => a - b).flatMap(h => [...mins].sort((a, b) => a - b).map(m => h + m / 60)).slice(0, 3)
  return {
    hours,
    matchesDay: (date) => {
      if (!mon.has(date.getUTCMonth() + 1)) return false
      const domOk = dom.has(date.getUTCDate()); const dowOk = dow.has(date.getUTCDay())
      return domAny || dowAny ? domOk && dowOk : domOk || dowOk
    },
  }
}

function parseNamedWeekdays(text: string): readonly number[] | null {
  const zhMatch = /^每?(?:周|星期)\s*([一二三四五六日天](?:(?:[、,和]|\s)*(?:周|星期)?[一二三四五六日天])*)$/u.exec(text)
  if (zhMatch !== null) {
    const days = Array.from(zhMatch[1] ?? '').flatMap(ch => (CHINESE_DAYS[ch] === undefined ? [] : [CHINESE_DAYS[ch]]))
    return days.length > 0 ? days : null
  }
  const words = text.replace(/^(?:every\s+|weekly\s+on\s+)/, '').split(/(?:,|\s+and\s+|\s+)+/).filter(Boolean)
  if (words.length === 0) return null
  const out: number[] = []
  for (const word of words) {
    const prefix = ENGLISH_DAY_RE.exec(word)?.[1]
    const idx = prefix === undefined ? -1 : ENGLISH_DAYS.indexOf(prefix as typeof ENGLISH_DAYS[number])
    if (idx < 0) return null
    out.push(idx)
  }
  return out
}

function parseEveryText(every: string): ParsedRule | null {
  const norm = every.trim().toLowerCase().replaceAll('：', ':').replaceAll('，', ',').replace(/\s+/g, ' ')
  if (norm === '') return null
  const cron = parseCronRule(norm.replace(/^cron\s+/, ''))
  if (cron !== null) return cron

  const interval = /^every\s+(\d+)\s*(m|mins?|minutes?|h|hrs?|hours?)$/.exec(norm) ?? /^每隔?\s*(\d+)\s*个?(分钟|小时)$/u.exec(norm)
  if (interval !== null) {
    const stepHours = (Number(interval[1]) * ((interval[2] ?? 'h').startsWith('h') || interval[2] === '小时' ? 60 : 1)) / 60
    if (stepHours <= 0) return null
    const hours: number[] = []
    for (let h = 9; h <= 18 && hours.length < 3; h += Math.max(1, stepHours)) hours.push(Math.round(h * 4) / 4)
    return { matchesDay: () => true, hours }
  }

  const timeMatch = /(?:\s+at)?\s*(\d{1,2}):(\d{2})$/.exec(norm)
  const hh = timeMatch === null ? 9 : Number(timeMatch[1])
  const mm = timeMatch === null ? 0 : Number(timeMatch[2])
  if (hh > 23 || mm > 59) return null
  const atHour = hh + mm / 60
  const dayText = timeMatch === null ? norm : norm.slice(0, timeMatch.index).trim()
  if (dayText === '' || /^(?:daily|every day|每天|每日)$/u.test(dayText)) return { matchesDay: () => true, hours: [atHour] }
  if (/^(?:(?:every\s+)?weekdays?|(?:每个)?工作日)$/u.test(dayText)) {
    const set = new Set<number>(WEEKDAYS)
    return { matchesDay: d => set.has(d.getUTCDay()), hours: [atHour] }
  }
  const monthMatch = /^每个?月\s*(\d{1,2})\s*[日号]$/u.exec(dayText)
    ?? /^(?:monthly|every month)\s+on\s+(?:the\s+)?(?:day\s+)?(\d{1,2})(?:st|nd|rd|th)?$/.exec(dayText)
    ?? /^(?:monthly\s+on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\s+(?:day\s+)?of\s+(?:the|every|each)\s+month$/.exec(dayText)
  if (monthMatch !== null) {
    const dom = Number(monthMatch[1])
    return dom >= 1 && dom <= 31 ? { matchesDay: d => d.getUTCDate() === dom, hours: [atHour] } : null
  }
  const named = parseNamedWeekdays(dayText)
  if (named !== null) {
    const set = new Set(named)
    return { matchesDay: d => set.has(d.getUTCDay()), hours: [atHour] }
  }
  return null
}

function parseScheduleRule(schedule: CalendarScheduleInput): ParsedRule | null {
  const spec = schedule.triggerSpec
  if (spec !== undefined && spec['kind'] === 'schedule') {
    if (typeof spec['cron'] === 'string') {
      const parsed = parseCronRule(spec['cron'])
      if (parsed !== null) return parsed
    }
    if (typeof spec['everyMinutes'] === 'number' && spec['everyMinutes'] > 0) {
      const stepHours = spec['everyMinutes'] / 60
      const hours: number[] = []
      for (let h = 9; h <= 18 && hours.length < 3; h += Math.max(1, stepHours)) hours.push(Math.round(h * 4) / 4)
      return { matchesDay: () => true, hours }
    }
    const weekly = spec['weekly']
    if (typeof weekly === 'object' && weekly !== null && !Array.isArray(weekly)) {
      const rec = weekly as Record<string, unknown>
      const days = Array.isArray(rec['days']) ? rec['days'].filter((d): d is number => typeof d === 'number') : [...EVERY_DAY]
      const minute = typeof rec['minute'] === 'number' ? rec['minute'] : DEFAULT_MINUTE
      const daySet = new Set(days)
      return { matchesDay: d => daySet.has(d.getUTCDay()), hours: [minute / 60] }
    }
  }
  return parseEveryText(schedule.every)
}

/**
 * Expand active `schedule` entities into upcoming agent-lane occurrences across `[startOff, endOff]`.
 * @param schedules - loaded workspace schedules.
 * @param today - UTC epoch day of today.
 * @param startOff - inclusive start day offset from `today`.
 * @param endOff - inclusive end day offset from `today`.
 * @param filter - optional predicate filtering by owner or project.
 * @returns ascending planned occurrences in the requested range.
 */
export function projectScheduleOccurrences(
  schedules: readonly CalendarScheduleInput[],
  today: number,
  startOff: number,
  endOff: number,
  filter?: (run: PlannedScheduleRun) => boolean,
): readonly PlannedScheduleRun[] {
  const fromDay = Math.max(0, startOff)
  if (endOff < fromDay || schedules.length === 0) return []
  const out: PlannedScheduleRun[] = []
  for (const schedule of schedules) {
    if (schedule.paused) continue
    const rule = parseScheduleRule(schedule)
    if (rule === null) continue
    for (let off = fromDay; off <= endOff; off += 1) {
      if (!rule.matchesDay(new Date((today + off) * DAY_MS))) continue
      for (const hour of rule.hours) {
        const from = Math.max(0, Math.min(23, hour))
        const item: PlannedScheduleRun = {
          id: `sched:${schedule.id}:${String(off)}:${String(from)}`,
          scheduleId: schedule.id, title: schedule.title, owner: schedule.owner, every: schedule.every,
          ...(schedule.project === undefined ? {} : { project: schedule.project }),
          ...(schedule.instruction === undefined ? {} : { instruction: schedule.instruction }),
          day: off, from, to: Math.min(24, from + 1),
        }
        if (filter === undefined || filter(item)) out.push(item)
      }
    }
  }
  return out.sort((a, b) => a.day - b.day || a.from - b.from || a.id.localeCompare(b.id))
}
