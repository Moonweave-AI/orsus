import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ConfirmDialog, Dialog, EntityRichText, IconCloseOutlineRegular, IconSearchOutlineRegular, SettingRow, SettingsDialog, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import { MAX_MEMBERS, hhmm, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import css from './Messages.module.css'

function toPickerItems(people: readonly PersonEntity[], t: MessagesT): readonly kit.PersonPickerItem[] {
  return people.map(person => ({
    id: person.id,
    name: person.name,
    kind: person.kind,
    subtitle: person.kind === 'agent' ? t('agent') : t('member'),
  }))
}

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
  const maxMembers = group.maxMembers ?? MAX_MEMBERS
  const full = group.members.length >= maxMembers
  const candidates = useMemo(
    () => dir.all.filter(person => person.status === 'active' && !group.members.includes(person.id)),
    [dir.all, group.members],
  )
  const pickerItems = useMemo(() => toPickerItems(candidates, t), [candidates, t])
  return (
    <div
      className={css.pop}
      style={{ right: 16, top: 52, width: 292, padding: 10 }}
      role="dialog"
      aria-label={t('addMember')}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}
    >
      <div className={css.row} style={{ marginBottom: 6 }}>
        <span className={`${css.popLabel} ${css.grow}`} style={{ padding: 0 }}>
          {t('members2', { length: group.members.length, MAX_MEMBERS: maxMembers })}
        </span>
        <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('close')} onClick={onClose} />
      </div>
      {full && <div className={css.popLabel} style={{ color: 'var(--dsw-warn-fg)' }}>{t('theGroupIsFullRemove')}</div>}
      {note !== '' && <div className={css.popLabel} style={{ color: 'var(--dsw-warn-fg)' }} role="alert">{note}</div>}
      {pickerItems.length > 0
        ? (
          <kit.PersonPicker
            people={pickerItems}
            value={null}
            disabled={full}
            matchWidth
            ariaLabel={t('addMember')}
            placeholder={t('searchAgentsOrPeople')}
            searchPlaceholder={t('searchAgentsOrPeople')}
            emptyLabel={t('noOneLeftToAdd')}
            agentBadgeLabel={t('agent')}
            onChange={(id) => {
              if (id !== null && !full) onInvite(id)
            }}
          />
        )
        : <div className={`${css.uiReg} ${css.c3}`} style={{ padding: 12 }}>{t('noOneLeftToAdd')}</div>}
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
  const agentItems = useMemo<readonly kit.PersonPickerItem[]>(
    () => agents.map(id => ({ id, name: dir.name(id), kind: 'agent', subtitle: t('agent') })),
    [agents, dir, t],
  )
  const apply = (): void => { if (pick !== current) onApply(pick) }
  return (
    <Dialog title={t('changeTheLeadAgent')} size="sm" onClose={onClose} onSubmit={apply} closeLabel={t('close')}
      description={t('handoffsInProgressAreNot')}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={pick === current} onClick={apply}>{t('change')}</Button>
        </>
      )}>
      <div className={css.dlgRows}>
        <SettingRow label={t('leadAgent')} desc={t('current', { p1: dir.name(current) })}
          control={(
            <kit.PersonPicker
              people={agentItems}
              value={pick}
              groupByKind={false}
              ariaLabel={t('leadAgent')}
              placeholder={t('choose')}
              agentBadgeLabel={t('agent')}
              onChange={(id) => { if (id !== null) setPick(id) }}
            />
          )} />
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
            <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button variant="primary" disabled={error !== ''} onClick={save}>{t('save')}</Button>
          </>
        )
        : undefined}>
      <SettingRow label={t('leadAgent')} desc={t('withNoTheLeadDecides')}
        control={(
          <kit.PersonPicker
            people={agents.map(id => ({ id, name: dir.name(id), kind: 'agent' as const, subtitle: t('agent') }))}
            value={lead}
            groupByKind={false}
            ariaLabel={t('leadAgent')}
            placeholder={t('choose')}
            agentBadgeLabel={t('agent')}
            onChange={(id) => { if (id !== null) setLead(id) }}
          />
        )} />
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
    const isOutside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node) || containerRef.current === null) return false
      if (containerRef.current.contains(target)) return false
      if (target instanceof Element && target.closest('[data-comms-search-trigger]') !== null) return false
      return true
    }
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
      {needle !== '' && (
        <div className={`${css.pop} ${css.searchPop}`} data-comms-search-results="">
          {results.map(message => (
            <button key={message.id} type="button" className={css.popItem} style={{ height: 48 }} onClick={() => { onJump?.(message.id); onClose() }}>
              <PersonAvatar dir={dir} id={message.from} size={24} />
              <span className={`${css.grow} ${css.col}`}>
                <span className={`${css.caption} ${css.c3}`}>{dir.name(message.from)} · {hhmm(message.at)}</span>
                <span className={css.trunc}><EntityRichText text={message.text} interactive={false} /></span>
              </span>
            </button>
          ))}
          {results.length === 0 && (
            <div className={`${css.col} ${css.uiReg} ${css.c1}`} style={{ padding: '20px 12px', alignItems: 'center' }}>
              {t('noResultsFor', { p1: query.trim() })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
