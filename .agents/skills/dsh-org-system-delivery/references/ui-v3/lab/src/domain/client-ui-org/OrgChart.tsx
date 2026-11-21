/**
 * Org chart (E1): Space → circles → roles → holders on a dot-grid canvas (stacked cards on phones) with a list alternative.
 * Humans are circles, agents violet rounded squares; vacancies are dashed with a Hire action; folded branches roll up cost.
 */
import { useMemo, useState } from 'react'
import { Avatar, BentoCell, BentoGrid, Button, Card, CardBody, CardHeader, DataTable, EmptyState, FilterBar, IconChevronDown, IconChevronRight, IconOrg, IconPlus, IconUsers, ListRow, Segmented, StatusChip, KpiCard, cx, type Column } from '../../ds/index.ts'
import { BarList, DonutChart, ProgressBar, RadialProgress } from '../../ds/charts/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { ScreenIdContext, clearForcedState, useScreenId, useScreenState } from '../../app/screenState.tsx'
import { ROUTES } from '../../app/routes.ts'
import { useStore } from '../../store/index.ts'
import { CircleSheet } from './CircleSheet.tsx'
import { RoleSheet } from './RoleSheet.tsx'
import { OrgCanvas } from './OrgCanvas.tsx'
import { BandSkeleton } from './skeletons.tsx'
import { CIRCLE_CATS, RES_CHIP, hireRoute, useNarrow, useOrgData, type CircleView, type OrgData } from './model.ts'
import './i18n.ts'
import './i18nV4.ts'
import css from './org.module.css'

function useSpaceName(): string {
  const lang = useLang()
  const name = useStore((s) => s.c.spaces.find((x) => x.id === s.currentSpaceId)?.name)
  return name ? loc(name, lang) : ''
}

function Rollup({ v }: { v: CircleView }) {
  const t = useT()
  const f = useFormat()
  const r = v.rollup
  return (
    <span className={css.rollup}>
      <span className={css.pill}>{t('org.rollup.roles', { n: r.roles })}</span>
      {r.vacancies > 0 && <span className={cx(css.pill, css.pillWarn)}>{t('org.rollup.vacancies', { n: r.vacancies })}</span>}
      {r.agents > 0 && <span className={cx(css.pill, css.pillAgent, css.num)}>{t('org.rollup.agents', { n: r.agents })} · {f.money(Math.round(r.cost))}</span>}
    </span>
  )
}

/** Phone layout: one card per circle with its roles as rows, sub-circles nested below. */
function StackedTree({ data }: { data: OrgData }) {
  const t = useT()
  const lang = useLang()
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const render = (v: CircleView, depth: number, color: string): React.ReactNode => {
    const closed = folded.has(v.circle.id)
    const name = loc(v.circle.name, lang)
    return (
      <Card key={v.circle.id} padded={false} className={css.stackCard} style={{ '--nc': `var(--dsx-cat-${color})` } as React.CSSProperties} data-depth={depth}>
        <div className={css.stackHead}>
          <span className={css.circleDot} aria-hidden="true" />
          <button type="button" className={css.stackName} onClick={() => { navigate(`/org/circle/${v.circle.id}`) }}>{name}</button>
          <button type="button" className={css.fold} aria-expanded={!closed} aria-label={t(closed ? 'org.expand' : 'org.collapse', { name })} onClick={() => { setFolded((s) => { const n = new Set(s); if (n.has(v.circle.id)) n.delete(v.circle.id); else n.add(v.circle.id); return n }) }}>{v.roles.length + v.children.length}<IconChevronDown size={12} className={css.foldIcon} /></button>
        </div>
        <div className={css.stackSub}><Rollup v={v} /></div>
        {!closed && (
          <div className={css.stackBody}>
            {v.roles.map((r) => (
              <ListRow key={r.role.id} onClick={() => { navigate(`/org/role/${r.role.id}`) }}
                leading={r.vacant ? <span className={css.vacantDot} aria-hidden="true" /> : <span className={css.avatarStack}>{r.holders.slice(0, 2).map((h) => <Avatar key={h.assignment.id} kind={h.kind} name={loc(h.name, lang)} size={28} />)}</span>}
                title={loc(r.role.name, lang)}
                subtitle={r.vacant ? t('org.vacant') : r.holders.map((h) => loc(h.name, lang)).join(', ')}
                trailing={r.vacant ? <Button size="sm" variant="ghost" className={css.rowAct} onClick={(e) => { e.stopPropagation(); navigate(hireRoute(r.role.id, r.role.circleId)) }}>{t('org.hire')}</Button> : <IconChevronRight size={14} />} />
            ))}
            {v.children.map((c) => render(c, depth + 1, color))}
          </div>
        )}
      </Card>
    )
  }
  return <div className={css.stack}>{data.tree.map((c, i) => render(c, 0, CIRCLE_CATS[i % CIRCLE_CATS.length] as string))}</div>
}

