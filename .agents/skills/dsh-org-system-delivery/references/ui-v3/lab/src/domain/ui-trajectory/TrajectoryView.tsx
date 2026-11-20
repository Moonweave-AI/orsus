/** TrajectoryView: the alternate conversation view (`conversation.view`): a summary strip and a vertical timeline of steps with duration bars, filters and expandable detail. Lands in `ui-trajectory`. */
import { useMemo, useState } from 'react'
import { EmptyState, FilterBar, IconChat, IconInfo, IconList, IconShield, IconSparkle, IconUser, KpiCard } from '../../ds/index.ts'
import { Tile, type Hue } from '../ui-conversation/Tile.tsx'
import { IconChecklist, IconDiff, IconWrench } from '../ui-conversation/icons.tsx'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { fmtDuration, fmtTokens } from '../../screens/conversation/model.ts'
import type { Item } from '../../store/domains/conversation.ts'
import css from './trajectory.module.css'

type RowType = 'user' | 'thinking' | 'tool' | 'reply' | 'approval' | 'question' | 'plan' | 'files' | 'notice'
const TYPE_ICON: Record<RowType, (p: { size?: number }) => JSX.Element> = { user: IconUser, thinking: IconSparkle, tool: IconWrench, reply: IconChat, approval: IconShield, question: IconChat, plan: IconChecklist, files: IconDiff, notice: IconInfo }
const TYPE_HUE: Record<RowType, Hue> = { user: 'slate', thinking: 'violet', tool: 'sky', reply: 'indigo', approval: 'amber', question: 'amber', plan: 'violet', files: 'emerald', notice: 'slate' }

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
      case 'spec': return [{ id: it.id, at: it.at, type: 'plan', name: t('conv.traj.plan'), target: loc(it.spec.title, lang), ms: 0, tokens: 0, failed: it.spec.state === 'rejected', detail: { state: it.spec.state, rows: it.spec.rows.map((r) => `${loc(r.label, lang)}: ${loc(r.value, lang)}`) } }]
      case 'schedule': return [{ id: it.id, at: it.at, type: 'plan', name: t('conv.traj.plan'), target: loc(it.draft.name, lang), ms: 0, tokens: 0, failed: it.draft.state === 'discarded', detail: { state: it.draft.state, when: loc(it.draft.when, lang) } }]
      case 'entity': return [{ id: it.id, at: it.at, type: 'files', name: t('conv.traj.files'), target: loc(it.card.title, lang), ms: 0, tokens: 0, failed: false, detail: { href: it.card.href } }]
      case 'notice': return [{ id: it.id, at: it.at, type: 'notice', name: t('conv.traj.notice'), target: loc(it.text, lang), ms: 0, tokens: 0, failed: it.tone === 'danger', detail: {} }]
    }
  }), [items, lang, t])
  const shown = rows.filter((r) => (filter === 'all' || (filter === 'tools' && r.type === 'tool') || (filter === 'messages' && (r.type === 'user' || r.type === 'reply')) || (filter === 'errors' && r.failed)) && (!q || (r.name + r.target).toLowerCase().includes(q.toLowerCase())))
  const max = Math.max(1, ...rows.map((r) => r.ms))
  const total = rows.reduce((n, r) => n + (r.type === 'tool' ? r.ms : 0), 0)
  const tokens = rows.reduce((n, r) => n + r.tokens, 0)
  const errors = rows.filter((r) => r.failed).length
  const slowest = rows.reduce<Row | undefined>((m, r) => (r.type === 'tool' && (!m || r.ms > m.ms) ? r : m), undefined)
  const chips = [{ id: 'all', label: t('conv.traj.f.all'), count: rows.length }, { id: 'tools', label: t('conv.traj.f.tools'), count: rows.filter((r) => r.type === 'tool').length }, { id: 'messages', label: t('conv.traj.f.messages'), count: rows.filter((r) => r.type === 'user' || r.type === 'reply').length }, { id: 'errors', label: t('conv.traj.f.errors'), count: errors }]
  return (
    <div className={css.root}>
      <div className={css.inner}>
        <div className={css.kpis}>
          <KpiCard label={t('conv.traj.steps')} value={rows.length} comparison={t('conv.traj.summary', { steps: rows.length, tool: fmtDuration(total) })} />
          <KpiCard label={t('conv.traj.total')} value={fmtDuration(total)} {...(slowest ? { comparison: `${t('conv.traj.slowest')}: ${slowest.name}` } : {})} />
          <KpiCard label={t('conv.traj.tokens')} value={fmtTokens(tokens)} />
          <KpiCard label={t('conv.traj.errors')} value={errors} {...(errors > 0 ? { delta: { text: t('conv.traj.f.errors'), tone: 'bad' as const } } : {})} />
        </div>
        <div className={css.bar}>
          <FilterBar filters={chips} value={filter} onChange={setFilter} search={{ value: q, onChange: setQ, placeholder: t('conv.traj.search') }} />
        </div>
        {shown.length === 0 ? <EmptyState compact illustration="search-none" title={t('conv.traj.empty')} body={t('conv.traj.emptyBody')} /> : (
          <ol className={css.timeline} aria-label={t('conv.view.trajectory')}>
            {shown.map((r, i) => {
              const Icon = TYPE_ICON[r.type]
              return (
                <li key={r.id} className={css.step} data-failed={r.failed ? '' : undefined} data-last={i === shown.length - 1 ? '' : undefined}>
                  <time className={css.time}>{r.at ? f.date(r.at, 'time') : ''}</time>
                  <span className={css.node}><Tile hue={r.failed ? 'rose' : TYPE_HUE[r.type]} size={28} round><Icon size={14} /></Tile></span>
                  <div className={css.card} data-open={open === r.id ? '' : undefined}>
                    <button type="button" className={css.cardHead} aria-expanded={open === r.id} onClick={() => { setOpen(open === r.id ? null : r.id) }}>
                      <span className={css.cardTitle}><b>{r.name}</b><span className={css.type} data-type={r.type}>{t('conv.traj.type.' + r.type)}</span></span>
                      <span className={css.target} data-mono={r.type === 'tool' ? '' : undefined}>{r.target}</span>
                      <span className={css.meta}>
                        {r.ms > 0 && <span className={css.dur}><i className={css.durBar} ref={(el) => { if (el) el.style.setProperty('--w', String(Math.max(6, (r.ms / max) * 100)) + '%') }} /><span>{fmtDuration(r.ms)}</span></span>}
                        {r.tokens > 0 && <span className={css.tok}>{fmtTokens(r.tokens)} tok</span>}
                      </span>
                    </button>
                    {open === r.id && <pre className={css.detail}>{JSON.stringify(r.detail, null, 2)}</pre>}
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </div>
  )
}
