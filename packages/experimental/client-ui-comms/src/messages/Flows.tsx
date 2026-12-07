import { useEffect, useRef, useState } from 'react'
import {
  ConfirmDialog, Dialog, IconCloseOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, Select, SettingRow, SettingsDialog,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import { MAX_MEMBERS, hhmm, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import css from './Messages.module.css'

/** Props of {@link AddMember}. */
export interface AddMemberProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly group: GroupEntity
  /** Failure text of the last invite, shown in place. */
  readonly note: string
  readonly onInvite: (person: string) => void
  readonly onClose: () => void
}

/**
 * Add-member popover: active people who are not in the group yet. Inviting an agent is routine; inviting a person may
 * go to the Inbox first, which the store decides.
 * @param props - group, directory, last failure and callbacks.
 * @returns the popover.
 */
export function AddMember({ t, dir, group, note, onInvite, onClose }: AddMemberProps) {
  const [query, setQuery] = useState('')
  const full = group.members.length >= MAX_MEMBERS
  const list = dir.all.filter(person => person.status === 'active' && !group.members.includes(person.id)
    && person.name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <div className={css.pop} style={{ right: 16, top: 52, width: 276 }} role="dialog" aria-label={t('addMember')}>
      <div className={css.field} style={{ margin: 4 }}>
        <IconSearchOutlineRegular size={14} />
        <input autoFocus placeholder={t('searchAgentsOrPeople')} aria-label={t('search')} value={query}
          onChange={(event) => { setQuery(event.target.value) }} onKeyDown={(event) => { if (event.key === 'Escape') onClose() }} />
      </div>
      <div className={css.popLabel}>{t('members2', { length: group.members.length, MAX_MEMBERS })}</div>
      {full && <div className={css.popLabel} style={{ color: 'var(--dsw-warn-fg)' }}>{t('theGroupIsFullRemove')}</div>}
      {note !== '' && <div className={css.popLabel} style={{ color: 'var(--dsw-warn-fg)' }} role="alert">{note}</div>}
      {list.map((person: PersonEntity) => (
        <button key={person.id} type="button" className={css.popItem} disabled={full} onClick={() => { onInvite(person.id) }}>
          <PersonAvatar dir={dir} id={person.id} size={24} />
          <span className={css.grow}>{person.name}</span>
          <IconPlusOutlineRegular size={14} />
        </button>
      ))}
      {list.length === 0 && <div className={`${css.uiReg} ${css.c3}`} style={{ padding: 12 }}>{t('noOneLeftToAdd')}</div>}
      <div className={css.popLabel}>{t('newMembersCanReadEarlier')}</div>
    </div>
  )
}

/** Props of {@link RemoveDialog}. */
export interface RemoveDialogProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly group: GroupEntity
  /** Person to remove. */
  readonly who: string
  readonly onConfirm: () => void
  readonly onClose: () => void
}

/**
 * Confirmation of removing a member from a group. The last agent cannot be removed.
 * @param props - group, member and callbacks.
 * @returns the dialog.
 */
export function RemoveDialog({ t, dir, group, who, onConfirm, onClose }: RemoveDialogProps) {
  const last = group.members.filter(id => !dir.human(id)).length <= 1 && !dir.human(who)
  return (
    <ConfirmDialog title={t('removeFrom', { p1: dir.name(who), name: group.name })}
      confirmLabel={t('remove')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      onConfirm={() => { if (!last) onConfirm() }}>
      {last
        ? t('thisIsTheLastAgent')
        : t('stopsReceivingMessagesInThis', { p1: dir.name(who) })}
    </ConfirmDialog>
  )
}

/** Props of {@link LeadDialog}. */
export interface LeadDialogProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly group: GroupEntity
  /** Agent preselected as the new lead. */
  readonly initial: string
  readonly onApply: (lead: string) => void
  readonly onClose: () => void
}

/**
 * Change the lead agent of a group.
 * @param props - group, current choice and callbacks.
 * @returns the dialog.
 */