type ListFilter = 'all' | 'vacant' | 'agents' | 'humans'
function RoleList({ data }: { data: OrgData }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const [filter, setFilter] = useState<ListFilter>('all')
  const [search, setSearch] = useState('')
  const rows = useMemo(() => data.roleViews.filter((r) => r.circle && !r.circle.archivedAt).filter((r) => (filter === 'all' || (filter === 'vacant' && r.vacant) || (filter === 'agents' && r.holders.some((h) => h.kind === 'agent')) || (filter === 'humans' && r.holders.some((h) => h.kind === 'human'))) && (search === '' || `${loc(r.role.name, lang)} ${r.holders.map((h) => loc(h.name, lang)).join(' ')}`.toLowerCase().includes(search.toLowerCase()))).map((r) => ({ ...r, id: r.role.id })), [data.roleViews, filter, search, lang])
  const counts = { all: data.roleViews.length, vacant: data.roleViews.filter((r) => r.vacant).length, agents: data.roleViews.filter((r) => r.holders.some((h) => h.kind === 'agent')).length, humans: data.roleViews.filter((r) => r.holders.some((h) => h.kind === 'human')).length }
  type Row = (typeof rows)[number]
  const cols: Column<Row>[] = [
    { key: 'role', header: t('org.col.role'), render: (r) => <span className={css.cellStack}><span className={css.cellTitle}>{loc(r.role.name, lang)}</span><span className={css.cellSub}>{data.circleName(r.role.circleId)}</span></span> },
    { key: 'holder', header: t('org.col.holder'), render: (r) => r.vacant ? <span className={css.vacantInline}><span className={css.vacantDot} aria-hidden="true" />{t('org.vacant')}</span> : <span className={css.holderCells}>{r.holders.map((h) => { const n = loc(h.name, lang); return <span key={h.assignment.id} className={css.holderCell}><span className={css.avatarWrap} data-state={h.resident?.state}><Avatar kind={h.kind} name={n} size={24} /></span><span>{n}</span></span> })}</span> },
    { key: 'status', header: t('org.col.status'), hideBelow: 760, render: (r) => { const res = r.holders[0]?.resident; return res ? <StatusChip status={RES_CHIP[res.state]} label={t(`org.state.${res.state}`)} /> : r.vacant ? <StatusChip status="draft" label={t('org.vacant')} /> : <span className={css.muted}>{t('org.human')}</span> } },
    { key: 'autonomy', header: t('org.col.autonomy'), hideBelow: 900, render: (r) => { const h = r.holders.find((x) => x.kind === 'agent'); return h ? <span className={css.autonomy}>{t(`org.autonomy.${h.assignment.autonomy}`)}</span> : <span className={css.muted}>—</span> } },
    { key: 'cost', header: t('org.col.cost'), numeric: true, hideBelow: 900, render: (r) => { const res = r.holders[0]?.resident; return res ? (<span className={css.costCell}><span className={css.num}>{f.money(Math.round(res.stats.cost))}</span><ProgressBar value={res.budget > 0 ? (res.stats.cost / res.budget) * 100 : 0} size="sm" color="violet" ariaLabel={t('org.col.cost')} /></span>) : '—' } },
    { key: 'act', header: '', width: 56, align: 'end', render: (r) => r.vacant ? <Button size="sm" variant="ghost" className={css.rowAct} onClick={(e) => { e.stopPropagation(); navigate(hireRoute(r.role.id, r.role.circleId)) }}>{t('org.hire')}</Button> : null },
  ]
  return (
    <Card padded={false} className={css.tableCard}>
      <div className={css.tableBar}>
        <FilterBar filters={(['all', 'vacant', 'agents', 'humans'] as const).map((id) => ({ id, label: t(`org.filter.${id}`), count: counts[id] }))} value={filter} onChange={(id) => { setFilter(id as ListFilter) }} search={{ value: search, onChange: setSearch, placeholder: t('org.searchRoles') }} />
      </div>
      <DataTable columns={cols} rows={rows} onRowClick={(r) => { navigate(`/org/role/${r.role.id}`) }} empty={<EmptyState compact illustration="search-none" title={t('org.empty.filtered')} body={t('org.empty.filteredBody')} primary={<Button onClick={() => { setFilter('all'); setSearch('') }}>{t('org.clearFilters')}</Button>} />} caption={t('org.listCaption')} />
    </Card>
  )
}

