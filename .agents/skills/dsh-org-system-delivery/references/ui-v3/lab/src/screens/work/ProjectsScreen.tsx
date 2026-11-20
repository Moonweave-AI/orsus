/** Projects list (C1/C2): health, progress and people per project; `/work/project/new` opens the create sheet. */
import { useMemo, useState } from 'react'
import { AvatarStack, Button, EmptyState, FilterBar, IconFlag, IconPlus, IconRestore, ProgressBar, SkeletonRows, StatStrip, StatusChip, toast, type FilterChip } from '../../ds/index.ts'
import { actions, usePeople, useStore, type Project } from '../../store/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { HEALTH_CHIP, HEALTH_KEY, projectStats, reportError, useProjects } from './model.ts'
import { WorkTabs } from './WorkScreen.tsx'
import { ProjectForm } from './ProjectForm.tsx'
import './i18n2.ts'
import css from './projects.module.css'

type F = 'all' | 'risk' | 'mine' | 'archived'

export function ProjectsScreen({ params, query }: ScreenProps) {
  void params
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const people = usePeople()
  const meId = useStore((s) => s.meId)
  const tasks = useStore((s) => s.c.tasks)
  const active = useProjects()
  const archived = useProjects({ archived: true })
  const [search, setSearch] = useState('')
  const filter = (query.get('filter') ?? 'all') as F
  const creating = location.hash.includes('/project/new')
  const stats = useMemo(() => Object.fromEntries([...active, ...archived].map((p) => [p.id, projectStats(tasks.filter((x) => x.projectId === p.id))])), [active, archived, tasks])
  const base = filter === 'archived' ? archived : active
  const shown = base.filter((p) => (filter !== 'risk' || p.health !== 'on-track') && (filter !== 'mine' || p.ownerId === meId || p.memberIds.includes(meId)) && (!search.trim() || loc(p.name, lang).toLowerCase().includes(search.trim().toLowerCase()) || p.key.toLowerCase().includes(search.trim().toLowerCase())))
  const totals = { open: active.reduce((n, p) => n + (stats[p.id]?.open ?? 0), 0), done: active.reduce((n, p) => n + (stats[p.id]?.done ?? 0), 0), risk: active.filter((p) => p.health !== 'on-track').length, overdue: active.reduce((n, p) => n + (stats[p.id]?.overdue ?? 0), 0) }
  const chips: FilterChip[] = [{ id: 'all', label: t('work.pf.all'), count: active.length }, { id: 'risk', label: t('work.pf.risk'), count: totals.risk }, { id: 'mine', label: t('work.pf.mine') }, { id: 'archived', label: t('work.pf.archived'), count: archived.length }]
  const person = (id: string) => people.find((p) => p.id === id)
  const nextMs = (p: Project) => p.milestones.filter((m) => !m.done).sort((a, b) => a.due.localeCompare(b.due))[0]
  const newBtn = <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.work + '/project/new') }}>{t('work.project.new')}</Button>
  const restore = async (p: Project): Promise<void> => { try { await actions.projectsExt.restore(p.id); toast({ title: t('work.project.restored', { name: loc(p.name, lang) }), tone: 'success' }) } catch (e) { reportError(e) } }
  return (
    <Page title={t('work.title')} subtitle={t('work.projects.subtitle', { n: active.length })} tabs={<WorkTabs value="projects" />} actions={newBtn}>
      <StateGate isEmpty={active.length === 0 && archived.length === 0} skeleton={<SkeletonRows rows={5} label={t('common.loading')} />}
        empty={<EmptyState icon={<IconFlag size={20} />} title={t('work.projects.empty')} body={t('work.projects.emptyBody')} primary={newBtn} />}
        onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}>
        <StatStrip items={[{ label: t('work.stat.active'), value: f.num(active.length) }, { label: t('work.stat.open'), value: f.num(totals.open) }, { label: t('work.stat.done'), value: f.num(totals.done) }, { label: t('work.stat.risk'), value: f.num(totals.risk), ...(totals.risk > 0 ? { delta: { text: t('work.stat.overdue', { n: totals.overdue }), tone: 'bad' as const } } : {}) }]} />
        <FilterBar filters={chips} value={filter} onChange={(id) => { navigate(ROUTES.work + '/projects' + (id === 'all' ? '' : `?filter=${id}`), { replace: true }) }} search={{ value: search, onChange: setSearch, placeholder: t('work.pf.search') }} />
        {shown.length === 0 ? <EmptyState compact title={t('work.empty.filtered')} body={t('work.empty.filteredBody')} primary={<Button onClick={() => { setSearch(''); navigate(ROUTES.work + '/projects') }}>{t('work.clearFilters')}</Button>} /> : (
          <ul className={css.grid}>
            {shown.map((p) => {
              const st = stats[p.id]
              const ms = nextMs(p)
              const who = [p.ownerId, ...p.memberIds.filter((m) => m !== p.ownerId)].map(person).filter((x): x is NonNullable<ReturnType<typeof person>> => !!x).map((x) => ({ kind: x.kind, name: loc(x.name, lang) }))
              return (
                <li key={p.id}>
                  <article className={css.card} data-archived={p.archivedAt ? '' : undefined}>
                    <button type="button" className={css.cardMain} onClick={() => { navigate(`${ROUTES.work}/project/${p.id}`) }} aria-label={loc(p.name, lang)}>
                      <span className={css.cardTop}><code>{p.key}</code><StatusChip status={HEALTH_CHIP[p.health]} label={t(HEALTH_KEY[p.health])} /></span>
                      <span className={css.cardName}>{loc(p.name, lang)}</span>
                      <span className={css.cardGoal}>{loc(p.goal, lang)}</span>
                      <span className={css.prog}><ProgressBar value={st?.progress ?? 0} tone={p.health === 'off-track' ? 'danger' : p.health === 'at-risk' ? 'warn' : 'accent'} label={t('work.progress')} /><b>{st?.progress ?? 0}%</b></span>
                      <span className={css.cardFoot}><AvatarStack people={who} size={24} max={4} /><span className={css.muted}>{ms ? t('work.nextMs', { title: loc(ms.title, lang), when: f.date(ms.due, 'monthDay') }) : t('work.noMs')}</span></span>
                    </button>
                    {p.archivedAt && <Button size="sm" icon={<IconRestore size={14} />} onClick={() => { void restore(p) }}>{t('common.restore')}</Button>}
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