export function LeadDialog({ t, dir, group, initial, onApply, onClose }: LeadDialogProps) {
  const current = group.lead ?? group.members[0] ?? ''
  const [pick, setPick] = useState(initial)
  const agents = group.members.filter(id => !dir.human(id))
  const apply = (): void => { if (pick !== current) onApply(pick) }
  return (
    <Dialog title={t('changeTheLeadAgent')} size="sm" onClose={onClose} onSubmit={apply} closeLabel={t('close')}
      description={t('handoffsInProgressAreNot')}
      footer={(
        <>
          <Button v="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button v="primary" disabled={pick === current} onClick={apply}>{t('change')}</Button>
        </>
      )}>
      <div className={css.dlgRows}>
        <SettingRow label={t('leadAgent')} desc={t('current', { p1: dir.name(current) })}
          control={<Select value={pick} onChange={setPick} ariaLabel={t('leadAgent')} placeholder={t('choose')}
            options={agents.map(id => ({ id, label: dir.name(id), icon: <PersonAvatar dir={dir} id={id} size={16} /> }))} />} />
      </div>
    </Dialog>
  )
}

/** Props of {@link LeaveDialog}. */
export interface LeaveDialogProps {
  readonly t: MessagesT
  readonly group: GroupEntity
  readonly onConfirm: () => void
  readonly onClose: () => void
}

/**
 * Confirmation of leaving a group.
 * @param props - group and callbacks.
 * @returns the dialog.
 */
export function LeaveDialog({ t, group, onConfirm, onClose }: LeaveDialogProps) {
  return (
    <ConfirmDialog title={t('leave', { name: group.name })} confirmLabel={t('leave2')} cancelLabel={t('cancel')}
      closeLabel={t('close')} onClose={onClose} onConfirm={onConfirm}>
      {t('membersStayAndAgentsKeep', { p1: group.members.length - 1 })}
    </ConfirmDialog>
  )
}

/** Props of {@link DeleteGroupDialog}. */
export interface DeleteGroupDialogProps {
  readonly t: MessagesT
  readonly group: GroupEntity
  readonly onConfirm: () => void
  readonly onClose: () => void
}

/**
 * Confirmation of deleting a group, which can be restored.
 * @param props - group and callbacks.
 * @returns the dialog.
 */
export function DeleteGroupDialog({ t, group, onConfirm, onClose }: DeleteGroupDialogProps) {
  return (
    <ConfirmDialog title={t('delete2', { name: group.name })} confirmLabel={t('deleteGroup')}
      cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose} onConfirm={onConfirm}>
      {t('allMembersLoseThisGroup')}
    </ConfirmDialog>
  )
}

/** Changes the settings dialog applies together. */
export interface GroupChanges {
  readonly name?: string
  readonly lead?: string
}

/** Props of {@link GroupSettings}. */
export interface GroupSettingsProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Lower-cased names of the other groups, for the duplicate check. */
  readonly takenNames: readonly string[]
  readonly onSave: (changes: GroupChanges) => void
  readonly onLeave: () => void
  readonly onDelete: () => void
  readonly onClose: () => void
}

/**
 * Group settings: name and lead are saved together; leave and delete ask for confirmation in their own dialogs.
 * @param props - group, viewer, duplicate-name data and callbacks.
 * @returns the dialog.
 */
