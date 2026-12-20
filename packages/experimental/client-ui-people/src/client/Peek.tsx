/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Side peek of one person, agent, team, or vacant role of the organization. */
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MessageSquare, Plus } from 'lucide-react'
import {
  ConfirmDialog, IconEllipsisOutlineRegular, IconNetworkOutlineRegular, IconSettingsOutlineRegular,
  IconUserOutlineRegular, IconWarningTriangleOutlineRegular, SidePeekContext, Toast, kit, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import { Activity } from './Activity.tsx'
import {
  AGENT_HARNESS_IDS,
  PurgeDialog,
  QuickDialog,
  RestoreDialog,
  RetireDialog,
  readAgentHarnessId,
  syncTeamMembers,
} from './Dialogs.tsx'
import { outcomeErrorText, type OrgController, type OrgModel, type Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import { AgentProfile, type AgentProfileTab } from './Profile.tsx'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { Badge, Dropdown, IconButton, InlineText, KeyHintBar, PersonAvatar, PersonPicker, PropertyGrid, PropertyRow, SelectMenu, SettingRow } = kit
const MessageIcon: kit.LabIcon = ({ size = 16 }) => <MessageSquare size={size} strokeWidth={1.5} aria-hidden="true" />

interface SidePeekEnvWithHeaderActions {
  readonly body: HTMLElement | null
  readonly headerActions?: HTMLElement | null
}

function useSidePeekHeaderActionsHost(): HTMLElement | null {
  const peekEnv = useContext(SidePeekContext) as SidePeekEnvWithHeaderActions | undefined
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (peekEnv === undefined) {
      setHost(null)
      return
    }
    if (peekEnv.headerActions !== undefined && peekEnv.headerActions !== null) {
      setHost(peekEnv.headerActions)
      return
    }
    const header = peekEnv.body?.parentElement?.previousElementSibling
    if (!(header instanceof HTMLElement)) {
      setHost(null)
      return
    }
    const slot = document.createElement('span')
    slot.dataset['peekHeaderActions'] = 'people'
    slot.style.display = 'inline-flex'
    slot.style.alignItems = 'center'
    slot.style.gap = '4px'
    const closeBtn = header.lastElementChild
    if (closeBtn !== null) header.insertBefore(slot, closeBtn)
    else header.appendChild(slot)
    setHost(slot)
    return () => {
      slot.remove()
      setHost(null)
    }
  }, [peekEnv])
  return host
}

/** Id prefix that selects a vacant role instead of a person. */
export const ROLE_PEEK_PREFIX = 'role:'

/** Id prefix that selects a team detail view in the side peek. */
export const TEAM_PEEK_PREFIX = 'team:'

interface PersonNavigationProps {
  readonly locale?: string | undefined
  /** Navigate to the Messages panel, opening or creating a DM with `personId` when supplied. */
  readonly openMessages?: ((personId?: string) => void) | undefined
  /** Navigate to the Inbox panel. */
  readonly openInbox?: (() => void) | undefined
  /** Open another person, role, or team inside the side peek. */
  readonly openPeek?: ((id: string) => void) | undefined
  /** Launch Swarm session or Observatory view for this Org member/agent. */
  readonly launchSwarm?: ((detail: { readonly mode: 'session' | 'observatory'; readonly teamId?: string; readonly agentIds?: readonly string[] }) => void) | undefined
}

/** Notice payload displayed by {@link PeopleOutcomeToast}. */
export interface PeopleNotice {
  readonly text: string
  readonly tone: 'success' | 'danger'
  readonly undo?: (() => Promise<Outcome>) | undefined
}

function toPickerItems(people: readonly PersonEntity[]): readonly kit.PersonPickerItem[] {
  return people.map(person => ({
    id: person.id,
    name: person.name,
    kind: person.kind,
    ...(person.avatar === undefined ? {} : { avatar: person.avatar }),
    online: person.status === 'active' && person.state !== 'none',
    ...(person.title === undefined ? {} : { subtitle: person.title }),
  }))
}

/**
 * Render a People action outcome toast with optional undo action.
 * @param props - Active notice, translator, report callback, and dismiss handler.
 * @returns The toast element, or `null` when no notice is active.
 */
