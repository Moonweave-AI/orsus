/**
 * Projects overview (C1/C2): KPI cards, burn-up chart, status mix and one card per project (category stripe, health,
 * progress, people, next milestone). `/work/project/new` opens the create sheet.
 */
import { useMemo, useState } from 'react'
import { AvatarStack, BentoCell, BentoGrid, Button, Card, CardBody, CardHeader, EmptyState, FilterBar, IconAlertCircle, IconFlag, IconPlus, IconRestore, KpiCard, StatusChip, toast, type FilterChip } from '../../ds/index.ts'
import { AreaChart, DonutChart, ProgressBar, Sparkline } from '../../ds/charts/index.ts'
import { actions, usePeople, useStore, type Project } from '../../store/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { HEALTH_CHIP, HEALTH_KEY, burnUp, catVars, smoothen, effStatus, projectStats, reportError, useProjectCat, useProjects } from './model.ts'
import { WorkTabs } from './WorkScreen.tsx'
import { ProjectForm } from './ProjectForm.tsx'
import './i18n2.ts'
import './i18n3.ts'
import kpiBand from '../../domain/client-ui-goals-dashboards/KpiBand.module.css'
import css from './projects.module.css'

type F = 'all' | 'risk' | 'mine' | 'archived'
const HEALTH_COLOR = { 'on-track': 'emerald', 'at-risk': 'amber', 'off-track': 'rose' } as const

