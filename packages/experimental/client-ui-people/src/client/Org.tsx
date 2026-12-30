/** Org & agents page: summary figures, team cards, relationship tree, role table, roster, and activity log. */
import type { WorksAloneApi } from './WorksAlone.tsx'
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Bot, Clock, Inbox, MessageSquare, Network, Pencil, Plus, Users } from 'lucide-react'
import {
  Button, CliMark, EmptyState, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconNetworkOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular, IconUsersOutlineRegular,
  IconUserOutlineRegular, SearchField, Skeleton, Spark, StatCard, StatRow, Tabs, TrayCard,
  isComposingKey, kit, popupSelector, useRowWindow, type ChangeChipProps, type FigurePart, type WeekFigure,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import { Activity } from './Activity.tsx'
import { modelName, outcomeErrorText, type OrgApproval, type OrgController, type OrgModel, type Outcome } from './controller.ts'
import { BulkRetireDialog, InviteDialog, NewAgentDialog, PurgeDialog, QuickDialog, RestoreDialog, RetireDialog, RoleDialog, TeamEditDialog, readAgentHarnessId } from './Dialogs.tsx'
import { agentRunSparksByAgent, orgFinishedRunsFigure, type AgentRunSpark } from './figures.ts'
import { GraphView } from './Graph.tsx'
import type { GraphNode } from './graph-layout.ts'
import { MemberAvatar } from './MemberAvatar.tsx'
import { PeopleOutcomeToast, PersonPeek, ROLE_PEEK_PREFIX, TEAM_PEEK_PREFIX, type OpenAgentComputer, type OpenRelatedEntity } from './Peek.tsx'
import { AgentProfile, type AgentProfileTab } from './Profile.tsx'
import type { PeopleT } from './locales.ts'
import { parseOrgRoute } from './route.ts'
import { formatCount } from './count-label.ts'
import { teamDisplayName } from './team-name.ts'
import { TeamDeleteDialog, toPickerItems } from './team-controls.tsx'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { AvatarStack, Badge, Dropdown, ErrorState, I, IconButton, OverlayPanel, PeekFrame, PersonAvatar, PersonPicker, SelectMenu } = kit
const PencilIcon: kit.LabIcon = ({ size = 14 }) => <Pencil size={size} aria-hidden="true" />
const MessageIcon: kit.LabIcon = ({ size = 14 }) => <MessageSquare size={size} aria-hidden="true" />

/** Event source that triggers opening the Invite dialog from another surface (such as SpaceSwitcher). */
export interface InviteTrigger {
  subscribe(listener: () => void): () => void
}

/** External deep-link payload requesting a specific agent profile dialog and tab. */
export interface ProfileOpenRequest {
  readonly agentId: string
  readonly tab?: AgentProfileTab | undefined
}

/** Event source that triggers opening {@link AgentProfile} directly on a requested tab. */
export interface ProfileOpenTrigger {
  subscribe(listener: (request: ProfileOpenRequest) => void): () => void
}

/** Event source that opens a person or agent as a full-page view inside Org & agents. */
export interface MemberPageOpenTrigger {
  subscribe(listener: (personId: string) => void): () => void
}

/** Services the registration injects. */
export interface OrgInjected {
  readonly commands: OrgController
  /** Opens the Space member sign-in dialog; absent without a Space member directory. */
  readonly openMemberSignIn?: (() => void) | undefined
  /** Active BCP 47 locale. */
  readonly locale?: string | undefined
  /** Opens Settings -> Models when no model provider is configured. */
  readonly openModelSettings?: (() => void) | undefined
  /** Navigate to the Messages panel, opening or creating a DM with `personId` when supplied. */
  readonly openMessages?: ((personId?: string) => void) | undefined
  /** Navigate to the Inbox panel. */
  readonly openInbox?: (() => void) | undefined
  /** Open a related workspace entity (`task`, `file`, `doc`, `session`) on its owning service. */
  readonly openEntity?: OpenRelatedEntity | undefined
  /** Subscribes to external requests to open the Invite dialog. */
  readonly inviteTrigger?: InviteTrigger | undefined
  /** Opens a surface of an agent's own computer; absent when the Environment tab is not installed. */
  readonly openComputer?: OpenAgentComputer | undefined
  /** Host services of the profile's "Works on its own" section. */
  readonly worksAlone?: WorksAloneApi | undefined
  /** Subscribes to external requests to open an agent's Profile dialog on a specific tab. */
  readonly profileTrigger?: ProfileOpenTrigger | undefined
  /** Subscribes to external requests (such as `sidePeek.expand`) to open a person's full page. */
  readonly memberPageTrigger?: MemberPageOpenTrigger | undefined
  /** Optional handler to launch Swarm collaboration for a team or agent selection. */
  readonly launchSwarm?: ((detail: {
    readonly mode: 'session' | 'observatory'
    readonly teamId?: string
    readonly agentIds?: readonly string[]
  }) => void) | undefined
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface OrgProps extends OrgInjected {
  readonly t: PeopleT
  readonly useModel: SnapshotSelectorHook<OrgModel>
  /** Whether this Space has a member to switch to or from, from the `switchOffered` source. */
  readonly useSwitchOffered: SnapshotSelectorHook<boolean>
}

type View = 'chart' | 'graph' | 'teams' | 'roles' | 'roster' | 'activity'
interface Filters { readonly team: string; readonly kind: string; readonly q: string }
type Presence =
  | 'listening' | 'reading' | 'writing' | 'working' | 'thinking' | 'waiting'
  | 'blocked' | 'handoff' | 'done' | 'offline' | 'online' | 'idle' | 'none'

const isInactivePerson = (person: PersonEntity): boolean => person.status === 'retired' || person.status === 'removed'

const presenceFromLiveActivity = (activity: kit.Activity): Presence => {
  switch (activity) {
    case 'tool': return 'working'
    case 'approval': return 'waiting'
    case 'paused': return 'none'
    case 'listening':
    case 'reading':
    case 'writing':
    case 'thinking':
    case 'blocked':
    case 'handoff':
    case 'done':
    case 'offline':
    case 'idle':
      return activity
  }
}

const presence = (person: PersonEntity, liveActivity?: kit.Activity): Presence => {
  if (person.status === 'invited' || isInactivePerson(person)) return 'none'
  if (person.kind === 'human') return person.state ?? 'none'
  return presenceFromLiveActivity(liveActivity ?? 'idle')
}

const stateLabel = (t: PeopleT, state: Presence, liveActivity?: kit.Activity): string =>
  (liveActivity === 'paused' ? t('state.paused') : state === 'none' ? '' : t(`state.${state}`))

/** One open Inbox item an agent waits on, with the team and coordinator who answers it. */
interface Escalation {
  readonly id: string
  readonly fromId: string
  readonly fromName: string
  readonly fromKind: 'human' | 'agent'
  readonly fromAvatar?: string | undefined
  readonly to: PersonEntity | undefined
  readonly teamId?: string | undefined
  readonly title: string
  readonly at?: number | undefined
}

const escalationsOf = (
  people: readonly PersonEntity[],
  teams: readonly TeamEntity[],
  roles: readonly RoleEntity[],
  approvals: readonly OrgApproval[],
): Escalation[] => {
  const seen = new Set<string>()
  const out: Escalation[] = []
  for (const from of people) {
    const role = roles.find(item => item.id === from.roleId)
    const team = teams.find(item => item.id === role?.team)
    const to = team?.owner === undefined ? undefined : people.find(item => item.id === team.owner && !isInactivePerson(item))
    for (const item of from.waiting ?? []) {
      seen.add(item.id)
      out.push({
        id: item.id,
        fromId: from.id,
        fromName: from.name,
        fromKind: from.kind,
        fromAvatar: from.avatar,
        to,
        teamId: team?.id,
        title: item.title,
        at: item.at,
      })
    }
  }
  for (const app of approvals) {
    if (seen.has(app.id)) continue
    seen.add(app.id)
    const actor = people.find(item => item.id === app.agent)
    const role = actor === undefined ? undefined : roles.find(item => item.id === actor.roleId)
    const team = teams.find(item => item.id === role?.team)
    const to = team?.owner === undefined ? undefined : people.find(item => item.id === team.owner && !isInactivePerson(item))
    out.push({
      id: app.id,
      fromId: app.agent,
      fromName: actor?.name ?? app.agent,
      fromKind: 'agent',
      fromAvatar: actor?.avatar,
      to,
      teamId: team?.id,
      title: app.title,
    })
  }
  return out
}

const ago = (t: PeopleT, at: number): string => {
  const minutes = Math.max(1, Math.round((Date.now() - at) / 60000))
  return minutes < 60
    ? t('ago.min', { n: minutes })
    : minutes < 1440
      ? t('ago.hour', { n: Math.round(minutes / 60) })
      : t('ago.day', { n: Math.round(minutes / 1440) })
}

const teamColor = (teams: readonly TeamEntity[], id: string): number => Math.max(0, teams.findIndex(team => team.id === id)) % 6

/** Loading placeholder matching the final proportions of the summary row and team cards. */
function OrgSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.chart} aria-busy="true" aria-label={label}>
      <div className={css.statSkeletonRow}>
        {[0, 1, 2].map(index => <Skeleton key={index} height={116} radius={12} width="100%" />)}
      </div>
      <div className={css.cols}>
        {[0, 1, 2, 3].map(column => <Skeleton key={column} height={272} radius={12} width="100%" />)}
      </div>
    </div>
  )
}

interface ListProps {
  readonly t: PeopleT
  readonly locale?: string | undefined
  readonly people: readonly PersonEntity[]
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  readonly runs?: readonly Record<string, unknown>[] | undefined
  readonly modelOptions?: OrgModel['modelOptions']
  readonly filters: Filters
  readonly filtered: boolean
  readonly viewer: boolean
  readonly escalations: readonly Escalation[]
  readonly selectedId: string | undefined
  readonly openInbox?: (() => void) | undefined
  readonly onClearFilters: () => void
  readonly onAssign: (role: string, holder: string) => void
  readonly onOpen: (id: string) => void
  readonly onAddRole: (teamId: string) => void
  readonly onCreateTeam: () => void
  readonly onCreateAgent: () => void
  readonly onEditTeam: (team: TeamEntity) => void
  readonly onDeleteTeam: (team: TeamEntity) => void
  readonly onEditRole: (role: RoleEntity) => void
  readonly onMessage?: ((personId: string) => void) | undefined
  readonly onPauseAgents: (ids: readonly string[]) => void
  readonly onRetireAgent: (agent: PersonEntity) => void
  readonly onRetireAgents: (agents: readonly PersonEntity[]) => void
  readonly onRestoreAgent: (agent: PersonEntity) => void
  readonly onPurgeAgent: (agent: PersonEntity) => void
  readonly mayManageMembers?: boolean | undefined
  readonly onSetMemberRole?: ((id: string, role: 'admin' | 'member' | 'guest') => void) | undefined
  readonly onRemoveMember?: ((person: PersonEntity) => void) | undefined
}

