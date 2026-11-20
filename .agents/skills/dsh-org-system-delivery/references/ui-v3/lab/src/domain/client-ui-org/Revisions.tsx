/** Revision history list (newest first) with optional restore of an earlier version. */
import { Button, Timeline } from '../../ds/index.ts'
import { loc, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { usePeople, type Id, type Revision } from '../../store/index.ts'
import { useRevisions } from './model.ts'
import './i18n.ts'
import css from './org.module.css'

/** Enum values that appear in revision changes, mapped to localized label keys. */
const ENUM_KEYS: Record<string, string> = {
  pending: 'org.req.state.pending', assembling: 'org.req.state.assembling', approved: 'org.req.state.approved', rejected: 'org.req.state.rejected', cancelled: 'org.req.state.cancelled',
  proposal: 'org.off.phase.proposal', executing: 'org.off.phase.executing', stalled: 'org.off.phase.stalled', failed: 'org.off.phase.failed', done: 'org.off.phase.done', requisition: 'org.state.requisition', assembly: 'org.state.assembly', probation: 'org.state.probation', active: 'org.state.active', improvement: 'org.state.improvement', dormant: 'org.state.dormant', offboarding: 'org.state.offboarding', archived: 'org.state.archived',
  standing: 'org.kind.standing', temporary: 'org.kind.temporary', ask: 'org.autonomy.ask', notify: 'org.autonomy.notify', auto: 'org.autonomy.auto',
}

const show = (v: unknown, lang: 'en' | 'zh', label: (k: string) => string): string => {
  if (v == null) return '—'
  if (typeof v === 'string') { const k = ENUM_KEYS[v]; return k ? label(k) : v }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return v.map((x) => show(x, lang, label)).join(', ')
  if (typeof v === 'object' && 'en' in v && 'zh' in v) return String((v as Record<string, unknown>)[lang])
  return '…'
}

/**
 * @param props.id - entity id whose revisions to list.
 * @param props.onRestore - receives the revision whose `before` state should be restored; omit when the entity has no restore.
 * @param props.fields - field key → localized label.
 */
export function RevisionList({ id, onRestore, fields }: { id: Id; onRestore?: (r: Revision) => void; fields: Record<string, string> }) {
  const t = useT()
  const lang = useLang()
  const revs = useRevisions(id)
  const people = usePeople()
  const who = (a: Id): string => { const p = people.find((x) => x.id === a); return p ? loc(p.name, lang) : t('common.you') }
  if (revs.length === 0) return <p className={css.muted}>{t('org.history.empty')}</p>
  return (
    <Timeline items={revs.slice(0, 8).map((r, i) => ({
      id: r.id, status: i === 0 ? 'current' as const : 'done' as const,
      title: loc(r.summary, lang), meta: `${who(r.actorId)} · ${relativeTime(r.at, lang)}`,
      body: (
        <span className={css.revBody}>
          {r.changes.filter((c) => c.field !== 'steps').slice(0, 3).map((c) => <span key={c.field} className={css.change}><b>{fields[c.field] ?? c.field}</b> {show(c.from, lang, t)} → {show(c.to, lang, t)}</span>)}
          {onRestore && i > 0 && r.changes.length > 0 && <Button size="sm" variant="ghost" onClick={() => { onRestore(r) }}>{t('org.history.restore', { n: r.rev })}</Button>}
        </span>
      ),
    }))} />
  )
}
