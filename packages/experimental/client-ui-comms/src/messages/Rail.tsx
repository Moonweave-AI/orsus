/** The global Messages sidebar's conversation list and group controls. */
import { useState, type KeyboardEvent , type ReactNode } from 'react'
import { BellOff, Eraser, Pin, PinOff, Trash2 } from 'lucide-react'
import { stripEntityRefLinksToText } from '@moonweaveai/orsus-entity-ref/types'
import { ErrorBar,
  IconChevronDownOutlineMedium, IconNewChatOutlineRegular, IconPinOutlineRegular, kit,
  IconSearchOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, Count, IconButton, Skeleton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, GroupSection, MessageEntity } from './entities.ts'
import { SECTIONS, inSection, dmPeer, hhmm, type Directory } from './model.ts'
import { ConvFace } from './Faces.tsx'
import css from './Messages.module.css'
import { messageText, turnNoticeText } from './notice.ts'

function sectionLabel(t: MessagesT, section: GroupSection): string {
  switch (section) {
    case 'needs': return t('needsYou')
    case 'pinned': return t('pinned')
    case 'groups': return t('groups')
    case 'direct': return t('direct')
    case 'hidden': return t('hidden')
  }
}

function preview(
  t: MessagesT, group: GroupEntity, dir: Directory, self: string, last: MessageEntity | undefined,
  needTitle: string | undefined,
): string {
  if (group.needs && group.attn !== undefined) {
    return group.kind === 'dm' && needTitle !== undefined ? needTitle : t('needsYou2', { p1: dir.name(group.attn) })
  }
  if (last !== undefined && !last.deleted) {
    const prefix = last.from === self ? t('you') : group.kind === 'group' ? `${dir.name(last.from)}: ` : ''
    const text = messageText(t, last)
    return `${prefix}${stripEntityRefLinksToText(dir.human(last.from) ? text : turnNoticeText(t, text))}`
  }
  return group.readOnly ? t('readOnlyHistory') : t('noMessagesYet')
}

const PinOffIcon = ({ size = 14 }: { readonly size?: number }) => <PinOff size={size} aria-hidden="true" />

/** Props of {@link Rail}. */
export interface RailProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly groups: readonly GroupEntity[]
  /** Newest top-level message of each conversation, by conversation id. */
  readonly lastByConv: ReadonlyMap<string, MessageEntity>
  /** Title of the open Inbox item of each agent that needs the viewer, by person id. */
  readonly needTitles?: ReadonlyMap<string, string> | undefined
  /** Selected conversation id. */
  readonly selected: string
  readonly onSelect: (id: string) => void
  /** Set while no conversation has arrived, so the empty list is not read as having none. */
  readonly pending?: 'loading' | 'failed' | undefined
  /** Retry loading conversations after a failed initial load. */
  readonly onRetry?: (() => void) | undefined
  /** Starts a conversation; absent for a member who cannot. */
  readonly onNew?: (() => void) | undefined
  /** Failure of the last pin or unpin request. */
  readonly pinError?: string
  readonly onDismissPinError?: (() => void) | undefined
  readonly onTogglePin?: ((group: GroupEntity) => void) | undefined
  /** Clear a conversation from the reader's view; absent when the reader may only read. */
  readonly onClear?: ((group: GroupEntity) => void) | undefined
  /** Delete a conversation. */
  readonly onDelete?: ((group: GroupEntity) => void) | undefined
  /** Marks of one conversation, shown beside its name. */
  readonly badge?: ((channelId: string) => ReactNode) | undefined
  /** Entries drawn below the conversation list. */
  readonly footer?: ReactNode | undefined
  readonly query: string
  readonly onQuery: (query: string) => void
}

/**
 * Conversation rail: search, sections by `group.sec`, one row per conversation with a pin control, and the New button.
 * @param props - conversations, selection, search and actions available to this member.
 * @returns the rail.
 */
