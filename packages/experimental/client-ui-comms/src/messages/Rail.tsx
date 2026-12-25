import { useRef, useState, type KeyboardEvent } from 'react'
import { BellOff, PinOff } from 'lucide-react'
import { stripEntityRefLinksToText } from '@moonweaveai/orsus-entity-ref/types'
import {
  IconChevronDownOutlineMedium, IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, IconPinOutlineRegular,
  IconSearchOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, Count, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, GroupSection, MessageEntity } from './entities.ts'
import { SECTIONS, inSection, dmPeer, hhmm, type Directory } from './model.ts'
import { ConvFace } from './Faces.tsx'
import css from './Messages.module.css'
import { messageText } from './notice.ts'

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
    return `${prefix}${stripEntityRefLinksToText(messageText(t, last))}`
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
  /** Starts a conversation; absent for a member who cannot. */
  readonly onNew?: (() => void) | undefined
  /** Pin or unpin a conversation for the viewer. */
  readonly onTogglePin?: ((group: GroupEntity) => void) | undefined
  readonly query: string
  readonly onQuery: (query: string) => void
  readonly collapsed: boolean
  readonly onToggle: () => void
  /** Hide the collapse toggle, used when the page is too narrow to expand. */
  readonly hideToggle?: boolean
  /** Whether the narrow-viewport slide-over rail drawer is open. */
  readonly drawerOpen?: boolean
  /** Render flush inside `ui-sidebar`'s level-2 panel view (drops fixed width and right border). */
  readonly embedded?: boolean
  /** Ref for focusing the rail search input. */
  readonly searchRef?: React.RefObject<HTMLInputElement>
}

/**
 * Conversation rail: search, sections by `group.sec`, one row per conversation with a pin control, and the New button.
 * @param props - conversations, selection, search and collapse state with their callbacks.
 * @returns the rail.
 */
export function Rail(props: RailProps) {
  const {
    t, dir, self, groups, lastByConv, needTitles, selected, onSelect, onNew, onTogglePin, query, onQuery,
    collapsed, onToggle, hideToggle, drawerOpen, embedded, searchRef,
  } = props
  const [open, setOpen] = useState<Record<GroupSection, boolean>>({ needs: true, pinned: true, groups: true, direct: true, hidden: false })
  const list = useRef<HTMLDivElement>(null)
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
  return (
    <aside className={css.rail} data-collapsed={collapsed} data-open={drawerOpen === true ? 'true' : undefined}
      data-embedded={embedded === true ? 'true' : undefined} aria-label={t('conversations')}>
      <div className={css.railHead} data-window-drag>
        {hideToggle !== true && (
          <IconButton icon={IconPanelLeftOutlineRegular} label={collapsed ? t('expandConversations') : t('collapseConversations')}
            aria-expanded={!collapsed} onClick={onToggle} />
        )}
        <h1>{t('messages')}</h1>
        {onNew !== undefined && <IconButton icon={IconNewChatOutlineRegular} label={t('newMessage')} onClick={onNew} />}
      </div>
      <div className={`${css.field} ${css.search}`}>
        <IconSearchOutlineRegular size={16} />
        <input ref={searchRef} placeholder={t('searchAgentsAndChats')} value={query} aria-label={t('search')}
          onChange={(event) => { onQuery(event.target.value) }} />
      </div>
      <div className={css.list} ref={list} onKeyDown={walk}>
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
              {expanded && items.map(group => (
                <div className={css.rowWrap} key={group.id}>
                  <RailRow t={t} dir={dir} self={self} group={group} last={lastByConv.get(group.id)}
                    needTitle={group.attn === undefined ? undefined : needTitles?.get(group.attn)}
                    current={selected === group.id} onClick={() => { onSelect(group.id) }} />
                  {onTogglePin !== undefined && (
                    <span className={css.rowPin}>
                      <IconButton size="xs" icon={group.sec === 'pinned' ? PinOffIcon : IconPinOutlineRegular}
                        label={group.sec === 'pinned' ? t('unpin') : t('pinConversation')} onClick={() => { onTogglePin(group) }} />
                    </span>
                  )}
                </div>
              ))}
            </div>
          )
        })}
        {rows.length === 0 && (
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
  readonly onClick: () => void
}

function RailRow({ t, dir, self, group, last, needTitle, current, onClick }: RailRowProps) {
  const peer = dmPeer(group, self)
  const name = peer !== undefined ? dir.name(peer) : group.name
  return (
    <button type="button" className={css.row52} data-row aria-label={group.muted ? `${name} · ${t('muted')}` : name} title={name} aria-current={current}
      data-unread={group.unread > 0}
      data-warn={group.needs} onClick={onClick} style={group.sec === 'hidden' ? { opacity: 0.7 } : undefined}>
      <span className={css.face}>
        <ConvFace group={group} dir={dir} self={self} />
        {(group.needs || group.unread > 0) ? <span className={css.mark} data-v={group.needs ? 'need' : 'unread'} aria-hidden /> : null}
      </span>
      <span className={`${css.grow} ${css.col} ${css.txt}`}>
        <span className={`${css.row} ${css.gap1}`}>
          <span className={`${css.name} ${css.trunc}`}>{name}</span>
          {group.muted && <BellOff aria-hidden size={12} className={`${css.c3} ${css.pinMarkRail}`} />}
          {group.sec === 'pinned' && <IconPinOutlineRegular size={12} className={`${css.c4} ${css.pinMarkRail}`} />}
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
