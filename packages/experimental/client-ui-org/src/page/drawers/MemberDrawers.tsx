/** Member drawer and invitation: Space membership next to the member's organization roles. */

import { useState, type ReactNode } from 'react'
import { Button, writeClipboard } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceMemberEntry, SpaceMemberRole } from '@moonweaveai/dsh-client-ui-space/client'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { OrgModel, OrgPerson } from '../model.ts'
import { CommandFailure, useCommand, useDraft, type OrgCommand, type OrgDrawerProps } from './shared.tsx'
import css from '../Org.module.css'

function RoleOptions({ model, value, onChange, label, empty, disabled }: {
  readonly model: OrgModel
  readonly value: string
  readonly onChange: (roleId: string) => void
  readonly label: string
  readonly empty: string
  readonly disabled: boolean
}): ReactNode {
  return <label className={css.field}><span>{label}</span>
    <select value={value} disabled={disabled} onChange={(event) => { onChange(event.target.value) }}>
      <option value="">{empty}</option>
      {model.roles.filter(role => !role.filled && !role.archived)
        .map(role => <option key={role.id} value={role.id}>{role.name} · {role.teamName}</option>)}
    </select>
  </label>
}

/** Failure of a refused Space command, preferring the Host's message. */
function refused(members: OrgDrawerProps['members']): OrgCommand['failure'] {
  const message = members.getSnapshot().error
  return message === null ? { key: 'member.actionFailed' } : { message }
}

function OrgRoles({ person, model, chartReady, t, write, show }: OrgDrawerProps & {
  readonly person: OrgPerson
  readonly model: OrgModel
  readonly chartReady: boolean
}): ReactNode {
  const command = useCommand()
  const [roleId, setRoleId] = useState('')
  const change = (run: Parameters<OrgDrawerProps['write']>[0], done: () => void): void => {
    command.run(async () => {
      const outcome = await write(run)
      if (outcome.status === 'failed') return { key: outcome.key }
      if (outcome.status === 'done') done()
      return undefined
    })
  }
  const vacant = model.roles.find(role => role.id === roleId && !role.filled && !role.archived)
  return <section className={css.section}>
    <h3>{t('member.orgRoles')}</h3>
    {person.roles.length === 0 ? <p className={css.muted}>{t('member.noOrgRole')}</p> : <ul>
      {person.roles.map(held => <li key={held.roleId} className={css.row}>
        <button type="button" className={css.link} onClick={() => { show({ type: 'role', id: held.roleId }) }}>
          {held.role} · {held.team}
        </button>
        {chartReady && <Button size="sm" variant="ghost" disabled={command.busy}
          aria-label={t('member.unassign', { role: held.role })}
          onClick={() => { change((port, signal) => port.endAssignment({ roleId: held.roleId }, signal), () => {}) }}>
          {t('role.unassign')}
        </Button>}
      </li>)}
    </ul>}
    {chartReady && <>
      <RoleOptions model={model} value={vacant?.id ?? ''} onChange={setRoleId} label={t('member.assignVacant')}
        empty={t('member.chooseRole')} disabled={command.busy} />
      <div><Button size="sm" variant="outline" disabled={command.busy || vacant === undefined} onClick={() => {
        if (vacant === undefined) return
        change((port, signal) => port.assign({ roleId: vacant.id, member: { kind: person.kind, id: person.id } }, signal),
          () => { setRoleId('') })
      }}>{t('role.assign')}</Button></div>
    </>}
    <CommandFailure command={command} t={t} />
  </section>
}

function Description({ member, t, members, drafts }: OrgDrawerProps & { readonly member: SpaceMemberEntry }): ReactNode {
  const [draft, setDraft] = useDraft(drafts, `member-description:${member.principalId}`)
  const command = useCommand()
  const [saved, setSaved] = useState(false)
  const text = draft?.['text'] ?? member.roleDescription
  const expected = draft?.['expected'] ?? member.roleDescription
  const conflict = expected !== member.roleDescription && text !== member.roleDescription
  const submit = (): void => {
    setSaved(false)
    command.run(async () => {
      const result = await members.saveDescription(member.principalId, text, expected)
      if (result.status === 'conflict') return { key: 'member.descriptionConflict' }
      if (result.status === 'failed') return refused(members)
      setDraft(undefined)
      setSaved(true)
      return undefined
    })
  }
  return <section className={css.section}>
    <label className={css.field}><span>{t('member.description')}</span>
      <textarea value={text} maxLength={4000} disabled={command.busy}
        onChange={(event) => { setSaved(false); setDraft({ text: event.target.value, expected }) }} />
    </label>
    {conflict && <>
      <p className={css.error} role="alert">{t('member.descriptionConflict')}</p>
      <p>{t('member.descriptionCurrent', { text: member.roleDescription })}</p>
      <div><Button size="sm" variant="outline" onClick={() => { setDraft({ text, expected: member.roleDescription }) }}>
        {t('member.descriptionKeep')}
      </Button></div>
    </>}
    {!conflict && <CommandFailure command={command} t={t} />}
    {saved && <p role="status">{t('member.descriptionSaved')}</p>}
    <div><Button size="sm" variant="outline" disabled={command.busy || conflict || text === member.roleDescription}
      onClick={submit}>{t('form.save')}</Button></div>
  </section>
}