function AssignRoleMenu({
  t, options, onPick,
}: {
  readonly t: PeopleT
  readonly options: readonly { readonly id: string; readonly text: string }[]
  readonly onPick: (id: string) => void
}): ReactNode {
  return (
    <Dropdown
      width={220}
      label={t('assign')}
      trigger={p => (
        <Button
          size="xs"
          variant="secondary"
          icon={<IconUserOutlineRegular size={14} />}
          ref={p.ref}
          onClick={p.onClick}
          aria-haspopup={p['aria-haspopup']}
          aria-expanded={p['aria-expanded']}
        >
          {t('assign')}
        </Button>
      )}
    >
      {close => (<>
        <div className={css.menuLabel}>{t('choose')}</div>
        {options.length > 0 ? options.map(option => (
          <button key={option.id} type="button" className={css.menuItem} role="menuitem" onClick={() => { onPick(option.id); close() }}>
            <span className={css.grow}>{option.text}</span>
          </button>
        )) : <div className={`${css.caption} ${css.menuEmpty}`}>{t('assign.none')}</div>}
      </>)}
    </Dropdown>
  )
}

function FillRolePicker({
  t, candidates, onPick,
}: {
  readonly t: PeopleT
  readonly candidates: readonly PersonEntity[]
  readonly onPick: (id: string) => void
}): ReactNode {
  return (
    <PersonPicker
      people={toPickerItems(candidates)}
      value={null}
      ariaLabel={t('fill.role')}
      emptyLabel={t('assign.none')}
      agentBadgeLabel={t('agent')}
      onChange={(picked) => { if (picked !== null) onPick(picked) }}
      trigger={({ ref, onClick, open }) => (
        <Button
          size="xs"
          variant="secondary"
          icon={<IconUserOutlineRegular size={14} />}
          ref={ref}
          onClick={onClick}
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          {t('fill.role')}
        </Button>
      )}
    />
  )
}

const matches = (query: string, ...texts: readonly string[]): boolean =>
  query === '' || texts.some(text => text.toLowerCase().includes(query))

function findDefaultTeam(teams: readonly TeamEntity[]): TeamEntity | undefined {
  return teams.find(team => team.isDefault === true)
}

function NoMatch({ t, text, onClear }: { readonly t: PeopleT; readonly text: string; readonly onClear: () => void }): ReactNode {
  return (
    <EmptyState
      illustration="search-none"
      title={text}
      body={t('nomatch.desc')}
      action={<Button variant="secondary" size="md" onClick={onClear}>{t('clear.filters')}</Button>}
    />
  )
}

function TableCard({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <div className={css.surfaceCard}>
      <div className={css.tblWrap}>
        <table className={css.tbl}>{children}</table>
      </div>
    </div>
  )
}

function humanSpaceRole(person: PersonEntity): 'owner' | 'admin' | 'member' | 'guest' | undefined {
  if (person.spaceRole === 'owner' || person.spaceRole === 'admin' || person.spaceRole === 'member' || person.spaceRole === 'guest') {
    return person.spaceRole
  }
  return undefined
}

function humanRoleBadgeText(t: PeopleT, person: PersonEntity): string | undefined {
  const role = humanSpaceRole(person)
  if (role === undefined) return person.self === true ? t('member.you') : undefined
  return person.self === true ? t(`member.roleYou.${role}`) : t(`member.role.${role}`)
}

