/** Session browser (D4): search, pinned and archived views, row actions (rename, pin, fork, archive / unarchive, delete). Lands in `ui-workspace` (WorkspaceBrowser, SessionHierarchy). */
import { useMemo, useState } from 'react'
import { Button, EmptyState, FilterBar, IconArchive, IconChat, IconMore, IconPin, IconPlus, Menu, SkeletonRows, StatusChip } from '../../ds/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { useStore, type Session } from '../../store/index.ts'
import { useSessionActions } from '../../domain/ui-workspace/SessionActions.tsx'
import './i18n.ts'
import css from './conversation.module.css'

function Row({ s }: { s: Session }) {
  const t = useT(); const lang = useLang(); const f = useFormat()
  const ws = useStore((st) => st.c.workspaces.find((w) => w.id === s.workspaceId)?.name)
  const { items, dialog } = useSessionActions(s)
  const [open, setOpen] = useState(false)
  const status = s.status === 'running' ? 'running' : s.status === 'needs-you' ? 'needs-you' : 'done'
  return (
    <div className={css.sRow}>
      <button type="button" className={css.sMain} onClick={() => { navigate(ROUTES.session(s.id)) }}>
        <span className={css.sTitle}>{loc(s.title, lang)}</span>
        <span className={css.sSub}>{[ws, s.forkOf ? t('conv.sess.fork') : '', s.archivedAt ? t('conv.sess.archivedTag') : ''].filter(Boolean).join(' · ') || '\u00a0'}</span>
      </button>
      <span className={css.sTrail}>
        {s.pinned && <span className={css.pinMark} aria-label={t('conv.sess.pinned')}><IconPin size={14} /></span>}
        {!s.archivedAt && <StatusChip status={status} label={t('conv.status.' + status)} />}
        <time>{f.rel(s.updatedAt)}</time>
        <Menu open={open} onClose={() => { setOpen(false) }} align="end"
          anchor={<Button iconOnly variant="ghost" size="sm" aria-label={t('conv.sess.menu')} aria-haspopup="menu" icon={<IconMore size={16} />} onClick={() => { setOpen((o) => !o) }} />}
          items={items.flatMap((i) => [...(i.separatorBefore ? [{ type: 'separator' as const, id: 's' + i.id }] : []), { id: i.id, label: i.label, icon: i.icon, ...(i.danger ? { danger: true } : {}), ...(i.disabled ? { disabled: true } : {}) }])}
          onSelect={(id) => { setOpen(false); items.find((x) => x.id === id)?.onSelect() }} />
      </span>
      {dialog}
    </div>
  )
}

export function SessionsScreen({ query }: ScreenProps) {
  const t = useT(); const lang = useLang()
  const all = useStore((s) => s.c.sessions.filter((x) => !x.deletedAt))
  const [q, setQ] = useState('')
  const filter = query.get('filter') ?? 'all'
  const counts = { all: all.filter((x) => !x.archivedAt).length, pinned: all.filter((x) => x.pinned && !x.archivedAt).length, archived: all.filter((x) => x.archivedAt).length }
  const shown = useMemo(() => all.filter((x) => (filter === 'archived' ? !!x.archivedAt : !x.archivedAt && (filter !== 'pinned' || x.pinned)) && (!q || loc(x.title, lang).toLowerCase().includes(q.toLowerCase()))).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt), [all, filter, q, lang])
  const chips = (['all', 'pinned', 'archived'] as const).map((id) => ({ id, label: t('conv.sess.f.' + id), count: counts[id] }))
  return (
    <Page title={t('conv.sess.title')} subtitle={t('conv.sess.subtitle', { n: counts.all })} width="content"
      actions={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.newSession) }}>{t('conv.new')}</Button>}>
      <FilterBar filters={chips} value={filter} onChange={(id) => { setQuery('filter', id === 'all' ? null : id, { replace: true }) }} search={{ value: q, onChange: setQ, placeholder: t('conv.sess.search') }} />
      <StateGate isEmpty={all.length === 0} skeleton={<SkeletonRows rows={7} label={t('conv.loading')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState icon={<IconChat size={20} />} title={t('conv.sess.empty')} body={t('conv.sess.emptyBody')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSession) }}>{t('conv.new')}</Button>} />}>
        {shown.length === 0
          ? <EmptyState compact icon={filter === 'archived' ? <IconArchive size={20} /> : <IconChat size={20} />} title={t('conv.sess.emptyFiltered')} body={t('conv.sess.emptyFilteredBody')} primary={<Button onClick={() => { setQ(''); setQuery('filter', null, { replace: true }) }}>{t('conv.sess.clear')}</Button>} />
          : <div className={css.list}>{shown.map((s) => <Row key={s.id} s={s} />)}</div>}
      </StateGate>
    </Page>
  )
}
