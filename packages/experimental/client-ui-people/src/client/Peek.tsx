/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Side peek of one person, agent, or vacant role of the organization. */
import { useState, type ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import { IconEllipsisOutlineRegular, IconNetworkOutlineRegular, IconSettingsOutlineRegular, IconTrashOutlineRegular, IconUserOutlineRegular, IconWarningTriangleOutlineRegular, Toast, lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/cantilune-client-ui-slots'
import { Activity } from './Activity.tsx'
import { PurgeDialog, RestoreDialog, RetireDialog } from './Dialogs.tsx'
import { outcomeErrorText, type OrgController, type OrgModel, type Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import { AgentProfile } from './Profile.tsx'
import type { Duty, PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { AgentAvatar, Avatar, Badge, Button, Dropdown, IconButton, InlineText, KeyHintBar, PropertyGrid, PropertyRow, SelectMenu, Switch, TextField } = lab
const CADENCES = ['daily', 'weekly', 'monthly', 'event'] as const
const MessageIcon: lab.LabIcon = ({ size = 16 }) => <MessageSquare size={size} strokeWidth={1.5} aria-hidden="true" />

/** Id prefix that selects a vacant role instead of a person. */
export const ROLE_PEEK_PREFIX = 'role:'

interface PersonNavigationProps {
  readonly locale?: string | undefined
  /** Navigate to the Messages panel. */
  readonly openMessages?: (() => void) | undefined
  /** Navigate to the Inbox panel. */
  readonly openInbox?: (() => void) | undefined
  /** Launch Swarm session or Observatory view for this Org member/agent. */
  readonly launchSwarm?: ((detail: { readonly mode: 'session' | 'observatory'; readonly teamId?: string; readonly agentIds?: readonly string[] }) => void) | undefined
}

/** Notice payload displayed by {@link PeopleOutcomeToast}. */
export interface PeopleNotice {
  readonly text: string
  readonly tone: 'success' | 'danger'
  readonly undo?: (() => Promise<Outcome>) | undefined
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

type Dialog = 'profile' | 'retire' | 'restore' | 'purge'

/**
 * Peek body of an entity the organization page opened.
 * @param props - copy, the entity id, the commands, and the model hook.
 * @returns the person, agent, or vacant-role detail, or a notice when it no longer exists.
 */
export function PersonPeek({ t, id, commands, useModel, locale, openMessages, openInbox, launchSwarm }: PersonPeekProps): ReactNode {
  const model = useModel(state => state)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [notice, setNotice] = useState<{ readonly text: string; readonly tone: 'success' | 'danger'; readonly undo?: (() => Promise<Outcome>) | undefined } | null>(null)
  const report = (outcome: Outcome, done: string): void => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: outcomeErrorText(outcome, t), tone: 'danger' })
  }
  const named = (outcome: Outcome, text: string): void => { report(outcome, text) }
  let body: ReactNode
  const role = id.startsWith(ROLE_PEEK_PREFIX) ? model.roles.find(row => row.id === id.slice(ROLE_PEEK_PREFIX.length)) : undefined
  const person = model.people.find(row => row.id === id)
  if (role !== undefined) {
    body = <VacantRole t={t} role={role} model={model} commands={commands} onReport={report} onAssign={(holder) => { void commands.assign(role.id, holder).then((outcome) => { report(outcome, t('peek.assigned')) }) }} />
  } else if (person === undefined) {
    body = <p className={css.caption}>{t('peek.gone')}</p>
  } else {
    const mine = model.roles.find(row => row.id === person.roleId)
    const team = model.teams.find(row => row.id === mine?.team)
    body = person.kind === 'agent'
      ? <AgentBody t={t} agent={person} role={mine} team={team} commands={commands} model={model} locale={locale} openMessages={openMessages} openInbox={openInbox} launchSwarm={launchSwarm} onOpen={setDialog} onReport={report} />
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
            plugins={model.plugins ?? []}
            locale={locale}
            openInbox={openInbox}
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
    if (dialog === 'restore') body = <>{body}<RestoreDialog t={t} agent={person} commands={commands} onClose={() => { setDialog(null) }} onDone={(outcome, name) => { named(outcome, t('restored.done', { name })) }} /></>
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
  t, agent, role, team, commands, model, locale, openMessages, openInbox, launchSwarm, onOpen, onReport,
}: BodyProps & PersonNavigationProps & {
  readonly agent: PersonEntity
  readonly role: RoleEntity | undefined
  readonly team: TeamEntity | undefined
  readonly commands: OrgController
  readonly onOpen: (dialog: Dialog) => void
  readonly onReport: (outcome: Outcome, done: string) => void
}): ReactNode {
  const retired = agent.status === 'retired'
  const waiting = agent.waiting ?? []
  const state = agentStateLabel(t, agent)
  const creatorId = agent.by ?? agent.createdBy
  const creator = creatorId === undefined ? undefined : model.people.find(row => row.id === creatorId)
  const duties = agent.duties ?? []
  const [dutyText, setDutyText] = useState('')
  const [dutyCadence, setDutyCadence] = useState<(typeof CADENCES)[number]>('daily')
  const saveDuties = (next: readonly Duty[]): void => { void commands.updateAgent(agent.id, { duties: next }).then((outcome) => { onReport(outcome, t('duties.saved')) }) }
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
  return (
    <>
      <div className={css.phead}>
        <AgentAvatar agentId={agent.id} name={agent.name} size={40} live />
        <div className={`${css.grow} ${css.col}`}>
          <h3 className={`${css.ptitle} ${css.trunc}`}>{agent.name}</h3>
          <span className={`${css.sub} ${css.trunc}`}>{role === undefined ? t('role.none') : `${role.name} · ${team?.name ?? ''}`}</span>
        </div>
        {retired && <Badge v="outline">{t('retired.badge')}</Badge>}
      </div>
      {agent.about !== undefined && <p className={css.sub}>{agent.about}</p>}
      <PropertyGrid>
        <PropertyRow label={t('peek.state')}>
          <span className={css.line}>{state.waiting && <span className={css.waitDot} aria-hidden />}{state.label}</span>
        </PropertyRow>
        <PropertyRow label={t('peek.role')}>{role?.name ?? <span className={css.dim}>{t('none')}</span>}</PropertyRow>
        <PropertyRow label={t('peek.team')}>{team === undefined ? <span className={css.dim}>{t('none')}</span> : <span className={css.line}><span className={css.tdot} data-cat={Math.max(0, model.teams.indexOf(team)) % 6} />{team.name}</span>}</PropertyRow>
        <PropertyRow label={t('peek.model')}>{agent.model ?? model.defaultModel ?? <span className={css.dim}>{t('not.set')}</span>}</PropertyRow>
        <PropertyRow label={t('peek.autonomy')}>
          {agent.autonomy === 'full' ? t('autonomy.full') : agent.autonomy === 'ask' ? t('autonomy.ask') : t('autonomy.auto')}
          {(agent.autonomy ?? null) === null && <span className={css.dim}> · {t('peek.default')}</span>}
        </PropertyRow>
        {creatorId !== undefined && <PropertyRow label={t('peek.createdBy')}>{creator?.name ?? creatorId}</PropertyRow>}
      </PropertyGrid>
      <div className={css.actions}>
        {!retired && <Button size="sm" v="secondary" icon={IconNetworkOutlineRegular} onClick={() => { dispatchSwarm('session') }}>{t('peek.runSwarm')}</Button>}
        {!retired && <Button size="sm" onClick={() => { dispatchSwarm('observatory') }}>{t('peek.swarmView')}</Button>}
        {!retired && <Button size="sm" v="secondary" icon={MessageIcon} onClick={() => { openMessages?.() }}>{t('peek.message')}</Button>}
        {!retired && <Button size="sm" icon={IconSettingsOutlineRegular} onClick={() => { onOpen('profile') }}>{t('configure')}</Button>}
        <Dropdown width={220} trigger={p => <Button size="sm" icon={IconEllipsisOutlineRegular} aria-label={t('more')} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} />}>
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
      </div>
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
        <h4 className={css.pheading}>{t('duties')}</h4>
        {duties.length === 0 && <p className={css.caption}>{t('duties.none')}</p>}
        {duties.map(duty => (
          <div key={duty.id} className={css.duty}>
            {!retired && <Switch checked={duty.on} label={t('duty.on')} onChange={(on) => { saveDuties(duties.map(row => row.id === duty.id ? { ...row, on } : row)) }} />}
            <span className={`${css.sub} ${css.grow}`}>{duty.text}</span>
            <span className={css.caption}>{t(`cadence.${duty.cadence as 'daily'}`)}</span>
            {!retired && <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('duty.remove')} onClick={() => { saveDuties(duties.filter(row => row.id !== duty.id)) }} />}
          </div>
        ))}
        {!retired && (
          <div className={css.duty}>
            <TextField value={dutyText} onChange={setDutyText} placeholder={t('duty.placeholder')} size="sm" />
            <SelectMenu<(typeof CADENCES)[number]> quiet value={dutyCadence} ariaLabel={t('duties')} options={CADENCES.map(id => ({ id, label: t(`cadence.${id}`) }))} onChange={setDutyCadence} />
            <Button size="sm" disabled={dutyText.trim() === ''} onClick={() => { saveDuties([...duties, { id: `d${Date.now().toString(36)}`, text: dutyText.trim(), cadence: dutyCadence, on: true }]); setDutyText('') }}>{t('duty.add')}</Button>
          </div>
        )}
      </section>
      <section className={css.psec}>
        <h4 className={css.pheading}>{t('org.changes')}</h4>
        <Activity t={t} commands={commands} people={model.people} locale={locale} openInbox={openInbox} entityId={agent.id} compact onNotice={onReport} />
      </section>
    </>
  )
}