function humanIdentityLine(person: PersonEntity): string | undefined {
  const parts: string[] = []
  if (person.handle !== undefined && person.handle.trim() !== '') {
    const clean = person.handle.trim()
    parts.push(clean.startsWith('@') ? clean : `@${clean}`)
  }
  if (person.email !== undefined && person.email.trim() !== '') {
    parts.push(person.email.trim())
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}

function ProviderBadges({ t, providers }: { readonly t: PeopleT; readonly providers?: PersonEntity['providers'] }): ReactNode {
  if (providers === undefined || providers.length === 0) return null
  return (
    <span className={css.identityPills}>
      {providers.map(provider => (
        <Badge key={provider}>{t(`provider.${provider}`)}</Badge>
      ))}
    </span>
  )
}

function PresenceAvatar({
  person, state, size, live,
}: {
  readonly person: PersonEntity
  readonly state: Presence
  readonly size: 20 | 28
  readonly live?: boolean
}): ReactNode {
  const activeAgent = person.kind === 'agent' && (live === true || (state !== 'idle' && state !== 'none'))
  return (
    <MemberAvatar
      id={person.id}
      kind={person.kind}
      name={person.name}
      avatar={person.avatar}
      online={person.kind === 'human' && state === 'online'}
      presence={person.kind === 'agent' && !isInactivePerson(person)}
      {...(activeAgent ? { live: true } : live === false ? { live: false } : {})}
      holdsAtRest
      size={size}
    />
  )
}

function AgentSparkBadge({
  t, locale, name, spark, now,
}: {
  readonly t: PeopleT
  readonly locale?: string | undefined
  readonly name: string
  readonly spark: AgentRunSpark | undefined
  readonly now: number
}): ReactNode {
  if (spark === undefined) return null
  const amount = new Intl.NumberFormat(locale)
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
  const dayName = (day: number): string => now - day < 86_400_000 ? t('stat.today') : date.format(day)
  return (
    <span className={css.agentMetrics}>
      {spark.days.length >= 2 && (
        <Spark
          height={20}
          className={css.agentSpark}
          label={t('stat.agentRuns14d', { name, count: spark.total })}
          points={spark.days.map(day => ({
            value: day.value,
            text: `${dayName(day.day)}: ${amount.format(day.value)} ${t(day.value === 1 ? 'stat.runs.one' : 'stat.runs')}`,
          }))}
        />
      )}
      <span className={css.agentRunCount}>{amount.format(spark.total)}</span>
    </span>
  )
}

function FreeCard({
  t, locale, item, teams, vacant, spark, now, onOpen, onAssign, onMessage,
}: Pick<ListProps, 't' | 'locale' | 'teams' | 'onOpen' | 'onAssign' | 'onMessage'> & {
  readonly item: PersonEntity
  readonly vacant: readonly RoleEntity[]
  readonly spark: AgentRunSpark | undefined
  readonly now: number
}): ReactNode {
  const live = kit.useAgentActivity(item.kind === 'agent' ? item.id : '')
  const liveActivity = item.kind === 'agent' ? live.activity : undefined
  const state = presence(item, liveActivity)
  const word = item.kind === 'agent' ? stateLabel(t, state, liveActivity) : ''
  const harnessId = item.kind === 'agent' ? readAgentHarnessId(item) : 'orsus'
  const roleBadge = item.kind === 'human' ? humanRoleBadgeText(t, item) : undefined
  const identityLine = item.kind === 'human' ? humanIdentityLine(item) : undefined
  const subtitle = item.status === 'invited'
    ? t('invited.pending')
    : item.kind === 'agent'
      ? t('agent')
      : (identityLine ?? roleBadge ?? t('member'))
  return (
    <div className={css.ocard} data-un>
      <button type="button" className={css.ocardMain} data-nav="1" aria-label={item.name} onClick={() => { onOpen(item.id) }}>
        <PresenceAvatar person={item} state={state} size={28} live={item.kind === 'agent'} />
        <span className={`${css.col} ${css.grow}`}>
          <span className={css.line}>
            <span className={`${css.name} ${css.trunc}`}>{item.name}</span>
            {roleBadge !== undefined && <Badge>{roleBadge}</Badge>}
          </span>
          <span className={`${css.caption} ${css.trunc}`}>{subtitle}</span>
          {item.kind === 'human' && <ProviderBadges t={t} providers={item.providers} />}
          {word !== '' && (
            <span className={css.stateWord} data-state={state}>
              {(state === 'waiting' || state === 'blocked') && <span className={css.waitDot} aria-hidden="true" />}
              {word}
            </span>
          )}
        </span>
        {item.kind === 'agent' && (
          <span className={css.ocardMeta}>
            {harnessId !== 'orsus' && <CliMark id={harnessId} size={14} />}
            <AgentSparkBadge t={t} locale={locale} name={item.name} spark={spark} now={now} />
          </span>
        )}
      </button>
      {(vacant.length > 0 || (item.kind === 'agent' && onMessage !== undefined)) && (
        <span className={css.ocardInlineAct}>
          {item.kind === 'agent' && onMessage !== undefined && (
            <IconButton icon={MessageIcon} size="xs" label={t('peek.message')} onClick={() => { onMessage(item.id) }} />
          )}
          {vacant.length > 0 && (
            <AssignRoleMenu
              t={t}
              options={vacant.map(role => ({
                id: role.id,
                text: `${role.name} · ${teamDisplayName(teams.find(team => team.id === role.team), t) ?? ''}`,
              }))}
              onPick={(roleId) => { onAssign(roleId, item.id) }}
            />
          )}
        </span>
      )}
    </div>
  )
}

function HeldRoleCard({
  t, locale, role, holder, isLead, waitingCount, spark, now, onOpen, onMessage,
}: {
  readonly t: PeopleT
  readonly locale?: string | undefined
  readonly role: RoleEntity
  readonly holder: PersonEntity
  readonly isLead?: boolean | undefined
  readonly waitingCount?: number | undefined
  readonly spark: AgentRunSpark | undefined
  readonly now: number
  readonly onOpen: (id: string) => void
  readonly onMessage?: ((personId: string) => void) | undefined
}): ReactNode {
  const live = kit.useAgentActivity(holder.kind === 'agent' ? holder.id : '')
  const liveActivity = holder.kind === 'agent' ? live.activity : undefined
  const holderState = presence(holder, liveActivity)
  const word = holder.kind === 'agent' ? stateLabel(t, holderState, liveActivity) : ''
  const harnessId = holder.kind === 'agent' ? readAgentHarnessId(holder) : 'orsus'
  const roleBadge = holder.kind === 'human' ? humanRoleBadgeText(t, holder) : undefined
  const roleSubtitle = isLead === true ? `${t('team.lead')} · ${role.name}` : role.name
  return (
    <div className={css.ocard}>
      <button
        type="button"
        className={css.ocardMain}
        data-nav="1"
        aria-label={`${holder.name}, ${role.name}`}
        onClick={() => { onOpen(holder.id) }}
      >
        <PresenceAvatar person={holder} state={holderState} size={28} />
        <span className={`${css.col} ${css.grow}`}>
          <span className={css.line}>
            <span className={`${css.name} ${css.trunc}`}>{holder.name}</span>
            {roleBadge !== undefined && <Badge>{roleBadge}</Badge>}
          </span>
          <span className={`${css.caption} ${css.trunc}`}>{roleSubtitle}</span>
          {holder.kind === 'human' && <ProviderBadges t={t} providers={holder.providers} />}
          {word !== '' && (
            <span className={css.stateWord} data-state={holderState}>
              {(holderState === 'waiting' || holderState === 'blocked') && <span className={css.waitDot} aria-hidden="true" />}
              {word}
            </span>
          )}
        </span>
        {waitingCount !== undefined && waitingCount > 0 && (
          <Badge dot="warning">{t('owner.waiting', { n: waitingCount })}</Badge>
        )}
        {holder.kind === 'agent' && (
          <span className={css.ocardMeta}>
            {harnessId !== 'orsus' && <CliMark id={harnessId} size={14} />}
            <AgentSparkBadge t={t} locale={locale} name={holder.name} spark={spark} now={now} />
          </span>
        )}
      </button>
      {holder.kind === 'agent' && !isInactivePerson(holder) && onMessage !== undefined && (
        <span className={css.ocardHoverAct}>
          <IconButton icon={MessageIcon} size="xs" label={t('peek.message')} onClick={() => { onMessage(holder.id) }} />
        </span>
      )}
    </div>
  )
}

function OrgStatRow({
  t, locale, teamsCount, agentsCount, peopleCount, vacantCount, finishedFigure, escalations, now, waitingOpen, onToggleWaiting,
}: {
  readonly t: PeopleT
  readonly locale?: string | undefined
  readonly teamsCount: number
  readonly agentsCount: number
  readonly peopleCount: number
  readonly vacantCount: number
  readonly finishedFigure: WeekFigure | undefined
  readonly escalations: readonly Escalation[]
  readonly now: number
  readonly waitingOpen: boolean
  readonly onToggleWaiting: () => void
}): ReactNode {
  const amount = new Intl.NumberFormat(locale)
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
  const dayLabel = (day: number): string => now - day < 86_400_000 ? t('stat.today') : date.format(day)

  const rosterParts: FigurePart[] = []
  if (agentsCount > 0 || peopleCount === 0) {
    rosterParts.push({ value: amount.format(agentsCount), unit: t(agentsCount === 1 ? 'stat.agentsUnit.one' : 'stat.agentsUnit') })
  }
  if (peopleCount > 0) {
    rosterParts.push({ value: amount.format(peopleCount), unit: t(peopleCount === 1 ? 'stat.peopleUnit.one' : 'stat.peopleUnit') })
  }
  const teamsText = formatCount(t, 'count.teams', teamsCount)
  const rosterNote = teamsCount === 0
    ? undefined
    : vacantCount > 0
      ? t('stat.openRolesNote', { teams: teamsText, open: vacantCount })
      : teamsText

  const runsChange = ((): ChangeChipProps | undefined => {
    if (finishedFigure?.change === undefined) return undefined
    const diff = finishedFigure.change
    const trend = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat'
    const abs = Math.abs(diff)
    const text = `${amount.format(abs)} ${t(abs === 1 ? 'stat.runs.one' : 'stat.runs')}`
    return {
      trend,
      text: trend === 'flat' ? t('stat.same') : text,
      sentiment: 'neutral',
      label: trend === 'flat' ? t('stat.same') : t(trend === 'up' ? 'stat.more' : 'stat.less', { amount: text }),
    }
  })()

  const waitingNote = escalations.length === 1 && escalations[0] !== undefined
    ? `${escalations[0].fromName}: ${escalations[0].title}`
    : [...new Set(escalations.map(item => item.fromName))].join(t('list.sep'))

  return (
    <StatRow label={t('stat.group')}>
      <StatCard
        icon={<Users size={16} aria-hidden="true" />}
        label={t('stat.peopleAgents')}
        parts={rosterParts}
        note={rosterNote}
      />
      {finishedFigure !== undefined && (() => {
        const first = finishedFigure.days[0]
        const last = finishedFigure.days.at(-1)
        return (
          <StatCard
            icon={<Bot size={16} aria-hidden="true" />}
            label={t('stat.finished')}
            picture="beside"
            parts={[{
              value: amount.format(finishedFigure.value),
              unit: t(finishedFigure.value === 1 ? 'stat.runs.one' : 'stat.runs'),
            }]}
            change={runsChange}
            note={runsChange === undefined ? t('stat.last7d') : t('stat.vsBefore')}
          >
            {finishedFigure.days.length >= 2 && first !== undefined && last !== undefined
              ? (
                <Spark
                  label={t('stat.sparkLabel', { label: t('stat.finished') })}
                  from={dayLabel(first.day)}
                  to={dayLabel(last.day)}
                  points={finishedFigure.days.map(day => ({
                    value: day.value,
                    text: `${dayLabel(day.day)}: ${amount.format(day.value)} ${t(day.value === 1 ? 'stat.runs.one' : 'stat.runs')}`,
                  }))}
                />
              )
              : undefined}
          </StatCard>
        )
      })()}
      {escalations.length > 0 && (
        <StatCard
          icon={<Clock size={16} aria-hidden="true" />}
          label={t('stat.waiting')}
          parts={[{
            value: amount.format(escalations.length),
            unit: t(escalations.length === 1 ? 'stat.requests.one' : 'stat.requests'),
          }]}
          note={waitingNote}
          openLabel={t('esc.title', { n: escalations.length })}
          onOpen={onToggleWaiting}
          className={waitingOpen ? css.statCardActive : undefined}
        />
      )}
    </StatRow>
  )
}

/** Height taken for a card that was not drawn yet. */
const CARD_HEIGHT = 56

/** The cards of one group of a team; a long group draws only those near the window. */
function CardRows<T extends { readonly id: string }>({ items, children }: {
  readonly items: readonly T[]
  readonly children: (item: T) => ReactNode
}): ReactNode {
  const rows = useRowWindow({ keys: items.map(item => item.id), estimate: CARD_HEIGHT, threshold: 24 })
  if (!rows.windowed) return items.map(children)
  return (
    <div ref={rows.ref} className={css.cardGroup} role="list">
      {rows.segments.map(segment => segment.index === undefined
        ? <div key={segment.key} aria-hidden="true" style={{ height: segment.space, flex: 'none' }} />
        : <div key={segment.key} role="listitem" {...rows.row(segment.index)}>{children(items[segment.index] as T)}</div>)}
    </div>
  )
}

function Chart({
  t, locale, people, teams, roles, runs, filters, viewer, escalations, openInbox, onAssign, onOpen, onAddRole, onMessage,
}: ListProps): ReactNode {
  const [now] = useState(() => Date.now())
  const [waitingOpen, setWaitingOpen] = useState(false)
  const finishedFigure = useMemo(() => orgFinishedRunsFigure(runs, now), [runs, now])
  const agentSparks = useMemo(() => agentRunSparksByAgent(runs, now), [runs, now])

  const query = filters.q.trim().toLowerCase()
  const person = (id?: string): PersonEntity | undefined => people.find(item => item.id === id)
  const active = people.filter(item => !isInactivePerson(item))
  const defaultTeam = findDefaultTeam(teams)
  const shown = teams.filter(team => filters.team === 'all' || team.id === filters.team)
  const vacant = roles.filter(role => role.holder === undefined)
  const freePeople = active.filter(
    item => item.roleId === undefined
      && item.title === undefined
      && (filters.kind === 'all' || item.kind === filters.kind)
      && matches(query, item.name),
  )

  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    const current = document.activeElement as HTMLElement | null
    if (current?.dataset.nav === undefined) return
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-nav]')]
    const box = current.getBoundingClientRect()
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    const [dirX, dirY]: readonly [number, number] = event.key === 'ArrowLeft'
      ? [-1, 0]
      : event.key === 'ArrowRight'
        ? [1, 0]
        : event.key === 'ArrowUp'
          ? [0, -1]
          : [0, 1]
    let best: HTMLElement | undefined
    let score = Infinity
    for (const el of all) {
      if (el === current) continue
      const r = el.getBoundingClientRect()
      const dx = r.left + r.width / 2 - cx
      const dy = r.top + r.height / 2 - cy
      const along = dx * dirX + dy * dirY
      if (along <= 4) continue
      const next = along + (Math.abs(dx * dirY) + Math.abs(dy * dirX)) * 2.4
      if (next < score) { score = next; best = el }
    }
    if (best !== undefined) { event.preventDefault(); best.focus() }
  }

  const freeCard = (item: PersonEntity): ReactNode => (
    <FreeCard
      key={item.id}
      t={t}
      locale={locale}
      item={item}
      teams={teams}
      vacant={vacant}
      spark={item.kind === 'agent' ? agentSparks.get(item.id) : undefined}
      now={now}
      onOpen={onOpen}
      onAssign={onAssign}
      onMessage={onMessage}
    />
  )

  return (
    <div className={css.chart} onKeyDown={onKey}>
      <OrgStatRow
        t={t}
        locale={locale}
        teamsCount={teams.length}
        agentsCount={active.filter(item => item.kind === 'agent').length}
        peopleCount={active.filter(item => item.kind === 'human').length}
        vacantCount={vacant.length}
        finishedFigure={finishedFigure}
        escalations={escalations}
        now={now}
        waitingOpen={waitingOpen}
        onToggleWaiting={() => { setWaitingOpen(open => !open) }}
      />

      {waitingOpen && escalations.length > 0 && (
        <TrayCard
          icon={<Inbox size={16} aria-hidden="true" />}
          title={t('stat.waiting')}
          actions={openInbox === undefined ? undefined : (
            <Button size="xs" variant="secondary" onClick={openInbox}>{t('activity.decideInInbox')}</Button>
          )}
        >
          <div className={css.trayList}>
            {escalations.map(item => (
              <button key={item.id} type="button" className={css.escRow} data-nav="1" onClick={() => { onOpen(item.fromId) }}>
                <PersonAvatar
                  id={item.fromId}
                  kind={item.fromKind}
                  name={item.fromName}
                  avatar={item.fromAvatar}
                  live={item.fromKind === 'agent'}
                  holdsAtRest
                  size={20}
                />
                <span className={`${css.sub} ${css.grow} ${css.trunc}`}>
                  {item.to === undefined
                    ? t('esc.row.solo', { from: item.fromName, title: item.title })
                    : t('esc.row', { from: item.fromName, to: item.to.name, title: item.title })}
                </span>
                {item.at !== undefined && <span className={css.caption}>{ago(t, item.at)}</span>}
                <I icon={IconChevronRightOutlineRegular} size={12} />
              </button>
            ))}
          </div>
        </TrayCard>
      )}

      <div className={css.cols}>
        {shown.map((team) => {
          const rawOwner = person(team.owner)
          const owner = rawOwner !== undefined && !isInactivePerson(rawOwner) ? rawOwner : undefined
          const displayName = teamDisplayName(team, t)
          const rows = roles.filter(role => role.team === team.id).filter((role) => {
            const holder = person(role.holder)
            if (filters.kind !== 'all' && holder !== undefined && holder.kind !== filters.kind) return false
            return matches(query, role.name, holder?.name ?? '', displayName)
          })
          const heldRows = rows.filter(role => person(role.holder) !== undefined)
          const vacantRows = rows.filter(role => person(role.holder) === undefined)
          const foldedFree = defaultTeam !== undefined && team.id === defaultTeam.id ? freePeople : []
          const totalCount = rows.length + foldedFree.length
          const ownerHoldsRoleHere = owner !== undefined && heldRows.some(role => role.holder === owner.id)
          const teamWaitingCount = owner === undefined
            ? 0
            : escalations.filter(item => item.teamId === team.id && item.to?.id === owner.id).length
          const showLeadRow = owner !== undefined
            && !ownerHoldsRoleHere
            && (filters.kind === 'all' || owner.kind === filters.kind)
            && matches(query, owner.name, displayName)

          return (
            <section key={team.id} className={css.teamCard} aria-label={displayName}>
              <header className={css.colHead}>
                <span className={css.tdot} data-cat={teamColor(teams, team.id)} />
                <button
                  type="button"
                  className={`${css.linkBtn} ${css.grow} ${css.trunc}`}
                  onClick={() => { onOpen(`${TEAM_PEEK_PREFIX}${team.id}`) }}
                >
                  <h2 className={`${css.cardHeading} ${css.trunc}`}>{displayName}</h2>
                </button>
                {team.isDefault === true && team.nameKey === undefined && <Badge>{t('team.default.badge')}</Badge>}
                <span className={css.caption}>{totalCount}</span>
              </header>

              {showLeadRow && (
                <div className={css.cardGroup}>
                  <button
                    type="button"
                    className={css.ocardMain}
                    data-nav="1"
                    aria-label={`${owner.name}, ${t('team.lead')}`}
                    onClick={() => { onOpen(owner.id) }}
                  >
                    <PresenceAvatar person={owner} state={presence(owner)} size={28} />
                    <span className={`${css.col} ${css.grow}`}>
                      <span className={`${css.name} ${css.trunc}`}>{owner.name}</span>
                      <span className={`${css.caption} ${css.trunc}`}>{t('team.lead')}</span>
                    </span>
                    {teamWaitingCount > 0 && <Badge dot="warning">{t('owner.waiting', { n: teamWaitingCount })}</Badge>}
                  </button>
                </div>
              )}

              {(heldRows.length > 0 || foldedFree.length > 0) && (
                <div className={css.cardGroup}>
                  <CardRows items={[
                    ...heldRows.map(role => ({ id: role.id, role, free: undefined })),
                    ...foldedFree.map(free => ({ id: free.id, role: undefined, free })),
                  ]}>
                    {(entry) => {
                      if (entry.free !== undefined) return freeCard(entry.free)
                      const role = entry.role
                      const holder = person(role.holder)
                      if (holder === undefined) return null
                      const isLead = owner !== undefined && holder.id === owner.id
                      return (
                        <HeldRoleCard
                          key={role.id}
                          t={t}
                          locale={locale}
                          role={role}
                          holder={holder}
                          isLead={isLead}
                          waitingCount={isLead ? teamWaitingCount : undefined}
                          spark={holder.kind === 'agent' ? agentSparks.get(holder.id) : undefined}
                          now={now}
                          onOpen={onOpen}
                          onMessage={onMessage}
                        />
                      )
                    }}
                  </CardRows>
                </div>
              )}

              {vacantRows.length > 0 && (
                <div className={css.cardGroup}>
                  {(heldRows.length > 0 || foldedFree.length > 0 || showLeadRow) && (
                    <div className={css.groupLabel}>{t('open.roles')}</div>
                  )}
                  <CardRows items={vacantRows}>{role => (
                    <div key={role.id} className={css.ocard} data-vacant>
                      <button
                        type="button"
                        className={css.ocardMain}
                        data-nav="1"
                        aria-label={`${role.name} · ${t('vacant')}`}
                        onClick={() => { onOpen(`${ROLE_PEEK_PREFIX}${role.id}`) }}
                      >
                        <span className={css.vacAv}><I icon={IconUserOutlineRegular} size={14} /></span>
                        <span className={`${css.col} ${css.grow}`}>
                          <span className={`${css.name} ${css.trunc}`}>{role.name}</span>
                          <span className={`${css.caption} ${css.trunc}`}>{t('vacant')}</span>
                        </span>
                      </button>
                      {!viewer && (
                        <span className={css.ocardInlineAct}>
                          <FillRolePicker t={t} candidates={freePeople} onPick={(id) => { onAssign(role.id, id) }} />
                        </span>
                      )}
                    </div>
                  )}</CardRows>
                </div>
              )}

              {totalCount === 0 && (
                <div className={`${css.caption} ${css.colNote}`}>
                  {t(roles.some(role => role.team === team.id) ? 'roles.none' : 'roles.empty')}
                </div>
              )}

              {!viewer && (
                <div className={css.cardFoot}>
                  <Button size="xs" variant="ghost" onClick={() => { onAddRole(team.id) }}>
                    <Plus size={14} aria-hidden="true" />{t('add.role')}
                  </Button>
                </div>
              )}
            </section>
          )
        })}

        {filters.team === 'all' && defaultTeam === undefined && (teams.length === 0 || freePeople.length > 0) && (() => {
          const fallbackAsDefault = teams.length === 0
          const fallbackHeading = fallbackAsDefault ? t('team.default') : t('unassigned')
          const fallbackHint = fallbackAsDefault ? t('team.default.hint') : t('unassigned.hint')
          return (
            <section className={css.teamCard} data-un aria-label={fallbackHeading}>
              <header className={css.colHead}>
                <span className={css.tdot} data-un />
                <h2 className={`${css.cardHeading} ${css.dim} ${css.grow}`}>{fallbackHeading}</h2>
                <span className={css.caption}>{freePeople.length}</span>
              </header>
              <div className={css.caption}>{fallbackHint}</div>
              <div className={css.cardGroup}>
                <CardRows items={freePeople}>{freeCard}</CardRows>
              </div>
              {freePeople.length === 0 && <div className={`${css.caption} ${css.colNote}`}>{t('unassigned.empty')}</div>}
              {fallbackAsDefault && !viewer && (
                <div className={css.cardFoot}>
                  <Button size="xs" variant="ghost" onClick={() => { onAddRole('') }}>
                    <Plus size={14} aria-hidden="true" />{t('add.role')}
                  </Button>
                </div>
              )}
            </section>
          )
        })()}
      </div>
    </div>
  )
}