export function PeopleOutcomeToast({
  notice,
  t,
  onReport,
  onDone,
}: {
  readonly notice: PeopleNotice | null
  readonly t: PeopleT
  readonly onReport: (outcome: Outcome, done: string) => void
  readonly onDone: () => void
}): ReactNode {
  if (notice === null) return null
  const undo = notice.undo
  return (
    <Toast
      text={notice.text}
      {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> }}
      {...undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void undo().then((outcome) => { onReport(outcome, t('undone')) }) } }] }}
      onDone={onDone}
    />
  )
}

/** Props of {@link PersonPeek}; the renderer binds `useModel` from the `hooks` compartment. */
export interface PersonPeekProps extends PersonNavigationProps {
  readonly t: PeopleT
  readonly id: string
  readonly commands: OrgController
  readonly useModel: SnapshotSelectorHook<OrgModel>
}

type DialogKind = 'profile' | 'retire' | 'restore' | 'purge'

/**
 * Peek body of an entity the organization page opened.
 * @param props - copy, the entity id, the commands, and the model hook.
 * @returns the person, agent, team, or vacant-role detail, or a notice when it no longer exists.
 */
export function PersonPeek({ t, id, commands, useModel, locale, openMessages, openInbox, openPeek, launchSwarm }: PersonPeekProps): ReactNode {
  const model = useModel(state => state)
  const [dialog, setDialog] = useState<DialogKind | null>(null)
  const [profileTab, setProfileTab] = useState<AgentProfileTab>('overview')
  const [notice, setNotice] = useState<{ readonly text: string; readonly tone: 'success' | 'danger'; readonly undo?: (() => Promise<Outcome>) | undefined } | null>(null)
  const headerActionsHost = useSidePeekHeaderActionsHost()
  const openDialog = (kind: DialogKind, tab?: AgentProfileTab): void => {
    if (kind === 'profile') setProfileTab(tab ?? 'overview')
    setDialog(kind)
  }
  const report = (outcome: Outcome, done: string): void => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: outcomeErrorText(outcome, t), tone: 'danger' })
  }
  const named = (outcome: Outcome, text: string): void => { report(outcome, text) }
  let body: ReactNode
  const role = id.startsWith(ROLE_PEEK_PREFIX) ? model.roles.find(row => row.id === id.slice(ROLE_PEEK_PREFIX.length)) : undefined
  const teamTarget = id.startsWith(TEAM_PEEK_PREFIX) ? model.teams.find(row => row.id === id.slice(TEAM_PEEK_PREFIX.length)) : undefined
  const person = model.people.find(row => row.id === id)
  if (role !== undefined) {
    body = <VacantRole t={t} role={role} model={model} commands={commands} onReport={report} onAssign={(holder) => { void commands.assign(role.id, holder).then((outcome) => { report(outcome, t('peek.assigned')) }) }} />
  } else if (teamTarget !== undefined) {
    body = <TeamBody t={t} team={teamTarget} model={model} commands={commands} openPeek={openPeek} headerActionsHost={headerActionsHost} onReport={report} />
  } else if (person === undefined) {
    body = <p className={css.caption}>{t('peek.gone')}</p>
  } else {
    const mine = model.roles.find(row => row.id === person.roleId)
    const team = model.teams.find(row => row.id === mine?.team)
    body = person.kind === 'agent'
      ? <AgentBody t={t} agent={person} role={mine} team={team} commands={commands} model={model} locale={locale} openMessages={openMessages} openInbox={openInbox} launchSwarm={launchSwarm} headerActionsHost={headerActionsHost} onOpen={openDialog} onReport={report} />
      : <HumanBody t={t} person={person} role={mine} model={model} openMessages={openMessages} openInbox={openInbox} />
    if (dialog === 'profile' && person.kind === 'agent') {
      body = (
        <>
          {body}
          <AgentProfile
            key={person.id}
            t={t}
            agent={person}
            people={model.people}
            allowances={model.allowances}
            roles={model.roles}
            teams={model.teams}
            commands={commands}
            modelOptions={model.modelOptions ?? []}
            defaultModel={model.defaultModel}
            defaultAutonomy={model.defaultAutonomy}
            plugins={model.plugins ?? []}
            locale={locale}
            openInbox={openInbox}
            initialTab={profileTab}
            onRetire={() => { setDialog('retire') }}
            onRestore={() => { setDialog('restore') }}
            onPurge={() => { setDialog('purge') }}
            onClose={() => { setDialog(null) }}
            onDone={report}
          />
        </>
      )
    }
    if (dialog === 'retire') body = <>{body}<RetireDialog t={t} agent={person} receivers={model.people.filter(row => row.status === 'active' && row.id !== person.id)} commands={commands} onClose={() => { setDialog(null) }} onDone={(outcome, name) => { named(outcome, t('retired.done', { name })) }} /></>
    if (dialog === 'restore') body = <>{body}<RestoreDialog t={t} agent={person} defaultAutonomy={model.defaultAutonomy} commands={commands} onClose={() => { setDialog(null) }} onDone={(outcome, name) => { named(outcome, t('restored.done', { name })) }} /></>
    if (dialog === 'purge') body = <>{body}<PurgeDialog t={t} agent={person} commands={commands} onClose={() => { setDialog(null) }} onDone={(outcome, name) => { named(outcome, t('forever.done', { name })) }} /></>
  }
  return (
    <div className={css.peek}>
      <div className={css.peekBody}>{body}</div>
      <div className={css.peekFooter}>
        <KeyHintBar hints={[{ keys: ['Esc'], label: t('close') }]} />
      </div>
      <PeopleOutcomeToast notice={notice} t={t} onReport={report} onDone={() => { setNotice(null) }} />
    </div>
  )
}

