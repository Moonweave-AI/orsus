/**
 * Task board (C7, P20): columns per status, drag a card between columns (optimistic, reverted on failure),
 * per-column WIP limit (persisted), keyboard move with Alt+Arrow. Dropping on Review creates a pending review,
 * dropping on Done accepts it.
 */
import { useState, type DragEvent, type KeyboardEvent } from 'react'
import { BoardCard, BoardColumn, IconPlus, Pill, cx, toast } from '../../ds/index.ts'
import { actions, type Task, type TaskStatus } from '../../store/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { BOARD_COLUMNS, effStatus, reportError, useLocalState } from './model.ts'
import { DueBadge, PriorityDot, useTaskCard } from './parts.tsx'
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
  const [wip, setWip] = useLocalState<Partial<Record<TaskStatus, number>>>('wip', { doing: 8 })
  const [dragId, setDragId] = useState<string | null>(null)
  const [over, setOver] = useState<TaskStatus | null>(null)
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
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`${ROUTES.work}/task/${x.id}`); return }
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
        const drop = (e: DragEvent): void => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData('text/plain') || dragId; const x = tasks.find((y) => y.id === id); setDragId(null); if (x) void move(x, s) }
        return (
          <BoardColumn key={s} title={t(`common.status_${s}`)} count={items.length} {...(limit !== undefined ? { limit } : {})}
            className={cx(over === s && css.dropTarget)}
            onDragOver={(e: DragEvent) => { if (dragId) { e.preventDefault(); if (over !== s) setOver(s) } }}
            onDragLeave={(e: DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver(null) }}
            onDrop={drop}
            footer={<div className={css.colFoot}>{onAdd && <button type="button" className={css.addBtn} onClick={() => { onAdd(s) }}><IconPlus size={14} />{t('work.newTask')}</button>}<WipEditor status={s} limit={limit} onChange={(n) => { const next = { ...wip }; if (n === undefined) delete next[s]; else next[s] = n; setWip(next) }} /></div>}>
            {items.length === 0 && <p className={css.colEmpty}>{dragId ? t('work.board.drop') : t('work.board.empty')}</p>}
            {items.map((x) => {
              const c = card(x)
              return (
                <BoardCard key={x.id} title={loc(x.title, lang)} selected={x.id === selectedId} dragging={dragId === x.id || pending[x.id] !== undefined}
                  draggable aria-roledescription={t('work.board.draggable')} tabIndex={0} role="button"
                  onDragStart={(e: DragEvent) => { e.dataTransfer.setData('text/plain', x.id); e.dataTransfer.effectAllowed = 'move'; setDragId(x.id) }}
                  onDragEnd={() => { setDragId(null); setOver(null) }}
                  onClick={() => { navigate(`${ROUTES.work}/task/${x.id}`) }} onKeyDown={(e: KeyboardEvent) => { onKey(e, x) }}
                  tags={<>{c.project && <Pill>{c.project}</Pill>}</>}
                  meta={<span className={css.cardMeta}><PriorityDot priority={x.priority} /><code>{x.key}</code></span>} due={<DueBadge task={x} />} assignees={c.who ? [c.who] : []} />
              )
            })}
          </BoardColumn>
        )
      })}
    </div>
  )
}
