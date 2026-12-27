import { useEffect, useRef, useState } from 'react'
import { ErrorBar,
  ConfirmDialog, Dialog, EntityRichText, IconArrowLeftOutlineRegular, IconChevronDownOutlineRegular, IconPlusOutlineRegular,
  IconSearchOutlineRegular, Menu, QuietArea, SettingRow, SettingsDialog, kit,
  isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, IconButton, Skeleton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity } from './entities.ts'
import { MAX_MEMBERS, countText, hhmm, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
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
 * Add-member view, shown in place of the group details: active people who are not in the group yet, filtered by name.
 * Inviting an agent is routine; inviting a person may go to the Inbox first, which the store decides.
 * @param props - group, directory, last failure and callbacks.
 * @returns the panel.
 */
export function AddMember({ t, dir, group, note, onInvite, onClose }: AddMemberProps) {
  const maxMembers = group.maxMembers ?? MAX_MEMBERS
  const full = group.members.length >= maxMembers
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const candidates = dir.all.filter(person => person.status === 'active' && !group.members.includes(person.id))
  const list = candidates.filter(person => person.name.toLowerCase().includes(needle))
  return (
    <aside
      className={css.addMembers}
      aria-label={t('addMember')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || isComposingKey(event)) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      <div className={css.detHead}>
        <IconButton icon={IconArrowLeftOutlineRegular} label={t('backToGroupDetails')} onClick={onClose} />
        <span className={css.grow}>{t('addMember')}</span>
        <span className={`${css.caption} ${css.c3}`}>{group.members.length}/{maxMembers}</span>
      </div>
      <div className={css.field}>
        <IconSearchOutlineRegular size={16} />
        <input autoFocus value={query} onChange={(event) => { setQuery(event.target.value) }}
          aria-label={t('searchAgentsOrPeople')} placeholder={t('searchAgentsOrPeople')} />
      </div>
      <div className={css.candidates}>
        {full && <p className={`${css.caption} ${css.c3}`}>{t('theGroupIsFullRemove')}</p>}
        {note !== '' && <ErrorBar>{note}</ErrorBar>}
        {list.map(person => (
          <button key={person.id} type="button" className={css.sugRow} disabled={full}
            aria-label={t('addPerson', { name: person.name })} onClick={() => { onInvite(person.id) }}>
            <PersonAvatar dir={dir} id={person.id} size={26} />
            <span className={`${css.grow} ${css.col}`} style={{ minWidth: 0 }}>
              <span className={css.trunc}>{person.name}</span>
              <span className={`${css.caption} ${css.c3}`}>{person.kind === 'agent' ? t('agent') : t('member')}</span>
            </span>
            <IconPlusOutlineRegular size={14} />
          </button>
        ))}
        {list.length === 0 && (
          <p className={`${css.uiReg} ${css.c3}`}>
            {needle === '' ? t('noOneLeftToAdd') : t('noResultsFor', { p1: query.trim() })}
          </p>
        )}
      </div>
      <p className={`${css.popLabel} ${css.addNote}`}>{t('newMembersCanReadEarlier')}</p>
    </aside>
  )
}

/** Props of {@link RemoveDialog}. */
export interface RemoveDialogProps {
  /** Open work sessions of the removed member. */
  readonly busy: number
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
export function RemoveDialog({ t, dir, group, who, busy, onConfirm, onClose }: RemoveDialogProps) {
  const last = group.members.filter(id => !dir.human(id)).length <= 1 && !dir.human(who)
  return (
    <ConfirmDialog title={t('removeFrom', { p1: dir.name(who), name: group.name })}
      confirmLabel={t('remove')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      onConfirm={() => { if (!last) onConfirm() }}>
      {last
        ? t('thisIsTheLastAgent')
        : t('stopsReceivingMessagesInThis', { p1: dir.name(who), count: busy })}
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
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={pick === current} onClick={apply} kbd="⌘↵">{t('change')}</Button>
        </>
      )}>
      <div className={css.dlgRows}>
        <SettingRow label={t('leadAgent')} desc={t('current', { p1: dir.name(current) })}
          control={(
            <span className={css.quietEnd}>
              <kit.SelectMenu quiet value={pick} onChange={setPick} ariaLabel={t('leadAgent')}
                options={agents.map(id => ({ id, label: dir.name(id),
                  art: <kit.AgentAvatar agentId={id} name={dir.name(id)} size={16} presence={false} /> }))} />
            </span>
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
  readonly outcome?: string
  readonly replyMode?: 'lead' | 'mention' | 'all'
  readonly maxHops?: number
  readonly muted?: boolean
  readonly name?: string
  readonly lead?: string
}

const ACTIVITY_KEYS = {
  'group.created': 'act.created',
  'group.invited': 'act.invited',
  'group.invite-ask': 'act.inviteAsk',
  'group.renamed': 'act.renamed',
  'group.lead-set': 'act.leadSet',
  'group.handoff-stopped': 'act.handoffStopped',
  'group.handoffs-allowed': 'act.handoffsAllowed',
  'group.deleted': 'act.deleted',
  'group.restored': 'act.restored',
  'group.left': 'act.left',
  'group.removed': 'act.removed',
  'group.preference-set': 'act.preference',
  'group.updated': 'act.updated',
  'group.stoppedAgents': 'act.stoppedAgents',
  'group.continuedAgents': 'act.continuedAgents',
} as const

type ActivityLoad = (groupId: string) => Promise<readonly ActivityEntry[] | undefined>

/** Changes to one group from the workspace activity log, newest first. */
/**
 * The group's recorded changes, read on demand.
 * @param props - directory, group id and the history reader.
 * @returns the list, or its loading, empty or failed state.
 */
export function ActivityLog({ t, dir, groupId, load }: {
  readonly t: MessagesT
  readonly dir: Directory
  readonly groupId: string
  readonly load: ActivityLoad
}) {
  const [rows, setRows] = useState<readonly ActivityEntry[] | 'loading' | 'failed'>('loading')
  useEffect(() => {
    let live = true
    void load(groupId).then((items) => { if (live) setRows(items ?? 'failed') })
    return () => { live = false }
  }, [groupId, load])
  if (rows === 'loading') {
    return (
      <div className={`${css.col} ${css.gap2}`} role="status" aria-busy="true">
        <span className={css.srOnly}>{t('loading')}</span>
        {[0, 1, 2].map(row => <Skeleton key={row} height={18} />)}
      </div>
    )
  }
  if (rows === 'failed') return <p className={`${css.caption} ${css.c3}`} role="status">{t('activityFailed')}</p>
  const known = rows
  if (known.length === 0) return <p className={`${css.caption} ${css.c3}`} role="status">{t('noChangesYet')}</p>
  return (
    <ul className={css.actList}>
      {known.map((row) => {
        const key = Object.entries(ACTIVITY_KEYS).find(([id]) => id === row.text.key)?.[1] ?? 'act.other'
        const person = row.text.params?.['person']
        return (
          <li key={row.id}>
            <PersonAvatar dir={dir} id={row.actor.id} size={18} />
            <span className={`${css.caption} ${css.c1}`}>
              {dir.name(row.actor.id)} {t(key, { ...row.text.params, ...(typeof person === 'string' ? { person: dir.name(person) } : {}) })}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** Handoff limits offered, below the configured ceiling. */
const DEFAULT_HOP_CHOICES = [1, 2, 4, 8]

/** Props of {@link GroupSettings}. */
export interface GroupSettingsProps {
  /** Reads the change log; the Activity section is absent without it. */
  readonly loadActivity?: ActivityLoad | undefined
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
export function GroupSettings({ t, dir, self, group, takenNames, onSave, onLeave, onDelete, onClose, loadActivity }: GroupSettingsProps) {
  const [tab, setTab] = useState<'general' | 'activity'>('general')
  // The confirmation replaces the dialog from inside it, so cancelling returns to the unsaved edits.
  const [confirming, setConfirming] = useState<'leave' | 'delete'>()
  const [muted, setMuted] = useState(group.muted)
  const goal = group.outcome ?? ''
  const [outcome, setOutcome] = useState(goal)
  const rule = group.replyMode ?? 'lead'
  const [replyMode, setReplyMode] = useState(rule)
  const limit = group.maxHopLimit ?? Math.max(...DEFAULT_HOP_CHOICES)
  const hops = Math.min(group.maxHops ?? group.defaultHopLimit ?? limit, limit)
  const [maxHops, setMaxHops] = useState(hops)
  const [pickingHops, setPickingHops] = useState(false)
  const hopChoices = [...new Set([...DEFAULT_HOP_CHOICES.filter(value => value <= limit), hops])].sort((a, b) => a - b)
  const current = group.lead ?? group.members[0] ?? ''
  const [name, setName] = useState(group.name)
  const [lead, setLead] = useState(current)
  const agents = group.members.filter(id => !dir.human(id))
  const error = name.trim() === ''
    ? t('aNameIsRequired')
    : takenNames.includes(name.trim().toLowerCase()) ? t('aGroupWithThisName')
      : name.length > 60 ? t('namesAreLimitedToCharacters') : ''
  const muteChanged = muted !== (group.muted)
  // An emptied goal keeps the stored one: a group always has a goal.
  const goalChanged = outcome.trim() !== '' && outcome.trim() !== goal
  const dirty = name !== group.name || lead !== current || muteChanged || goalChanged || replyMode !== rule || maxHops !== hops
  const save = (): void => {
    onSave({
      ...(name !== group.name ? { name: name.trim() } : {}),
      ...(lead !== current ? { lead } : {}),
      ...(muteChanged ? { muted } : {}),
      ...(goalChanged ? { outcome: outcome.trim() } : {}),
      ...(replyMode !== rule ? { replyMode } : {}),
      ...(maxHops !== hops ? { maxHops } : {}),
    })
  }
  const danger = [
    { title: t('leaveGroup'), desc: t('theGroupStaysForThe'), label: t('leave2'), onClick: () => { setConfirming('leave') } },
    ...(group.by === self
      ? [{ title: t('deleteGroup'), desc: t('theGroupAndItsConversation'), label: t('delete'), onClick: () => { setConfirming('delete') } }]
      : []),
  ]
  const back = (): void => { setConfirming(undefined) }
  // The tabbed dialog has no submit handler of its own, and focus can rest outside it after a confirmation closes.
  // Subscribed again after every render, so the handler reads the current fields.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || isComposingKey(event) || !(event.metaKey || event.ctrlKey) || confirming !== undefined || !dirty || error !== '') return
      event.preventDefault()
      save()
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  })
  if (confirming === 'leave') return <LeaveDialog t={t} group={group} onClose={back} onConfirm={onLeave} />
  if (confirming === 'delete') return <DeleteGroupDialog t={t} group={group} onClose={back} onConfirm={onDelete} />
  return (
    <SettingsDialog title={name} onTitle={setName} nameLabel={t('groupName')} closeLabel={t('close')} onClose={onClose}
      leading={<kit.AgentAvatar agentId={lead} name={dir.name(lead)} size={28} presence={false} />}
      description={error !== '' ? error : t('agentsMembers', { agents: countText(t, 'count.agents', agents.length), members: countText(t, 'count.members', group.members.length - agents.length) })}
      {...(loadActivity === undefined ? {} : {
        tabs: {
          label: t('settings'),
          value: tab,
          onChange: (id: string) => { setTab(id === 'activity' ? 'activity' : 'general') },
          items: [{ id: 'general', label: t('general') }, { id: 'activity', label: t('activityLog') }],
        },
      })}
      {...(tab === 'general' ? { danger } : {})} dangerTitle={t('dangerZone')}
      footer={dirty
        ? (
          <>
            <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button variant="primary" disabled={error !== ''} onClick={save} kbd="⌘↵">{t('save')}</Button>
          </>
        )
        : undefined}>
      {tab === 'activity' && loadActivity !== undefined
        ? <ActivityLog t={t} dir={dir} groupId={group.id} load={loadActivity} />
        : (
          <>
            <SettingRow layout="stacked" label={t('sharedGoal')} desc={t('agentsCoordinateAroundIt')}
              control={<QuietArea value={outcome} onChange={setOutcome} label={t('sharedGoal')} rows={2} />} />
            <SettingRow label={t('leadAgent')} desc={t('withNoTheLeadDecides')}
              control={(
                <span className={css.quietEnd}>
                  <kit.SelectMenu quiet value={lead} onChange={setLead} ariaLabel={t('leadAgent')}
                    options={agents.map(id => ({ id, label: dir.name(id),
                      art: <kit.AgentAvatar agentId={id} name={dir.name(id)} size={16} presence={false} /> }))} />
                </span>
              )} />
            <SettingRow label={t('whoReplies')} desc={t(replyMode === 'all' ? 'everyAgentReplies' : replyMode === 'mention' ? 'mentionedReply' : 'lastOrLeadReplies')}
              control={(
                <kit.Segmented<'lead' | 'mention' | 'all'> value={replyMode} onChange={setReplyMode} aria-label={t('whoReplies')}
                  items={[{ id: 'lead', label: t('replyLead') }, { id: 'mention', label: t('replyMentioned') }, { id: 'all', label: t('replyAll') }]} />
              )} />
            <SettingRow label={t('maxHandoffs')} desc={t('capOnHandoffs')}
              control={(
                <span className={css.quietEnd}>
                  <Menu open={pickingHops} onClose={() => { setPickingHops(false) }} align="end" selectedId={String(maxHops)}
                    items={hopChoices.map(value => ({ id: String(value), label: String(value) }))}
                    onSelect={(id) => { setMaxHops(Number(id)); setPickingHops(false) }}
                    anchor={(
                      <Button variant="ghost" size="sm" aria-label={t('maxHandoffs')} aria-expanded={pickingHops}
                        onClick={() => { setPickingHops(!pickingHops) }}>{maxHops}<IconChevronDownOutlineRegular size={12} /></Button>
                    )} />
                </span>
              )} />
            <SettingRow label={t('mute')} desc={t('needsYouStillNotifies')}
              control={<kit.Switch checked={muted} onChange={setMuted} label={t('mute')} />} />
          </>
        )}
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
  const [cursor, setCursor] = useState(0)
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
  const current = Math.min(cursor, Math.max(0, results.length - 1))
  const jump = (id: string): void => { onJump?.(id); onClose() }
  return (
    <div ref={containerRef} className={css.searchBar} role="search" data-comms-search-bar="">
      <div className={`${css.field} ${css.searchField}`}>
        <IconSearchOutlineRegular size={16} />
        <input ref={ref} value={query} placeholder={t('searchThisConversation')} aria-label={t('search')}
          onChange={(event) => { setCursor(0); setQuery(event.target.value) }}
          onKeyDown={(event) => {
            if (isComposingKey(event)) return
            if (event.key === 'Escape') onClose()
            const hit = results[current]
            if (hit === undefined) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setCursor((current + (event.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length)
            }
            if (event.key === 'Enter') { event.preventDefault(); jump(hit.id) }
          }} />
        {results.length > 0 && <span className={`${css.caption} ${css.c3}`}>{results.length}</span>}
      </div>
      <div className={`${css.pop} ${css.searchPop}`} data-comms-search-results="">
        {results.map((message, index) => (
          <button key={message.id} type="button" className={css.popItem} data-active={index === current} style={{ height: 48 }}
            onClick={() => { jump(message.id) }}>
            <PersonAvatar dir={dir} id={message.from} size={24} presence={false} />
            <span className={`${css.grow} ${css.col}`}>
              <span className={`${css.caption} ${css.c3}`}>{dir.name(message.from)} · {hhmm(message.at)}</span>
              <span className={css.trunc}><EntityRichText text={message.text} interactive={false} /></span>
            </span>
          </button>
        ))}
        {results.length === 0 && (
          <div className={`${css.col} ${css.uiReg} ${css.c1}`} style={{ padding: '20px 12px', alignItems: 'center' }}>
            {needle === '' ? t('typeToSearch') : t('noResultsFor', { p1: query.trim() })}
          </div>
        )}
      </div>
    </div>
  )
}
