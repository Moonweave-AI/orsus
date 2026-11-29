/** The organization page: one header and filter over the graph, role list, and roster. */

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import {
  Button, EmptyState, IconPlusOutlineRegular, IconRefreshOutlineRegular, Menu, MenuItemButton, PageFrame, SearchField,
  SegmentedControl, Select,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceMemberDirectory } from '@moonweaveai/dsh-client-ui-space/client'
import type { HostObservable, InjectFace, PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type { ResidentAgents } from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import type { OrgEntity } from './entity.ts'
import { buildOrgGraph, type OrgGraphTarget } from './graph-model.ts'
import { OrgChart } from './OrgChart.tsx'
import { OrgForceGraph } from './OrgForceGraph.tsx'
import type { OrgTranslate } from './locales.ts'
import { buildOrgModel, kindApplies, orgKinds, type OrgFilter, type OrgKind, type OrgPerson, type OrgTab } from './model.ts'
import type { OrgData, OrgReadFailure } from './org-data.ts'
import { RoleList } from './RoleList.tsx'
import { Roster } from './Roster.tsx'
import css from './Org.module.css'

/** View choices kept while the user moves between pages. */
export interface OrgViewState extends OrgFilter {
  readonly tab: OrgTab
  readonly labels: boolean
  readonly safety: boolean
}

/** Initial view choices. */
export const INITIAL_VIEW: OrgViewState = { tab: 'chart', search: '', teamId: '', kind: 'all', labels: true, safety: false }

/** Commands and sources the page receives. */
export type OrgPageInjected = InjectFace<{
  /** Keep organization data loaded while the page is on screen. */
  watch: () => () => void
  reload: () => void
  setView: (patch: Partial<OrgViewState>) => void
  signIn: () => void
  /** Open the Space home, where a Space is created or chosen. */
  setupSpace: () => void
  show: (entity: OrgEntity) => void
  /** Show an agent in the agent drawer. */
  openAgent: (residentId: string) => void
  /** Show the agent creation drawer. */
  createAgent: () => void
  hooks: {
    /** Whether the viewer currently holds member access to the Space. */
    orgAccess: HostObservable<ReturnType<Context['uiSpaceMemberAccess']['getSnapshot']>>
    orgData: HostObservable<OrgData>
    orgDirectory: HostObservable<SpaceMemberDirectory>
    orgView: HostObservable<OrgViewState>
    /** Agent drawers, while the agent plugin is loaded. */
    orgAgents: HostObservable<ResidentAgents | null>
  }
}>

/** Page props. */
export type OrgPageProps = OrgPageInjected & PropsRenderSlots<'org.governance'> & { readonly t: OrgTranslate }

const views = ['chart', 'graph', 'roles', 'roster'] as const
const ALL = '__all'

function Notice({ failure, reload, t }: {
  readonly failure: OrgReadFailure
  readonly reload: () => void
  readonly t: OrgTranslate
}): ReactNode {
  return <p className={css.notice} role={failure.kind === 'failed' ? 'alert' : 'status'}>
    <span>{t(failure.key)}</span>
    {failure.kind === 'failed' && <Button size="sm" variant="outline" onClick={reload}>{t('error.retry')}</Button>}
  </p>
}

/**
 * Render the organization page.
 * @param props - shared data, view choices, and navigation.
 * @returns the page with its three views.
 */
export function OrgPage({
  t, watch, reload, setView, signIn, setupSpace, show, openAgent, createAgent, renderSlot,
  useOrgAccess, useOrgData, useOrgDirectory, useOrgView, useOrgAgents,
}: OrgPageProps): ReactNode {
  const id = useId()
  const data = useOrgData(value => value)
  const directory = useOrgDirectory(value => value)
  const view = useOrgView(value => value)
  const agentsAvailable = useOrgAgents(value => value !== null)
  const signedIn = useOrgAccess(access => access.signal !== undefined && !access.signal.aborted)
  useEffect(() => watch(), [watch])
  const model = useMemo(() => buildOrgModel(data.chart.value, data.roster.value, directory.members),
    [data.chart.value, data.roster.value, directory.members])
  const teams = model.teams.filter(team => !team.archived)
  const filter: OrgFilter = {
    search: view.search,
    teamId: teams.some(team => team.id === view.teamId) ? view.teamId : '',
    kind: kindApplies(view.tab, view.kind) ? view.kind : 'all',
  }
  const openPerson = (person: Pick<OrgPerson, 'kind' | 'id'>): void => {
    if (person.kind === 'agent') openAgent(person.id)
    else show({ type: 'member', id: person.id })
  }
  const openNode = (target: OrgGraphTarget): void => {
    if (target.type === 'agent') openAgent(target.id)
    else show({ type: target.type, id: target.id })
  }
  const chartReady = data.chart.value !== undefined
  const canManageAgents = data.roster.value?.canManage === true
  const hasNew = model.canEdit || canManageAgents || directory.canInvite
  const chartMissing = data.chart.failure === undefined
    ? <p className={css.muted} role="status">{t('page.loading')}</p>
    : <Notice failure={data.chart.failure} reload={reload} t={t} />
  const staleChart = chartReady && data.chart.failure !== undefined
    ? <Notice failure={data.chart.failure} reload={reload} t={t} /> : null
  const [menu, setMenu] = useState(false)
  const panelId = `${id}-${view.tab}-panel`
  const graph = useMemo(
    () => buildOrgGraph(model, filter, directory.spaceTitle),
    [model, filter.search, filter.teamId, filter.kind, directory.spaceTitle],
  )
  if (directory.spaceId === null && directory.status !== 'loading') {
    return <PageFrame title={t('panel')} width="wide">
      <EmptyState illustration="people" title={t('page.noSpace')} body={t('page.noSpaceBody')}
        primary={<Button variant="accent" onClick={setupSpace}>{t('page.setupSpace')}</Button>} />
    </PageFrame>
  }
  // A signed-in viewer is offered a change of member only when another person can sign in here.
  const memberAction = !signedIn
    ? 'page.signIn' as const
    : directory.signedInName !== null || directory.members.some(member => member.human && !member.self && member.email !== undefined)
      ? 'page.switchMember' as const
      : undefined
  const choose = (action: () => void) => () => { setMenu(false); action() }
  return <PageFrame title={t('panel')} width="wide"
    subtitle={directory.signedInName === null ? undefined : t('page.signedIn', { name: directory.signedInName })}
    actions={<div className={css.headerActions}>
      {memberAction !== undefined && <Button size="sm" variant="ghost" onClick={signIn}>{t(memberAction)}</Button>}
      <Button size="sm" variant="ghost" aria-label={t('page.refresh')} title={t('page.refresh')}
        icon={<IconRefreshOutlineRegular size={16} />} onClick={reload} />
      <Button size="sm" variant="ghost" aria-expanded={view.safety} onClick={() => { setView({ safety: !view.safety }) }}>
        {t('page.safety')}
      </Button>
    </div>}>
    <div className={css.page}>
      <div className={css.controls} role="group" aria-label={t('page.controls')}>
        <SearchField className={css.search} ariaLabel={t('filter.search')} clearLabel={t('filter.clear')}
          value={view.search} onChange={(search) => { setView({ search }) }} />
        <Select ariaLabel={t('filter.team')} placeholder={t('filter.allTeams')} value={filter.teamId === '' ? ALL : filter.teamId}
          options={[{ id: ALL, label: t('filter.allTeams') }, ...teams.map(team => ({ id: team.id, label: team.name }))]}
          onChange={(teamId) => { setView({ teamId: teamId === ALL ? '' : teamId }) }} />
        <Select ariaLabel={t('filter.kind')} placeholder={t('kind.all')} value={filter.kind}
          options={orgKinds.map(kind => ({ id: kind, label: t(`kind.${kind}`), disabled: !kindApplies(view.tab, kind) }))}
          onChange={(kind) => { setView({ kind: kind as OrgKind }) }} />
        <div className={css.spacer} />
        <SegmentedControl id={id} label={t('tabs.label')} value={view.tab}
          options={views.map(value => ({ value, label: t(`tab.${value}`) }))} onChange={(tab) => { setView({ tab }) }} />
        {hasNew && <Menu open={menu} portal autoFocus onClose={() => { setMenu(false) }} anchor={
          <Button variant="accent" size="sm" icon={<IconPlusOutlineRegular size={16} />} aria-haspopup="menu"
            aria-expanded={menu} onClick={() => { setMenu(open => !open) }}>{t('page.new')}</Button>
        }>
          {canManageAgents && <MenuItemButton disabled={!agentsAvailable} onSelect={choose(createAgent)}>{t('page.newAgent')}</MenuItemButton>}
          {model.canEdit && <MenuItemButton disabled={teams.length === 0}
            onSelect={choose(() => { show(filter.teamId === '' ? { type: 'new-role' } : { type: 'new-role', teamId: filter.teamId }) })}>
            {t('page.newRole')}
          </MenuItemButton>}
          {model.canEdit && <MenuItemButton onSelect={choose(() => { show({ type: 'new-team' }) })}>{t('page.newTeam')}</MenuItemButton>}
          {directory.canInvite && <MenuItemButton onSelect={choose(() => { show({ type: 'invite' }) })}>
            {t('page.invite')}
          </MenuItemButton>}
        </Menu>}
      </div>
      {chartReady && !model.canEdit && <p className={css.muted} role="status">{t('page.readOnly')}</p>}
      <div id={panelId} className={css.panel} role="tabpanel" aria-labelledby={`${id}-${view.tab}`}
        aria-busy={data.chart.loading || data.roster.loading}>
        {view.tab === 'chart' && (chartReady ? <>
          {staleChart}
          <OrgChart model={model} graph={graph} onOpen={openNode} t={t} />
        </> : chartMissing)}
        {view.tab === 'graph' && (chartReady ? <>
          {staleChart}
          <OrgForceGraph t={t} labels={view.labels} onLabels={(labels) => { setView({ labels }) }} onOpen={openNode} graph={graph} />
        </> : chartMissing)}
        {view.tab === 'roles' && (chartReady ? <>
          {staleChart}
          <RoleList model={model} filter={filter} show={show} openPerson={openPerson} t={t} />
        </> : chartMissing)}
        {view.tab === 'roster' && <>
          {directory.status !== 'ready' && <p className={css.muted} role="status">
            {t(directory.status === 'loading' ? 'notice.membersLoading' : 'notice.membersUnavailable')}
          </p>}
          {data.roster.failure !== undefined && <Notice failure={data.roster.failure} reload={reload} t={t} />}
          <Roster model={model} filter={filter} openPerson={openPerson} t={t} />
        </>}
      </div>
      {view.safety && <section className={css.safety} aria-label={t('page.safety')}>{renderSlot('org.governance', {})}</section>}
    </div>
  </PageFrame>
}
