/** The left rail: Needs you, Pinned, Groups, Direct, and a Hidden toggle. */
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Button, IconEllipsisOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, Menu, MenuItemButton,
  Tooltip,
  type AgentAvatarState,
} from '@moonweaveai/dsh-client-ui-primitives'
import { ChatAvatar } from './ChatPlaceholders.tsx'
import { formatCount, formatRowTime, type SpaceChatTranslate } from './model.ts'
import { channelTarget } from './navigation.ts'
import type { ChatChannelList, ChatChannelView, ChatContactView, ChatMemberView } from './types.ts'
import css from './SpaceChat.module.css'

/** One focusable row: a stored conversation, or a contact with no direct message yet. */
export type ListRow =
  | { readonly key: string; readonly channel: ChatChannelView; readonly peer?: ChatMemberView | undefined }
  | { readonly key: string; readonly channel?: undefined; readonly contact: ChatContactView }

/** The rail's sections in display order; `hidden` rows sit under the toggle. */
export interface ListSections {
  readonly needs: readonly ListRow[]
  readonly pinned: readonly ListRow[]
  readonly groups: readonly ListRow[]
  readonly channels: readonly ListRow[]
  readonly direct: readonly ListRow[]
  readonly hidden: readonly ListRow[]
}

/**
 * Split the Host's list into the rail's sections. A conversation sits in one section only: Needs you wins over Pinned,
 * which wins over its own kind; hidden conversations sit only under Hidden. Rows are newest first inside a section;
 * contacts without a direct message follow the stored direct messages in Host order.
 * @param list - the Host's channel list.
 * @returns the sections.
 */
export function sectionRows(list: ChatChannelList): ListSections {
  const peerOf = (channel: ChatChannelView): ChatMemberView | undefined => channel.members.find(member => member.id !== list.viewerId)
  const listed = new Set<string>()
  const contactRows: ListRow[] = []
  const storedDirect: ListRow[] = []
  for (const contact of list.contacts) {
    const channel = list.channels.find(entry => entry.id === contact.channelId)
    if (channel === undefined) contactRows.push({ key: `contact:${contact.member.kind}:${contact.member.id}`, contact })
    else {
      listed.add(channel.id)
      storedDirect.push({ key: channel.id, channel, peer: contact.member })
    }
  }
  for (const channel of list.channels) {
    if (channel.kind === 'dm' && !listed.has(channel.id)) storedDirect.push({ key: channel.id, channel, peer: peerOf(channel) })
  }
  const rows: ListRow[] = [
    ...list.channels.filter(channel => channel.kind !== 'dm').map((channel): ListRow => ({ key: channel.id, channel })),
    ...storedDirect,
  ]
  const recent = (left: ListRow, right: ListRow): number => (right.channel?.lastAt ?? 0) - (left.channel?.lastAt ?? 0)
  const pick = (test: (channel: ChatChannelView) => boolean): ListRow[] =>
    rows.filter(row => row.channel !== undefined && test(row.channel)).sort(recent)
  const visible = (channel: ChatChannelView): boolean => !channel.hidden
  return {
    needs: pick(channel => visible(channel) && channel.needsYou),
    pinned: pick(channel => visible(channel) && !channel.needsYou && channel.pinned),
    groups: pick(channel => visible(channel) && !channel.needsYou && !channel.pinned && channel.kind === 'group'),
    channels: pick(channel => visible(channel) && !channel.needsYou && !channel.pinned && channel.kind === 'channel'),
    direct: [...pick(channel => visible(channel) && !channel.needsYou && !channel.pinned && channel.kind === 'dm'), ...contactRows],
    hidden: pick(channel => channel.hidden),
  }
}

/** Props of the rail. */
export interface ConversationListProps {
  readonly list: ChatChannelList
  readonly selectedId: string | undefined
  readonly cursor: string | undefined
  readonly buttons: Map<string, HTMLButtonElement>
  readonly t: SpaceChatTranslate
  /** Agent states for the open conversation, drawn on the rows of its agents. */
  readonly states: Readonly<Record<string, AgentAvatarState>>
  readonly failedIds: ReadonlySet<string>
  readonly busy: boolean
  readonly onRefresh: () => void
  readonly onNew: () => void
  readonly onSearch: () => void
  readonly onOpen: (key: string) => void
  readonly onOpenContact: (contact: ChatContactView) => void
  readonly onPreference: (
    channel: ChatChannelView, patch: { readonly pinned?: boolean; readonly hidden?: boolean; readonly muted?: boolean },
  ) => void
  readonly onCursor: (key: string) => void
  /** Restore a deleted group the member created. */
  readonly onRestore: (channelId: string) => void
}