function HumanBody({ t, person, role, model, openMessages, openInbox }: BodyProps & { readonly person: PersonEntity; readonly role: RoleEntity | undefined; readonly openMessages?: (() => void) | undefined; readonly openInbox?: (() => void) | undefined }): ReactNode {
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
  return (
    <>
      <div className={css.phead}>
        <Avatar kind="human" name={person.name} size={40} />
        <div className={`${css.grow} ${css.col}`}>
          <h3 className={`${css.ptitle} ${css.trunc}`}>{person.name}</h3>
          <span className={`${css.sub} ${css.trunc}`}>{person.title ?? role?.name ?? (person.status === 'invited' ? t('invited.roster') : '')}</span>
        </div>
      </div>
      <div className={css.actions}>
        <Button size="sm" v="secondary" icon={MessageIcon} onClick={() => { openMessages?.() }}>{t('peek.message')}</Button>
        <Dropdown width={200} trigger={p => <Button size="sm" icon={IconEllipsisOutlineRegular} aria-label={t('more')} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} />}>
          {close => <button type="button" className={css.menuItem} role="menuitem" onClick={() => { close(); openMessages?.() }}>{t('peek.message')}</button>}
        </Dropdown>
      </div>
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
              <AgentAvatar agentId={item.from.id} name={item.from.name} size={20} />
              <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.from.name}: {item.title}</span>
              <span className={css.caption}>{t('activity.decideInInbox')}</span>
            </button>
          ))}
        </section>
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
          <SelectMenu<string> quiet value="" searchable ariaLabel={t('peek.holder')} placeholder={candidates.length === 0 ? t('peek.holder.none') : t('peek.holder.choose')}
            options={candidates.map(person => ({ id: person.id, label: person.name, art: <Avatar kind={person.kind} name={person.name} size={20} /> }))} onChange={onAssign} />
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