function TeamsView({
  t, people, teams, roles, filters, viewer, selectedId, onClearFilters, onOpen, onAddRole, onCreateTeam, onEditTeam, onDeleteTeam,
}: ListProps): ReactNode {
  const query = filters.q.trim().toLowerCase()
  const rows = teams
    .filter(team => filters.team === 'all' || team.id === filters.team)
    .map((team) => {
      const owner = people.find(item => item.id === team.owner)
      const parent = team.parent === undefined ? undefined : teams.find(item => item.id === team.parent)
      const teamRoles = roles.filter(role => role.team === team.id)
      const vacantCount = teamRoles.filter(role => role.holder === undefined).length
      const memberIds = new Set<string>()
      if (owner !== undefined) memberIds.add(owner.id)
      for (const role of teamRoles) {
        if (role.holder !== undefined) memberIds.add(role.holder)
      }
      const members = [...memberIds]
        .map(id => people.find(item => item.id === id))
        .filter((item): item is PersonEntity => item !== undefined && !isInactivePerson(item))
      return { team, owner, parent, teamRoles, vacantCount, members }
    })
    .filter(({ owner, members }) => filters.kind === 'all'
      || owner?.kind === filters.kind
      || members.some(member => member.kind === filters.kind))
    .filter(({ team, owner, parent, teamRoles }) => matches(
      query,
      teamDisplayName(team, t),
      team.purpose,
      owner?.name ?? '',
      teamDisplayName(parent, t) ?? '',
      ...teamRoles.map(role => role.name),
    ))

  if (teams.length === 0) {
    return (
      <EmptyState
        illustration="people"
        title={t('teams.empty')}
        body={t('teams.empty.desc')}
        action={viewer
          ? undefined
          : <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} onClick={onCreateTeam}>{t('quick.team.create')}</Button>}
      />
    )
  }

  if (rows.length === 0) {
    return <NoMatch t={t} text={t('teams.none')} onClear={onClearFilters} />
  }

  return (
    <TableCard>
      <thead>
        <tr>
          <th>{t('team')}</th>
          <th>{t('coordinator')}</th>
          <th>{t('view.roles')}</th>
          <th>{t('teams.members')}</th>
          <th className={css.actCol} />
        </tr>
      </thead>
      <tbody>
        {rows.map(({ team, owner, parent, teamRoles, vacantCount, members }) => {
          const target = `${TEAM_PEEK_PREFIX}${team.id}`
          return (
            <tr key={team.id} className={css.trow} data-sel={selectedId === target || undefined} onClick={() => { onOpen(target) }}>
              <td>
                <div className={css.line}>
                  <span className={css.tdot} data-cat={teamColor(teams, team.id)} />
                  <button type="button" className={css.linkBtn} onClick={(e) => { e.stopPropagation(); onOpen(target) }}>
                    <span className={css.name}>{teamDisplayName(team, t)}</span>
                  </button>
                  {team.isDefault === true && team.nameKey === undefined && <Badge>{t('team.default.badge')}</Badge>}
                  {parent !== undefined && <span className={css.caption}>· {teamDisplayName(parent, t)}</span>}
                </div>
              </td>
              <td>
                {owner === undefined
                  ? <span className={css.dim}>—</span>
                  : (
                    <span className={css.line}>
                      <PersonAvatar id={owner.id} kind={owner.kind} name={owner.name} avatar={owner.avatar} size={20} />
                      <span className={css.name}>{owner.name}</span>
                    </span>
                  )}
              </td>
              <td>
                <span className={css.line}>
                  <span>{formatCount(t, 'count.roles', teamRoles.length)}</span>
                  {vacantCount > 0 && <Badge>{t('teams.vacantCount', { count: vacantCount })}</Badge>}
                </span>
              </td>
              <td>
                {members.length === 0
                  ? <span className={css.dim}>—</span>
                  : (
                    <span className={css.line}>
                      <AvatarStack
                        people={members.map(member => ({
                          id: member.id,
                          name: member.name,
                          kind: member.kind,
                          ...(member.avatar === undefined ? {} : { avatar: member.avatar }),
                        }))}
                        size={20}
                        max={4}
                      />
                      <span className={css.caption}>{members.length}</span>
                    </span>
                  )}
              </td>
              <td className={css.actCell} onClick={(e) => { e.stopPropagation() }}>
                {!viewer && (
                  <span className={css.rowAct}>
                    <IconButton icon={IconPlusOutlineRegular} size="xs" label={t('add.role')} onClick={() => { onAddRole(team.id) }} />
                    <IconButton icon={PencilIcon} size="xs" label={t('teams.edit')} onClick={() => { onEditTeam(team) }} />
                    <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('teams.delete')} onClick={() => { onDeleteTeam(team) }} />
                  </span>
                )}
              </td>
            </tr>
          )
        })}
      </tbody>
    </TableCard>
  )
}

