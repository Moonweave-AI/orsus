/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Side peek of one person, agent, or vacant role of the organization. */
import { useState, type ReactNode } from 'react'
import { IconEllipsisOutlineRegular, IconSettingsOutlineRegular, IconUserOutlineRegular, Toast, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import { Activity } from './Activity.tsx'
import { PurgeDialog, RestoreDialog, RetireDialog } from './Dialogs.tsx'
import type { OrgController, OrgModel, Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import { AgentProfile } from './Profile.tsx'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { Avatar, Badge, Button, Dropdown, PropertyGrid, PropertyRow, SelectMenu } = lab

/** Id prefix that selects a vacant role instead of a person. */
export const ROLE_PEEK_PREFIX = 'role:'

/** Props of {@link PersonPeek}; the renderer binds `useModel` from the `hooks` compartment. */
export interface PersonPeekProps {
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
export function PersonPeek({ t, id, commands, useModel }: PersonPeekProps): ReactNode {
  const model = useModel(state => state)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [notice, setNotice] = useState<{ readonly text: string; readonly undo?: (() => Promise<Outcome>) | undefined } | null>(null)
  const report = (outcome: Outcome, done: string): void => {
    if (outcome.ok) setNotice({ text: done, undo: outcome.undo })
    else setNotice({ text: t(outcome.key) })
  }
  const named = (outcome: Outcome, text: string): void => { report(outcome, text) }
  let body: ReactNode
  const role = id.startsWith(ROLE_PEEK_PREFIX) ? model.roles.find(row => row.id === id.slice(ROLE_PEEK_PREFIX.length)) : undefined
  const person = model.people.find(row => row.id === id)
  if (role !== undefined) body = <VacantRole t={t} role={role} model={model} onAssign={(holder) => { void commands.assign(role.id, holder).then((outcome) => { report(outcome, t('peek.assigned')) }) }} />
  else if (person === undefined) body = <p className={css.caption}>{t('peek.gone')}</p>
  else {
    const mine = model.roles.find(row => row.id === person.roleId)
    const team = model.teams.find(row => row.id === mine?.team)
    body = person.kind === 'agent'
      ? <AgentBody t={t} agent={person} role={mine} team={team} commands={commands} model={model} onOpen={setDialog} />
      : <HumanBody t={t} person={person} role={mine} model={model} />
    if (dialog === 'profile' && person.kind === 'agent') {
      body = <>{body}<AgentProfile t={t} agent={person} people={model.people} allowances={model.allowances} commands={commands} onClose={() => { setDialog(null) }} onDone={report} /></>
    }
    if (dialog === 'retire') body = <>{body}<RetireDialog t={t} agent={person} receivers={model.people.filter(row => row.status === 'active' && row.id !== person.id)} commands={commands} onClose={() => { setDialog(null) }} onDone={(outcome, name) => { named(outcome, t('retired.done', { name })) }} /></>
    if (dialog === 'restore') body = <>{body}<RestoreDialog t={t} agent={person} commands={commands} onClose={() => { setDialog(null) }} onDone={(outcome, name) => { named(outcome, t('restored.done', { name })) }} /></>
    if (dialog === 'purge') body = <>{body}<PurgeDialog t={t} agent={person} commands={commands} onClose={() => { setDialog(null) }} onDone={(outcome, name) => { named(outcome, t('forever.done', { name })) }} /></>
  }
  return (
    <div className={css.peek}>
      {body}
      {notice !== null && <Toast text={notice.text} tone="success" {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }} onDone={() => { setNotice(null) }} />}
    </div>
  )
}

interface BodyProps { readonly t: PeopleT; readonly model: OrgModel }

function AgentBody({ t, agent, role, team, commands, model, onOpen }: BodyProps & { readonly agent: PersonEntity; readonly role: RoleEntity | undefined; readonly team: TeamEntity | undefined; readonly commands: OrgController; readonly onOpen: (dialog: Dialog) => void }): ReactNode {
  const retired = agent.status === 'retired'
  return (
    <>
      <div className={css.phead}>
        <Avatar kind="agent" name={agent.name} size={40} />
        <div className={`${css.grow} ${css.col}`}>
          <h3 className={`${css.ptitle} ${css.trunc}`}>{agent.name}</h3>
          <span className={`${css.sub} ${css.trunc}`}>{role === undefined ? t('role.none') : `${role.name} · ${team?.name ?? ''}`}</span>
        </div>
        {retired && <Badge v="outline">{t('retired.badge')}</Badge>}
      </div>
      {agent.about !== undefined && <p className={css.sub}>{agent.about}</p>}
      <PropertyGrid>
        <PropertyRow label={t('peek.state')}>{retired ? t('retired.badge') : agent.paused === true ? t('state.paused') : t('state.idle')}</PropertyRow>
        <PropertyRow label={t('peek.role')}>{role?.name ?? <span className={css.dim}>{t('none')}</span>}</PropertyRow>
        <PropertyRow label={t('peek.team')}>{team === undefined ? <span className={css.dim}>{t('none')}</span> : <span className={css.line}><span className={css.tdot} data-cat={Math.max(0, model.teams.indexOf(team)) % 6} />{team.name}</span>}</PropertyRow>
        <PropertyRow label={t('peek.model')}>{agent.model}</PropertyRow>
        <PropertyRow label={t('peek.autonomy')}>{agent.autonomy === 'full' ? t('autonomy.full') : t('autonomy.ask')}{(agent.autonomy ?? null) === null && <span className={css.dim}> · {t('peek.default')}</span>}</PropertyRow>
      </PropertyGrid>
      <div className={css.actions}>
        {!retired && <Button size="sm" icon={IconSettingsOutlineRegular} onClick={() => { onOpen('profile') }}>{t('configure')}</Button>}
        <Dropdown width={220} trigger={p => <Button size="sm" icon={IconEllipsisOutlineRegular} aria-label={t('more')} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']} />}>
          {retired ? (<>
            <button type="button" className={css.menuItem} role="menuitem" onClick={() => { onOpen('restore') }}>{t('restore')}</button>
            <button type="button" className={`${css.menuItem} ${css.danger}`} role="menuitem" onClick={() => { onOpen('purge') }}>{t('delete.forever')}</button>
          </>) : <button type="button" className={`${css.menuItem} ${css.danger}`} role="menuitem" onClick={() => { onOpen('retire') }}>{t('retire')}</button>}
        </Dropdown>
      </div>
      <section className={css.psec}>
        <h4 className={css.pheading}>{t('duties')}</h4>
        {(() => {
          const duties = agent.duties ?? []
          return duties.length === 0 ? <p className={css.caption}>{t('duties.none')}</p> : duties.map(duty => (
            <div key={duty.id} className={css.duty}><span className={`${css.sub} ${css.grow}`}>{duty.text}</span><span className={css.caption}>{t(`cadence.${duty.cadence as 'daily'}`)}</span></div>
          ))
        })()}
      </section>
      <section className={css.psec}>
        <h4 className={css.pheading}>{t('org.changes')}</h4>
        <Activity t={t} commands={commands} people={model.people} entityId={agent.id} compact />
      </section>
    </>
  )
}

function HumanBody({ t, person, role, model }: BodyProps & { readonly person: PersonEntity; readonly role: RoleEntity | undefined }): ReactNode {
  const owns = model.teams.filter(team => team.owner === person.id).map(team => team.name)
  return (
    <>
      <div className={css.phead}>
        <Avatar kind="human" name={person.name} size={40} />
        <div className={`${css.grow} ${css.col}`}>
          <h3 className={`${css.ptitle} ${css.trunc}`}>{person.name}</h3>
          <span className={`${css.sub} ${css.trunc}`}>{person.title ?? role?.name ?? (person.status === 'invited' ? t('invited.roster') : '')}</span>
        </div>
      </div>
      <PropertyGrid>
        {person.email !== undefined && <PropertyRow label={t('peek.email')}>{person.email}</PropertyRow>}
        <PropertyRow label={t('peek.owns')}>{owns.length === 0 ? <span className={css.dim}>{t('none')}</span> : owns.join(t('list.sep'))}</PropertyRow>
        <PropertyRow label={t('peek.state')}>{person.status === 'invited' ? t('state.none') : t('state.online')}</PropertyRow>
      </PropertyGrid>
    </>
  )
}

function VacantRole({ t, role, model, onAssign }: BodyProps & { readonly role: RoleEntity; readonly onAssign: (holder: string) => void }): ReactNode {
  const team = model.teams.find(row => row.id === role.team)
  const candidates = model.people.filter(row => row.status !== 'retired' && row.roleId === undefined && row.title === undefined)
  return (
    <>
      <div className={css.phead}>
        <span className={css.pvac}><IconUserOutlineRegular size={16} /></span>
        <div className={`${css.grow} ${css.col}`}>
          <h3 className={`${css.ptitle} ${css.trunc}`}>{role.name}</h3>
          <span className={`${css.sub} ${css.trunc}`}>{t('peek.vacant')} · {team?.name}</span>
        </div>
      </div>
      <div className={css.banner} role="status">{t('peek.vacant.note')}</div>
      <PropertyGrid>
        <PropertyRow label={t('peek.holder')}>
          <SelectMenu<string> quiet value="" searchable ariaLabel={t('peek.holder')} placeholder={candidates.length === 0 ? t('peek.holder.none') : t('peek.holder.choose')}
            options={candidates.map(person => ({ id: person.id, label: person.name, art: <Avatar kind={person.kind} name={person.name} size={20} /> }))} onChange={onAssign} />
        </PropertyRow>
        <PropertyRow label={t('peek.team')}>{team?.name}</PropertyRow>
        <PropertyRow label={t('peek.purpose')}>{role.desc === '' ? <span className={css.dim}>{t('not.set')}</span> : role.desc}</PropertyRow>
      </PropertyGrid>
    </>
  )
}
