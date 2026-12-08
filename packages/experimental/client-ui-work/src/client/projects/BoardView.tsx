/** Board layout: one column per status; cards drag between columns where the status transition is legal. */

import { useState } from 'react'
import { CalendarDays, ShieldAlert } from 'lucide-react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import { canMove, dueTone, statusLabel, useDueText } from './cells.tsx'
import type { Ops } from './ListView.tsx'
import { LabelDot, PrioIcon, StatusIcon, Who } from './parts.tsx'
import { useName, usePersonOf, useT, useWork, type Status, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = lab
const COLS: Status[] = ['backlog', 'todo', 'progress', 'review', 'done']

/**
 * The board view.
 * @param props - visible tasks, operations, peeked task and the quick-create state.
 * @returns the board.
 */
export function
BoardView({ tasks, ops, peekId, composing, setComposing }:
{ tasks: readonly Task[]; ops: Ops; peekId: string | null; composing: string | null; setComposing: (k: string | null) => void }) {
  const t = useT(); const dueText = useDueText(); const name = useName(); const personOf = usePersonOf(); const work = useWork()
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<Status | null>(null)
  const [draft, setDraft] = useState('')
  const canceled = tasks.filter(x => x.status === 'canceled').length
  const dragged = () => tasks.find(x => x.id === drag)
  return (
    <div className={css['pj-board']}>
      {COLS.map((status) => {
        const list = tasks.filter(x => x.status === status)
        return (
          <div key={status} className={cx(css['bcol'], css['pj-bcol'])} data-over={over === status && drag !== null} role="group" aria-label={statusLabel(t, status)}
            onDragOver={(e) => { const from = dragged()?.status; if (from !== undefined && !canMove(from, status)) return
              e.preventDefault()
              setOver(status) }}
            onDragLeave={() => { setOver(o => (o === status ? null : o)) }}
            onDrop={() => { const from = dragged()?.status; if (drag !== null && from !== undefined && canMove(from, status))
              ops.patch(drag, { status }); setDrag(null); setOver(null) }}>
            <div className={css['bcol-h']}>
              <StatusIcon status={status} size={14} /><span className={cx(css['grow'], css['trunc'])}>{statusLabel(t, status)}</span><span className={cx(css['t-ui-reg'], css['c3'], css['tnum'])}>{list.length}</span>
              <lab.IconButton icon={G.plus} size="xs" label={t('newTask')} onClick={() => { setComposing(status) }} />
            </div>
            <div className={css['pj-bcards']}>
              {composing === status && (
                <div className={css['bcard']} data-s="selected">
                  <textarea autoFocus className={css['pj-boardin']} rows={2} value={draft} placeholder={t('taskTitleEnterToCreate')} aria-label={t('newTaskTitle')}
                    onChange={(e) => { setDraft(e.target.value) }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && draft.trim() !== '') { e.preventDefault(); ops.add(draft.trim(), { status }); setDraft('') } else if (e.key === 'Escape') { e.stopPropagation(); setComposing(null) }
                    }} />
                </div>
              )}
              {list.map((x) => {
                const person = personOf(x.assignee)
                const tone = dueTone(x.due, x.status)
                return (
                  <button key={x.id} type="button" data-row={x.id} className={cx(css['bcard'], css['pj-bcard'], css['drag-lift'])} draggable data-dragging={drag === x.id}
                    data-s={drag === x.id ? 'dragging' : (x.blocked === true && x.status !== 'done' && x.status !== 'canceled') ? 'blocked' : peekId === x.id ? 'selected' : undefined}
                    onDragStart={(e) => { setDrag(x.id); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => { setDrag(null); setOver(null) }} onClick={() => { ops.open(x.id) }}>
                    <span className={cx(css['row'], css['gap2'])}><span className={cx(css['mono'], css['c3'], css['tnum'])}>{x.id}</span><span className={css['grow']} /><PrioIcon prio={x.prio} size={14} />{x.blocked === true && x.status !== 'done' && x.status !== 'canceled' && <lab.Badge v="danger"><ShieldAlert size={11} strokeWidth={1.75} />{t('blocked')}</lab.Badge>}</span>
                    <span className={cx(css['t-ui'], css['c1'], css['pj-clamp'])}>{x.title[0]}</span>
                    <span className={css['bcard-foot']}>
                      {x.labels.slice(0, 2).map(id => work.labels.find(y => y.id === id)).filter(label => label !== undefined).map(label => <span key={label.id} className={css['pj-label']}><LabelDot color={label.hue} />{label.name[0]}</span>)}
                      <span className={css['grow']} />
                      {x.due !== null && <span className={cx(css['pj-due-chip'], css['tnum'])} data-tone={tone}><CalendarDays size={12} />{dueText(x.due)}</span>}
                      <Who id={x.assignee} size={20} />
                      {person !== undefined && <span className={css['sr']}>{name(person)}</span>}
                    </span>
                  </button>
                )
              })}
              {list.length === 0 && composing !== status && <div className={cx(css['pj-bempty'], css['t-caption'], css['c3'])}>{t('dropTasksHere')}</div>}
            </div>
          </div>
        )
      })}
      {canceled > 0 && (
        <div className={css['pj-bcol-collapsed']} aria-label={t('canceled')}>
          <StatusIcon status="canceled" size={14} /><span className={cx(css['t-ui'], css['c2'])} style={{ writingMode: 'vertical-rl' }}>{statusLabel(t, 'canceled')}</span><span className={cx(css['t-ui-reg'], css['c3'], css['tnum'])}>{canceled}</span>
        </div>
      )}
    </div>
  )
}
