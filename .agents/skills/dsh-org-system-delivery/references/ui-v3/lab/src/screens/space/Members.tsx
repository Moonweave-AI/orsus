/** B4 Members: list, invite sheet (name, email, role, temporary password), change role, rename, reset password, remove with undo. */
import { useMemo, useState } from 'react'
import { Avatar, Button, DataTable, Dialog, EmptyState, Field, FilterBar, IconCheck, IconCopy, IconEdit, IconKey, IconPlus, IconRefresh, IconTrash, IconUsers, Notice, RadioGroup, Select, Sheet, StatusChip, TextInput, confirm, cx, toast, type Column } from '../../ds/index.ts'
import { ActionMenu } from '../work/ActionMenu.tsx'
import { actions, useStore, type Member, type MemberRole } from '../../store/index.ts'
import { getSp } from '../../store/domains/space.ts'
import { useLoc, useT, useLang, relativeTime } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES_SPACE, copyText, errorText, lastInvite, reportError, useCanManage, useMe } from './model.ts'
import './i18n.ts'
import css from './space.module.css'

const ROLES: MemberRole[] = ['owner', 'admin', 'member', 'guest']
const INVITE_ROLES: MemberRole[] = ['admin', 'member', 'guest']

function InviteSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<MemberRole>('member')
  const [password, setPassword] = useState(() => actions.spaceExt.generatePassword())
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [sent, setSent] = useState<{ name: string; email: string; password: string } | null>(null)
  const nameErr = touched && !name.trim() ? t('space.invite.nameRequired') : undefined
  const emailErr = touched && !/^\S+@\S+\.\S+$/.test(email.trim()) ? t('space.invite.emailInvalid') : undefined
  const pwErr = touched && password.length < 8 ? t('space.invite.pwShort') : undefined
  const reset = (): void => { setName(''); setEmail(''); setRole('member'); setPassword(actions.spaceExt.generatePassword()); setTouched(false); setErr(''); setSent(null) }
  const close = (): void => { onClose(); setTimeout(reset, 250) }
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!name.trim() || !/^\S+@\S+\.\S+$/.test(email.trim()) || password.length < 8) return
    setBusy(true); setErr('')
    try {
      await actions.spaceExt.inviteMember({ name: name.trim(), email: email.trim(), role, password })
      lastInvite.email = email.trim(); lastInvite.password = password
      setSent({ name: name.trim(), email: email.trim(), password })
    } catch (e) { setErr(errorText(e)) } finally { setBusy(false) }
  }
  const copy = async (): Promise<void> => { const ok = await copyText(t('space.invite.shareText', { email: sent?.email ?? '', password: sent?.password ?? '' })); toast({ title: ok ? t('space.invite.copied') : t('space.invite.copyFailed'), tone: ok ? 'success' : 'warn' }) }
  return (
    <Sheet open={open} onClose={close} title={sent ? t('space.invite.sentTitle') : t('space.invite.title')} subtitle={sent ? undefined : t('space.invite.subtitle')}
      footer={sent
        ? <><Button variant="ghost" onClick={reset}>{t('space.invite.another')}</Button><Button variant="primary" onClick={close}>{t('common.done')}</Button></>
        : <><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="accent" loading={busy} onClick={() => { void submit() }}>{t('space.invite.send')}</Button></>}>
      {sent ? (
        <div className={css.sentBody}>
          <Notice tone="success" title={t('space.invite.sentNotice', { name: sent.name })}>{t('space.invite.sentBody')}</Notice>
          <dl className={css.credentials}>
            <div><dt>{t('space.invite.email')}</dt><dd>{sent.email}</dd></div>
            <div><dt>{t('space.invite.password')}</dt><dd><code>{sent.password}</code></dd></div>
          </dl>
          <div className={css.inline}>
            <Button icon={<IconCopy size={14} />} onClick={() => { void copy() }}>{t('space.invite.copy')}</Button>
            <Button variant="ghost" onClick={() => { navigate(ROUTES_SPACE.join) }}>{t('space.invite.previewJoin')}</Button>
          </div>
        </div>
      ) : (
        <form className={css.sheetForm} onSubmit={(e) => { e.preventDefault(); void submit() }}>
          {err && <Notice tone="danger" title={t('space.err.title')}>{err}</Notice>}
          <Field label={t('space.invite.name')} error={nameErr} required><TextInput value={name} autoFocus placeholder={t('space.invite.namePlaceholder')} onChange={(e) => { setName(e.target.value) }} /></Field>
          <Field label={t('space.invite.email')} error={emailErr} required><TextInput type="email" inputMode="email" value={email} placeholder="name@company.com" onChange={(e) => { setEmail(e.target.value) }} /></Field>
          <RadioGroup name="invite-role" label={t('space.invite.role')} value={role} onChange={(v) => { setRole(v as MemberRole) }} appearance="card"
            options={INVITE_ROLES.map((r) => ({ value: r, label: t(`space.role.${r}`), description: t(`space.role.${r}Desc`) }))} />
          <Field label={t('space.invite.password')} help={t('space.invite.passwordHelp')} error={pwErr} required>
            <TextInput value={password} autoComplete="off" spellCheck={false} className={css.mono} onChange={(e) => { setPassword(e.target.value) }}
              trailing={<Button size="sm" variant="ghost" icon={<IconRefresh size={14} />} onClick={() => { setPassword(actions.spaceExt.generatePassword()) }}>{t('space.invite.generate')}</Button>} />
          </Field>
        </form>
      )}
    </Sheet>
  )
}

