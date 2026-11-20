/** B2 Space home (pages, databases, recent edits of the current Space) and the all-Spaces browser (switch, archived, create). */
import { useMemo, useState } from 'react'
import { cx, Avatar, AvatarStack, BentoCell, BentoGrid, Button, Card, CardBody, CardHeader, EmptyState, FilterBar, IconCalendar, IconChevronRight, IconPlus, IconSettings, IconUsers, KpiCard, ListRow, Skeleton, StatusChip } from '../../ds/index.ts'
import { Sparkline } from '../../ds/charts/index.ts'
import { IconComment, IconDatabase, IconFile } from '../../domain/ui-space/icons.tsx'
import { PageTile, pageHue } from '../../domain/ui-space/PageTile.tsx'
import { SpaceTile } from '../../domain/ui-space/SpaceParts.tsx'
import { actions, useCurrentSpace, usePeople, useStore } from '../../store/index.ts'
import { loc as locText, relativeTime, useFormat, useLang, useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { ROUTES_SPACE, createPageAndOpen, pageSnippet, reportError, useDatabases, useSpacePages, useSpaces } from './model.ts'
import './i18n.ts'
import './i18nV4.ts'
import css from './space.module.css'

const DAY = 864e5

/** Dashboard tile that starts a new page, template or database. */
function QuickCard({ icon, title, hint, hue, onClick }: { icon: React.ReactNode; title: string; hint: string; hue: string; onClick: () => void }) {
  return (
    <Card interactive padded={false} className={cx(css.quick)} role="button" tabIndex={0} aria-label={title} onClick={onClick} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick() } }}>
      <span className={css.quickIcon} style={{ '--hue': `var(--dsx-cat-${hue})` } as React.CSSProperties}>{icon}</span>
      <span className={css.quickText}><strong>{title}</strong><span>{hint}</span></span>
    </Card>
  )
}

