/** Session browser (D4): search, pinned and archived views, row actions (rename, pin, fork, archive / unarchive, delete). Lands in `ui-workspace` (WorkspaceBrowser, SessionHierarchy). */
import { useMemo, useState } from 'react'
import { Button, Card, DataTable, EmptyState, FilterBar, IconArchive, IconChat, IconCheckCircle, IconMore, IconPin, IconPlus, KpiCard, Menu, SkeletonRows, Sparkline, StatusChip, type Column } from '../../ds/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { useStore, type Session } from '../../store/index.ts'
import { IconBranch } from '../../domain/ui-conversation/icons.tsx'
import { sessionStatus } from './model.ts'
import { useSessionActions } from '../../domain/ui-workspace/SessionActions.tsx'
import './i18n.ts'
import css from './conversation.module.css'

function RowMenu({ s }: { s: Session }) {
  const t = useT()
  const { items, dialog } = useSessionActions(s)
  const [open, setOpen] = useState(false)
  return (
    <span className={css.rowMenu} onClick={(e) => { e.stopPropagation() }} onKeyDown={(e) => { e.stopPropagation() }} role="presentation">
      <Menu open={open} onClose={() => { setOpen(false) }} align="end"
        anchor={<Button iconOnly variant="ghost" size="sm" aria-label={t('conv.sess.menu')} aria-haspopup="menu" icon={<IconMore size={16} />} onClick={() => { setOpen((o) => !o) }} />}
        items={items.flatMap((i) => [...(i.separatorBefore ? [{ type: 'separator' as const, id: 's' + i.id }] : []), { id: i.id, label: i.label, icon: i.icon, ...(i.danger ? { danger: true } : {}), ...(i.disabled ? { disabled: true } : {}) }])}
        onSelect={(id) => { setOpen(false); items.find((x) => x.id === id)?.onSelect() }} />
      {dialog}
    </span>
  )
}

/** Messages per day over the last 7 days, smoothed so the sparkline reads as a trend. */
function weekActivity(all: readonly Session[]): number[] {
  const day = 86_400_000
  const end = new Date().setHours(23, 59, 59, 999)
  const raw = Array.from({ length: 7 }, (_, i) => all.reduce((n, s) => n + s.messages.filter((m) => m.at <= end - (6 - i) * day && m.at > end - (7 - i) * day).length, 0))
  return raw.map((v, i) => Math.round(((raw[i - 1] ?? v) + v * 2 + (raw[i + 1] ?? v)) / 4 * 10) / 10)
}