function RenameDialog({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const t = useT()
  const loc = useLoc()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [seen, setSeen] = useState<string | null>(null)
  if (member && seen !== member.id) { setSeen(member.id); setName(loc(member.name)) }
  const save = async (): Promise<void> => {
    if (!member || !name.trim()) return
    setBusy(true)
    try { await actions.space.setDisplayName(member.id, name.trim()); toast({ title: t('space.members.renamed'), tone: 'success' }); onClose() } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={member !== null} onClose={onClose} title={t('space.members.renameTitle')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => { void save() }}>{t('common.save')}</Button></>}>
      <Field label={t('space.invite.name')}><TextInput value={name} autoFocus onChange={(e) => { setName(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Enter') void save() }} /></Field>
    </Dialog>
  )
}

function ResetDialog({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const t = useT()
  const loc = useLoc()
  const [temp, setTemp] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => {
    if (!member) return
    setBusy(true)
    try { const r = await actions.spaceExt.resetPassword(member.id); setTemp(r.temporary); lastInvite.email = member.email; lastInvite.password = r.temporary } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  const close = (): void => { onClose(); setTemp(null) }
  const copy = async (): Promise<void> => { const ok = await copyText(temp ?? ''); toast({ title: ok ? t('space.invite.copied') : t('space.invite.copyFailed'), tone: ok ? 'success' : 'warn' }) }
  return (
    <Dialog open={member !== null} onClose={close} title={temp ? t('space.reset.doneTitle') : t('space.reset.title', { name: member ? loc(member.name) : '' })} description={temp ? undefined : t('space.reset.body')} size="sm"
      footer={temp ? <Button variant="primary" onClick={close}>{t('common.done')}</Button> : <><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" icon={<IconKey size={14} />} loading={busy} onClick={() => { void run() }}>{t('space.reset.action')}</Button></>}>
      {temp && (
        <div className={css.sentBody}>
          <Notice tone="success">{t('space.reset.doneBody')}</Notice>
          <div className={css.inline}><code className={css.bigCode}>{temp}</code><Button iconOnly aria-label={t('space.invite.copy')} icon={<IconCopy size={14} />} onClick={() => { void copy() }} /></div>
        </div>
      )}
    </Dialog>
  )
}

export function Members({ query }: ScreenProps) {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const me = useMe()
  const canManage = useCanManage()
  const all = useStore((s) => s.c.members)
  const sid = useStore((s) => s.currentSpaceId)
    const creds = useStore((s) => getSp(s.sp).credentials)
  const [role, setRole] = useState('all')
  const [q, setQ] = useState('')
  const [rename, setRename] = useState<Member | null>(null)
  const [reset, setReset] = useState<Member | null>(null)
  const members = useMemo(() => all.filter((m) => m.spaceId === sid && !m.deletedAt), [all, sid])
  const rows = members.filter((m) => (role === 'all' || m.role === role) && (!q.trim() || (loc(m.name) + m.email).toLowerCase().includes(q.trim().toLowerCase())))
  const inviteOpen = query.get('invite') === '1'
  const setInviteOpen = (v: boolean): void => { setQuery('invite', v ? '1' : null, { replace: true }) }

  const changeRole = async (m: Member, next: MemberRole): Promise<void> => {
    try { await actions.space.setRole(m.id, next); toast({ title: t('space.members.roleChanged', { name: loc(m.name), role: t(`space.role.${next}`) }), tone: 'success' }) } catch (e) { reportError(e, () => { void changeRole(m, next) }) }
  }
  const remove = async (m: Member): Promise<void> => {
    const ok = await confirm({ title: t('space.members.removeTitle', { name: loc(m.name) }), body: t('space.members.removeBody'), confirmLabel: t('space.members.remove'), tone: 'danger' })
    if (!ok) return
    try { const res = await actions.space.removeMember(m.id); toastUndo(t('space.members.removed', { name: loc(m.name) }), res.undoToken) } catch (e) { reportError(e) }
  }
  const pending = (m: Member): boolean => creds[m.id]?.mustChange === true || (m.invitedAt !== undefined && m.lastSeenAt === 0)

  const columns: Column<Member>[] = [
    { key: 'name', header: t('space.members.colName'), render: (m) => (
      <span className={css.person}><Avatar kind="human" name={loc(m.name)} size={28} /><span className={css.personText}><strong>{loc(m.name)}{m.id === me?.id && <span className={css.you}>{t('space.members.you')}</span>}</strong><span className={css.muted}>{m.email}</span></span></span>) },
    { key: 'role', header: t('space.members.colRole'), width: 150, render: (m) => m.role === 'owner' || !canManage || m.id === me?.id
      ? <span className={css.roleBadge}>{t(`space.role.${m.role}`)}</span>
      : <Select className={cx(css.roleSelect)} value={m.role} aria-label={t('space.members.colRole')} onChange={(v) => { void changeRole(m, v as MemberRole) }} options={ROLES.filter((r) => r !== 'owner' || me?.role === 'owner').map((r) => ({ value: r, label: t(`space.role.${r}`) }))} /> },
    { key: 'status', header: t('space.members.colStatus'), width: 190, hideBelow: 760, render: (m) => pending(m) ? <StatusChip status="needs-you" label={t('space.members.pending')} /> : <span className={css.muted}>{m.lastSeenAt > Date.now() - 600_000 ? t('space.members.online') : t('space.members.lastSeen', { when: relativeTime(m.lastSeenAt, lang) })}</span> },
    { key: 'actions', header: '', width: 56, align: 'end', render: (m) => canManage && m.role !== 'owner' && m.id !== me?.id
      ? <ActionMenu label={t('space.members.actions', { name: loc(m.name) })} items={[
        { id: 'rename', label: t('space.members.rename'), icon: <IconEdit size={14} />, onSelect: () => { setRename(m) } },
        { id: 'reset', label: t('space.members.reset'), icon: <IconKey size={14} />, onSelect: () => { setReset(m) } },
        { id: 'remove', label: t('space.members.remove'), icon: <IconTrash size={14} />, danger: true, separatorBefore: true, onSelect: () => { void remove(m) } }]} />
      : null },
  ]
  const counts = (r: string): number => (r === 'all' ? members.length : members.filter((m) => m.role === r).length)

  return (
    <Page width="wide" title={t('space.members.title')} subtitle={t('space.members.subtitle', { n: members.length })}
      actions={<Button variant="accent" icon={<IconPlus size={16} />} disabled={!canManage} title={!canManage ? t('space.settings.readOnlyBody') : undefined} onClick={() => { setInviteOpen(true) }}>{t('space.members.invite')}</Button>}>
      {!canManage && <Notice tone="info" title={t('space.settings.readOnly')}>{t('space.members.readOnly')}</Notice>}
      <FilterBar filters={['all', ...ROLES].map((r) => ({ id: r, label: r === 'all' ? t('space.members.all') : t(`space.role.${r}`), count: counts(r) }))} value={role} onChange={setRole}
        search={{ value: q, onChange: setQ, placeholder: t('space.members.search') }} />
      <StateGate empty={null} isEmpty={members.length === 0} whoCanGrant={t('space.members.ownerWord')}>
        <DataTable columns={columns} rows={rows}
          empty={<EmptyState compact icon={<IconUsers size={20} />} title={q || role !== 'all' ? t('space.members.noMatch') : t('space.members.empty')} body={q || role !== 'all' ? t('space.members.noMatchBody') : t('space.members.emptyBody')}
            primary={canManage && !q && role === 'all' ? <Button variant="accent" onClick={() => { setInviteOpen(true) }}>{t('space.members.invite')}</Button> : undefined} />} />
        <p className={css.muted}><IconCheck size={12} /> {t('space.members.agentsNote')} <Button variant="ghost" size="sm" onClick={() => { navigate('/members') }}>{t('space.members.agentsLink')}</Button></p>
      </StateGate>
      <InviteSheet open={inviteOpen} onClose={() => { setInviteOpen(false) }} />
      <RenameDialog member={rename} onClose={() => { setRename(null) }} />
      <ResetDialog member={reset} onClose={() => { setReset(null) }} />
    </Page>
  )
}