/** Space home: Notion-style dashboard with quick create, KPIs, page gallery, databases and activity. */
export function SpaceHome() {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const f = useFormat()
  const space = useCurrentSpace()
  const { live, trashed } = useSpacePages()
  const dbs = useDatabases()
  const people = usePeople()
  const activity = useStore((s) => s.activity)
  const spaceActivity = useMemo(() => activity.filter((a) => a.spaceId === space?.id && (a.entityType === 'page' || a.entityType === 'database')), [activity, space?.id])
  const recent = spaceActivity.slice(0, 7)
  const memberList = useStore((s) => s.c.members.filter((m) => m.spaceId === s.currentSpaceId && !m.deletedAt))
  const perDay = useMemo(() => { const start = new Date(new Date().toDateString()).getTime() - 13 * DAY; return Array.from({ length: 14 }, (_, i) => spaceActivity.filter((a) => a.at >= start + i * DAY && a.at < start + (i + 1) * DAY).length) }, [spaceActivity])
  if (!space) {
    return (
      <Page title={t('space.home.title')} width="content">
        <EmptyState illustration="docs" title={t('space.home.noSpace')} body={t('space.home.noSpaceBody')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSpace) }}>{t('shell.createSpace')}</Button>} />
      </Page>
    )
  }
  const who = (id: string): string => { const p = people.find((x) => x.id === id); return p ? loc(p.name) : '' }
  const weekEdits = spaceActivity.filter((a) => a.at >= Date.now() - 7 * DAY).length
  const rowsTotal = dbs.reduce((n, d) => n + d.rows.length, 0)
  const lastEdit = live[0]?.updatedAt
  const shared = live.filter((p) => p.audience === 'link').length
  return (
    <Page width="wide" title={loc(space.name)} subtitle={loc(space.purpose) || t('space.home.noPurpose')}
      breadcrumb={[{ label: t('space.home.title'), onClick: () => { navigate(ROUTES_SPACE.all) } }, { label: loc(space.name) }]}
      actions={<>
        <Button icon={<IconUsers size={16} />} onClick={() => { navigate(ROUTES_SPACE.members) }}>{t('space.home.members', { n: memberList.length })}</Button>
        <Button iconOnly aria-label={t('space.settings.title')} icon={<IconSettings size={16} />} onClick={() => { navigate(ROUTES_SPACE.settings) }} />
        <Button variant="accent" icon={<IconPlus size={16} />} onClick={() => { void createPageAndOpen() }}>{t('space.pages.new')}</Button>
      </>}>
      <StateGate empty={null} skeleton={<HomeSkeleton label={t('common.loading')} />}>
        <section aria-label={t('space.home.quick')} className={css.quickRow}>
          <QuickCard icon={<IconFile size={18} />} hue="indigo" title={t('space.home.quick.page')} hint={t('space.home.quick.pageHint')} onClick={() => { void createPageAndOpen() }} />
          <QuickCard icon={<IconComment size={18} />} hue="teal" title={t('space.home.quick.meeting')} hint={t('space.home.quick.meetingHint')} onClick={() => { void createPageAndOpen('meeting') }} />
          <QuickCard icon={<IconCalendar size={18} />} hue="amber" title={t('space.home.quick.plan')} hint={t('space.home.quick.planHint')} onClick={() => { void createPageAndOpen('plan') }} />
          <QuickCard icon={<IconDatabase size={18} />} hue="violet" title={t('space.home.quick.db')} hint={t('space.home.quick.dbHint')} onClick={() => { navigate(ROUTES_SPACE.databases) }} />
        </section>
        <BentoGrid columns={4}>
          <KpiCard label={t('space.home.kpi.pages')} value={live.length} comparison={lastEdit ? t('space.home.kpi.updated', { when: relativeTime(lastEdit, lang) }) : t('space.pages.empty')} />
          <KpiCard label={t('space.home.kpi.dbs')} value={dbs.length} comparison={t('space.home.kpi.rows', { n: rowsTotal })} />
          <KpiCard label={t('space.home.kpi.members')} value={memberList.length} chartPlacement="end" chart={<AvatarStack people={memberList.map((m) => ({ kind: 'human' as const, name: loc(m.name) }))} max={4} size={28} />} />
          <KpiCard label={t('space.home.kpi.edits')} value={weekEdits} chart={<Sparkline data={perDay} height={36} color="indigo" labels={perDay.map((n, i) => `${f.date(Date.now() - (13 - i) * DAY, 'monthDay')}: ${n}`)} />} />
        </BentoGrid>
        <BentoGrid columns={4}>
          <BentoCell span={2} rowSpan={2} aria-labelledby="h-pages">
            <CardHeader title={<span id="h-pages">{t('space.home.pages')}</span>} subtitle={t('space.home.pagesSub')} actions={<Button variant="ghost" size="sm" onClick={() => { navigate(ROUTES_SPACE.pages) }}>{t('space.home.all', { n: live.length })}</Button>} />
            <CardBody>
              {live.length === 0
                ? <EmptyState compact illustration="docs" title={t('space.pages.empty')} body={t('space.pages.emptyBody')} primary={<Button variant="accent" onClick={() => { void createPageAndOpen() }}>{t('space.pages.new')}</Button>} />
                : <div className={css.pageGrid}>{live.slice(0, 6).map((p) => <PageTile key={p.id} page={p} snippet={pageSnippet(p, loc)} onOpen={() => { navigate(ROUTES_SPACE.page(p.id)) }} />)}</div>}
              {trashed.length > 0 && <Button variant="ghost" size="sm" className={cx(css.sectionLink)} onClick={() => { navigate(ROUTES_SPACE.trash) }}>{t('space.home.trash', { n: trashed.length })}</Button>}
            </CardBody>
          </BentoCell>
          <BentoCell span={2} aria-labelledby="h-dbs">
            <CardHeader title={<span id="h-dbs">{t('space.home.databases')}</span>} subtitle={t('space.home.dbsSub')} actions={<Button variant="ghost" size="sm" onClick={() => { navigate(ROUTES_SPACE.databases) }}>{t('space.home.allDbs')}</Button>} />
            <CardBody flush>
              {dbs.length === 0
                ? <EmptyState compact illustration="dashboards" title={t('space.db.empty')} body={t('space.db.emptyBody')} />
                : <div className={css.dbRows}>{dbs.map((d, i) => (
                  <ListRow key={d.id} onClick={() => { navigate(ROUTES_SPACE.db(d.id)) }} leading={<span className={css.dbIcon} style={{ '--hue': `var(--dsx-cat-${pageHue(d.id + i)})` } as React.CSSProperties}>{d.icon}</span>}
                    title={loc(d.name)} subtitle={t('space.home.rowsViews', { rows: d.rows.length, views: d.views.length })} trailing={<IconChevronRight size={14} />} />))}</div>}
            </CardBody>
          </BentoCell>
          <BentoCell span={2} aria-labelledby="h-recent">
            <CardHeader title={<span id="h-recent">{t('space.home.activity')}</span>} subtitle={t('space.home.activitySub')} />
            <CardBody flush>
              {recent.length === 0 ? <p className={css.emptyNote}>{t('space.home.recentEmpty')}</p> : (
                <div className={css.dbRows}>{recent.map((a) => (
                  <ListRow key={a.id} leading={<Avatar kind={a.actorId.startsWith('a-') ? 'agent' : 'human'} name={who(a.actorId) || '?'} size={28} />}
                    title={<><strong>{who(a.actorId)}</strong> {a.summary ? locText(a.summary, lang) : t(`space.verb.${a.verb}`)} <span className={css.entity}>{locText(a.title, lang)}</span></>}
                    trailing={<span className={css.muted}>{relativeTime(a.at, lang)}</span>} {...(a.entityType === 'page' ? { onClick: () => { navigate(ROUTES_SPACE.page(a.entityId)) } } : {})} />))}
                </div>)}
            </CardBody>
          </BentoCell>
        </BentoGrid>
        {shared > 0 && <p className={css.muted}>{t('space.home.kpi.shared', { n: shared })}</p>}
      </StateGate>
    </Page>
  )
}

