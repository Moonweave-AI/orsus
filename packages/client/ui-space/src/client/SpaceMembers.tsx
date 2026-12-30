/** Space member list and passwordless invitation management. */
import { useEffect, useId, useRef, useState } from 'react'
import { ErrorBar, Tag,
  Button, EmptyState, Input, Menu, Modal, Sheet, IconEllipsisOutlineRegular, IconPlusOutlineRegular,
  IconCopyOutlineRegular, IconSearchOutlineRegular, IconShareOutlineRegular, IconUsersOutlineRegular,
  type MenuEntry,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import flowCss from './SpaceManagementFlows.module.css'
import type { SpaceActions } from './store.ts'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { ManagementField } from './SpaceTaskManagement.tsx'
import { SpaceLandingHeading } from './SpaceLanding.tsx'
import landingCss from './SpaceLanding.module.css'
import { canInviteMembers, invitableRoles, spaceMemberRights, spaceMemberRoles as roles, type SpaceMemberRole } from './member-rights.ts'
import css from './SpacePage.module.css'
import descriptionCss from './SpaceMemberRoleDescription.module.css'

type Role = SpaceMemberRole
type MemberAction = 'name' | 'remove' | 'description'

function isImageUrl(value: string | undefined): value is string {
  if (value === undefined) return false
  const trimmed = value.trim()
  return /^https?:\/\//iu.test(trimmed) || /^data:image\//iu.test(trimmed)
}

function SpaceMemberAvatar({ name, avatarUrl }: { readonly name: string; readonly avatarUrl?: string | undefined }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [avatarUrl])
  if (isImageUrl(avatarUrl) && !failed) {
    return (
      <img
        src={avatarUrl}
        alt=""
        className={landingCss.avatarPhoto}
        width={24}
        height={24}
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => { setFailed(true) }}
      />
    )
  }
  return <span aria-hidden="true" className={landingCss.initial}>{Array.from(name)[0]}</span>
}

/**
 * Save a human member's description against the loaded value.
 * @param principalId - membership identity in the current Space.
 * @param description - replacement description, or empty text to clear it.
 * @param expected - description the editor has reviewed.
 * @returns whether the save succeeded, conflicted, or could not be confirmed.
 */
export type SaveMemberDescription = (
  principalId: string, description: string, expected: string,
) => Promise<{ readonly status: 'saved' | 'conflict' | 'failed' }>

/**
 * List active members and show the signed-in viewer’s allowed membership actions.
 * @param props - identities, viewer role, shared actions, and translation.
 * @returns the member management surface.
 */
