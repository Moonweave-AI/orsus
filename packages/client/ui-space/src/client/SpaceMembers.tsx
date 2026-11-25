/** Space member list and credential management. */
import { useId, useRef, useState } from 'react'
import {
  Button, Input, Menu, Sheet, IconEllipsisOutlineRegular, IconPlusOutlineRegular,
  IconCopyOutlineRegular, IconSearchOutlineRegular, IconSettingsOutlineRegular, IconShareOutlineRegular, IconUsersOutlineRegular,
  type MenuEntry,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { SpaceJoin } from './SpaceJoin.tsx'
import flowCss from './SpaceManagementFlows.module.css'
import type { SpaceActions } from './store.ts'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { ManagementField } from './SpaceTaskManagement.tsx'
import { SpaceLandingHeading } from './SpaceLanding.tsx'
import landingCss from './SpaceLanding.module.css'
import css from './SpacePage.module.css'

const roles = ['owner', 'admin', 'member', 'guest'] as const
type Role = typeof roles[number]

/**
 * List active members and show the signed-in viewer’s allowed membership actions.
 * @param props - identities, viewer role, shared actions, and translation.
 * @returns the member management surface.
 */
export function SpaceMembers({ store, t, name, members, viewerRole, viewerId, credentialIds, error, onBack, initialInvite }: {
  readonly onBack: () => void
  readonly initialInvite: boolean
  readonly store: SpaceActions
  readonly t: SpaceTranslate
  readonly name: string | null
  readonly viewerRole: Role | undefined
  readonly viewerId: string | null
  readonly credentialIds: readonly string[]
  readonly error: string | null
  readonly members: readonly { principalId: string; name: string; role: 'owner' | 'admin' | 'member' | 'guest'; status: string; email?: string; pendingInvitation?: boolean }[]
}) {
  const [entry, setEntry] = useState<'invite' | 'sent' | 'login' | null>(initialInvite ? 'invite' : null)
  const invitePending = useRef(false)
  const [email, setEmail] = useState('')
  const [copied, setCopied] = useState<boolean>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | Role>('all')
  const [rowMenu, setRowMenu] = useState<string>()
  const [memberName, setMemberName] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<Role>('member')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ id: string; kind: 'name' | 'password' | 'remove' }>()
  const [field, setField] = useState('')
  const [failed, setFailed] = useState(false)
  const editForm = useId()
  const entryForm = useId()
  const active = members.filter(member => member.status === 'active')
  const visible = active.filter(member => (filter === 'all' || filter === member.role)
    && [member.name, member.email ?? ''].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
  const selected = active.find(member => member.principalId === editor?.id)
  const hasOtherOwner = active.filter(member => member.role === 'owner').length > 1
  const canInvite = viewerRole === 'owner' || viewerRole === 'admin'
  const canRemove = (role: Role): boolean => viewerRole === 'owner' && (role !== 'owner' || hasOtherOwner)
    || viewerRole === 'admin' && (role === 'member' || role === 'guest')
  const canRename = (id: string, role: Role): boolean => viewerRole === 'owner' || id === viewerId || canRemove(role)
  const canReset = (id: string): boolean => credentialIds.includes(id) && (id === viewerId || viewerRole === 'owner')
  const edit = (id: string, kind: 'name' | 'password' | 'remove', value = ''): void => {
    setEditor({ id, kind })
    setField(value)
    setFailed(false)
  }
  const submitEdit = async (): Promise<void> => {
    if (editor === undefined || selected === undefined || busy) return
    if (editor.kind !== 'remove' && (field.trim() === '' || editor.kind === 'name' && field.trim() === selected.name)) return
    setBusy(true)
    try {
      if (editor.kind === 'remove') {
        if (await store.removeMember(editor.id)) setEditor(undefined)
        else setFailed(true)
      } else {
        const saved = await (editor.kind === 'name'
          ? store.setDisplayName(editor.id, field.trim())
          : store.resetPassword(editor.id, field))
        if (saved) { setEditor(undefined); setField('') }
        else setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const submit = async (): Promise<void> => {
    if (invitePending.current || memberName.trim() === '' || !email.trim() || password.length < 8) return
    invitePending.current = true
    setBusy(true)
    setFailed(false)
    try {
      if (!await store.invite(memberName.trim(), password, role, email.trim())) { setFailed(true); return }
      setEntry('sent')
    } catch {
      setFailed(true)
    } finally {
      invitePending.current = false
      setBusy(false)
    }
  }
  const closeForm = (): void => {
    if (invitePending.current) return
    setEntry(null)
    setMemberName('')
    setEmail('')
    setPassword('')
    setCopied(undefined)
  }
  const openForm = (mode: 'invite' | 'login'): void => {
    setMemberName('')
    setEmail('')
    setPassword('')
    setRole('member')
    setFailed(false)
    setEntry(mode)
  }
  const optionCounts = ['all', ...roles] as const
  return <section className={landingCss.wide}>
    <SpaceLandingHeading title={t('page.members')} subtitle={t('space.membersSubtitle', { count: active.length })}
      actions={<>
        <Button size="sm" variant="ghost" onClick={() => { openForm('login') }}>{t('member.login')}</Button>
        {canInvite && <Button size="sm" variant="accent" icon={<IconPlusOutlineRegular size={16} />}
          onClick={() => { openForm('invite') }}>{t('space.inviteMember')}</Button>}
      </>} />
    {name !== null && <p className={css.note}>{t('member.signed', { name })}</p>}
    <div className={landingCss.filters} data-align="start">
      <Input type="search" aria-label={t('space.memberSearch')} placeholder={t('space.memberSearch')} value={query}
        icon={<IconSearchOutlineRegular size={16} />} onChange={(event) => { setQuery(event.target.value) }} />
      <div className={landingCss.memberFilters} role="group" aria-label={t('member.role')}>
        {optionCounts.map(value => <Button key={value} size="sm" variant={filter === value ? 'outline' : 'ghost'}
          aria-pressed={filter === value} onClick={() => { setFilter(value) }}>
          {t(value === 'all' ? 'space.memberAll' : `role.${value}`)} {value === 'all' ? active.length : active.filter(member => member.role === value).length}
        </Button>)}
      </div>
    </div>
    <div className={landingCss.tableScroll}>
      <table className={landingCss.membersTable}>
        <thead><tr><th scope="col">{t('page.members')}</th><th scope="col">{t('space.memberRole')}</th>
          <th scope="col">{t('space.memberStatus')}</th><th scope="col" aria-label={t('page.actions')} /></tr></thead>
        <tbody>{visible.map((member) => {
          const actions: MenuEntry[] = []
          if (canRename(member.principalId, member.role)) actions.push({ id: 'name', label: t('space.memberEditName') })
          if (canReset(member.principalId)) actions.push({ id: 'password', label: t('space.memberResetPassword') })
          if (canRemove(member.role)) actions.push({ id: 'remove', label: t('member.remove'), danger: true })
          return <tr key={member.principalId}>
            <td><span className={landingCss.person}>
              <span aria-hidden="true" className={landingCss.initial}>{Array.from(member.name)[0]}</span>
              <span className={landingCss.tileText}>
                <strong>{member.name}{(viewerId ?? 'owner') === member.principalId && <span className={landingCss.muted}> {t('space.wizardYou')}</span>}</strong>
                {member.email !== undefined && <span className={landingCss.muted}>{member.email}</span>}
              </span>
            </span></td>
            <td>{viewerRole !== 'owner' || member.role === 'owner' && !hasOtherOwner
              ? <span className={landingCss.roleBadge}>{t(`role.${member.role}`)}</span>
              : <SpaceValuePicker label={t('member.role')} value={member.role} locked={busy} t={t}
                options={roles.map(id => ({ id, label: t(`role.${id}`), icon: <IconUsersOutlineRegular /> }))}
                onSelect={(next) => { if (next === 'owner' || next === 'admin' || next === 'member' || next === 'guest') void store.setRole(member.principalId, next) }} />}</td>
            <td><span className={landingCss.muted}>{t(member.pendingInvitation ? 'space.invitePending' : (viewerId ?? 'owner') === member.principalId
              ? 'space.memberSignedIn' : 'space.memberActive')}</span></td>
            <td>{actions.length > 0 && <Menu open={rowMenu === member.principalId} onClose={() => { setRowMenu(undefined) }}
              portal align="end" items={actions} onSelect={(action) => {
                setRowMenu(undefined)
                if (action === 'name' || action === 'password' || action === 'remove') {
                  edit(member.principalId, action, action === 'name' ? member.name : '')
                }
              }}
              anchor={<Button variant="ghost" size="sm" disabled={busy}
                aria-label={t('space.memberActions', { name: member.name })} aria-expanded={rowMenu === member.principalId}
                icon={<IconEllipsisOutlineRegular size={17} />} onClick={() => {
                  setRowMenu(current => current === member.principalId ? undefined : member.principalId)
                }} />} />}</td>
          </tr>
        })}</tbody>
      </table>
    </div>
    {visible.length === 0 && <p className={landingCss.muted}>{t('space.memberEmpty')}</p>}
    {entry === 'invite' && canInvite && <Sheet open title={t('space.inviteMember')} description={t('space.inviteDescription')}
      closeLabel={t('confirm.cancel')} onClose={closeForm}
      footer={<><Button size="sm" variant="ghost" disabled={busy} onClick={closeForm}>{t('confirm.cancel')}</Button>
        <Button form={entryForm} type="submit" variant="accent"
          disabled={busy || memberName.trim() === '' || !email.trim() || password.length < 8}>{t('member.invite')}</Button></>}>
      <form id={entryForm} className={landingCss.settingsForm} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <ManagementField label={t('member.name')} icon={<IconUsersOutlineRegular size={15} />}>
          <Input data-modal-autofocus aria-label={t('member.name')} placeholder={t('member.name')} value={memberName} maxLength={40}
            onChange={(event) => { setMemberName(event.target.value) }} required disabled={busy} />
        </ManagementField>
        <ManagementField label={t('space.inviteEmail')} icon={<IconShareOutlineRegular size={15} />}>
          <Input aria-label={t('space.inviteEmail')} type="email" placeholder={t('space.inviteEmail')} value={email} maxLength={254}
            onChange={(event) => { setEmail(event.target.value) }} required disabled={busy} />
        </ManagementField>
        <ManagementField label={t('member.role')} icon={<IconShareOutlineRegular size={15} />}>
          <SpaceValuePicker label={t('member.role')} value={role} locked={busy} t={t}
            options={roles.filter(id => viewerRole === 'owner' || id === 'member' || id === 'guest').map(id => ({ id, label: t(`role.${id}`), icon: <IconUsersOutlineRegular /> }))}
            onSelect={(next) => { if (next === 'owner' || next === 'admin' || next === 'member' || next === 'guest') setRole(next) }} />
        </ManagementField>
        <ManagementField label={t('space.inviteTemporary')} icon={<IconSettingsOutlineRegular size={15} />}>
          <Input aria-label={t('space.inviteTemporary')} type="password" autoComplete="new-password" value={password} minLength={8} maxLength={128}
            onChange={(event) => { setPassword(event.target.value) }} required disabled={busy} />
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPassword(randomUUID().replaceAll('-', '').slice(0, 16)) }}>
            {t('space.inviteGenerate')}
          </Button>
        </ManagementField>
        {failed && <p className={css.error} role="alert">{error ?? t('space.actionError')}</p>}
      </form>
    </Sheet>}
    {entry === 'sent' && <Sheet open title={t('space.inviteReady')} description={t('space.inviteShare')}
      closeLabel={t('confirm.cancel')} onClose={closeForm}
      footer={<><Button size="sm" variant="ghost" icon={<IconCopyOutlineRegular size={16} />} onClick={() => {
        if (navigator.clipboard === undefined) { setCopied(false); return }
        void navigator.clipboard.writeText(`${t('space.inviteEmail')}: ${email.trim()}\n${t('space.inviteTemporary')}: ${password}`)
          .then(() => { setCopied(true) }, () => { setCopied(false) })
      }}>{t('space.inviteCopy')}</Button><Button size="sm" variant="accent" onClick={closeForm}>{t('space.inviteDone')}</Button></>}>
      <dl className={flowCss.credentialSummary}>
        <div><dt>{t('space.inviteEmail')}</dt><dd>{email.trim()}</dd></div>
        <div><dt>{t('space.inviteTemporary')}</dt><dd><code data-space-temporary-password>{password}</code></dd></div>
      </dl>
      {copied !== undefined && <p role="status">{t(copied ? 'space.inviteCopied' : 'space.inviteCopyFailed')}</p>}
    </Sheet>}
    {entry === 'login' && <SpaceJoin store={store} t={t} error={error} onClose={closeForm} onFinish={() => {
      closeForm()
      onBack()
    }} />}
    {editor !== undefined && selected !== undefined && <Sheet open title={t(editor.kind === 'name' ? 'space.memberEditName'
      : editor.kind === 'password' ? 'space.memberResetPassword' : 'space.memberRemoveConfirm', { name: selected.name })}
    closeLabel={t('confirm.cancel')} onClose={() => { if (!busy) setEditor(undefined) }}
    footer={<><Button onClick={() => { setEditor(undefined) }} disabled={busy}>{t('confirm.cancel')}</Button>
      <Button form={editForm} type="submit" variant="accent"
        disabled={busy || editor.kind !== 'remove' && field.trim() === ''}>
        {t(editor.kind === 'remove' ? 'member.remove' : 'space.save')}
      </Button></>}>
      <form id={editForm} className={css.spaceSettingForm} onSubmit={(event) => { event.preventDefault(); void submitEdit() }}>
        {editor.kind !== 'remove' && <>
          <label htmlFor={`${editForm}-field`}>{t(editor.kind === 'name' ? 'space.memberNameFor' : 'space.memberPasswordFor', { name: selected.name })}</label>
          <Input id={`${editForm}-field`} data-modal-autofocus disabled={busy} required
            type={editor.kind === 'password' ? 'password' : 'text'} minLength={editor.kind === 'password' ? 4 : undefined} autoComplete={editor.kind === 'password' ? 'new-password' : 'off'}
            value={field} onChange={(event) => { setField(event.target.value) }} />
        </>}
        {failed && <p className={css.error} role="alert">{t('space.actionError')}</p>}
      </form>
    </Sheet>}
  </section>
}