/**
 * Render the rail with its header actions and sections. Arrow keys, Home, and End move through every visible row.
 * @param props - list, selection, handlers, and copy.
 * @returns the navigation landmark.
 */
export function ConversationList(props: ConversationListProps): ReactNode {
  const { list, t, buttons } = props
  const [showHidden, setShowHidden] = useState(false)
  const sections = sectionRows(list)
  const groups: readonly { readonly id: string; readonly label: string; readonly rows: readonly ListRow[] }[] = [
    { id: 'needs', label: t('section.needs'), rows: sections.needs },
    { id: 'pinned', label: t('section.pinned'), rows: sections.pinned },
    { id: 'groups', label: t('section.groups'), rows: sections.groups },
    { id: 'channels', label: t('section.channels'), rows: sections.channels },
    { id: 'direct', label: t('section.direct'), rows: sections.direct },
    { id: 'hidden', label: t('section.hidden', { count: formatCount(sections.hidden.length, t('locale.tag')) }), rows: showHidden ? sections.hidden : [] },
  ]
  const ordered = groups.flatMap(group => group.rows)
  const tabbable = (ordered.some(row => row.key === props.cursor) ? props.cursor : undefined) ?? props.selectedId ?? ordered[0]?.key
  const onKeys = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = channelTarget(event.key, ordered.findIndex(row => row.key === tabbable), ordered.length)
    const next = target === undefined ? undefined : ordered[target]
    if (next === undefined) return
    event.preventDefault()
    props.onCursor(next.key)
    buttons.get(next.key)?.focus()
  }
  const empty = ordered.length === 0 && sections.hidden.length === 0
  return (
    <nav className={css.channels} aria-label={t('panel')} onKeyDown={onKeys}>
      <div className={css.channelListHead}>
        <h2>{t('panel')}</h2>
        <div className={css.headerActions}>
          <Tooltip label={t('page.refresh')} side="bottom">
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={props.onRefresh} disabled={props.busy}>
              <IconRefreshOutlineRegular size={14} />
            </Button>
          </Tooltip>
          <Tooltip label={t('list.search')} side="bottom">
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('list.search')} onClick={props.onSearch}>
              <IconSearchOutlineRegular size={14} />
            </Button>
          </Tooltip>
          <Tooltip label={t('list.new')} side="bottom">
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('list.new')} onClick={props.onNew} disabled={props.busy}>
              <IconPlusOutlineRegular size={14} />
            </Button>
          </Tooltip>
        </div>
      </div>
      {empty && <p className={css.empty}>{t('page.empty')}</p>}
      {groups.map(group => group.rows.length === 0 && group.id !== 'hidden' ? null : (
        <section key={group.id} aria-label={group.label}>
          {group.id === 'hidden'
            ? <button type="button" className={css.hiddenToggle} aria-expanded={showHidden} disabled={sections.hidden.length === 0}
              onClick={() => { setShowHidden(value => !value) }}>{group.label}</button>
            : <h3>{group.label}</h3>}
          <ul className={css.channelList}>
            {group.rows.map(row => <li key={row.key} className={css.rowItem}>
              {row.channel === undefined
                ? <ContactRow rowKey={row.key} contact={row.contact} tabbable={row.key === tabbable} buttons={buttons} t={t}
                  onOpen={() => { props.onCursor(row.key); props.onOpenContact(row.contact) }} />
                : <ChannelRow channel={row.channel} peer={row.peer} current={row.channel.id === props.selectedId}
                  tabbable={row.key === tabbable} buttons={buttons} failed={props.failedIds.has(row.channel.id)} t={t}
                  state={props.states} generatedAt={list.generatedAt} onOpen={() => { props.onOpen(row.key) }}
                  onPreference={(patch) => { props.onPreference(row.channel, patch) }} />}
            </li>)}
          </ul>
        </section>
      ))}
      {list.deleted.length > 0 && <section aria-label={t('section.deleted')}>
        <h3>{t('section.deleted')}</h3>
        <ul className={css.channelList}>
          {list.deleted.map(group => <li key={group.id} className={css.rowItem}>
            <span className={css.deletedName}>{group.name}</span>
            <Button variant="ghost" size="sm" aria-label={t('deleted.restore', { name: group.name })}
              title={t('deleted.until', { date: new Intl.DateTimeFormat(t('locale.tag'), { dateStyle: 'medium' }).format(group.restorableUntil) })}
              onClick={() => { props.onRestore(group.id) }}>{t('deleted.restoreShort')}</Button>
          </li>)}
        </ul>
      </section>}
    </nav>
  )
}

