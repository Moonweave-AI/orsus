/**
 * Planner: week/day time grid with draggable and resizable blocks, an unscheduled tray (drag or Schedule),
 * agent proposals to accept, and overlap detection with a one-click fix. Blocks are hour-level; the real Host only
 * stores two date properties per task today, so this screen needs backend support (see registration notes).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Avatar, Button, Card, EmptyState, Field, IconChevronLeft, IconChevronRight, IconClock, IconPlus, IconSparkle, IconTrash, Notice, Segmented, Select, Sheet, SkeletonRows, TextInput, cx, toast } from '../../ds/index.ts'
import { actions, isRemoteError, usePeople, useStore, type Task } from '../../store/index.ts'
import { formatDate, loc, locale, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { openPeek } from '../../app/SidePeek.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { INBOX_PROJECT_ID, weekStart, type BlockKind, type PlanBlock } from '../../store/domains/personal.ts'
import { reportError } from './model.ts'
import './i18n.ts'
import css from './planner.module.css'

const H0 = 7
const H1 = 21
const ROW = 48
const MIN = 60_000
const SNAP = 15
const HUES = ['indigo', 'emerald', 'teal', 'orange', 'rose', 'amber'] as const
const hueOf = (b: PlanBlock): string => (b.state === 'proposed' ? 'fuchsia' : b.kind === 'event' ? 'sky' : b.kind === 'focus' ? 'violet' : HUES[[...(b.taskId ?? b.id)].reduce((n, ch) => n + ch.charCodeAt(0), 0) % HUES.length] ?? 'indigo')
const dayStart = (ts: number): number => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime() }
const addDays = (ts: number, n: number): number => { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime() }
const minutesOf = (ts: number): number => { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes() }
const atMinutes = (day: number, m: number): number => { const d = new Date(day); d.setHours(0, m, 0, 0); return d.getTime() }
const snap = (m: number): number => Math.round(m / SNAP) * SNAP

function useNarrow(): boolean {
  const [n, setN] = useState(() => window.matchMedia('(max-width: 760px)').matches)
  useEffect(() => { const q = window.matchMedia('(max-width: 760px)'); const f = (): void => { setN(q.matches) }; q.addEventListener('change', f); return () => { q.removeEventListener('change', f) } }, [])
  return n
}

interface Placed { b: PlanBlock; lane: number; lanes: number }
/** Side-by-side lanes for overlapping blocks of one day. */
function layout(blocks: PlanBlock[]): Placed[] {
  const sorted = [...blocks].sort((a, b) => a.start - b.start || a.end - b.end)
  const out: Placed[] = []
  let cluster: Placed[] = []
  let clusterEnd = 0
  const flush = (): void => { const lanes = Math.max(1, ...cluster.map((p) => p.lane + 1)); for (const p of cluster) out.push({ ...p, lanes }); cluster = []; clusterEnd = 0 }
  const laneEnds: number[] = []
  for (const b of sorted) {
    if (cluster.length > 0 && b.start >= clusterEnd) { flush(); laneEnds.length = 0 }
    let lane = laneEnds.findIndex((e) => e <= b.start)
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(b.end) } else laneEnds[lane] = b.end
    cluster.push({ b, lane, lanes: 1 })
    clusterEnd = Math.max(clusterEnd, b.end)
  }
  flush()
  return out
}

/** First free slot of `minutes` on `day` at or after `from` (minutes since midnight), inside working hours. */
function freeSlot(blocks: PlanBlock[], day: number, minutes: number, from: number): number | undefined {
  const busy = blocks.filter((b) => b.state === 'scheduled' && b.start < day + 86400_000 && b.end > day)
  for (let m = Math.max(from, 9 * 60); m + minutes <= 18 * 60; m += SNAP) {
    const s = atMinutes(day, m)
    const e = s + minutes * MIN
    if (!busy.some((b) => b.start < e && b.end > s)) return s
  }
  return undefined
}

