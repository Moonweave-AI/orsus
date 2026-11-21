/**
 * Task board (C7, P20): columns per status, drag a card between columns (optimistic, reverted on failure),
 * per-column WIP limit (persisted), keyboard move with Alt+Arrow. Dropping on Review creates a pending review,
 * dropping on Done accepts it.
 */
import { useState, type DragEvent, type KeyboardEvent } from 'react'
import { IconPlus, cx, toast } from '../../ds/index.ts'
import { actions, type Task, type TaskStatus } from '../../store/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { BOARD_COLUMNS, effStatus, reportError, useLocalState, workHref } from './model.ts'
import { Avatar, DueChip, PriorityMark, ProjectTag, StatusGlyph, useTaskCard, useTaskCat } from './parts.tsx'
import css from './views.module.css'

function WipEditor({ status, limit, onChange }: { status: TaskStatus; limit: number | undefined; onChange: (n: number | undefined) => void }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  if (editing) {
    const commit = (): void => { const n = parseInt(draft, 10); onChange(Number.isFinite(n) && n > 0 ? n : undefined); setEditing(false) }
    return <input className={css.wipInput} type="number" min={1} autoFocus value={draft} aria-label={t('work.wip.label', { s: t(`common.status_${status}`) })} placeholder={t('work.wip.none')}
      onChange={(e) => { setDraft(e.target.value) }} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false) }} />
  }
  return <button type="button" className={css.wipBtn} onClick={() => { setDraft(limit ? String(limit) : ''); setEditing(true) }}>{limit ? t('work.wip.set', { n: limit }) : t('work.wip.add')}</button>
}

export function BoardView({ tasks, selectedId, onAdd }: { tasks: Task[]; selectedId: string | undefined; onAdd?: (status: TaskStatus) => void }) {
  const t = useT()
  const lang = useLang()
  const card = useTaskCard()
  const catOf = useTaskCat()
  const [wip, setWip] = useLocalState<Partial<Record<TaskStatus, number>>>('wip', { doing: 8 })
  const [dragId, setDragId] = useState<string | null>(null)
  const [overCol, setOver] = useState<TaskStatus | null>(null)
  const [pending, setPending] = useState<Record<string, TaskStatus>>({})
  const statusOf = (x: Task): TaskStatus => pending[x.id] ?? effStatus(x)

  const move = async (task: Task, to: TaskStatus): Promise<void> => {
    if (statusOf(task) === to) return
    const limit = wip[to]
    const count = tasks.filter((x) => statusOf(x) === to).length
    setPending((p) => ({ ...p, [task.id]: to }))
    try {
      await actions.taskExt.move(task.id, to)
      if (limit !== undefined && count + 1 > limit) toast({ title: t('work.wip.over', { s: t(`common.status_${to}`), n: limit }), tone: 'warn' })
    } catch (e) { reportError(e, () => { void move(task, to) }) } finally {
      setPending((p) => { const n = { ...p }; delete n[task.id]; return n })
    }
  }
  const onKey = (e: KeyboardEvent, x: Task): void => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(workHref(`${ROUTES.work}/task/${x.id}`)); return }
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      const i = BOARD_COLUMNS.indexOf(statusOf(x)) + (e.key === 'ArrowRight' ? 1 : -1)
      const to = BOARD_COLUMNS[i]
      if (to) void move(x, to)
    }
  }
  return (
    <div className={css.board} role="group" aria-label={t('work.view.board')}>
      <p className={css.boardHint}>{t('work.board.hint')}</p>
      {BOARD_COLUMNS.map((s) => {
        const items = tasks.filter((x) => statusOf(x) === s)
        const limit = wip[s]
        const over = limit !== undefined && items.length > limit
        const near = limit !== undefined && !over && items.length >= Math.ceil(limit * 0.8)
        const drop = (e: DragEvent): void => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData('text/plain') || dragId; const x = tasks.find((y) => y.id === id); setDragId(null); if (x) void move(x, s) }
        return (
          <section key={s} className={cx(css.col, over && css.colOver, overCol === s && css.dropTarget)} data-s={s} aria-label={t(`common.status_${s}`)}
            onDragOver={(e: DragEvent) => { if (dragId) { e.preventDefault(); if (overCol !== s) setOver(s) } }}
            onDragLeave={(e: DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver(null) }}
            onDrop={drop}>
            <header className={css.colHead}>
              <StatusGlyph status={s} size={16} />
              <h3 className={css.colTitle}>{t(`common.status_${s}`)}</h3>
              <span className={css.colCount} data-over={over || undefined} data-near={near || undefined}>{items.length}{limit !== undefined && <span>/{limit}</span>}</span>
              <span className={css.colGrow} />
              {onAdd && <button type="button" className={css.colAdd} aria-label={t('work.newTask')} title={t('work.newTask')} onClick={() => { onAdd(s) }}><IconPlus size={14} /></button>}
            </header>
            {limit !== undefined && <div className={css.wipMeter} role="img" aria-label={t('work.wip.meter', { n: items.length, limit })} data-state={over ? 'over' : near ? 'near' : 'ok'}><i style={{ width: `${Math.min(100, (items.length / limit) * 100)}%` }} /></div>}
            <div className={css.colBody}>
              {items.length === 0 && <p className={css.colEmpty}>{dragId ? t('work.board.drop') : t('work.board.empty')}</p>}
              {items.map((x) => {
                const c = card(x)
                return (
                  <article key={x.id} data-return-focus={`task-${x.id}`} className={cx(css.tcard, x.id === selectedId && css.tcardSel, (dragId === x.id || pending[x.id] !== undefined) && css.tcardDrag)} data-p={x.priority}
                    draggable aria-roledescription={t('work.board.draggable')} tabIndex={0} role="button" aria-pressed={x.id === selectedId} aria-label={loc(x.title, lang)}
                    onDragStart={(e: DragEvent) => { e.dataTransfer.setData('text/plain', x.id); e.dataTransfer.effectAllowed = 'move'; setDragId(x.id) }}
                    onDragEnd={() => { setDragId(null); setOver(null) }}
                    onClick={() => { navigate(workHref(`${ROUTES.work}/task/${x.id}`)) }} onKeyDown={(e: KeyboardEvent) => { onKey(e, x) }}>
                    <div className={css.tcardTop}><code>{x.key}</code><PriorityMark priority={x.priority} /></div>
                    <h4 className={css.tcardTitle}>{loc(x.title, lang)}</h4>
                    <div className={css.tcardTags}>{c.project && <ProjectTag name={c.project} cat={catOf(x)} />}{x.labels.map((l, i) => <span key={i} className={css.ltag}>{loc(l, lang)}</span>)}</div>
                    <div className={css.tcardFoot}>
                      <DueChip task={x} />
                      <span className={css.colGrow} />
                      {x.run?.status === 'running' && <span className={css.live} role="img" aria-label={t('work.board.running')} title={t('work.board.running')} />}
                      {c.who ? <Avatar kind={c.who.kind} name={c.who.name} size={24} /> : <span className={css.nobody} role="img" aria-label={t('common.unassigned')} title={t('common.unassigned')} />}
                    </div>
                  </article>
                )
              })}
            </div>
            <footer className={css.colFoot}><WipEditor status={s} limit={limit} onChange={(n) => { const next = { ...wip }; if (n === undefined) delete next[s]; else next[s] = n; setWip(next) }} /></footer>
          </section>
        )
      })}
    </div>
  )
}