export function ProjectsScreen({ params, query }: ScreenProps) {
  void params
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const people = usePeople()
  const meId = useStore((s) => s.meId)
  const tasks = useStore((s) => s.c.tasks)
  const cat = useProjectCat()
  const active = useProjects()
  const archived = useProjects({ archived: true })
  const [search, setSearch] = useState('')
  const filter = (query.get('filter') ?? 'all') as F
  const creating = location.hash.includes('/project/new')
  const stats = useMemo(() => Object.fromEntries([...active, ...archived].map((p) => [p.id, projectStats(tasks.filter((x) => x.projectId === p.id))])), [active, archived, tasks])
  const base = filter === 'archived' ? archived : active
  const shown = base.filter((p) => (filter !== 'risk' || p.health !== 'on-track') && (filter !== 'mine' || p.ownerId === meId || p.memberIds.includes(meId)) && (!search.trim() || loc(p.name, lang).toLowerCase().includes(search.trim().toLowerCase()) || p.key.toLowerCase().includes(search.trim().toLowerCase())))
  const totals = { open: active.reduce((n, p) => n + (stats[p.id]?.open ?? 0), 0), done: active.reduce((n, p) => n + (stats[p.id]?.done ?? 0), 0), risk: active.filter((p) => p.health !== 'on-track').length, overdue: active.reduce((n, p) => n + (stats[p.id]?.overdue ?? 0), 0), review: active.reduce((n, p) => n + (stats[p.id]?.review ?? 0), 0) }
  const activeIds = useMemo(() => new Set(active.map((p) => p.id)), [active])
  const burn = useMemo(() => burnUp(tasks.filter((x) => activeIds.has(x.projectId))), [tasks, activeIds])
  const mix = useMemo(() => {
    const live = tasks.filter((x) => activeIds.has(x.projectId) && !x.deletedAt && x.status !== 'cancelled')
    return (['todo', 'doing', 'review', 'done'] as const).map((s, i) => ({ id: s, label: t(`common.status_${s}`), value: live.filter((x) => effStatus(x) === s).length, color: (['slate', 'sky', 'amber', 'emerald'] as const)[i] }))
  }, [tasks, activeIds, t])
  const chips: FilterChip[] = [{ id: 'all', label: t('work.pf.all'), count: active.length }, { id: 'risk', label: t('work.pf.risk'), count: totals.risk }, { id: 'mine', label: t('work.pf.mine') }, { id: 'archived', label: t('work.pf.archived'), count: archived.length }]
  const person = (id: string) => people.find((p) => p.id === id)
  const nextMs = (p: Project) => p.milestones.filter((m) => !m.done).sort((a, b) => a.due.localeCompare(b.due))[0]
  const newBtn = <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.work + '/project/new') }}>{t('work.project.new')}</Button>
  const restore = async (p: Project): Promise<void> => { try { await actions.projectsExt.restore(p.id); toast({ title: t('work.project.restored', { name: loc(p.name, lang) }), tone: 'success' }) } catch (e) { reportError(e) } }
  const labels = burn.labels.map((d) => f.date(d, 'monthDay'))
  const pct = totals.open + totals.done === 0 ? 0 : Math.round((totals.done / (totals.open + totals.done)) * 100)
  return (
    <Page title={t('work.title')} subtitle={t('work.projects.subtitle', { n: active.length })} tabs={<WorkTabs value="projects" />} actions={newBtn}>
      <StateGate isEmpty={active.length === 0 && archived.length === 0}
        skeleton={<div className={css.skelBento} aria-busy="true"><i /><i /><i /><i /><i data-w="3" /><i /><i /><i /><i /></div>}
        empty={<EmptyState illustration="tasks" title={t('work.projects.empty')} body={t('work.projects.emptyBody')} primary={newBtn} />}
        onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}>
        <BentoGrid className={kpiBand.band ?? ''}>
          <BentoCell bare><KpiCard icon={<IconFlag size={16} />} label={t('work.stat.active')} value={active.length} comparison={t('work.kpi.archivedN', { n: archived.length })} chart={<Sparkline data={smoothen(burn.scope)} height={32} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('work.stat.open')} value={totals.open} delta={{ text: t('work.kpi.inReview', { n: totals.review }), tone: 'neutral' }} chart={<Sparkline data={smoothen(burn.scope.map((s, i) => s - (burn.done[i] ?? 0)))} height={32} color="sky" />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('work.stat.done')} value={totals.done} delta={{ text: `${pct}%`, tone: 'good', direction: 'up' }} comparison={t('work.kpi.ofScope')} chart={<Sparkline data={smoothen(burn.done)} height={32} tone="good" />} /></BentoCell>
          <BentoCell bare><KpiCard icon={<IconAlertCircle size={16} />} label={t('work.stat.risk')} value={totals.risk} {...(totals.overdue > 0 ? { delta: { text: t('work.stat.overdue', { n: totals.overdue }), tone: 'bad' as const } } : totals.risk === 0 ? { comparison: t('work.kpi.allClear') } : {})}
            chart={<ProgressBar value={totals.risk} max={Math.max(1, active.length)} color="amber" to="rose" size="sm" ariaLabel={t('work.stat.risk')} />} /></BentoCell>
          <BentoCell bare span={3}>
            <Card>
              <CardHeader title={t('work.burn.title')} subtitle={t('work.burn.sub')} />
              <CardBody><AreaChart height={210} categories={labels} series={[{ id: 'scope', label: t('work.burn.scope'), data: burn.scope, color: 'slate', dashed: true }, { id: 'done', label: t('work.burn.done'), data: burn.done, color: 'indigo' }]} ariaLabel={t('work.burn.title')} /></CardBody>
            </Card>
          </BentoCell>
          <BentoCell bare>
            <Card>
              <CardHeader title={t('work.mix.title')} subtitle={t('work.mix.sub')} />
              <CardBody><DonutChart data={mix} size={150} thickness={16} legend="chips" centerLabel={t('work.mix.total')} ariaLabel={t('work.mix.title')} /></CardBody>
            </Card>
          </BentoCell>
        </BentoGrid>
        <FilterBar filters={chips} value={filter} onChange={(id) => { navigate(ROUTES.work + '/projects' + (id === 'all' ? '' : `?filter=${id}`), { replace: true }) }} search={{ value: search, onChange: setSearch, placeholder: t('work.pf.search') }} />
        {shown.length === 0 ? <EmptyState compact illustration="search-none" title={t('work.empty.filtered')} body={t('work.empty.filteredBody')} primary={<Button onClick={() => { setSearch(''); navigate(ROUTES.work + '/projects') }}>{t('work.clearFilters')}</Button>} /> : (
          <ul className={css.grid}>
            {shown.map((p) => {
              const st = stats[p.id]
              const ms = nextMs(p)
              const who = [p.ownerId, ...p.memberIds.filter((m) => m !== p.ownerId)].map(person).filter((x): x is NonNullable<ReturnType<typeof person>> => !!x).map((x) => ({ kind: x.kind, name: loc(x.name, lang) }))
              const trend = smoothen(burnUp(tasks.filter((x) => x.projectId === p.id), 14).done)
              return (
                <li key={p.id}>
                  <article className={css.pcard} data-archived={p.archivedAt ? '' : undefined} style={catVars(cat(p.id))}>
                    <span className={css.stripe} aria-hidden="true" />
                    <button type="button" className={css.cardMain} onClick={() => { navigate(`${ROUTES.work}/project/${p.id}`) }} aria-label={loc(p.name, lang)}>
                      <span className={css.cardTop}>
                        <span className={css.tile} aria-hidden="true">{p.key.slice(0, 2)}</span>
                        <span className={css.cardTitles}><span className={css.cardName}>{loc(p.name, lang)}</span><code>{p.key}</code></span>
                        <StatusChip status={HEALTH_CHIP[p.health]} label={t(HEALTH_KEY[p.health])} />
                      </span>
                      <span className={css.cardGoal}>{loc(p.goal, lang)}</span>
                      <span className={css.progRow}>
                        <span className={css.progMain}><ProgressBar value={st?.progress ?? 0} color={HEALTH_COLOR[p.health]} size="sm" ariaLabel={t('work.progress')} /></span>
                        <b>{st?.progress ?? 0}%</b>
                        <Sparkline data={trend} width={56} height={24} bare color={HEALTH_COLOR[p.health]} />
                      </span>
                      <span className={css.counts}>
                        <span><b>{st?.open ?? 0}</b> {t('work.kpi.open')}</span>
                        <span data-bad={(st?.overdue ?? 0) > 0 || undefined}><b>{st?.overdue ?? 0}</b> {t('work.stat.overdueTasks')}</span>
                        <span><b>{st?.done ?? 0}</b> {t('work.kpi.doneShort')}</span>
                      </span>
                      <span className={css.cardFoot}><AvatarStack people={who} size={24} max={4} /><span className={css.muted}>{ms ? t('work.nextMs', { title: loc(ms.title, lang), when: f.date(ms.due, 'monthDay') }) : t('work.noMs')}</span></span>
                    </button>
                    {p.archivedAt && <span className={css.restore}><Button size="sm" variant="ghost" icon={<IconRestore size={14} />} onClick={() => { void restore(p) }}>{t('common.restore')}</Button></span>}
                  </article>
                </li>
              )
            })}
          </ul>
        )}
      </StateGate>
      <ProjectForm open={creating} />
    </Page>
  )
}
