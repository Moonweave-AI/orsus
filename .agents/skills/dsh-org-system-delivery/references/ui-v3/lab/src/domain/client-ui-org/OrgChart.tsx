/**
 * Org chart (E1): Space → circles → roles → holders as a pannable, zoomable tree (stacked tree on phones) with a list alternative.
 * Humans are circles, agents violet rounded squares; vacancies are dashed with a Hire action; folded branches roll up cost.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { Avatar, Button, DataTable, EmptyState, FilterBar, IconChevronDown, IconMinus, IconOrg, IconPlus, ListRow, Segmented, SkeletonRows, StatStrip, StatusChip, Tooltip, cx, type Column } from '../../ds/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { ScreenIdContext, clearForcedState, useScreenId, useScreenState } from '../../app/screenState.tsx'
import { ROUTES } from '../../app/routes.ts'
import { CircleSheet } from './CircleSheet.tsx'
import { RoleSheet } from './RoleSheet.tsx'
import { RES_CHIP, hireRoute, heartbeatTone, useNarrow, useOrgData, type CircleView, type Holder, type OrgData, type RoleView } from './model.ts'
import './i18n.ts'
import css from './org.module.css'

function HolderLine({ h, compact = false }: { h: Holder; compact?: boolean }) {
  const t = useT()
  const lang = useLang()
  const r = h.resident
  const name = loc(h.name, lang)
  return (
    <span className={css.holder}>
      <span className={css.avatarWrap} data-state={r?.state}><Avatar kind={h.kind} name={name} size={compact ? 20 : 24} /></span>
      <span className={css.holderText}>
        <span className={css.holderName}>{name}</span>
        {r ? (
          <span className={css.holderMeta}>
            <span className={css.beat} data-tone={heartbeatTone(r)} aria-hidden="true" />
            {r.paused ? t('org.paused') : relativeTime(r.heartbeatAt, lang)}
            <span className={css.autonomy} data-level={h.assignment.autonomy}>{t(`org.autonomy.${h.assignment.autonomy}`)}</span>
          </span>
        ) : h.member ? <span className={css.holderMeta}>{loc(h.member.title, lang)}</span> : null}
      </span>
      {r && r.state !== 'active' && !compact && <StatusChip status={RES_CHIP[r.state]} label={t(`org.state.${r.state}`)} />}
    </span>
  )
}

function RoleCard({ v }: { v: RoleView }) {
  const t = useT()
  const lang = useLang()
  return (
    <div className={cx(css.role, v.vacant && css.vacant)} role="button" tabIndex={0} aria-label={`${loc(v.role.name, lang)}${v.vacant ? ' · ' + t('org.vacant') : ''}`}
      onClick={() => { navigate(`/org/role/${v.role.id}`) }} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); navigate(`/org/role/${v.role.id}`) } }}>
      <span className={css.roleName}>{loc(v.role.name, lang)}{v.role.kind === 'temporary' && <span className={css.tag}>{t('org.kind.temporary')}</span>}</span>
      {v.holders.map((h) => <HolderLine key={h.assignment.id} h={h} />)}
      {v.vacant && (
        <span className={css.vacantRow}>
          <span className={css.vacantText}>{t('org.vacant')}</span>
          <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); navigate(hireRoute(v.role.id, v.role.circleId)) }}>{t('org.hire')}</Button>
        </span>
      )}
    </div>
  )
}

function Rollup({ v }: { v: CircleView }) {
  const t = useT()
  const f = useFormat()
  const r = v.rollup
  return (
    <span className={css.rollup}>
      <span>{t('org.rollup.roles', { n: r.roles })}</span>
      {r.vacancies > 0 && <span className={css.warnText}>{t('org.rollup.vacancies', { n: r.vacancies })}</span>}
      {r.agents > 0 && <Tooltip label={t('org.rollup.costTip', { spent: f.money(Math.round(r.cost)), budget: f.money(r.budget) })}><span className={css.num}>{t('org.rollup.agents', { n: r.agents })} · {f.money(Math.round(r.cost))}</span></Tooltip>}
    </span>
  )
}

function CircleBranch({ v, folded, toggle, nested }: { v: CircleView; folded: Set<string>; toggle: (id: string) => void; nested: boolean }) {
  const t = useT()
  const lang = useLang()
  const isFolded = folded.has(v.circle.id)
  const kids = v.roles.length + v.children.length
  return (
    <div className={css.branch}>
      <div className={cx(css.circle, nested && css.circleNested)} data-folded={isFolded || undefined}>
        <button type="button" className={css.circleMain} onClick={() => { navigate(`/org/circle/${v.circle.id}`) }}>
          <span className={css.circleName}>{loc(v.circle.name, lang)}</span>
          {!nested && <span className={css.circlePurpose}>{loc(v.circle.purpose, lang)}</span>}
        </button>
        <div className={css.circleFoot}>
          <Rollup v={v} />
          {kids > 0 && <button type="button" className={css.fold} aria-expanded={!isFolded} aria-label={t(isFolded ? 'org.expand' : 'org.collapse', { name: loc(v.circle.name, lang) })} onClick={() => { toggle(v.circle.id) }}>{kids}<IconChevronDown size={12} className={css.foldIcon} /></button>}
        </div>
      </div>
      {!isFolded && kids > 0 && (
        <ul className={css.rail}>
          {v.roles.map((r) => <li key={r.role.id}><RoleCard v={r} /></li>)}
          {v.children.map((c) => <li key={c.circle.id}><CircleBranch v={c} folded={folded} toggle={toggle} nested /></li>)}
        </ul>
      )}
    </div>
  )
}

function TreeView({ data }: { data: OrgData }) {
  const t = useT()
  const lang = useLang()
  const space = loc(data.circles[0] ? '' : '', lang)
  void space
  const [zoom, setZoom] = useState(1)
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const vp = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; sl: number; st: number } | null>(null)
  const toggle = (id: string): void => { setFolded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n }) }
  const clamp = (z: number): number => Math.max(0.5, Math.min(1.4, Math.round(z * 100) / 100))
  const fit = (): void => {
    const el = vp.current
    const c = canvas.current
    if (!el || !c) return
    const natural = c.scrollWidth / zoom
    setZoom(clamp(Math.min(1, (el.clientWidth - 16) / natural)))
    el.scrollTo({ left: 0, top: 0 })
  }
  useEffect(() => { const el = vp.current; if (!el) return; const onWheel = (e: WheelEvent): void => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom((z) => clamp(z - e.deltaY * 0.002)) } }; el.addEventListener('wheel', onWheel, { passive: false }); return () => { el.removeEventListener('wheel', onWheel) } }, [])
  const firstFit = useRef(true)
  useEffect(() => { if (firstFit.current && canvas.current) { firstFit.current = false; fit() } })
  const down = (e: RPointerEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest('button,[role=button],a')) return
    const el = vp.current
    if (!el) return
    drag.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop }
    el.setPointerCapture(e.pointerId)
  }
  const move = (e: RPointerEvent<HTMLDivElement>): void => { const d = drag.current; const el = vp.current; if (!d || !el) return; el.scrollLeft = d.sl - (e.clientX - d.x); el.scrollTop = d.st - (e.clientY - d.y) }
  const up = (): void => { drag.current = null }
  const spaceName = useSpaceName()
  return (
    <div className={css.stage}>
      <div ref={vp} className={css.viewport} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} tabIndex={0} aria-label={t('org.chartLabel')}>
        <div ref={canvas} className={css.canvas} style={{ '--org-zoom': zoom } as React.CSSProperties}>
          <div className={css.rootNode}><IconOrg size={14} />{spaceName}</div>
          <ul className={css.top}>
            {data.tree.map((c) => <li key={c.circle.id} className={css.topItem}><CircleBranch v={c} folded={folded} toggle={toggle} nested={false} /></li>)}
          </ul>
        </div>
      </div>
      <div className={css.zoomBar} role="group" aria-label={t('org.zoom')}>
        <Button size="sm" variant="ghost" iconOnly aria-label={t('org.zoomOut')} icon={<IconMinus size={14} />} onClick={() => { setZoom((z) => clamp(z - 0.1)) }} />
        <span className={css.zoomVal}>{Math.round(zoom * 100)}%</span>
        <Button size="sm" variant="ghost" iconOnly aria-label={t('org.zoomIn')} icon={<IconPlus size={14} />} onClick={() => { setZoom((z) => clamp(z + 0.1)) }} />
        <Button size="sm" variant="ghost" onClick={fit}>{t('org.fit')}</Button>
      </div>
    </div>
  )
}

function useSpaceName(): string {
  const lang = useLang()
  const sp = useStoreSpace()
  return sp ? loc(sp, lang) : ''
}
import { useStore } from '../../store/index.ts'
function useStoreSpace() { return useStore((s) => s.c.spaces.find((x) => x.id === s.currentSpaceId)?.name) }

function StackedTree({ data }: { data: OrgData }) {
  const t = useT()
  const lang = useLang()
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const render = (v: CircleView, depth: number): React.ReactNode => {
    const closed = folded.has(v.circle.id)
    return (
      <section key={v.circle.id} className={css.stackCircle} data-depth={depth}>
        <div className={css.stackHead}>
          <button type="button" className={css.stackName} onClick={() => { navigate(`/org/circle/${v.circle.id}`) }}>{loc(v.circle.name, lang)}</button>
          <Rollup v={v} />
          <button type="button" className={css.fold} aria-expanded={!closed} aria-label={t(closed ? 'org.expand' : 'org.collapse', { name: loc(v.circle.name, lang) })} onClick={() => { setFolded((s) => { const n = new Set(s); if (n.has(v.circle.id)) n.delete(v.circle.id); else n.add(v.circle.id); return n }) }}>{v.roles.length + v.children.length}<IconChevronDown size={12} className={css.foldIcon} /></button>
        </div>
        {!closed && <div className={css.stackBody}>{v.roles.map((r) => <RoleCard key={r.role.id} v={r} />)}{v.children.map((c) => render(c, depth + 1))}</div>}
      </section>
    )
  }
  return <div className={css.stack}>{data.tree.map((c) => render(c, 0))}</div>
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
    { key: 'role', header: t('org.col.role'), render: (r) => <span className={css.cellStack}><span>{loc(r.role.name, lang)}</span><span className={css.cellSub}>{data.circleName(r.role.circleId)}</span></span> },
    { key: 'holder', header: t('org.col.holder'), render: (r) => r.vacant ? <span className={css.vacantText}>{t('org.vacant')}</span> : <span className={css.cellStack}>{r.holders.map((h) => <HolderLine key={h.assignment.id} h={h} compact />)}</span> },
    { key: 'status', header: t('org.col.status'), hideBelow: 760, render: (r) => { const res = r.holders[0]?.resident; return res ? <StatusChip status={RES_CHIP[res.state]} label={t(`org.state.${res.state}`)} /> : r.vacant ? <StatusChip status="draft" label={t('org.vacant')} /> : <span className={css.muted}>{t('org.human')}</span> } },
    { key: 'autonomy', header: t('org.col.autonomy'), hideBelow: 900, render: (r) => { const h = r.holders.find((x) => x.kind === 'agent'); return h ? t(`org.autonomy.${h.assignment.autonomy}`) : '—' } },
    { key: 'cost', header: t('org.col.cost'), numeric: true, hideBelow: 900, render: (r) => { const res = r.holders[0]?.resident; return res ? f.money(Math.round(res.stats.cost)) : '—' } },
    { key: 'act', header: '', width: 90, align: 'end', render: (r) => r.vacant ? <Button size="sm" onClick={(e) => { e.stopPropagation(); navigate(hireRoute(r.role.id, r.role.circleId)) }}>{t('org.hire')}</Button> : null },
  ]
  return (
    <>
      <FilterBar filters={(['all', 'vacant', 'agents', 'humans'] as const).map((id) => ({ id, label: t(`org.filter.${id}`), count: counts[id] }))} value={filter} onChange={(id) => { setFilter(id as ListFilter) }} search={{ value: search, onChange: setSearch, placeholder: t('org.searchRoles') }} />
      <DataTable columns={cols} rows={rows} onRowClick={(r) => { navigate(`/org/role/${r.role.id}`) }} empty={<EmptyState compact title={t('org.empty.filtered')} body={t('org.empty.filteredBody')} primary={<Button onClick={() => { setFilter('all'); setSearch('') }}>{t('org.clearFilters')}</Button>} />} caption={t('org.listCaption')} />
    </>
  )
}

/** Stat strip that hides while the screen is loading, empty, errored or forbidden, so it never contradicts the state shown below it. */
function GatedStats({ items }: { items: React.ComponentProps<typeof StatStrip>['items'] }) {
  const state = useScreenState()
  if (state === 'loading' || state === 'empty' || state === 'error' || state === 'forbidden') return null
  return <StatStrip items={items} />
}