/**
 * Show and manage one Space member.
 * @param props - drawer services, the merged organization, and the member.
 * @returns the member drawer.
 */
export function MemberDrawer(props: OrgDrawerProps & {
  readonly model: OrgModel
  readonly person: OrgPerson
  readonly chartReady: boolean
}): ReactNode {
  const { person, t, members, reload, dismiss } = props
  const member = person.member
  const command = useCommand()
  const [name, setName] = useState<string>()
  const [password, setPassword] = useState('')
  const [passwordReplaced, setPasswordReplaced] = useState(false)
  const [confirming, setConfirming] = useState(false)
  if (member === undefined) {
    return <><h2>{person.name}</h2><p role="status">{t('member.missing')}</p><OrgRoles {...props} /></>
  }
  const apply = (run: () => Promise<boolean>, done: () => void): void => {
    setPasswordReplaced(false)
    command.run(async () => {
      if (!await run()) return refused(members)
      await reload()
      done()
      return undefined
    })
  }
  const nextName = name ?? member.name
  return <>
    <h2>{member.name}</h2>
    {member.email !== undefined && <p className={css.muted}>{t('member.email')} · {member.email}</p>}
    <form className={css.form} onSubmit={(event) => {
      event.preventDefault()
      apply(() => members.rename(member.principalId, nextName.trim()), () => { setName(undefined) })
    }}>
      {member.can.rename && <div className={css.row}>
        <label className={css.field}><span>{t('member.name')}</span>
          <input value={nextName} maxLength={40} disabled={command.busy} onChange={(event) => { setName(event.target.value) }} />
        </label>
        <Button type="submit" size="sm" variant="outline"
          disabled={command.busy || nextName.trim() === '' || nextName.trim() === member.name}>{t('form.save')}</Button>
      </div>}
    </form>
    {member.can.setRole ? <label className={css.field}><span>{t('member.spaceRole')}</span>
      <select value={member.role} disabled={command.busy} onChange={(event) => {
        const next = spaceRole(event.target.value)
        if (next !== undefined) apply(() => members.setRole(member.principalId, next), () => {})
      }}>
        {(['owner', 'admin', 'member', 'guest'] as const).map(role => <option key={role} value={role}>{t(`space.role.${role}`)}</option>)}
      </select>
    </label> : <p><span className={css.muted}>{t('member.spaceRole')}</span> {t(`space.role.${member.role}`)}</p>}
    <OrgRoles {...props} />
    {member.can.describe ? <Description {...props} member={member} />
      : member.human && member.roleDescription !== '' && <section className={css.section}>
        <h3>{t('member.description')}</h3><p>{member.roleDescription}</p>
      </section>}
    {member.can.resetPassword && <form className={css.section} onSubmit={(event) => {
      event.preventDefault()
      apply(() => members.resetPassword(member.principalId, password), () => { setPassword(''); setPasswordReplaced(true) })
    }}>
      <label className={css.field}><span>{t('member.password')}</span>
        <input type="password" autoComplete="new-password" minLength={4} value={password} disabled={command.busy}
          onChange={(event) => { setPassword(event.target.value) }} />
      </label>
      <div><Button type="submit" size="sm" variant="outline" disabled={command.busy || password.length < 4}>
        {t('member.resetPassword')}
      </Button></div>
      {passwordReplaced && <p role="status">{t('member.passwordReset')}</p>}
    </form>}
    <CommandFailure command={command} t={t} />
    {member.can.remove && <section className={css.section}>
      {confirming ? <>
        <p>{t('member.removeConfirm', { name: member.name })}</p>
        <div className={css.row}>
          <Button size="sm" variant="ghost" disabled={command.busy} onClick={() => { setConfirming(false) }}>{t('form.cancel')}</Button>
          <Button size="sm" variant="outline" className={css.danger} disabled={command.busy}
            onClick={() => { apply(() => members.remove(member.principalId), () => { if (command.alive()) dismiss() }) }}>
            {t('member.remove')}
          </Button>
        </div>
      </> : <div><Button size="sm" variant="ghost" className={css.danger} onClick={() => { setConfirming(true) }}>
        {t('member.remove')}
      </Button></div>}
    </section>}
  </>
}

function spaceRole(value: string): SpaceMemberRole | undefined {
  return value === 'owner' || value === 'admin' || value === 'member' || value === 'guest' ? value : undefined
}

/**
 * Invite a person into the Space, optionally giving them a vacant organization role.
 * @param props - drawer services and the merged organization.
 * @returns the invitation form, or the sign-in details after it succeeds.
 */
