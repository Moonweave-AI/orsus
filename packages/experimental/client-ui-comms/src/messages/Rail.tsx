import { useRef, useState, type KeyboardEvent } from 'react'
import { stripEntityRefLinksToText } from '@moonweaveai/orsus-entity-ref/types'
import {
  IconChevronDownOutlineRegular, IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, IconPinOutlineRegular,
  IconSearchOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, Count, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity, GroupSection, MessageEntity } from './entities.ts'
import { SECTIONS, dmPeer, hhmm, type Directory } from './model.ts'
import { ConvFace } from './Faces.tsx'
import css from './Messages.module.css'

function sectionLabel(t: MessagesT, section: GroupSection): string {
  switch (section) {
    case 'needs': return t('needsYou')
    case 'pinned': return t('pinned')
    case 'groups': return t('groups')
    case 'direct': return t('direct')
    case 'hidden': return t('hidden')
  }
}

function preview(t: MessagesT, group: GroupEntity, dir: Directory, self: string, last: MessageEntity | undefined): string {
  if (group.needs && group.attn !== undefined) return t('needsYou2', { p1: dir.name(group.attn) })
  if (last !== undefined && !last.deleted) {
    const prefix = last.from === self ? t('you') : group.kind === 'group' ? `${dir.name(last.from)}: ` : ''
    return `${prefix}${stripEntityRefLinksToText(last.text)}`
  }
  return group.readOnly ? t('readOnlyHistory') : t('noMessagesYet')
}

/** External message bridge summary (WeChat / QQ) shown at the bottom of the rail. */
export interface ExternalSourcesInfo {
  /** Whether the external messages bridge service is mounted and connected. */
  readonly connected: boolean
  /** Opens the external message bridge configuration bundle or Customize panel. */
  readonly onConfigure: () => void
}

/** Props of {@link Rail}. */
export interface RailProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly groups: readonly GroupEntity[]
  /** Newest top-level message of each conversation, by conversation id. */
  readonly lastByConv: ReadonlyMap<string, MessageEntity>
  /** Selected conversation id. */
  readonly selected: string
  readonly onSelect: (id: string) => void
  readonly onNew: () => void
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
  /** Optional WeChat / QQ external sources section state and configuration handler. */
  readonly externalSources?: ExternalSourcesInfo | undefined
  /** Ref for focusing the rail search input via ⌘F. */
  readonly searchRef?: React.RefObject<HTMLInputElement>
}

/**
 * Conversation rail: search, sections by `group.sec`, one row per conversation, and the New button.
 * @param props - conversations, selection, search and collapse state with their callbacks.
 * @returns the rail.
 */
export function Rail(props: RailProps) {
  const {
    t, dir, self, groups, lastByConv, selected, onSelect, onNew, query, onQuery,
    collapsed, onToggle, hideToggle, drawerOpen, embedded, externalSources, searchRef,
  } = props
  const [open, setOpen] = useState<Record<GroupSection, boolean>>({ needs: true, pinned: true, groups: true, direct: true, hidden: false })
  const list = useRef<HTMLDivElement>(null)
  const needle = query.trim().toLowerCase()
  const rows = groups.filter(group => needle === '' || group.name.toLowerCase().includes(needle))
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
      <div className={css.railHead}>
        {hideToggle !== true && (
          <IconButton icon={IconPanelLeftOutlineRegular} label={collapsed ? t('expandConversations') : t('collapseConversations')}
            aria-expanded={!collapsed} onClick={onToggle} />
        )}
        <h1>{t('messages')}</h1>
        <IconButton icon={IconNewChatOutlineRegular} label={t('new')} onClick={onNew} />
      </div>
      <div className={`${css.field} ${css.search}`}>
        <IconSearchOutlineRegular size={14} />
        <input ref={searchRef} placeholder={t('searchAgentsAndChats')} value={query} aria-label={t('search')}
          onChange={(event) => { onQuery(event.target.value) }} />
        {query === '' && <span className={css.kbd} aria-hidden="true">⌘F</span>}
      </div>
      <div className={css.list} ref={list} onKeyDown={walk}>
        {SECTIONS.map((section) => {
          const items = rows.filter(group => group.sec === section)
          if (items.length === 0) return null
          const expanded = needle !== '' || open[section]
          return (
            <div key={section}>
              <button type="button" className={css.sec} aria-expanded={expanded} data-warn={section === 'needs'}
                onClick={() => { setOpen({ ...open, [section]: !open[section] }) }}>
                <IconChevronDownOutlineRegular size={12} className={css.chev} />{sectionLabel(t, section)}<span className={`${css.secN}`}>{items.length}</span>
              </button>
              {expanded && items.map(group => (
                <RailRow key={group.id} t={t} dir={dir} self={self} group={group} last={lastByConv.get(group.id)}
                  current={selected === group.id} onClick={() => { onSelect(group.id) }} />
              ))}
            </div>
          )
        })}
        {rows.length === 0 && <div className={`${css.uiReg} ${css.c3} ${css.noMatch}`}>{t('noMatchingConversations')}</div>}
      </div>
      {externalSources !== undefined && (
        <div className={css.extBox}>
          <div className={css.extHead}>
            <span className={css.extTitle}>{t('externalSources')}</span>
            <span className={css.extStatus}>
              <span className={css.dot} data-v={externalSources.connected ? 'success' : undefined} />
              <span>{externalSources.connected ? t('externalConnected') : t('externalNotConfigured')}</span>
            </span>
          </div>
          <Button size="xs" variant="ghost" onClick={externalSources.onConfigure}>{t('configureWeChatQQ')}</Button>
        </div>
      )}
    </aside>
  )
}

interface RailRowProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  readonly last: MessageEntity | undefined
  readonly current: boolean
  readonly onClick: () => void
}

function RailRow({ t, dir, self, group, last, current, onClick }: RailRowProps) {
  const peer = dmPeer(group, self)
  const name = peer !== undefined ? dir.name(peer) : group.name
  return (
    <button type="button" className={css.row52} data-row aria-label={name} aria-current={current}
      data-unread={group.unread > 0}
      data-warn={group.needs} onClick={onClick} style={group.sec === 'hidden' ? { opacity: 0.7 } : undefined}>
      <span className={css.face}>
        <ConvFace group={group} dir={dir} self={self} />
        {(group.needs || group.unread > 0) ? <span className={css.mark} data-v={group.needs ? 'need' : 'unread'} aria-hidden /> : null}
      </span>
      <span className={`${css.grow} ${css.col} ${css.txt}`}>
        <span className={`${css.row} ${css.gap1}`}>
          <span className={`${css.name} ${css.trunc}`}>{name}</span>
          {group.sec === 'pinned' && <IconPinOutlineRegular size={11} />}
        </span>
        <span className={`${css.prev} ${css.trunc}`}>{preview(t, group, dir, self, last)}</span>
      </span>
      <span className={`${css.meta} ${css.txt}`}>
        <span className={css.tm}>{last !== undefined ? hhmm(last.at) : ''}</span>
        <span className={css.rhs}>
          {group.needs
            ? (
              <span className={`${css.caption} ${css.c3} ${css.row} ${css.gap1}`}>
                <span className={css.dot} data-v="warning" />{t('needsYou')}
              </span>
            )
            : group.unread > 0 ? <Count n={group.unread} /> : null}
        </span>
      </span>
    </button>
  )
}
