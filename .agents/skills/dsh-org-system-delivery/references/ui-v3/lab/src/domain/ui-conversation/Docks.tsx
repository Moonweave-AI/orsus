/** QueueDock (queued messages), TodoPanel (todo above the composer) and ContextMeter. Land in `ui-conversation`. */
import { useState } from 'react'
import { Button, IconCheck, IconChevronDown, IconChevronUp, IconClose, IconEdit, IconArrowUp, ProgressBar, ProgressRing, Menu, Tooltip, cx } from '../../ds/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { fmtTokens } from '../../screens/conversation/model.ts'
import type { Queued, Todo } from '../../store/domains/conversation.ts'
import css from './conversation.module.css'

export function QueueDock({ queue, onEdit, onRemove, onSendNow }: { queue: Queued[]; onEdit: (id: string, text: string) => void; onRemove: (id: string) => void; onSendNow: (id: string) => void }) {
  const t = useT()
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  if (queue.length === 0) return null
  return (
    <section className={css.strip} aria-label={t('conv.queue.title', { n: queue.length })}>
      <div className={css.stripHead} role="presentation"><span>{t('conv.queue.title', { n: queue.length })}</span></div>
      {queue.map((q) => (
        <div key={q.id} className={css.qRow}>
          {editing === q.id
            ? <input autoFocus aria-label={t('conv.queue.edit')} value={draft} onChange={(e) => { setDraft(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { onEdit(q.id, draft.trim() || q.text); setEditing(null) } if (e.key === 'Escape') setEditing(null) }} onBlur={() => { onEdit(q.id, draft.trim() || q.text); setEditing(null) }} />
            : <span title={q.text}>{q.text}</span>}
          <Tooltip label={t('conv.queue.sendNow')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.queue.sendNow')} icon={<IconArrowUp size={14} />} onClick={() => { onSendNow(q.id) }} /></Tooltip>
          <Tooltip label={t('conv.queue.edit')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.queue.edit')} icon={<IconEdit size={14} />} onClick={() => { setDraft(q.text); setEditing(q.id) }} /></Tooltip>
          <Tooltip label={t('conv.remove')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.remove')} icon={<IconClose size={14} />} onClick={() => { onRemove(q.id) }} /></Tooltip>
        </div>
      ))}
    </section>
  )
}

export function TodoPanel({ todos }: { todos: Todo[] }) {
  const t = useT(); const lang = useLang()
  const [open, setOpen] = useState(false)
  if (todos.length === 0) return null
  const done = todos.filter((x) => x.status === 'done').length
  const cur = todos.find((x) => x.status === 'doing') ?? todos.find((x) => x.status === 'todo')
  return (
    <section className={css.strip} aria-label={t('conv.todo.title')}>
      <button type="button" className={css.stripHead} aria-expanded={open} onClick={() => { setOpen((o) => !o) }}>
        <span>{t('conv.todo.title')}</span><span className={css.num}>{done}/{todos.length}</span>
        <span className={css.cur}>{cur ? loc(cur.text, lang) : t('conv.todo.allDone')}</span>
        {open ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
      </button>
      {open && todos.map((x) => (
        <div key={x.id} className={css.tRow} data-s={x.status}>
          <span className={css.tIcon}>{x.status === 'done' ? <span className={css.tick}><IconCheck size={10} /></span> : <span className={css.ring} data-s={x.status} />}</span>
          <span>{loc(x.text, lang)}</span>
        </div>
      ))}
    </section>
  )
}

export function ContextMeter({ used, max, turns, steps, tokens, onCompact }: { used: number; max: number; turns: number; steps: number; tokens: number; onCompact: () => void }) {
  const t = useT(); const f = useFormat()
  const [open, setOpen] = useState(false)
  const pct = Math.min(100, Math.round((used / max) * 100))
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} align="start" side="top"
      anchor={<button type="button" className={cx(css.meter)} aria-haspopup="dialog" aria-label={t('conv.ctx.label', { p: pct })} onClick={() => { setOpen((o) => !o) }}><ProgressRing value={pct} size={16} stroke={2} label={t('conv.ctx.label', { p: pct })} />{pct}%</button>}>
      <div className={css.meterPop}>
        <strong>{t('conv.ctx.title')}</strong>
        <ProgressBar value={pct} tone={pct > 85 ? 'danger' : pct > 65 ? 'warn' : 'agent'} label={t('conv.ctx.title')} />
        <dl><dt>{t('conv.ctx.used')}</dt><dd>{fmtTokens(used)} / {fmtTokens(max)}</dd><dt>{t('conv.ctx.turns')}</dt><dd>{f.num(turns)}</dd><dt>{t('conv.ctx.steps')}</dt><dd>{f.num(steps)}</dd><dt>{t('conv.ctx.total')}</dt><dd>{fmtTokens(tokens)}</dd></dl>
        <Button size="sm" variant="secondary" onClick={() => { setOpen(false); onCompact() }}>{t('conv.ctx.compact')}</Button>
      </div>
    </Menu>
  )
}