interface BodyProps { readonly t: PeopleT; readonly model: OrgModel }

function agentStateLabel(t: PeopleT, agent: PersonEntity): { readonly label: string; readonly waiting: boolean } {
  if (agent.status === 'retired') return { label: t('retired.badge'), waiting: false }
  if (agent.paused === true) return { label: t('state.paused'), waiting: false }
  const hasWaiting = (agent.waiting?.length ?? 0) > 0
  if (hasWaiting || agent.state === 'waiting') return { label: t('state.waiting'), waiting: true }
  if (agent.state === 'working' || agent.state === 'thinking' || agent.state === 'blocked' || agent.state === 'online') {
    return { label: t(`state.${agent.state}`), waiting: false }
  }
  return { label: t('state.idle'), waiting: false }
}

function AgentBody({
  t, agent, role, team, commands, model, locale, openMessages, openInbox, launchSwarm, headerActionsHost, onOpen, onReport,
}: BodyProps & PersonNavigationProps & {
  readonly agent: PersonEntity
  readonly role: RoleEntity | undefined
  readonly team: TeamEntity | undefined
  readonly commands: OrgController
  readonly headerActionsHost: HTMLElement | null
  readonly onOpen: (dialog: DialogKind, tab?: AgentProfileTab) => void
  readonly onReport: (outcome: Outcome, done: string) => void
}): ReactNode {
  const retired = agent.status === 'retired'
  const waiting = agent.waiting ?? []
  const state = agentStateLabel(t, agent)
  const effectiveAutonomy = agent.autonomy ?? model.defaultAutonomy ?? 'auto'
  const creatorId = agent.by ?? agent.createdBy
  const creator = creatorId === undefined ? undefined : model.people.find(row => row.id === creatorId)
  const duties = agent.duties ?? []
  const dispatchSwarm = (mode: 'session' | 'observatory'): void => {
    const detail = {
      mode,
      agentIds: [agent.id],
      ...team === undefined ? {} : { teamId: team.id },
    }
    if (launchSwarm !== undefined) {
      launchSwarm(detail)
      return
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dsh:launch-org-swarm', { detail }))
    }
  }
  const moreMenu = (
    <Dropdown align="end" width={220} label={t('more')} trigger={p => <IconButton icon={IconEllipsisOutlineRegular} size="xs" label={t('more')} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} />}>
      {close => (retired ? (<>
        <button type="button" className={css.menuItem} role="menuitem" onClick={() => { close(); onOpen('restore') }}>{t('restore')}</button>
        <button type="button" className={`${css.menuItem} ${css.danger}`} role="menuitem" onClick={() => { close(); onOpen('purge') }}>{t('delete.forever')}</button>
      </>) : (<>
        <button type="button" className={css.menuItem} role="menuitem" onClick={() => {
          close()
          const nextPaused = agent.paused !== true
          void commands.updateAgent(agent.id, { paused: nextPaused }).then((outcome) => { onReport(outcome, t(nextPaused ? 'peek.paused' : 'peek.resumed', { name: agent.name })) })
        }}>{agent.paused === true ? t('peek.resume') : t('peek.pause')}</button>
        <button type="button" className={css.menuItem} role="menuitem" onClick={() => {
          close()
          void commands.createAgent({
            name: `${agent.name} 2`,
            model: agent.model ?? model.defaultModel ?? model.modelOptions?.[0]?.id ?? '',
            about: agent.about ?? '',
            ...(agent.avatar === undefined || agent.avatar === '' ? {} : { avatar: agent.avatar }),
            ...(agent.prompt === undefined || agent.prompt === '' ? {} : { prompt: agent.prompt }),
            duties: agent.duties ?? [],
            ...(agent.autonomy === 'ask' || agent.autonomy === 'auto' || agent.autonomy === 'full' ? { autonomy: agent.autonomy } : {}),
          }).then((outcome) => { onReport(outcome, t('peek.duplicated', { name: agent.name })) })
        }}>{t('peek.duplicate')}</button>
        {role !== undefined && (
          <button type="button" className={css.menuItem} role="menuitem" onClick={() => {
            close()
            void commands.assign(role.id, null).then((outcome) => { onReport(outcome, t('peek.unassigned')) })
          }}>{t('peek.unassign')}</button>
        )}
        <button type="button" className={`${css.menuItem} ${css.danger}`} role="menuitem" onClick={() => { close(); onOpen('retire') }}>{t('retire')}</button>
        <button type="button" className={`${css.menuItem} ${css.danger}`} role="menuitem" onClick={() => { close(); onOpen('purge') }}>{t('delete.forever')}</button>
      </>))}
    </Dropdown>
  )
  return (
    <>
      {headerActionsHost !== null && createPortal(moreMenu, headerActionsHost)}
      <div className={css.phead}>
        <PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={40} live />
        <div className={`${css.grow} ${css.col}`}>
          <h3 className={`${css.ptitle} ${css.trunc}`}>{agent.name}</h3>
          <span className={`${css.sub} ${css.trunc}`}>{role === undefined ? t('role.none') : `${role.name} · ${team?.name ?? ''}`}</span>
        </div>
        <div className={css.pheadActions}>
          {retired && <Badge v="outline">{t('retired.badge')}</Badge>}
          {headerActionsHost === null && moreMenu}
        </div>
      </div>
      {agent.about !== undefined && <p className={css.sub}>{agent.about}</p>}
      <PropertyGrid>
        <PropertyRow label={t('peek.state')}>
          <span className={css.line}>{state.waiting && <span className={css.waitDot} aria-hidden />}{state.label}</span>
        </PropertyRow>
        <PropertyRow label={t('peek.role')}>{role?.name ?? <span className={css.dim}>{t('none')}</span>}</PropertyRow>
        <PropertyRow label={t('peek.team')}>{team === undefined ? <span className={css.dim}>{t('none')}</span> : <span className={css.line}><span className={css.tdot} data-cat={Math.max(0, model.teams.indexOf(team)) % 6} />{team.name}</span>}</PropertyRow>
        <PropertyRow label={t('peek.model')}>{agent.model ?? model.defaultModel ?? <span className={css.dim}>{t('not.set')}</span>}</PropertyRow>
        <PropertyRow label={t('peek.harness')}>
          {(() => {
            const harnessId = readAgentHarnessId(agent)
            const known = (AGENT_HARNESS_IDS as readonly string[]).includes(harnessId)
            return known ? t(`harness.${harnessId as (typeof AGENT_HARNESS_IDS)[number]}`) : harnessId
          })()}
        </PropertyRow>
        <PropertyRow label={t('peek.autonomy')}>
          {t(`autonomy.${effectiveAutonomy}`)}
          {(agent.autonomy ?? null) === null && <span className={css.dim}> · {t('peek.default')}</span>}
        </PropertyRow>
        {creatorId !== undefined && <PropertyRow label={t('peek.createdBy')}>{creator?.name ?? creatorId}</PropertyRow>}
      </PropertyGrid>
      {!retired && (
        <div className={css.actions}>
          <Button size="sm" variant="secondary" icon={<IconNetworkOutlineRegular size={16} />} onClick={() => { dispatchSwarm('session') }}>{t('peek.runSwarm')}</Button>
          <Button variant="secondary" size="sm" onClick={() => { dispatchSwarm('observatory') }}>{t('peek.swarmView')}</Button>
          <Button size="sm" variant="secondary" icon={<MessageIcon size={16} />} onClick={() => { openMessages?.(agent.id) }}>{t('peek.message')}</Button>
          <Button variant="secondary" size="sm" icon={<IconSettingsOutlineRegular size={16} />} onClick={() => { onOpen('profile') }}>{t('configure')}</Button>
        </div>
      )}
      {waiting.length > 0 && (
        <section className={css.psec}>
          <h4 className={css.pheading}>{t('peek.waiting')}</h4>
          {waiting.map(item => (
            <button key={item.id} type="button" className={css.escRow} onClick={() => { openInbox?.() }}>
              <span className={css.waitDot} aria-hidden />
              <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.title}</span>
              <span className={css.caption}>{t('activity.decideInInbox')}</span>
            </button>
          ))}
        </section>
      )}
      <section className={css.psec}>
        <div className={css.line}>
          <h4 className={`${css.pheading} ${css.grow}`}>{t('duties')}</h4>
          {!retired && (
            <Button size="xs" variant="ghost" onClick={() => { onOpen('profile', 'duties') }}>{t('duties.editInConfig')}</Button>
          )}
        </div>
        {duties.length === 0 && <p className={css.caption}>{t('duties.none')}</p>}
        {duties.map(duty => (
          <div key={duty.id} className={css.duty}>
            <span className={`${css.sub} ${css.grow}`}>{duty.text}</span>
            <span className={css.caption}>{t(`cadence.${duty.cadence as 'daily'}`)}</span>
            {!duty.on && <Badge v="outline">{t('level.off')}</Badge>}
          </div>
        ))}
      </section>
      <section className={css.psec}>
        <h4 className={css.pheading}>{t('org.changes')}</h4>
        <Activity t={t} commands={commands} people={model.people} locale={locale} openInbox={openInbox} entityId={agent.id} compact onNotice={onReport} />
      </section>
    </>
  )
}