function HomeSkeleton({ label }: { label: string }) {
  return (
    <div className={css.homeSkeleton} role="status" aria-busy="true" aria-label={label}>
      <div className={css.quickRow}>{[0, 1, 2, 3].map((i) => <Card key={i}><Skeleton width="60%" height={14} /><div className={css.skelGap} /><Skeleton width="40%" height={10} /></Card>)}</div>
      <BentoGrid columns={4}>{[0, 1, 2, 3].map((i) => <Card key={i}><Skeleton width="40%" height={12} /><div className={css.skelGap} /><Skeleton width="55%" height={30} radius={8} /></Card>)}</BentoGrid>
      <BentoGrid columns={4}><BentoCell span={2}><Skeleton height={260} radius={12} /></BentoCell><BentoCell span={2}><Skeleton height={260} radius={12} /></BentoCell></BentoGrid>
    </div>
  )
}

/** All Spaces: switch, create, archived. */
export function AllSpaces() {
  const t = useT()
  const loc = useLoc()
  const fmt = useFormat()
  const { live, archived } = useSpaces()
  const current = useStore((s) => s.currentSpaceId)
  const members = useStore((s) => s.c.members)
  const [tab, setTab] = useState<'active' | 'archived'>('active')
  const [q, setQ] = useState('')
  const list = (tab === 'active' ? live : archived).filter((s) => !q.trim() || (loc(s.name) + loc(s.purpose)).toLowerCase().includes(q.trim().toLowerCase()))
  const open = async (id: string): Promise<void> => { try { await actions.space.switchSpace(id); navigate(ROUTES_SPACE.home) } catch (e) { reportError(e) } }
  const restore = async (id: string): Promise<void> => { try { await actions.space.setArchived(id, false) } catch (e) { reportError(e) } }
  return (
    <Page width="content" title={t('space.all.title')} subtitle={t('space.all.subtitle', { n: live.length })} actions={<Button variant="accent" icon={<IconPlus size={16} />} onClick={() => { navigate(ROUTES.newSpace) }}>{t('shell.createSpace')}</Button>}>
      <FilterBar filters={[{ id: 'active', label: t('space.all.active'), count: live.length }, { id: 'archived', label: t('space.all.archived'), count: archived.length }]} value={tab} onChange={(id) => { setTab(id as 'active' | 'archived') }}
        search={{ value: q, onChange: setQ, placeholder: t('space.all.search') }} />
      <StateGate empty={null} isEmpty={false}>
        {list.length === 0
          ? <EmptyState icon={<IconSettings size={20} />} title={q ? t('space.all.noMatch') : tab === 'archived' ? t('space.all.noArchived') : t('space.all.none')} body={q ? t('space.all.noMatchBody') : tab === 'archived' ? t('space.all.noArchivedBody') : undefined} />
          : <div className={css.rows}>{list.map((s) => {
            const n = members.filter((m) => m.spaceId === s.id && !m.deletedAt).length
            return (
              <ListRow key={s.id} leading={<SpaceTile icon={s.icon} accent={s.accent} size={32} />} selected={s.id === current}
                title={<span className={css.spaceName}>{loc(s.name)}{s.id === current && <StatusChip status="done" label={t('space.all.current')} />}{s.archivedAt && <StatusChip status="archived" label={t('space.all.archived')} />}</span>}
                subtitle={`${loc(s.purpose) || t('space.home.noPurpose')} · ${t('shell.spaceMeta', { plan: s.plan, n })} · ${t('space.all.created', { date: fmt.date(s.createdAt) })}`}
                {...(s.archivedAt ? {} : { onClick: () => { void open(s.id) } })}
                trailing={s.archivedAt ? <Button size="sm" onClick={() => { void restore(s.id) }}>{t('common.restore')}</Button> : <Button size="sm" variant="ghost" iconOnly aria-label={t('space.settings.title')} icon={<IconSettings size={16} />} onClick={() => { void actions.space.switchSpace(s.id).then(() => { navigate(ROUTES_SPACE.settings) }) }} />} />
            )
          })}</div>}
      </StateGate>
    </Page>
  )
}
