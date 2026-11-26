/**
 * Sole Unified Organization & Agents Hub (`/org`):
 * 1. Identical top `PageHeader + Tabs + FilterBar` geometry across BOTH tabs (`团队与岗位结构` and `全部成员与智能体`) — zero layout jump on switch.
 * 2. Neo4j-style Force-Directed Graph (`OrgForceGraph`) showing EVERY entity (Space, Teams, Filled Roles, Vacant Roles,
 *    Assigned Agents, Standalone/Unassigned Agents, Assigned Members, Unassigned Members) distinguished by node colors.
 * 3. Zero route navigation on actions: Invite Member, New Role, New Team, New Agent, and clicking any Team / Role / Member / Agent
 *    all open in-place right drawers/side-peeks over `#/org`.
 */
import { useMemo, useState } from 'react'
import { Avatar, Button, Card, DataTable, EmptyState, FilterBar, IconOrg, IconPlus, StatusChip, Tabs, type Column, type FilterChip } from '../../ds/index.ts'
import { ProgressBar } from '../../ds/charts/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { closePeek, openPeek } from '../../app/SidePeek.tsx'
import { useInSidePeek } from '../../app/sidePanelCoordinator.ts'
import { navigate } from '../../app/router.ts'
import { ScreenIdContext, clearForcedState } from '../../app/screenState.tsx'
import { ROUTES } from '../../app/routes.ts'
import { useStore } from '../../store/index.ts'
import { CircleSheet } from './CircleSheet.tsx'
import { RoleSheet } from './RoleSheet.tsx'
import { OrgForceGraph, type OrgGraphFilter } from './OrgForceGraph.tsx'
import { InviteMemberSheet, MemberDetailBody, MemberPeek, MembersRosterView, useRosterEntries, type RosterKindFilter } from './Members.tsx'
import { QuickAgentDrawer } from './QuickAgentDrawer.tsx'
import { BandSkeleton } from './skeletons.tsx'
import { RES_CHIP, useOrgData, type OrgData } from './model.ts'
import './i18n.ts'
import './i18nV4.ts'
import css from './org.module.css'

function useSpaceName(): string {
  const lang = useLang()
  const name = useStore((s) => s.c.spaces.find((x) => x.id === s.currentSpaceId)?.name)
  return name ? loc(name, lang) : ''
}

function RoleList({
  data,
  filter,
  search,
  onSelectRole,
  onResetFilters,
}: {
  data: OrgData
  filter: OrgGraphFilter
  search: string
  onSelectRole: (roleId: string) => void
  onResetFilters: () => void
}) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const q = search.trim().toLowerCase()

  const rows = useMemo(() => {
    return data.roleViews
      .filter((r) => r.circle && !r.circle.archivedAt)
      .filter((r) => {
        if (filter === 'agent' && !r.holders.some((h) => h.kind === 'agent')) return false
        if (filter === 'member' && !r.holders.some((h) => h.kind === 'human')) return false
        if (q && !`${loc(r.role.name, lang)} ${data.circleName(r.role.circleId)} ${r.holders.map((h) => loc(h.name, lang)).join(' ')}`.toLowerCase().includes(q)) return false
        return true
      })
      .map((r) => ({ ...r, id: r.role.id }))
  }, [data, filter, q, lang])

  type Row = (typeof rows)[number]
  const cols: Column<Row>[] = [
    { key: 'role', header: zh ? '岗位' : 'Role', render: (r) => <span className={css.cellStack}><span className={css.cellTitle}>{loc(r.role.name, lang)}</span><span className={css.cellSub}>{data.circleName(r.role.circleId)}</span></span> },
    { key: 'holder', header: zh ? '当前分配' : 'Assigned to', render: (r) => r.vacant ? <span className={css.vacantInline}><span className={css.vacantDot} aria-hidden="true" />{zh ? '待分配' : 'Unassigned'}</span> : <span className={css.holderCells}>{r.holders.map((h) => { const n = loc(h.name, lang); return <span key={h.assignment.id} className={css.holderCell}><span className={css.avatarWrap} data-state={h.resident?.state}><Avatar kind={h.kind} name={n} size={24} /></span><span>{n}</span></span> })}</span> },
    { key: 'status', header: t('org.col.status'), hideBelow: 760, render: (r) => { const res = r.holders[0]?.resident; return res ? <StatusChip status={RES_CHIP[res.state]} label={t(`org.state.${res.state}`)} /> : r.vacant ? <StatusChip status="draft" label={zh ? '待分配' : 'Vacant'} /> : <span className={css.muted}>{t('org.human')}</span> } },
    { key: 'cost', header: t('org.col.cost'), numeric: true, hideBelow: 900, render: (r) => { const res = r.holders[0]?.resident; return res ? (<span className={css.costCell}><span className={css.num}>{f.money(Math.round(res.stats.cost))}</span><ProgressBar value={res.budget > 0 ? (res.stats.cost / res.budget) * 100 : 0} size="sm" color="violet" ariaLabel={t('org.col.cost')} /></span>) : '—' } },
    { key: 'act', header: '', width: 90, align: 'end', render: (r) => <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); onSelectRole(r.role.id) }}>{r.vacant ? (zh ? '分配' : 'Assign') : (zh ? '管理' : 'Manage')}</Button> },
  ]
  return (
    <Card padded={false} className={css.tableCard}>
      <DataTable
        columns={cols}
        rows={rows}
        onRowClick={(r) => { onSelectRole(r.role.id) }}
        empty={<EmptyState compact illustration="search-none" title={t('org.empty.filtered')} body={t('org.empty.filteredBody')} primary={<Button onClick={onResetFilters}>{t('org.clearFilters')}</Button>} />}
        caption={t('org.listCaption')}
      />
    </Card>
  )
}