/** Distribution cards: who holds the roles and where the agent budget goes. */
function Distribution({ data }: { data: OrgData }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const humans = data.roleViews.filter((r) => r.holders.some((h) => h.kind === 'human')).length
  const agents = data.roleViews.filter((r) => r.holders.some((h) => h.kind === 'agent')).length
  const vacant = data.roleViews.filter((r) => r.vacant).length
  const spend = data.tree.map((c, i) => ({ id: c.circle.id, label: loc(c.circle.name, lang), value: Math.round(c.rollup.cost), hint: t('org.rollup.agents', { n: c.rollup.agents }), color: CIRCLE_CATS[i % CIRCLE_CATS.length] as string }))
  return (
    <BentoGrid columns={4}>
      <BentoCell span={2}>
        <CardHeader title={t('org.dist.holders')} subtitle={t('org.dist.holdersSub')} />
        <CardBody><DonutChart size={168} thickness={16} centerLabel={t('org.stat.roles')} data={[{ id: 'h', label: t('org.filter.humans'), value: humans, color: 'indigo' }, { id: 'a', label: t('org.filter.agents'), value: agents, color: 'violet' }, { id: 'v', label: t('org.vacant'), value: vacant, color: 'amber' }]} /></CardBody>
      </BentoCell>
      <BentoCell span={2}>
        <CardHeader title={t('org.dist.spend')} subtitle={t('org.dist.spendSub')} />
        <CardBody><BarList items={spend} format={(n) => f.money(n)} /></CardBody>
      </BentoCell>
    </BentoGrid>
  )
}

/** KPI band. Hidden while the screen is loading, empty, errored or forbidden, so it never contradicts the state below it. */
function KpiBand({ data }: { data: OrgData }) {
  const t = useT()
  const f = useFormat()
  const state = useScreenState()
  const compactBand = useNarrow(480)
  if (state === 'loading' || state === 'empty' || state === 'error' || state === 'forbidden') return null
  const r = data.tree.reduce((a, c) => ({ roles: a.roles + c.rollup.roles, vac: a.vac + c.rollup.vacancies, agents: a.agents + c.rollup.agents, humans: a.humans + c.rollup.humans, cost: a.cost + c.rollup.cost, budget: a.budget + c.rollup.budget }), { roles: 0, vac: 0, agents: 0, humans: 0, cost: 0, budget: 0 })
  const filled = r.roles - r.vac
  return (
    <BentoGrid columns={4} className={cx(css.kpiBand)}>
      <KpiCard icon={<IconOrg size={16} />} label={t('org.stat.circles')} value={data.circles.length} comparison={t('org.stat.holdersMix', { people: r.humans, agents: r.agents })} />
      <KpiCard icon={<IconUsers size={16} />} label={t('org.stat.roles')} value={filled} unit={t('org.stat.ofRoles', { n: r.roles })} chartPlacement={compactBand ? 'bottom' : 'end'} chart={<RadialProgress value={r.roles > 0 ? (filled / r.roles) * 100 : 0} size={compactBand ? 60 : 64} thickness={compactBand ? 6 : 8} from="indigo" to="violet" ariaLabel={t('org.stat.roles')} />} />
      <KpiCard icon={<IconPlus size={16} />} label={t('org.stat.vacancies')} value={r.vac} {...(r.vac > 0 ? { delta: { text: t('org.stat.hireHint'), tone: 'bad' as const } } : { delta: { text: t('org.stat.allFilled'), tone: 'good' as const } })} />
      <KpiCard label={t('org.stat.agentCost')} value={f.money(Math.round(r.cost))} comparison={t('org.stat.ofBudget', { n: f.money(r.budget) })} chart={<ProgressBar value={r.budget > 0 ? (r.cost / r.budget) * 100 : 0} color="violet" to="indigo" size="sm" ariaLabel={t('org.stat.agentCost')} />} />
    </BentoGrid>
  )
}