function HumanBody({
  t, person, role, model, openMessages, openInbox,
}: BodyProps & {
  readonly person: PersonEntity
  readonly role: RoleEntity | undefined
  readonly openMessages?: ((personId?: string) => void) | undefined
  readonly openInbox?: (() => void) | undefined
}): ReactNode {
  const ownedTeams = model.teams.filter(team => team.owner === person.id)
  const owns = ownedTeams.map(team => team.name)
  const ownedTeamIds = new Set<string>(ownedTeams.map(team => team.id))
  const escalations = model.people.flatMap((agent) => {
    if (agent.kind !== 'agent') return []
    const agentRole = model.roles.find(r => r.id === agent.roleId)
    const belongs = agentRole !== undefined && ownedTeamIds.has(agentRole.team)
    if (!belongs) return []
    return (agent.waiting ?? []).map(item => ({ ...item, from: agent }))
  })
  const canMessage = person.self !== true && person.status !== 'invited'
  return (
    <>
      <div className={css.phead}>
        <PersonAvatar id={person.id} kind="human" name={person.name} online={person.status !== 'invited'} size={40} />
        <div className={`${css.grow} ${css.col}`}>
          <h3 className={`${css.ptitle} ${css.trunc}`}>{person.name}</h3>
          <span className={`${css.sub} ${css.trunc}`}>{person.title ?? role?.name ?? (person.status === 'invited' ? t('invited.roster') : '')}</span>
        </div>
      </div>
      {canMessage && (
        <div className={css.actions}>
          <Button size="sm" variant="secondary" icon={<MessageIcon size={16} />} onClick={() => { openMessages?.(person.id) }}>{t('peek.message')}</Button>
        </div>
      )}
      <PropertyGrid>
        {person.email !== undefined && <PropertyRow label={t('peek.email')}>{person.email}</PropertyRow>}
        <PropertyRow label={t('peek.owns')}>{owns.length === 0 ? <span className={css.dim}>{t('none')}</span> : owns.join(t('list.sep'))}</PropertyRow>
        <PropertyRow label={t('peek.state')}>{person.status === 'invited' ? t('state.none') : t('state.online')}</PropertyRow>
      </PropertyGrid>
      {escalations.length > 0 && (
        <section className={css.psec}>
          <h4 className={css.pheading}>{t('peek.escalations')}</h4>
          {escalations.map(item => (
            <button key={item.id} type="button" className={css.escRow} onClick={() => { openInbox?.() }}>
              <PersonAvatar id={item.from.id} kind="agent" name={item.from.name} avatar={item.from.avatar} size={20} />
              <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.from.name}: {item.title}</span>
              <span className={css.caption}>{t('activity.decideInInbox')}</span>
            </button>
          ))}
        </section>
      )}
    </>
  )
}

