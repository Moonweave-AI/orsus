/** Dialogs of the organization page: New agent, Retire, Restore, and Delete permanently. */
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { ConfirmDialog, Dialog, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { OrgController, Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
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

const EMAIL = /^\S+@\S+\.\S+$/

interface BigFieldProps {
  readonly label: string
  readonly placeholder: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly maxLength?: number
  readonly error: string | undefined
  readonly onEnter: () => void
}

/** One large borderless text field, as the lab's quick-create dialogs show it. */
function BigField({ label, placeholder, value, onChange, maxLength, error, onEnter }: BigFieldProps): ReactNode {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => { if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) onEnter() }
  return (
    <>
      <input className={css.bigInput} aria-label={label} aria-invalid={error !== undefined || undefined}
        placeholder={placeholder} value={value} maxLength={maxLength} autoFocus
        onChange={(event) => { onChange(event.target.value) }} onKeyDown={onKeyDown} />
      {error !== undefined && <p className={css.err} role="alert">{error}</p>}
    </>
  )
}

/** Props of {@link QuickDialog}. */
export interface QuickDialogProps {
  readonly t: PeopleT
  readonly kind: 'role' | 'team'
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  /** Active members and agents that can coordinate a team. */
  readonly people: readonly PersonEntity[]
  /** Team the role dialog starts with. */
  readonly defaultTeam?: string
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Create a role in a team, or a team with a coordinator.
 * @param props - copy, the kind, the existing teams, roles, and people, and the callbacks.
 * @returns the dialog.
 */
export function QuickDialog({ t, kind, teams, roles, people, defaultTeam, commands, onClose, onDone }: QuickDialogProps): ReactNode {
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [team, setTeam] = useState(defaultTeam ?? teams[0]?.id ?? '')
  const [owner, setOwner] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const lower = name.trim().toLowerCase()
  const taken = kind === 'role' ? roles.some(role => role.team === team && role.name.toLowerCase() === lower) : teams.some(item => item.name.toLowerCase() === lower)
  const problem = lower === '' ? t('quick.required') : taken ? t(kind === 'role' ? 'quick.role.dup' : 'quick.team.dup') : undefined
  const submit = (): void => {
    if (problem !== undefined || (kind === 'role' && team === '')) { setShown(true); return }
    setBusy(true)
    const run = kind === 'role'
      ? commands.createRole({ name: name.trim(), team, ...desc.trim() === '' ? {} : { desc: desc.trim() } })
      : commands.createTeam({ name: name.trim(), ...owner === '' ? {} : { owner } })
    void run.then((outcome) => {
      setBusy(false)
      onDone(outcome, name.trim())
      if (outcome.ok) onClose()
    })
  }
  return (
    <Dialog title={t(`quick.${kind}.title`)} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" kbd="⌘↵" disabled={busy} onClick={submit}>{t(`quick.${kind}.create`)}</Button></>}>
      <div className={css.form}>
        <BigField label={t(`quick.${kind}.name`)} placeholder={t(`quick.${kind}.ph`)} value={name} onChange={setName} maxLength={NAME_MAX} error={shown ? problem : undefined} onEnter={submit} />
        {kind === 'role' && <TextField label={t('quick.role.desc')} placeholder={t('quick.role.desc.ph')} value={desc} onChange={setDesc} multiline rows={2} optional />}
        {kind === 'role' && <SettingRow layout="stacked" label={t('quick.team')} control={
          <SelectMenu<string> value={team} ariaLabel={t('quick.team')} options={teams.map(item => ({ id: item.id, label: item.name }))} onChange={setTeam} />} />}
        {kind === 'team' && <SettingRow layout="stacked" label={t('quick.team.coordinator')} control={
          <SelectMenu<string> value={owner} searchable ariaLabel={t('quick.team.coordinator')} options={[{ id: '', label: t('newagent.role.none') }, ...people.map(person => ({ id: person.id, label: person.name, art: <Avatar kind={person.kind} name={person.name} size={16} /> }))]} onChange={setOwner} />} />}
        <p className={css.note}>{t(`quick.${kind}.note`)}</p>
      </div>
    </Dialog>
  )
}

/** Props of {@link InviteDialog}. */
export interface InviteDialogProps {
  readonly t: PeopleT
  /** Emails already invited or registered, lower-case. */
  readonly known: ReadonlySet<string>
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

const passwordOf = (value: JsonValue): string => (typeof value === 'object' && value !== null && !Array.isArray(value) && typeof value['tempPassword'] === 'string' ? value['tempPassword'] : '')

/**
 * Invite people by email, then show each one-time temporary password for the inviter to pass on.
 * @param props - copy, the known emails, and the callbacks.
 * @returns the dialog.
 */
export function InviteDialog({ t, known, commands, onClose, onDone }: InviteDialogProps): ReactNode {
  const [text, setText] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issued, setIssued] = useState<readonly { readonly email: string; readonly password: string }[] | undefined>()
  const emails = text.split(/[\s,]+/).filter(Boolean)
  const bad = emails.find(email => !EMAIL.test(email))
  const dup = emails.find(email => known.has(email.toLowerCase()))
  const problem = emails.length === 0 ? t('quick.required') : bad !== undefined ? t('quick.invite.bad', { email: bad }) : dup !== undefined ? t('quick.invite.dup', { email: dup }) : undefined
  const submit = (): void => {
    if (problem !== undefined) { setShown(true); return }
    setBusy(true)
    void (async () => {
      const rows: { email: string; password: string }[] = []
      for (const email of emails) {
        const outcome = await commands.invite(email)
        if (!outcome.ok) { onDone(outcome, email); break }
        rows.push({ email, password: passwordOf(outcome.value) })
      }
      setBusy(false)
      if (rows.length === 0) return
      onDone({ ok: true, value: null }, t('quick.invite.title'))
      setIssued(rows)
    })()
  }
  if (issued !== undefined) {
    return (
      <Dialog title={t('quick.invite.title')} description={t('quick.invite.done')} size="md" closeLabel={t('close')} onClose={onClose} footer={<Button v="primary" onClick={onClose}>{t('quick.invite.close')}</Button>}>
        <ul className={css.conseq}>{issued.map(row => <li key={row.email}>{row.email} · <code>{row.password}</code></li>)}</ul>
      </Dialog>
    )
  }
  return (
    <Dialog title={t('quick.invite.title')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" kbd="⌘↵" disabled={busy} onClick={submit}>{t('quick.invite.create')}</Button></>}>
      <div className={css.form}>
        <BigField label={t('quick.invite.email')} placeholder={t('quick.invite.ph')} value={text} onChange={setText} error={shown ? problem : undefined} onEnter={submit} />
        <p className={css.note}>{t('quick.invite.note')}</p>
      </div>
    </Dialog>
  )
}