function timeOptions(): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = []
  for (let m = 6 * 60; m <= 22 * 60; m += SNAP) out.push({ value: String(m), label: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` })
  return out
}

interface Draft { id?: string; title: string; kind: BlockKind; day: number; start: number; end: number; taskId?: string; revision?: number }

function BlockSheet({ draft, days, onClose, onSave, onDelete }: { draft: Draft | null; days: number[]; onClose: () => void; onSave: (d: Draft) => Promise<void>; onDelete: (d: Draft) => Promise<void> }) {
  const t = useT()
  const [d, setD] = useState<Draft | null>(draft)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setD(draft); setTouched(false) }, [draft])
  const opts = useMemo(timeOptions, [])
  const cur = d ?? draft
  const dayOpts = useMemo(() => { const set = new Set(days); if (cur) set.add(cur.day); return [...set].sort((a, b) => a - b).map((x) => ({ value: String(x), label: formatDate(x, 'long') })) }, [days, cur])
  const titleErr = touched && (d?.title.trim() ?? '') === '' ? t('planner.block.titleError') : undefined
  const endErr = d && d.end <= d.start ? t('planner.block.endError') : undefined
  const save = async (): Promise<void> => {
    setTouched(true)
    if (!d || d.title.trim() === '' || endErr || busy) return
    setBusy(true)
    try { await onSave(d) } finally { setBusy(false) }
  }
  return (
    <Sheet open={draft !== null} onClose={onClose} title={draft?.id ? t('planner.block.edit') : t('planner.block.new')} width={440}
      footer={<>{draft?.id && <Button variant="danger" icon={<IconTrash size={14} />} onClick={() => { if (d) void onDelete(d) }}>{t('planner.block.delete')}</Button>}<span className={css.grow} /><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void save() }}>{draft?.id ? t('planner.block.save') : t('planner.block.create')}</Button></>}>
      {d && (
        <form className={css.form} noValidate onSubmit={(e) => { e.preventDefault(); void save() }}>
          <Field label={t('planner.block.title')} required error={titleErr}><TextInput autoFocus value={d.title} invalid={titleErr != null} onChange={(e) => { setD({ ...d, title: e.target.value }) }} onBlur={() => { setTouched(true) }} /></Field>
          <Field label={t('planner.block.kind')}><Select value={d.kind} onChange={(v) => { setD({ ...d, kind: v as BlockKind }) }} options={(['task', 'event', 'focus'] as const).map((k) => ({ value: k, label: t(`planner.kind.${k}`) }))} /></Field>
          <Field label={t('planner.block.day')}><Select value={String(d.day)} onChange={(v) => { setD({ ...d, day: Number(v) }) }} options={dayOpts} /></Field>
          <div className={css.twoCol}>
            <Field label={t('planner.block.start')}><Select value={String(d.start)} onChange={(v) => { const s = Number(v); setD({ ...d, start: s, end: d.end <= s ? Math.min(s + 60, 22 * 60) : d.end }) }} options={opts} /></Field>
            <Field label={t('planner.block.end')} error={endErr}><Select value={String(d.end)} invalid={endErr != null} onChange={(v) => { setD({ ...d, end: Number(v) }) }} options={opts} /></Field>
          </div>
          {d.taskId && <Button variant="ghost" onClick={() => { onClose(); openPeek(`/work/task/${d.taskId ?? ''}`) }}>{t('planner.block.openTask')}</Button>}
          <button type="submit" hidden />
        </form>
      )}
    </Sheet>
  )
}

export function PlannerScreen(_props: ScreenProps) {
  void _props
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const narrow = useNarrow()
  const people = usePeople()
  const meId = useStore((s) => s.meId)
  const spaceId = useStore((s) => s.currentSpaceId)
  const weekStartsOn = useStore((s) => s.settings.weekStartsOn)
  const allBlocks = useStore((s) => s.c.blocks)
  const allTasks = useStore((s) => s.c.tasks)
  const [anchor, setAnchor] = useState(() => dayStart(Date.now()))
  const [viewPick, setViewPick] = useState<'month' | 'week' | 'day'>('week')
  const [drag, setDrag] = useState<{ id: string; start: number; end: number } | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [dropDay, setDropDay] = useState<number | null>(null)
  const daysRef = useRef<HTMLDivElement>(null)
  const view = narrow && viewPick === 'week' ? 'day' : viewPick
  useEffect(() => { const i = setInterval(() => { setNow(Date.now()) }, 60_000); return () => { clearInterval(i) } }, [])

  const blocks = useMemo(() => (allBlocks ?? []).filter((b) => b.spaceId === spaceId && !b.deletedAt).map((b) => (drag && drag.id === b.id ? { ...b, start: drag.start, end: drag.end } : b)), [allBlocks, spaceId, drag])

  const monthCells = useMemo(() => {
    const ad = new Date(anchor)
    const firstOfMonth = new Date(ad.getFullYear(), ad.getMonth(), 1).getTime()
    const lastOfMonth = new Date(ad.getFullYear(), ad.getMonth() + 1, 0).getTime()
    const gridStart = weekStart(firstOfMonth, weekStartsOn)
    const out: { ts: number; inMonth: boolean; ymd: string }[] = []
    for (let i = 0; i < 42; i++) {
      const ts = addDays(gridStart, i)
      if (i >= 35 && ts > lastOfMonth && i % 7 === 0) break
      const dt = new Date(ts)
      const ymd = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
      out.push({ ts, inMonth: dt.getMonth() === ad.getMonth(), ymd })
    }
    return out
  }, [anchor, weekStartsOn])

  const first = view === 'week' ? weekStart(anchor, weekStartsOn) : anchor
  const days = useMemo(() => (view === 'month' ? monthCells.map((c) => c.ts) : Array.from({ length: view === 'week' ? 7 : 1 }, (_, i) => addDays(first, i))), [first, view, monthCells])
  const today = dayStart(now)
  const inRange = blocks.filter((b) => b.start >= days[0]! && b.start < addDays(days[days.length - 1]!, 1))
  const scheduled = blocks.filter((b) => b.state === 'scheduled')
  const proposals = blocks.filter((b) => b.state === 'proposed')
  const nameOf = (id: string | undefined): string => { const p = people.find((x) => x.id === id); return p ? loc(p.name, lang) : '' }

  const conflicts = useMemo(() => {
    const ids = new Set<string>()
    const pairs: [PlanBlock, PlanBlock][] = []
    const s = [...scheduled].sort((a, b) => a.start - b.start)
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) { const a = s[i]!; const b = s[j]!; if (b.start >= a.end) break; ids.add(a.id); ids.add(b.id); pairs.push([a, b]) }
    return { ids, pairs }
  }, [scheduled])

  const tray = useMemo((): Task[] => {
    const have = new Set(blocks.map((b) => b.taskId).filter(Boolean))
    return allTasks.filter((x) => x.spaceId === spaceId && !x.deletedAt && x.status !== 'done' && x.status !== 'cancelled' && !have.has(x.id) && (x.assigneeId === meId || x.projectId === INBOX_PROJECT_ID)).sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9'))
  }, [allTasks, blocks, meId, spaceId])

  const fail = (e: unknown, retry?: () => void): void => { reportError('planner', e, retry) }
  const when = (ts: number): string => formatDate(ts, 'datetime')

  const commitMove = async (id: string, start: number, end: number): Promise<void> => {
    try { await actions.plannerPage.updateBlock(id, { start, end }) } catch (e) { fail(e, () => { void commitMove(id, start, end) }) } finally { setDrag(null) }
  }
  const saveDraft = async (d: Draft): Promise<void> => {
    const start = atMinutes(d.day, d.start)
    const end = atMinutes(d.day, d.end)
    try {
      if (d.id) await actions.plannerPage.updateBlock(d.id, { title: d.title.trim(), kind: d.kind, start, end }, d.revision)
      else await actions.plannerPage.createBlock({ title: d.title.trim(), kind: d.kind, start, end, ...(d.taskId ? { taskId: d.taskId } : {}) })
      toast({ title: t('planner.block.saved'), tone: 'success' })
      setDraft(null)
    } catch (e) { fail(e, () => { void saveDraft(d) }); if (isRemoteError(e) && e.kind === 'conflict') setDraft(null) }
  }
  const deleteDraft = async (d: Draft): Promise<void> => {
    if (!d.id) return
    try { const r = await actions.plannerPage.deleteBlock(d.id); setDraft(null); toastUndo(t('planner.block.deleted', { title: d.title }), r.undoToken) } catch (e) { fail(e) }
  }
  const openNew = (day: number, minute: number): void => { const s = Math.min(Math.max(snap(minute), H0 * 60), (H1 - 1) * 60); setDraft({ title: '', kind: 'event', day, start: s, end: s + 60 }) }
  const openEdit = (b: PlanBlock): void => { setDraft({ id: b.id, title: loc(b.title, lang), kind: b.kind, day: dayStart(b.start), start: minutesOf(b.start), end: Math.max(minutesOf(b.end), minutesOf(b.start) + SNAP), ...(b.taskId ? { taskId: b.taskId } : {}), revision: b.revision }) }

  const scheduleFromTray = async (task: Task, day?: number, at?: number): Promise<void> => {
    const target = day ?? (days.includes(today) ? today : days[0]!)
    const start = at ?? freeSlot(blocks, target, 60, target === today ? Math.ceil((minutesOf(now) + 5) / 60) * 60 : 9 * 60)
    if (start === undefined) { toast({ title: t('planner.tray.noRoom'), tone: 'warn' }); return }
    try { await actions.plannerPage.scheduleTask(task.id, start); toast({ title: t('planner.tray.scheduled', { key: task.key, when: when(start) }), tone: 'success' }) } catch (e) { fail(e, () => { void scheduleFromTray(task, day, at) }) }
  }
  const accept = async (b: PlanBlock): Promise<void> => { try { await actions.plannerPage.acceptProposal(b.id); toast({ title: t('planner.prop.accepted', { title: loc(b.title, lang) }), tone: 'success' }) } catch (e) { fail(e, () => { void accept(b) }) } }
  const dismiss = async (b: PlanBlock): Promise<void> => { try { const r = await actions.plannerPage.dismissProposal(b.id); toastUndo(t('planner.prop.dismissed', { title: loc(b.title, lang) }), r.undoToken) } catch (e) { fail(e) } }
  const resolve = async (b: PlanBlock, after: PlanBlock): Promise<void> => {
    const day = dayStart(b.start)
    const mins = Math.round((b.end - b.start) / MIN)
    const slot = freeSlot(blocks.filter((x) => x.id !== b.id), day, mins, minutesOf(after.end))
    if (slot === undefined) { toast({ title: t('planner.tray.noRoom'), tone: 'warn' }); return }
    try { await actions.plannerPage.updateBlock(b.id, { start: slot, end: slot + mins * MIN }); toast({ title: t('planner.conflict.resolved', { title: loc(b.title, lang), when: when(slot) }), tone: 'success' }) } catch (e) { fail(e) }
  }

  // pointer drag (move / resize)
  const startDrag = (e: React.PointerEvent, b: PlanBlock, mode: 'move' | 'resize'): void => {
    if (b.state === 'proposed' || e.button !== 0) return
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const x0 = e.clientX
    const y0 = e.clientY
    const colW = (daysRef.current?.getBoundingClientRect().width ?? 1) / days.length
    let moved = false
    let last = { start: b.start, end: b.end }
    const onMove = (ev: PointerEvent): void => {
      const dy = ev.clientY - y0
      const dx = ev.clientX - x0
      if (Math.abs(dy) > 3 || Math.abs(dx) > 3) moved = true
      if (!moved) return
      const dMin = snap((dy / ROW) * 60)
      if (mode === 'move') {
        const dDay = view === 'week' ? Math.round(dx / colW) : 0
        const s = addDays(b.start, dDay) + dMin * MIN
        last = { start: s, end: s + (b.end - b.start) }
      } else last = { start: b.start, end: Math.max(b.start + SNAP * MIN, b.end + dMin * MIN) }
      setDrag({ id: b.id, ...last })
    }
    const onUp = (): void => {
      el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerup', onUp); el.removeEventListener('pointercancel', onUp)
      if (!moved) { setDrag(null); openEdit(b); return }
      if (last.start === b.start && last.end === b.end) { setDrag(null); return }
      void commitMove(b.id, last.start, last.end)
    }
    el.addEventListener('pointermove', onMove); el.addEventListener('pointerup', onUp); el.addEventListener('pointercancel', onUp)
  }
  const onKey = (e: React.KeyboardEvent, b: PlanBlock): void => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter') { e.preventDefault(); openEdit(b) }
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && b.state === 'scheduled') {
      e.preventDefault()
      const d = (e.key === 'ArrowUp' ? -1 : 1) * SNAP * MIN
      if (e.shiftKey) { if (b.end + d > b.start) void commitMove(b.id, b.start, b.end + d) } else void commitMove(b.id, b.start + d, b.end + d)
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && b.state === 'scheduled') { e.preventDefault(); void actions.plannerPage.deleteBlock(b.id).then((r) => { toastUndo(t('planner.block.deleted', { title: loc(b.title, lang) }), r.undoToken) }) }
  }

  const colFromEvent = (e: React.DragEvent | React.MouseEvent, day: number): number => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    return atMinutes(day, Math.min(Math.max(snap(((e.clientY - r.top) / ROW) * 60 + H0 * 60), H0 * 60), (H1 - 1) * 60))
  }

  const step = (dir: -1 | 1): void => {
    if (view === 'month') {
      const d = new Date(anchor)
      d.setDate(1)
      d.setMonth(d.getMonth() + dir)
      setAnchor(dayStart(d.getTime()))
      return
    }
    setAnchor(addDays(anchor, dir * (view === 'week' ? 7 : 1)))
  }
  const monthFmt = new Intl.DateTimeFormat(locale(lang), { year: 'numeric', month: 'long' })
  const range = view === 'month'
    ? monthFmt.format(anchor)
    : view === 'week'
      ? t('planner.range', { from: formatDate(days[0]!, 'monthDay'), to: formatDate(days[6]!, 'monthDay') })
      : formatDate(days[0]!, 'long')
  const wk = new Intl.DateTimeFormat(locale(lang), { weekday: 'short' })

  const spaceTasks = useMemo(
    () => allTasks.filter((x) => x.spaceId === spaceId && !x.deletedAt && x.status !== 'cancelled'),
    [allTasks, spaceId],
  )

  const monthView = (
    <Card className={css.gridWrap ?? ''} padded={false}>
      <div className={css.monthHeads}>
        {monthCells.slice(0, 7).map((c) => (
          <div key={c.ts} className={css.monthHead}>{wk.format(c.ts)}</div>
        ))}
      </div>
      <div className={css.monthGrid} role="grid" aria-label={range}>
        {monthCells.map((cell) => {
          const dayBlocks = blocks
            .filter((b) => b.start >= cell.ts && b.start < addDays(cell.ts, 1))
            .sort((a, b) => a.start - b.start)
          const dueTasks = spaceTasks.filter((tk) => tk.due === cell.ymd)
          const totalItems = dayBlocks.length + dueTasks.length
          const shownBlocks = dayBlocks.slice(0, 3)
          const remainSlots = Math.max(0, 3 - shownBlocks.length)
          const shownDue = dueTasks.slice(0, remainSlots)
          const hiddenCount = totalItems - shownBlocks.length - shownDue.length
          return (
            <div
              key={cell.ts}
              className={cx(css.monthCell, dropDay === cell.ts && css.colDrop)}
              data-outside={!cell.inMonth || undefined}
              data-today={cell.ts === today || undefined}
              onDragOver={(e) => { if (e.dataTransfer.types.includes('text/plain')) { e.preventDefault(); setDropDay(cell.ts) } }}
              onDragLeave={() => { setDropDay(null) }}
              onDrop={(e) => {
                e.preventDefault()
                setDropDay(null)
                const tid = e.dataTransfer.getData('text/plain')
                const task = tray.find((x) => x.id === tid)
                if (task) void scheduleFromTray(task, cell.ts)
              }}
            >
              <div className={css.monthCellTop}>
                <button
                  type="button"
                  className={css.monthDayBtn}
                  onClick={() => { setAnchor(cell.ts); setViewPick('day') }}
                  title={lang === 'zh' ? '切换到该日视图' : 'Open day view'}
                >
                  {new Date(cell.ts).getDate()}
                </button>
                <button
                  type="button"
                  className={css.monthAddBtn}
                  aria-label={t('planner.block.new')}
                  onClick={() => { openNew(cell.ts, 9 * 60) }}
                >
                  +
                </button>
              </div>
              <div className={css.monthItems}>
                {shownBlocks.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className={css.monthPill}
                    style={{ '--hue': `var(--dsx-cat-${hueOf(b)})` } as React.CSSProperties}
                    onClick={() => { openEdit(b) }}
                  >
                    <span className={css.monthPillTime}>{formatDate(b.start, 'time')}</span>
                    <span className={css.monthPillText}>{loc(b.title, lang)}</span>
                  </button>
                ))}
                {shownDue.map((tk) => (
                  <button
                    key={tk.id}
                    type="button"
                    className={css.monthPill}
                    style={{ '--hue': 'var(--dsx-cat-amber)' } as React.CSSProperties}
                    onClick={() => { openPeek(`/work/task/${tk.id}`) }}
                  >
                    <span className={css.monthPillTime}>{tk.key}</span>
                    <span className={css.monthPillText}>{loc(tk.title, lang)}</span>
                  </button>
                ))}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    className={css.monthMore}
                    onClick={() => { setAnchor(cell.ts); setViewPick('day') }}
                  >
                    {lang === 'zh' ? `还有 ${hiddenCount} 项…` : `+${hiddenCount} more…`}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )

  const grid = (
    <Card className={css.gridWrap ?? ''} padded={false}>
      <div className={css.dayHeads} style={{ '--cols': days.length } as React.CSSProperties}>
        <span />
        {days.map((d) => <div key={d} className={css.dayHead} data-today={d === today || undefined}><span>{wk.format(d)}</span><strong>{new Date(d).getDate()}</strong></div>)}
      </div>
      <div className={css.body} role="group" aria-label={t('planner.a11y.grid')} style={{ '--cols': days.length, '--row': `${ROW}px`, '--hours': H1 - H0 } as React.CSSProperties}>
        <div className={css.hours} aria-hidden="true">{Array.from({ length: H1 - H0 }, (_, i) => <span key={i}>{String(H0 + i).padStart(2, '0')}:00</span>)}</div>
        <div className={css.days} ref={daysRef}>
          {days.map((d) => {
            const placed = layout(blocks.filter((b) => b.start >= d && b.start < addDays(d, 1)))
            return (
              <div key={d} className={cx(css.col, dropDay === d && css.colDrop)} data-today={d === today || undefined}
                onClick={(e) => { if (e.target === e.currentTarget) { const r = e.currentTarget.getBoundingClientRect(); openNew(d, ((e.clientY - r.top) / ROW) * 60 + H0 * 60) } }}
                onDragOver={(e) => { if (e.dataTransfer.types.includes('text/plain')) { e.preventDefault(); setDropDay(d) } }} onDragLeave={() => { setDropDay(null) }}
                onDrop={(e) => { e.preventDefault(); setDropDay(null); const id = e.dataTransfer.getData('text/plain'); const task = tray.find((x) => x.id === id); if (task) void scheduleFromTray(task, d, colFromEvent(e, d)) }}>
                {d === today && now >= atMinutes(d, H0 * 60) && now < atMinutes(d, H1 * 60) && <span className={css.nowLine} style={{ top: `${((minutesOf(now) - H0 * 60) / 60) * ROW}px` } as React.CSSProperties} aria-label={t('planner.now')}><em>{formatDate(now, 'time')}</em></span>}
                {placed.map(({ b, lane, lanes }) => {
                  const top = ((minutesOf(b.start) - H0 * 60) / 60) * ROW
                  const h = Math.max(((b.end - b.start) / MIN / 60) * ROW, 20)
                  const conflict = conflicts.ids.has(b.id)
                  const title = loc(b.title, lang)
                  return (
                    <div key={b.id} className={css.block} data-kind={b.kind} data-state={b.state} data-conflict={conflict || undefined} data-dragging={drag?.id === b.id || undefined} role="button" tabIndex={0}
                      aria-label={t('planner.a11y.block', { title, from: formatDate(b.start, 'time'), to: formatDate(b.end, 'time') })}
                      style={{ top: `${top}px`, height: `${h}px`, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)`, '--hue': `var(--dsx-cat-${hueOf(b)})`, '--hue-tint': `var(--dsx-cat-${hueOf(b)}-tint)`, '--hue-text': `var(--dsx-cat-${hueOf(b)}-text)` } as React.CSSProperties}
                      onPointerDown={(e) => { startDrag(e, b, 'move') }} onClick={(e) => { e.stopPropagation(); if (b.state === 'proposed') openEdit(b) }} onKeyDown={(e) => { onKey(e, b) }}>
                      <span className={css.bTitle}>{b.state === 'proposed' && <IconSparkle size={11} />}{title}</span>
                      {h >= 36 && <span className={css.bTime}>{formatDate(b.start, 'time')}–{formatDate(b.end, 'time')}{conflict && <em>{t('planner.conflict.badge')}</em>}{b.state === 'proposed' && <em>{t('planner.prop.badge')}</em>}</span>}
                      {b.state === 'scheduled' && <span className={css.handle} role="presentation" onPointerDown={(e) => { e.stopPropagation(); startDrag(e, b, 'resize') }} />}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </Card>
  )

  const side = (
    <aside className={css.side}>
      {proposals.length > 0 && (
        <section className={css.sideSec} aria-label={t('planner.prop.title')}>
          <h2><IconSparkle size={14} />{t('planner.prop.title')}<span className={css.count}>{proposals.length}</span></h2>
          <ul className={css.props}>
            {proposals.map((b) => {
              const by = people.find((p) => p.id === b.proposedById)
              return (
                <li key={b.id}>
                  <div className={css.propHead}>{by && <Avatar kind={by.kind} name={loc(by.name, lang)} size={20} />}<span>{t('planner.prop.by', { who: nameOf(b.proposedById) })}</span></div>
                  <strong>{loc(b.title, lang)}</strong>
                  <span className={css.propWhen}>{formatDate(b.start, 'weekday')} · {formatDate(b.start, 'time')}–{formatDate(b.end, 'time')}</span>
                  {b.reason && <p>{loc(b.reason, lang)}</p>}
                  <div className={css.propBtns}><Button size="sm" variant="link" onClick={() => { void accept(b) }}>{t('planner.prop.accept')}</Button><Button size="sm" variant="ghost" onClick={() => { void dismiss(b) }}>{t('planner.prop.dismiss')}</Button></div>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      <section className={css.sideSec} aria-label={t('planner.tray.title')}>
        <h2>{t('planner.tray.title')}<span className={css.count}>{tray.length}</span></h2>
        {tray.length === 0 ? <EmptyState compact title={t('planner.tray.empty')} body={t('planner.tray.emptyBody')} /> : (
          <>
            <p className={css.muted}>{t('planner.tray.hint')}</p>
            <ul className={css.tray}>
              {tray.map((x) => (
                <li key={x.id} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', x.id); e.dataTransfer.effectAllowed = 'move' }}>
                  <span className={css.trayMain}><span className={css.trayTitle}>{loc(x.title, lang)}</span><span className={css.muted}><code>{x.key}</code>{x.due ? ` · ${t('planner.tray.due', { d: f.due(x.due) })}` : ''}</span></span>
                  <Button className={css.trayAct ?? ''} size="sm" variant="ghost" icon={<IconClock size={14} />} onClick={() => { void scheduleFromTray(x) }}>{t('planner.tray.schedule')}</Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </aside>
  )

  const firstPair = conflicts.pairs[0]
  return (
    <Page title={t('planner.title')} subtitle={range} width="wide"
      actions={<>
        <Segmented
          options={[
            { value: 'month', label: lang === 'zh' ? '月' : 'Month' },
            { value: 'week', label: t('planner.view.week') },
            { value: 'day', label: t('planner.view.day') },
          ]}
          value={view}
          onChange={(v) => { setViewPick(v) }}
          label={t('planner.view')}
        />
        <Button iconOnly variant="ghost" icon={<IconChevronLeft size={16} />} aria-label={t('planner.prev')} onClick={() => { step(-1) }} />
        <Button onClick={() => { setAnchor(dayStart(Date.now())) }}>{t('planner.today')}</Button>
        <Button iconOnly variant="ghost" icon={<IconChevronRight size={16} />} aria-label={t('planner.next')} onClick={() => { step(1) }} />
        <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { openNew(days.includes(today) ? today : days[0]!, 9 * 60) }}>{t('planner.block.new')}</Button>
      </>}>
      <StateGate isEmpty={false} empty={<EmptyState title={t('planner.empty.week')} />} skeleton={<SkeletonRows rows={8} label={t('common.loading')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('planner.perm.who')}>
        {firstPair && <Notice tone="warn" title={t('planner.conflict.title')} action={<Button size="sm" onClick={() => { void resolve(firstPair[1], firstPair[0]) }}>{t('planner.conflict.resolve', { b: loc(firstPair[1].title, lang) })}</Button>}>{t('planner.conflict.body', { a: loc(firstPair[0].title, lang), b: loc(firstPair[1].title, lang), day: formatDate(firstPair[0].start, 'long') })}</Notice>}
        <div className={css.layout}>
          <div className={css.main}>
            {view !== 'month' && inRange.length === 0 && <p className={css.muted}>{t('planner.empty.week')}. {t('planner.empty.weekBody')}</p>}
            {view === 'month' ? monthView : grid}
          </div>
          {side}
        </div>
      </StateGate>
      <BlockSheet draft={draft} days={days} onClose={() => { setDraft(null) }} onSave={saveDraft} onDelete={deleteDraft} />
    </Page>
  )
}