export function SessionsScreen({ query }: ScreenProps) {
  const t = useT(); const lang = useLang(); const f = useFormat()
  const all = useStore((s) => s.c.sessions.filter((x) => !x.deletedAt))
  const workspaces = useStore((s) => s.c.workspaces)
  const [q, setQ] = useState('')
  const filter = query.get('filter') ?? 'all'
  const live = all.filter((x) => !x.archivedAt)
  const counts = { all: live.length, pinned: live.filter((x) => x.pinned).length, archived: all.filter((x) => x.archivedAt).length }
  const shown = useMemo(() => all.filter((x) => (filter === 'archived' ? !!x.archivedAt : !x.archivedAt && (filter !== 'pinned' || x.pinned)) && (!q || loc(x.title, lang).toLowerCase().includes(q.toLowerCase()))).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt), [all, filter, q, lang])
  const chips = (['all', 'pinned', 'archived'] as const).map((id) => ({ id, label: t('conv.sess.f.' + id), count: counts[id] }))
  const wsName = (s: Session): string => workspaces.find((w) => w.id === s.workspaceId)?.name ?? ''
  const running = live.filter((x) => sessionStatus(x) === 'running').length
  const needs = live.filter((x) => sessionStatus(x) === 'needs-you').length
  const msgs = live.reduce((n, x) => n + x.messages.length, 0)
  const activity = useMemo(() => weekActivity(live), [live])
  const columns: Column<Session>[] = [
    { key: 'title', header: t('conv.sess.col.session'), render: (s) => {
      const st = sessionStatus(s)
      return (
        <span className={css.sCell}>
          <span className={css.sMain}>
            <span className={css.sTitle}><i className={css.sDot} data-s={st} />{s.pinned && <span className={css.pinMark} aria-label={t('conv.sess.pinned')}><IconPin size={12} /></span>}{loc(s.title, lang)}</span>
            <span className={css.sSub}>{[wsName(s), loc(s.preset, lang), s.forkOf ? t('conv.sess.fork') : ''].filter(Boolean).join(' · ') || '\u00a0'}</span>
          </span>
        </span>
      )
    } },
    { key: 'status', header: t('conv.sess.col.status'), width: 130, render: (s) => (s.archivedAt ? <StatusChip status="archived" label={t('conv.sess.archivedTag')} /> : <StatusChip status={sessionStatus(s)} label={t('conv.status.' + sessionStatus(s))} />) },
    { key: 'model', header: t('conv.sess.col.model'), width: 190, hideBelow: 1100, render: (s) => <span className={css.modelChip}>{s.model}</span> },
    { key: 'messages', header: t('conv.sess.col.messages'), width: 96, numeric: true, hideBelow: 760, render: (s) => f.num(s.messages.length) },
    { key: 'updated', header: t('conv.sess.col.updated'), width: 140, numeric: true, render: (s) => <time className={css.sTime} title={f.date(s.updatedAt, 'datetime')}>{f.rel(s.updatedAt)}</time> },
    { key: 'menu', header: '', width: 48, align: 'end', render: (s) => <RowMenu s={s} /> },
  ]
  return (
    <Page title={t('conv.sess.title')} subtitle={t('conv.sess.subtitle', { n: counts.all })} width="wide"
      actions={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.newSession) }}>{t('conv.new')}</Button>}>
      <StateGate isEmpty={all.length === 0} skeleton={<SkeletonRows rows={7} label={t('conv.loading')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState illustration="agents" title={t('conv.sess.empty')} body={t('conv.sess.emptyBody')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSession) }}>{t('conv.new')}</Button>} />}>
        <div className={css.kpis}>
          <KpiCard label={t('conv.sess.kpi.messages')} value={msgs} icon={<IconChat size={16} />} chart={<Sparkline data={activity} width={160} height={28} />} comparison={t('conv.sess.kpi.week')} />
          <KpiCard label={t('conv.status.running')} value={running} icon={<IconBranch size={16} />} comparison={t('conv.sess.kpi.runningNote')} />
          <KpiCard label={t('conv.status.needs-you')} value={needs} icon={<IconCheckCircle size={16} />} comparison={t('conv.sess.kpi.needsNote')} {...(needs > 0 ? { delta: { text: t('conv.sess.kpi.act'), tone: 'bad' as const } } : {})} />
        </div>
        <Card padded={false} className={css.tableCard}>
          <div className={css.tableBar}>
            <FilterBar filters={chips} value={filter} onChange={(id) => { setQuery('filter', id === 'all' ? null : id, { replace: true }) }} search={{ value: q, onChange: setQ, placeholder: t('conv.sess.search') }} />
          </div>
          <DataTable<Session> columns={columns} rows={shown} caption={t('conv.sess.title')} onRowClick={(s) => { navigate(ROUTES.session(s.id)) }}
            empty={<EmptyState compact illustration={filter === 'archived' ? 'docs' : 'search-none'} title={t('conv.sess.emptyFiltered')} body={t('conv.sess.emptyFilteredBody')} primary={<Button onClick={() => { setQ(''); setQuery('filter', null, { replace: true }) }}>{t('conv.sess.clear')}</Button>} />} />
        </Card>
      </StateGate>
    </Page>
  )
}
