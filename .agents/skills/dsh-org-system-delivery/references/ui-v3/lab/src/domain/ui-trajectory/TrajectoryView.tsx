/** TrajectoryView: the alternate conversation view (`conversation.view`): every step as a table row with a duration bar, filters and expandable detail. Lands in `ui-trajectory`. */
import { useMemo, useState } from 'react'
import { EmptyState, FilterBar, IconList, cx } from '../../ds/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { fmtDuration, fmtTokens } from '../../screens/conversation/model.ts'
import type { Item } from '../../store/domains/conversation.ts'
import css from './trajectory.module.css'

interface Row { id: string; at: number; type: 'user' | 'thinking' | 'tool' | 'reply' | 'approval' | 'question' | 'plan' | 'files' | 'notice'; name: string; target: string; ms: number; tokens: number; failed: boolean; detail: unknown }

export function TrajectoryView({ items }: { items: Item[] }) {
  const t = useT(); const lang = useLang(); const f = useFormat()
  const [filter, setFilter] = useState('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const rows = useMemo<Row[]>(() => items.flatMap((it): Row[] => {
    switch (it.kind) {
      case 'user': return [{ id: it.id, at: it.at, type: 'user', name: t('conv.traj.user'), target: loc(it.text, lang), ms: 0, tokens: 0, failed: false, detail: { text: loc(it.text, lang), attachments: it.atts ?? [] } }]
      case 'reasoning': return [{ id: it.id, at: 0, type: 'thinking', name: t('conv.traj.thinking'), target: loc(it.text, lang), ms: it.secs * 1000, tokens: 0, failed: false, detail: { text: loc(it.text, lang) } }]
      case 'tools': return it.tools.map((x) => ({ id: x.id, at: it.at, type: 'tool' as const, name: x.name, target: x.target, ms: x.ms, tokens: 0, failed: x.status === 'failed', detail: { status: x.status, ...(x.exit != null ? { exit: x.exit } : {}), ...(x.output ? { output: x.output } : {}), ...(x.error ? { error: loc(x.error, lang) } : {}) } }))
      case 'assistant': return [{ id: it.id, at: it.at, type: 'reply', name: t('conv.traj.reply'), target: loc(it.text, lang).replace(/[*`#|]/g, '').replace(/\s+/g, ' '), ms: (it.usage?.secs ?? 0) * 1000, tokens: (it.usage?.inTok ?? 0) + (it.usage?.outTok ?? 0), failed: false, detail: it.usage ?? {} }]
      case 'approval': return [{ id: it.id, at: it.at, type: 'approval', name: t('conv.traj.approval'), target: `${loc(it.req.action, lang)} · ${t('conv.approval.state.' + it.req.state)}`, ms: 0, tokens: 0, failed: it.req.state === 'denied', detail: { ...it.req, action: loc(it.req.action, lang), reason: loc(it.req.reason, lang), effects: it.req.effects.map((e) => loc(e, lang)) } }]
      case 'question': return [{ id: it.id, at: it.at, type: 'question', name: t('conv.traj.question'), target: loc(it.q.questions[0]?.title, lang), ms: 0, tokens: 0, failed: false, detail: { answers: it.q.answers, state: it.q.state } }]
      case 'plan': return [{ id: it.id, at: it.at, type: 'plan', name: t('conv.traj.plan'), target: loc(it.plan.title, lang), ms: 0, tokens: 0, failed: false, detail: { state: it.plan.state, steps: it.plan.steps.map((s) => loc(s, lang)) } }]
      case 'deliverables': return [{ id: it.id, at: it.at, type: 'files', name: t('conv.traj.files'), target: it.files.map((x) => x.path).join(', '), ms: 0, tokens: 0, failed: false, detail: it.files.map((x) => ({ path: x.path, add: x.add, del: x.del })) }]
      case 'notice': return [{ id: it.id, at: it.at, type: 'notice', name: t('conv.traj.notice'), target: loc(it.text, lang), ms: 0, tokens: 0, failed: it.tone === 'danger', detail: {} }]
    }
  }), [items, lang, t])
  const shown = rows.filter((r) => (filter === 'all' || (filter === 'tools' && r.type === 'tool') || (filter === 'messages' && (r.type === 'user' || r.type === 'reply')) || (filter === 'errors' && r.failed)) && (!q || (r.name + r.target).toLowerCase().includes(q.toLowerCase())))
  const max = Math.max(1, ...rows.map((r) => r.ms))
  const total = rows.reduce((n, r) => n + (r.type === 'tool' ? r.ms : 0), 0)
  const chips = [{ id: 'all', label: t('conv.traj.f.all'), count: rows.length }, { id: 'tools', label: t('conv.traj.f.tools'), count: rows.filter((r) => r.type === 'tool').length }, { id: 'messages', label: t('conv.traj.f.messages'), count: rows.filter((r) => r.type === 'user' || r.type === 'reply').length }, { id: 'errors', label: t('conv.traj.f.errors'), count: rows.filter((r) => r.failed).length }]
  return (
    <div className={css.root}>
      <div className={css.bar}>
        <FilterBar filters={chips} value={filter} onChange={setFilter} search={{ value: q, onChange: setQ, placeholder: t('conv.traj.search') }} />
        <div className={css.sum}>{t('conv.traj.summary', { steps: rows.length, tool: fmtDuration(total) })}</div>
      </div>
      {shown.length === 0 ? <EmptyState compact icon={<IconList size={20} />} title={t('conv.traj.empty')} body={t('conv.traj.emptyBody')} /> : (
        <div className={css.table} role="table" aria-label={t('conv.view.trajectory')}>
          <div className={cx(css.tr, css.th)} role="row"><span role="columnheader">#</span><span role="columnheader">{t('conv.traj.col.time')}</span><span role="columnheader">{t('conv.traj.col.type')}</span><span role="columnheader">{t('conv.traj.col.step')}</span><span role="columnheader" className={css.num}>{t('conv.traj.col.duration')}</span><span role="columnheader" className={css.num}>{t('conv.traj.col.tokens')}</span></div>
          {shown.map((r, i) => (
            <div key={r.id} className={css.group}>
              <button type="button" className={cx(css.tr, css.row)} data-failed={r.failed ? '' : undefined} aria-expanded={open === r.id} onClick={() => { setOpen(open === r.id ? null : r.id) }}>
                <span className={css.idx}>{i + 1}</span><span className={css.time}>{r.at ? f.date(r.at, 'time') : ''}</span><span className={css.type} data-type={r.type}>{t('conv.traj.type.' + r.type)}</span>
                <span className={css.step}><b>{r.name}</b><span>{r.target}</span></span>
                <span className={css.num}>{r.ms > 0 && <><i className={css.dur} data-bar="" ref={(el) => { if (el) el.style.setProperty('--w', String(Math.max(4, (r.ms / max) * 100)) + '%') }} />{fmtDuration(r.ms)}</>}</span>
                <span className={css.num}>{r.tokens ? fmtTokens(r.tokens) : ''}</span>
              </button>
              {open === r.id && <pre className={css.detail}>{JSON.stringify(r.detail, null, 2)}</pre>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
