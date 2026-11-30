/** Dialogs of the organization page: New agent, Retire, Restore, and Delete permanently. */
import { useState, type ReactNode } from 'react'
import { ConfirmDialog, Dialog, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { OrgController, Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import type { PersonEntity, RoleEntity } from './types.ts'
import css from './Org.module.css'

const { Avatar, Button, SelectMenu, SettingRow, TextField } = lab

const NAME_MAX = 40

/** Props of {@link NewAgentDialog}. */
export interface NewAgentDialogProps {
  readonly t: PeopleT
  readonly roles: readonly RoleEntity[]
  /** Model route the model field starts with. */
  readonly model: string
  readonly commands: OrgController
  readonly onClose: () => void
  /** Called with the outcome; the dialog closes only after a success. */
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Create an agent: name, about, model, an optional vacant role, and its autonomy.
 * @param props - copy, the vacant roles, the default model, and the callbacks.
 * @returns the dialog.
 */
export function NewAgentDialog({ t, roles, model, commands, onClose, onDone }: NewAgentDialogProps): ReactNode {
  const [name, setName] = useState('')
  const [about, setAbout] = useState('')
  const [route, setRoute] = useState(model)
  const [roleId, setRoleId] = useState('')
  const [autonomy, setAutonomy] = useState<'' | 'ask' | 'full'>('')
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = (): void => {
    if (name.trim() === '' || route.trim() === '') { setMissing(true); return }
    setBusy(true)
    void commands.createAgent({ name: name.trim(), model: route.trim(), about: about.trim(), duties: [], ...roleId === '' ? {} : { roleId }, ...autonomy === '' ? {} : { autonomy } }).then((outcome) => {
      setBusy(false)
      onDone(outcome, name.trim())
      if (outcome.ok) onClose()
    })
  }
  const required = missing ? t('newagent.required') : undefined
  return (
    <Dialog title={t('newagent.title')} description={t('newagent.desc')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" disabled={busy} onClick={submit}>{t('newagent.create')}</Button></>}>
      <div className={css.form}>
        <TextField label={t('newagent.name')} value={name} onChange={setName} maxLength={NAME_MAX} autoFocus error={name.trim() === '' ? required : undefined} />
        <TextField label={t('newagent.about')} value={about} onChange={setAbout} multiline rows={2} optional />
        <TextField label={t('newagent.model')} value={route} onChange={setRoute} mono error={route.trim() === '' ? required : undefined} />
        <SettingRow layout="stacked" label={t('newagent.role')} control={
          <SelectMenu<string> value={roleId} ariaLabel={t('newagent.role')} options={[{ id: '', label: t('newagent.role.none') }, ...roles.map(role => ({ id: role.id, label: role.name }))]} onChange={setRoleId} />} />
        <SettingRow layout="stacked" label={t('newagent.autonomy')} control={
          <SelectMenu<'' | 'ask' | 'full'> value={autonomy} ariaLabel={t('newagent.autonomy')} options={[
            { id: '', label: t('newagent.autonomy.default') }, { id: 'ask', label: t('autonomy.ask'), sub: t('autonomy.hint.ask') }, { id: 'full', label: t('autonomy.full'), sub: t('autonomy.hint.full') },
          ]} onChange={setAutonomy} />} />
      </div>
    </Dialog>
  )
}

/** Props of {@link RetireDialog}. */
export interface RetireDialogProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  /** People who can receive the agent's objectives. */
  readonly receivers: readonly PersonEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Retire an agent. An `in-use` refusal turns the dialog into the "Stop and retire" confirmation.
 * @param props - copy, the agent, the receivers, and the callbacks.
 * @returns the dialog.
 */
export function RetireDialog({ t, agent, receivers, commands, onClose, onDone }: RetireDialogProps): ReactNode {
  const [to, setTo] = useState('')
  const [inUse, setInUse] = useState<readonly string[] | undefined>()
  const run = (force: boolean): void => {
    void commands.retire(agent.id, to === '' ? null : to, force).then((outcome) => {
      if (!outcome.ok && 'bindings' in outcome) { setInUse(outcome.bindings); return }
      onDone(outcome, agent.name)
      onClose()
    })
  }
  return (
    <ConfirmDialog title={inUse === undefined ? t('retire.title', { name: agent.name }) : t('inuse.title')} confirmLabel={inUse === undefined ? t('retire.confirm') : t('retire.force')}
      cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose} onConfirm={() => { run(inUse !== undefined) }}>
      {inUse === undefined ? (
        <>
          <p>{t('retire.body')}</p>
          <SettingRow label={t('retire.hand')} control={
            <SelectMenu<string> quiet value={to} searchable ariaLabel={t('retire.hand')} options={[{ id: '', label: t('retire.hand.none') }, ...receivers.map(person => ({ id: person.id, label: person.name, art: <Avatar kind={person.kind} name={person.name} size={20} /> }))]} onChange={setTo} />} />
          <p className={css.caption}>{t('retire.later')}</p>
        </>
      ) : (
        <>
          <p>{t('inuse.lead')}</p>
          <ul className={css.conseq}>{inUse.map(line => <li key={line}>{line}</li>)}</ul>
        </>
      )}
    </ConfirmDialog>
  )
}

/** Props of {@link RestoreDialog}. */
export interface RestoreDialogProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Restore a retired agent and state which configuration returns.
 * @param props - copy, the agent, and the callbacks.
 * @returns the dialog.
 */
export function RestoreDialog({ t, agent, commands, onClose, onDone }: RestoreDialogProps): ReactNode {
  const levels = Object.values(agent.perms ?? {})
  const write = levels.filter(level => level === 'write' || level === 'ask').length
  const read = levels.filter(level => level === 'read').length
  const duties = agent.duties?.length ?? 0
  return (
    <ConfirmDialog danger={false} title={t('restore.title', { name: agent.name })} confirmLabel={t('restore.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      onConfirm={() => { void commands.restore(agent.id).then((outcome) => { onDone(outcome, agent.name); onClose() }) }}>
      <p>{t('restore.lead')}</p>
      <ul className={css.conseq}>
        <li>{t('restore.line1', { autonomy: agent.autonomy === 'full' ? t('autonomy.full') : t('autonomy.ask'), write, read })}</li>
        <li>{t('restore.line2', { duties })}</li>
        <li>{t('restore.line3')}</li>
      </ul>
    </ConfirmDialog>
  )
}

/** Props of {@link PurgeDialog}. */
export interface PurgeDialogProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Delete a retired agent permanently.
 * @param props - copy, the agent, and the callbacks.
 * @returns the dialog.
 */
export function PurgeDialog({ t, agent, commands, onClose, onDone }: PurgeDialogProps): ReactNode {
  return (
    <ConfirmDialog title={t('forever.title', { name: agent.name })} confirmLabel={t('forever.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      onConfirm={() => { void commands.purge(agent.id).then((outcome) => { onDone(outcome, agent.name); onClose() }) }}>
      <p>{t('forever.body')}</p>
    </ConfirmDialog>
  )
}