function ChannelRow({ channel, peer, current, tabbable, buttons, failed, t, state, generatedAt, onOpen, onPreference }: {
  readonly channel: ChatChannelView
  readonly peer: ChatMemberView | undefined
  readonly current: boolean
  readonly tabbable: boolean
  readonly buttons: Map<string, HTMLButtonElement>
  readonly failed: boolean
  readonly t: SpaceChatTranslate
  readonly state: Readonly<Record<string, AgentAvatarState>>
  readonly generatedAt: number
  readonly onOpen: () => void
  readonly onPreference: (patch: { readonly pinned?: boolean; readonly hidden?: boolean; readonly muted?: boolean }) => void
}): ReactNode {
  const [menu, setMenu] = useState(false)
  const lead = channel.group === undefined ? undefined : channel.members.find(member => member.id === channel.group?.leadId)
  const face = peer ?? lead
  const ring = face?.kind === 'agent' ? state[face.id] : undefined
  const preview = channel.lastPreview ?? t('list.noMessages')
  return <>
    <button
      type="button"
      className={css.channel}
      aria-current={current ? 'true' : undefined}
      tabIndex={tabbable ? 0 : -1}
      ref={(node) => { if (node === null) buttons.delete(channel.id); else buttons.set(channel.id, node) }}
      aria-label={t('channel.open', { name: channel.name })}
      title={`${t(`channel.scope.${channel.scopeKind}`)} · ${t('channel.members', { count: channel.members.length })}${channel.unreadCount > 0
        ? ` · ${t('channel.unread', { count: channel.unreadCount })}` : ''}`}
      onClick={onOpen}
    >
      {face === undefined
        ? <span className={css.hash} aria-hidden="true">#</span>
        : <ChatAvatar member={face} size={32} {...(ring === undefined ? {} : { state: ring, stateLabel: t(`state.${ring}`) })} />}
      <span className={css.rowText}>
        <span className={css.channelTitle}>{channel.name}</span>
        <span className={css.rowPreview}>{preview}</span>
      </span>
      <span className={css.rowTrail}>
        {channel.lastAt === undefined ? null : <time dateTime={new Date(channel.lastAt).toISOString()}>{formatRowTime(channel.lastAt, generatedAt, t('locale.tag'))}</time>}
        {channel.unreadCount > 0 && !channel.muted && <span className={css.unreadBadge} aria-label={t('channel.unread', { count: channel.unreadCount })}>
          {formatCount(channel.unreadCount, t('locale.tag'))}
        </span>}
        {failed && <span className={css.badge} aria-label={t('channel.deliveryBadge')}>!</span>}
      </span>
    </button>
    <div className={css.rowActions}>
      <Menu open={menu} onClose={() => { setMenu(false) }} align="end" portal autoFocus dense
        anchor={<Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('row.actions', { name: channel.name })} aria-haspopup="menu"
          aria-expanded={menu} icon={<IconEllipsisOutlineRegular size={14} />} onClick={() => { setMenu(value => !value) }} />}>
        <MenuItemButton onSelect={() => { onPreference({ pinned: !channel.pinned }) }}>
          {t(channel.pinned ? 'row.unpin' : 'row.pin', { name: channel.name })}
        </MenuItemButton>
        <MenuItemButton onSelect={() => { onPreference({ hidden: !channel.hidden }) }}>
          {t(channel.hidden ? 'row.unhide' : 'row.hide', { name: channel.name })}
        </MenuItemButton>
        <MenuItemButton onSelect={() => { onPreference({ muted: !channel.muted }) }}>
          {t(channel.muted ? 'row.unmute' : 'row.mute', { name: channel.name })}
        </MenuItemButton>
      </Menu>
    </div>
  </>
}

function ContactRow({ rowKey, contact, tabbable, buttons, t, onOpen }: {
  readonly rowKey: string
  readonly contact: ChatContactView
  readonly tabbable: boolean
  readonly buttons: Map<string, HTMLButtonElement>
  readonly t: SpaceChatTranslate
  readonly onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className={css.channel}
      tabIndex={tabbable ? 0 : -1}
      ref={(node) => { if (node === null) buttons.delete(rowKey); else buttons.set(rowKey, node) }}
      aria-label={t('contact.open', { name: contact.member.name })}
      onClick={onOpen}
    >
      <ChatAvatar member={contact.member} size={32} />
      <span className={css.rowText}>
        <span className={css.channelTitle}>{contact.member.name}</span>
        <span className={css.rowPreview}>{t(contact.member.kind === 'agent' ? 'member.agent' : 'member.person')}</span>
      </span>
    </button>
  )
}