type OrgDrawer =
  | { kind: 'invite' }
  | { kind: 'new-agent'; roleId?: string | undefined }
  | { kind: 'circle-new' }
  | { kind: 'circle'; id: string }
  | { kind: 'role-new'; circleId?: string | undefined }
  | { kind: 'role'; id: string }
  | { kind: 'member'; id: string }
  | null

export function OrgScreen({ path, params, query }: { path: string; params: Record<string, string>; query?: URLSearchParams | undefined }) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const inPeek = useInSidePeek()
  const data = useOrgData()
  const rosterEntries = useRosterEntries()
  const spaceName = useSpaceName()

  const qs = query ?? new URLSearchParams(location.hash.split('?')[1] ?? '')
  const peekMemberId = inPeek ? qs.get('member') : null
  const [tab, setTab] = useState<'map' | 'roster'>(() => (qs.get('tab') === 'roster' ? 'roster' : 'map'))
  const [mapView, setMapView] = useState<'graph' | 'list'>(() => (qs.get('view') === 'list' ? 'list' : 'graph'))
  const [rosterLayout, setRosterLayout] = useState<'cards' | 'table'>('cards')
  const [graphFilter, setGraphFilter] = useState<OrgGraphFilter>('all')
  const [rosterFilter, setRosterFilter] = useState<RosterKindFilter>('all')
  const [search, setSearch] = useState('')

  const initialDrawer = (): OrgDrawer => {
    if (inPeek && qs.get('member')) return null
    if (qs.get('invite') === '1') return { kind: 'invite' }
    if (qs.get('newAgent') === '1') return { kind: 'new-agent', roleId: qs.get('role') ?? undefined }
    if (qs.get('member')) return { kind: 'member', id: qs.get('member') as string }
    if (path === '/org/circle/new') return { kind: 'circle-new' }
    if (path === '/org/role/new') return { kind: 'role-new', circleId: qs.get('circle') ?? undefined }
    if (path.startsWith('/org/circle/') && params['id']) return { kind: 'circle', id: params['id'] }
    if (path.startsWith('/org/role/') && params['id']) return { kind: 'role', id: params['id'] }
    return null
  }
  const [drawer, setDrawer] = useState<OrgDrawer>(initialDrawer)

  const openDrawer = (next: OrgDrawer): void => {
    if (!inPeek) closePeek()
    setDrawer(next)
  }

  const openAgent = (aid: string): void => {
    setDrawer(null)
    openPeek(`/resident/${aid}`)
  }

  const closeDrawer = (): void => {
    setDrawer(null)
    if (!inPeek && (path !== '/org' || qs.get('newAgent') || qs.get('invite') || qs.get('member'))) {
      navigate(ROUTES.org, { replace: true })
    }
  }

  if (peekMemberId) {
    return (
      <Page width="content" title={zh ? '成员详情' : 'Member details'}>
        <MemberDetailBody
          id={peekMemberId}
          onClose={closePeek}
          onOpenRole={(rid) => { openDrawer({ kind: 'role', id: rid }) }}
        />
        <RoleSheet
          mode={drawer?.kind === 'role' ? 'view' : null}
          id={drawer?.kind === 'role' ? drawer.id : undefined}
          onClose={() => { setDrawer(null) }}
          onSelectRole={(rid) => { setDrawer({ kind: 'role', id: rid }) }}
          onNewAgentForRole={(rid) => { setDrawer({ kind: 'new-agent', roleId: rid }) }}
          onOpenAgent={openAgent}
          onOpenMember={(mid) => { openPeek(`/org?tab=roster&member=${mid}`) }}
        />
      </Page>
    )
  }

  const activeAgents = data.residents.filter((r) => r.state !== 'archived')
  const totalGraphNodes = 1 + data.circles.length + data.roleViews.length + activeAgents.length + data.members.length

  const mapChips: FilterChip[] = [
    { id: 'all', label: zh ? '全部对象' : 'All nodes', count: totalGraphNodes },
    { id: 'team', label: zh ? '团队' : 'Teams', count: data.circles.length },
    { id: 'role', label: zh ? '岗位（含空缺）' : 'Roles (incl. vacant)', count: data.roleViews.length },
    { id: 'agent', label: zh ? '智能体（含未分配）' : 'Agents (incl. standalone)', count: activeAgents.length },
    { id: 'member', label: zh ? '成员' : 'Members', count: data.members.length },
  ]

  const rosterChips: FilterChip[] = [
    { id: 'all', label: zh ? '全部' : 'All', count: rosterEntries.length },
    { id: 'agent', label: zh ? '智能体' : 'Agents', count: rosterEntries.filter((e) => e.kind === 'agent').length },
    { id: 'human', label: zh ? '成员' : 'Members', count: rosterEntries.filter((e) => e.kind === 'human').length },
    { id: 'unassigned', label: zh ? '未绑定岗位' : 'Unassigned', count: rosterEntries.filter((e) => e.unassigned).length },
  ]

  return (
    <>
      <ScreenIdContext.Provider value="org.chart">
        <Page
          width="full"
          title={zh ? '组织与智能体' : 'Organization & Agents'}
          subtitle={zh ? '管理组织结构与智能体的唯一入口：团队、岗位、智能体与成员完全解耦，所有新建与配置均在侧栏内完成。' : 'Sole hub for organization & agents: teams, roles, standalone agents, and members managed in-place without page jumps.'}
          tabs={
            <Tabs
              appearance="underline"
              value={tab}
              onChange={(v) => { setTab(v) }}
              label={zh ? '组织视图' : 'Organization sections'}
              items={[
                { value: 'map', label: zh ? '团队与岗位结构' : 'Teams & roles graph', count: totalGraphNodes },
                { value: 'roster', label: zh ? '全部成员与智能体' : 'All people & agents', count: rosterEntries.length },
              ]}
            />
          }
          actions={
            <>
              <Button variant="ghost" onClick={() => { openDrawer({ kind: 'invite' }) }}>{zh ? '邀请成员' : 'Invite member'}</Button>
              <Button onClick={() => { openDrawer({ kind: 'role-new' }) }}>{zh ? '新建岗位' : 'New role'}</Button>
              <Button onClick={() => { openDrawer({ kind: 'circle-new' }) }}>{zh ? '新建团队' : 'New team'}</Button>
              <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { openDrawer({ kind: 'new-agent' }) }}>{zh ? '新建智能体' : 'New agent'}</Button>
            </>
          }
        >
          {/* Shared Unified Toolbar across BOTH tabs — identical position, height, and structure so switching tabs never jumps! */}
          <FilterBar
            filters={tab === 'map' ? mapChips : rosterChips}
            value={tab === 'map' ? graphFilter : rosterFilter}
            onChange={(id) => {
              if (tab === 'map') setGraphFilter(id as OrgGraphFilter)
              else setRosterFilter(id as RosterKindFilter)
            }}
            search={{
              value: search,
              onChange: setSearch,
              placeholder: tab === 'map' ? (zh ? '搜索团队、岗位、智能体或成员…' : 'Search teams, roles, agents, members…') : t('org.members.search'),
            }}
            views={
              tab === 'map'
                ? {
                    label: t('org.view'),
                    value: mapView,
                    onChange: (v) => { setMapView(v as 'graph' | 'list') },
                    options: [
                      { value: 'graph', label: zh ? '力导向图' : 'Force graph' },
                      { value: 'list', label: zh ? '岗位列表' : 'Role list' },
                    ],
                  }
                : {
                    label: t('org.dir.view'),
                    value: rosterLayout,
                    onChange: (v) => { setRosterLayout(v as 'cards' | 'table') },
                    options: [
                      { value: 'cards', label: t('org.dir.cards') },
                      { value: 'table', label: t('org.dir.table') },
                    ],
                  }
            }
          />

          {tab === 'map' ? (
            <StateGate
              isEmpty={data.circles.length === 0 && activeAgents.length === 0 && data.members.length === 0}
              skeleton={<BandSkeleton label={t('common.loading')} height={480} />}
              empty={<EmptyState icon={<IconOrg size={20} />} title={t('org.empty.title')} body={t('org.empty.body')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { openDrawer({ kind: 'circle-new' }) }}>{zh ? '新建团队' : 'New team'}</Button>} />}
              onRetry={clearForcedState}
              onReload={clearForcedState}
              onKeepMine={clearForcedState}
              whoCanGrant={t('org.who')}
            >
              {mapView === 'list' ? (
                <RoleList
                  data={data}
                  filter={graphFilter}
                  search={search}
                  onSelectRole={(rid) => { openDrawer({ kind: 'role', id: rid }) }}
                  onResetFilters={() => { setGraphFilter('all'); setSearch('') }}
                />
              ) : (
                <OrgForceGraph
                  data={data}
                  spaceName={spaceName}
                  filter={graphFilter}
                  search={search}
                  onSelectTeam={(cid) => { openDrawer({ kind: 'circle', id: cid }) }}
                  onSelectRole={(rid) => { openDrawer({ kind: 'role', id: rid }) }}
                  onSelectAgent={openAgent}
                  onSelectMember={(mid) => { openDrawer({ kind: 'member', id: mid }) }}
                />
              )}
            </StateGate>
          ) : (
            <MembersRosterView
              kindFilter={rosterFilter}
              search={search}
              layout={rosterLayout}
              onResetFilters={() => { setRosterFilter('all'); setSearch('') }}
              onOpenAgent={openAgent}
              onOpenMember={(mid) => { openDrawer({ kind: 'member', id: mid }) }}
            />
          )}
        </Page>
      </ScreenIdContext.Provider>

      <InviteMemberSheet open={drawer?.kind === 'invite'} onClose={closeDrawer} />

      <CircleSheet
        mode={drawer?.kind === 'circle-new' ? 'new' : drawer?.kind === 'circle' ? 'view' : null}
        id={drawer?.kind === 'circle' ? drawer.id : undefined}
        onClose={closeDrawer}
        onSelectCircle={(cid) => { openDrawer({ kind: 'circle', id: cid }) }}
        onOpenRole={(rid) => { openDrawer({ kind: 'role', id: rid }) }}
        onNewRole={(cid) => { openDrawer({ kind: 'role-new', circleId: cid }) }}
      />

      <RoleSheet
        mode={drawer?.kind === 'role-new' ? 'new' : drawer?.kind === 'role' ? 'view' : null}
        id={drawer?.kind === 'role' ? drawer.id : undefined}
        defaultCircleId={drawer?.kind === 'role-new' ? drawer.circleId : undefined}
        onClose={closeDrawer}
        onSelectRole={(rid) => { openDrawer({ kind: 'role', id: rid }) }}
        onNewAgentForRole={(rid) => { openDrawer({ kind: 'new-agent', roleId: rid }) }}
        onOpenAgent={openAgent}
        onOpenMember={(mid) => { openDrawer({ kind: 'member', id: mid }) }}
      />

      <MemberPeek
        id={drawer?.kind === 'member' ? drawer.id : undefined}
        onClose={closeDrawer}
        onOpenRole={(rid) => { openDrawer({ kind: 'role', id: rid }) }}
      />

      <QuickAgentDrawer
        open={drawer?.kind === 'new-agent'}
        defaultRoleId={drawer?.kind === 'new-agent' ? drawer.roleId : undefined}
        onClose={closeDrawer}
      />
    </>
  )
}