export function GroupSettings({ t, dir, self, group, takenNames, onSave, onLeave, onDelete, onClose }: GroupSettingsProps) {
  const current = group.lead ?? group.members[0] ?? ''
  const [name, setName] = useState(group.name)
  const [lead, setLead] = useState(current)
  const agents = group.members.filter(id => !dir.human(id))
  const error = name.trim() === ''
    ? t('aNameIsRequired')
    : takenNames.includes(name.trim().toLowerCase()) ? t('aGroupWithThisName')
      : name.length > 60 ? t('namesAreLimitedToCharacters') : ''
  const dirty = name !== group.name || lead !== current
  const save = (): void => {
    onSave({ ...(name !== group.name ? { name: name.trim() } : {}), ...(lead !== current ? { lead } : {}) })
  }
  const danger = [
    { title: t('leaveGroup'), desc: t('theGroupStaysForThe'), label: t('leave2'), onClick: onLeave },
    ...(group.by === self
      ? [{ title: t('deleteGroup'), desc: t('theGroupAndItsConversation'), label: t('delete'), onClick: onDelete }]
      : []),
  ]
  return (
    <SettingsDialog title={name} onTitle={setName} nameLabel={t('groupName')} closeLabel={t('close')} onClose={onClose}
      description={error !== '' ? error : t('agentsMembers', { length: agents.length, p2: group.members.length - agents.length })}
      danger={danger} dangerTitle={t('dangerZone')}
      footer={dirty
        ? (
          <>
            <Button v="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button v="primary" disabled={error !== ''} onClick={save}>{t('save')}</Button>
          </>
        )
        : undefined}>
      <SettingRow label={t('leadAgent')} desc={t('withNoTheLeadDecides')}
        control={<Select value={lead} onChange={setLead} ariaLabel={t('leadAgent')} placeholder={t('choose')}
          options={agents.map(id => ({ id, label: dir.name(id), icon: <PersonAvatar dir={dir} id={id} size={16} /> }))} />} />
    </SettingsDialog>
  )
}

/** Props of {@link SearchBar}. */
export interface SearchBarProps {
  readonly t: MessagesT
  readonly dir: Directory
  /** Top-level messages of the open conversation. */
  readonly messages: readonly MessageEntity[]
  /** Scrolls or jumps to the selected message before closing the bar. */
  readonly onJump?: ((messageId: string) => void) | undefined
  readonly onClose: () => void
}

/**
 * In-conversation search over the cached messages.
 * @param props - messages and close callback.
 * @returns the search bar with its results.
 */
export function SearchBar({ t, dir, messages, onJump, onClose }: SearchBarProps) {
  const [query, setQuery] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  useEffect(() => {
    const isOutside = (target: EventTarget | null): boolean =>
      target instanceof Node && containerRef.current !== null && !containerRef.current.contains(target)
    const onPointerDown = (event: PointerEvent): void => {
      if (isOutside(event.target)) onClose()
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (isOutside(event.target)) onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [onClose])
  const needle = query.trim().toLowerCase()
  const results = needle === '' ? [] : messages.filter(message => !message.deleted && message.text.toLowerCase().includes(needle))
  return (
    <div ref={containerRef} className={css.searchBar} role="search" data-comms-search-bar="">
      <div className={css.searchBarHead}>
        <div className={`${css.field} ${css.searchField}`}>
          <IconSearchOutlineRegular size={14} />
          <input ref={ref} value={query} placeholder={t('searchThisConversation')} aria-label={t('search')}
            onChange={(event) => { setQuery(event.target.value) }} onKeyDown={(event) => { if (event.key === 'Escape') onClose() }} />
          {results.length > 0 && <span className={`${css.caption} ${css.c3} ${css.tnum}`}>{results.length}</span>}
        </div>
        <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('close')} onClick={onClose} />
      </div>
      <div className={`${css.pop} ${css.searchPop}`} data-comms-search-results="">
        {results.map(message => (
          <button key={message.id} type="button" className={css.popItem} style={{ height: 48 }} onClick={() => { onJump?.(message.id); onClose() }}>
            <PersonAvatar dir={dir} id={message.from} size={24} />
            <span className={`${css.grow} ${css.col}`}>
              <span className={`${css.caption} ${css.c3}`}>{dir.name(message.from)} · {hhmm(message.at)}</span>
              <span className={css.trunc}>{message.text}</span>
            </span>
          </button>
        ))}
        {results.length === 0 && (
          <div className={`${css.col} ${css.uiReg} ${css.c1}`} style={{ padding: '20px 12px', alignItems: 'center' }}>
            {needle !== '' ? t('noResultsFor', { p1: query.trim() }) : t('typeToSearchThisConversation')}
          </div>
        )}
      </div>
    </div>
  )
}