export function SpaceMembers({
  store, t, name, members, viewerRole, viewerId, credentialIds, error,
  initialInvite, saveDescription,
}: Pick<PropsRuntime<'main'>, 'useResource'> & {
  readonly onBack: () => void
  readonly initialInvite: boolean
  readonly store: SpaceActions
  readonly t: SpaceTranslate
  readonly name: string | null
  readonly spaceId: string | null
  readonly spaceTitle: string
  readonly startSso: ((spaceId: string) => Promise<void>) | undefined
  readonly viewerRole: Role | undefined
  readonly viewerId: string | null
  readonly credentialIds: readonly string[]
  readonly error: string | null
  readonly members: readonly {
    principalId: string
    name: string
    role: Role
    status: string
    human: boolean
    roleDescription: string
    email?: string
    handle?: string
    avatarUrl?: string
    providers?: readonly ('google' | 'github' | 'apple' | 'email')[]
    inviteToken?: string
    pendingInvitation?: boolean
  }[]
  readonly saveDescription: SaveMemberDescription | undefined
}) {
  const [entry, setEntry] = useState<'invite' | 'sent' | null>(initialInvite ? 'invite' : null)
  const invitePending = useRef(false)
  const [email, setEmail] = useState('')
  const [copied, setCopied] = useState<boolean>()
  const [copiedMemberId, setCopiedMemberId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | Role>('all')
  const [rowMenu, setRowMenu] = useState<string>()
  const [memberName, setMemberName] = useState('')
  const [role, setRole] = useState<Role>('member')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ id: string; kind: MemberAction }>()
  const editPending = useRef(false)
  const rowAnchors = useRef(new Map<string, HTMLButtonElement>())
  const search = useRef<HTMLInputElement>(null)
  const [field, setField] = useState('')
  const [failed, setFailed] = useState(false)
  const editForm = useId()
  const entryForm = useId()
  const active = members.filter(member => member.status === 'active')
  const visible = active.filter(member => (filter === 'all' || filter === member.role)
    && [member.name, member.email ?? '', member.handle ?? ''].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
  const selected = active.find(member => member.principalId === editor?.id)
  const hasOtherOwner = active.filter(member => member.role === 'owner').length > 1
  const viewer = { role: viewerRole, id: viewerId }
  const canInvite = canInviteMembers(viewer)
  const rights = (member: { principalId: string; role: Role; human: boolean }) => spaceMemberRights(viewer, member, {
    hasOtherOwner, hasCredential: credentialIds.includes(member.principalId), canSaveDescription: saveDescription !== undefined,
  })
  const edit = (id: string, kind: MemberAction, value = ''): void => {
    rowAnchors.current.get(id)?.focus()
    setEditor({ id, kind })
    setField(value)
    setFailed(false)
  }
  const submitEdit = async (): Promise<void> => {
    if (editor === undefined || editor.kind === 'description' || selected === undefined || busy || editPending.current) return
    if (editor.kind !== 'remove' && (field.trim() === '' || editor.kind === 'name' && field.trim() === selected.name)) return
    editPending.current = true
    setBusy(true)
    try {
      if (editor.kind === 'remove') {
        if (viewerId !== null && editor.id === viewerId) {
          setFailed(true)
          return
        }
        if (await store.removeMember(editor.id)) {
          search.current?.focus()
          setEditor(undefined)
        }
        else setFailed(true)
      } else {
        const saved = await store.setDisplayName(editor.id, field.trim())
        if (saved) { setEditor(undefined); setField('') }
        else setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      editPending.current = false
      setBusy(false)
    }
  }
  const dismissEditor = (): void => { if (!editPending.current) setEditor(undefined) }
  const submit = async (): Promise<void> => {
    if (invitePending.current) return
    const trimmedEmail = email.trim()
    const display = memberName.trim() || (trimmedEmail !== '' ? trimmedEmail.slice(0, trimmedEmail.indexOf('@') > 0 ? trimmedEmail.indexOf('@') : trimmedEmail.length) : t('member.invite'))
    invitePending.current = true
    setBusy(true)
    setFailed(false)
    try {
      if (!await store.invite(display, '', role, trimmedEmail === '' ? undefined : trimmedEmail)) { setFailed(true); return }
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
    setCopied(undefined)
  }
  const openForm = (): void => {
    setMemberName('')
    setEmail('')
    setRole('member')
    setFailed(false)
    setEntry('invite')
  }
  const optionCounts = ['all', ...roles] as const
  const inviteLinkFor = (token: string): string => {
    const origin = typeof window === 'undefined' ? '' : window.location.origin
    return origin !== '' ? `${origin}/#/join/${token}` : `orsus://join/${token}`
  }
  const desktopInviteLinkFor = (token: string): string => `orsus://join/${token}`
  const latestInviteToken = active.find(
    member => member.pendingInvitation === true
      && member.inviteToken !== undefined
      && (email.trim() === '' || member.email?.toLowerCase() === email.trim().toLowerCase()),
  )?.inviteToken
  const copyInviteLink = (token: string, principalId: string): void => {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Insecure contexts omit the clipboard that the DOM types require.
    if (navigator.clipboard === undefined) return
    void navigator.clipboard.writeText(inviteLinkFor(token)).then(() => {
      setCopiedMemberId(principalId)
      setTimeout(() => { setCopiedMemberId(current => current === principalId ? null : current) }, 2000)
    }, () => {})
  }
  return <section className={landingCss.wide}>
    <SpaceLandingHeading title={t('page.members')} subtitle={t(active.length === 1 ? 'space.membersSubtitle.one' : 'space.membersSubtitle',
      { count: active.length })}
    actions={<>
      {canInvite && <Button size="sm" variant="primary" icon={<IconPlusOutlineRegular size={16} />}
        onClick={openForm}>{t('space.inviteMember')}</Button>}
    </>} />
    {name !== null && <p className={css.note}>{t('member.signed', { name })}</p>}
    <div className={landingCss.filters} data-align="start">
      <Input ref={search} type="search" aria-label={t('space.memberSearch')} placeholder={t('space.memberSearch')} value={query}
        icon={<IconSearchOutlineRegular size={16} />} onChange={(event) => { setQuery(event.target.value) }} />
      <div className={landingCss.memberFilters} role="group" aria-label={t('member.role')}>
        {optionCounts.map(value => <Button key={value} size="sm" className={landingCss.filterChip}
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
          const isSelf = viewerId !== null && viewerId === member.principalId
          const actions: MenuEntry[] = []
          const can = rights(member)
          if (can.rename) actions.push({ id: 'name', label: t('space.memberEditName') })
          if (can.describe) actions.push({ id: 'description', label: t('space.memberDescriptionEdit') })
          if (can.remove && !isSelf) actions.push({ id: 'remove', label: t('member.remove'), danger: true })
          const identityMeta = [
            ...(member.handle ? [member.handle.startsWith('@') ? member.handle : `@${member.handle}`] : []),
            ...(member.email ? [member.email] : []),
          ].join(' · ')
          return <tr key={member.principalId}>
            <td><span className={landingCss.person}>
              <SpaceMemberAvatar name={member.name} avatarUrl={member.avatarUrl} />
              <span className={landingCss.tileText}>
                <strong>{member.name}</strong>
                {identityMeta !== '' && <span className={landingCss.muted}>{identityMeta}</span>}
                {member.providers !== undefined && member.providers.length > 0 && (
                  <span className={landingCss.providerTags}>
                    {member.providers.map(provider => <Tag key={provider} tone="neutral">{t(`provider.${provider}`)}</Tag>)}
                  </span>
                )}
                {!member.human || member.roleDescription === '' ? null
                  : <span className={`${landingCss.muted} ${descriptionCss.description}`}>{member.roleDescription}</span>}
              </span>
            </span></td>
            <td>{isSelf || !can.setRole
              ? <Tag tone="neutral">{t(isSelf ? `roleYou.${member.role}` : `role.${member.role}`)}</Tag>
              : <SpaceValuePicker label={t('member.role')} value={member.role} locked={busy} t={t}
                options={roles.map(id => ({ id, label: t(`role.${id}`), icon: <IconUsersOutlineRegular /> }))}
                onSelect={(next) => { void store.setRole(member.principalId, next) }} />}</td>
            <td><span className={landingCss.muted}>{t(member.pendingInvitation ? 'space.invitePending' : isSelf
              ? 'space.memberSignedIn' : 'space.memberActive')}</span></td>
            <td>
              {member.pendingInvitation === true && member.inviteToken !== undefined && (() => {
                const token = member.inviteToken
                return (
                  <Button size="xs" variant="ghost" icon={<IconCopyOutlineRegular size={14} />}
                    onClick={() => { copyInviteLink(token, member.principalId) }}>
                    {t(copiedMemberId === member.principalId ? 'space.inviteLinkCopied' : 'space.inviteCopyLink')}
                  </Button>
                )
              })()}
              {actions.length > 0 && <Menu open={rowMenu === member.principalId} onClose={() => { setRowMenu(undefined) }}
                portal align="end" items={actions} onSelect={(action) => {
                  setRowMenu(undefined)
                  if (action === 'name' || action === 'remove' || action === 'description') {
                    edit(member.principalId, action, action === 'name' ? member.name : '')
                  }
                }}
                anchor={<Button ref={(element) => {
                  if (element === null) rowAnchors.current.delete(member.principalId)
                  else rowAnchors.current.set(member.principalId, element)
                }} variant="ghost" size="sm" disabled={busy}
                aria-label={t('space.memberActions', { name: member.name })} aria-expanded={rowMenu === member.principalId}
                icon={<IconEllipsisOutlineRegular size={16} />} onClick={() => {
                  setRowMenu(current => current === member.principalId ? undefined : member.principalId)
                }} />} />}</td>
          </tr>
        })}</tbody>
      </table>
    </div>
    {visible.length === 0 && <EmptyState compact illustration="search-none" title={t('space.memberEmpty')} body={t('space.memberEmptyBody')}
      {...query === '' && filter === 'all' ? {} : { action: <Button size="md" variant="secondary"
        onClick={() => { setQuery(''); setFilter('all') }}>{t('search.clearFilters')}</Button> }} />}
    {entry === 'invite' && canInvite && <Sheet open title={t('space.inviteMember')} description={t('space.inviteDescription')}
      closeLabel={t('confirm.cancel')} onClose={closeForm}
      footer={<><Button size="sm" variant="ghost" disabled={busy} onClick={closeForm}>{t('confirm.cancel')}</Button>
        <Button form={entryForm} type="submit" variant="primary"
          disabled={busy}>{t('member.invite')}</Button></>}>
      <form id={entryForm} className={landingCss.settingsForm} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <ManagementField label={t('space.inviteEmailOptional')} icon={<IconShareOutlineRegular size={16} />}>
          <Input data-modal-autofocus aria-label={t('space.inviteEmail')} type="email" placeholder={t('space.inviteEmail')} value={email} maxLength={254}
            onChange={(event) => { setEmail(event.target.value) }} disabled={busy} />
        </ManagementField>
        <ManagementField label={t('member.name')} icon={<IconUsersOutlineRegular size={16} />}>
          <Input aria-label={t('member.name')} placeholder={t('member.name')} value={memberName} maxLength={40}
            onChange={(event) => { setMemberName(event.target.value) }} disabled={busy} />
        </ManagementField>
        <ManagementField label={t('member.role')} icon={<IconShareOutlineRegular size={16} />}>
          <SpaceValuePicker label={t('member.role')} value={role} locked={busy} t={t}
            options={invitableRoles(viewer).map(id => ({ id, label: t(`role.${id}`), icon: <IconUsersOutlineRegular /> }))}
            onSelect={setRole} />
        </ManagementField>
        {failed && <ErrorBar>{error ?? t('space.actionError')}</ErrorBar>}
      </form>
    </Sheet>}
    {entry === 'sent' && <Sheet open title={t('space.inviteReady')} description={t('space.inviteShare')}
      closeLabel={t('confirm.cancel')} onClose={closeForm}
      footer={<><Button size="sm" variant="ghost" icon={<IconCopyOutlineRegular size={16} />} onClick={() => {
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- Insecure contexts omit the clipboard that the DOM types require.
        if (navigator.clipboard === undefined || latestInviteToken === undefined) { setCopied(false); return }
        void navigator.clipboard.writeText(inviteLinkFor(latestInviteToken))
          .then(() => { setCopied(true) }, () => { setCopied(false) })
      }}>{t('space.inviteCopyLink')}</Button><Button size="sm" variant="secondary" onClick={closeForm}>{t('space.inviteDone')}</Button></>}>
      <dl className={flowCss.credentialSummary}>
        {email.trim() !== '' && <div><dt>{t('space.inviteEmail')}</dt><dd>{email.trim()}</dd></div>}
        {latestInviteToken !== undefined && <>
          <div><dt>{t('space.inviteLink')}</dt><dd><code>{inviteLinkFor(latestInviteToken)}</code></dd></div>
          <div><dt>{t('space.inviteDesktopLink')}</dt><dd><code>{desktopInviteLinkFor(latestInviteToken)}</code></dd></div>
          <div><dt>{t('space.inviteCode')}</dt><dd><code>{latestInviteToken}</code></dd></div>
        </>}
      </dl>
      {copied !== undefined && <p role="status">{t(copied ? 'space.inviteCopied' : 'space.inviteCopyFailed')}</p>}
    </Sheet>}
    {editor?.kind === 'description' && selected !== undefined && rights(selected).describe && saveDescription !== undefined
      ? <MemberDescriptionEditor key={`${viewerId}:${selected.principalId}`} description={selected.roleDescription}
        save={(draft, expected) => saveDescription(selected.principalId, draft, expected)} t={t}
        onClose={() => { setEditor(undefined) }} /> : null}
    {editor !== undefined && editor.kind !== 'description' && selected !== undefined && <Modal open
      title={t(editor.kind === 'name' ? 'space.memberEditName' : 'space.memberRemoveConfirm', { name: selected.name })}
      {...(editor.kind === 'remove' ? { description: t('space.memberRemoveConsequences') } : {})}
      closeLabel={t('confirm.cancel')} onClose={dismissEditor}
      footer={<><Button onClick={dismissEditor} data-modal-autofocus={editor.kind === 'remove' || undefined}
        disabled={busy}>{t('confirm.cancel')}</Button>
      <Button form={editForm} type="submit" variant={editor.kind === 'remove' ? 'danger-solid' : 'primary'}
        disabled={busy || editor.kind !== 'remove' && field.trim() === ''}>
        {t(editor.kind === 'remove' ? 'member.remove' : 'space.save')}
      </Button></>}>
      <form id={editForm} className={css.spaceSettingForm} onSubmit={(event) => { event.preventDefault(); void submitEdit() }}>
        {editor.kind !== 'remove' && <>
          <label htmlFor={`${editForm}-field`}>{t('space.memberNameFor', { name: selected.name })}</label>
          <Input id={`${editForm}-field`} data-modal-autofocus disabled={busy} required
            type="text" autoComplete="off"
            value={field} onChange={(event) => { setField(event.target.value) }} />
        </>}
        {failed && <ErrorBar>{t('space.actionError')}</ErrorBar>}
      </form>
    </Modal>}
  </section>
}

function MemberDescriptionEditor({ description, save, t, onClose }: {
  description: string
  save: (draft: string, expected: string) => ReturnType<SaveMemberDescription>
  t: SpaceTranslate
  onClose: () => void
}) {
  const formId = useId()
  const [draft, setDraft] = useState(description)
  const [expected, setExpected] = useState(description)
  const [status, setStatus] = useState<'ready' | 'saving' | 'conflict' | 'failed'>('ready')
  const pending = useRef(false)
  const conflict = status === 'conflict' || description !== expected && description !== draft
  const saveAllowed = status !== 'saving' && !conflict && (draft !== description || status === 'failed')
  const submit = async (): Promise<void> => {
    if (pending.current || !saveAllowed) return
    pending.current = true
    setStatus('saving')
    try {
      const { status: outcome } = await save(draft, expected)
      if (outcome === 'saved') onClose()
      else setStatus(outcome)
    } catch {
      setStatus('failed')
    } finally {
      pending.current = false
    }
  }
  const close = (): void => { if (!pending.current) onClose() }
  return <Sheet open title={t('space.memberDescriptionEdit')} closeLabel={t('confirm.cancel')} onClose={close}
    footer={<>
      <Button onClick={close} disabled={status === 'saving'}>{t('confirm.cancel')}</Button>
      <Button form={formId} type="submit" variant="primary" disabled={!saveAllowed}>
        {t(status === 'failed' ? 'editor.retry' : 'space.save')}
      </Button>
    </>}>
    <form id={formId} className={css.spaceSettingForm} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label htmlFor={`${formId}-description`}>{t('space.memberDescription')}</label>
      <textarea id={`${formId}-description`} className={descriptionCss.editor} value={draft} maxLength={4000}
        data-modal-autofocus disabled={status === 'saving'} onChange={(event) => { setDraft(event.target.value) }} />
      {conflict ? <>
        <ErrorBar>{t('space.memberDescriptionConflict')}</ErrorBar>
        <strong>{t('space.memberDescriptionCurrent')}</strong>
        <p className={descriptionCss.baseline}>{description || t('space.memberDescriptionEmpty')}</p>
        <Button type="button" size="sm" variant="secondary" disabled={status === 'saving'} onClick={() => {
          setExpected(description)
          setStatus('ready')
        }}>{t('space.memberDescriptionContinue')}</Button>
      </> : status === 'failed' ? <ErrorBar>{t('space.memberDescriptionFailed')}</ErrorBar> : null}
    </form>
  </Sheet>
}
