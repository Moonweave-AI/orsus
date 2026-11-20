/** Shared helpers for the work screens: status mapping, grouping, people options, error reporting, due options. */
import { useMemo, useState } from 'react'
import { toast, type MemberOption, type Status } from '../../ds/index.ts'
import { formatDate, loc, t, useLang, useT } from '../../i18n/index.ts'
import { isRemoteError, usePeople, useStore, type Priority, type Project, type Task, type TaskStatus } from '../../store/index.ts'

export const STATUS_ORDER: TaskStatus[] = ['review', 'doing', 'todo', 'done', 'cancelled']
export const BOARD_COLUMNS: TaskStatus[] = ['todo', 'doing', 'review', 'done']
export const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low']
export const CHIP: Record<TaskStatus, Status> = { todo: 'queued', doing: 'running', review: 'needs-you', done: 'done', cancelled: 'archived' }

/** Work-screen path with the current list query (view, filters, grouping) carried over, so peeks and sheets return to the same list. */
export function workHref(path: string): string {
  const h = location.hash
  const q = h.includes('?') && /^#\/work(\/(task\/[^/?]+|new|trash))?\?/.test(h) ? h.slice(h.indexOf('?')) : ''
  return path + q
}

export function useWorkTasks(): { live: Task[]; trashed: Task[] } {
  const all = useStore((s) => s.c.tasks)
  const spaceId = useStore((s) => s.currentSpaceId)
  return useMemo(() => {
    const here = all.filter((x) => x.spaceId === spaceId)
    return { live: here.filter((x) => !x.deletedAt), trashed: here.filter((x) => x.deletedAt).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0)) }
  }, [all, spaceId])
}

/** Person options for MemberPicker (ids are store person ids). */
export function usePersonOptions(withNone = false): MemberOption[] {
  const people = usePeople()
  const lang = useLang()
  const tt = useT()
  return useMemo(() => [...(withNone ? [{ id: '', kind: 'human' as const, name: tt('common.unassigned'), role: '' }] : []), ...people.map((p): MemberOption => ({ id: p.id, kind: p.kind, name: loc(p.name, lang), role: p.kind === 'agent' ? tt('common.agent') : loc(p.title, lang) }))], [people, lang, tt, withNone])
}
export function usePersonName(): (id: string | undefined) => string {
  const people = usePeople()
  const lang = useLang()
  const tt = useT()
  return (id) => { const p = people.find((x) => x.id === id); return p ? loc(p.name, lang) : tt('common.unassigned') }
}

/** Calendar-day options for the due field. Values are ISO dates; `current` is kept if it is not a preset. */
export function dueOptions(current?: string): { value: string; label: string }[] {
  const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }
  const opts = [{ value: '', label: t('work.due.none') }, { value: day(0), label: `${t('work.due.today')} · ${formatDate(day(0), 'monthDay')}` }, { value: day(1), label: `${t('work.due.tomorrow')} · ${formatDate(day(1), 'monthDay')}` }, ...[3, 7, 14, 30].map((n) => ({ value: day(n), label: `${t('work.due.days', { n })} · ${formatDate(day(n), 'monthDay')}` }))]
  if (current && !opts.some((o) => o.value === current)) opts.splice(1, 0, { value: current, label: formatDate(current, 'weekday') })
  return opts
}

/** Report a failed Remote call with the right tone and, when useful, a retry action. */
export function reportError(e: unknown, retry?: () => void): void {
  const kind = isRemoteError(e) ? e.kind : 'error'
  const body = kind === 'offline' ? t('work.saveOffline') : kind === 'forbidden' ? t('work.saveForbidden') : kind === 'missing' ? t('common.missingMethod') : t('work.saveError')
  toast({ title: t('work.saveFailed'), body, tone: kind === 'offline' || kind === 'forbidden' ? 'warn' : 'danger', ...(retry && kind !== 'forbidden' ? { action: { label: t('work.retry'), onClick: retry } } : {}) })
}

/** Status shown in the UI: a task can never read Done while its review is still pending (C6). */
export function effStatus(task: Task): TaskStatus {
  return task.status === 'done' && task.review?.state === 'pending' ? 'review' : task.status
}
export const isOpen = (task: Task): boolean => { const s = effStatus(task); return s !== 'done' && s !== 'cancelled' }
export const todayIso = (): string => new Date().toISOString().slice(0, 10)
export const isOverdue = (task: Task): boolean => task.due !== undefined && task.due < todayIso() && isOpen(task)