function RoleRow({
  t, role, holder, team, owner, teams, people, modelOptions, viewer, selectedId, onAssign, onOpen, onEditRole, onMessage,
}: {
  readonly t: PeopleT
  readonly role: RoleEntity
  readonly holder: PersonEntity | undefined
  readonly team: TeamEntity | undefined
  readonly owner: PersonEntity | undefined
  readonly teams: readonly TeamEntity[]
  readonly people: readonly PersonEntity[]
  readonly modelOptions?: OrgModel['modelOptions']
  readonly viewer: boolean
  readonly selectedId: string | undefined
  readonly onAssign: (role: string, holder: string) => void
  readonly onOpen: (id: string) => void
  readonly onEditRole: (role: RoleEntity) => void
  readonly onMessage?: ((personId: string) => void) | undefined
}): ReactNode {
  const live = kit.useAgentActivity(holder?.kind === 'agent' ? holder.id : '')
  const liveActivity = holder?.kind === 'agent' ? live.activity : undefined
  const rowTarget = holder === undefined ? `${ROLE_PEEK_PREFIX}${role.id}` : holder.id
  const holderState = holder === undefined ? 'none' : presence(holder, liveActivity)
  const holderDot = holder === undefined
    ? 'neutral'
    : holder.kind === 'human'
      ? (holder.status === 'active' ? 'success' : 'neutral')
      : holderState === 'waiting' || holderState === 'blocked'
        ? 'warning'
        : 'neutral'
  const holderBadgeText = holder === undefined
    ? t('vacant')
    : stateLabel(t, holderState, liveActivity)
      || t(
        holder.status === 'removed'
          ? 'state.removed'
          : holder.status === 'invited'
            ? 'state.none'
            : holder.status === 'retired'
              ? 'retired'
              : 'state.active',
      )
  const candidates = people.filter(item => !isInactivePerson(item) && item.roleId === undefined && item.title === undefined)
  const holderHarnessId = holder?.kind === 'agent' ? readAgentHarnessId(holder) : 'orsus'
  return (
    <tr className={css.trow} data-sel={selectedId === rowTarget || undefined} onClick={() => { onOpen(rowTarget) }}>
      <td>
        <button type="button" className={css.linkBtn} onClick={(e) => { e.stopPropagation(); onOpen(rowTarget) }}>
          <span className={css.name}>{role.name}</span>
        </button>
      </td>
      <td>
        <span className={css.line}>
          <span className={css.tdot} data-cat={teamColor(teams, role.team)} />
          {teamDisplayName(team, t)}
        </span>
      </td>
      <td>
        {holder === undefined
          ? <span className={css.dim}>—</span>
          : (
            <span className={css.line}>
              <PresenceAvatar person={holder} state={holderState} size={20} />
              <span className={css.name}>{holder.name}</span>
              {holderHarnessId !== 'orsus' && <CliMark id={holderHarnessId} size={14} />}
              {holder.kind === 'agent' && holder.model !== undefined && <Badge>{modelName(modelOptions, holder.model)}</Badge>}
            </span>
          )}
      </td>
      <td>{holder === undefined ? <Badge>{t('vacant')}</Badge> : <Badge dot={holderDot}>{holderBadgeText}</Badge>}</td>
      <td>
        {owner === undefined
          ? null
          : (
            <span className={css.line}>
              <PersonAvatar id={owner.id} kind={owner.kind} name={owner.name} avatar={owner.avatar} size={20} />
              {owner.name}
            </span>
          )}
      </td>
      <td className={css.actCell} onClick={(e) => { e.stopPropagation() }}>
        <span className={holder === undefined ? css.rowActVisible : css.rowAct}>
          {holder === undefined && !viewer && (
            <FillRolePicker t={t} candidates={candidates} onPick={(id) => { onAssign(role.id, id) }} />
          )}
          {holder !== undefined && holder.kind === 'agent' && !isInactivePerson(holder) && onMessage !== undefined && (
            <IconButton icon={MessageIcon} size="xs" label={t('peek.message')} onClick={() => { onMessage(holder.id) }} />
          )}
          {!viewer && <IconButton icon={PencilIcon} size="xs" label={t('role.edit')} onClick={() => { onEditRole(role) }} />}
        </span>
      </td>
    </tr>
  )
}

function Roles({
  t, people, teams, roles, modelOptions, filters, viewer, selectedId, onClearFilters, onAddRole, onAssign, onOpen, onEditRole, onMessage,
}: ListProps): ReactNode {
  const query = filters.q.trim().toLowerCase()
  const rows = roles
    .filter(role => filters.team === 'all' || role.team === filters.team)
    .map(role => ({
      role,
      holder: people.find(item => item.id === role.holder),
      team: teams.find(item => item.id === role.team),
    }))
    .filter(({ holder }) => filters.kind === 'all' || holder === undefined || holder.kind === filters.kind)
    .filter(({ role, holder, team }) => matches(query, role.name, holder?.name ?? '', teamDisplayName(team, t) ?? ''))

  if (roles.length === 0) {
    return (
      <EmptyState
        illustration="people"
        title={t('roles.empty')}
        body={t('roles.empty.desc')}
        action={viewer
          ? undefined
          : (
            <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} onClick={() => { onAddRole('') }}>
              {t('quick.role.create')}
            </Button>
          )}
      />
    )
  }

  if (rows.length === 0) {
    return <NoMatch t={t} text={t('roles.none')} onClear={onClearFilters} />
  }

  return (
    <TableCard>
      <thead>
        <tr>
          <th>{t('role')}</th>
          <th>{t('team')}</th>
          <th>{t('holder')}</th>
          <th>{t('status')}</th>
          <th>{t('coordinator')}</th>
          <th className={css.actCol} />
        </tr>
      </thead>
      <tbody>
        {rows.map(({ role, holder, team }) => (
          <RoleRow
            key={role.id}
            t={t}
            role={role}
            holder={holder}
            team={team}
            owner={people.find(item => item.id === team?.owner && !isInactivePerson(item))}
            teams={teams}
            people={people}
            modelOptions={modelOptions}
            viewer={viewer}
            selectedId={selectedId}
            onAssign={onAssign}
            onOpen={onOpen}
            onEditRole={onEditRole}
            onMessage={onMessage}
          />
        ))}
      </tbody>
    </TableCard>
  )
}

async function undoAll(undos: readonly (() => Promise<Outcome>)[]): Promise<Outcome> {
  const outcomes = await Promise.all(undos.map(undo => undo()))
  return outcomes.find(outcome => !outcome.ok) ?? { ok: true, value: null }
}

function RosterRow({
  t, locale, item, role, team, modelOptions, spark, now, checked, viewer, mayManageMembers, onToggle, onOpen, onMessage,
  onSetMemberRole, onRemoveMember,
}: {
  readonly t: PeopleT
  readonly locale?: string | undefined
  readonly item: PersonEntity
  readonly role: RoleEntity | undefined
  readonly team: TeamEntity | undefined
  readonly modelOptions?: OrgModel['modelOptions']
  readonly spark: AgentRunSpark | undefined
  readonly now: number
  readonly checked: boolean
  readonly viewer: boolean
  readonly mayManageMembers?: boolean | undefined
  readonly onToggle: (id: string) => void
  readonly onOpen: (id: string) => void
  readonly onMessage?: ((personId: string) => void) | undefined
  readonly onSetMemberRole?: ((id: string, role: 'admin' | 'member' | 'guest') => void) | undefined
  readonly onRemoveMember?: ((person: PersonEntity) => void) | undefined
}): ReactNode {
  const [copiedLink, setCopiedLink] = useState(false)
  const live = kit.useAgentActivity(item.kind === 'agent' ? item.id : '')
  const liveActivity = item.kind === 'agent' ? live.activity : undefined
  const itemState = presence(item, liveActivity)
  const harnessId = item.kind === 'agent' ? readAgentHarnessId(item) : 'orsus'
  const spaceRole = item.spaceRole === 'owner' || item.spaceRole === 'admin' || item.spaceRole === 'member' || item.spaceRole === 'guest'
    ? item.spaceRole
    : undefined
  const canEditMember = item.kind === 'human' && mayManageMembers === true && item.self !== true && spaceRole !== 'owner'
  const copyInviteLink = (): void => {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Insecure contexts omit clipboard.
    if (item.inviteToken === undefined || navigator.clipboard === undefined) return
    const origin = typeof window === 'undefined' ? '' : window.location.origin
    const link = origin !== '' ? `${origin}/#/join/${item.inviteToken}` : `orsus://join/${item.inviteToken}`
    void navigator.clipboard.writeText(link).then(() => {
      setCopiedLink(true)
      setTimeout(() => { setCopiedLink(false) }, 2000)
    }, () => {})
  }
  return (
    <div className={css.lrow}>
      {item.kind === 'agent' && !viewer && (
        <input
          type="checkbox"
          aria-label={t('roster.select', { name: item.name })}
          checked={checked}
          onChange={() => { onToggle(item.id) }}
        />
      )}
      <button type="button" className={`${css.line} ${css.grow} ${css.rowBtn}`} onClick={() => { onOpen(item.id) }}>
        <PresenceAvatar person={item} state={itemState} size={28} />
        <span className={`${css.name} ${css.trunc} ${css.rosterName}`}>{item.name}</span>
        <span className={`${css.sub} ${css.grow} ${css.trunc}`}>
          {item.kind === 'human' && humanIdentityLine(item) !== undefined
            ? humanIdentityLine(item)
            : (item.title ?? (role === undefined
              ? <span className={css.dim}>{item.status === 'invited' ? t('invited.roster') : t('role.none')}</span>
              : `${role.name} · ${teamDisplayName(team, t) ?? ''}`))}
        </span>
        {item.kind === 'human' && <ProviderBadges t={t} providers={item.providers} />}
        {item.kind === 'agent' && <AgentSparkBadge t={t} locale={locale} name={item.name} spark={spark} now={now} />}
        {harnessId !== 'orsus' && <CliMark id={harnessId} size={14} />}
        {item.kind === 'agent' && item.model !== undefined && <Badge>{modelName(modelOptions, item.model)}</Badge>}
        {item.kind === 'human' && (
          <Badge dot={item.status === 'invited' ? 'neutral' : 'success'}>
            {t(item.status === 'invited' ? 'invited.pending' : 'state.active')}
          </Badge>
        )}
        <span className={`${css.caption} ${css.stCol}`}>{stateLabel(t, itemState, liveActivity)}</span>
      </button>
      {item.kind === 'human' && spaceRole !== undefined && (
        canEditMember && onSetMemberRole !== undefined ? (
          <SelectMenu<'admin' | 'member' | 'guest'>
            quiet
            value={spaceRole === 'admin' || spaceRole === 'guest' ? spaceRole : 'member'}
            ariaLabel={t('quick.invite.role')}
            options={[
              { id: 'admin', label: t('member.role.admin') },
              { id: 'member', label: t('member.role.member') },
              { id: 'guest', label: t('member.role.guest') },
            ]}
            onChange={(next) => { onSetMemberRole(item.id, next) }}
          />
        ) : (
          <Badge>{humanRoleBadgeText(t, item) ?? t(`member.role.${spaceRole}`)}</Badge>
        )
      )}
      {item.kind === 'human' && item.status === 'invited' && item.inviteToken !== undefined && (
        <Button size="xs" variant="ghost" onClick={copyInviteLink}>
          {t(copiedLink ? 'quick.invite.copiedLink' : 'quick.invite.copyLink')}
        </Button>
      )}
      {canEditMember && onRemoveMember !== undefined && (
        <Button size="xs" variant="ghost" onClick={() => { onRemoveMember(item) }}>
          {t(item.status === 'invited' ? 'member.revoke' : 'member.remove')}
        </Button>
      )}
      {item.kind === 'agent' && onMessage !== undefined && (
        <IconButton icon={MessageIcon} size="xs" label={t('peek.message')} onClick={() => { onMessage(item.id) }} />
      )}
    </div>
  )
}