export function InviteDrawer({ model, chartReady, t, members, drafts, write, reload, dismiss, useOrgDirectory }:
OrgDrawerProps & { readonly model: OrgModel; readonly chartReady: boolean }): ReactNode {
  const [draft, setDraft] = useDraft(drafts, 'invite:')
  const command = useCommand()
  const [copied, setCopied] = useState<boolean>()
  const directory = useOrgDirectory(value => value)
  const fields = {
    name: draft?.['name'] ?? '', email: draft?.['email'] ?? '', password: draft?.['password'] ?? '',
    role: draft?.['role'] ?? 'member', roleId: draft?.['roleId'] ?? '', sent: draft?.['sent'] ?? '',
  }
  const change = (patch: Partial<typeof fields>): void => { setDraft({ ...fields, ...patch }) }
  const role = directory.invitableRoles.find(value => value === fields.role)
  const orgRole = model.roles.find(item => item.id === fields.roleId && !item.filled && !item.archived)
  const ready = fields.name.trim() !== '' && fields.email.trim() !== '' && fields.password.length >= 8 && role !== undefined
  const submit = (): void => {
    if (!ready || role === undefined) return
    command.run(async () => {
      const result = await members.invite({
        name: fields.name.trim(), email: fields.email.trim(), password: fields.password, role,
      })
      if (!result.ok) return result.error === null ? { key: 'member.actionFailed' } : { message: result.error }
      let assigned = true
      if (fields.roleId !== '') {
        const principalId = result.principalId
        const outcome = principalId === undefined || orgRole === undefined ? undefined
          : await write((port, signal) => port.assign({ roleId: orgRole.id, member: { kind: 'human', id: principalId } }, signal))
        assigned = outcome?.status === 'done'
      }
      const sent = { ...fields, sent: assigned ? 'assigned' : 'unassigned' }
      // The temporary password stays available until the inviter dismisses it, even if this drawer closed.
      drafts.write('invite:', sent)
      if (command.alive()) setDraft(sent)
      await reload()
      return undefined
    })
  }
  if (fields.sent !== '') {
    return <>
      <h2>{t('invite.ready')}</h2>
      <p>{t('invite.share')}</p>
      <dl className={css.credentials}>
        <div><dt>{t('invite.email')}</dt><dd>{fields.email.trim()}</dd></div>
        <div><dt>{t('invite.password')}</dt><dd><code data-space-temporary-password>{fields.password}</code></dd></div>
      </dl>
      {fields.sent === 'unassigned' && <p className={css.error} role="alert">{t('invite.roleNotAssigned')}</p>}
      <div className={css.row}>
        <Button size="sm" variant="outline" onClick={() => {
          void writeClipboard(`${t('invite.email')}: ${fields.email.trim()}\n${t('invite.password')}: ${fields.password}`).then(setCopied)
        }}>{t('invite.copy')}</Button>
        <Button size="sm" variant="ghost" onClick={() => { setCopied(undefined); setDraft(undefined) }}>{t('invite.another')}</Button>
        <Button size="sm" variant="accent" onClick={() => { setDraft(undefined); dismiss() }}>{t('invite.done')}</Button>
      </div>
      {copied !== undefined && <p role="status">{t(copied ? 'invite.copied' : 'invite.copyFailed')}</p>}
    </>
  }
  if (!directory.canInvite) return <><h2>{t('invite.title')}</h2><p role="status">{t('invite.forbidden')}</p></>
  return <form className={css.form} onSubmit={(event) => { event.preventDefault(); submit() }}>
    <h2>{t('invite.title')}</h2>
    <label className={css.field}><span>{t('invite.name')}</span>
      <input value={fields.name} maxLength={40} required disabled={command.busy}
        onChange={(event) => { change({ name: event.target.value }) }} />
    </label>
    <label className={css.field}><span>{t('invite.email')}</span>
      <input type="email" value={fields.email} maxLength={254} required disabled={command.busy}
        onChange={(event) => { change({ email: event.target.value }) }} />
    </label>
    <label className={css.field}><span>{t('invite.spaceRole')}</span>
      <select value={role ?? ''} disabled={command.busy} onChange={(event) => { change({ role: event.target.value }) }}>
        {directory.invitableRoles.map(value => <option key={value} value={value}>{t(`space.role.${value}`)}</option>)}
      </select>
    </label>
    <div className={css.row}>
      <label className={css.field}><span>{t('invite.password')}</span>
        <input type="password" autoComplete="new-password" minLength={8} maxLength={128} value={fields.password} required
          disabled={command.busy} onChange={(event) => { change({ password: event.target.value }) }} />
      </label>
      <Button size="sm" variant="ghost" disabled={command.busy}
        onClick={() => { change({ password: randomUUID().replaceAll('-', '').slice(0, 16) }) }}>{t('invite.generate')}</Button>
    </div>
    {chartReady && <RoleOptions model={model} value={orgRole?.id ?? ''} onChange={(roleId) => { change({ roleId }) }}
      label={t('invite.orgRole')} empty={t('invite.noOrgRole')} disabled={command.busy} />}
    <CommandFailure command={command} t={t} />
    <div><Button type="submit" variant="accent" size="sm" disabled={command.busy || !ready}>{t('invite.submit')}</Button></div>
  </form>
}
