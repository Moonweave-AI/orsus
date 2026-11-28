/** The organization page: one header and filter over the graph, role list, and roster. */

import { useEffect, useId, useMemo, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import {
  Button, EmptyState, Input, SegmentedTabs, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceMemberDirectory } from '@moonweaveai/dsh-client-ui-space/client'
import type { HostObservable, InjectFace, PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type { ResidentAgents } from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import type { OrgEntity } from './entity.ts'
import { buildOrgGraph, type OrgGraphTarget } from './graph-model.ts'
import { OrgForceGraph } from './OrgForceGraph.tsx'
import type { OrgTranslate } from './locales.ts'
import { buildOrgModel, kindApplies, orgKinds, type OrgFilter, type OrgPerson, type OrgTab } from './model.ts'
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
export const INITIAL_VIEW: OrgViewState = { tab: 'graph', search: '', teamId: '', kind: 'all', labels: true, safety: false }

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

const tabs = ['graph', 'roles', 'roster'] as const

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
  const chartMissing = data.chart.failure === undefined
    ? <p className={css.muted} role="status">{t('page.loading')}</p>
    : <Notice failure={data.chart.failure} reload={reload} t={t} />
  const staleChart = chartReady && data.chart.failure !== undefined
    ? <Notice failure={data.chart.failure} reload={reload} t={t} /> : null
  const panelId = `${id}-panel`
  if (directory.spaceId === null && directory.status !== 'loading') {
    return <div className={css.page}>
      <header className={css.header}><h1 className={css.title}>{t('panel')}</h1></header>
      <EmptyState illustration="people" title={t('page.noSpace')} body={t('page.noSpaceBody')}
        primary={<Button variant="accent" onClick={setupSpace}>{t('page.setupSpace')}</Button>} />
    </div>
  }
  // A signed-in viewer is offered a change of member only when another person can sign in here.
  const memberAction = !signedIn
    ? 'page.signIn' as const
    : directory.signedInName !== null || directory.members.some(member => member.human && !member.self && member.email !== undefined)
      ? 'page.switchMember' as const
      : undefined
  return <div className={css.page}>
    <header className={css.header}>
      <h1 className={css.title}>{t('panel')}</h1>
      <div className={css.actions}>
        {directory.signedInName !== null && <span className={css.muted}>{t('page.signedIn', { name: directory.signedInName })}</span>}
        {memberAction !== undefined && <Button size="sm" variant="ghost" onClick={signIn}>{t(memberAction)}</Button>}
        <Button size="sm" variant="ghost" aria-label={t('page.refresh')} title={t('page.refresh')}
          icon={<IconRefreshOutlineRegular size={16} />} onClick={reload} />
        <Button size="sm" variant="ghost" aria-expanded={view.safety} onClick={() => { setView({ safety: !view.safety }) }}>
          {t('page.safety')}
        </Button>
        <Button size="sm" variant="outline" disabled={!directory.canInvite} onClick={() => { show({ type: 'invite' }) }}>
          {t('page.invite')}
        </Button>
        <Button size="sm" variant="outline" disabled={!chartReady || teams.length === 0}
          onClick={() => { show(filter.teamId === '' ? { type: 'new-role' } : { type: 'new-role', teamId: filter.teamId }) }}>
          {t('page.newRole')}
        </Button>
        <Button size="sm" variant="outline" disabled={!chartReady} onClick={() => { show({ type: 'new-team' }) }}>
          {t('page.newTeam')}
        </Button>
        <Button size="sm" variant="accent" disabled={!agentsAvailable} icon={<IconPlusOutlineRegular size={16} />}
          onClick={createAgent}>{t('page.newAgent')}</Button>
      </div>
    </header>
    <SegmentedTabs appearance="line" className={css.tabs} label={t('tabs.label')} value={view.tab}
      onChange={(tab) => { setView({ tab }) }}
      items={[
        { value: tabs[0], label: t('tab.graph'), id: `${id}-graph`, panelId },
        { value: tabs[1], label: t('tab.roles'), id: `${id}-roles`, panelId },
        { value: tabs[2], label: t('tab.roster'), id: `${id}-roster`, panelId },
      ]} />
    <div className={css.filters}>
      <Input type="search"
        /* v8 ignore next -- the CSS module always defines `search`; the fallback only narrows its optional type. */
        className={css.search ?? ''} aria-label={t('filter.search')} placeholder={t('filter.search')} value={view.search}
        icon={<IconSearchOutlineRegular size={16} />} onChange={(event) => { setView({ search: event.target.value }) }} />
      <select className={css.select} aria-label={t('filter.team')} value={filter.teamId}
        onChange={(event) => { setView({ teamId: event.target.value }) }}>
        <option value="">{t('filter.allTeams')}</option>
        {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
      </select>
      <div className={css.chips} role="group" aria-label={t('filter.kind')}>
        {orgKinds.map(kind => <button key={kind} type="button" className={css.chip} aria-pressed={filter.kind === kind}
          disabled={!kindApplies(view.tab, kind)} onClick={() => { setView({ kind }) }}>{t(`kind.${kind}`)}</button>)}
      </div>
    </div>
    <div id={panelId} role="tabpanel" aria-labelledby={`${id}-${view.tab}`} aria-busy={data.chart.loading || data.roster.loading}>
      {view.tab === 'graph' && (chartReady ? <>
        {staleChart}
        <OrgForceGraph t={t} labels={view.labels} onLabels={(labels) => { setView({ labels }) }} onOpen={openNode}
          graph={buildOrgGraph(model, filter, directory.spaceTitle)} />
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
}