/** Org chart screen: chart or list, plus the circle and role drawers selected by the route. */
export function OrgScreen({ path, params }: { path: string; params: Record<string, string> }) {
  const t = useT()
  const f = useFormat()
  const actualId = useScreenId()
  const data = useOrgData()
  const narrow = useNarrow()
  const view = new URLSearchParams(location.hash.split('?')[1] ?? '').get('view') === 'list' ? 'list' : 'tree'
  const empty = data.tree.length === 0
  const r = data.tree.reduce((a, c) => ({ roles: a.roles + c.rollup.roles, vac: a.vac + c.rollup.vacancies, agents: a.agents + c.rollup.agents, cost: a.cost + c.rollup.cost, budget: a.budget + c.rollup.budget }), { roles: 0, vac: 0, agents: 0, cost: 0, budget: 0 })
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
          {!empty && <GatedStats items={[
            { label: t('org.stat.circles'), value: data.circles.length },
            { label: t('org.stat.roles'), value: r.roles - r.vac, unit: t('org.stat.ofRoles', { n: r.roles }) },
            { label: t('org.stat.vacancies'), value: r.vac, ...(r.vac > 0 ? { delta: { text: t('org.stat.hireHint'), tone: 'neutral' as const } } : {}) },
            { label: t('org.stat.agentCost'), value: f.money(Math.round(r.cost)), unit: t('org.stat.ofBudget', { n: f.money(r.budget) }) },
          ]} />}
          <StateGate isEmpty={empty} skeleton={<SkeletonRows rows={6} avatar label={t('common.loading')} />}
            empty={<EmptyState icon={<IconOrg size={20} />} title={t('org.empty.title')} body={t('org.empty.body')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/org/circle/new') }}>{t('org.newCircle')}</Button>} />}
            onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
            {view === 'list' ? <RoleList data={data} /> : narrow ? <StackedTree data={data} /> : <TreeView data={data} />}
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
