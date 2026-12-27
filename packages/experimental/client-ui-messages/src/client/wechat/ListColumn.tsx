/** Left column: list switch, search and the paged rows. */
import type { KeyboardEvent, ReactNode, UIEvent } from 'react'
import { Button, EmptyState, ErrorState, SearchField, SegmentedTabs, SkeletonRows, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { WechatContact, WechatConversation } from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { Listing, WechatState } from './controller.ts'
import type { WechatTab } from './model.ts'
import { listTime, previewText, type WechatT } from './format.ts'
import css from './WeChat.module.css'

/** Props of {@link ListColumn}. */
export interface ListColumnProps {
  readonly t: WechatT
  readonly now: number
  readonly tab: WechatTab
  readonly search: string
  readonly chats: Listing<WechatConversation>
  readonly groups: Listing<WechatContact>
  readonly friends: Listing<WechatContact>
  readonly counts: WechatState['counts']
  readonly selected: string
  readonly onTab: (tab: WechatTab) => void
  readonly onSearch: (text: string) => void
  readonly onSelect: (conversationId: string) => void
  readonly onMore: () => void
  readonly onRetry: (tab: WechatTab) => void
}

/** Distance from the end of a scrolled list at which the next page is read. */
const NEAR_END = 80

/** Arrow keys move between the rows of a list. */
function walk(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-row]'))
  const at = rows.findIndex(row => row === document.activeElement)
  event.preventDefault()
  rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
}

/** A row face, its name, a second line and a trailing fact. */
function Row({ id, name, line, meta, selected, onSelect }: {
  id: string
  name: string
  line: string
  meta: string
  selected: boolean
  onSelect: (id: string) => void
}): ReactNode {
  return (
    <li>
      <button type="button" data-row className={css.row} aria-current={selected || undefined} onClick={() => { onSelect(id) }}>
        <span className={css.face} aria-hidden="true"><kit.Avatar kind="human" name={name} size={32} /></span>
        <span className={css.rowText}>
          <span className={css.rowName}>{name}</span>
          {line !== '' && <span className={css.rowLine}>{line}</span>}
        </span>
        {meta !== '' && <span className={css.rowMeta}>{meta}</span>}
      </button>
    </li>
  )
}

/**
 * Render the switch, the search field and the rows of the chosen list.
 * @param props - lists, selection and commands.
 * @returns the column.
 */
export function ListColumn(props: ListColumnProps) {
  const { t, now, tab, search, counts, selected, onSelect } = props
  const list = props[tab]
  const chatCount = props.chats.status === 'ready' ? `${props.chats.items.length}${props.chats.cursor === null ? '' : '+'}` : ''
  const labels: Record<WechatTab, string> = {
    chats: chatCount === '' ? t('chatsPlain') : t('chats', { count: chatCount }),
    groups: counts ? t('groups', { count: counts.group }) : t('groupsPlain'),
    friends: counts ? t('friends', { count: counts.friend }) : t('friendsPlain'),
  }
  const item = (value: WechatTab) => ({ value, label: labels[value], id: `wechat-tab-${value}`, panelId: 'wechat-list' })
  const scrolled = (event: UIEvent<HTMLDivElement>): void => {
    const box = event.currentTarget
    if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END && list.more !== 'failed') props.onMore()
  }
  const rows = tab === 'chats'
    ? props.chats.items.map(chat => (
      <Row key={chat.conversationId} id={chat.conversationId} name={chat.name ?? chat.conversationId}
        line={previewText(chat.lastMessage, t)} meta={listTime(chat.lastMessage.occurredAt, now, t)}
        selected={selected === chat.conversationId} onSelect={onSelect} />))
    : props[tab].items.map(contact => (
      <Row key={contact.conversationId} id={contact.conversationId} name={contact.name}
        line={tab === 'groups'
          ? contact.memberCount === null ? t('memberCountUnknown') : t('memberCount', { count: contact.memberCount })
          : contact.remark !== null && contact.nickname !== null && contact.remark !== contact.nickname ? contact.nickname : ''}
        meta="" selected={selected === contact.conversationId} onSelect={onSelect} />))
  const empty = tab === 'chats' ? [t('noChatsTitle'), t('noChats')] : tab === 'groups' ? [t('noGroupsTitle'), t('noGroups')] : [t('noFriendsTitle'), t('noFriends')]
  return (
    <section className={css.list} aria-label={labels[tab]}>
      <SegmentedTabs className={css.tabs} label={t('tabs')} value={tab} onChange={props.onTab}
        items={[item('chats'), item('groups'), item('friends')]} />
      <SearchField className={css.search} value={search} onChange={props.onSearch} ariaLabel={t('search')} clearLabel={t('clearSearch')} />
      <div id="wechat-list" role="tabpanel" aria-labelledby={`wechat-tab-${tab}`} className={css.scroll} onScroll={scrolled} onKeyDown={walk}>
        {(list.status === 'loading' || list.status === 'idle') && list.items.length === 0 && <SkeletonRows rows={6} avatar label={t('loading')} />}
        {list.status === 'failed' && (
          <ErrorState compact centered title={t('listFailedTitle')} desc={t('listFailed')} retryLabel={t('retry')} onRetry={() => { props.onRetry(tab) }} />
        )}
        {list.status === 'ready' && rows.length === 0 && (list.search.trim() === ''
          ? <EmptyState compact centered illustration={tab === 'friends' ? 'people' : 'messages'} title={empty[0] ?? ''} body={empty[1]} />
          : <EmptyState compact centered illustration="search-none" title={t('noMatchTitle')} body={t('noMatch')}
            action={<Button variant="secondary" size="sm" onClick={() => { props.onSearch('') }}>{t('clearSearch')}</Button>} />)}
        {rows.length > 0 && <ul className={css.rows}>{rows}</ul>}
        {list.cursor !== null && list.status === 'ready' && (
          <div className={css.more}>
            {list.more === 'failed' && <span role="alert">{t('moreFailed')}</span>}
            <Button variant="ghost" size="sm" loading={list.more === 'loading'} onClick={props.onMore}>{t('loadMore')}</Button>
          </div>
        )}
      </div>
    </section>
  )
}