function TeamBody({
  t, team, model, commands, openPeek, headerActionsHost, onReport,
}: BodyProps & {
  readonly team: TeamEntity
  readonly commands: OrgController
  readonly openPeek?: ((id: string) => void) | undefined
  readonly headerActionsHost: HTMLElement | null
  readonly onReport: (outcome: Outcome, done: string) => void
}): ReactNode {
  const [addingRole, setAddingRole] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const teamIndex = Math.max(0, model.teams.findIndex(item => item.id === team.id))
  const teamRoles = model.roles.filter(role => role.team === team.id)
  const parentTeam = team.parent === undefined ? undefined : model.teams.find(item => item.id === team.parent)
  const activePeople = model.people.filter(item => item.status !== 'retired')
  const roleMemberIds = [...new Set(teamRoles.flatMap(role => role.holder === undefined ? [] : [role.holder]))]
  const memberIds = new Set<string>(roleMemberIds)
  if (team.owner !== undefined) memberIds.add(team.owner)
  const members = [...memberIds]
    .map(memberId => model.people.find(item => item.id === memberId))
    .filter((item): item is PersonEntity => item !== undefined)
  const otherTeams = model.teams.filter(item => item.id !== team.id)
  const [mergeInto, setMergeInto] = useState<string>(otherTeams.find(item => item.isDefault === true)?.id ?? otherTeams[0]?.id ?? '')
  const deleteBlocked = teamRoles.length > 0 && otherTeams.length === 0
  const moreMenu = (
    <Dropdown align="end" width={200} label={t('more')} trigger={p => <IconButton icon={IconEllipsisOutlineRegular} size="xs" label={t('more')} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} />}>
      {close => (
        <button type="button" className={`${css.menuItem} ${css.danger}`} role="menuitem" disabled={deleteBlocked} onClick={() => { close(); setConfirmDelete(true) }}>
          {t('teams.delete')}
        </button>
      )}
    </Dropdown>
  )

  return (
    <>
      {headerActionsHost !== null && createPortal(moreMenu, headerActionsHost)}
      <div className={css.phead}>
        <span className={css.teamPeekDot} data-cat={teamIndex % 6} aria-hidden="true" />
        <div className={`${css.grow} ${css.col}`}>
          <InlineText
            as="h3"
            className={`${css.ptitle} ${css.trunc}`}
            value={team.name}
            ariaLabel={t('quick.team.name')}
            onCommit={(next) => {
              const clean = next.trim()
              if (clean !== '' && clean !== team.name) {
                void commands.renameTeam(team.id, clean).then((outcome) => { onReport(outcome, t('team.updated', { name: clean })) })
              }
            }}
          />
          <span className={`${css.sub} ${css.trunc}`}>
            {t('graph.roles', { count: teamRoles.length })} · {t('teams.memberCount', { count: members.length })}
          </span>
        </div>
        <div className={css.pheadActions}>
          {team.isDefault === true && <Badge v="outline">{t('team.default.badge')}</Badge>}
          {headerActionsHost === null && moreMenu}
        </div>
      </div>

      <PropertyGrid>
        <PropertyRow label={t('coordinator')}>
          <PersonPicker
            people={toPickerItems(activePeople)}
            value={team.owner ?? null}
            allowUnassigned
            unassignedLabel={t('none')}
            ariaLabel={t('coordinator')}
            agentBadgeLabel={t('agent')}
            size="sm"
            onChange={(owner) => {
              void commands.setTeamOwner(team.id, owner).then((outcome) => { onReport(outcome, t('team.updated', { name: team.name })) })
            }}
          />
        </PropertyRow>
        {parentTeam !== undefined && (
          <PropertyRow label={t('teams.parent')}>
            <button type="button" className={css.linkBtn} onClick={() => { openPeek?.(`${TEAM_PEEK_PREFIX}${parentTeam.id}`) }}>
              <span className={css.name}>{parentTeam.name}</span>
            </button>
          </PropertyRow>
        )}
        <PropertyRow label={t('peek.purpose')}>
          {team.purpose.trim() === '' || team.purpose === team.name ? <span className={css.dim}>{t('not.set')}</span> : team.purpose}
        </PropertyRow>
      </PropertyGrid>

      <section className={css.psec}>
        <div className={css.line}>
          <h4 className={`${css.pheading} ${css.grow}`}>{t('view.roles')}</h4>
          <Button size="xs" variant="ghost" onClick={() => { setAddingRole(true) }}><Plus size={12} />{t('add.role')}</Button>
        </div>
        {teamRoles.length === 0 && <p className={css.caption}>{t('roles.none')}</p>}
        {teamRoles.map((role) => {
          const holder = model.people.find(item => item.id === role.holder)
          const targetId = holder === undefined ? `${ROLE_PEEK_PREFIX}${role.id}` : holder.id
          return (
            <button key={role.id} type="button" className={css.escRow} onClick={() => { openPeek?.(targetId) }}>
              {holder !== undefined
                ? <PersonAvatar id={holder.id} kind={holder.kind} name={holder.name} avatar={holder.avatar} size={20} />
                : <span className={css.vacAv} style={{ width: 20, height: 20 }}><IconUserOutlineRegular size={12} /></span>}
              <span className={`${css.name} ${css.grow} ${css.trunc}`}>{role.name}</span>
              {holder !== undefined
                ? <span className={css.caption}>{holder.name}</span>
                : <Badge v="outline">{t('vacant')}</Badge>}
            </button>
          )
        })}
      </section>

      <section className={css.psec}>
        <div className={css.line}>
          <h4 className={`${css.pheading} ${css.grow}`}>{t('teams.members')}</h4>
          <PersonPicker
            multiple
            people={toPickerItems(activePeople)}
            value={roleMemberIds}
            placeholder={t('teams.members.placeholder')}
            ariaLabel={t('teams.members.assign')}
            agentBadgeLabel={t('agent')}
            size="sm"
            onChange={(nextIds) => {
              void syncTeamMembers({
                team,
                roles: model.roles,
                people: activePeople,
                nextMemberIds: nextIds,
                defaultRoleName: t('teams.members.roleName'),
                commands,
              }).then((outcome) => {
                if (outcome !== undefined) onReport(outcome, t('teams.members.updated'))
              })
            }}
          />
        </div>
        {members.length === 0 && <p className={css.caption}>{t('members.none')}</p>}
        {members.map(member => (
          <button key={member.id} type="button" className={css.escRow} onClick={() => { openPeek?.(member.id) }}>
            <PersonAvatar id={member.id} kind={member.kind} name={member.name} avatar={member.avatar} online={member.status === 'active'} size={20} />
            <span className={`${css.name} ${css.grow} ${css.trunc}`}>{member.name}</span>
            {team.owner === member.id && <Badge v="outline">{t('coordinator')}</Badge>}
          </button>
        ))}
      </section>

      {addingRole && (
        <QuickDialog
          t={t}
          kind="role"
          teams={model.teams}
          roles={model.roles}
          people={activePeople}
          defaultTeam={team.id}
          commands={commands}
          onClose={() => { setAddingRole(false) }}
          onDone={(outcome, name) => { onReport(outcome, t('role.created', { name })) }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          danger
          title={t('teams.delete.title', { name: team.name })}
          confirmLabel={t('teams.delete')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setConfirmDelete(false) }}
          onConfirm={() => {
            if (deleteBlocked) return
            const targetMerge = teamRoles.length > 0 && mergeInto !== '' ? mergeInto : undefined
            void commands.deleteTeam(team.id, targetMerge).then((outcome) => {
              onReport(outcome, t('team.deleted', { name: team.name }))
              setConfirmDelete(false)
            })
          }}
        >
          <p>{t('teams.delete.body')}</p>
          {teamRoles.length > 0 && otherTeams.length > 0 && (
            <SettingRow
              layout="stacked"
              label={t('teams.delete.merge', { count: teamRoles.length })}
              control={(
                <SelectMenu<string>
                  value={mergeInto}
                  ariaLabel={t('teams.delete.merge', { count: teamRoles.length })}
                  options={otherTeams.map(item => ({ id: item.id, label: item.name }))}
                  onChange={setMergeInto}
                />
              )}
            />
          )}
          {deleteBlocked && (
            <p className={css.err} role="alert">{t('teams.delete.hasRolesBlocked', { count: teamRoles.length })}</p>
          )}
        </ConfirmDialog>
      )}
    </>
  )
}