function Roster({
  t, locale, people, teams, roles, runs, modelOptions, filters, filtered, viewer, mayManageMembers,
  onClearFilters, onCreateAgent, onOpen, onMessage, onPauseAgents, onRetireAgents, onRestoreAgent, onPurgeAgent,
  onSetMemberRole, onRemoveMember,
}: ListProps): ReactNode {
  const [now] = useState(() => Date.now())
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const agentSparks = useMemo(() => agentRunSparksByAgent(runs, now), [runs, now])
  const query = filters.q.trim().toLowerCase()
  const list = people
    .filter(item => !isInactivePerson(item) && (filters.kind === 'all' || item.kind === filters.kind) && matches(query, item.name))
    .filter((item) => {
      const role = roles.find(row => row.id === item.roleId)
      return filters.team === 'all'
        || role?.team === filters.team
        || (item.title !== undefined && teams.some(team => team.owner === item.id && team.id === filters.team))
    })
  const retired = people.filter(item => item.status === 'retired')
  const groups: [string, PersonEntity[]][] = [
    [t('owners'), list.filter(item => item.title !== undefined)],
    [t('people'), list.filter(item => item.title === undefined && item.kind === 'human')],
    [t('agents'), list.filter(item => item.kind === 'agent')],
  ]
  const toggleAgent = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const selectedAgents = people.filter(item => item.kind === 'agent' && !isInactivePerson(item) && selected.has(item.id))

  return (
    <div className={css.roster}>
      {groups.filter(([, rows]) => rows.length > 0).map(([label, rows]) => (
        <section key={label} className={css.rosterGroup}>
          <div className={css.rosterHead}>
            <h2 className={css.cardHeading}>{label}</h2>
            <span className={css.caption}>{rows.length}</span>
          </div>
          <div className={css.surfaceCard}>
            <div className={css.list}>
              {rows.map((item) => {
                const role = roles.find(row => row.id === item.roleId)
                const team = teams.find(row => row.id === role?.team)
                return (
                  <RosterRow
                    key={item.id}
                    t={t}
                    locale={locale}
                    item={item}
                    role={role}
                    team={team}
                    modelOptions={modelOptions}
                    spark={item.kind === 'agent' ? agentSparks.get(item.id) : undefined}
                    now={now}
                    checked={selected.has(item.id)}
                    viewer={viewer}
                    mayManageMembers={mayManageMembers}
                    onToggle={toggleAgent}
                    onOpen={onOpen}
                    onMessage={onMessage}
                    onSetMemberRole={onSetMemberRole}
                    onRemoveMember={onRemoveMember}
                  />
                )
              })}
            </div>
          </div>
        </section>
      ))}
      {retired.length > 0 && (
        <section className={css.rosterGroup}>
          <div className={css.rosterHead}>
            <h2 className={css.cardHeading}>{t('retired')}</h2>
            <span className={css.caption}>{retired.length}</span>
          </div>
          <div className={css.surfaceCard}>
            <div className={css.list}>
              {retired.map(item => (
                <div key={item.id} className={`${css.lrow} ${css.retiredRow}`}>
                  <button type="button" className={`${css.line} ${css.grow} ${css.rowBtn}`} onClick={() => { onOpen(item.id) }}>
                    <PersonAvatar id={item.id} kind={item.kind} name={item.name} avatar={item.avatar} size={28} />
                    <span className={`${css.name} ${css.trunc} ${css.rosterName}`}>{item.name}</span>
                    <span className={`${css.dim} ${css.grow}`}>{t('retired.note')}</span>
                  </button>
                  {!viewer && (
                    <>
                      <Button size="xs" variant="ghost" onClick={() => { onRestoreAgent(item) }}>{t('restore')}</Button>
                      <Button size="xs" variant="ghost" onClick={() => { onPurgeAgent(item) }}>{t('delete.forever')}</Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}
      {list.length === 0 && retired.length === 0 && (
        filtered
          ? <NoMatch t={t} text={t('members.none')} onClear={onClearFilters} />
          : (
            <EmptyState
              illustration="people"
              title={t('roster.empty')}
              body={t('roster.empty.desc')}
              action={viewer
                ? undefined
                : (
                  <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} onClick={onCreateAgent}>
                    {t('newagent.title')}
                  </Button>
                )}
            />
          )
      )}
      {list.length === 0 && retired.length > 0 && (
        <div className={css.surfaceCard}>
          <div className={css.inlineEmpty}>
            <span>{t(filtered ? 'members.none' : 'roster.empty')}</span>
            {filtered
              ? <Button size="xs" variant="secondary" onClick={onClearFilters}>{t('clear.filters')}</Button>
              : !viewer && <Button size="xs" variant="primary" onClick={onCreateAgent}>{t('newagent.title')}</Button>}
          </div>
        </div>
      )}
      {selectedAgents.length > 0 && (
        <div className={css.ogBulk} role="toolbar" aria-label={t('roster.selected', { n: selectedAgents.length })}>
          <span className={css.name}>{t('roster.selected', { n: selectedAgents.length })}</span>
          <Button size="xs" variant="secondary" onClick={() => { onPauseAgents(selectedAgents.map(a => a.id)); setSelected(new Set()) }}>
            {t('roster.pause')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => { onRetireAgents(selectedAgents) }}>
            {t('retire')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => { setSelected(new Set()) }}>{t('roster.clear')}</Button>
          <span className={css.caption}>{t('roster.agents-only')}</span>
        </div>
      )}
    </div>
  )
}

/**
 * Org & agents page.
 * @param props - copy, the model hook, and the commands.
 * @returns the page.
 */
export function Org({
  t, useModel, commands, locale, worksAlone, openModelSettings, openMessages, openInbox, openEntity,
  inviteTrigger, profileTrigger, memberPageTrigger, launchSwarm, openMemberSignIn, useSwitchOffered, openComputer,
}: OrgProps): ReactNode {
  const model = useModel(state => state)
  const switchOffered = useSwitchOffered(offered => offered)
  const [view, setView] = useState<View>('chart')
  const [filters, setFilters] = useState<Filters>({ team: 'all', kind: 'all', q: '' })
  const [creating, setCreating] = useState<'agent' | 'role' | 'team' | 'invite' | null>(null)
  const [roleDefaultTeam, setRoleDefaultTeam] = useState<string | undefined>()
  const [editTeam, setEditTeam] = useState<TeamEntity | null>(null)
  const [deleteTeamTarget, setDeleteTeamTarget] = useState<TeamEntity | null>(null)
  const [deleteMergeInto, setDeleteMergeInto] = useState<string>('')
  const [profileTarget, setProfileTarget] = useState<ProfileOpenRequest | null>(null)
  const [editRole, setEditRole] = useState<RoleEntity | null>(null)
  const [retireTarget, setRetireTarget] = useState<PersonEntity | null>(null)
  const [retireMany, setRetireMany] = useState<readonly PersonEntity[] | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<PersonEntity | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<PersonEntity | null>(null)
  const [peekId, setPeekId] = useState<string | undefined>()
  const [memberPageId, holdMemberPage] = useState<string | undefined>()

  const closePeek = useCallback(() => { setPeekId(undefined) }, [])
  useEffect(() => {
    if (peekId === undefined) return undefined
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (
        event.key === 'Escape'
        && !isComposingKey(event)
        && !event.defaultPrevented
        && target?.closest(`input,textarea,[role=dialog],${popupSelector}`) == null
      ) {
        closePeek()
      }
    }
    window.addEventListener('keydown', onEscape)
    return () => { window.removeEventListener('keydown', onEscape) }
  }, [peekId, closePeek])

  const [notice, setNotice] = useState<{
    readonly text: string
    readonly tone: 'success' | 'danger'
    readonly undo?: (() => Promise<Outcome>) | undefined
  } | null>(null)
  const { people, teams, roles } = model
  const viewer = people.some(item => item.self === true && item.spaceRole === 'guest')
  const isOwner = people.some(item => item.self === true && item.spaceRole === 'owner')
  const allowAdminInvite = !people.some(item => item.self === true && item.spaceRole !== 'owner')
  // Only an owner or admin may invite, so non-manager members never get Invite people or removed-member emails.
  const mayInvite = people.some(item => item.self === true && (item.spaceRole === 'owner' || item.spaceRole === 'admin'))
  const canInvite = !viewer && !people.some(item => item.self === true && item.spaceRole === 'member')
  useEffect(() => commands.onPersonAction(() => { setNotice(null) }), [commands])
  useEffect(() => inviteTrigger?.subscribe(() => { if (canInvite) setCreating('invite') }), [inviteTrigger, canInvite])
  useEffect(() => profileTrigger?.subscribe((req) => { setProfileTarget(req) }), [profileTrigger])
  useEffect(() => memberPageTrigger?.subscribe((personId) => {
    setPeekId(undefined)
    setMemberPageId(personId)
  }), [memberPageTrigger])

  const ready = model.status === 'ready'
  const [hash, setHash] = useState(() => window.location.hash)
  useEffect(() => {
    const follow = (): void => { setHash(window.location.hash) }
    window.addEventListener('hashchange', follow)
    return () => { window.removeEventListener('hashchange', follow) }
  }, [])

  // A person's full page has its own address, so that a reload shows the same person.
  const setMemberPageId = (id: string | undefined): void => {
    holdMemberPage(id)
    const current = window.location.hash
    if (id === undefined ? !current.startsWith('#/org/member/') : !/^#\/org(?:[/?]|$)/.test(current)) return
    const next = id === undefined ? '#/org' : `#/org/member/${encodeURIComponent(id)}`
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${next}`)
    setHash(next)
  }

  useEffect(() => {
    const route = parseOrgRoute(hash)
    if (!ready || route === undefined) return
    if (!('target' in route)) {
      if (route.action === 'invite') { if (canInvite) setCreating('invite') }
      else if (!viewer) setCreating('agent')
    } else {
      const found = people.find(item => item.id === route.target)
        ?? people.find(item => [item.name, item.email?.split('@')[0]].some(key => key?.toLowerCase() === route.target.toLowerCase()))
      if (found !== undefined) {
        if (route.action === 'configure') setProfileTarget({ agentId: found.id })
        else if (route.action === 'member') { setPeekId(undefined); setMemberPageId(found.id); return }
        else setPeekId(found.id)
      }
    }
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/org`)
    setHash('#/org')
  }, [hash, ready, people, canInvite, viewer])

  const defaultTeam = useMemo(() => findDefaultTeam(teams), [teams])
  const filtered = filters.team !== 'all' || filters.kind !== 'all' || filters.q !== ''
  const active = useMemo(() => people.filter(item => !isInactivePerson(item)), [people])
  const counts = {
    agents: active.filter(item => item.kind === 'agent').length,
    people: active.filter(item => item.kind === 'human').length,
    vacant: roles.filter(role => role.holder === undefined).length,
    free: active.filter(item => item.roleId === undefined && item.title === undefined).length,
  }
  const subtitleCounts = {
    teams: formatCount(t, 'count.teams', teams.length),
    agents: formatCount(t, 'count.agents', counts.agents),
    people: formatCount(t, 'count.people', counts.people),
    vacant: counts.vacant,
  }
  const empty = model.status === 'ready' && teams.length === 0 && active.length === 0
  const report = (outcome: Outcome, done: string): void => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: outcomeErrorText(outcome, t), tone: 'danger' })
  }
  const assign = (role: string, holder: string): void => {
    void commands.assign(role, holder).then((outcome) => { report(outcome, t('assigned')) })
  }
  const pauseAgents = (ids: readonly string[]): void => {
    void Promise.all(ids.map(id => commands.updateAgent(id, { paused: true }))).then((outcomes) => {
      const [failure, ...others] = outcomes.filter(outcome => !outcome.ok)
      const undos = outcomes.flatMap(outcome => outcome.ok && outcome.undo !== undefined ? [outcome.undo] : [])
      const undo = undos.length === 0 ? undefined : () => undoAll(undos)
      const failed = failure === undefined ? 0 : others.length + 1
      const paused = formatCount(t, 'roster.paused', outcomes.length - failed)
      if (failure === undefined) setNotice({ text: paused, tone: 'success', undo })
      else if (failed === outcomes.length) report(failure, '')
      else setNotice({ text: t('roster.paused.partial', { paused, failed }), tone: 'danger', undo })
    })
  }
  const clear = (): void => { setFilters({ team: 'all', kind: 'all', q: '' }) }
  const teamLabel = filters.team === 'all' ? t('teams.all') : teamDisplayName(teams.find(team => team.id === filters.team), t) ?? t('team')
  const kindLabel = filters.kind === 'all' ? t('kind.all') : filters.kind === 'human' ? t('people') : t('agents')
  const openDeleteTeam = (team: TeamEntity): void => {
    const siblings = teams.filter(item => item.id !== team.id)
    setDeleteMergeInto(siblings.find(item => item.isDefault === true)?.id ?? siblings[0]?.id ?? '')
    setDeleteTeamTarget(team)
  }

  const escalations = useMemo(
    () => escalationsOf(active, teams, roles, model.approvals ?? []),
    [active, teams, roles, model.approvals],
  )

  const lists: ListProps = {
    t,
    locale,
    people,
    teams,
    roles,
    runs: model.runs,
    filters,
    filtered,
    viewer,
    modelOptions: model.modelOptions,
    escalations,
    selectedId: peekId,
    openInbox,
    onClearFilters: clear,
    onAssign: assign,
    onOpen: setPeekId,
    onAddRole: (teamId) => { setRoleDefaultTeam(teamId); setCreating('role') },
    onCreateTeam: () => { setCreating('team') },
    onCreateAgent: () => { setCreating('agent') },
    onEditTeam: setEditTeam,
    onDeleteTeam: openDeleteTeam,
    onEditRole: setEditRole,
    onMessage: openMessages,
    onPauseAgents: pauseAgents,
    onRetireAgent: setRetireTarget,
    onRetireAgents: setRetireMany,
    onRestoreAgent: setRestoreTarget,
    onPurgeAgent: setPurgeTarget,
    mayManageMembers: mayInvite,
    onSetMemberRole: isOwner
      ? (id, role) => {
        void commands.setMemberRole(id, role).then((outcome) => { report(outcome, t('member.role.updated')) })
      }
      : undefined,
    onRemoveMember: (person) => {
      void commands.removeMember(person.id).then((outcome) => { report(outcome, t('member.removed.done', { name: person.name })) })
    },
  }

  const items = (['chart', 'graph', 'teams', 'roles', 'roster', 'activity'] as const).map(id => ({ id, label: t(`view.${id}`) }))
  const dimGraphNode = (node: GraphNode): boolean => {
    const q = filters.q.trim().toLowerCase()
    if (filters.team !== 'all' && node.team !== undefined && node.team !== filters.team) return true
    if (filters.kind !== 'all') {
      if (node.kind === 'person' && filters.kind !== 'human') return true
      if (node.kind === 'agent' && filters.kind !== 'agent') return true
    }
    if (q !== '' && !`${node.label} ${node.subtitle ?? ''}`.toLowerCase().includes(q)) return true
    return false
  }
  const graphFace = (item: PersonEntity): ReactNode => <PresenceAvatar person={item} state={presence(item)} size={28} live={false} />

  const chartQuery = filters.q.trim().toLowerCase()
  const chartHasMatchingRole = roles.some((role) => {
    if (filters.team !== 'all' && role.team !== filters.team) return false
    const holder = people.find(item => item.id === role.holder)
    if (filters.kind !== 'all' && holder !== undefined && holder.kind !== filters.kind) return false
    const team = teams.find(item => item.id === role.team)
    return matches(chartQuery, role.name, holder?.name ?? '', teamDisplayName(team, t) ?? '')
  })
  const chartHasMatchingLead = teams.some((team) => {
    if (filters.team !== 'all' && team.id !== filters.team) return false
    const owner = people.find(item => item.id === team.owner)
    if (owner === undefined || isInactivePerson(owner)) return false
    if (filters.kind !== 'all' && owner.kind !== filters.kind) return false
    return matches(chartQuery, owner.name, teamDisplayName(team, t))
  })
  const none = filtered && view === 'chart' && !chartHasMatchingRole && !chartHasMatchingLead && free(active, filters).length === 0

  let body: ReactNode
  if (model.status === 'error') {
    body = (
      <ErrorState
        illustration="offline"
        title={t('error.title')}
        desc={t('error.desc')}
        retryLabel={t('retry')}
        onRetry={() => { commands.reload() }}
      />
    )
  } else if (model.status === 'loading') {
    body = <OrgSkeleton label={t('loading')} />
  } else if (memberPageId !== undefined) {
    body = (
      <PersonPeek
        key={`page:${memberPageId}`}
        id={memberPageId}
        t={t}
        useModel={useModel}
        worksAlone={worksAlone}
        commands={commands}
        openPeek={(nextId) => {
          if (nextId.startsWith(ROLE_PEEK_PREFIX) || nextId.startsWith(TEAM_PEEK_PREFIX)) {
            setMemberPageId(undefined)
            setPeekId(nextId)
          } else {
            setMemberPageId(nextId)
          }
        }}
        onBackToOrg={() => { setMemberPageId(undefined) }}
        fullPage
        locale={locale}
        openMessages={openMessages}
        openInbox={openInbox}
        openEntity={openEntity}
        launchSwarm={launchSwarm}
        openComputer={openComputer}
      />
    )
  } else if (empty) {
    body = (
      <EmptyState
        illustration="people"
        title={t('empty.title')}
        body={t('empty.desc')}
        action={viewer
          ? undefined
          : (
            <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} onClick={() => { setCreating('agent') }}>
              {t('newagent.title')}
            </Button>
          )}
        secondary={viewer
          ? undefined
          : <Button variant="secondary" onClick={() => { setCreating('team') }}>{t('quick.team.create')}</Button>}
      />
    )
  } else if (view === 'activity') {
    body = (
      <Activity
        t={t}
        commands={commands}
        people={people}
        locale={locale}
        openInbox={openInbox}
        onCreateAgent={viewer ? undefined : () => { setCreating('agent') }}
        onNotice={report}
      />
    )
  } else if (none) {
    body = (
      <EmptyState
        illustration="search-none"
        title={t('nomatch.title')}
        body={t('nomatch.desc')}
        action={<Button variant="secondary" size="md" onClick={clear}>{t('clear.filters')}</Button>}
      />
    )
  } else if (view === 'graph') {
    body = (
      <GraphView
        t={t}
        workspace={t('graph.space')}
        people={active}
        roles={roles}
        teams={teams}
        selected={peekId}
        onOpen={setPeekId}
        dim={dimGraphNode}
        face={graphFace}
        onCreateAgent={viewer ? undefined : () => { setCreating('agent') }}
      />
    )
  } else if (view === 'teams') {
    body = <TeamsView {...lists} />
  } else {
    body = view === 'chart' ? <Chart {...lists} /> : view === 'roles' ? <Roles {...lists} /> : <Roster {...lists} />
  }

  const dispatchOrgSwarm = (): void => {
    const detail = {
      mode: 'session' as const,
      ...filters.team === 'all' ? {} : { teamId: filters.team },
    }
    if (launchSwarm !== undefined) {
      launchSwarm(detail)
      return
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('orsus:launch-org-swarm', { detail }))
    }
  }

  const signedInMember = people.some(item => item.self === true)
  const newMenu = (
    <div className={css.headActions}>
      {!signedInMember && switchOffered && openMemberSignIn !== undefined && (
        <Button size="sm" variant="ghost" aria-label={t('member.switch')} icon={<IconUsersOutlineRegular size={16} />} onClick={openMemberSignIn}>
          <span className={css.wideLabel}>{t('member.switch')}</span>
        </Button>
      )}
      <Button size="sm" variant="ghost" aria-label={t('swarm.launch')} icon={<IconNetworkOutlineRegular size={16} />} onClick={dispatchOrgSwarm}>
        <span className={css.wideLabel}>{t('swarm.launch')}</span>
      </Button>
      {!viewer && (
        <Dropdown
          align="end"
          width={208}
          label={t('new')}
          trigger={p => (
            <Button
              size="sm"
              variant="primary"
              icon={<IconPlusOutlineRegular size={16} />}
              ref={p.ref}
              onClick={p.onClick}
              aria-haspopup={p['aria-haspopup']}
              aria-expanded={p['aria-expanded']}
            >
              {t('new')}<I icon={IconChevronDownOutlineRegular} size={12} />
            </Button>
          )}
        >
          {close => (
            <>
              {([...['agent', 'role', 'team'] as const, ...(canInvite ? ['invite'] as const : [])]).map(entry => (
                <button
                  key={entry}
                  type="button"
                  className={css.menuItem}
                  role="menuitem"
                  onClick={() => { setRoleDefaultTeam(undefined); setCreating(entry); close() }}
                >
                  {t(`new.${entry}`)}
                </button>
              ))}
            </>
          )}
        </Dropdown>
      )}
    </div>
  )

  return (
    <div className={css.root}>
      <header className={css.pageBar} data-window-drag>
        <Network size={16} aria-hidden="true" />
        <h1 className={css.barTitle}>{t('title')}</h1>
        <p className={css.summaryText}>
          {empty
            ? t('subtitle.empty')
            : defaultTeam !== undefined
              ? t('subtitle.folded', subtitleCounts)
              : t('subtitle', { ...subtitleCounts, free: counts.free })}
        </p>
        {newMenu}
      </header>
      <div className={css.split}>
        <div className={css.pageHost}>
          <div className={css.page}>
            {memberPageId === undefined && (
              <div className={css.bar} role="toolbar" aria-label={t('toolbar')}>
                <Tabs
                  className={css.viewTabs}
                  ariaLabel={t('views')}
                  value={view}
                  onChange={(id) => { setView(id as View) }}
                  tabs={items}
                />
                <span className={css.grow} />
                {view !== 'activity' && <>
                  <SearchField
                    className={css.search}
                    value={filters.q}
                    onChange={(q) => { setFilters(current => ({ ...current, q })) }}
                    ariaLabel={t('search')}
                    placeholder={t('search.placeholder')}
                    clearLabel={t('search.clear')}
                  />
                  <Dropdown
                    width={216}
                    label={t('team')}
                    trigger={p => (
                      <Button
                        size="sm"
                        variant={filters.team === 'all' ? 'ghost' : 'secondary'}
                        className={css.filterBtn}
                        ref={p.ref}
                        onClick={p.onClick}
                        aria-haspopup="menu"
                        aria-expanded={p['aria-expanded']}
                      >
                        {teamLabel}<I icon={IconChevronDownOutlineRegular} size={12} />
                      </Button>
                    )}
                  >
                    {close => (<>
                      <div className={css.menuLabel}>{t('team')}</div>
                      <button
                        type="button"
                        className={css.menuItem}
                        role="menuitemradio"
                        aria-checked={filters.team === 'all'}
                        onClick={() => { setFilters({ ...filters, team: 'all' }); close() }}
                      >
                        <span className={css.grow}>{t('teams.all')}</span>
                      </button>
                      {teams.map(team => (
                        <button
                          key={team.id}
                          type="button"
                          className={css.menuItem}
                          role="menuitemradio"
                          aria-checked={filters.team === team.id}
                          onClick={() => { setFilters({ ...filters, team: team.id }); close() }}
                        >
                          <span className={css.tdot} data-cat={teamColor(teams, team.id)} />
                          <span className={css.grow}>{teamDisplayName(team, t)}</span>
                        </button>
                      ))}
                    </>)}
                  </Dropdown>
                  <Dropdown
                    align="end"
                    width={176}
                    label={t('kind')}
                    trigger={p => (
                      <Button
                        size="sm"
                        variant={filters.kind === 'all' ? 'ghost' : 'secondary'}
                        className={css.filterBtn}
                        ref={p.ref}
                        onClick={p.onClick}
                        aria-haspopup="menu"
                        aria-expanded={p['aria-expanded']}
                      >
                        {kindLabel}<I icon={IconChevronDownOutlineRegular} size={12} />
                      </Button>
                    )}
                  >
                    {close => (<>
                      <div className={css.menuLabel}>{t('kind')}</div>
                      {([['all', t('kind.all')], ['human', t('people')], ['agent', t('agents')]] as const).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className={css.menuItem}
                          role="menuitemradio"
                          aria-checked={filters.kind === id}
                          onClick={() => { setFilters({ ...filters, kind: id }); close() }}
                        >
                          <span className={css.grow}>{label}</span>
                        </button>
                      ))}
                    </>)}
                  </Dropdown>
                  {filtered && <Button size="sm" variant="ghost" onClick={clear}>{t('clear')}</Button>}
                </>}
              </div>
            )}
            <div className={css.body} data-view={memberPageId === undefined ? view : 'member'}>{body}</div>
          </div>
        </div>

        {creating === 'agent' && (
          <NewAgentDialog
            t={t}
            roles={roles.filter(role => role.holder === undefined)}
            teams={teams}
            modelOptions={model.modelOptions ?? []}
            defaultModel={model.defaultModel ?? model.modelOptions?.[0]?.id}
            openModelSettings={openModelSettings}
            commands={commands}
            onClose={() => { setCreating(null) }}
            onDone={(outcome, name) => { report(outcome, t('created.done', { name })) }}
          />
        )}
        {(creating === 'role' || creating === 'team') && (
          <QuickDialog
            t={t}
            kind={creating}
            teams={teams}
            roles={roles}
            people={active}
            {...(roleDefaultTeam !== undefined ? { defaultTeam: roleDefaultTeam } : filters.team === 'all' ? {} : { defaultTeam: filters.team })}
            commands={commands}
            onClose={() => { setCreating(null); setRoleDefaultTeam(undefined) }}
            onDone={(outcome, name) => { report(outcome, t(`${creating}.created`, { name })) }}
          />
        )}
        {creating === 'invite' && (
          <InviteDialog
            t={t}
            known={new Set(people.flatMap(item => item.email === undefined || item.status === 'removed' ? [] : [item.email.toLowerCase()]))}
            removed={mayInvite
              ? new Map(people.flatMap(item => item.status === 'removed' && item.email !== undefined
                ? [[item.email.toLowerCase(), item] as const]
                : []))
              : undefined}
            commands={commands}
            allowAdminRole={allowAdminInvite}
            onClose={() => { setCreating(null) }}
            onDone={(outcome) => { report(outcome, t('invite.created')) }}
            onRestored={(outcome, name) => { report(outcome, t('invite.restored', { name })) }}
          />
        )}
        {editTeam !== null && (
          <TeamEditDialog
            t={t}
            team={editTeam}
            teams={teams}
            roles={roles}
            people={active}
            commands={commands}
            onClose={() => { setEditTeam(null) }}
            onDone={report}
          />
        )}
        {deleteTeamTarget !== null && (() => {
          const targetTeamRoles = roles.filter(role => role.team === deleteTeamTarget.id)
          const siblingTeams = teams.filter(item => item.id !== deleteTeamTarget.id)
          const effectiveMerge = deleteMergeInto !== ''
            ? deleteMergeInto
            : (siblingTeams.find(item => item.isDefault === true)?.id ?? siblingTeams[0]?.id ?? '')
          return (
            <TeamDeleteDialog
              t={t}
              name={teamDisplayName(deleteTeamTarget, t)}
              roleCount={targetTeamRoles.length}
              otherTeams={siblingTeams}
              mergeInto={effectiveMerge}
              onMergeChange={setDeleteMergeInto}
              onClose={() => { setDeleteTeamTarget(null) }}
              onDelete={(targetMerge) => {
                void commands.deleteTeam(deleteTeamTarget.id, targetMerge).then((outcome) => {
                  report(outcome, t('team.deleted', { name: teamDisplayName(deleteTeamTarget, t) }))
                  setDeleteTeamTarget(null)
                })
              }}
            />
          )
        })()}
        {profileTarget !== null && (() => {
          const targetAgent = people.find(item => item.id === profileTarget.agentId && item.kind === 'agent')
          if (targetAgent === undefined) return null
          return (
            <AgentProfile
              key={targetAgent.id}
              t={t}
              agent={targetAgent}
              people={people}
              allowances={model.allowances}
              roles={roles}
              teams={teams}
              commands={commands}
              modelOptions={model.modelOptions ?? []}
              defaultModel={model.defaultModel}
              defaultAutonomy={model.defaultAutonomy}
              plugins={model.plugins ?? []}
              locale={locale}
              worksAlone={worksAlone}
              openInbox={openInbox}
              initialTab={profileTarget.tab}
              onRetire={() => { setProfileTarget(null); setRetireTarget(targetAgent) }}
              onRestore={() => { setProfileTarget(null); setRestoreTarget(targetAgent) }}
              onPurge={() => { setProfileTarget(null); setPurgeTarget(targetAgent) }}
              onClose={() => { setProfileTarget(null) }}
              onDone={report}
            />
          )
        })()}
        {editRole !== null && (
          <RoleDialog
            t={t}
            role={editRole}
            teams={teams}
            roles={roles}
            people={active}
            commands={commands}
            onClose={() => { setEditRole(null) }}
            onDone={report}
          />
        )}
        {retireMany !== null && (
          <BulkRetireDialog
            t={t}
            agents={retireMany}
            receivers={people.filter(row => row.status === 'active' && !retireMany.some(agent => agent.id === row.id))}
            commands={commands}
            onClose={() => { setRetireMany(null) }}
            onRetired={(count, undos) => {
              setNotice({ text: t('bulk.retire.done', { count }), tone: 'success', undo: undos.length === 0 ? undefined : () => undoAll(undos) })
            }}
          />
        )}
        {retireTarget !== null && (
          <RetireDialog
            t={t}
            agent={retireTarget}
            receivers={people.filter(row => row.status === 'active' && row.id !== retireTarget.id)}
            commands={commands}
            onClose={() => { setRetireTarget(null) }}
            onDone={(outcome, name) => { report(outcome, t('retired.done', { name })) }}
          />
        )}
        {restoreTarget !== null && (
          <RestoreDialog
            t={t}
            agent={restoreTarget}
            defaultAutonomy={model.defaultAutonomy}
            commands={commands}
            onClose={() => { setRestoreTarget(null) }}
            onDone={(outcome, name) => { report(outcome, t('restored.done', { name })) }}
          />
        )}
        {purgeTarget !== null && (
          <PurgeDialog
            t={t}
            agent={purgeTarget}
            commands={commands}
            onClose={() => { setPurgeTarget(null) }}
            onDone={(outcome, name) => { report(outcome, t('forever.done', { name })) }}
          />
        )}
        <PeopleOutcomeToast notice={notice} t={t} onReport={report} onDone={() => { setNotice(null) }} />
        <OverlayPanel
          open={peekId !== undefined}
          dockKey="peek.org"
          width={420}
          label={t('title')}
          onClose={closePeek}
          className={css.peekDock}
        >
          <PeekFrame variant="panel" title={t('peek.title')} onClose={closePeek}>
            {peekId !== undefined && (
              <PersonPeek
                key={peekId}
                id={peekId}
                t={t}
                useModel={useModel}
                worksAlone={worksAlone}
                commands={commands}
                openPeek={setPeekId}
                onExpandPage={(targetId) => {
                  setPeekId(undefined)
                  setMemberPageId(targetId)
                }}
                locale={locale}
                openMessages={openMessages}
                openInbox={openInbox}
                openEntity={openEntity}
                launchSwarm={launchSwarm}
                openComputer={openComputer}
              />
            )}
          </PeekFrame>
        </OverlayPanel>
      </div>
    </div>
  )
}

function free(active: readonly PersonEntity[], filters: Filters): PersonEntity[] {
  return active.filter(
    item => item.roleId === undefined
      && item.title === undefined
      && (filters.kind === 'all' || item.kind === filters.kind)
      && matches(filters.q.trim().toLowerCase(), item.name),
  )
}