export function Rail(props: RailProps) {
  const {
    t, dir, self, groups, lastByConv, needTitles, selected, onSelect, onNew, onTogglePin, onClear, onDelete,
    pinError, onDismissPinError, query, onQuery, badge, footer, pending, onRetry,
  } = props
  const [open, setOpen] = useState<Record<GroupSection, boolean>>({ needs: true, pinned: true, groups: true, direct: true, hidden: false })
  const needle = query.trim().toLowerCase()
  const rows = groups.filter(group => needle === ''
    || [group.name, ...group.members.map(dir.name)].some(name => name.toLowerCase().includes(needle)))
  const walk = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-row]'))
    const at = items.findIndex(item => item === document.activeElement)
    event.preventDefault()
    items[Math.max(0, Math.min(items.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }
  const menuFor = (target: HTMLElement): kit.MenuEntry[] => {
    const id = target.closest<HTMLElement>('[data-group]')?.dataset['group']
    const group = groups.find(item => item.id === id)
    if (group === undefined) return []
    const pinned = group.sec === 'pinned'
    return [
      ...(onTogglePin === undefined ? [] : [{
        id: 'pin', label: pinned ? t('unpin') : t('pinConversation'), icon: pinned ? PinOff : Pin,
        onSelect: () => { onTogglePin(group) },
      }]),
      ...(onClear === undefined || !lastByConv.has(group.id) ? [] : [{ id: 'clear', label: t('clearHistory'), icon: Eraser, onSelect: () => { onClear(group) } }]),
      ...(onDelete === undefined ? [] : [{ id: 'delete', label: t('deleteConversation'), icon: Trash2, danger: true, onSelect: () => { onDelete(group) } }]),
    ]
  }
  return (
    <aside className={css.rail} data-embedded="true" aria-label={t('conversations')}>
      <div className={css.railHead} data-window-drag>
        <h1>{t('messages')}</h1>
        {onNew !== undefined && <IconButton icon={IconNewChatOutlineRegular} label={t('newMessage')} onClick={onNew} />}
      </div>
      <div className={`${css.field} ${css.search}`}>
        <IconSearchOutlineRegular size={16} />
        <input placeholder={t('searchAgentsAndChats')} value={query} aria-label={t('search')}
          onChange={(event) => { onQuery(event.target.value) }} />
      </div>
      {pinError && <ErrorBar onDismiss={onDismissPinError}>{pinError}</ErrorBar>}
      <div className={css.list} onKeyDown={walk}>
        {SECTIONS.map((section) => {
          const items = inSection(rows, section, lastByConv)
          if (items.length === 0) return null
          const expanded = needle !== '' || open[section]
          return (
            <div key={section}>
              <button type="button" className={css.sec} aria-expanded={expanded}
                onClick={() => { setOpen({ ...open, [section]: !open[section] }) }}>
                <IconChevronDownOutlineMedium size={12} className={css.chev} />{sectionLabel(t, section)}<span className={`${css.secN}`}>{items.length}</span>
              </button>
              <kit.ContextMenu items={menuFor}>{expanded && items.map(group => (
                <div className={css.rowWrap} key={group.id} data-group={group.id}>
                  <RailRow t={t} badge={badge?.(group.id)} dir={dir} self={self} group={group} last={lastByConv.get(group.id)}
                    needTitle={group.attn === undefined ? undefined : needTitles?.get(group.attn)}
                    current={selected === group.id} onClick={() => { onSelect(group.id) }} />
                  {onTogglePin !== undefined && (
                    <span className={css.rowPin}>
                      <IconButton size="xs" icon={group.sec === 'pinned' ? PinOffIcon : IconPinOutlineRegular}
                        label={group.sec === 'pinned' ? t('unpin') : t('pinConversation')} onClick={() => { onTogglePin(group) }} />
                    </span>
                  )}
                </div>
              ))}</kit.ContextMenu>
            </div>
          )
        })}
        {pending === 'loading' && (
          <div className={`${css.col} ${css.gap1} ${css.noMatch}`} role="status" aria-busy="true" aria-label={t('loadingMessages')}>
            {[0, 1, 2].map(index => <Skeleton key={index} width="100%" height={36} radius={8} delayMs={0} />)}
          </div>
        )}
        {pending === 'failed' && (
          <div className={`${css.uiReg} ${css.c3} ${css.noMatch}`} role="status" aria-label={t('couldNotLoadMessages')}>
            <span>{t('railLoadFailed')}</span>
            <Button variant="ghost" size="sm" onClick={() => { onRetry?.() }}>{t('retry')}</Button>
          </div>
        )}
        {pending === undefined && rows.length === 0 && (
          <div className={`${css.uiReg} ${css.c3} ${css.noMatch}`}>
            {needle !== '' ? t('noMatchingConversations') : t('noConversationsYet')}
            {(needle !== '' || onNew !== undefined) && (
              <Button variant="ghost" size="sm" onClick={needle !== '' ? () => { onQuery('') } : onNew}>
                {needle !== '' ? t('clearSearch') : t('startConversation')}
              </Button>
            )}
          </div>
        )}
      </div>
      {footer}
    </aside>
  )
}

interface RailRowProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  readonly last: MessageEntity | undefined
  readonly needTitle: string | undefined
  readonly current: boolean
  readonly badge?: ReactNode
  readonly onClick: () => void
}

function RailRow({ t, dir, self, group, last, needTitle, current, badge, onClick }: RailRowProps) {
  const peer = dmPeer(group, self)
  const name = peer !== undefined ? dir.name(peer) : group.name
  return (
    <button type="button" className={css.row52} data-row aria-label={group.muted ? `${name} · ${t('muted')}` : name} title={name} aria-current={current}
      data-unread={group.unread > 0}
      data-warn={group.needs} onClick={onClick} style={group.sec === 'hidden' ? { opacity: 0.7 } : undefined}>
      <span className={css.face}>
        <ConvFace group={group} dir={dir} self={self} />
      </span>
      <span className={`${css.grow} ${css.col} ${css.txt}`}>
        <span className={`${css.row} ${css.gap1}`}>
          <span className={`${css.name} ${css.trunc}`}>{name}</span>
          {group.muted && <BellOff aria-hidden size={12} className={`${css.c3} ${css.pinMarkRail}`} />}
          {group.sec === 'pinned' && <IconPinOutlineRegular size={12} className={`${css.c4} ${css.pinMarkRail}`} />}
          {badge}
        </span>
        <span className={`${css.prev} ${css.trunc}`}>{preview(t, group, dir, self, last, needTitle)}</span>
      </span>
      <span className={`${css.meta} ${css.txt}`}>
        <span className={css.tm}>{last !== undefined ? hhmm(last.at) : ''}</span>
        <span className={css.rhs}>
          {group.needs
            ? (
              <span className={css.row} title={t('needsYou')}>
                <span className={css.dot} data-v="warning" aria-hidden /><span className={css.srOnly}>{t('needsYou')}</span>
              </span>
            )
            : group.unread > 0 ? <span className={css.unread}><Count n={group.unread} /></span> : null}
        </span>
      </span>
    </button>
  )
}