function VacantRole({
  t, role, model, commands, onReport, onAssign,
}: BodyProps & {
  readonly role: RoleEntity
  readonly commands: OrgController
  readonly onReport: (outcome: Outcome, done: string) => void
  readonly onAssign: (holder: string) => void
}): ReactNode {
  const team = model.teams.find(row => row.id === role.team)
  const candidates = model.people.filter(row => row.status !== 'retired' && row.roleId === undefined && row.title === undefined)
  return (
    <>
      <div className={css.phead}>
        <span className={css.pvac}><IconUserOutlineRegular size={16} /></span>
        <div className={`${css.grow} ${css.col}`}>
          <InlineText as="h3" className={`${css.ptitle} ${css.trunc}`} value={role.name} ariaLabel={t('quick.role.name')}
            onCommit={(next) => {
              const clean = next.trim()
              if (clean !== '' && clean !== role.name) void commands.updateRole(role.id, { name: clean }).then((outcome) => { onReport(outcome, t('role.updated', { name: clean })) })
            }} />
          <span className={`${css.sub} ${css.trunc}`}>{t('peek.vacant')} · {team?.name}</span>
        </div>
      </div>
      <div className={css.banner} role="status">{t('peek.vacant.note')}</div>
      <PropertyGrid>
        <PropertyRow label={t('peek.holder')}>
          <PersonPicker
            people={toPickerItems(candidates)}
            value={null}
            ariaLabel={t('peek.holder')}
            placeholder={candidates.length === 0 ? t('peek.holder.none') : t('peek.holder.choose')}
            emptyLabel={t('peek.holder.none')}
            agentBadgeLabel={t('agent')}
            size="sm"
            onChange={(holder) => { if (holder !== null) onAssign(holder) }}
          />
        </PropertyRow>
        <PropertyRow label={t('peek.team')}>
          <SelectMenu<string> quiet value={role.team} ariaLabel={t('peek.team')} options={model.teams.map(item => ({ id: item.id, label: item.name }))}
            onChange={(nextTeam) => { if (nextTeam !== role.team) void commands.updateRole(role.id, { team: nextTeam }).then((outcome) => { onReport(outcome, t('role.updated', { name: role.name })) }) }} />
        </PropertyRow>
        <PropertyRow label={t('peek.purpose')}>{role.desc === '' ? <span className={css.dim}>{t('not.set')}</span> : role.desc}</PropertyRow>
      </PropertyGrid>
    </>
  )
}