/** Mini legend explaining the node vocabulary of the chart. */
function Legend() {
  const t = useT()
  return (
    <div className={css.legend} aria-label={t('org.legend')}>
      <span className={css.legendItem}><Avatar kind="human" name={t('org.human')} size={20} />{t('org.human')}</span>
      <span className={css.legendItem}><Avatar kind="agent" name={t('org.agent')} size={20} />{t('org.agent')}</span>
      <span className={css.legendItem}><span className={css.vacantDotSm} aria-hidden="true" />{t('org.vacant')}</span>
      <span className={css.legendItem}><span className={css.beatLegend} aria-hidden="true" />{t('org.legend.beat')}</span>
    </div>
  )
}

/** Org chart screen: chart or list, plus the circle and role drawers selected by the route. */
export function OrgScreen({ path, params }: { path: string; params: Record<string, string> }) {
  const t = useT()
  const actualId = useScreenId()
  const data = useOrgData()
  const narrow = useNarrow()
  const view = new URLSearchParams(location.hash.split('?')[1] ?? '').get('view') === 'list' ? 'list' : 'tree'
  const empty = data.tree.length === 0
  const spaceName = useSpaceName()
  const drawer = path === '/org' ? null : path === '/org/circle/new' ? { kind: 'circle-new' as const } : path === '/org/role/new' ? { kind: 'role-new' as const } : path.startsWith('/org/circle/') ? { kind: 'circle' as const, id: params['id'] ?? '' } : { kind: 'role' as const, id: params['id'] ?? '' }
  const baseQ = view === 'list' ? '?view=list' : ''
  const close = (): void => { navigate(ROUTES.org + baseQ) }
  return (
    <>
      <ScreenIdContext.Provider value="org.chart">
        <Page width="full" title={t('org.chart.title')} subtitle={t('org.chart.subtitle')}
          actions={<>
            <Segmented value={view} onChange={(v) => { setQuery('view', v === 'list' ? 'list' : null, { replace: true }) }} label={t('org.view')} options={[{ value: 'tree', label: t('org.view.tree') }, { value: 'list', label: t('org.view.list') }]} />
            <Button icon={<IconPlus size={14} />} onClick={() => { navigate('/org/role/new') }} disabled={empty}>{t('org.addRole')}</Button>
            <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/org/circle/new') }}>{t('org.newCircle')}</Button>
          </>}>
          {!empty && <KpiBand data={data} />}
          <StateGate isEmpty={empty} skeleton={<BandSkeleton label={t('common.loading')} height={460} />}
            empty={<EmptyState icon={<IconOrg size={20} />} title={t('org.empty.title')} body={t('org.empty.body')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/org/circle/new') }}>{t('org.newCircle')}</Button>} />}
            onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
            {view === 'list' ? <><Distribution data={data} /><RoleList data={data} /></> : narrow ? <StackedTree data={data} /> : <><Legend /><OrgCanvas data={data} spaceName={spaceName} /></>}
          </StateGate>
        </Page>
      </ScreenIdContext.Provider>
      <ScreenIdContext.Provider value={actualId}>
        <CircleSheet mode={drawer?.kind === 'circle-new' ? 'new' : drawer?.kind === 'circle' ? 'view' : null} id={drawer?.kind === 'circle' ? drawer.id : undefined} onClose={close} />
        <RoleSheet mode={drawer?.kind === 'role-new' ? 'new' : drawer?.kind === 'role' ? 'view' : null} id={drawer?.kind === 'role' ? drawer.id : undefined} onClose={close} />
      </ScreenIdContext.Provider>
    </>
  )
}