/** Persisted UI state (view choices, WIP limits). Lives in localStorage; the page renders without it. */
export function useLocalState<T>(key: string, init: T): [T, (v: T) => void] {
  const full = `cl-v3-${key}`
  const [v, setV] = useState<T>(() => { try { const raw = localStorage.getItem(full); if (raw) return JSON.parse(raw) as T } catch (e) { void e /* unreadable value: use the default */ } return init })
  const set = (next: T): void => { setV(next); try { localStorage.setItem(full, JSON.stringify(next)) } catch (e) { void e /* storage unavailable: value lasts for the session */ } }
  return [v, set]
}

export interface ProjectStats { total: number; open: number; done: number; overdue: number; review: number; progress: number }
export function projectStats(tasks: Task[]): ProjectStats {
  const live = tasks.filter((x) => !x.deletedAt && x.status !== 'cancelled')
  const done = live.filter((x) => effStatus(x) === 'done').length
  return { total: live.length, open: live.filter(isOpen).length, done, overdue: live.filter(isOverdue).length, review: live.filter((x) => effStatus(x) === 'review').length, progress: live.length === 0 ? 0 : Math.round((done / live.length) * 100) }
}
export function useProjects(opts: { archived?: boolean } = {}): Project[] {
  const all = useStore((s) => s.c.projects)
  const spaceId = useStore((s) => s.currentSpaceId)
  return useMemo(() => all.filter((p) => p.spaceId === spaceId && !p.deletedAt && (opts.archived ? p.archivedAt : !p.archivedAt)), [all, spaceId, opts.archived])
}
export const HEALTH_CHIP: Record<Project['health'], Status> = { 'on-track': 'done', 'at-risk': 'needs-you', 'off-track': 'failed' }
export const HEALTH_KEY: Record<Project['health'], string> = { 'on-track': 'common.health_on_track', 'at-risk': 'common.health_at_risk', 'off-track': 'common.health_off_track' }

/** Categorical colour names shared with the chart kit; projects pick one by their position in the store. */
export const CAT_NAMES = ['indigo', 'violet', 'sky', 'teal', 'emerald', 'amber', 'orange', 'rose', 'fuchsia', 'slate'] as const
export type CatName = (typeof CAT_NAMES)[number]
/** Custom properties `--cat`, `--cat-tint`, `--cat-text`, `--cat-ring` for one categorical colour. */
export const catVars = (c: CatName): React.CSSProperties => ({ '--cat': `var(--dsx-cat-${c})`, '--cat-tint': `var(--dsx-cat-${c}-tint)`, '--cat-text': `var(--dsx-cat-${c}-text)`, '--cat-ring': `var(--dsx-cat-${c}-ring)` }) as React.CSSProperties
/** Stable categorical colour per project id (position in the full project list, so archived projects keep theirs). */
export function useProjectCat(): (projectId: string | undefined) => CatName {
  const all = useStore((s) => s.c.projects)
  return (id) => { const i = all.findIndex((p) => p.id === id); return CAT_NAMES[(i < 0 ? CAT_NAMES.length - 1 : i) % CAT_NAMES.length] as CatName }
}

const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
/**
 * Scope and completed counts per day for the last `days` days, derived from task creation dates and the due date of done tasks.
 * @returns cumulative `scope` (tasks that existed) and `done` (tasks finished) with matching `labels` (ISO dates).
 */
export function burnUp(tasks: Task[], days = 21): { scope: number[]; done: number[]; labels: string[] } {
  const live = tasks.filter((x) => !x.deletedAt && x.status !== 'cancelled')
  const labels = Array.from({ length: days }, (_, i) => dayKey(Date.now() - (days - 1 - i) * 864e5))
  const doneOn = (x: Task): string => (x.due !== undefined && x.due < todayIso() ? x.due : dayKey(x.updatedAt))
  const scope = labels.map((d) => live.filter((x) => dayKey(x.createdAt) <= d).length)
  const done = labels.map((d) => live.filter((x) => effStatus(x) === 'done' && doneOn(x) <= d).length)
  return { scope, done, labels }
}

/** Centered moving average, used to turn count series that change in single steps into readable trend lines. */
export function smoothen(data: readonly number[], radius = 2): number[] {
  return data.map((_, i) => { const w = data.slice(Math.max(0, i - radius), Math.min(data.length, i + radius + 1)); return w.reduce((a, b) => a + b, 0) / w.length })
}
